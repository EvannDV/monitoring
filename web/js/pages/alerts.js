/* Fil des alertes (températures, réseau, plantages, téléchargements…). */
import { h, put, icon, ago, dateTime, busy, toast, seg } from "../ui.js";
import { sb, q, rpc, isAdmin } from "../supa.js";

const KIND = {
  temp_critical: ["flame", "Température"], network_degraded: ["wifi", "Réseau"], crash: ["alert", "Plantage"],
  download_complete: ["download", "Téléchargement"], offline: ["x", "Hors ligne"], back_online: ["check", "En ligne"],
  throttling: ["flame", "Throttling"], bandwidth_hog: ["download", "Bande passante"], dust: ["fan", "Entretien"],
  disk_space: ["disk", "Disque"], game_mode: ["rocket", "Mode jeu"], test: ["discord", "Test"], driver_update: ["download", "Pilote"],
};

export async function render(ctx) {
  let filter = "important";
  const list = h("div", { class: "alerts" });
  const ackAll = h("button", { type: "button", class: "btn" }, icon("check"), "Tout marquer comme lu");
  put(ctx.root, 
    h("div", { class: "page-head" },
      h("div", { class: "titles" }, h("h1", null, "Alertes"),
        h("p", { class: "muted", text: "Températures critiques, plantages, connexion dégradée, fins de téléchargement… Envoyées aussi sur Discord si un webhook est configuré." })),
      seg([{ value: "important", label: "Importantes" }, { value: "all", label: "Toutes" }], filter, (v) => { filter = v; load(); }),
      ackAll,
      isAdmin() ? h("a", { class: "btn ghost", href: "#/admin" }, icon("discord"), "Discord") : null),
    list);

  let current = [];
  async function load() {
    const agents = await q(sb.from("agents").select("id,name"));
    const names = new Map(agents.map((a) => [a.id, a.name]));
    let query = sb.from("alerts").select("*").not("kind", "in", "(lfg,recap)").order("ts", { ascending: false }).limit(200);
    if (filter === "important") query = query.neq("severity", "info");
    current = await q(query);
    list.replaceChildren(...(current.length ? current.map((a) => {
      const [ic, label] = KIND[a.kind] || ["info", a.kind];
      return h("div", { class: "card alert-item" + (a.acknowledged ? " ack" : "") },
        h("div", { class: "alert-ico " + a.severity }, icon(ic)),
        h("div", { style: { minWidth: 0 } },
          h("div", { class: "row", style: { gap: "8px" } }, h("span", { class: "alert-title", text: a.title }),
            h("span", { class: "badge", text: label }), a.agent_id ? h("a", { class: "small", href: "#/m/" + a.agent_id, text: names.get(a.agent_id) || "machine" }) : null),
          a.message ? h("p", { class: "muted small", style: { marginTop: "4px" }, text: a.message }) : null),
        h("div", { class: "small muted", title: dateTime(a.ts), text: ago(a.ts) }));
    }) : [h("div", { class: "card empty" }, icon("check"), h("p", { text: "Rien à signaler. 🎉" }))]));
  }

  ackAll.addEventListener("click", () => busy(ackAll, async () => {
    const ids = current.filter((a) => !a.acknowledged).map((a) => a.id);
    if (!ids.length) return;
    await rpc("ack_alerts", { p_ids: ids });
    toast("Alertes marquées comme lues.");
    ctx.refreshAlerts();
    load();
  }));
  ctx.poll(load, 30e3);
}
