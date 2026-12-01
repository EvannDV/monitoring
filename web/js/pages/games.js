/* Statistiques de joueur : temps de jeu par titre et par semaine, records, sessions. */
import { h, put, icon, cardHead, cover, fmt, duration, dateTime, tween, seg } from "../ui.js";
import { sb, q } from "../supa.js";
import { BarChart } from "../charts.js";
import { SESSION_COLS, sessionsTable } from "../sessions.js";

export async function render(ctx) {
  const since = new Date(Date.now() - 365 * 864e5).toISOString();
  const [rows, agents] = await Promise.all([
    q(sb.from("game_sessions").select(SESSION_COLS).gt("started_at", since).order("started_at", { ascending: false }).limit(3000)),
    q(sb.from("agents").select("id,name").order("name")),
  ]);
  const agentsById = new Map(agents.map((a) => [a.id, a]));

  let machine = "all";
  const content = h("div", { class: "stack", style: { gap: "20px" } });
  const machineSeg = seg([{ value: "all", label: "Toutes les machines" }, ...agents.map((a) => ({ value: a.id, label: a.name }))], "all",
    (v) => { machine = v; paint(); });

  put(ctx.root, 
    h("div", { class: "page-head" },
      h("div", { class: "titles" }, h("h1", null, "Jeux & ", h("span", { class: "grad-text", text: "stats" })),
        h("p", { class: "muted", text: "Temps de jeu, performances et records, détectés automatiquement par l'agent." })),
      agents.length > 1 ? machineSeg : null),
    content);

  function paint() {
    const list = machine === "all" ? rows : rows.filter((r) => r.agent_id === machine);
    content.replaceChildren();
    if (!list.length) {
      content.append(h("div", { class: "card empty" }, h("p", { text: "Aucune partie enregistrée pour l'instant." }),
        h("p", { class: "muted small", text: "Lance un jeu sur un PC équipé de l'agent : FPS, 1 % low, températures et durée seront résumés automatiquement à la fin de la partie." })));
      return;
    }

    const month = list.filter((r) => Date.now() - new Date(r.started_at) < 30 * 864e5);
    const total30 = month.reduce((s, r) => s + r.duration_s, 0);
    const byGame = new Map();
    for (const s of list) {
      const g = byGame.get(s.game_key) || { key: s.game_key, name: s.game_name, time: 0, n: 0, fpsSum: 0, fpsW: 0, best: null, longest: 0, last: s.started_at };
      g.time += s.duration_s; g.n++;
      if (s.avg_fps) { g.fpsSum += s.avg_fps * s.duration_s; g.fpsW += s.duration_s; }
      if (!g.best || (s.avg_fps || 0) > (g.best.avg_fps || 0)) g.best = s;
      g.longest = Math.max(g.longest, s.duration_s);
      byGame.set(s.game_key, g);
    }
    const games = [...byGame.values()].sort((a, b) => b.time - a.time);
    const longest = list.reduce((a, b) => (b.duration_s > a.duration_s ? b : a));
    const bestFps = list.filter((r) => r.duration_s >= 300).reduce((a, b) => ((b.avg_fps || 0) > (a?.avg_fps || 0) ? b : a), null);
    const smoothest = list.filter((r) => r.duration_s >= 600 && r.low1_fps && r.avg_fps).reduce((a, b) => (b.low1_fps / b.avg_fps > (a ? a.low1_fps / a.avg_fps : 0) ? b : a), null);

    const kpi = (label, iconName, value, sub) => {
      const v = h("span", { class: "v num" });
      tween(v, value.n, value.f);
      return h("div", { class: "card kpi" }, h("div", { class: "k" }, icon(iconName), label), v, h("div", { class: "s", text: sub }));
    };

    // Temps de jeu par semaine (12 semaines)
    const weeks = [];
    const monday = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
    const start = monday(Date.now());
    for (let i = 11; i >= 0; i--) {
      const ws = new Date(start); ws.setDate(ws.getDate() - 7 * i);
      weeks.push({ ws, value: 0 });
    }
    for (const s of list) {
      const w = monday(s.started_at).getTime();
      const slot = weeks.find((x) => x.ws.getTime() === w);
      if (slot) slot.value += s.duration_s / 3600;
    }
    const weekHost = h("div");

    content.append(
      h("div", { class: "kpis" },
        kpi("Temps de jeu (30 j)", "clock", { n: total30 / 3600, f: (v) => duration(v * 3600, true) }, `${month.length} session(s)`),
        kpi("Jeu favori", "trophy", { n: games[0].time / 3600, f: (v) => duration(v * 3600, true) }, games[0].name),
        kpi("Plus longue session", "flame", { n: longest.duration_s / 3600, f: (v) => duration(v * 3600, true) }, `${longest.game_name} · ${dateTime(longest.started_at)}`),
        kpi("Jeux joués (1 an)", "gamepad", { n: games.length, f: (v) => String(Math.round(v)) }, `${list.length} sessions au total`)),
      h("div", { class: "grid g2" },
        h("div", { class: "card" }, cardHead("Temps de jeu par semaine", "clock"), weekHost),
        h("div", { class: "card" }, cardHead("Records", "trophy"),
          h("div", { class: "stack" },
            record("Meilleur FPS moyen", bestFps && `${fmt(bestFps.avg_fps)} FPS`, bestFps),
            record("Partie la plus fluide", smoothest && `1 % low = ${fmt((100 * smoothest.low1_fps) / smoothest.avg_fps)} % du FPS moyen`, smoothest),
            record("Marathon", `${duration(longest.duration_s)}`, longest)))),
      h("h2", { text: "Tes jeux" }),
      h("div", { class: "grid g4" }, games.slice(0, 12).map((g) => h("div", { class: "card", style: { padding: 0, overflow: "hidden" } },
        cover(g.key, g.name),
        h("div", { class: "stack", style: { padding: "14px 16px", gap: "8px" } },
          h("strong", { text: g.name }),
          h("div", { class: "row small muted", style: { justifyContent: "space-between" } },
            h("span", { text: `${duration(g.time, true)} · ${g.n} session(s)` }),
            h("span", { text: g.fpsW ? `${fmt(g.fpsSum / g.fpsW)} FPS moy.` : "" })))))),
      h("div", { class: "card" }, cardHead("Toutes les sessions", "list"), sessionsTable(list, { agents: agentsById, showMachine: machine === "all" && agents.length > 1 })));

    const bc = new BarChart(weekHost, { format: (v, axis) => (axis ? fmt(v) + " h" : duration(v * 3600, true)), color: "--s2" });
    bc.setData(weeks.map((w) => ({
      value: w.value,
      label: w.ws.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" }),
      tip: "Semaine du " + w.ws.toLocaleDateString("fr-FR", { day: "numeric", month: "long" }),
    })));
  }

  function record(label, value, s) {
    if (!s) return null;
    return h("a", { href: "#/session/" + s.id, class: "row", style: { flexWrap: "nowrap", color: "inherit", textDecoration: "none" } },
      cover(s.game_key, s.game_name, true),
      h("div", { style: { flex: 1, minWidth: 0 } }, h("div", { class: "small muted", text: label }), h("strong", { text: value }),
        h("div", { class: "small muted", text: `${s.game_name} · ${agentsById.get(s.agent_id)?.name || ""} · ${dateTime(s.started_at)}` })));
  }

  paint();
}
