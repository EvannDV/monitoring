/* Onglets « Entretien » et « Capteurs » d'une machine. */
import { h, put, icon, cardHead, fmt, temp, bytes, ago, dateOnly, isNum, LAUNCHERS, busy, toast, confirmDialog, cover, duration } from "../ui.js";
import { sb, q, rpc, isAdmin } from "../supa.js";
import { LineChart } from "../charts.js";

const VENDOR_LINKS = [
  [/nvidia/i, "https://www.nvidia.com/fr-fr/drivers/"],
  [/amd|radeon|advanced micro/i, "https://www.amd.com/fr/support/download/drivers.html"],
  [/intel/i, "https://www.intel.fr/content/www/fr/fr/support/detect.html"],
  [/realtek/i, "https://www.realtek.com/Download/List?cate_id=593"],
];

/** Pilotes proposés par Windows Update pour ce PC : installation par le propriétaire ou un admin. */
async function wuCard(ctx) {
  const a = await q(sb.from("agents").select("driver_updates,driver_updates_at,allowed:inventory->driver_updates,feat:last_data->features").eq("id", ctx.agentId).maybeSingle());
  const list = Array.isArray(a?.driver_updates) ? a.driver_updates : [];
  const allowed = a?.allowed === true || a?.feat?.driver_updates === true;
  const checks = list.map((u) => [u, h("input", { type: "checkbox", checked: true })]);
  const install = h("button", { type: "button", class: "btn primary", disabled: !list.length || !allowed }, icon("download"), "Installer la sélection");
  const scan = h("button", { type: "button", class: "btn" }, icon("refresh"), "Chercher maintenant");
  install.addEventListener("click", () => busy(install, async () => {
    const ids = checks.filter(([, c]) => c.checked).map(([u]) => u.id);
    if (!ids.length) return toast("Coche au moins un pilote.", true);
    if (!(await confirmDialog("Installer les pilotes", `${ids.length} pilote(s) signé(s) Microsoft vont être téléchargés et installés via Windows Update. L'écran peut clignoter ; aucun redémarrage n'est forcé (le PC te le proposera si besoin). Pas pendant une partie !`, "Installer"))) return;
    await rpc("queue_my_command", { p_agent: ctx.agentId, p_kind: "driver_install", p_args: { update_ids: ids } });
    toast("Installation envoyée : suis l'avancement dans Réglages → Historique.");
  }));
  scan.addEventListener("click", () => busy(scan, async () => {
    await rpc("queue_my_command", { p_agent: ctx.agentId, p_kind: "driver_scan", p_args: {} });
    toast("Recherche lancée (quelques minutes). Recharge l'onglet ensuite.");
  }));
  return h("div", { class: "card" }, cardHead("Mettre à jour les pilotes", "download", h("span", { class: "muted small", text: a?.driver_updates_at ? `vérifié ${ago(a.driver_updates_at)}` : "jamais vérifié" })),
    !allowed ? h("div", { class: "callout warn", style: { marginBottom: "12px" } }, icon("shield"), h("span", { text: "L'installation à distance n'est pas autorisée sur ce PC. Relance PcMonitorAgent.exe (ou « setup … --allow-drivers ») et réponds « o » à la question sur les pilotes." })) : null,
    list.length ? h("div", { class: "stack", style: { gap: "8px" } }, checks.map(([u, c]) => h("label", { class: "check", style: { alignItems: "flex-start" } }, c,
      h("div", null, h("strong", { text: u.title }), h("div", { class: "small muted", text: [u.class, u.manufacturer, u.date && dateOnly(u.date), u.size && bytes(u.size)].filter(Boolean).join(" · ") })))))
      : h("p", { class: "muted", text: a?.driver_updates_at ? "Windows Update ne propose aucun pilote pour ce PC : tout est à jour de ce côté. 👍" : "Recherche pas encore effectuée (automatique toutes les 12 h)." }),
    h("div", { class: "row", style: { marginTop: "14px" } }, install, scan),
    h("p", { class: "muted small", style: { marginTop: "10px" }, text: "Seuls les pilotes signés que Microsoft propose pour CE PC peuvent être installés : aucune autre source, aucun exécutable arbitraire. Le CPU et la RAM n'ont pas de pilote à proprement parler (c'est le chipset et le BIOS) ; le BIOS n'est jamais mis à jour à distance (risque de rendre le PC inutilisable). Pour la toute dernière version GPU, NVIDIA App ou AMD Adrenalin restent plus rapides que Windows Update." }));
}

export async function care(ctx) {
  const [agent, drift, benches, fleet, recent] = await Promise.all([
    q(sb.from("agents").select("id,name,inventory,inventory_at,maintenance").eq("id", ctx.agentId).maybeSingle()),
    rpc("get_thermal_drift", { p_agent: ctx.agentId }),
    q(sb.from("benchmarks").select("*").eq("agent_id", ctx.agentId).order("ts", { ascending: false }).limit(20)),
    q(sb.from("agents").select("id,name,drivers:inventory->drivers").neq("id", ctx.agentId)),
    q(sb.from("game_sessions").select("background,duration_s").eq("agent_id", ctx.agentId).order("started_at", { ascending: false }).limit(30)),
  ]);
  const inv = agent?.inventory || {};

  // ---------------------------------------------------------------- dérive thermique
  const worst = ["cpu", "gpu"].map((k) => [k, drift?.[k]?.delta]).filter(([, d]) => isNum(d)).sort((a, b) => b[1] - a[1])[0];
  let callout;
  if (!worst) callout = h("div", { class: "callout" }, icon("info"), h("div", null, h("strong", { text: "Analyse en cours" }),
    h("div", { class: "muted small", text: "Il faut environ 3 semaines de mesures (dont des moments en charge) pour comparer la température à charge égale. Le panneau t'avertira si elle grimpe : signe de poussière ou de pâte thermique fatiguée." })));
  else if (worst[1] >= 5) callout = h("div", { class: "callout warn" }, icon("alert"), h("div", null,
    h("strong", { text: `Dépoussiérage conseillé : +${fmt(worst[1], 1)} °C sur le ${worst[0].toUpperCase()} à charge égale` }),
    h("div", { class: "muted small", text: "Par rapport à la période de référence, le composant chauffe nettement plus pour le même travail. Nettoie filtres, radiateurs et ventilateurs (air sec, PC éteint et débranché). Si ça persiste, la pâte thermique est peut-être à refaire." })));
  else if (worst[1] >= 3) callout = h("div", { class: "callout" }, icon("info"), h("div", null,
    h("strong", { text: `Légère hausse : +${fmt(worst[1], 1)} °C sur le ${worst[0].toUpperCase()}` }),
    h("div", { class: "muted small", text: "Rien d'alarmant, mais un petit coup d'air sec sur les filtres ne fera pas de mal (attention aussi à la température de la pièce)." })));
  else callout = h("div", { class: "callout good" }, icon("check"), h("div", null, h("strong", { text: "Refroidissement en forme" }),
    h("div", { class: "muted small", text: `Écart à charge égale : CPU ${fmt(drift?.cpu?.delta, 1)} °C · GPU ${fmt(drift?.gpu?.delta, 1)} °C par rapport à la référence.` })));

  const driftHost = h("div");
  const weeks = new Map();
  for (const k of ["cpu", "gpu"]) for (const w of drift?.[k]?.weeks || []) {
    const r = weeks.get(w.week) || { ts: new Date(w.week) };
    r[k] = Number(w.temp);
    weeks.set(w.week, r);
  }
  const cleanedBtn = h("button", { type: "button", class: "btn sm" }, icon("check"), "J'ai dépoussiéré");
  cleanedBtn.addEventListener("click", () => busy(cleanedBtn, async () => {
    if (!(await confirmDialog("Nouveau point de référence", "La comparaison repartira de zéro à partir d'aujourd'hui (les 14 prochains jours servent de référence)."))) return;
    await rpc("mark_cleaned", { p_agent: ctx.agentId });
    toast("Noté ! Nouvelle référence à partir d'aujourd'hui.");
  }));

  // ---------------------------------------------------------------- pilotes
  const drivers = inv.drivers || [];
  const fleetDrivers = fleet.flatMap((a) => (a.drivers || []).map((d) => ({ ...d, machine: a.name })));
  const driverRows = drivers.map((d) => {
    const newer = fleetDrivers.filter((f) => f.name === d.name && f.date && d.date && f.date > d.date).sort((a, b) => b.date.localeCompare(a.date))[0];
    const ageDays = d.date ? (Date.now() - new Date(d.date).getTime()) / 864e5 : null;
    const link = VENDOR_LINKS.find(([re]) => re.test(d.provider + " " + d.name))?.[1];
    return h("tr", null,
      h("td", null, h("span", { class: "badge", text: { gpu: "GPU", audio: "Audio", chipset: "Chipset", network: "Réseau" }[d.kind] || d.kind })),
      h("td", null, h("strong", { text: d.name }), h("div", { class: "small muted", text: d.provider })),
      h("td", { class: "mono", text: d.friendly || d.version }),
      h("td", null, d.date ? dateOnly(d.date) : "—", ageDays > 270 ? h("span", { class: "badge warn", style: { marginLeft: "8px" }, text: "ancien" }) : null),
      h("td", null, newer ? h("span", { class: "badge brand", text: `plus récent sur ${newer.machine} (${newer.friendly || newer.version})` }) : h("span", { class: "muted small", text: "—" })),
      h("td", { class: "r" }, link ? h("a", { class: "btn sm", href: link, target: "_blank", rel: "noopener noreferrer" }, "Vérifier") : null));
  });

  // ---------------------------------------------------------------- bibliothèques / nettoyage
  const libs = (inv.libraries || []).sort((a, b) => b.size - a.size);
  const maxLib = Math.max(1, ...libs.map((l) => l.size));
  const cleanup = inv.cleanup || [];
  const cleanupTotal = cleanup.reduce((s, g) => s + (g.size || 0), 0);

  // ---------------------------------------------------------------- processus gourmands pendant les parties
  const bg = new Map();
  for (const s of recent) for (const b of s.background || []) {
    const e = bg.get(b.name) || { name: b.name, cpu: 0, net: 0, n: 0 };
    e.cpu += b.cpu; e.net += b.net; e.n++;
    bg.set(b.name, e);
  }
  const hogs = [...bg.values()].map((e) => ({ ...e, cpu: e.cpu / e.n, net: e.net / e.n })).sort((a, b) => b.n - a.n || b.cpu - a.cpu).slice(0, 10);

  // ---------------------------------------------------------------- matériel
  const hw = inv.hardware || {};
  const spec = (k, v) => v ? h("div", { class: "sensor" }, h("span", { class: "muted", text: k }), h("span", { class: "v", text: v })) : null;

  const wu = ctx.control ? await wuCard(ctx).catch(() => null) : null;
  put(ctx.root, wu,
    h("div", { class: "card" }, cardHead("Refroidissement & poussière", "fan", cleanedBtn), callout,
      h("div", { style: { height: "14px" } }), driftHost,
      h("p", { class: "muted small", style: { marginTop: "8px" }, text: `Température moyenne par semaine quand la charge dépasse 50 %. Référence depuis le ${dateOnly(drift?.baseline_from)}${drift?.last_cleaned ? ` (dernier nettoyage : ${dateOnly(drift.last_cleaned)})` : ""}.` })),
    h("div", { class: "card" }, cardHead("Pilotes", "download", h("span", { class: "muted small", text: agent?.inventory_at ? `inventaire ${ago(agent.inventory_at)}` : "" })),
      drivers.length ? h("div", { class: "table-wrap" }, h("table", null,
        h("thead", null, h("tr", null, h("th", { text: "Type" }), h("th", { text: "Périphérique" }), h("th", { text: "Version" }), h("th", { text: "Date" }), h("th", { text: "Parc" }), h("th"))),
        h("tbody", null, driverRows))) : h("p", { class: "muted", text: "Inventaire pas encore reçu (envoyé quelques minutes après le démarrage de l'agent)." }),
      h("p", { class: "muted small", style: { marginTop: "10px" }, text: "Les fabricants ne proposent pas d'API publique fiable pour connaître la dernière version : le panneau signale les pilotes anciens et ceux plus récents installés sur tes autres machines. Le bouton « Vérifier » ouvre la page officielle." })),
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("Espace des bibliothèques de jeux", "disk", h("span", { class: "muted small", text: `${(inv.games || []).length} jeux` })),
        libs.length ? h("div", { class: "bars" }, libs.map((l) => h("div", { class: "bar-row" },
          h("span", { class: "name", text: `${LAUNCHERS[l.launcher] || l.launcher} · ${l.drive || "?"}` }),
          h("div", { class: "track" }, h("span", { style: { width: (100 * l.size) / maxLib + "%" } })),
          h("span", { class: "val", text: bytes(l.size) })))) : h("p", { class: "muted small", text: "Aucune bibliothèque détectée (Steam, Epic, GOG, Battle.net, EA, Ubisoft…)." })),
      h("div", { class: "card" }, cardHead("Jeux à désinstaller ?", "trash", cleanupTotal ? h("span", { class: "badge good", text: `${bytes(cleanupTotal)} récupérables` }) : null),
        cleanup.length ? h("div", { class: "stack", style: { gap: "10px" } }, cleanup.map((g) => h("div", { class: "row", style: { flexWrap: "nowrap" } },
          cover(g.key, g.name, true),
          h("div", { style: { flex: 1, minWidth: 0 } }, h("strong", { text: g.name }), h("div", { class: "small muted", text: `${LAUNCHERS[g.launcher] || g.launcher} · ${g.last_played ? "lancé " + ago(g.last_played) : "jamais lancé (d'après les données disponibles)"}` })),
          h("strong", { class: "num", text: bytes(g.size) }))))
          : h("p", { class: "muted small", text: "Rien à signaler : aucun gros jeu (> 5 Go) inutilisé depuis plus de 90 jours." }))),
    h("div", { class: "card" }, cardHead("Applications gourmandes pendant tes parties", "flame"),
      hogs.length ? h("div", { class: "table-wrap" }, h("table", null,
        h("thead", null, h("tr", null, h("th", { text: "Processus" }), h("th", { class: "r", text: "Sessions" }), h("th", { class: "r", text: "CPU moyen" }), h("th", { class: "r", text: "Réseau moyen" }))),
        h("tbody", null, hogs.map((e) => h("tr", null, h("td", { text: e.name }), h("td", { class: "r", text: String(e.n) }), h("td", { class: "r", text: fmt(e.cpu, 1) + " %" }), h("td", { class: "r", text: bytes(e.net, true) }))))))
        : h("p", { class: "muted small", text: "Aucune application gênante repérée pendant les dernières sessions." }),
      hogs.length && isAdmin() ? h("p", { class: "small", style: { marginTop: "10px" } }, "Astuce : ajoute-les à la liste de suspension du ", h("a", { href: `#/m/${ctx.agentId}/settings`, text: "mode jeu" }), " pour les mettre en pause automatiquement pendant tes parties.") : null),
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("Benchmarks", "rocket", h("a", { class: "btn sm", href: "#/ranking" }, "Classement")),
        benches.length ? benchView(benches) : h("p", { class: "muted small", text: isAdmin() ? "Aucun benchmark. Lance-en un depuis l'onglet Réglages (actions à distance autorisées sur le PC)." : "Aucun benchmark pour l'instant." })),
      h("div", { class: "card" }, cardHead("Configuration", "cpu"),
        Object.keys(hw).length ? h("div", null,
          spec("Processeur", hw.cpu && `${hw.cpu} (${hw.cores} cœurs / ${hw.threads} threads)`),
          (hw.gpus || []).map((g) => spec("Carte graphique", `${g.name}${g.resolution ? ` · ${g.resolution} @ ${g.refresh} Hz` : ""}`)),
          spec("Mémoire", hw.ram_bytes && `${bytes(hw.ram_bytes)} · ${hw.ram_sticks} barrette(s)${hw.ram_mts ? ` · ${hw.ram_mts} MT/s` : ""}`),
          spec("Carte mère", hw.board),
          spec("BIOS", hw.bios && `${hw.bios}${hw.bios_date ? " · " + dateOnly(hw.bios_date) : ""}`),
          spec("Système", hw.os && `${hw.os} (build ${hw.os_build})`),
          (hw.disks || []).map((d) => spec("Stockage", `${d.name} · ${[d.bus, d.type].filter(Boolean).join(" ")} · ${bytes(d.size)}`)),
          spec("Agent", `v${inv.agent_version || "?"} · PresentMon ${inv.presentmon ? "installé" : "absent"} · actions à distance ${inv.remote_actions ? "autorisées" : "refusées"}`))
          : h("p", { class: "muted small", text: "Inventaire pas encore reçu." }))));

  if (weeks.size) {
    const c = new LineChart(driftHost, { series: [{ key: "cpu", label: "CPU", color: "--s1" }, { key: "gpu", label: "GPU", color: "--s2" }], format: temp, area: false });
    c.setData([...weeks.values()].sort((a, b) => a.ts - b.ts));
  }
}

function benchView(rows) {
  const last = rows[0];
  const k = (label, v, unit) => h("div", { class: "kpi" }, h("span", { class: "k", text: label }), h("span", { class: "v", style: { fontSize: "22px" } }, fmt(v), h("small", { text: unit })));
  const cpu = rows.find((r) => isNum(r.cpu_multi)), net = rows.find((r) => isNum(r.net_down));
  return h("div", { class: "stack" },
    h("div", { class: "kpis" },
      k("CPU 1 cœur", cpu?.cpu_single, "pts"), k("CPU multi", cpu?.cpu_multi, "pts"), k("Mémoire", cpu?.mem_bw, "Go/s"),
      k("Disque (lecture)", cpu?.disk_read, "Mo/s"), k("Disque (écriture)", cpu?.disk_write, "Mo/s"), k("Internet", net?.net_down, "Mbit/s")),
    h("p", { class: "muted small", text: `Dernier test ${ago(last.ts)}. Les scores CPU sont des points relatifs, comparables entre tes machines.` }));
}

// ======================================================================= CAPTEURS
const UNITS = {
  Temperature: (v) => fmt(v, 1) + " °C", Load: (v) => fmt(v, 1) + " %", Control: (v) => fmt(v, 1) + " %", Level: (v) => fmt(v, 1) + " %",
  Humidity: (v) => fmt(v, 1) + " %", Clock: (v) => fmt(v) + " MHz", Voltage: (v) => v.toFixed(3) + " V", Current: (v) => fmt(v, 1) + " A",
  Power: (v) => fmt(v, 1) + " W", Fan: (v) => fmt(v) + " tr/min", Flow: (v) => fmt(v, 1) + " L/h", Data: (v) => fmt(v, 1) + " Go",
  SmallData: (v) => fmt(v) + " Mo", Throughput: (v) => bytes(v, true), Frequency: (v) => fmt(v) + " Hz", Energy: (v) => fmt(v) + " mWh",
  Noise: (v) => fmt(v, 1) + " dBA", TimeSpan: (v) => duration(v), Factor: (v) => fmt(v, 2),
};

export function sensors(ctx) {
  const filter = h("input", { type: "search", placeholder: "Filtrer : fan, core, nvme, voltage…", attrs: { "aria-label": "Filtrer les capteurs" }, style: { maxWidth: "360px" } });
  const list = h("div");
  let data = [];
  const paint = () => {
    const qy = filter.value.trim().toLowerCase();
    const blocks = [];
    for (const x of data) {
      const ss = (x.sensors || []).filter((s) => !qy || `${x.name} ${s.n} ${s.t}`.toLowerCase().includes(qy));
      if (!ss.length) continue;
      blocks.push(h("div", { class: "hw" }, h("h3", null, x.name, h("span", { class: "badge", text: x.type })),
        h("div", { class: "sensors" }, ss.map((s) => h("div", { class: "sensor" }, h("span", { text: s.n, title: s.t }),
          h("span", { class: "v", text: isNum(s.v) ? (UNITS[s.t] || ((v) => fmt(v, 1)))(s.v) : "—" }))))));
    }
    list.replaceChildren(...(blocks.length ? blocks : [h("p", { class: "muted", text: qy ? "Aucun capteur ne correspond." : "Aucune donnée (rafraîchie toutes les 10 s)." })]));
  };
  filter.addEventListener("input", paint);
  put(ctx.root, h("div", { class: "card" }, cardHead("Tous les capteurs", "list", filter), list));
  ctx.poll(async () => {
    const a = await q(sb.from("agents").select("last_sensors").eq("id", ctx.agentId).maybeSingle());
    data = Array.isArray(a?.last_sensors) ? a.last_sensors : [];
    paint();
  }, 10e3);
}
