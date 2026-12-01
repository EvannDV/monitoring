/* Défi benchmark : inscription, compte à rebours, résultats en direct. */
import { h, put, fill, icon, cardHead, fmt, dateTime, busy, toast } from "../ui.js";
import { rpc } from "../supa.js";
import { avatar } from "../social.js";

export async function render(ctx, [id]) {
  const head = h("div");
  const countdown = h("div", { class: "countdown" });
  const joinHost = h("div", { class: "row" });
  const results = h("div", { class: "stack" });
  put(ctx.root, head, h("div", { class: "grid g2" },
    h("div", { class: "card stack" }, cardHead("Départ", "clock"), countdown, joinHost),
    h("div", { class: "card" }, cardHead("Résultats en direct", "rocket"), results)));

  const board = await rpc("social_board");
  const me = board.find((u) => u.me);
  let data;

  const tick = () => {
    if (!data?.challenge) return;
    const s = (new Date(data.challenge.starts_at) - Date.now()) / 1000;
    if (s > 0) {
      const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = Math.floor(s % 60);
      countdown.textContent = `${hh ? hh + ":" : ""}${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
    } else countdown.textContent = s > -120 ? "C'est parti ! 🔥" : "Terminé";
  };
  const timer = setInterval(tick, 1000);
  ctx.onLeave(() => clearInterval(timer));

  ctx.poll(async () => {
    data = await rpc("challenge_results", { p_challenge: Number(id) });
    if (!data?.challenge) { head.replaceChildren(h("div", { class: "card empty", text: "Défi introuvable." })); return; }
    const c = data.challenge;
    head.replaceChildren(h("div", { class: "page-head" }, h("div", { class: "titles" },
      h("a", { class: "crumb", href: "#/ranking" }, icon("back"), "Classements"),
      h("h1", null, "⏱️ ", h("span", { class: "grad-text", text: c.title })),
      h("p", { class: "muted", text: `Lancé par ${c.by} · départ ${dateTime(c.starts_at)} · ${data.entries.length} participant(s)` }))));
    tick();

    const upcoming = new Date(c.starts_at) > new Date();
    const entered = new Set(data.entries.map((e) => e.agent_id));
    fill(joinHost, ...(upcoming ? (me?.machines || []).map((m) => {
      if (entered.has(m.id)) return h("span", { class: "badge good", text: `✓ ${m.name} inscrit` });
      const b = h("button", { type: "button", class: "btn primary" }, icon("rocket"), `Inscrire ${m.name}`);
      b.addEventListener("click", () => busy(b, async () => { await rpc("join_challenge", { p_challenge: c.id, p_agent: m.id }); toast("Inscrit ! Laisse le PC allumé à l'heure du départ."); }));
      return b;
    }) : [h("span", { class: "muted small", text: "Inscriptions closes." })]),
      upcoming ? h("p", { class: "muted small", text: "Le PC doit être allumé et avoir autorisé les actions à distance. Ferme ton jeu avant le départ : le test est reporté si une partie est en cours." }) : null);

    const done = data.entries.filter((e) => e.result?.cpu_multi).sort((a, b) => b.result.cpu_multi - a.result.cpu_multi);
    const waiting = data.entries.filter((e) => !e.result?.cpu_multi);
    const max = done[0]?.result.cpu_multi || 1;
    fill(results, 
      done.length ? h("div", { class: "bars" }, done.map((e, i) => h("div", { class: "bar-row" },
        h("span", { class: "name", style: { display: "flex", gap: "8px", alignItems: "center" } }, h("span", { text: ["🥇", "🥈", "🥉"][i] || `${i + 1}.` }), avatar(e, 22), e.name),
        h("div", { class: "track", title: `${e.cpu || ""} · ${e.gpu || ""}` }, h("span", { style: { width: (100 * e.result.cpu_multi) / max + "%" } })),
        h("span", { class: "val", text: `${fmt(e.result.cpu_multi)} pts` })))) : null,
      done.length ? h("div", { class: "table-wrap" }, h("table", null,
        h("thead", null, h("tr", null, ["Pote", "PC", "CPU 1 cœur", "Mémoire", "Disque"].map((t) => h("th", { text: t })))),
        h("tbody", null, done.map((e) => h("tr", null, h("td", { text: e.name }), h("td", { class: "muted", text: e.machine }),
          h("td", { text: fmt(e.result.cpu_single, 1) }), h("td", { text: fmt(e.result.mem_bw, 1) + " Go/s" }), h("td", { text: fmt(e.result.disk_read) + " Mo/s" })))))) : null,
      waiting.length ? h("div", { class: "row", style: { gap: "8px" } }, waiting.map((e) => h("span", { class: "badge " + (e.status === "failed" || e.status === "rejected" ? "crit" : ""),
        title: e.error || "", text: `${e.name} · ${{ pending: "en attente", sent: "en cours…", failed: "échec", rejected: "refusé par le PC", expired: "PC absent" }[e.status] || e.status}` }))) : null,
      !data.entries.length ? h("p", { class: "muted", text: "Personne n'est encore inscrit." }) : null);
  }, 5000);
}
