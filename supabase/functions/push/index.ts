// =============================================================================
//  Edge Function « push » — envoie les notifications (Web Push : iPhone, Android, PC).
//
//  Appelée par la base (pg_net) dès qu'une notification est ajoutée à la file, et chaque
//  minute par pg_cron en secours. Elle réserve un lot (RPC push_claim, protégée par un
//  secret partagé que la base génère elle-même), chiffre chaque message pour chaque
//  appareil (RFC 8291, aes128gcm) et le signe avec les clés VAPID (RFC 8292).
//
//  Aucune dépendance : uniquement WebCrypto. Les adresses d'envoi sont limitées aux
//  services push officiels (vérifié en base ET ici).
//
//  Secrets (Supabase → Edge Functions → Secrets) :
//    VAPID_PUBLIC_KEY   clé publique (base64url, 65 octets) — la même que dans web/js/config.js
//    VAPID_PRIVATE_KEY  clé privée (base64url, 32 octets)
//    ALLOWED_ORIGIN     déjà défini pour admin-users : sert d'identité de l'expéditeur (VAPID « sub »)
// =============================================================================

const ENDPOINT_RE =
  /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)\/[A-Za-z0-9/_:.%=+~-]+$/;

const enc = new TextEncoder();

export function b64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64u(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

// HKDF (RFC 5869) limité à un bloc de sortie (≤ 32 octets), suffisant ici.
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number): Promise<Uint8Array> {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, len);
}

/** Chiffre un message pour un abonnement (RFC 8291, Content-Encoding: aes128gcm). */
export async function encrypt(payload: Uint8Array, p256dh: string, authSecret: string,
                              test?: { salt: Uint8Array; keys: CryptoKeyPair }): Promise<Uint8Array> {
  const uaPublic = unb64u(p256dh);
  const auth = unb64u(authSecret);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || auth.length < 16) throw new Error("abonnement invalide");
  const salt = test?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const local = test?.keys ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));

  const ikm = await hkdf(auth, ecdh, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const plain = concat(payload, new Uint8Array([2]));   // 0x02 : dernier (et seul) enregistrement
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plain));

  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = 65;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

/** En-tête Authorization VAPID (RFC 8292) pour l'origine du service push. */
export async function vapidAuth(endpoint: string, publicKey: string, privateKey: string, subject: string): Promise<string> {
  const pub = unb64u(publicKey);
  if (pub.length !== 65) throw new Error("VAPID_PUBLIC_KEY invalide");
  const jwk: JsonWebKey = {
    kty: "EC", crv: "P-256", d: privateKey, ext: true,
    x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)),
  };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: subject,
  })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${body}`)));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKey}`;
}

type Sub = { id: number; endpoint: string; p256dh: string; auth: string };
type Msg = { id: number; title: string; body: string | null; url: string | null; tag: string | null; ttl: number; urgency: string; subs: Sub[] };

async function sendOne(m: Msg, s: Sub, keys: { pub: string; priv: string; subject: string }): Promise<"ok" | "gone" | "error"> {
  if (!ENDPOINT_RE.test(s.endpoint)) return "gone";
  const payload = enc.encode(JSON.stringify({ title: m.title, body: m.body ?? "", url: m.url ?? "#/", tag: m.tag ?? undefined }));
  const body = await encrypt(payload, s.p256dh, s.auth);
  const res = await fetch(s.endpoint, {
    method: "POST",
    headers: {
      "Authorization": await vapidAuth(s.endpoint, keys.pub, keys.priv, keys.subject),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": String(Math.max(0, Math.min(m.ttl ?? 3600, 86400))),
      "Urgency": m.urgency === "high" ? "high" : "normal",
    },
    body,
    redirect: "error",
  });
  await res.body?.cancel();
  if (res.status === 404 || res.status === 410) return "gone";   // abonnement expiré / désinstallé
  return res.ok ? "ok" : "error";
}

async function rpc(name: string, args: unknown) {
  const url = Deno.env.get("SUPABASE_URL")!, key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const r = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { "apikey": key, "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const secret = req.headers.get("x-push-secret") ?? "";
  if (!/^[0-9a-f]{64}$/.test(secret)) return new Response("forbidden", { status: 403 });
  const keys = {
    pub: Deno.env.get("VAPID_PUBLIC_KEY") ?? "",
    priv: Deno.env.get("VAPID_PRIVATE_KEY") ?? "",
    subject: Deno.env.get("ALLOWED_ORIGIN") || "mailto:pc-monitor@example.com",
  };
  if (!keys.pub || !keys.priv) return new Response("VAPID keys missing", { status: 500 });

  let sent = 0, failed = 0;
  for (let round = 0; round < 5; round++) {
    let batch: Msg[];
    try { batch = await rpc("push_claim", { p_secret: secret, p_limit: 100 }) ?? []; }
    catch { return new Response("forbidden", { status: 403 }); }
    if (!batch.length) break;
    const ok: number[] = [], gone: number[] = [];
    await Promise.all(batch.flatMap((m) => m.subs.map(async (s) => {
      try {
        const r = await sendOne(m, s, keys);
        if (r === "ok") { ok.push(s.id); sent++; } else if (r === "gone") gone.push(s.id); else failed++;
      } catch { failed++; }
    })));
    await rpc("push_report", { p_secret: secret, p_ok: [...new Set(ok)], p_gone: [...new Set(gone)] });
  }
  return new Response(JSON.stringify({ sent, failed }), { headers: { "Content-Type": "application/json" } });
}

// deno-lint-ignore no-explicit-any
if (typeof (globalThis as any).Deno !== "undefined") Deno.serve(handler);
