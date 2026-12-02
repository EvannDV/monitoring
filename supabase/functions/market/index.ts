// =============================================================================
//  Edge Function « market » — prix du marché de l'occasion (eBay France, API officielle « Browse »).
//
//  Deux usages :
//   * Relevé périodique (pg_cron → pg_net, en-tête x-market-secret) : rafraîchit les cartes
//     graphiques et processeurs de la table market_prices dont le prix a plus de 20 h.
//   * Recherche à la demande (site, utilisateur connecté en A2F) : prix d'un modèle de portable
//     précis (« Lenovo Legion 5 16IRH8 »), mis en cache 3 jours.
//
//  Pour chaque pièce : annonces d'occasion à prix fixe, titres filtrés (boîte vide, pièce HS,
//  PC complet, autre variante du modèle…), valeurs aberrantes écartées, puis médiane et quartiles.
//
//  Secrets : EBAY_CLIENT_ID, EBAY_CLIENT_SECRET (developer.ebay.com, jeu de clés « Production »),
//  ALLOWED_ORIGIN (déjà défini pour admin-users).
// =============================================================================

export type Kind = "gpu" | "cpu" | "laptop";
export type Row = { key: string; kind: Kind; query: string; has_new?: boolean };

// ------------------------------------------------------------------ filtrage des annonces

const JUNK = /\b(bo[iî]te vide|bo[iî]te seule|box only|empty box|emballage seul|pour pi[eè]ces|for parts|hs|h\.s|d[ée]fectueu|en panne|ne fonctionne|not working|broken|ventilateur|fan|backplate|waterblock|water block|bracket|[ée]querre|riser|c[aâ]ble|cable|lot de|bundle|kit|carte m[eè]re|motherboard|ventirad|dissipateur|cooler|pc complet|pc gamer|pc gaming|ordinateur|unit[ée] centrale|tour |desktop pc|[ée]cran|clavier|chargeur|coque|batterie|charni[eè]re|repair|r[ée]paration|sticker|autocollant|location|leasing|neuf sous blister)\b/i;
const LAPTOP_WORDS = /\b(laptop|portable|notebook|mobile|max-q)\b/i;

export function normTitle(t: string, kind: Kind): string {
  let s = t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ");
  // « 4070ti » → « 4070 ti » (cartes graphiques uniquement : « 5800x3d » doit rester entier).
  if (kind === "gpu") s = s.replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2");
  return ` ${s.replace(/\s+/g, " ").trim()} `;
}

/** L'annonce correspond-elle exactement à la pièce (et pas à une variante, un accessoire ou un PC) ? */
export function titleMatches(title: string, row: Row): boolean {
  if (JUNK.test(title)) return false;
  const kind = row.kind;
  const t = normTitle(title, kind);
  const k = normTitle(row.key.replace(/^[a-z]+:/, ""), kind).trim().split(" ").filter((x) => x && !["ryzen", "core", "intel", "amd", "nvidia", "geforce", "radeon"].includes(x));
  for (let i = 0; i < k.length; i++) {
    const tok = k[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Dernier mot d'un processeur : suffixe « F » / « KF » accepté (i5-12400F, i5-13600KF).
    const suffix = kind === "cpu" && i === k.length - 1 ? "f?" : "";
    if (!new RegExp(` ${tok}${suffix} `).test(t)) return false;
  }
  if (kind === "gpu") {
    const has = (w: string) => k.includes(w);
    for (const variant of ["ti", "super", "xt", "xtx", "gre", "s"]) if (!has(variant) && new RegExp(` ${variant} `).test(t)) return false;
    if (LAPTOP_WORDS.test(title)) return false;
  }
  if (kind === "cpu" && /\b(laptop|portable|notebook)\b/i.test(title)) return false;
  return true;
}

/** Médiane et quartiles après avoir écarté les prix aberrants (± autour de la médiane). */
export function stats(prices: number[]): { median: number; p25: number; p75: number; samples: number } | null {
  const sorted = (a: number[]) => a.slice().sort((x, y) => x - y);
  const q = (a: number[], p: number) => { const i = (a.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return a[lo] + (a[hi] - a[lo]) * (i - lo); };
  let s = sorted(prices.filter((p) => p > 5 && p < 20000));
  if (s.length < 5) return null;
  const m0 = q(s, 0.5);
  s = s.filter((p) => p >= m0 * 0.45 && p <= m0 * 1.9);
  if (s.length < 5) return null;
  return { median: Math.round(q(s, 0.5)), p25: Math.round(q(s, 0.25)), p75: Math.round(q(s, 0.75)), samples: s.length };
}

// ------------------------------------------------------------------ eBay

let token: { value: string; until: number } | null = null;

async function ebayToken(): Promise<string> {
  if (token && token.until > Date.now() + 60e3) return token.value;
  const id = Deno.env.get("EBAY_CLIENT_ID"), secret = Deno.env.get("EBAY_CLIENT_SECRET");
  if (!id || !secret) throw new Error("EBAY_CLIENT_ID / EBAY_CLIENT_SECRET manquants");
  const r = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: { "Authorization": "Basic " + btoa(`${id}:${secret}`), "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials&scope=" + encodeURIComponent("https://api.ebay.com/oauth/api_scope"),
  });
  if (!r.ok) throw new Error(`eBay OAuth : ${r.status}`);
  const j = await r.json();
  token = { value: j.access_token, until: Date.now() + (j.expires_in ?? 7200) * 1000 };
  return token.value;
}

const USED = "2750|3000|4000|5000|6000";   // comme neuf, occasion, très bon, bon, correct
const NEW = "1000";

async function search(row: Row, condition: string): Promise<number[]> {
  const params = new URLSearchParams({
    q: row.query,
    limit: "200",
    filter: `conditionIds:{${condition}},buyingOptions:{FIXED_PRICE},priceCurrency:EUR,deliveryCountry:FR`,
  });
  const r = await fetch(`https://api.ebay.com/buy/browse/v1/item_summary/search?${params}`, {
    headers: { "Authorization": `Bearer ${await ebayToken()}`, "X-EBAY-C-MARKETPLACE-ID": "EBAY_FR", "Accept-Language": "fr-FR" },
  });
  if (r.status === 429) throw new Error("eBay : quota atteint");
  if (!r.ok) throw new Error(`eBay : ${r.status}`);
  const j = await r.json();
  return (j.itemSummaries ?? [])
    .filter((it: { title?: string }) => it.title && titleMatches(it.title, row))
    .map((it: { price?: { value?: string; currency?: string } }) => it.price?.currency === "EUR" ? parseFloat(it.price.value ?? "") : NaN)
    .filter((p: number) => Number.isFinite(p));
}

async function measure(row: Row) {
  const used = stats(await search(row, USED));
  const fresh = row.has_new ? stats(await search(row, NEW)) : null;
  return {
    key: row.key, kind: row.kind, query: row.query, has_new: !!row.has_new,
    median: used?.median ?? null, p25: used?.p25 ?? null, p75: used?.p75 ?? null, samples: used?.samples ?? 0,
    new_median: fresh?.median ?? null, new_samples: fresh?.samples ?? 0,
    source: "ebay.fr", updated_at: new Date().toISOString(),
  };
}

// ------------------------------------------------------------------ base de données (clé service)

const SB_URL = () => Deno.env.get("SUPABASE_URL")!;
const SERVICE = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const dbHeaders = () => ({ "apikey": SERVICE(), "Authorization": `Bearer ${SERVICE()}`, "Content-Type": "application/json" });

async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL()}/rest/v1/${path}`, { ...init, headers: { ...dbHeaders(), ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`${path.split("?")[0]} : ${r.status}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}

const store = (rows: unknown[]) => db("market_prices?on_conflict=key", {
  method: "POST", headers: { "Prefer": "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(rows),
});

// ------------------------------------------------------------------ requêtes HTTP

const ORIGIN = () => Deno.env.get("ALLOWED_ORIGIN") ?? "";
function cors(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && origin === ORIGIN() ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const json = (body: unknown, status: number, origin: string | null) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(origin), "Content-Type": "application/json", "Cache-Control": "no-store" } });

export function laptopKey(brand: string, model: string): string {
  return "laptop:" + `${brand} ${model}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

async function handler(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405, origin);

  // ---- relevé périodique
  const secret = req.headers.get("x-market-secret");
  if (secret) {
    const [s] = await db("settings?select=value&key=eq.market_secret");
    if (!s || s.value !== secret) return json({ error: "forbidden" }, 403, origin);
    const stale = new Date(Date.now() - 20 * 3600e3).toISOString();
    const rows: Row[] = await db(`market_prices?select=key,kind,query,has_new&kind=in.(gpu,cpu)&or=(updated_at.is.null,updated_at.lt.${stale})&order=updated_at.asc.nullsfirst&limit=40`);
    const out = [];
    for (const row of rows) {
      try { out.push(await measure(row)); } catch (e) { if (/quota/.test(String(e))) break; }
    }
    if (out.length) await store(out);
    return json({ refreshed: out.length }, 200, origin);
  }

  // ---- recherche à la demande d'un portable (utilisateur connecté, A2F)
  const auth = req.headers.get("authorization") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const ok = await fetch(`${SB_URL()}/rest/v1/rpc/is_active_user`, { method: "POST", headers: { "apikey": anon, "Authorization": auth, "Content-Type": "application/json" }, body: "{}" });
  if (!ok.ok || (await ok.json()) !== true) return json({ error: "forbidden" }, 403, origin);

  let body: { action?: string; brand?: string; model?: string };
  try { body = await req.json(); } catch { return json({ error: "bad request" }, 400, origin); }
  const brand = String(body.brand ?? "").slice(0, 40).trim(), model = String(body.model ?? "").slice(0, 80).trim();
  if (body.action !== "laptop" || model.length < 3 || /system product name|to be filled|default string/i.test(model)) return json({ error: "modèle inconnu" }, 400, origin);

  const key = laptopKey(brand, model);
  const [cached] = await db(`market_prices?select=*&key=eq.${encodeURIComponent(key)}`);
  if (cached && Date.now() - new Date(cached.updated_at).getTime() < 3 * 86400e3) return json(cached, 200, origin);
  try {
    const row = await measure({ key, kind: "laptop", query: `${brand} ${model}`.trim() });
    await store([row]);
    return json(row, 200, origin);
  } catch (e) {
    return json({ error: String((e as Error).message ?? e) }, 502, origin);
  }
}

// deno-lint-ignore no-explicit-any
if (typeof (globalThis as any).Deno !== "undefined") Deno.serve(handler);
