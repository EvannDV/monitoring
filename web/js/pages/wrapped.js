/* « Wrapped » annuel du groupe : diaporama plein écran façon Spotify. */
import { h, put, icon, fmt, duration, dateOnly, seg } from "../ui.js";
import { rpc } from "../supa.js";
import { avatar } from "../social.js";

const BG = [
  "radial-gradient(60% 60% at 20% 20%, #22d3ee 0%, transparent 60%), radial-gradient(60% 60% at 80% 80%, #8b5cf6 0%, transparent 60%), #0b1020",
  "radial-gradient(60% 60% at 80% 20%, #f472b6 0%, transparent 60%), radial-gradient(60% 60% at 20% 80%, #f97316 0%, transparent 60%), #1a0b14",
  "radial-gradient(60% 60% at 30% 70%, #4ade80 0%, transparent 60%), radial-gradient(60% 60% at 70% 30%, #06b6d4 0%, transparent 60%), #061a14",
  "radial-gradient(60% 60% at 50% 10%, #facc15 0%, transparent 60%), radial-gradient(60% 60% at 50% 90%, #ef4444 0%, transparent 60%), #1a0f06",
  "radial-gradient(60% 60% at 10% 50%, #a78bfa 0%, transparent 60%), radial-gradient(60% 60% at 90% 50%, #22d3ee 0%, transparent 60%), #0d0b1a",
];

export async function render(ctx, [yearArg]) {
  const year = parseInt(yearArg, 10) || new Date().getFullYear();
  const from = new Date(year, 0, 1), to = new Date(year + 1, 0, 1);
  const d = await rpc("group_recap", { p_from: from.toISOString(), p_to: to.toISOString() });
  const stage = h("section", { class: "wrapped" });
  put(ctx.root,
    h("div", { class: "page-head" }, h("div", { class: "titles" }, h("h1", null, "Wrapped ", h("span", { class: "grad-text", text: String(year) })),
      h("p", { class: "muted", text: "L'année de la bande, en quelques diapos. Flèches ← → ou clic." })),
      seg([year - 1, year].map((y) => ({ value: y, label: String(y) })), year, (y) => (location.hash = "#/wrapped/" + y))),
    stage);

  const slides = buildSlides(d, year);
  let i = 0;
  const dots = h("div", { class: "w-nav" });
  const prev = h("button", { type: "button", class: "w-arrow l", attrs: { "aria-label": "Précédent" } }, icon("back"));
  const next = h("button", { type: "button", class: "w-arrow r", attrs: { "aria-label": "Suivant" } }, icon("back"));
  const show = () => {
    stage.style.setProperty("--wbg", BG[i % BG.length]);
    stage.replaceChildren(slides[i](), prev, next, dots);
    dots.replaceChildren(...slides.map((_, k) => {
      const b = h("button", { type: "button", class: "w-dot" + (k === i ? " on" : ""), attrs: { "aria-label": `Diapo ${k + 1}` } });
      b.addEventListener("click", () => { i = k; show(); });
      return b;
    }));
    prev.style.visibility = i ? "visible" : "hidden";
    next.style.visibility = i < slides.length - 1 ? "visible" : "hidden";
  };
  prev.addEventListener("click", () => { if (i > 0) { i--; show(); } });
  next.addEventListener("click", () => { if (i < slides.length - 1) { i++; show(); } });
  const onKey = (e) => { if (e.key === "ArrowRight") next.click(); if (e.key === "ArrowLeft") prev.click(); };
  window.addEventListener("keydown", onKey);
  ctx.onLeave(() => window.removeEventListener("keydown", onKey));
  show();
}

function slide(kicker, big, mid, sub, extra) {
  return () => h("div", { class: "w-slide" },
    kicker ? h("div", { class: "w-kicker", text: kicker }) : null,
    big != null ? h("div", { class: "w-big", text: big }) : null,
    mid ? h("div", { class: "w-mid", text: mid }) : null,
    sub ? h("div", { class: "w-sub", text: sub }) : null,
    extra ? extra() : null);
}

function buildSlides(d, year) {
  if (!d || !d.sessions) {
    return [slide(`Wrapped ${year}`, "😴", "Pas encore de partie cette année", "Reviens quand la bande aura joué un peu !")];
  }
  const s = [];
  s.push(slide(`Wrapped ${year}`, "🎮", "L'année de la bande", `${d.players} joueur(s), ${fmt(d.sessions)} sessions. Prêt ?`));
  s.push(slide("Ensemble, vous avez joué", `${fmt(d.total_hours)} h`, `soit ${fmt(d.total_hours / 24, 1)} jours non-stop`, "Et personne n'a vu la lumière du jour."));
  const tp = d.top_players || [];
  if (tp.length) s.push(slide("Le plus gros joueur", tp[0].name, `${fmt(tp[0].hours)} h de jeu`, tp[0].favorite ? `Surtout sur ${tp[0].favorite}.` : null,
    () => h("div", { class: "w-list" }, tp.slice(0, 5).map((p, k) => h("div", null, h("span", null, `${["🥇", "🥈", "🥉"][k] || k + 1 + "."} ${p.name}`), h("span", { text: `${fmt(p.hours)} h` }))))));
  const tg = d.top_games || [];
  if (tg.length) s.push(slide("Le jeu de l'année", tg[0].name, `${tg[0].players} joueur(s) · ${fmt(tg[0].hours)} h`, null,
    () => h("div", { class: "w-list" }, tg.slice(0, 5).map((g, k) => h("div", null, h("span", null, `${k + 1}. ${g.name}`), h("span", { text: `${fmt(g.hours)} h` }))))));
  if (d.longest) s.push(slide("La plus longue session", duration(d.longest.duration_s, true), `${d.longest.name} sur ${d.longest.game}`, "Pense à boire de l'eau."));
  if (d.best_fps) s.push(slide("La machine de guerre", `${fmt(d.best_fps.fps)} FPS`, `${d.best_fps.name} sur ${d.best_fps.game}`, "Meilleur FPS moyen sur une partie de 15 min ou plus."));
  if (d.worst_ping) s.push(slide("Mention spéciale escargot 🐌", `${fmt(d.worst_ping.ping)} ms`, d.worst_ping.name, `sur ${d.worst_ping.game}. Un câble Ethernet, peut-être ?`));
  if (d.most_games_day) s.push(slide("Le zappeur", `${d.most_games_day.count} jeux`, `en une seule journée par ${d.most_games_day.name}`, d.most_games_day.day ? `le ${dateOnly(d.most_games_day.day)}` : null));
  if (d.hottest) s.push(slide("Le volcan 🌋", `${fmt(d.hottest.temp)} °C`, `${d.hottest.name} · ${d.hottest.machine}`, "Record de température de l'année. Le dépoussiérage, c'est maintenant."));
  const mh = d.monthly_hours || [];
  if (mh.length) {
    const peak = mh.reduce((a, b) => (b.hours > a.hours ? b : a));
    const monthName = new Date(peak.month + "-01").toLocaleDateString("fr-FR", { month: "long" });
    s.push(slide("Le mois le plus chargé", monthName, `${fmt(peak.hours)} h de jeu`, null,
      () => h("div", { class: "w-list" }, mh.map((m) => h("div", null, h("span", { text: new Date(m.month + "-01").toLocaleDateString("fr-FR", { month: "long" }) }), h("span", { text: `${fmt(m.hours)} h` }))))));
  }
  s.push(slide("Et aussi", `${fmt(d.badges)} badges`, "débloqués par la bande", "Rendez-vous l'an prochain pour faire encore mieux (ou pire). GG à tous ! 🏆",
    () => h("div", { class: "row", style: { justifyContent: "center", gap: "6px" } }, tp.slice(0, 8).map((p) => avatar(p, 44)))));
  return s;
}
