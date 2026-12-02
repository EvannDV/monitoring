/* Journal en direct d'un PC : actions envoyées depuis le site (avec leur suivi) + messages de l'agent. */
import { h, fill, icon } from "./ui.js";
import { sb, q } from "./supa.js";

const LABELS = {
  agent_update: "Mise à jour de l'agent", health_check: "Analyse de santé", boost_on: "Boost activé", boost_off: "Boost arrêté",
  run_benchmark: "Benchmark", net_speedtest: "Test de débit", rescan: "Nouveau scan", driver_scan: "Recherche de pilotes",
  driver_install: "Installation de pilote", game_mode_on: "Mode jeu activé", game_mode_off: "Mode jeu arrêté", steam_install: "Installation Steam",
};
const STATUS = { pending: ["", "en attente du PC"], sent: ["brand", "reçue par le PC…"], done: ["good", "terminée"], failed: ["crit", "échec"], rejected: ["warn", "refusée par le PC"], expired: ["", "expirée"] };

const time = (iso) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const day = (iso) => new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });

function commandDetail(c) {
  const r = c.result || {};
  if (r.error) return r.error;
  if (c.kind === "agent_update") return r.up_to_date ? `Déjà à jour (v${r.version})` : r.to ? `v${r.from} → v${r.to} : redémarrage de l'agent` : "";
  if (c.kind === "health_check" && c.status === "done") return "Bilan enregistré";
  return "";
}

export function liveLog(ctx, agentId) {
  const box = h("div", { class: "log-console", attrs: { role: "log", "aria-live": "polite" } }, h("div", { class: "log-line muted" }, "Chargement…"));
  const dot = h("span", { class: "live-dot" });
  const card = h("div", { class: "card stack" },
    h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("list")), h("h2", { text: "Journal en direct" }), h("span", { class: "row small muted", style: { gap: "8px" } }, dot, "en direct")),
    box,
    h("p", { class: "tiny faint", text: "Actions envoyées depuis le site et messages de l'agent (version 2.7 ou plus), mis à jour toutes les 3 secondes. Conservés 7 jours." }));

  let lastKey = "";
  ctx.poll(async () => {
    const [cmds, logs] = await Promise.all([
      q(sb.from("commands").select("id,kind,status,created_at,sent_at,done_at,result").eq("agent_id", agentId).order("created_at", { ascending: false }).limit(15)),
      q(sb.from("agent_logs").select("id,at,level,msg").eq("agent_id", agentId).order("id", { ascending: false }).limit(80)).catch(() => []),
    ]);
    const entries = [
      ...logs.map((l) => ({ at: l.at, kind: "log", l })),
      ...cmds.map((c) => ({ at: c.created_at, kind: "cmd", c })),
    ].sort((a, b) => new Date(a.at) - new Date(b.at));
    const key = entries.map((e) => (e.kind === "cmd" ? `${e.c.id}:${e.c.status}` : e.l.id)).join(",");
    if (key === lastKey) return;
    lastKey = key;
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 40;   // reste en bas si on y était
    const today = new Date().toDateString();
    fill(box, entries.length ? entries.map((e) => {
      const stamp = (new Date(e.at).toDateString() === today ? "" : day(e.at) + " ") + time(e.at);
      if (e.kind === "log") return h("div", { class: "log-line " + e.l.level }, h("span", { class: "log-time", text: stamp }),
        h("span", { text: e.l.msg.replace(/^Commande reçue : (\w+)/, (_, k) => "Commande reçue : " + (LABELS[k] || k)) }));
      const [cls, label] = STATUS[e.c.status] || ["", e.c.status];
      const detail = commandDetail(e.c);
      return h("div", { class: "log-line cmd" }, h("span", { class: "log-time", text: stamp }),
        h("span", null, "→ ", h("strong", { text: LABELS[e.c.kind] || e.c.kind }), " ", h("span", { class: "badge " + cls, text: label }), detail ? h("span", { class: "log-detail", text: " " + detail }) : null));
    }) : [h("div", { class: "log-line muted", text: "Rien pour l'instant : les actions et les messages du PC apparaîtront ici." })]);
    if (stick) box.scrollTop = box.scrollHeight;
  }, 3000);
  return card;
}
