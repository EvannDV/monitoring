// =============================================================================
//  Edge Function « estimate » — prix de revente d'un PC par Gemini, avec recherche Google en direct.
//
//  1. Vérifie l'utilisateur et ses droits via la base (RPC ai_estimate_begin, avec SON jeton) :
//     propriétaire ou admin, A2F, limites (1 estimation / 2 min par PC, 20 / jour par personne).
//  2. Envoie à Gemini uniquement la configuration et l'état du PC (jamais nom, IP, n° de série).
//  3. Valide strictement la réponse (nombres bornés, textes tronqués) et l'enregistre (cache).
//
//  Secrets : GEMINI_API_KEY (Google AI Studio), GEMINI_MODEL (facultatif : par défaut Gemini 3.5 Flash-Lite,
//  puis 3.5 Flash), ALLOWED_ORIGIN.
// =============================================================================

type Spec = {
  hardware: { cpu?: string; gpus?: string[]; ram_bytes?: number; ram_mts?: string; board?: string; disks?: { name?: string; type?: string; size?: number }[] };
  system: { manufacturer?: string; model?: string; laptop?: boolean; windows?: string; windows_activated?: boolean | null };
  condition: { battery_wear_pct?: number | null; disks_wear_pct?: (number | null)[] | null; cpu_load_max_c?: number | null; thermal_throttle?: boolean | null };
  purchase: { year?: number | null; condition?: string | null };
};

const GENERIC = /system product name|to be filled|default string|^ms-\w+$|^\s*$/i;
const clean = (s: unknown, max = 120) => String(s ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export function describe(spec: Spec): string {
  const hw = spec.hardware ?? {}, sys = spec.system ?? {}, c = spec.condition ?? {};
  const gpus = (hw.gpus ?? []).filter((g) => g && !/microsoft basic|parsec|virtual|intel\(r\) (uhd|hd|iris)|radeon\(tm\) graphics/i.test(g));
  const ram = hw.ram_bytes ? Math.round(hw.ram_bytes / 1024 ** 3) : null;
  const disks = (hw.disks ?? []).filter((d) => d.size).map((d) => `${clean(d.name, 60)} (${d.type ?? "disque"}, ${Math.round((d.size ?? 0) / 1e9)} Go)`);
  const lines = [
    `Type : ${sys.laptop ? "ordinateur portable" : "PC fixe (tour)"}`,
    sys.model && !GENERIC.test(sys.model) ? `Modèle : ${clean(sys.manufacturer, 40)} ${clean(sys.model, 80)}` : null,
    hw.cpu ? `Processeur : ${clean(hw.cpu)}` : null,
    gpus.length ? `Carte graphique : ${gpus.map((g) => clean(g)).join(" + ")}` : "Carte graphique : intégrée",
    ram ? `Mémoire : ${ram} Go${hw.ram_mts ? ` à ${clean(hw.ram_mts, 6)} MT/s` : ""}` : null,
    disks.length ? `Stockage : ${disks.join(", ")}` : null,
    !sys.laptop && hw.board ? `Carte mère : ${clean(hw.board)}` : null,
    sys.windows ? `Système : ${clean(sys.windows, 60)}${sys.windows_activated === false ? " (NON activé)" : sys.windows_activated ? " (activé)" : ""}` : null,
    spec.purchase?.year ? `Acheté ${spec.purchase.condition === "new" ? "neuf" : "d'occasion"} en ${spec.purchase.year}` : null,
    c.battery_wear_pct != null ? `Batterie : ${Math.round(100 - c.battery_wear_pct)} % de sa capacité d'origine` : null,
    c.disks_wear_pct?.some((w) => w != null) ? `Usure des SSD : ${c.disks_wear_pct.filter((w) => w != null).map((w) => w + " %").join(", ")}` : null,
    c.cpu_load_max_c != null ? `Processeur à ${Math.round(c.cpu_load_max_c)} °C en pleine charge${c.thermal_throttle ? " (bridage thermique : refroidissement à revoir)" : ""}` : null,
  ];
  return lines.filter(Boolean).join("\n");
}

export function buildPrompt(spec: Spec, today: string): string {
  return `Tu es expert du marché de l'occasion informatique en France. Nous sommes le ${today}.
Estime le prix de revente RÉALISTE aujourd'hui, entre particuliers en France (Leboncoin, eBay.fr, Back Market, Vinted…), de ce PC :

${describe(spec)}

Méthode :
- Cherche sur le web des annonces et ventes RÉCENTES (de préférence de ces dernières semaines) du même modèle ou de configurations très proches${spec.system?.laptop ? "" : ", et le prix d'occasion actuel de chaque pièce principale"}.
- Les prix affichés dans les annonces sont en général un peu au-dessus des prix de vente réels : vise le prix auquel il se vendrait vraiment en quelques semaines.
- Tiens compte de l'état indiqué, de la pénurie actuelle de mémoire si elle existe, et de la demande réelle.

Réponds UNIQUEMENT avec un objet JSON, sans texte autour, de la forme :
{"low": 0, "high": 0, "mid": 0, "confidence": "haute|moyenne|faible",
 "parts": [{"label": "Carte graphique", "name": "…", "value": 0}],
 "comparables": [{"title": "…", "price": 0, "site": "leboncoin.fr"}],
 "summary": "2 phrases maximum qui expliquent le prix"}
Montants en euros, entiers. "parts" : ${spec.system?.laptop ? "laisse une liste vide pour un portable" : "processeur, carte graphique, mémoire, stockage, reste du PC"}. "comparables" : 3 à 6 annonces ou ventes réellement trouvées.`;
}

const num = (v: unknown, max = 20000) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/[^\d.,-]/g, "").replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n) : null;
};

/** Extrait et valide le JSON renvoyé par le modèle. */
export function parseEstimate(text: string) {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("réponse illisible");
  const j = JSON.parse(text.slice(start, end + 1));
  let low = num(j.low), high = num(j.high), mid = num(j.mid);
  if (low == null || high == null) throw new Error("prix absent");
  if (low > high) [low, high] = [high, low];
  if (mid == null || mid < low || mid > high) mid = Math.round((low + high) / 2);
  if (high === 0) throw new Error("prix absent");
  return {
    low, high, mid,
    confidence: ["haute", "moyenne", "faible"].includes(j.confidence) ? j.confidence : "moyenne",
    parts: (Array.isArray(j.parts) ? j.parts : []).slice(0, 8)
      .map((p: Record<string, unknown>) => ({ label: clean(p.label, 40), name: clean(p.name, 100), value: num(p.value) }))
      .filter((p: { label: string; value: number | null }) => p.label && p.value != null),
    comparables: (Array.isArray(j.comparables) ? j.comparables : []).slice(0, 6)
      .map((c: Record<string, unknown>) => ({ title: clean(c.title, 140), price: num(c.price), site: clean(c.site, 40) }))
      .filter((c: { title: string; price: number | null }) => c.title && c.price != null),
    summary: clean(j.summary, 400),
  };
}

/** Traduit une erreur de l'API Gemini en message clair ; tryNext : un autre modèle peut réussir. */
export function geminiError(status: number, body: string): { message: string; tryNext: boolean; detail: string } {
  const r = geminiErrorCore(status, body);
  let raw = "";
  try { raw = String(JSON.parse(body)?.error?.message ?? ""); } catch { raw = body; }
  return { ...r, detail: `${status} ${raw}`.replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 400) };
}

function geminiErrorCore(status: number, body: string): { message: string; tryNext: boolean } {
  let msg = "", quotaId = "", retry = "";
  try {
    const e = JSON.parse(body)?.error ?? {};
    msg = String(e.message ?? "");
    for (const d of e.details ?? []) {
      if (String(d["@type"] ?? "").endsWith("RetryInfo")) retry = String(d.retryDelay ?? "");
      for (const v of d.violations ?? []) quotaId ||= String(v.quotaId ?? v.quotaMetric ?? "");
    }
  } catch { /* corps non JSON */ }
  if (status === 429) {
    const seconds = Math.ceil(parseFloat(retry || (msg.match(/retry in ([\d.]+)\s*s/i)?.[1] ?? "")));
    if (/limit: ?0\b/.test(msg)) return { message: "Sur Gemini 3.5, la recherche Google n'est pas incluse dans l'offre gratuite : active la facturation sur Google AI Studio (Projet → Billing), c'est quelques centimes par estimation.", tryNext: true };
    if (/PerDay|per day|daily/i.test(quotaId + " " + msg)) return { message: "Quota gratuit de Gemini épuisé pour aujourd'hui : réessaie demain, ou active la facturation sur Google AI Studio (quelques centimes par estimation).", tryNext: false };
    if (/search|grounding/i.test(quotaId + " " + msg)) return { message: "Quota de recherche Google de Gemini atteint : active la facturation sur Google AI Studio, ou réessaie plus tard.", tryNext: false };
    return { message: `Gemini limite le nombre de demandes (offre gratuite) : réessaie dans ${Number.isFinite(seconds) ? seconds + " s" : "une minute"}, ou active la facturation sur Google AI Studio.`, tryNext: false };
  }
  if (status === 404) return { message: "Gemini 3.5 Flash-Lite / Flash introuvable pour cette clé : vérifie dans Google AI Studio les modèles disponibles, et mets le nom exact dans le secret GEMINI_MODEL.", tryNext: true };
  if (status === 400 && /api key/i.test(msg)) return { message: "Clé Gemini invalide : vérifie le secret GEMINI_API_KEY.", tryNext: false };
  if (status === 403) return { message: "Clé Gemini refusée (API non activée ou clé restreinte) : vérifie-la dans Google AI Studio.", tryNext: false };
  if (status === 400 && /search|tool|grounding/i.test(msg)) return { message: "Ce modèle ne permet pas la recherche Google.", tryNext: true };
  if (status >= 500) return { message: "Gemini est indisponible pour le moment : réessaie dans quelques minutes.", tryNext: true };
  return { message: `Gemini a répondu ${status}${msg ? " : " + msg.slice(0, 160) : ""}.`, tryNext: false };
}

/**
 * Modèles à essayer : GEMINI_MODEL s'il est défini, puis Gemini 3.5 Flash-Lite et 3.5 Flash.
 * Les noms exacts sont lus dans la liste des modèles de la clé (ils changent avec les versions :
 * « gemini-3.5-flash-lite », « gemini-3.5-flash-lite-preview-… »), avec les noms simples en secours.
 */
export async function candidateModels(key: string): Promise<string[]> {
  const wanted = ["gemini-3.5-flash-lite", "gemini-3.5-flash"];
  let available: string[] = [];
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { headers: { "x-goog-api-key": key } });
    if (r.ok) {
      const j = await r.json();
      available = (j.models ?? [])
        .filter((m: { supportedGenerationMethods?: string[] }) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
        .map((m: { name?: string }) => String(m.name ?? "").replace(/^models\//, ""));
    } else await r.body?.cancel();
  } catch { /* liste indisponible : noms simples */ }
  const pick = (base: string) => {
    // Le nom exact s'il existe, sinon une variante (préversion datée) de ce modèle, la plus récente d'abord.
    const variants = available.filter((n) => n === base || (n.startsWith(base + "-") && !/image|tts|audio|live|native|embedding/.test(n.slice(base.length))))
      .filter((n) => base.endsWith("-lite") || !n.startsWith(base + "-lite"))
      .sort((a, b) => (a === base ? -1 : b === base ? 1 : b.localeCompare(a)));
    return variants.length ? variants.slice(0, 2) : [base];
  };
  return [...new Set([Deno.env.get("GEMINI_MODEL"), ...wanted.flatMap(pick)].filter(Boolean) as string[])];
}

// ------------------------------------------------------------------ HTTP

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handler(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405, origin);
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) return json({ error: "Estimation IA non configurée (secret GEMINI_API_KEY manquant)." }, 503, origin);

  let body: { agent_id?: string };
  try { body = await req.json(); } catch { return json({ error: "bad request" }, 400, origin); }
  if (!body.agent_id || !UUID.test(body.agent_id)) return json({ error: "bad request" }, 400, origin);

  const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!, service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  // Droits et limites : décidés par la base, avec le jeton de l'utilisateur.
  const begin = await fetch(`${url}/rest/v1/rpc/ai_estimate_begin`, {
    method: "POST",
    headers: { "apikey": anon, "Authorization": req.headers.get("authorization") ?? "", "Content-Type": "application/json" },
    body: JSON.stringify({ p_agent: body.agent_id }),
  });
  if (!begin.ok) {
    let msg = "Action non autorisée.";
    try { const e = await begin.json(); if (e?.message && !/forbidden/i.test(e.message)) msg = e.message; } catch { /* ignore */ }
    return json({ error: msg }, begin.status === 401 ? 401 : 403, origin);
  }
  const spec: Spec = await begin.json();

  // Modèles essayés dans l'ordre : Gemini 3.5 Flash-Lite, puis 3.5 Flash (voir candidateModels).
  const models = await candidateModels(key);
  const today = new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
  const request = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: buildPrompt(spec, today) }] }],
    tools: [{ google_search: {} }],
    generationConfig: { temperature: 0.2 },
  });
  let g: Response | null = null, model = "", failure = "", detail = "";
  for (const m of models) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
      method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" }, body: request,
    });
    if (r.ok) { g = r; model = m; break; }
    const info = geminiError(r.status, await r.text().catch(() => ""));
    if (!failure) { failure = info.message; detail = `${m} → ${info.detail}`; }
    if (!info.tryNext) break;   // clé invalide, requête refusée… : inutile d'essayer un autre modèle
  }
  if (!g) {
    // L'essai raté ne compte pas dans le délai de 2 minutes.
    await fetch(`${url}/rest/v1/ai_estimate_log?agent_id=eq.${body.agent_id}&at=gte.${encodeURIComponent(new Date(Date.now() - 120e3).toISOString())}`, {
      method: "DELETE", headers: { "apikey": service, "Authorization": `Bearer ${service}` },
    }).then((r) => r.body?.cancel()).catch(() => {});
    return json({ error: failure || "Gemini n'a pas répondu.", detail }, 502, origin);
  }
  const out = await g.json();
  const cand = out?.candidates?.[0];
  const text = (cand?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("");
  let data;
  try { data = parseEstimate(text); } catch { return json({ error: "L'IA n'a pas donné d'estimation exploitable : réessaie." }, 502, origin); }
  const meta = cand?.groundingMetadata ?? {};
  const sources = (meta.groundingChunks ?? []).slice(0, 8)
    .map((c: { web?: { uri?: string; title?: string } }) => ({ title: clean(c.web?.title, 80), uri: String(c.web?.uri ?? "") }))
    .filter((s: { uri: string }) => /^https:\/\//.test(s.uri));
  const queries = (meta.webSearchQueries ?? []).slice(0, 6).map((q: string) => clean(q, 120)).filter(Boolean);

  const row = { agent_id: body.agent_id, created_at: new Date().toISOString(), model, data, sources, queries };
  const save = await fetch(`${url}/rest/v1/ai_estimates?on_conflict=agent_id`, {
    method: "POST",
    headers: { "apikey": service, "Authorization": `Bearer ${service}`, "Content-Type": "application/json", "Prefer": "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(row),
  });
  await save.body?.cancel();
  return json(row, 200, origin);
}

// deno-lint-ignore no-explicit-any
if (typeof (globalThis as any).Deno !== "undefined") Deno.serve(handler);
