/* Chat du groupe. Les récaps, appels, défis et badges y apparaissent sous forme de cartes. */
import { h, put, icon, fmt, ago, dateTime, duration, busy, toast } from "../ui.js";
import { sb, q, rpc, state, isAdmin } from "../supa.js";
import { avatar, BADGES } from "../social.js";

export async function render(ctx) {
  const scroll = h("div", { class: "chat-scroll" });
  const input = h("textarea", { placeholder: "Écris un message… (Entrée pour envoyer, Maj+Entrée pour aller à la ligne)", maxLength: 1000, rows: 1 });
  const send = h("button", { type: "button", class: "btn primary" }, icon("play"), "Envoyer");
  put(ctx.root,
    h("div", { class: "page-head" }, h("div", { class: "titles" }, h("h1", null, "Le ", h("span", { class: "grad-text", text: "chat" })),
      h("p", { class: "muted", text: "Discussions de la bande. Le récap du dimanche, les appels, les défis et les badges arrivent ici." })),
      h("a", { class: "btn", href: "#/wrapped" }, icon("sparkles"), "Wrapped de l'année")),
    h("div", { class: "card chat" }, scroll, h("div", { class: "composer" }, input, send)));

  let users = new Map(), lastId = 0;
  const submit = () => busy(send, async () => {
    const body = input.value.trim();
    if (!body) return;
    await rpc("post_message", { p_body: body });
    input.value = "";
    await load(true);
  });
  send.addEventListener("click", submit);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } });

  async function load(force) {
    if (!users.size || force) {
      const board = await rpc("social_board");
      users = new Map(board.map((u) => [u.id, u]));
    }
    const msgs = await q(sb.from("messages").select("*").order("ts", { ascending: false }).limit(150));
    const newest = msgs[0]?.id || 0;
    if (newest === lastId && !force) return;
    const atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
    lastId = newest;
    scroll.replaceChildren(...msgs.reverse().map((m) => message(m, users, load)));
    if (atBottom || force) scroll.scrollTop = scroll.scrollHeight;
  }
  ctx.poll(() => load(false), 3000);
  setTimeout(() => { scroll.scrollTop = scroll.scrollHeight; input.focus(); }, 300);
}

function message(m, users, reload) {
  const u = users.get(m.user_id);
  const d = m.data || {};
  if (m.kind === "recap") return recapCard(m);
  if (m.kind === "badge") {
    const [e, n, desc] = BADGES[d.badge] || ["🏅", d.badge, ""];
    return h("div", { class: "sys-card" }, h("div", { class: "row" }, h("span", { style: { fontSize: "30px" }, text: e }),
      h("div", null, h("strong", { text: `${u?.name || "Quelqu'un"} a débloqué « ${n} »` }), h("div", { class: "small muted", text: `${desc} · ${ago(m.ts)}` }))));
  }
  if (m.kind === "lfg") return h("div", { class: "sys-card" }, h("div", { class: "row" }, u ? avatar(u, 34, u.status) : null,
    h("div", { style: { flex: 1 } }, h("strong", { text: "📣 " + m.body }), h("div", { class: "small muted", text: ago(m.ts) })),
    h("a", { class: "btn sm", href: "#/" }, "Répondre")));
  if (m.kind === "challenge") return h("div", { class: "sys-card" }, h("div", { class: "row" }, h("span", { style: { fontSize: "28px" }, text: "⏱️" }),
    h("div", { style: { flex: 1 } }, h("strong", { text: m.body }), h("div", { class: "small muted", text: d.starts_at ? `Départ ${dateTime(d.starts_at)}` : "" })),
    d.challenge_id ? h("a", { class: "btn sm", href: "#/challenge/" + d.challenge_id }, "Participer") : null));
  if (m.kind !== "user") return h("div", { class: "sys-card" }, h("span", { text: m.body }));

  const me = m.user_id === state.user.id;
  const del = me || isAdmin() ? h("button", { type: "button", class: "msg-del", text: "supprimer" }) : null;
  del?.addEventListener("click", async () => { try { await rpc("delete_message", { p_id: m.id }); reload(true); } catch (e) { toast(e.message, true); } });
  return h("div", { class: "msg" + (me ? " me" : "") }, u ? avatar(u, 32) : null,
    h("div", { style: { minWidth: 0 } }, h("div", { class: "msg-meta", style: me ? { justifyContent: "flex-end" } : null },
      h("span", { text: u?.name || "?" }), h("span", { title: dateTime(m.ts), text: ago(m.ts) }), del),
      h("div", { class: "bubble", text: m.body })));
}

/** Carte de récap hebdomadaire (rendue à partir des données, pas du texte). */
export function recapCard(m) {
  const d = m.data || {};
  const line = (e, label, value) => value ? h("div", { class: "row", style: { justifyContent: "space-between", flexWrap: "nowrap" } },
    h("span", { class: "muted", text: `${e} ${label}` }), h("strong", { style: { textAlign: "right" }, text: value })) : null;
  return h("div", { class: "sys-card recap" },
    h("div", { class: "row" }, h("span", { style: { fontSize: "26px" }, text: "📊" }),
      h("div", null, h("strong", { style: { fontSize: "16px" }, text: m.body }), h("div", { class: "small muted", text: ago(m.ts) }))),
    line("🏆", "Plus gros joueur", d.top_players?.[0] && `${d.top_players[0].name} · ${fmt(d.top_players[0].hours, 1)} h`),
    line("🎮", "Jeu du groupe", d.top_games?.[0] && `${d.top_games[0].name} · ${d.top_games[0].players} joueur(s)`),
    line("🚀", "Meilleurs FPS", d.best_fps && `${d.best_fps.name} · ${fmt(d.best_fps.fps)} FPS sur ${d.best_fps.game}`),
    line("🐌", "Pire ping", d.worst_ping && `${d.worst_ping.name} · ${fmt(d.worst_ping.ping)} ms`),
    line("⏱️", "Plus longue session", d.longest && `${d.longest.name} · ${duration(d.longest.duration_s, true)} de ${d.longest.game}`),
    line("🎲", "Plus de jeux en un jour", d.most_games_day && `${d.most_games_day.name} · ${d.most_games_day.count} jeux`),
    line("🌋", "PC le plus chaud", d.hottest && `${d.hottest.name} · ${fmt(d.hottest.temp)} °C`),
    line("🏅", "Badges débloqués", d.badges ? String(d.badges) : null));
}
