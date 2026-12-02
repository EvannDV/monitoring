/* Affichage du bilan de santé : anneau de score, points vérifiés, fiche technique.
   Utilisé dans l'app (propriétaire) et sur la page publique du certificat. */
import { h, icon, fmt, dateOnly } from "./ui.js";
import { healthScore, fmtSize } from "./valuation.js";

const NS = "http://www.w3.org/2000/svg";

export function scoreRing(score, grade, size = 148) {
  const R = 62, C = 2 * Math.PI * R;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 148 148");
  const defs = document.createElementNS(NS, "defs");
  const id = "ring" + Math.random().toString(36).slice(2, 8);
  const lg = document.createElementNS(NS, "linearGradient");
  lg.setAttribute("id", id);
  for (const [o, c] of [["0", "#7dd3fc"], [".45", "#a5b4fc"], [".8", "#f0abfc"], ["1", "#fda4af"]]) {
    const s = document.createElementNS(NS, "stop"); s.setAttribute("offset", o); s.setAttribute("stop-color", c); lg.append(s);
  }
  defs.append(lg); svg.append(defs);
  const circle = (cls) => {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", "74"); c.setAttribute("cy", "74"); c.setAttribute("r", String(R));
    c.setAttribute("fill", "none"); c.setAttribute("stroke-width", "9"); c.setAttribute("stroke-linecap", "round");
    c.setAttribute("class", cls);
    return c;
  };
  const track = circle("track"), arc = circle("arc");
  arc.setAttribute("stroke", `url(#${id})`);
  arc.setAttribute("stroke-dasharray", String(C));
  arc.setAttribute("stroke-dashoffset", String(C));
  svg.append(track, arc);
  requestAnimationFrame(() => requestAnimationFrame(() => arc.setAttribute("stroke-dashoffset", String(C * (1 - score / 100)))));
  const el = h("div", { class: "score", style: { width: size + "px", height: size + "px" } }, svg,
    h("div", { class: "center" }, h("strong", { class: "num", text: String(score) }), h("span", { text: grade })));
  return el;
}

export function healthItems(items) {
  return h("div", { class: "health-items" }, items.map((it) =>
    h("div", { class: "health-item " + it.status },
      h("span", { class: "h-dot" }, icon(it.status === "good" ? "check" : it.status === "warn" ? "alert" : "x")),
      h("span", { text: it.label }),
      h("span", { class: "h-text", text: it.text }))));
}

/** Fiche détaillée à partir des données du certificat (ou du même format construit côté app). */
export function detailCards(d) {
  const hw = d.hardware || {}, sys = d.system || {}, t = d.temps || {}, b = d.battery, bench = d.benchmark;
  const kv = (rows) => h("div", { class: "kv" }, rows.filter((r) => r && r[1] != null && r[1] !== "").flatMap(([k, v]) => [h("div", { text: k }), h("div", null, v)]));
  const gpus = (hw.gpus || []).map((g) => (typeof g === "string" ? g : g?.name)).filter((n) => n && !/microsoft basic|parsec|virtual/i.test(n));
  const cards = [];
  cards.push(h("div", { class: "card" }, head("Configuration", "cpu"), kv([
    ["Type", sys.laptop ? "Ordinateur portable" : "PC fixe"],
    ["Processeur", hw.cpu ? clean(hw.cpu) + (hw.cores ? ` · ${hw.cores} cœurs / ${hw.threads} threads` : "") : null],
    ["Carte graphique", gpus.length ? gpus.map(clean).join(" + ") : null],
    ["Mémoire", hw.ram_bytes ? `${Math.round(hw.ram_bytes / 1024 ** 3)} Go${hw.ram_mts ? ` · ${hw.ram_mts} MT/s` : ""}${hw.ram_sticks ? ` · ${hw.ram_sticks} barrette(s)` : ""}` : null],
    ["Carte mère", hw.board || null],
    ["Windows", sys.windows ? sys.windows + (sys.windows_activated === true ? " · activé" : sys.windows_activated === false ? " · NON activé" : "") : null],
    ["N° de série", sys.serial_hint || null],
  ])));
  if ((d.disks || []).length) {
    cards.push(h("div", { class: "card" }, head("Stockage", "disk"), h("div", { class: "stack", style: { gap: "16px" } }, d.disks.map((x) => {
      const life = x.wear_pct != null ? Math.max(0, 100 - x.wear_pct) : null;
      return h("div", { class: "stack", style: { gap: "8px" } },
        h("div", { class: "row" }, h("strong", { text: x.name || "Disque" }), h("span", { class: "spacer" }),
          h("span", { class: "badge", text: [x.type, x.bus, fmtSize(x.size)].filter(Boolean).join(" · ") })),
        life != null ? h("div", { class: "bar" + (life < 30 ? " crit" : life < 60 ? " warn" : "") }, h("span", { style: { width: life + "%" } })) : null,
        h("div", { class: "small muted", text: [
          life != null ? `Durée de vie restante : ${life} %` : null,
          x.power_on_hours != null ? `${fmt(x.power_on_hours)} h d'utilisation` : null,
          x.health === "ok" ? "aucune erreur signalée" : x.health === "warning" ? "avertissement de santé" : x.health === "unhealthy" ? "DÉFAILLANCE signalée" : null,
          (x.read_errors > 0 || x.write_errors > 0) ? `${(x.read_errors || 0) + (x.write_errors || 0)} erreur(s) non corrigée(s)` : null,
        ].filter(Boolean).join(" · ") }));
    }))));
  }
  if (b) {
    const health = b.wear_pct != null ? Math.round(100 - b.wear_pct) : null;
    cards.push(h("div", { class: "card" }, head("Batterie", "battery"),
      health != null ? h("div", { class: "stack", style: { gap: "10px" } },
        h("div", { class: "kpi" }, h("span", { class: "k", text: "Capacité restante" }), h("span", { class: "v", text: health + " %" })),
        h("div", { class: "bar" + (health < 60 ? " crit" : health < 80 ? " warn" : "") }, h("span", { style: { width: health + "%" } })),
        h("div", { class: "small muted", text: [b.full_mwh && b.design_mwh ? `${fmt(b.full_mwh / 1000, 1)} Wh sur ${fmt(b.design_mwh / 1000, 1)} Wh d'origine` : null, b.cycles ? `${fmt(b.cycles)} cycles de charge` : null].filter(Boolean).join(" · ") })) : h("p", { class: "muted", text: "Non mesurée" })));
  }
  cards.push(h("div", { class: "card" }, head("Températures", "temp"), h("div", { class: "kpis" },
    kpi("Processeur au repos", t.idle_cpu, "°C"), kpi("Processeur en pleine charge", t.load_cpu_max, "°C"),
    t.idle_gpu != null ? kpi("Carte graphique au repos", t.idle_gpu, "°C") : null,
    t.max_cpu_7d != null ? kpi("Processeur, max sur 7 jours", t.max_cpu_7d, "°C") : null,
    t.max_gpu_7d != null ? kpi("Carte graphique, max sur 7 jours", t.max_gpu_7d, "°C") : null),
    t.cpu_thermal_throttle ? h("div", { class: "callout warn", style: { marginTop: "14px" } }, icon("alert"), h("span", { text: "Le processeur a ralenti pour ne pas surchauffer pendant le test : refroidissement à vérifier." })) : null));
  if (bench) {
    cards.push(h("div", { class: "card" }, head("Performances mesurées", "gauge"), h("div", { class: "kpis" },
      kpi("Processeur, 1 cœur", bench.cpu_single, "pts"), kpi("Processeur, tous les cœurs", bench.cpu_multi, "pts"),
      kpi("Mémoire", bench.mem_bw, "Go/s"), kpi("Disque, lecture", bench.disk_read, "Mo/s"), kpi("Disque, écriture", bench.disk_write, "Mo/s"))));
  }
  return cards;
}

export function summaryFromHealth(agent) {
  // Même format que le certificat, à partir des données de l'app (pour l'aperçu du propriétaire).
  const he = agent.health || {};
  const sys = he.system || {};
  return {
    measured_at: agent.health_at,
    system: { ...sys, serial: undefined, serial_hint: sys.serial ? "••••" + String(sys.serial).slice(-4) : null },
    hardware: agent.inventory?.hardware || {},
    disks: he.disks || [], battery: he.battery || null, temps: he.temps || {}, benchmark: he.benchmark || null,
  };
}

export { healthScore, dateOnly };

const clean = (s) => String(s).replace(/\((tm|r)\)/gi, "").replace(/\s+cpu @.*$/i, "").replace(/\s+/g, " ").trim();
const head = (title, ico) => h("div", { class: "card-head" }, h("span", { class: "ico" }, icon(ico)), h("h2", { text: title }));
function kpi(label, v, unit) {
  if (v == null) return null;
  return h("div", { class: "kpi" }, h("span", { class: "k", text: label }), h("span", { class: "v" }, fmt(v), h("small", { text: unit })));
}
