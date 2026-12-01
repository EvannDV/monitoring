/* Onglet « Réglages » (admin) : politique de la machine + actions à distance. */
import { h, put, icon, cardHead, busy, toast, dateTime } from "../ui.js";
import { sb, q, rpc } from "../supa.js";
import { agentUpdateCard } from "../updates.js";

export const DEFAULT_POLICY = {
  game_mode: { enabled: false, power_plan: true, suspend: ["OneDrive.exe"], close: [] },
  rgb: { enabled: false, source: "gpu_temp", cool: 50, hot: 80, cool_color: "#00d4ff", hot_color: "#ff2d55" },
  net: { targets: ["1.1.1.1"] },
  alerts: { cpu_temp: 95, gpu_temp: 88, ssd_temp: 70, ping_ms: 150, loss_pct: 5 },
  privacy: { send_processes: true },
};

/** Champ « liste de noms » sous forme de pastilles. */
export function chipsInput(values, placeholder) {
  const list = [...values];
  const box = h("div", { class: "chips" });
  const input = h("input", { placeholder, attrs: { "aria-label": placeholder } });
  const paint = () => box.replaceChildren(...list.map((v, i) => h("span", { class: "chip" }, v,
    h("button", { type: "button", attrs: { "aria-label": "Retirer " + v }, text: "×", on: { click: () => { list.splice(i, 1); paint(); } } }))), input);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      const v = input.value.trim().replace(/,$/, "");
      if (v && /^[A-Za-z0-9 ._()+-]{1,64}$/.test(v) && !list.includes(v) && list.length < 20) { list.push(v); input.value = ""; paint(); }
      else if (v) toast("Nom de processus invalide (ex. OneDrive.exe).", true);
    }
  });
  paint();
  return { el: box, get: () => list };
}

/** Formulaire complet de politique ; renvoie {el, read()}. */
export function policyForm(policy) {
  const p = structuredClone({ ...DEFAULT_POLICY, ...policy });
  for (const k of Object.keys(DEFAULT_POLICY)) p[k] = { ...DEFAULT_POLICY[k], ...(policy?.[k] || {}) };

  const chk = (checked, label) => { const i = h("input", { type: "checkbox", checked }); return { i, el: h("label", { class: "check" }, i, label) }; };
  const num = (v, min, max) => h("input", { type: "number", value: String(v), min: String(min), max: String(max), style: { maxWidth: "110px" } });

  const gmOn = chk(p.game_mode.enabled, "Activer automatiquement quand un jeu démarre");
  const gmPower = chk(p.game_mode.power_plan, "Plan d'alimentation « Performances élevées » pendant la partie");
  const suspend = chipsInput(p.game_mode.suspend, "Processus à suspendre (Entrée pour ajouter)");
  const close = chipsInput(p.game_mode.close, "Processus à fermer (Entrée pour ajouter)");

  const rgbOn = chk(p.rgb.enabled, "Piloter l'éclairage RGB selon la température (OpenRGB)");
  const rgbSrc = h("select", { style: { width: "auto" } }, h("option", { value: "gpu_temp", text: "Température GPU", selected: p.rgb.source === "gpu_temp" }), h("option", { value: "cpu_temp", text: "Température CPU", selected: p.rgb.source === "cpu_temp" }));
  const cool = num(p.rgb.cool, 20, 100), hot = num(p.rgb.hot, 30, 110);
  const coolC = h("input", { type: "color", value: p.rgb.cool_color }), hotC = h("input", { type: "color", value: p.rgb.hot_color });
  const preview = h("div", { class: "rgb-preview" });
  const updPreview = () => { preview.style.background = `linear-gradient(90deg, ${coolC.value}, ${hotC.value})`; };
  coolC.addEventListener("input", updPreview); hotC.addEventListener("input", updPreview); updPreview();

  const targets = chipsInput(p.net.targets, "Cibles de ping (ex. 1.1.1.1, IP d'un serveur)");
  const al = { cpu: num(p.alerts.cpu_temp, 60, 110), gpu: num(p.alerts.gpu_temp, 60, 110), ssd: num(p.alerts.ssd_temp, 40, 95), ping: num(p.alerts.ping_ms, 20, 2000), loss: num(p.alerts.loss_pct, 1, 50) };
  const procs = chk(p.privacy.send_processes, "Envoyer la liste des processus actifs au panneau");

  const field = (label, ...el) => h("label", null, label, ...el);
  const el = h("div", { class: "grid g2" },
    h("div", { class: "card" }, cardHead("Mode jeu", "rocket"),
      h("div", { class: "stack" }, gmOn.el, gmPower.el,
        field("Suspendre pendant la partie (repris à la fin)", suspend.el),
        field("Fermer au lancement (sans confirmation !)", close.el),
        h("p", { class: "muted small", text: "Les processus système, les anti-triches et Steam sont toujours ignorés. Windows active déjà « Ne pas déranger » automatiquement en jeu plein écran." }))),
    h("div", { class: "card" }, cardHead("Éclairage RGB", "sparkles"),
      h("div", { class: "stack" }, rgbOn.el,
        h("div", { class: "row" }, field("Source", rgbSrc), field("Froid (°C)", cool), field("Chaud (°C)", hot), field("Couleur froide", coolC), field("Couleur chaude", hotC)),
        preview,
        h("p", { class: "muted small", text: "Nécessite OpenRGB sur le PC, avec le serveur SDK activé (onglet « SDK Server » → Start Server)." }))),
    h("div", { class: "card" }, cardHead("Réseau", "globe"),
      h("div", { class: "stack" }, field("Cibles de ping fixes (5 max)", targets.el),
        h("p", { class: "muted small", text: "La box et le serveur du jeu en cours sont détectés et mesurés automatiquement." }))),
    h("div", { class: "card" }, cardHead("Seuils d'alerte", "bell"),
      h("div", { class: "stack" },
        h("div", { class: "row" }, field("CPU °C", al.cpu), field("GPU °C", al.gpu), field("SSD °C", al.ssd), field("Ping ms", al.ping), field("Perte %", al.loss)),
        procs.el)));

  return {
    el,
    read: () => ({
      game_mode: { enabled: gmOn.i.checked, power_plan: gmPower.i.checked, suspend: suspend.get(), close: close.get() },
      rgb: { enabled: rgbOn.i.checked, source: rgbSrc.value, cool: +cool.value, hot: +hot.value, cool_color: coolC.value, hot_color: hotC.value },
      net: { targets: targets.get() },
      alerts: { cpu_temp: +al.cpu.value, gpu_temp: +al.gpu.value, ssd_temp: +al.ssd.value, ping_ms: +al.ping.value, loss_pct: +al.loss.value },
      privacy: { send_processes: procs.i.checked },
    }),
  };
}

export const COMMANDS = [
  { kind: "boost_on", label: "Boost", icon: "rocket", tip: "Conditions optimales : alimentation max, cache mémoire vidé, priorité au jeu, applis de synchro en pause." },
  { kind: "boost_off", label: "Arrêter le Boost", icon: "x", tip: "Restaure tout." },
  { kind: "run_benchmark", label: "Lancer un benchmark", icon: "rocket", tip: "CPU, mémoire et disque (~30 s). Refusé si une partie est en cours." },
  { kind: "net_speedtest", label: "Test de débit Internet", icon: "download", tip: "Téléchargement de test pendant 10 s maximum." },
  { kind: "game_mode_on", label: "Activer le mode jeu", icon: "gamepad", tip: "Jusqu'à désactivation manuelle." },
  { kind: "game_mode_off", label: "Désactiver le mode jeu", icon: "x", tip: "Restaure l'alimentation et reprend les applis suspendues." },
  { kind: "rescan", label: "Rescanner les jeux", icon: "refresh", tip: "Met à jour l'inventaire (jeux, pilotes)." },
  { kind: "driver_scan", label: "Chercher des pilotes", icon: "download", tip: "Interroge Windows Update (peut prendre quelques minutes)." },
  { kind: "agent_update", label: "Mettre à jour l'agent", icon: "download", tip: "Installe la dernière version publiée sur GitHub (empreinte vérifiée), puis redémarre l'agent. Jamais pendant une partie." },
];

export function commandHistory(rows, agentsById) {
  const label = (k) => COMMANDS.find((c) => c.kind === k)?.label || ({ steam_install: "Installation Steam", driver_install: "Installation de pilote" }[k] || k);
  const st = { pending: ["", "En attente"], sent: ["brand", "Envoyée"], done: ["good", "Terminée"], failed: ["crit", "Échec"], rejected: ["warn", "Refusée par le PC"], expired: ["", "Expirée"] };
  if (!rows.length) return h("p", { class: "muted small", text: "Aucune commande envoyée." });
  return h("div", { class: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, h("th", { text: "Date" }), agentsById ? h("th", { text: "Machine" }) : null, h("th", { text: "Action" }), h("th", { text: "Statut" }), h("th", { text: "Détail" }))),
    h("tbody", null, rows.map((c) => h("tr", null,
      h("td", { class: "muted", text: dateTime(c.created_at) }),
      agentsById ? h("td", { text: agentsById.get(c.agent_id)?.name || "—" }) : null,
      h("td", { text: label(c.kind) + (c.args?.appid ? ` (${c.args.appid})` : "") }),
      h("td", null, h("span", { class: "badge " + (st[c.status]?.[0] || ""), text: st[c.status]?.[1] || c.status })),
      h("td", { class: "small muted", text: c.result?.error || (c.result ? JSON.stringify(c.result).slice(0, 120) : "") }))))));
}

export async function settings(ctx) {
  const a = await q(sb.from("agents").select("id,name,policy,remote:inventory->remote_actions,features:last_data->features,ver:last_data->>agent_version").eq("id", ctx.agentId).maybeSingle());
  const form = policyForm(a?.policy || {});
  const save = h("button", { type: "button", class: "btn primary" }, icon("check"), "Enregistrer la politique");
  save.addEventListener("click", () => busy(save, async () => {
    await rpc("set_my_policy", { p_agent: ctx.agentId, p_policy: form.read() });
    toast("Politique enregistrée : appliquée par l'agent sous 20 s.");
  }));

  const histHost = h("div");
  const loadHist = async () => histHost.replaceChildren(commandHistory(await q(sb.from("commands").select("*").eq("agent_id", ctx.agentId).order("created_at", { ascending: false }).limit(25))));
  const send = async (btn, kind, args = {}) => busy(btn, async () => {
    await rpc("queue_my_command", { p_agent: ctx.agentId, p_kind: kind, p_args: args });
    toast("Commande envoyée (prise en compte sous 20 s).");
    loadHist();
  });
  const appid = h("input", { type: "number", min: "1", placeholder: "AppID Steam (ex. 730)", style: { maxWidth: "200px" } });
  const steamBtn = h("button", { type: "button", class: "btn" }, icon("download"), "Installer via Steam");
  steamBtn.addEventListener("click", () => {
    const n = parseInt(appid.value, 10);
    if (!(n > 0)) return toast("AppID invalide.", true);
    send(steamBtn, "steam_install", { appid: n });
  });

  put(ctx.root, 
    (a?.remote === false || a?.features?.remote_actions === false) ? h("div", { class: "callout warn" }, icon("shield"), h("div", null, h("strong", { text: "Actions à distance refusées par ce PC" }),
      h("div", { class: "muted small", text: "Par sécurité, le propriétaire du PC doit les autoriser localement : PcMonitorAgent.exe setup … --allow-remote (ou répondre « o » dans l'assistant). La politique (mode jeu automatique, RGB, alertes) s'applique quand même." }))) : null,
    agentUpdateCard(ctx.agentId, a?.ver, a?.features, () => loadHist()),
    form.el,
    h("div", { class: "row" }, h("span", { class: "spacer" }), save),
    h("div", { class: "card" }, cardHead("Actions à distance", "play"),
      h("div", { class: "row" }, COMMANDS.filter((c) => c.kind !== "agent_update").map((c) => { const b = h("button", { type: "button", class: "btn", title: c.tip }, icon(c.icon), c.label); b.addEventListener("click", () => send(b, c.kind)); return b; })),
      h("div", { class: "row", style: { marginTop: "12px" } }, appid, steamBtn,
        h("span", { class: "muted small", text: "Steam affiche sa propre fenêtre de confirmation sur le PC (session ouverte requise)." })),
      h("p", { class: "muted small", style: { marginTop: "12px" }, text: "Liste fermée : aucune autre commande ne peut être exécutée, même par un administrateur." })),
    h("div", { class: "card" }, cardHead("Historique des commandes", "clock"), histHost));
  ctx.poll(loadHist, 10e3);
}
