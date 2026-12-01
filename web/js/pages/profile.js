/* Profil d'un pote : badges, titres, config, stats. */
import { h, put, icon, cardHead, cover, fmt, ago, duration, dateOnly, bytes, temp } from "../ui.js";
import { rpc } from "../supa.js";
import { avatar, BADGES, TITLES, STATUS, statusLine, mainMachine, diagChips, boostButton } from "../social.js";
import { pingButton } from "../pings.js";

export async function render(ctx, [id]) {
  const p = await rpc("social_profile", { p_user: id });
  if (!p) { put(ctx.root, h("div", { class: "card empty", text: "Profil introuvable." })); return; }
  const board = await rpc("social_board");
  const live = board.find((u) => u.id === id);
  const me = board.find((u) => u.me);
  const myMachine = me && mainMachine(me);
  const status = live?.status || "offline";
  const unlocked = new Map(p.badges.map((b) => [b.badge, b]));

  const k = (label, value) => h("div", { class: "kpi" }, h("span", { class: "k", text: label }), h("span", { class: "v", style: { fontSize: "26px" }, text: value }));

  const banner = h("section", { class: "profile-banner" },
    avatar(p, 96, status),
    h("div", { style: { flex: 1, minWidth: "220px" }, class: "stack" },
      h("h1", { text: p.name }),
      p.bio ? h("p", { class: "muted", text: p.bio }) : null,
      h("div", { class: "row" }, h("span", { class: "status " + STATUS[status][0], text: STATUS[status][1] }),
        status !== "offline" ? h("span", { class: "muted small", text: statusLine(mainMachine(live)) }) : null,
        h("span", { class: "muted small", text: `membre depuis ${dateOnly(p.since)}` }))),
    p.me ? h("a", { class: "btn", href: "#/me" }, icon("sliders"), "Modifier mon profil") : pingButton({ id, name: p.name, color: p.color, avatar: p.avatar, status }));
  banner.style.setProperty("--pb", `linear-gradient(135deg, ${p.color}, transparent 80%)`);

  put(ctx.root, banner,
    h("div", { class: "kpis" },
      h("div", { class: "card" }, k("Temps de jeu total", duration((p.stats?.hours || 0) * 3600, true))),
      h("div", { class: "card" }, k("Sessions", fmt(p.stats?.sessions))),
      h("div", { class: "card" }, k("Jeux différents", fmt(p.stats?.games))),
      h("div", { class: "card" }, k("Badges", `${p.badges.length} / ${Object.keys(BADGES).length}`))),
    h("div", { class: "card" }, cardHead("Badges", "trophy"),
      h("div", { class: "badge-grid" }, Object.entries(BADGES).map(([key, [e, n, d]]) => {
        const b = unlocked.get(key);
        const fresh = b && Date.now() - new Date(b.at) < 3 * 864e5;
        return h("div", { class: "badge-card" + (b ? "" : " locked") + (fresh ? " new" : ""), title: b ? `Débloqué ${ago(b.at)}` : "Pas encore débloqué" },
          h("span", { class: "e", text: e }), h("span", { class: "n", text: n }), h("span", { class: "d", text: d }));
      }))),
    p.titles.length ? h("div", { class: "card" }, cardHead("Titres remportés", "sparkles"),
      h("div", { class: "row" }, p.titles.map((t) => {
        const [e, n, , f] = TITLES[t.title] || ["🏅", t.title, "", (v) => fmt(v)];
        return h("span", { class: "badge", style: { padding: "6px 12px", fontSize: "12.5px" }, title: `Semaine du ${dateOnly(t.week)}` }, `${e} ${n} · ${f(t.value)}`);
      }))) : null,
    h("h2", { text: "Configuration" }),
    p.machines.length ? h("div", { class: "grid g2" }, p.machines.map((m) => machineCard(m, p, myMachine))) : h("div", { class: "card empty", text: "Aucun PC relié." }),
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("Jeux favoris", "gamepad"),
        p.top_games.length ? h("div", { class: "stack", style: { gap: "10px" } }, p.top_games.map((g) => h("div", { class: "row", style: { flexWrap: "nowrap" } },
          cover(g.key, g.name, true), h("div", { style: { flex: 1, minWidth: 0 } }, h("strong", { text: g.name }),
            h("div", { class: "small muted", text: `${duration(g.hours * 3600, true)} · ${g.sessions} sessions · record ${fmt(g.best_fps)} FPS` })))))
          : h("p", { class: "muted", text: "Pas encore de partie." })),
      h("div", { class: "card" }, cardHead("Dernières parties", "clock"),
        p.recent.length ? h("div", { class: "stack", style: { gap: "8px" } }, p.recent.map((s) => h("div", { class: "row", style: { justifyContent: "space-between" } },
          h("span", null, h("strong", { text: s.game_name }), h("span", { class: "muted small", text: ` · ${ago(s.started_at)}` })),
          h("span", { class: "small num", text: `${duration(s.duration_s, true)} · ${fmt(s.avg_fps)} FPS` }))))
          : h("p", { class: "muted", text: "Pas encore de partie." }))));
}

function machineCard(m, p, mine) {
  const s = m.specs || {}, L = m.live || {};
  const spec = (k, v) => v ? h("div", { class: "sensor" }, h("span", { class: "muted", text: k }), h("span", { class: "v", text: v })) : null;
  const ownMachine = p.me;
  return h("div", { class: "card" },
    cardHead(m.name, "cpu", h("span", { class: "status " + (STATUS[m.status] || STATUS.offline)[0], text: (STATUS[m.status] || STATUS.offline)[1] })),
    spec("Processeur", s.cpu), spec("Carte graphique", s.gpu),
    spec("Mémoire", s.ram_bytes ? `${bytes(s.ram_bytes)}${s.ram_mts ? ` · ${s.ram_mts} MT/s` : ""}${s.ram_sticks ? ` · ${s.ram_sticks} barrette(s)` : ""}` : null),
    spec("Carte mère", s.board), spec("Écran", s.resolution && `${s.resolution} @ ${s.refresh} Hz`),
    spec("Pilote GPU", s.gpu_driver && `${s.gpu_driver}${s.gpu_driver_date ? ` (${dateOnly(s.gpu_driver_date)})` : ""}`),
    m.status !== "offline" ? h("div", { class: "row", style: { marginTop: "12px" } },
      h("span", { class: "small muted", text: `CPU ${temp(L.cpu_temp)} · GPU ${temp(L.gpu_temp)}${L.ping_ms != null ? ` · ping ${fmt(L.ping_ms)} ms` : ""}` }), diagChips(m)) : null,
    h("div", { class: "row", style: { marginTop: "14px" } },
      ownMachine ? h("a", { class: "btn sm", href: "#/m/" + m.id }, icon("pulse"), "Détails") : null,
      ownMachine && m.status !== "offline" ? boostButton(m) : null,
      !ownMachine && mine ? h("a", { class: "btn sm", href: `#/compare/${mine.id}/${m.id}` }, icon("sparkles"), "Comparer avec mon PC") : null));
}
