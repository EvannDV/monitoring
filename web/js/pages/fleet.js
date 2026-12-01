/* Déploiement groupé (admin) : même politique et mêmes actions sur plusieurs PC — idéal avant une LAN. */
import { h, put, icon, cardHead, busy, toast, agentStatus, statusEl, confirmDialog } from "../ui.js";
import { sb, q, rpc, listAgents, CFG } from "../supa.js";
import { policyForm, COMMANDS, commandHistory } from "./machine-settings.js";

export async function render(ctx) {
  const agents = (await listAgents()).filter((a) => !a.revoked);
  const selected = new Set(agents.map((a) => a.id));
  const counter = h("span", { class: "badge brand" });
  const updCounter = () => (counter.textContent = `${selected.size} / ${agents.length} sélectionnée(s)`);

  const picker = h("div", { class: "grid g3" }, agents.map((a) => {
    const cb = h("input", { type: "checkbox", checked: true });
    cb.addEventListener("change", () => { cb.checked ? selected.add(a.id) : selected.delete(a.id); updCounter(); });
    return h("label", { class: "card check", style: { padding: "14px 16px" } }, cb,
      h("div", { style: { flex: 1, minWidth: 0 } }, h("strong", { text: a.name }), h("div", { class: "small muted", text: a.host?.name || "" })),
      statusEl(agentStatus(a, CFG.offlineAfterSeconds)));
  }));
  updCounter();
  const ids = () => [...selected];

  const form = policyForm({});
  const apply = h("button", { type: "button", class: "btn primary" }, icon("layers"), "Appliquer à la sélection");
  apply.addEventListener("click", () => busy(apply, async () => {
    if (!selected.size) return toast("Sélectionne au moins une machine.", true);
    if (!(await confirmDialog("Remplacer la politique", `La politique de ${selected.size} machine(s) sera remplacée par celle-ci.`, "Appliquer"))) return;
    const n = await rpc("admin_set_policy", { p_agents: ids(), p_policy: form.read() });
    toast(`Politique appliquée à ${n} machine(s).`);
  }));

  const histHost = h("div");
  const names = new Map(agents.map((a) => [a.id, a]));
  const loadHist = async () => histHost.replaceChildren(commandHistory(await q(sb.from("commands").select("*").order("created_at", { ascending: false }).limit(40)), names));
  const send = (btn, kind, args = {}) => busy(btn, async () => {
    if (!selected.size) return toast("Sélectionne au moins une machine.", true);
    const n = await rpc("admin_queue_command", { p_agents: ids(), p_kind: kind, p_args: args });
    toast(`Commande envoyée à ${n} machine(s).`);
    loadHist();
  });
  const appid = h("input", { type: "number", min: "1", placeholder: "AppID Steam (ex. 730 = CS2)", style: { maxWidth: "240px" } });
  const steamBtn = h("button", { type: "button", class: "btn" }, icon("download"), "Installer sur la sélection");
  steamBtn.addEventListener("click", () => { const n = parseInt(appid.value, 10); n > 0 ? send(steamBtn, "steam_install", { appid: n }) : toast("AppID invalide.", true); });

  put(ctx.root, 
    h("div", { class: "page-head" }, h("div", { class: "titles" },
      h("h1", null, "Déploiement ", h("span", { class: "grad-text", text: "groupé" })),
      h("p", { class: "muted", text: "Prépare une LAN ou une salle : même configuration et mêmes actions sur plusieurs PC en un clic." })), counter),
    picker,
    h("div", { class: "card" }, cardHead("Actions sur la sélection", "play"),
      h("div", { class: "row" }, COMMANDS.map((c) => { const b = h("button", { type: "button", class: "btn", title: c.tip }, icon(c.icon), c.label); b.addEventListener("click", () => send(b, c.kind)); return b; })),
      h("div", { class: "row", style: { marginTop: "12px" } }, appid, steamBtn),
      h("p", { class: "muted small", style: { marginTop: "12px" }, text: "Seuls les PC qui ont autorisé les actions à distance les exécutent. L'installation Steam ouvre la fenêtre de confirmation de Steam sur chaque PC. Le déploiement de pilotes n'est volontairement pas proposé : un pilote installé à distance sans contrôle est un risque de sécurité et de stabilité." })),
    h("h2", { text: "Politique commune" }),
    form.el,
    h("div", { class: "row" }, h("span", { class: "spacer" }), apply),
    h("div", { class: "card" }, cardHead("Historique des commandes", "clock"), histHost));
  ctx.poll(loadHist, 10e3);
}
