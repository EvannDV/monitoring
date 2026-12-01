/* Classements, titres, records et défis benchmark. */
import { h, put, icon, cardHead, cover, fmt, duration, dateTime, dateOnly, seg, toast, dialog, temp } from "../ui.js";
import { sb, q, rpc } from "../supa.js";
import { avatar, TITLES } from "../social.js";

let days = 7;

export async function render(ctx) {
  const body = h("div", { class: "stack", style: { gap: "20px" } });
  const newChallenge = h("button", { type: "button", class: "btn primary" }, icon("rocket"), "Lancer un défi benchmark");
  newChallenge.addEventListener("click", createChallenge);
  put(ctx.root,
    h("div", { class: "page-head" },
      h("div", { class: "titles" }, h("h1", null, "Classements ", h("span", { class: "grad-text", text: "& défis" })),
        h("p", { class: "muted", text: "Titres honorifiques (ou moqueurs), records, configs les plus puissantes et défis en direct." })),
      seg([{ value: 7, label: "7 jours" }, { value: 30, label: "30 jours" }, { value: 365, label: "1 an" }], days, (v) => { days = v; load(); }),
      newChallenge),
    body);

  async function load() {
    body.replaceChildren(h("div", { class: "card skel", style: { height: "220px" } }));
    const [lb, challenges] = await Promise.all([
      rpc("social_leaderboards", { p_days: days }),
      q(sb.from("challenges").select("*").order("starts_at", { ascending: false }).limit(10)),
    ]);
    const rec = lb.records || {};
    const recCard = (e, label, r, fmtV) => h("div", { class: "title-card" }, h("span", { class: "e", text: e }), h("span", { class: "t", text: label }),
      r ? h("div", { class: "row", style: { gap: "8px" } }, avatar(r, 26), h("strong", { text: r.name })) : h("span", { class: "muted", text: "—" }),
      r ? h("span", { class: "small muted", text: fmtV(r) }) : null);

    body.replaceChildren();
    put(body,
      (lb.titles || []).length ? h("div", null, h("h2", { style: { marginBottom: "12px" }, text: `Titres de la semaine du ${dateOnly(lb.titles[0].week)}` }),
        h("div", { class: "grid g4" }, lb.titles.map((t) => {
          const [e, n, d, f] = TITLES[t.title] || ["🏅", t.title, "", (v) => fmt(v)];
          return h("a", { class: "title-card", href: "#/u/" + t.user_id, style: { color: "inherit", textDecoration: "none" } },
            h("span", { class: "e", text: e }), h("span", { class: "t", text: n }), h("span", { class: "small muted", text: d }),
            h("div", { class: "row", style: { gap: "8px" } }, avatar(t, 26), h("strong", { text: t.name }), h("span", { class: "spacer" }), h("span", { class: "badge brand", text: f(t.value) })));
        }))) : null,
      h("div", null, h("h2", { style: { marginBottom: "12px" }, text: "Records" }), h("div", { class: "grid g4" },
        recCard("⏱️", "Plus longue session", rec.longest, (r) => `${duration(r.value, true)} de ${r.game}`),
        recCard("🎲", "Le plus de jeux en un jour", rec.most_games_day, (r) => `${r.value} jeux le ${dateOnly(r.day)}`),
        recCard("🚀", "Meilleurs FPS moyens", rec.best_fps, (r) => `${fmt(r.value)} FPS sur ${r.game}`),
        recCard("🐌", "Pire ping", rec.worst_ping, (r) => `${fmt(r.value)} ms sur ${r.game}`))),
      h("div", { class: "grid g2" },
        board("Temps de jeu", "clock", lb.playtime, (v) => duration(v, true)),
        board("PC le plus chaud", "flame", lb.hottest, (v) => temp(v), true),
        board("Plus long uptime", "bolt", lb.uptime, (v) => duration(v), true),
        board("Benchmark CPU (multi-cœur)", "cpu", (lb.benchmarks || []).map((b) => ({ ...b, value: b.cpu_multi })), (v) => fmt(v) + " pts", true)),
      h("h2", { text: "FPS sur un même jeu" }),
      h("p", { class: "muted small", text: "Pour comparer « à réglages égaux », annote tes sessions (ex. « 1440p Ultra », « 1080p Compétitif ») : chaque note a sa propre ligne." }),
      (lb.games_fps || []).length ? h("div", { class: "grid g2" }, lb.games_fps.map((g) => h("div", { class: "card" },
        h("div", { class: "row", style: { flexWrap: "nowrap", marginBottom: "12px" } }, cover(g.key, g.name, true), h("h2", { text: g.name })),
        h("div", { class: "bars" }, (g.entries || []).slice(0, 8).map((e, i, arr) => {
          const max = arr[0]?.fps || 1;
          return h("div", { class: "bar-row" },
            h("span", { class: "name" }, ["🥇 ", "🥈 ", "🥉 "][i] || "", e.name, e.label ? h("span", { class: "muted small", text: ` · ${e.label}` }) : null),
            h("div", { class: "track", title: e.gpu || "" }, h("span", { style: { width: (100 * e.fps) / max + "%" } })),
            h("span", { class: "val", text: `${fmt(e.fps)} FPS` }));
        }))))) : h("div", { class: "card empty", text: "Pas encore de parties sur cette période." }),
      h("div", { class: "card" }, cardHead("Défis benchmark", "rocket"),
        challenges.length ? h("div", { class: "stack", style: { gap: "10px" } }, challenges.map((c) => {
          const upcoming = new Date(c.starts_at) > new Date();
          return h("a", { class: "row", href: "#/challenge/" + c.id, style: { justifyContent: "space-between", color: "inherit" } },
            h("span", null, h("strong", { text: c.title }), h("span", { class: "muted small", text: ` · ${dateTime(c.starts_at)}` })),
            h("span", { class: "badge " + (upcoming ? "brand" : ""), text: upcoming ? "À venir" : "Résultats" }));
        })) : h("p", { class: "muted", text: "Aucun défi pour l'instant. Lance-en un : chacun inscrit son PC, le test démarre partout à la même heure et les résultats tombent en direct." })));
  }
  await load();
}

function board(title, ic, rows, format, showMachine) {
  rows = rows || [];
  const max = Math.max(1e-9, ...rows.map((r) => r.value || 0));
  return h("div", { class: "card" }, cardHead(title, ic),
    rows.length ? h("div", { class: "bars" }, rows.slice(0, 8).map((r, i) => h("div", { class: "bar-row" },
      h("a", { class: "name", href: "#/u/" + r.user_id, style: { color: "inherit", display: "flex", gap: "8px", alignItems: "center" } },
        h("span", { text: ["🥇", "🥈", "🥉"][i] || `${i + 1}.` }), avatar(r, 22), h("span", { text: r.name + (showMachine && r.machine ? ` · ${r.machine}` : "") })),
      h("div", { class: "track" }, h("span", { style: { width: (100 * (r.value || 0)) / max + "%" } })),
      h("span", { class: "val", text: format(r.value) })))) : h("p", { class: "muted small", text: "Pas encore de données." }));
}

async function createChallenge() {
  const title = h("input", { value: "Défi du soir", maxLength: 60 });
  const d = new Date(Date.now() + 30 * 60e3);
  d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0);
  const pad = (n) => String(n).padStart(2, "0");
  const when = h("input", { type: "datetime-local", value: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` });
  const r = await dialog("Nouveau défi benchmark", [
    h("p", { class: "muted", text: "Chaque pote inscrit son PC. À l'heure dite, le benchmark (CPU, mémoire, disque, ~30 s) se lance partout en même temps et les résultats s'affichent en direct." }),
    h("label", null, "Nom du défi", title), h("label", null, "Départ", when),
  ], [{ label: "Annuler", value: "c", cls: "ghost" }, { label: "Créer le défi", value: "ok", cls: "primary" }]);
  if (r !== "ok") return;
  try {
    const id = await rpc("create_challenge", { p_title: title.value, p_starts_at: new Date(when.value).toISOString() });
    location.hash = "#/challenge/" + id;
  } catch (e) { toast(e.message, true); }
}
