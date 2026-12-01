/* Mise à jour de l'agent : dernière Release GitHub (agent-vX.Y.Z) et bouton « Mettre à jour ». */
import { h, icon, cardHead, busy, toast, dateOnly } from "./ui.js";
import { rpc } from "./supa.js";

const CFG = window.PCM_CONFIG;
const REPO = /^[\w.-]+\/[\w.-]+$/.test(CFG.repo || "") ? CFG.repo : "EvannDV/monitoring";
let cache = null;

/** Compare deux versions « 2.4.0 » : > 0 si a est plus récente. */
export function cmpVersion(a, b) {
  const pa = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0), pb = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

/** Dernière version publiée (mise en cache 10 min ; null si GitHub ne répond pas). */
export async function latestAgent() {
  if (cache && Date.now() - cache.at < 600e3) return cache.value;
  let value = null;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
    if (r.ok) {
      const j = await r.json();
      const m = /^agent-v(\d+\.\d+\.\d+)$/.exec(j.tag_name || "");
      const exe = (j.assets || []).find((x) => x.name === "PcMonitorAgent.exe");
      if (m && exe) value = { version: m[1], date: j.published_at, page: `https://github.com/${REPO}/releases/tag/${j.tag_name}`, download: `https://github.com/${REPO}/releases/download/${j.tag_name}/PcMonitorAgent.exe` };
    }
  } catch { /* hors ligne / limite GitHub : on réessaiera */ }
  cache = { at: Date.now(), value };
  return value;
}

export const needsUpdate = (installed, latest) => !!(installed && latest && cmpVersion(latest.version, installed) > 0);

/** Carte « Agent » de la page Réglages d'une machine. */
export function agentUpdateCard(agentId, installed, features, onQueued) {
  const body = h("div", { class: "stack", style: { gap: "10px" } }, h("p", { class: "muted small", text: "Recherche de la dernière version…" }));
  const card = h("div", { class: "card" }, cardHead("Version de l'agent", "download"), body);
  latestAgent().then((latest) => {
    const late = needsUpdate(installed, latest);
    const auto = features?.auto_update;   // undefined : agent trop ancien pour se mettre à jour seul
    const btn = h("button", { type: "button", class: "btn " + (late ? "primary" : "") }, icon("download"), late ? `Mettre à jour vers v${latest.version}` : "Vérifier et mettre à jour");
    btn.disabled = auto !== true;
    btn.addEventListener("click", () => busy(btn, async () => {
      await rpc("queue_my_command", { p_agent: agentId, p_kind: "agent_update", p_args: {} });
      toast("Mise à jour demandée : le PC la télécharge, vérifie l'empreinte puis redémarre l'agent (~1 min).");
      onQueued?.();
    }));
    body.replaceChildren(
      h("div", { class: "row", style: { gap: "10px" } },
        h("span", { class: "badge " + (late ? "warn" : installed ? "good" : ""), text: installed ? `Installée : v${installed}` : "Version inconnue" }),
        latest ? h("span", { class: "badge", text: `Dernière : v${latest.version} (${dateOnly(latest.date)})` }) : h("span", { class: "muted small", text: "GitHub injoignable pour l'instant." }),
        h("span", { class: "spacer" }), btn),
      auto === true ? h("p", { class: "muted small", text: "Mises à jour automatiques actives : le PC installe seul les nouvelles versions (vérification toutes les 6 h, jamais pendant une partie). Le bouton force la vérification tout de suite." })
        : auto === false ? h("p", { class: "muted small", text: "Mises à jour désactivées sur ce PC (installé avec --no-auto-update). Réinstalle-le sans cette option pour les activer." })
          : h("div", { class: "callout warn" }, icon("alert"), h("div", null, h("strong", { text: "Cet agent est trop ancien pour se mettre à jour tout seul" }),
            h("div", { class: "muted small" }, "Dernière installation manuelle : télécharge ",
              latest ? h("a", { href: latest.download, rel: "noopener", text: "PcMonitorAgent.exe" }) : "la dernière version",
              ", lance-le et réponds aux questions (ta configuration est conservée si tu remets le même token). Les versions suivantes s'installeront seules."))));
  });
  return card;
}
