/* Éléments partagés autour des sessions de jeu. */
import { h, fmt, duration, dateTime, cover, BOTTLENECK, isNum } from "./ui.js";

/** Colonnes légères (sans les tableaux de frametimes). */
export const SESSION_COLS = "id,agent_id,game_key,game_name,launcher,started_at,ended_at,duration_s,avg_fps,low1_fps,low01_fps," +
  "stutters,max_cpu_temp,max_gpu_temp,bottleneck,gpu_bound_pct,fps_cap,cpu_throttle_pct,gpu_throttle_pct,avg_ping_ms,gpu_driver,label";

export function bottleneckBadge(b) {
  const cls = { gpu: "brand", cpu: "warn", capped: "", balanced: "good" }[b] ?? "";
  return h("span", { class: "badge " + cls, text: (BOTTLENECK[b] || BOTTLENECK.unknown).label, title: (BOTTLENECK[b] || BOTTLENECK.unknown).tip });
}

export function sessionsTable(rows, { agents, showMachine = false, pageSize = 20 } = {}) {
  if (!rows.length) return h("p", { class: "empty", text: "Aucune session enregistrée. Lance un jeu : la session sera résumée automatiquement à la fermeture." });
  const tbody = h("tbody");
  const more = h("button", { type: "button", class: "btn sm", style: { marginTop: "12px" } });
  let shown = 0;
  const row = (s) => h("tr", { class: "click", on: { click: () => (location.hash = "#/session/" + s.id) } },
    h("td", null, h("div", { class: "row", style: { gap: "10px", flexWrap: "nowrap" } }, cover(s.game_key, s.game_name, true), h("strong", { text: s.game_name }))),
    showMachine ? h("td", { style: { whiteSpace: "nowrap" }, text: agents?.get(s.agent_id)?.name || "—" }) : null,
    h("td", { class: "muted", style: { whiteSpace: "nowrap" }, text: dateTime(s.started_at) }),
    h("td", { class: "r", text: duration(s.duration_s, true) }),
    h("td", { class: "r", style: { fontWeight: 700 }, text: fmt(s.avg_fps) }),
    h("td", { class: "r", text: fmt(s.low1_fps) }),
    h("td", { class: "r", text: fmt(s.low01_fps) }),
    h("td", { class: "r", text: fmt(s.stutters) }),
    h("td", { class: "r", text: `${fmt(s.max_cpu_temp)} / ${fmt(s.max_gpu_temp)}` }),
    h("td", null, bottleneckBadge(s.bottleneck)),
    h("td", { class: "muted small", text: s.label || s.gpu_driver || "" }));
  const showMore = () => {
    tbody.append(...rows.slice(shown, shown + pageSize).map(row));
    shown = Math.min(rows.length, shown + pageSize);
    more.hidden = shown >= rows.length;
    more.textContent = `Afficher plus (${rows.length - shown} restantes)`;
  };
  more.addEventListener("click", showMore);
  showMore();
  return h("div", null, h("div", { class: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null,
      h("th", { text: "Jeu" }), showMachine ? h("th", { text: "Machine" }) : null, h("th", { text: "Date" }), h("th", { class: "r", text: "Durée" }),
      h("th", { class: "r", text: "FPS moy." }), h("th", { class: "r", text: "1 % low" }), h("th", { class: "r", text: "0,1 % low" }),
      h("th", { class: "r", text: "Saccades" }), h("th", { class: "r", text: "Max °C CPU/GPU" }), h("th", { text: "Analyse" }), h("th", { text: "Note" }))),
    tbody)), more);
}

/**
 * Comparaison avant/après : regroupe les sessions d'un jeu par « contexte »
 * (note libre si présente, sinon version du pilote) et compare à la plus ancienne.
 */
export function compareTable(sessions) {
  const groups = new Map();
  for (const s of [...sessions].sort((a, b) => a.started_at.localeCompare(b.started_at))) {
    const key = s.label || (s.gpu_driver ? "Pilote " + s.gpu_driver : "Sans annotation");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  if (groups.size < 2) {
    return h("p", { class: "muted small", text: "Ajoute une note à tes sessions (« OC +100 MHz », « DLSS Qualité »…) ou change de pilote pour comparer : les sessions sont regroupées par note, sinon par version du pilote." });
  }
  const wavg = (arr, k) => {
    let sw = 0, sv = 0;
    for (const s of arr) if (isNum(s[k])) { sw += s.duration_s; sv += s[k] * s.duration_s; }
    return sw ? sv / sw : null;
  };
  const rows = [...groups.entries()].map(([key, arr]) => ({
    key, n: arr.length, from: arr[0].started_at,
    avg: wavg(arr, "avg_fps"), low1: wavg(arr, "low1_fps"), low01: wavg(arr, "low01_fps"), temp: wavg(arr, "max_gpu_temp"),
  }));
  const base = rows[0];
  const delta = (v, b, higherIsBetter = true) => {
    if (!isNum(v) || !isNum(b) || b === 0) return null;
    const d = ((v - b) / b) * 100;
    if (Math.abs(d) < 0.5) return h("span", { class: "muted small", text: " =" });
    const good = higherIsBetter ? d > 0 : d < 0;
    return h("span", { class: good ? "delta-up small" : "delta-down small", text: ` ${d > 0 ? "+" : ""}${fmt(d, 1)} %` });
  };
  return h("div", { class: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, h("th", { text: "Contexte" }), h("th", { class: "r", text: "Sessions" }),
      h("th", { class: "r", text: "FPS moy." }), h("th", { class: "r", text: "1 % low" }), h("th", { class: "r", text: "0,1 % low" }), h("th", { class: "r", text: "GPU max °C" }))),
    h("tbody", null, rows.map((r, i) => h("tr", null,
      h("td", null, h("strong", { text: r.key }), i === 0 ? h("span", { class: "badge", style: { marginLeft: "8px" }, text: "référence" }) : null,
        h("div", { class: "small muted", text: "depuis le " + new Date(r.from).toLocaleDateString("fr-FR") })),
      h("td", { class: "r", text: String(r.n) }),
      h("td", { class: "r" }, fmt(r.avg), i ? delta(r.avg, base.avg) : null),
      h("td", { class: "r" }, fmt(r.low1), i ? delta(r.low1, base.low1) : null),
      h("td", { class: "r" }, fmt(r.low01), i ? delta(r.low01, base.low01) : null),
      h("td", { class: "r" }, fmt(r.temp), i ? delta(r.temp, base.temp, false) : null))))));
}
