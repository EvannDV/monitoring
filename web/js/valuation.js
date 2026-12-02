/* Estimations : valeur de revente, meilleure upgrade pour un budget, garantie, score de santé.
   Fonctions pures (testables sans navigateur). Les prix viennent de data/prices.json. */

let pricesPromise = null;
export function loadPrices() {
  pricesPromise ??= fetch(new URL("../data/prices.json", import.meta.url), { cache: "no-cache" }).then((r) => {
    if (!r.ok) throw new Error("Table de prix indisponible");
    return r.json();
  });
  return pricesPromise;
}

// ------------------------------------------------------------------ prix du marché (eBay France, relevés par la fonction « market »)

/** Une annonce affichée se vend en moyenne ~10 % sous son prix : on estime un prix de vente réel. */
export const SALE_FACTOR = 0.9;
const MIN_SAMPLES = 5, FRESH_DAYS = 10;

/** Charge les prix du marché (table publique market_prices) : Map clé → ligne. */
export async function loadMarket(client) {
  try {
    const { data, error } = await client.from("market_prices").select("key,median,p25,p75,samples,new_median,new_samples,updated_at,source").gt("samples", 0);
    if (error) throw error;
    return new Map((data || []).map((r) => [r.key, r]));
  } catch { return new Map(); }
}

const fresh = (r, now = Date.now()) => r && r.updated_at && now - new Date(r.updated_at).getTime() < FRESH_DAYS * 864e5;
export function marketRow(market, key) {
  const r = market?.get(key);
  return fresh(r) && r.samples >= MIN_SAMPLES && r.median > 0 ? r : null;
}

/** Prix de revente d'une pièce : marché si assez d'annonces récentes, sinon table de référence. */
function resale(market, kind, e) {
  const r = marketRow(market, `${kind}:${e.match}`);
  return r ? { value: Math.round(r.median * SALE_FACTOR), source: "market", samples: r.samples, at: r.updated_at }
           : { value: e.used, source: "table" };
}

export function brand(m) {
  if (!m || /to be filled|default string|system manufacturer|^o\.?e\.?m/i.test(m)) return null;
  const known = [[/asustek|^asus/i, "ASUS"], [/micro-star|^msi/i, "MSI"], [/gigabyte/i, "Gigabyte"], [/asrock/i, "ASRock"], [/hewlett|^hp\b/i, "HP"], [/lenovo/i, "Lenovo"], [/dell/i, "Dell"], [/acer/i, "Acer"], [/microsoft/i, "Microsoft"], [/samsung/i, "Samsung"], [/razer/i, "Razer"], [/medion/i, "Medion"], [/huawei/i, "Huawei"]];
  const k = known.find(([re]) => re.test(m));
  return k ? k[1] : m.replace(/,? ?(inc\.?|co\.?,? ltd\.?|corporation|international|computer)$/i, "").trim();
}
const GENERIC_MODEL = /system product name|to be filled|default string|^ms-\w+$|^\s*$|^\d+$/i;
export const usableModel = (m) => !!m && !GENERIC_MODEL.test(m);
/** Même clé que la fonction « market » (supabase/functions/market/index.ts). */
export const laptopKey = (b, m) => "laptop:" + `${b || ""} ${m || ""}`.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

// ------------------------------------------------------------------ reconnaissance des pièces

const clean = (s) => String(s || "").toLowerCase().replace(/\((tm|r|c)\)|™|®/g, " ").replace(/\s+/g, " ").trim();

export const isIntegratedGpu = (name) => /intel\(r\)? (uhd|hd|iris)|intel (uhd|hd|iris|arc graphics$)|radeon\(tm\) graphics|radeon graphics|radeon vega \d+ graphics|radeon \d{3}m|microsoft basic|parsec|virtual|remote|meta|dameware|citrix|vmware/i.test(name || "");

function best(list, name) {
  const n = clean(name).replace(/-/g, " ").replace(/\bgeforce\b|\bnvidia\b|\bamd\b|\bradeon\b|\bintel\b/g, " ").replace(/\s+/g, " ");
  let found = null;
  for (const e of list) {
    const k = e.match.replace(/-/g, " ");
    if (new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^0-9])`).test(n) && (!found || k.length > found.match.length)) found = e;
  }
  return found;
}

export function matchGpu(prices, name) {
  if (!name || isIntegratedGpu(name)) return null;
  return best(prices.gpus, name);
}

export function matchLaptopGpu(prices, name) {
  if (!name || isIntegratedGpu(name)) return null;
  return best(prices.laptop_gpus, name);
}

export function matchCpu(prices, name) {
  const n = clean(name).replace(/core\(tm\)|cpu @.*$|processor|\d+-core/g, " ");
  // « Intel Core i5-12400F » → « i5-12400f » ; « Core Ultra 7 265K » → « ultra 7 265k » ; « Ryzen 7 5800X3D » → « 5800x3d ».
  let found = null;
  for (const e of prices.cpus) {
    const k = e.match;
    const re = new RegExp(`(^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(f|kf|ks|t|s)?($|[^a-z0-9])`);
    if (re.test(n) && (!found || k.length > found.match.length)) found = e;
  }
  return found;
}

export function isMobileCpu(name) {
  const n = clean(name);
  return /\b\d{4,5}(u|h|hs|hx|hk|p|v|y)\b/.test(n) || /ultra [579] \d{3}(h|u|v|hx)\b/.test(n) || /ryzen ai/.test(n);
}

// ------------------------------------------------------------------ description du PC

/** Assemble les données utiles à partir de l'inventaire, du bilan de santé et de l'achat. */
export function pcFrom({ hardware = {}, health = {}, purchase = {}, disksLive = null } = {}) {
  const sys = health.system || {};
  const gpus = (hardware.gpus || []).map((g) => (typeof g === "string" ? g : g?.name)).filter(Boolean);
  const year = purchase.date ? new Date(purchase.date).getFullYear() : purchase.year
    || (hardware.bios_date ? new Date(hardware.bios_date).getFullYear() : null);
  const disks = (health.disks?.length ? health.disks : hardware.disks || []).map((d) => ({ ...d }));
  let freePct = null;
  const sysDisk = (disksLive || []).find((d) => /^c:/i.test(d.name || ""));
  if (sysDisk?.total) freePct = (sysDisk.free / sysDisk.total) * 100;
  return {
    cpu: hardware.cpu || null,
    gpus,
    ramBytes: Number(hardware.ram_bytes) || 0,
    ramMts: parseInt(hardware.ram_mts, 10) || null,
    disks,
    laptop: sys.laptop === true || isMobileCpu(hardware.cpu) || gpus.some((g) => /laptop|mobile|max-q/i.test(g)),
    battery: health.battery || null,
    temps: health.temps || {},
    windowsActivated: sys.windows_activated ?? null,
    manufacturer: sys.manufacturer || null,
    model: sys.model || null,
    serial: sys.serial || null,
    year,
    yearEstimated: !purchase.date && !purchase.year,
    purchase,
    freePct,
  };
}

const ddr = (pc) => (pc.ramMts && pc.ramMts >= 4400 ? "ddr5" : "ddr4");
const gb = (bytes) => Math.round(bytes / 1024 ** 3);
const tb = (bytes) => (bytes || 0) / 1e12;
const round10 = (v) => Math.max(0, Math.round(v / 10) * 10);

// ------------------------------------------------------------------ valeur de revente

export function estimateValue(pc, prices, now = new Date(), market = null) {
  const parts = [], adjustments = [];
  let total = 0, unknown = 0;
  const add = (label, name, value, known = true, price = null) => {
    parts.push({ label, name, value: Math.round(value), known, source: price?.source || null, samples: price?.samples || null });
    total += value; if (!known) unknown++;
  };

  if (pc.laptop) {
    // Portable : la valeur suit surtout la carte graphique (ou l'âge pour les portables sans carte dédiée).
    const lg = pc.gpus.map((g) => matchLaptopGpu(prices, g)).find(Boolean);
    const lm = usableModel(pc.model) ? marketRow(market, laptopKey(brand(pc.manufacturer), pc.model)) : null;
    if (lm) add("Portable", `${brand(pc.manufacturer) || ""} ${pc.model}`.trim() + " (même modèle)", lm.median * SALE_FACTOR, true, { source: "market", samples: lm.samples, at: lm.updated_at });
    else if (lg) add("Portable", `équipé ${lg.name}`, lg.base);
    else {
      const y = pc.year || now.getFullYear() - 5;
      const tier = prices.laptop_igpu.find((t) => y >= t.from);
      add("Portable", `sans carte graphique dédiée (${pc.year ? "≈ " + y : "année inconnue"})`, tier.base, !!pc.year);
    }
    const ram = gb(pc.ramBytes);
    // Le prix du même modèle inclut déjà sa mémoire et son SSD d'origine.
    if (!lm) {
      if (ram > 16) add("Mémoire", `${ram} Go`, (ram - 16) * prices.ram_per_gb[ddr(pc)].used * 0.6);
      else if (ram && ram < 8) add("Mémoire", `${ram} Go (peu)`, -40);
      const ssd = pc.disks.filter((d) => d.type !== "HDD").reduce((s, d) => s + tb(d.size), 0);
      if (ssd > 0.6) add("Stockage", `${ssd.toFixed(1).replace(".0", "")} To SSD`, (ssd - 0.5) * prices.ssd_per_tb.used);
    }
    const wear = pc.battery?.wear_pct;
    if (wear >= 40) adjustments.push({ pct: -15, text: `Batterie très usée (${Math.round(wear)} % de capacité perdue)` });
    else if (wear >= 25) adjustments.push({ pct: -8, text: `Batterie usée (${Math.round(wear)} % de capacité perdue)` });
    else if (wear != null) adjustments.push({ pct: 0, text: `Batterie en bon état (${Math.round(wear)} % d'usure)`, good: true });
  } else {
    const cpu = matchCpu(prices, pc.cpu);
    if (cpu) { const r = resale(market, "cpu", cpu); add("Processeur", cpu.name, r.value, true, r); }
    else if (pc.cpu) add("Processeur", pc.cpu, 40, false);
    const g = pc.gpus.map((n) => matchGpu(prices, n)).filter(Boolean);
    for (const x of g) { const r = resale(market, "gpu", x); add("Carte graphique", x.name, r.value, true, r); }
    if (!g.length && pc.gpus.some((n) => !isIntegratedGpu(n))) add("Carte graphique", pc.gpus.find((n) => !isIntegratedGpu(n)), 40, false);
    const ram = gb(pc.ramBytes);
    if (ram) add("Mémoire", `${ram} Go ${ddr(pc).toUpperCase()}`, ram * prices.ram_per_gb[ddr(pc)].used);
    for (const d of pc.disks) {
      if (!d.size) continue;
      const v = tb(d.size) * (d.type === "HDD" ? prices.hdd_per_tb.used : prices.ssd_per_tb.used);
      add("Stockage", `${d.name || d.type || "Disque"} (${fmtSize(d.size)})`, Math.max(5, v));
    }
    const socket = cpu?.socket || "other";
    add("Reste du PC", "carte mère, alimentation, boîtier, refroidissement", prices.platform[socket] ?? prices.platform.other);
  }

  // État : relevé par l'agent.
  for (const d of pc.disks) {
    if (d.health === "unhealthy" || d.read_errors > 0 || d.write_errors > 0) adjustments.push({ pct: -12, text: `Disque ${d.name || ""} signalé défaillant : à remplacer avant la vente` });
    else if (d.wear_pct >= 50) adjustments.push({ pct: -5, text: `SSD ${d.name || ""} usé à ${d.wear_pct} %` });
  }
  if (pc.temps.cpu_thermal_throttle || pc.temps.load_cpu_max >= 95) adjustments.push({ pct: -5, text: "Le processeur chauffe trop sous charge (dépoussiérage ou pâte thermique conseillés)" });
  if (pc.windowsActivated === false) adjustments.push({ eur: -20, text: "Windows non activé" });
  else if (pc.windowsActivated === true) adjustments.push({ eur: 0, text: "Windows activé", good: true });

  let mid = total;
  for (const a of adjustments) mid = mid * (1 + (a.pct || 0) / 100) + (a.eur || 0);
  const spread = unknown ? 0.2 : 0.1;
  const out = {
    laptop: pc.laptop, parts, adjustments,
    mid: round10(mid), low: round10(mid * (1 - spread)), high: round10(mid * (1 + spread)),
    confidence: unknown ? "faible" : parts.some((p) => p.source === "market") ? "bonne" : pc.laptop ? "moyenne" : "moyenne",
    updated: prices.updated,
    market: summarizeSources(parts, market),
  };
  if (pc.purchase?.price > 0) out.retainedPct = Math.round((out.mid / pc.purchase.price) * 100);
  return out;
}

function summarizeSources(parts, market) {
  const m = parts.filter((p) => p.source === "market");
  const dates = [...(market?.values() || [])].map((r) => r.updated_at).filter(Boolean).sort();
  return { parts: m.length, samples: m.reduce((s, p) => s + (p.samples || 0), 0), at: dates.length ? dates[dates.length - 1] : null };
}

// ------------------------------------------------------------------ meilleure upgrade

/* Modèle de goulot simple : un processeur d'indice c « alimente » au mieux une carte d'indice 1,6·c − 30
   (Ryzen 7 9800X3D → RTX 5090 ; Ryzen 5 3600 → RTX 3070 ; i5-8400 → GTX 1080). La performance obtenue
   est un minimum « doux » entre la carte et ce que le processeur peut alimenter. */
const gpuUsable = (cpuPerf) => Math.max(5, 1.6 * cpuPerf - 30);
const cpuNeeded = (gpuPerf) => (gpuPerf + 30) / 1.6;
const effective = (cpuPerf, gpuPerf) => (gpuPerf ** -4 + gpuUsable(cpuPerf) ** -4) ** -0.25;

/** market : « new » (pièces encore vendues neuves) ou « used » (tout, au prix d'occasion). */
export function bestUpgrades(pc, prices, budget, mode = "new", market = null) {
  const out = [];
  let hint = null;   // si rien ne rentre dans le budget : le premier palier intéressant
  const ramGb = gb(pc.ramBytes);
  const kind = ddr(pc);
  const hasSsd = pc.disks.some((d) => d.type === "SSD" || d.bus === "NVMe");
  const hasHdd = pc.disks.some((d) => d.type === "HDD");

  // Stockage : le gain le plus visible sur un vieux PC.
  if (hasHdd && !hasSsd) {
    const cost = Math.round(prices.ssd_per_tb.new);
    out.push({ kind: "ssd", priority: 100, title: "Un SSD de 1 To", cost, net: cost,
      gain: "Démarrage et ouverture des applis 5 à 10× plus rapides", detail: "Ton PC démarre sur un disque dur mécanique : c'est le changement le plus spectaculaire." });
  } else if (pc.freePct != null && pc.freePct < 10) {
    const cost = Math.round(prices.ssd_per_tb.new * 2 * 0.8);
    out.push({ kind: "ssd", priority: 60, title: "Un SSD de 2 To en plus", cost, net: cost,
      gain: "De la place pour tes jeux et un PC plus fluide", detail: `Ton disque système est plein à ${Math.round(100 - pc.freePct)} %.` });
  }

  // Mémoire.
  if (ramGb && ramGb < 16) {
    const cost = Math.round((16 - ramGb) * prices.ram_per_gb[kind].new * 1.1);
    out.push({ kind: "ram", priority: 90, title: `Passer à 16 Go de mémoire (${kind.toUpperCase()})`, cost, net: cost,
      gain: "Fini les ralentissements avec plusieurs applis ou un jeu récent", detail: `Tu as ${ramGb} Go : c'est trop juste aujourd'hui.` });
  } else if (ramGb === 16 && !pc.laptop) {
    const cost = Math.round(32 * prices.ram_per_gb[kind].new);
    out.push({ kind: "ram", priority: 35, title: `Passer à 32 Go (${kind.toUpperCase()})`, cost, net: Math.max(0, cost - Math.round(16 * prices.ram_per_gb[kind].used)),
      resale: Math.round(16 * prices.ram_per_gb[kind].used),
      gain: "Plus confortable pour les gros jeux, le streaming et le montage", detail: "16 Go suffisent encore, mais certains jeux récents en demandent plus." });
  }

  if (!pc.laptop) {
    const cpu = matchCpu(prices, pc.cpu);
    const gpu = pc.gpus.map((n) => matchGpu(prices, n)).filter(Boolean).sort((a, b) => b.perf - a.perf)[0] || null;
    const cpuPerf = cpu?.perf ?? 45, gpuPerf = gpu?.perf ?? 8;
    const now = effective(cpuPerf, gpuPerf);
    // Prix d'achat : marché (annonces neuves ou d'occasion en cours) si disponible, sinon table.
    const priceOf = (e, kind = "gpu") => {
      const r = market?.get(`${kind}:${e.match}`);
      const ok = r && r.updated_at && Date.now() - new Date(r.updated_at).getTime() < FRESH_DAYS * 864e5;
      if (mode === "used") return ok && r.samples >= MIN_SAMPLES ? r.median : e.used;
      return ok && r.new_samples >= 3 && r.new_median ? r.new_median : e.new;
    };
    const buyable = (e) => priceOf(e) != null;

    // Carte graphique.
    const gpuOld = gpu ? resale(market, "gpu", gpu).value : 0;
    const gpuCands = prices.gpus
      .filter((e) => buyable(e) && e.perf > gpuPerf * 1.2)
      .map((e) => {
        const cost = priceOf(e), net = cost - gpuOld;
        const gainPct = Math.round((effective(cpuPerf, e.perf) / now - 1) * 100);
        return { e, cost, net, gainPct };
      })
      .filter((c) => c.gainPct >= 20);
    const cheapest = gpuCands.slice().sort((a, b) => a.net - b.net)[0];
    if (cheapest && cheapest.net > budget) hint = { budget: Math.ceil(cheapest.net / 10) * 10, title: `Carte graphique ${cheapest.e.name}`, gain: `≈ +${cheapest.gainPct} % en jeu` };
    gpuCands.splice(0, gpuCands.length, ...gpuCands.filter((c) => c.net <= budget).sort((a, b) => b.gainPct - a.gainPct || a.net - b.net));
    if (gpuCands.length) {
      const top = gpuCands[0];
      const value = gpuCands.slice().sort((a, b) => b.gainPct / Math.max(50, b.net) - a.gainPct / Math.max(50, a.net))[0];
      for (const c of value === top ? [top] : [top, value]) {
        out.push({ kind: "gpu", priority: 50 + Math.min(40, c.gainPct / 3), title: `Carte graphique ${c.e.name}`, cost: c.cost, resale: gpuOld || undefined, net: Math.max(0, c.net),
          gain: `≈ +${c.gainPct} % d'images par seconde en jeu`, used: mode === "used",
          detail: (c === value && c !== top ? "Meilleur rapport gain / prix. " : "") + `Prévois une alimentation d'au moins ${c.e.psu} W.` });
      }
    }

    // Processeur, sur la même carte mère.
    if (cpu) {
      const cpuOld = resale(market, "cpu", cpu).value;
      const cands = prices.cpus
        .filter((e) => priceOf(e, "cpu") != null && e.socket === cpu.socket && e.perf >= cpu.perf * 1.1)
        .map((e) => {
          const cost = priceOf(e, "cpu"), net = cost - cpuOld;
          const gainPct = Math.round((effective(e.perf, gpuPerf) / now - 1) * 100);
          return { e, cost, net, gainPct };
        })
        .filter((c) => c.net <= budget && c.gainPct >= 10)
        .sort((a, b) => b.gainPct - a.gainPct || a.net - b.net);
      if (cands.length) {
        const c = cands[0];
        out.push({ kind: "cpu", priority: 45 + Math.min(40, c.gainPct / 3), title: `Processeur ${c.e.name}`, cost: c.cost, resale: cpuOld, net: Math.max(0, c.net),
          gain: `≈ +${c.gainPct} % en jeu (ton processeur freine ta carte graphique)`, used: mode === "used",
          detail: `Se monte sur ta carte mère actuelle (${cpu.socket}) : pense à mettre le BIOS à jour avant.` });
      }
      // Changement de plateforme si le socket est en fin de vie et que le budget le permet.
      if (!cands.length && ["AM4", "LGA1200", "LGA1151", "other"].includes(cpu.socket) && cpuPerf < cpuNeeded(gpuPerf)) {
        const target = prices.cpus.find((e) => e.name === prices.platform_new.AM5.cpu);
        const ramCost = Math.round(32 * prices.ram_per_gb.ddr5.new);
        const cost = (priceOf(target, "cpu") ?? target.new ?? target.used) + prices.platform_new.AM5.board + ramCost;
        const resale = cpuOld + prices.platform[cpu.socket] * 0.5 + Math.round(gb(pc.ramBytes) * prices.ram_per_gb[kind].used);
        const gainPct = Math.round((effective(target.perf, gpuPerf) / now - 1) * 100);
        if (cost - resale <= budget && gainPct >= 10)
          out.push({ kind: "platform", priority: 40 + Math.min(30, gainPct / 3), title: `Nouvelle base : ${target.name} + carte mère AM5 + 32 Go DDR5`, cost, resale: Math.round(resale), net: Math.round(cost - resale),
            gain: `≈ +${gainPct} % en jeu, et une plateforme évolutive pour des années`, detail: "Ton processeur actuel limite ta carte graphique et sa carte mère n'accepte plus de modèle plus rapide." });
      }
    }
  }

  const items = out.sort((a, b) => b.priority - a.priority).slice(0, 4);
  return { items, hint: items.some((i) => i.kind === "gpu") ? null : hint };
}

// ------------------------------------------------------------------ garantie

const WARRANTY_SITES = [
  [/dell|alienware/i, "Dell", "https://www.dell.com/support/home/fr-fr"],
  [/hewlett|^hp|omen/i, "HP", "https://support.hp.com/fr-fr/check-warranty"],
  [/lenovo/i, "Lenovo", "https://pcsupport.lenovo.com/fr/fr/warrantylookup"],
  [/asus/i, "ASUS", "https://www.asus.com/fr/support/"],
  [/acer|predator/i, "Acer", "https://www.acer.com/fr-fr/support"],
  [/micro-star|msi/i, "MSI", "https://fr.msi.com/support"],
  [/microsoft|surface/i, "Microsoft", "https://support.microsoft.com/surface"],
  [/gigabyte|aorus/i, "Gigabyte", "https://www.gigabyte.com/fr/Support"],
  [/samsung/i, "Samsung", "https://www.samsung.com/fr/support/"],
  [/razer/i, "Razer", "https://mysupport.razer.com/"],
];

const addYears = (d, y) => { const x = new Date(d); x.setFullYear(x.getFullYear() + y); return x; };

export function warranty(pc, now = new Date()) {
  const date = pc.purchase?.date ? new Date(pc.purchase.date) : null;
  const cond = pc.purchase?.condition || null;
  // PC monté soi-même : le « fabricant » est celui de la carte mère, pas d'une marque de PC.
  const custom = !pc.laptop && !/dell|alienware|hewlett|^hp|lenovo|acer|medion|microsoft|apple|samsung/i.test(pc.manufacturer || "");
  const site = custom ? null : WARRANTY_SITES.find(([re]) => re.test(pc.manufacturer || ""));
  const res = { known: !!date, items: [], site: site ? { name: site[1], url: site[2] } : null, serial: pc.serial || null };
  if (!date) {
    res.estimate = pc.year ? `Probablement acheté vers ${pc.year} (date du BIOS) : indique la vraie date pour un calcul exact.` : "Indique la date d'achat pour calculer tes garanties.";
    return res;
  }
  const item = (label, until, note) => res.items.push({ label, until, active: until > now, note });
  if (cond === "used_private") {
    item("Garantie légale de conformité", null, "Achat entre particuliers : pas de garantie légale de conformité, seulement la garantie des vices cachés (2 ans après leur découverte).");
  } else if (cond === "used_pro") {
    item("Garantie légale de conformité (occasion chez un pro)", addYears(date, 1), "Au moins 12 mois, souvent 24 : regarde ta facture.");
  } else {
    item("Garantie légale de conformité", addYears(date, 2), "2 ans auprès du vendeur, pour tout produit neuf acheté à un professionnel.");
  }
  if (cond === "new" || !cond) {
    if (!custom) item(`Garantie constructeur${site ? " " + site[1] : ""}`, addYears(date, 2), "Souvent 1 à 3 ans selon le modèle : vérifie avec le numéro de série.");
    else {
      item("Processeur (garantie constructeur habituelle)", addYears(date, 3));
      item("Carte graphique (habituellement 2 à 3 ans)", addYears(date, 2));
      if (pc.disks.some((d) => d.type === "SSD" || d.bus === "NVMe")) item("SSD (souvent 5 ans)", addYears(date, 5));
    }
  }
  return res;
}

// ------------------------------------------------------------------ score de santé (certificat)

export function healthScore(data) {
  const items = [];
  let score = 100;
  const hit = (n) => { score -= n; };
  for (const d of data.disks || []) {
    const name = d.name || "Disque";
    if (d.health === "unhealthy" || d.read_errors > 0 || d.write_errors > 0) { hit(35); items.push({ status: "bad", label: name, text: "Défaillance signalée" }); }
    else if (d.health === "warning") { hit(15); items.push({ status: "warn", label: name, text: "Avertissement de santé" }); }
    else if (d.wear_pct >= 70) { hit(15); items.push({ status: "warn", label: name, text: `Usé à ${d.wear_pct} %` }); }
    else if (d.wear_pct >= 40) { hit(6); items.push({ status: "warn", label: name, text: `Usé à ${d.wear_pct} %` }); }
    else items.push({ status: "good", label: name, text: d.wear_pct != null ? `Santé ${100 - d.wear_pct} %` : "Aucun problème signalé" });
  }
  const b = data.battery;
  if (b?.wear_pct != null) {
    if (b.wear_pct >= 40) { hit(15); items.push({ status: "bad", label: "Batterie", text: `${Math.round(100 - b.wear_pct)} % de sa capacité d'origine` }); }
    else if (b.wear_pct >= 20) { hit(6); items.push({ status: "warn", label: "Batterie", text: `${Math.round(100 - b.wear_pct)} % de sa capacité d'origine` }); }
    else items.push({ status: "good", label: "Batterie", text: `${Math.round(100 - b.wear_pct)} % de sa capacité d'origine` });
  }
  const t = data.temps || {};
  if (t.cpu_thermal_throttle || t.load_cpu_max >= 95) { hit(12); items.push({ status: "bad", label: "Refroidissement", text: "Le processeur surchauffe sous charge" }); }
  else if (t.load_cpu_max >= 88) { hit(5); items.push({ status: "warn", label: "Refroidissement", text: `Processeur à ${Math.round(t.load_cpu_max)} °C sous charge` }); }
  else if (t.load_cpu_max != null) items.push({ status: "good", label: "Refroidissement", text: `Processeur à ${Math.round(t.load_cpu_max)} °C sous charge` });
  const w = data.system?.windows_activated;
  if (w === false) { hit(5); items.push({ status: "warn", label: "Windows", text: "Non activé" }); }
  else if (w === true) items.push({ status: "good", label: "Windows", text: "Activé" });
  score = Math.max(0, Math.min(100, score));
  const grade = score >= 90 ? "Excellent" : score >= 75 ? "Très bon" : score >= 60 ? "Correct" : "À vérifier";
  return { score, grade, items };
}

export function fmtSize(bytes) {
  if (!bytes) return "—";
  const t = bytes / 1e12;
  return t >= 1 ? `${t.toFixed(t >= 10 ? 0 : 1).replace(".0", "")} To` : `${Math.round(bytes / 1e9)} Go`;
}

export const euro = (v) => v == null ? "—" : `${Math.round(v).toLocaleString("fr-FR")} €`;
