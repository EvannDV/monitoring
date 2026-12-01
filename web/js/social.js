/* Éléments sociaux partagés : avatars, statuts, badges, titres, diagnostic de lag, Boost. */
import { h, icon, fmt, duration, toast, busy, isNum, confirmDialog } from "./ui.js";
import { rpc, state, isAdmin } from "./supa.js";

export const BADGES = {
  noctambule:     ["🦉", "Noctambule", "Jouer après 3 h du matin"],
  leve_tot:       ["🐓", "Lève-tôt", "Lancer une partie entre 5 h et 7 h"],
  pompier:        ["🚒", "Pompier", "GPU au-dessus de 85 °C"],
  fidele:         ["💍", "Fidèle", "100 h sur le même jeu"],
  collectionneur: ["📚", "Collectionneur", "3 jeux Steam installés jamais lancés"],
  pingu:          ["🐧", "Pingu", "Ping moyen au-dessus de 150 ms sur une partie"],
  marathon:       ["🏃", "Marathonien", "Une session de 6 h ou plus"],
  centurion:      ["💯", "Centurion", "100 sessions de jeu"],
  polyvalent:     ["🎲", "Polyvalent", "10 jeux différents en une semaine"],
  fluide:         ["🧈", "Beurre fondu", "1 % low ≥ 85 % du FPS moyen sur 30 min"],
  glacon:         ["🧊", "Glaçon", "GPU sous 60 °C pendant 1 h de jeu"],
  overclockeur:   ["⚡", "Overclockeur", "Une session annotée OC ou undervolt"],
  increvable:     ["🔋", "Increvable", "PC allumé 7 jours d'affilée"],
  chrono:         ["⏱️", "Chrono", "Participer à un défi benchmark"],
  boost:          ["🚀", "Turbo", "Utiliser le bouton Boost"],
};

export const TITLES = {
  volcan:     ["🌋", "Le Volcan", "PC le plus chaud de la semaine", (v) => `${fmt(v)} °C`],
  increvable: ["🔋", "L'Increvable", "Plus long uptime sans redémarrer", (v) => duration(v)],
  no_life:    ["🧟", "No-life de la semaine", "Le plus de temps de jeu", (v) => duration(v, true)],
  touriste:   ["🏖️", "Le Touriste", "Le moins de temps de jeu (mais il a joué !)", (v) => duration(v, true)],
  escargot:   ["🐌", "L'Escargot", "Pire ping de la semaine", (v) => `${fmt(v)} ms`],
  fusee:      ["🚀", "La Fusée", "Meilleurs FPS moyens sur une partie", (v) => `${fmt(v)} FPS`],
  zappeur:    ["📺", "Le Zappeur", "Le plus de jeux différents", (v) => `${fmt(v)} jeux`],
};

export const STATUS = {
  game:    ["play", "En jeu"],
  online:  ["good", "En ligne"],
  afk:     ["warn", "AFK"],
  offline: ["off", "PC éteint"],
};

export function avatar(u, size = 40, status) {
  const el = h("span", { class: "avatar-x" + (status ? " st-" + status : ""), style: { width: size + "px", height: size + "px", fontSize: Math.round(size * 0.45) + "px", background: `linear-gradient(135deg, ${u.color || "#22d3ee"}, ${shade(u.color || "#22d3ee")})` } });
  el.textContent = u.avatar || (u.name || "?").slice(0, 1).toUpperCase();
  el.title = u.name || "";
  return el;
}
function shade(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, (n >> 16) - 60), g = Math.max(0, ((n >> 8) & 255) - 60), b = Math.min(255, (n & 255) + 40);
  return `rgb(${r},${g},${b})`;
}

export function statusLine(m) {
  if (!m) return "PC éteint";
  if (m.status === "game") return `${m.game?.name || "En jeu"}${isNum(m.game?.fps) ? ` · ${fmt(m.game.fps)} FPS` : ""}`;
  if (m.status === "afk") return `AFK depuis ${duration(m.idle_s)}`;
  if (m.status === "online") return "En ligne, pas en jeu";
  return "PC éteint";
}

/** Machine la plus « active » d'un pote. */
export const mainMachine = (u) => (u.machines || []).slice().sort((a, b) => rank(a.status) - rank(b.status))[0];
const rank = (s) => ({ game: 0, online: 1, afk: 2, offline: 3 }[s] ?? 4);

/**
 * Diagnostic de lag lisible par les potes : connexion, températures ou PC saturé ?
 * Renvoie une liste de {level, label, detail}.
 */
export function lagDiagnosis(m) {
  const L = m?.live || {}, out = [];
  if (!m || m.status === "offline") return out;
  const net = [];
  if (L.loss_pct >= 2) net.push(`${fmt(L.loss_pct, 1)} % de perte`);
  if (L.jitter_ms >= 30) net.push(`gigue ${fmt(L.jitter_ms)} ms`);
  if (L.ping_ms >= 120) net.push(`ping ${fmt(L.ping_ms)} ms`);
  if (net.length || (L.net_verdict && !["Ok", "Unknown"].includes(L.net_verdict))) {
    const wifi = L.link === "wifi" ? (isNum(L.wifi_signal) && L.wifi_signal < 60 ? ` — Wi-Fi faible (${fmt(L.wifi_signal)} %)` : " — en Wi-Fi") : "";
    const where = { LocalWifi: "le Wi-Fi", LocalWired: "le réseau local", Isp: "la box / le fournisseur", GameServer: "le serveur du jeu" }[L.net_verdict];
    out.push({ level: "crit", label: "Connexion", detail: (net.join(", ") || "instable") + (where ? ` · en cause : ${where}` : "") + wifi });
  }
  const hot = [];
  if (L.cpu_throttle > 0) hot.push("CPU bridé");
  if (L.gpu_throttle > 0) hot.push("GPU bridé");
  if (L.cpu_temp >= 95) hot.push(`CPU ${fmt(L.cpu_temp)} °C`);
  if (L.gpu_temp >= 87) hot.push(`GPU ${fmt(L.gpu_temp)} °C`);
  if (hot.length) out.push({ level: "warn", label: "Températures", detail: hot.join(", ") });
  const sat = [];
  if (L.cpu_load >= 95) sat.push(`CPU ${fmt(L.cpu_load)} %`);
  if (L.ram_pct >= 92) sat.push(`RAM ${fmt(L.ram_pct)} %`);
  if (L.vram_pct >= 97) sat.push(`VRAM ${fmt(L.vram_pct)} %`);
  if (sat.length) out.push({ level: "warn", label: "PC saturé", detail: sat.join(", ") });
  return out;
}

export function diagChips(m) {
  const d = lagDiagnosis(m);
  if (!m || m.status === "offline") return null;
  if (!d.length) return h("span", { class: "badge good", text: "Tout est au vert" });
  return h("span", { class: "row", style: { gap: "6px" } }, d.map((x) => h("span", { class: "badge " + x.level, title: x.detail, text: x.label })));
}

/** Bouton Boost pour une machine qu'on contrôle (propriétaire ou admin). */
export function boostButton(machine, { big = false } = {}) {
  const on = machine?.live?.boost === true;
  const b = h("button", { type: "button", class: "btn boost" + (big ? " big" : "") + (on ? " on" : "") }, icon("rocket"), on ? "Boost actif" : "Boost");
  b.title = on ? "Désactiver le Boost et tout restaurer" : "Mettre le PC en condition optimale pour jouer";
  b.addEventListener("click", () => busy(b, async () => {
    if (!on && !(await confirmDialog("Activer le Boost ?",
      "Le PC se consacre au jeu : priorité haute et aucun bridage pour le jeu ; toutes les autres applis passent en arrière-plan (priorité basse, mode éco, mémoire libérée) ; OneDrive, Teams, Adobe… en pause ; indexation, Windows Update et SysMain en pause ; plan « Performances ultimes ». Discord, le son et les overlays ne sont pas touchés. Tout est restauré à la fin de la partie ou quand tu l'arrêtes.", "Booster 🚀"))) return;
    await rpc("queue_my_command", { p_agent: machine.id, p_kind: on ? "boost_off" : "boost_on", p_args: {} });
    toast(on ? "Désactivation envoyée (≈ 10 s)." : "Boost envoyé : il s'applique d'ici 10 s, le bilan apparaît sur la page de la machine.");
  }));
  return b;
}

export const canControl = (agent) => isAdmin() || (agent?.owner_id && agent.owner_id === state.user?.id);
