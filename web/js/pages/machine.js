/* Fiche d'un PC : Boost, aperçu, certificat de revente, valeur & garantie. */
import { h, put, fill, icon, tabs, fmt, temp, pct, bytes, ago, isNum } from "../ui.js";
import { sb, q } from "../supa.js";
import { AGENT_COLS, canControl, modelLine, specs, status, boostOrb, isOnline } from "../pc.js";
import { agentUpdateCard } from "../updates.js";
import { liveLog } from "../live-log.js";

const TABS = [
  { id: "overview", label: "Aperçu", icon: "pulse" },
  { id: "cert", label: "Certificat", icon: "seal" },
  { id: "value", label: "Valeur", icon: "tag" },
];

export async function render(ctx, [id, tab]) {
  let agent = await q(sb.from("agents").select(AGENT_COLS).eq("id", id).maybeSingle());
  if (!agent) { put(ctx.root, h("div", { class: "card empty", text: "PC introuvable ou accès refusé." })); return; }
  const control = canControl(agent);
  const active = TABS.some((t) => t.id === tab) ? tab : "overview";

  const heroHost = h("div");
  const body = h("div", { class: "stack", style: { gap: "18px" } });
  put(ctx.root,
    h("a", { class: "crumb", href: "#/" }, icon("back"), "Mes PC"),
    heroHost,
    h("div", { class: "row" }, tabs(TABS, active, (t) => { history.replaceState(null, "", `#/m/${id}/${t}`); show(t); })),
    body);

  const drawHero = (a) => {
    const s = specs(a);
    fill(heroHost, h("section", { class: "glass hero" },
      h("div", { class: "stack", style: { gap: "12px" } },
        h("div", { class: "row" }, status(a), a.last_seen ? h("span", { class: "small muted", text: "· vu " + ago(a.last_seen) }) : null),
        h("h1", { text: a.name }),
        h("div", { class: "sub", text: modelLine(a) }),
        h("div", { class: "chips" }, [s.cpu, s.gpu, s.ram].filter(Boolean).map((t) => h("span", { class: "badge", text: t })))),
      control ? boostOrb(a) : null));
  };
  drawHero(agent);

  const reload = async () => {
    agent = await q(sb.from("agents").select(AGENT_COLS).eq("id", id).maybeSingle()) || agent;
    drawHero(agent);
    return agent;
  };

  let sub = null;
  async function show(t) {
    sub?.leave.forEach((f) => f());
    ctx.timers.forEach(clearInterval);
    ctx.timers.length = 0;
    body.replaceChildren();
    sub = { ...ctx, root: body, leave: [], get agent() { return agent; }, reload, control };
    if (t === "cert") return (await import("./machine-cert.js")).render(sub);
    if (t === "value") return (await import("./machine-value.js")).render(sub);
    return overview(sub);
  }
  ctx.onLeave(() => sub?.leave.forEach((f) => f()));
  await show(active);
}

// ------------------------------------------------------------------ aperçu

function overview(ctx) {
  const tilesHost = h("div", { class: "tiles" });
  const confHost = h("div");
  const agentHost = h("div");
  put(ctx.root, tilesHost, ctx.control ? liveLog(ctx, ctx.agent.id) : null, h("div", { class: "grid g2" }, confHost, agentHost));

  const tile = (label, ico, value, unit, barPct, warnAt = 80, critAt = 92) => h("div", { class: "card tile" },
    h("div", { class: "label" }, icon(ico), label),
    h("div", { class: "value" }, isNum(value) ? fmt(value) : "—", isNum(value) ? h("small", { text: unit }) : null),
    isNum(barPct) ? h("div", { class: "bar" + (barPct >= critAt ? " crit" : barPct >= warnAt ? " warn" : "") }, h("span", { style: { width: Math.min(100, barPct) + "%" } })) : null);

  ctx.poll(async () => {
    const a = await ctx.reload();
    const sm = a.last_data?.summary || {};
    const online = isOnline(a);
    const sysDisk = (a.last_data?.disks || []).find((d) => /^c:/i.test(d.name || ""));
    fill(tilesHost,
      // Barre = charge (100 % en jeu est normal : pas de couleur d'alerte).
      tile("Processeur", "cpu", online ? sm.cpu_temp : null, "°C", online ? sm.cpu_load : null, 101, 101),
      tile("Carte graphique", "gpu", online ? sm.gpu_temp : null, "°C", online ? sm.gpu_load : null, 101, 101),
      tile("Mémoire utilisée", "memory", online ? sm.ram_pct : null, "%", online ? sm.ram_pct : null),
      tile("Espace libre (C:)", "disk", sysDisk ? sysDisk.free / 1e9 : null, "Go", sysDisk?.total ? 100 - (sysDisk.free / sysDisk.total) * 100 : null, 85, 95));

    const hw = a.inventory?.hardware || {};
    const he = a.health || {};
    const rows = [
      ["Processeur", hw.cpu], ["Carte graphique", (hw.gpus || []).map((g) => g.name).join(" + ")],
      ["Mémoire", hw.ram_bytes ? `${Math.round(hw.ram_bytes / 1024 ** 3)} Go${hw.ram_mts ? " · " + hw.ram_mts + " MT/s" : ""}` : null],
      ["Stockage", (hw.disks || []).map((d) => [d.name, d.size ? bytes(d.size) : null].filter(Boolean).join(" · ")).join(" / ")],
      ["Carte mère", hw.board], ["Windows", he.system?.windows || hw.os], ["BIOS", hw.bios ? `${hw.bios}${hw.bios_date ? " (" + hw.bios_date + ")" : ""}` : null],
    ].filter((r) => r[1]);
    fill(confHost, h("div", { class: "card" },
      h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("cpu")), h("h2", { text: "Configuration" })),
      rows.length ? h("div", { class: "kv" }, rows.flatMap(([k, v]) => [h("div", { text: k }), h("div", { text: v })]))
        : h("p", { class: "muted", text: "Le PC n'a pas encore envoyé sa configuration (quelques minutes après l'installation)." })));
  }, 10e3);

  if (ctx.control) {
    const a = ctx.agent;
    fill(agentHost, h("div", { class: "stack" },
      agentUpdateCard(a.id, a.last_data?.agent_version, a.last_data?.features),
      a.last_data?.features?.remote_actions === false ? h("div", { class: "callout warn" }, icon("shield"),
        h("div", null, h("strong", { text: "Boost désactivé sur ce PC" }),
          h("div", { class: "small muted", text: "Par sécurité, il faut l'autoriser sur le PC lui-même : relance PcMonitorAgent.exe et réponds « o » à la question des actions à distance." }))) : null));
  }
}

export { pct, temp };
