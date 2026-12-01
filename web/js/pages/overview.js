import { h, put, icon, agentStatus, statusEl, fmt, pct, temp, duration, ago, cover, tween, isNum } from "../ui.js";
import { CFG, listAgents, rpc, sb } from "../supa.js";
import { sparkline } from "../charts.js";

export async function render(ctx) {
  const kpiVals = {};
  const kpi = (id, label, iconName, unit) => {
    const v = h("span", { class: "v num" }, h("span", { text: "—" }), unit ? h("small", { text: unit }) : null);
    kpiVals[id] = { v: v.firstChild, s: h("div", { class: "s" }) };
    return h("div", { class: "card kpi" }, h("div", { class: "k" }, icon(iconName), label), v, kpiVals[id].s);
  };

  const grid = h("div", { class: "machines" }, [1, 2, 3].map(() => h("div", { class: "card skel", style: { height: "250px" } })));
  put(ctx.root, 
    h("div", { class: "page-head" },
      h("div", { class: "titles" },
        h("h1", null, "Vue ", h("span", { class: "grad-text", text: "d'ensemble" })),
        h("p", { class: "muted", text: "Tout ton parc en temps réel : qui joue, qui chauffe, qui est à jour." })),
      h("span", { class: "muted small", id: "ov-updated" })),
    h("div", { class: "kpis" },
      kpi("online", "Machines en ligne", "grid"),
      kpi("playing", "En jeu", "gamepad"),
      kpi("hottest", "Plus chaude", "flame", "°C"),
      kpi("alerts", "Alertes (7 j)", "bell")),
    grid);

  const sparks = new Map();
  let sparkAt = 0;

  ctx.poll(async () => {
    const agents = await listAgents();
    const visible = agents.filter((a) => !a.revoked);
    const st = visible.map((a) => [a, agentStatus(a, CFG.offlineAfterSeconds)]);
    const online = st.filter(([, s]) => s[0] === "good" || s[0] === "play");
    const playing = st.filter(([, s]) => s[0] === "play");
    tween(kpiVals.online.v, online.length, (v) => `${Math.round(v)}/${visible.length}`);
    kpiVals.online.s.textContent = visible.length ? `${visible.length - online.length} hors ligne` : "Aucune machine";
    tween(kpiVals.playing.v, playing.length, (v) => String(Math.round(v)));
    kpiVals.playing.s.textContent = playing.map(([a]) => a.game_name).filter(Boolean).slice(0, 2).join(" · ") || "Personne ne joue";
    const hot = online.map(([a]) => [a, Math.max(a.summary?.cpu_temp ?? 0, a.summary?.gpu_temp ?? 0)]).sort((x, y) => y[1] - x[1])[0];
    tween(kpiVals.hottest.v, hot ? hot[1] : NaN, (v) => (isNum(v) ? fmt(v) : "—"));
    kpiVals.hottest.s.textContent = hot ? hot[0].name : "—";

    if (!visible.length) {
      grid.replaceChildren(h("div", { class: "card empty span-all" },
        h("p", { text: "Aucune machine visible pour l'instant." }),
        h("p", { class: "muted small", text: "Un administrateur doit créer un agent (Utilisateurs & agents → Agents) ou te donner accès à une machine." })));
    } else {
      grid.replaceChildren(...st.map(([a, s]) => card(a, s, sparks)));
    }
    document.getElementById("ov-updated").textContent = "Mis à jour à " + new Date().toLocaleTimeString("fr-FR");

    // Mini-courbes CPU (30 min), rafraîchies chaque minute.
    if (Date.now() - sparkAt > 60e3) {
      sparkAt = Date.now();
      await Promise.all(online.map(async ([a]) => {
        try {
          const rows = await rpc("get_history", { p_agent: a.id, p_minutes: 30 });
          sparks.set(a.id, rows.map((r) => r.cpu_load));
        } catch { /* ignore */ }
      }));
      grid.replaceChildren(...st.map(([a, s]) => card(a, s, sparks)));
    }
  }, 5e3);

  ctx.poll(async () => {
    const { count } = await sb.from("alerts").select("id", { count: "exact", head: true }).gt("ts", new Date(Date.now() - 7 * 864e5).toISOString()).neq("severity", "info");
    tween(kpiVals.alerts.v, count ?? 0, (v) => String(Math.round(v)));
    kpiVals.alerts.s.textContent = count ? "À consulter" : "Rien à signaler";
  }, 60e3);
}

function card(a, st, sparks) {
  const s = a.summary || {}, host = a.host || {};
  const online = st[0] === "good" || st[0] === "play";
  const stat = (k, v, level) => h("div", null, h("span", { class: "k", text: k }), h("span", { class: "v", text: v, style: level ? { color: level } : null }));
  const tcol = (t) => (isNum(t) && t >= 88 ? "var(--crit-ink)" : isNum(t) && t >= 75 ? "var(--warn-ink)" : null);
  const spark = h("div", { class: "machine-spark" });
  const values = sparks.get(a.id);
  if (online && values?.length > 1) sparkline(spark, values, "--s1", 100);

  return h("a", { class: "card machine", href: "#/m/" + a.id },
    h("div", { class: "machine-top" },
      h("div", { class: "titles" },
        h("div", { class: "machine-name", text: a.name }),
        h("div", { class: "machine-sub", text: [host.name, host.os?.replace("Microsoft ", "")].filter(Boolean).join(" · ") || "—" })),
      statusEl(st)),
    a.game_name && online
      ? h("div", { class: "machine-play" }, cover(a.game_key, a.game_name, true),
          h("div", { style: { minWidth: 0, flex: 1 } },
            h("div", { class: "small muted", text: "Joue à" }),
            h("div", { style: { fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, text: a.game_name })),
          h("div", { style: { textAlign: "right" } }, h("div", { class: "num", style: { fontSize: "22px", fontWeight: 800 }, text: fmt(a.game_fps) }), h("div", { class: "small muted", text: "FPS" })))
      : h("div", { class: "small muted", style: { padding: "0 18px" }, text: online ? `Allumé depuis ${duration(host.uptime_s)}` : `Dernier contact ${ago(a.last_seen)}` }),
    online && values?.length > 1 ? h("div", null, h("div", { class: "small dim", style: { padding: "0 18px 4px" }, text: "Charge CPU · 30 min" }), spark) : null,
    h("div", { class: "machine-stats" },
      stat("CPU", online ? pct(s.cpu_load) : "—"),
      stat("CPU °C", online ? temp(s.cpu_temp) : "—", online ? tcol(s.cpu_temp) : null),
      stat("GPU", online ? pct(s.gpu_load) : "—"),
      stat("GPU °C", online ? temp(s.gpu_temp) : "—", online ? tcol(s.gpu_temp) : null)));
}
