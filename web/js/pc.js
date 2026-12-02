/* Éléments partagés autour d'un PC : statut, Boost, résumé de configuration. */
import { h, icon, busy, toast, confirmDialog, agentStatus, statusEl } from "./ui.js";
import { rpc, state, isAdmin, CFG } from "./supa.js";

export const AGENT_COLS = "id,name,owner_id,revoked,last_seen,last_ip,last_data,inventory,inventory_at,health,health_at,purchase_date,purchase_condition,purchase_price";

export const canControl = (agent) => isAdmin() || (agent?.owner_id && agent.owner_id === state.user?.id);
export const isOnline = (a) => !a.revoked && a.last_seen && Date.now() - new Date(a.last_seen) < CFG.offlineAfterSeconds * 1000 * 2;
export const status = (a) => statusEl(agentStatus({ ...a, game_name: null }, CFG.offlineAfterSeconds * 2));

/** Nom lisible d'un PC à partir de ce que l'agent a relevé. */
export function modelLine(a) {
  const sys = a.health?.system || {};
  const generic = /system product name|to be filled|default string|^ms-\w+$|^\s*$/i;
  const model = sys.model && !generic.test(sys.model) ? sys.model : null;
  const maker = brand(sys.manufacturer);
  const kind = sys.laptop ? "Portable" : "PC fixe";
  return model ? [maker, model].filter(Boolean).join(" ") : kind + (maker && !sys.laptop ? " · carte mère " + maker : maker ? " " + maker : "");
}

export function brand(m) {
  if (!m || /to be filled|default string|system manufacturer|^o\.?e\.?m/i.test(m)) return null;
  const known = [[/asustek|^asus/i, "ASUS"], [/micro-star|^msi/i, "MSI"], [/gigabyte/i, "Gigabyte"], [/asrock/i, "ASRock"], [/hewlett|^hp\b/i, "HP"], [/lenovo/i, "Lenovo"], [/dell/i, "Dell"], [/acer/i, "Acer"], [/microsoft/i, "Microsoft"], [/samsung/i, "Samsung"], [/razer/i, "Razer"]];
  const k = known.find(([re]) => re.test(m));
  return k ? k[1] : m.replace(/,? ?(inc\.?|co\.?,? ltd\.?|corporation|international|computer)$/i, "").trim();
}

export function specs(a) {
  const hw = a.inventory?.hardware || {};
  const gpu = (hw.gpus || []).map((g) => g?.name).find((n) => n && !/microsoft basic|parsec|virtual/i.test(n) && !/intel\(r\) (uhd|hd|iris)/i.test(n)) || (hw.gpus || [])[0]?.name;
  const ram = hw.ram_bytes ? Math.round(hw.ram_bytes / 1024 ** 3) + " Go de mémoire" : null;
  return {
    cpu: hw.cpu?.replace(/\((tm|r)\)|cpu @.*$|\d+-core processor|processor/gi, "").replace(/\s+/g, " ").trim() || null,
    gpu: gpu?.replace(/\((tm|r)\)/gi, "").replace(/nvidia |amd /gi, "").trim() || null,
    ram,
  };
}

/** Le bouton Boost : un orbe de verre. */
export function boostOrb(a) {
  const online = isOnline(a);
  const on = online && a.last_data?.game_mode?.boost === true;   // état périmé si le PC est hors ligne
  const remote = a.last_data?.features?.remote_actions;
  const b = h("button", { type: "button", class: "orb" + (on ? " on" : ""), attrs: { "aria-pressed": String(on) } },
    h("span", { class: "orb-inner" }, icon("rocket"), h("span", { text: on ? "Actif" : "Boost" })));
  b.disabled = !online;
  b.addEventListener("click", () => busy(b, async () => {
    if (!on && !(await confirmDialog("Activer le Boost ?",
      "Ton PC se consacre entièrement au jeu ou à l'appli au premier plan : priorité maximale, applis en arrière-plan mises en sommeil, mémoire libérée, synchronisations (OneDrive, Teams…) et mises à jour en pause, alimentation au maximum. Tout est restauré quand tu l'arrêtes.", "Booster"))) return;
    await rpc("queue_my_command", { p_agent: a.id, p_kind: on ? "boost_off" : "boost_on", p_args: {} });
    toast(on ? "Arrêt du Boost envoyé (≈ 10 s)." : "Boost envoyé : il s'applique d'ici 10 secondes.");
  }));
  const caption = !online ? "PC hors ligne" : remote === false ? "Autorise les actions à distance sur le PC pour l'utiliser" : on ? "Touche pour tout restaurer" : "Tout pour le jeu, en un geste";
  return h("div", { class: "orb-wrap" }, b, h("div", { class: "orb-caption", text: caption }));
}
