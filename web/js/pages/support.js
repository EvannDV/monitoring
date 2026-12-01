/* Support IT du groupe (admin) : repérer les soucis avant qu'on vienne se plaindre. */
import { h, put, icon, fmt, ago, dateOnly, bytes } from "../ui.js";
import { sb, q, rpc } from "../supa.js";
import { avatar } from "../social.js";
import { latestAgent, cmpVersion } from "../updates.js";

export async function render(ctx) {
  const list = h("div", { class: "stack" });
  const summary = h("div", { class: "kpis" });
  put(ctx.root,
    h("div", { class: "page-head" }, h("div", { class: "titles" }, h("h1", null, "Support ", h("span", { class: "grad-text", text: "IT" })),
      h("p", { class: "muted", text: "Tous les points d'attention du parc, triés par gravité : chaleur, bridage, pilotes, disques, plantages, agents…" }))),
    summary, list);

  ctx.poll(async () => {
    const [agents, board, crashes, latest] = await Promise.all([
      q(sb.from("agents").select("id,name,owner_id,revoked,last_seen,summary:last_data->summary,disks:last_data->disks,ver:last_data->>agent_version," +
        "drivers:inventory->drivers,remote:inventory->remote_actions,drv_allowed:inventory->driver_updates,driver_updates,features:last_data->features").order("name")),
      rpc("social_board"),
      q(sb.from("alerts").select("agent_id,kind,title,ts,severity").in("kind", ["crash", "offline", "temp_critical", "throttling"]).gt("ts", new Date(Date.now() - 7 * 864e5).toISOString()).limit(500)),
      latestAgent(),
    ]);
    const owners = new Map(board.map((u) => [u.id, u]));
    const newestAgent = latest?.version || agents.map((a) => a.ver).filter(Boolean).sort((x, y) => cmpVersion(y, x))[0];
    const issues = [];
    const add = (sev, a, title, detail, href) => issues.push({ sev, a, title, detail, href: href || `#/m/${a.id}` });

    for (const a of agents.filter((x) => !x.revoked)) {
      const s = a.summary || {};
      const online = a.last_seen && Date.now() - new Date(a.last_seen) < 90e3;
      if (online) {
        if (s.cpu_temp >= 90) add(3, a, `CPU à ${fmt(s.cpu_temp)} °C`, "Refroidissement à vérifier (ventilateur, pâte thermique, poussière).", `#/m/${a.id}/care`);
        if (s.gpu_temp >= 85) add(3, a, `GPU à ${fmt(s.gpu_temp)} °C`, "Courbe de ventilation, flux d'air du boîtier, poussière.", `#/m/${a.id}/care`);
        if (s.cpu_throttle > 0 || s.gpu_throttle > 0) add(2, a, "Bridage en cours", `${s.cpu_throttle > 0 ? "CPU " : ""}${s.gpu_throttle > 0 ? "GPU" : ""} réduit sa fréquence.`);
      } else if (a.last_seen && Date.now() - new Date(a.last_seen) > 7 * 864e5) {
        add(1, a, "Hors ligne depuis plus d'une semaine", `Dernier contact ${ago(a.last_seen)}. Agent désinstallé ou PC remplacé ?`);
      }
      for (const d of a.disks || []) if (d.total && d.free / d.total < 0.08) add(2, a, `Disque ${d.name} presque plein`, `${bytes(d.free)} libres sur ${bytes(d.total)}.`, `#/m/${a.id}/care`);
      const gpu = (a.drivers || []).find((d) => d.kind === "gpu");
      if (gpu?.date && Date.now() - new Date(gpu.date) > 270 * 864e5) add(1, a, "Pilote GPU ancien", `${gpu.friendly || gpu.version} du ${dateOnly(gpu.date)}.`, `#/m/${a.id}/care`);
      const wu = Array.isArray(a.driver_updates) ? a.driver_updates.length : 0;
      if (wu) add(1, a, `${wu} pilote(s) disponible(s) via Windows Update`, (a.driver_updates || []).slice(0, 3).map((u) => u.title).join(" · ") + (a.drv_allowed ? "" : " — installation à distance non autorisée sur ce PC"), `#/m/${a.id}/care`);
      if (newestAgent && a.ver && cmpVersion(newestAgent, a.ver) > 0) add(1, a, `Agent v${a.ver} pas à jour`, a.features?.auto_update ? `v${newestAgent} disponible : il se mettra à jour seul, ou tout de suite depuis Réglages → Version de l'agent (ou Déploiement pour tout le parc).` : `v${newestAgent} disponible. Cet agent ne se met pas à jour seul : dernière installation manuelle à faire.`, `#/m/${a.id}/settings`);
      if (a.features && a.features.presentmon !== "actif" && online) add(1, a, "FPS non mesurés", `PresentMon : ${a.features.presentmon || "absent"}.`);
      const crash = crashes.filter((c) => c.agent_id === a.id && c.kind === "crash");
      if (crash.length) add(3, a, `${crash.length} plantage(s) cette semaine`, crash.slice(0, 2).map((c) => c.title).join(" · "), "#/alerts");
    }
    issues.sort((x, y) => y.sev - x.sev);

    const kpi = (label, n, cls) => h("div", { class: "card kpi" }, h("span", { class: "k", text: label }), h("span", { class: "v", style: { color: n && cls ? `var(--${cls}-ink)` : null }, text: String(n) }));
    summary.replaceChildren(kpi("Urgent", issues.filter((i) => i.sev === 3).length, "crit"), kpi("À surveiller", issues.filter((i) => i.sev === 2).length, "warn"),
      kpi("À planifier", issues.filter((i) => i.sev === 1).length), kpi("Machines suivies", agents.filter((a) => !a.revoked).length));
    list.replaceChildren(...(issues.length ? issues.map((i) => {
      const o = owners.get(i.a.owner_id);
      return h("a", { class: "card alert-item", href: i.href, style: { color: "inherit", textDecoration: "none" } },
        h("div", { class: "alert-ico " + (i.sev === 3 ? "critical" : i.sev === 2 ? "warning" : "info") }, icon(i.sev === 3 ? "flame" : i.sev === 2 ? "alert" : "wrench")),
        h("div", { style: { minWidth: 0 } }, h("div", { class: "row", style: { gap: "8px" } }, h("span", { class: "alert-title", text: i.title }), h("span", { class: "badge", text: i.a.name })),
          h("p", { class: "muted small", style: { marginTop: "4px" }, text: i.detail })),
        o ? h("span", { class: "row", style: { gap: "6px" } }, avatar(o, 26, o.status), h("span", { class: "small", text: o.name })) : h("span"));
    }) : [h("div", { class: "card empty" }, icon("check"), h("p", { text: "Rien à signaler sur le parc. 🎉" }))]));
  }, 30e3);
}

