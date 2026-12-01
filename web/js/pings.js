/* Pings : un message court envoyé à un pote, affiché dans son jeu (overlay) et sur son téléphone. */
import { h, icon, toast, dialog, ago, errMsg } from "./ui.js";
import { sb, q, rpc, state } from "./supa.js";
import { avatar } from "./social.js";

export const PRESETS = ["Viens, on lance ! 🎮", "GG 🔥", "T'es où ?? 👀", "On relance ? 🔁", "J'arrive dans 5 min ⏳", "Bien joué 👏", "Je dois y aller 👋"];

/** Fenêtre d'envoi d'un ping à `u` ({ id, name, color, avatar }). */
export async function pingDialog(u) {
  let chosen = null;
  const custom = h("input", { maxLength: 60, placeholder: "Ou écris ton message (60 caractères max)" });
  const presets = h("div", { class: "ping-presets" }, PRESETS.map((p) => {
    const b = h("button", { type: "button", class: "btn sm", text: p });
    b.addEventListener("click", (e) => {
      e.preventDefault();
      chosen = p;
      for (const x of presets.children) x.classList.toggle("active", x === b);
      custom.value = "";
    });
    return b;
  }));
  custom.addEventListener("input", () => { chosen = null; for (const x of presets.children) x.classList.remove("active"); });
  const r = await dialog(`Ping à ${u.name}`, [
    h("div", { class: "row", style: { flexWrap: "nowrap" } }, avatar(u, 40),
      h("p", { class: "muted small", style: { margin: 0 }, text: "S'affiche par-dessus son jeu (overlay PC Monitor) et en notification sur son téléphone." })),
    presets, custom,
  ], [{ label: "Annuler", value: "c", cls: "ghost" }, { label: "Envoyer 📣", value: "ok", cls: "primary" }]);
  if (r !== "ok") return;
  const body = (custom.value.trim() || chosen || "").slice(0, 60);
  if (!body) return toast("Choisis un message.", true);
  await sendPing(u, body);
}

export async function sendPing(u, body) {
  try {
    const res = await rpc("send_ping", { p_to: u.id, p_body: body });
    const where = [res.pcs ? "dans son jeu" : null, res.devices ? "sur son téléphone" : null].filter(Boolean);
    toast(where.length ? `Ping envoyé à ${u.name} : ${where.join(" + ")} 📣` : `Ping envoyé. ${u.name} n'a ni overlay ni notifications actives : il le verra sur le site.`);
  } catch (e) { toast(errMsg(e), true); }
}

/** Petit bouton « Ping » (utilisable dans un lien : il bloque la navigation). */
export function pingButton(u, { label = true } = {}) {
  const b = h("button", { type: "button", class: "btn sm ping-btn", title: `Ping à ${u.name}` }, icon("pulse"), label ? "Ping" : null);
  b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); pingDialog(u); });
  return b;
}

/** Liste des derniers pings reçus, avec « Répondre ». */
export async function receivedPings(users, limit = 6) {
  const rows = await q(sb.from("pings").select("id,from_user,body,created_at").eq("to_user", state.user.id).order("created_at", { ascending: false }).limit(limit));
  if (!rows.length) return h("p", { class: "muted", text: "Aucun ping reçu. Clique sur « Ping » sur la carte d'un pote pour le faire venir en jeu !" });
  return h("div", { class: "ping-list" }, rows.map((p) => {
    const u = users.get(p.from_user) || { id: p.from_user, name: "?" };
    const reply = h("button", { type: "button", class: "btn sm ghost", text: "Répondre" });
    reply.addEventListener("click", () => pingDialog(u));
    return h("div", { class: "ping-item" }, avatar(u, 30, u.status),
      h("div", { style: { flex: 1, minWidth: 0 } }, h("div", { class: "small muted", text: `${u.name} · ${ago(p.created_at)}` }), h("span", { class: "bubble", text: p.body })),
      u.id !== state.user.id ? reply : null);
  }));
}

/** Prévient sur le site quand un ping arrive (toutes les pages). */
let lastSeen = null;
export async function checkNewPings() {
  if (!state.user || document.hidden) return;
  const since = lastSeen || new Date(Date.now() - 15e3).toISOString();
  try {
    const rows = await q(sb.from("pings").select("id,from_user,body,created_at").eq("to_user", state.user.id).gt("created_at", since).order("created_at").limit(3));
    lastSeen = rows.length ? rows[rows.length - 1].created_at : new Date().toISOString();
    if (!rows.length) return;
    const names = new Map((await q(sb.from("profiles").select("id,display_name,email").in("id", rows.map((r) => r.from_user))))
      .map((p) => [p.id, p.display_name || p.email.split("@")[0]]));
    for (const r of rows) toast(`📣 ${names.get(r.from_user) || "Un pote"} : ${r.body}`);
  } catch { /* hors ligne : on réessaie */ }
}
