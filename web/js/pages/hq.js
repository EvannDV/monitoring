/* Le « QG » : qui est là, qui joue à quoi, qui est chaud pour une game. */
import { h, put, icon, cardHead, cover, fmt, ago, duration, busy, toast, dialog, isNum, temp } from "../ui.js";
import { sb, q, rpc, state } from "../supa.js";
import { avatar, statusLine, mainMachine, diagChips, boostButton, STATUS, TITLES } from "../social.js";
import { pingButton, receivedPings } from "../pings.js";

const ANSWERS = { ready: ["✅", "Prêt"], soon: ["⏳", "Dans 10 min"], no: ["😴", "Pas ce soir"] };

export async function render(ctx) {
  const friendsHost = h("div", { class: "friends" }, [1, 2, 3, 4].map(() => h("div", { class: "card skel", style: { height: "150px" } })));
  const lfgHost = h("div", { class: "stack" });
  const commonHost = h("div");
  const titlesHost = h("div");
  const chatHost = h("div", { class: "stack", style: { gap: "8px" } });
  const pingsHost = h("div");
  const meSlot = h("div", { class: "row" });
  const onlineCount = h("span", { class: "badge brand" });

  const lfgBtn = h("button", { type: "button", class: "btn lfg big" }, icon("gamepad"), "Qui est chaud pour une game ?");
  lfgBtn.addEventListener("click", () => createCall(ctx));

  put(ctx.root,
    h("div", { class: "page-head" },
      h("div", { class: "titles" },
        h("h1", null, "Le ", h("span", { class: "grad-text", text: "QG" })),
        h("p", { class: "muted", text: "Qui est là, qui joue à quoi, et qui est chaud ce soir." })),
      meSlot, lfgBtn),
    h("div", { class: "row" }, h("h2", { text: "La bande" }), onlineCount),
    friendsHost,
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("Appels en cours", "bell"), lfgHost),
      h("div", { class: "card" }, cardHead("Jeux en commun", "gamepad", h("a", { class: "small", href: "#/ranking", text: "Classements" })), commonHost)),
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("Pings reçus", "pulse", h("a", { class: "small", href: "#/me", text: "Réglages" })), pingsHost),
      h("div", { class: "card" }, cardHead("Dernières discussions", "list", h("a", { class: "btn sm", href: "#/chat" }, "Ouvrir le chat")), chatHost)),
    h("div", { class: "card" }, cardHead("Titres de la semaine", "trophy"), titlesHost));

  let board = [];

  // ----------------------------------------------------------- la bande
  ctx.poll(async () => {
    board = await rpc("social_board");
    const online = board.filter((u) => u.status !== "offline").length;
    onlineCount.textContent = `${online} / ${board.length} en ligne`;
    friendsHost.replaceChildren(...(board.length ? board.map(friendCard) : [h("div", { class: "card empty", text: "Personne pour l'instant." })]));

    const me = board.find((u) => u.me);
    const myOnline = (me?.machines || []).filter((m) => m.status !== "offline");
    meSlot.replaceChildren(...(myOnline.length ? myOnline.slice(0, 1).map((m) => boostButton(m, { big: true }))
      : me && !me.machines.length ? [h("a", { class: "btn big", href: "#/me" }, icon("cpu"), "Ajouter mon PC")] : []));
  }, 5000);

  // ----------------------------------------------------------- appels
  const loadCalls = async () => {
    const calls = await q(sb.from("lfg_calls").select("*").gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(5));
    if (!calls.length) {
      lfgHost.replaceChildren(h("p", { class: "muted", text: "Aucun appel en cours. Lance-en un avec le bouton vert : tout le monde reçoit une notif (site, PC et Discord)." }));
      return;
    }
    const resp = await q(sb.from("lfg_responses").select("*").in("call_id", calls.map((c) => c.id)));
    const users = new Map(board.map((u) => [u.id, u]));
    lfgHost.replaceChildren(...calls.map((c) => callCard(c, resp.filter((r) => r.call_id === c.id), users, loadCalls)));
  };
  ctx.poll(loadCalls, 8000);

  // ----------------------------------------------------------- jeux en commun
  ctx.poll(async () => {
    const games = await rpc("social_common_games");
    commonHost.replaceChildren(games.length ? h("div", { class: "common" }, games.slice(0, 7).map((g) => {
      const btn = h("button", { type: "button", class: "btn sm", title: "Lancer un appel pour ce jeu" }, icon("bell"), "Appel");
      btn.addEventListener("click", () => createCall(ctx, g));
      return h("div", { class: "common-row" }, cover(g.key, g.name, true),
        h("div", { class: "info" }, h("strong", { text: g.name }),
          h("div", { class: "small muted" }, `Vous êtes ${g.count} à l'avoir`, g.online ? h("span", { style: { color: "var(--good-ink)", fontWeight: 650 }, text: ` · ${g.online} en ligne` }) : null)),
        h("span", { class: "avatars" }, g.owners.slice(0, 5).map((o) => avatar(o, 28, o.online ? "online" : "offline"))), btn);
    })) : h("p", { class: "muted", text: "Pas encore de jeu en commun détecté (les bibliothèques Steam, Epic, GOG… sont comparées automatiquement)." }));
  }, 60e3);

  // ----------------------------------------------------------- titres
  const lb = await rpc("social_leaderboards", { p_days: 7 }).catch(() => null);
  const titles = lb?.titles || [];
  titlesHost.replaceChildren(titles.length ? h("div", { class: "stack", style: { gap: "10px" } }, titles.map((t) => {
    const [e, name, , f] = TITLES[t.title] || ["🏅", t.title, "", (v) => fmt(v)];
    return h("a", { href: "#/u/" + t.user_id, class: "row", style: { flexWrap: "nowrap", color: "inherit", textDecoration: "none" } },
      h("span", { style: { fontSize: "24px", width: "32px", textAlign: "center" }, text: e }),
      h("div", { style: { flex: 1, minWidth: 0 } }, h("strong", { text: name }), h("div", { class: "small muted", text: f(t.value) + (t.label ? ` · ${t.label}` : "") })),
      avatar(t, 28), h("span", { style: { fontWeight: 650 }, text: t.name }));
  })) : h("p", { class: "muted", text: "Les titres (Le Volcan, L'Escargot, No-life…) sont décernés chaque dimanche soir avec le récap de la semaine." }));

  // ----------------------------------------------------------- chat (aperçu)
  ctx.poll(async () => {
    const msgs = await q(sb.from("messages").select("id,ts,user_id,kind,body").order("ts", { ascending: false }).limit(6));
    const users = new Map(board.map((u) => [u.id, u]));
    chatHost.replaceChildren(...(msgs.length ? msgs.reverse().map((m) => {
      const u = users.get(m.user_id);
      return h("div", { class: "row", style: { flexWrap: "nowrap", alignItems: "flex-start" } },
        u ? avatar(u, 28) : h("span", { class: "avatar-x", style: { width: "28px", height: "28px", background: "var(--glass-hi)" }, text: "🤖" }),
        h("div", { style: { minWidth: 0, flex: 1, overflow: "hidden" } }, h("div", { class: "small muted" }, u?.name || "PC Monitor", " · ", ago(m.ts)),
          h("div", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, text: m.body })));
    }) : [h("p", { class: "muted", text: "Le chat est vide. Dis bonjour !" })]));
  }, 10e3);

  // ----------------------------------------------------------- pings reçus
  ctx.poll(async () => { pingsHost.replaceChildren(await receivedPings(new Map(board.map((u) => [u.id, u])))); }, 10e3);
}

function friendCard(u) {
  const m = mainMachine(u);
  const L = m?.live || {};
  const [cls, label] = STATUS[u.status] || STATUS.offline;
  return h("a", { class: "card friend st-" + u.status, href: "#/u/" + u.id },
    h("div", { class: "friend-top" }, avatar(u, 46, u.status),
      h("div", { class: "who" },
        h("div", { class: "row", style: { gap: "8px" } }, h("span", { class: "friend-name", text: u.name }), u.me ? h("span", { class: "badge", text: "toi" }) : null),
        h("div", { class: "friend-sub" }, h("span", { class: "status " + cls, text: label }), u.status !== "offline" ? " · " + statusLine(m) : "")),
      u.me ? null : pingButton(u)),
    m && u.status === "game" && m.game ? h("div", { class: "row", style: { flexWrap: "nowrap" } }, cover(m.game.key, m.game.name, true),
      h("div", { style: { minWidth: 0 } }, h("div", { style: { fontWeight: 700 }, text: m.game.name }),
        h("div", { class: "small muted", text: `${fmt(m.game.fps)} FPS · 1 % low ${fmt(m.game.low1_fps)} · ${duration(m.game.duration_s, true)}` }))) : null,
    m && u.status !== "offline" ? h("div", { class: "friend-live" },
      h("span", null, "CPU ", h("b", { text: temp(L.cpu_temp) })), h("span", null, "GPU ", h("b", { text: temp(L.gpu_temp) })),
      isNum(L.ping_ms) ? h("span", null, "Ping ", h("b", { text: fmt(L.ping_ms) + " ms" })) : null) : h("div", { class: "small muted", text: m ? `Vu ${ago(m.last_seen)}` : "Pas encore de PC relié" }),
    u.status !== "offline" ? h("div", null, diagChips(m)) : null);
}

function callCard(c, resp, users, reload) {
  const by = users.get(c.created_by) || { name: "?" };
  const mine = resp.find((r) => r.user_id === state.user.id)?.answer;
  const cols = Object.entries(ANSWERS).map(([k, [e, l]]) => {
    const who = resp.filter((r) => r.answer === k).map((r) => users.get(r.user_id)).filter(Boolean);
    return h("div", { class: "lfg-col" + (mine === k ? " mine" : "") }, h("h4", null, h("span", { text: `${e} ${l}` }), h("span", { text: String(who.length) })),
      h("div", { class: "row", style: { gap: "6px" } }, who.map((u) => avatar(u, 28, u.status))));
  });
  const actions = h("div", { class: "lfg-actions" }, Object.entries(ANSWERS).map(([k, [e, l]]) => {
    const b = h("button", { type: "button", class: "btn sm" + (mine === k ? " active" : ""), text: `${e} ${l}` });
    b.addEventListener("click", () => busy(b, async () => { await rpc("respond_lfg", { p_call: c.id, p_answer: k }); toast("Réponse envoyée."); reload(); }));
    return b;
  }));
  const left = Math.max(0, (new Date(c.expires_at) - Date.now()) / 1000);
  return h("div", { class: "lfg-call" },
    h("div", { class: "row", style: { flexWrap: "nowrap" } }, avatar(by, 40, by.status),
      h("div", { style: { flex: 1, minWidth: 0 } }, h("strong", { text: `${by.name} est chaud pour ${c.game_name || "une game"} !` }),
        h("div", { class: "small muted", text: (c.message ? `« ${c.message} » · ` : "") + `${ago(c.created_at)} · expire dans ${duration(left)}` })),
      c.game_key ? cover(c.game_key, c.game_name, true) : null),
    h("div", { class: "lfg-answers" }, cols),
    actions);
}

async function createCall(ctx, game) {
  const games = await rpc("social_common_games").catch(() => []);
  const sel = h("select", null, h("option", { value: "", text: "N'importe quel jeu" }),
    games.map((g) => h("option", { value: g.key, text: `${g.name} (${g.count} l'ont)`, selected: game?.key === g.key })));
  const msg = h("input", { maxLength: 140, placeholder: "ex. Ranked ce soir 21 h ? / Il nous manque un 5e !" });
  const r = await dialog("Qui est chaud ?", [
    h("p", { class: "muted", text: "Tout le monde reçoit une notification : sur le site, en bulle sur leur PC et sur Discord. Chacun répond : prêt, dans 10 min ou pas ce soir." }),
    h("label", null, "Jeu", sel), h("label", null, "Message (facultatif)", msg),
  ], [{ label: "Annuler", value: "c", cls: "ghost" }, { label: "Envoyer l'appel 📣", value: "ok", cls: "primary" }]);
  if (r !== "ok") return;
  try {
    const g = games.find((x) => x.key === sel.value);
    await rpc("create_lfg", { p_game_key: g?.key || null, p_game_name: g?.name || null, p_message: msg.value });
    toast("Appel envoyé à toute la bande ! 📣");
    location.hash = "#/";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } catch (e) { toast(e.message, true); }
}
