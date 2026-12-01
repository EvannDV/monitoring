/* Page d'une machine : onglets Live, Jeux, Réseau, Entretien, Capteurs, Réglages. */
import {
  h, put, icon, gauge, meter, tabs, seg, statusEl, agentStatus, cover, heroImage, cardHead, tween,
  fmt, pct, temp, ms, bytes, bits, duration, ago, isNum, BOTTLENECK, LAUNCHERS,
} from "../ui.js";
import { CFG, sb, q, rpc, isAdmin } from "../supa.js";
import { LineChart } from "../charts.js";
import { SESSION_COLS, sessionsTable, compareTable } from "../sessions.js";
import { boostButton, canControl } from "../social.js";
import { latestAgent, needsUpdate } from "../updates.js";

const TABS = [
  { id: "live", label: "Live", icon: "pulse" },
  { id: "games", label: "Jeux", icon: "gamepad" },
  { id: "network", label: "Réseau", icon: "wifi" },
  { id: "care", label: "Entretien", icon: "wrench" },
  { id: "sensors", label: "Capteurs", icon: "list" },
  { id: "settings", label: "Réglages", icon: "sliders", admin: true },
];

let rangeMinutes = 60;
try { rangeMinutes = parseInt(localStorage.getItem("pcm-range"), 10) || 60; } catch { /* ignore */ }

export async function render(ctx, [id, tab]) {
  const agent = await q(sb.from("agents").select("id,name,owner_id,revoked,last_seen,last_ip,online_state,last_data").eq("id", id).maybeSingle());
  if (!agent) { put(ctx.root, h("div", { class: "card empty", text: "Machine introuvable ou accès refusé." })); return; }
  const control = canControl(agent);
  const tabsAvail = TABS.filter((t) => !t.admin || control);
  const active = tabsAvail.some((t) => t.id === tab) ? tab : "live";

  const title = h("h1", { text: agent.name });
  const sub = h("div", { class: "muted small" });
  const statusSlot = h("span");
  const updateSlot = h("span");
  const boostSlot = h("span");
  const body = h("div", { class: "stack", style: { gap: "20px" } });
  put(ctx.root, 
    h("div", { class: "page-head" },
      h("div", { class: "titles" },
        h("a", { class: "crumb", href: "#/machines" }, icon("back"), "Machines"),
        h("div", { class: "row" }, title, statusSlot, updateSlot),
        sub),
      boostSlot),
    tabs(tabsAvail, active, (t) => { history.replaceState(null, "", `#/m/${id}/${t}`); renderTab(t); }),
    body);

  const header = (a) => {
    const d = a.last_data || {}, host = d.host || {};
    const st = agentStatus({ ...a, game_name: d.game?.name }, CFG.offlineAfterSeconds);
    statusSlot.replaceChildren(statusEl(st));
    boostSlot.replaceChildren(control && st[0] !== "off" ? boostButton({ id: a.id, live: { boost: d.game_mode?.boost === true } }, { big: true }) : "");
    sub.textContent = [host.name, host.os?.replace("Microsoft ", ""), host.logical_cores && `${host.logical_cores} threads`,
      host.uptime_s != null && `allumé depuis ${duration(host.uptime_s)}`, `contact ${ago(a.last_seen)}`].filter(Boolean).join(" · ");
  };
  header(agent);
  // Pastille « mise à jour dispo » (propriétaire / admin) : mène à Réglages → Version de l'agent.
  if (control) latestAgent().then((latest) => {
    const ver = agent.last_data?.agent_version;
    if (!needsUpdate(ver, latest)) return;
    const pill = h("a", { class: "badge warn", href: `#/m/${id}/settings`, title: `v${ver} installée`, text: `Mise à jour v${latest.version} dispo` });
    updateSlot.replaceChildren(pill);
  });

  let tabCtx = null;
  async function renderTab(t) {
    tabCtx?.leave.forEach((f) => f());
    ctx.timers.forEach(clearInterval);
    ctx.timers.length = 0;
    body.replaceChildren();
    tabCtx = { leave: [] };
    const sub = { ...ctx, root: body, header, agentId: id, agentName: agent.name, agent, control };
    if (t === "live") return live(sub, agent);
    if (t === "games") return games(sub);
    if (t === "network") return network(sub);
    if (t === "care") return (await import("./machine-care.js")).care(sub);
    if (t === "sensors") return (await import("./machine-care.js")).sensors(sub);
    if (t === "settings") return (await import("./machine-settings.js")).settings(sub);
  }
  await renderTab(active);
}

// ======================================================================= LIVE
function live(ctx, initial) {
  const heroSlot = h("div");
  const gCpu = gauge("Charge CPU", "%", { iconName: "cpu" });
  const gCpuT = gauge("Temp. CPU", "°C", { kind: "temp", max: 105, warn: 80, crit: 92, iconName: "temp" });
  const gGpu = gauge("Charge GPU", "%", { iconName: "gpu" });
  const gGpuT = gauge("Temp. GPU", "°C", { kind: "temp", max: 100, warn: 78, crit: 87, iconName: "temp" });
  const gVram = gauge("VRAM", "%", { iconName: "memory" });
  const gRam = gauge("Mémoire", "%", { iconName: "memory" });
  const throttleSlot = h("div");
  const boostCard = h("div");
  const cores = h("div", { class: "cores" });
  const power = h("div", { class: "kpis" });
  const fans = h("div", { class: "stack", style: { gap: "8px" } });
  const tempsList = h("div", { class: "stack", style: { gap: "8px" } });
  const disks = h("div", { class: "stack" });
  const procs = h("div");

  const charts = {};
  const chartHosts = {
    load: h("div"), temp: h("div"), aux: h("div"), power: h("div"), mem: h("div"), fps: h("div"), net: h("div"), throttle: h("div"),
  };
  const rangeSeg = seg([15, 60, 360, 1440, 10080].map((m) => ({ value: m, label: m < 60 ? `${m} min` : m < 1440 ? `${m / 60} h` : m === 1440 ? "24 h" : "7 j" })), rangeMinutes,
    (v) => { rangeMinutes = v; try { localStorage.setItem("pcm-range", String(v)); } catch { /* ignore */ } loadHistory(); });

  put(ctx.root, 
    heroSlot,
    boostCard,
    h("div", { class: "gauges" }, gCpu.el, gCpuT.el, gGpu.el, gGpuT.el, gVram.el, gRam.el),
    throttleSlot,
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("Charge par cœur", "cpu", h("span", { class: "muted small", id: "cpu-name" })), cores),
      h("div", { class: "card" }, cardHead("Puissance & ventilation", "bolt"), power, h("div", { style: { height: "14px" } }), fans)),
    h("div", { class: "row" }, h("h2", { style: { flex: 1 }, text: "Historique" }), rangeSeg),
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("Charge CPU / GPU", "pulse"), chartHosts.load),
      h("div", { class: "card" }, cardHead("Températures CPU / GPU", "temp"), chartHosts.temp),
      h("div", { class: "card" }, cardHead("Températures SSD / carte mère", "disk"), chartHosts.aux),
      h("div", { class: "card" }, cardHead("Consommation", "bolt"), chartHosts.power),
      h("div", { class: "card" }, cardHead("Mémoire / VRAM", "memory"), chartHosts.mem),
      h("div", { class: "card" }, cardHead("Baisse de fréquence (throttling)", "flame"), chartHosts.throttle),
      h("div", { class: "card" }, cardHead("FPS", "gamepad"), chartHosts.fps),
      h("div", { class: "card" }, cardHead("Réseau", "globe"), chartHosts.net)),
    h("div", { class: "grid g3" },
      h("div", { class: "card" }, cardHead("Températures", "temp"), tempsList),
      h("div", { class: "card" }, cardHead("Disques", "disk"), disks),
      h("div", { class: "card" }, cardHead("Processus les plus actifs", "list"), procs)));

  charts.load = new LineChart(chartHosts.load, { series: [{ key: "cpu_load", label: "CPU", color: "--s1" }, { key: "gpu_load", label: "GPU", color: "--s2" }], yMax: 100, format: pct });
  charts.temp = new LineChart(chartHosts.temp, { series: [{ key: "cpu_temp", label: "CPU", color: "--s1" }, { key: "gpu_temp", label: "GPU", color: "--s2" }], format: temp });
  charts.aux = new LineChart(chartHosts.aux, { series: [{ key: "ssd_temp", label: "SSD", color: "--s3" }, { key: "mb_temp", label: "Carte mère", color: "--s4" }], format: temp });
  charts.power = new LineChart(chartHosts.power, { series: [{ key: "cpu_power", label: "CPU", color: "--s1" }, { key: "gpu_power", label: "GPU", color: "--s2" }], format: (v) => fmt(v) + " W" });
  charts.mem = new LineChart(chartHosts.mem, { series: [{ key: "ram_pct", label: "RAM", color: "--s1" }, { key: "vram_pct", label: "VRAM", color: "--s2" }], yMax: 100, format: pct });
  charts.throttle = new LineChart(chartHosts.throttle, { series: [{ key: "cpu_throttle", label: "CPU bridé", color: "--s3" }, { key: "gpu_throttle", label: "GPU bridé", color: "--s4" }], yMax: 100, format: pct, emptyText: "Aucune donnée de fréquence" });
  charts.fps = new LineChart(chartHosts.fps, { series: [{ key: "fps", label: "FPS", color: "--s1" }], format: (v) => fmt(v), emptyText: "Aucune partie sur cette période" });
  charts.net = new LineChart(chartHosts.net, { series: [{ key: "net_down", label: "Réception", color: "--s1" }, { key: "net_up", label: "Envoi", color: "--s2" }], format: (v) => bytes(v, true) });

  async function loadHistory() {
    const rows = (await rpc("get_history", { p_agent: ctx.agentId, p_minutes: rangeMinutes })).map((r) => ({ ...r, ts: new Date(r.ts) }));
    for (const c of Object.values(charts)) c.setData(rows);
  }

  let frameChart = null, lastGameKey = null;
  const paint = (a) => {
    ctx.header(a);
    const d = a.last_data || {}, s = d.summary || {}, mem = d.memory || {}, gpu = d.gpu || {}, cpu = d.cpu || {};
    const online = agentStatus(a, CFG.offlineAfterSeconds)[0] !== "off";

    // ---- héros « en jeu »
    const game = online ? d.game : null;
    if (!game) { heroSlot.replaceChildren(); frameChart = null; lastGameKey = null; }
    else {
      if (lastGameKey !== game.key) {
        lastGameKey = game.key;
        const fpsEl = h("span", { class: "num" }, "—");
        const lows = { l1: h("span", { class: "v" }), l01: h("span", { class: "v" }), st: h("span", { class: "v" }), dur: h("span", { class: "v" }) };
        const dot = h("span", { class: "dot" });
        const bnLabel = h("strong"), bnTip = h("p", { class: "muted small" });
        const ftHost = h("div");
        const hero = h("section", { class: "hero" },
          h("div", { class: "hero-top" },
            h("span", { class: "status play", text: "En jeu" }),
            game.launcher ? h("span", { class: "badge", text: LAUNCHERS[game.launcher] || game.launcher }) : null,
            game.exclusive ? h("span", { class: "badge warn", title: "L'overlay ne peut pas s'afficher en plein écran exclusif : passe le jeu en « plein écran fenêtré » ou « sans bordure ».", text: "Plein écran exclusif : overlay invisible" }) : null,
            h("span", { class: "spacer" }),
            h("span", { class: "muted small", text: game.exe || "" })),
          h("h2", { text: game.name }),
          h("div", { class: "hero-stats" },
            h("div", { class: "fps-big" }, fpsEl, h("small", { text: "FPS" })),
            h("div", { class: "hero-stat" }, h("span", { class: "k", text: "1 % low" }), lows.l1),
            h("div", { class: "hero-stat" }, h("span", { class: "k", text: "0,1 % low" }), lows.l01),
            h("div", { class: "hero-stat" }, h("span", { class: "k", text: "Saccades" }), lows.st),
            h("div", { class: "hero-stat" }, h("span", { class: "k", text: "Durée" }), lows.dur)));
        const img = heroImage(game.key);
        if (img) hero.style.setProperty("--hero-img", img);
        heroSlot.replaceChildren(hero,
          h("div", { class: "grid g2", style: { marginTop: "16px" } },
            h("div", { class: "card" }, cardHead("Frametime en direct", "pulse", h("span", { class: "muted small", text: "pics rouges = saccades" })), ftHost),
            h("div", { class: "card bneck" }, cardHead("Qu'est-ce qui limite les FPS ?", "gauge"),
              h("div", { class: "bneck-bar" }, dot),
              h("div", { class: "bneck-labels" }, h("span", { text: "CPU" }), h("span", { text: "Équilibré" }), h("span", { text: "GPU" })),
              bnLabel, bnTip)));
        frameChart = new LineChart(ftHost, {
          series: [{ key: "ft", label: "Frametime", color: "--s1" }], xType: "index", format: (v) => ms(v), size: "short",
          spike: (v, r) => r.spike, indexLabel: (i) => `Image ${i + 1}`,
        });
        heroSlot._refs = { fpsEl, lows, dot, bnLabel, bnTip };
      }
      const r = heroSlot._refs;
      tween(r.fpsEl, game.fps, (v) => fmt(v));
      r.lows.l1.textContent = fmt(game.low1_fps);
      r.lows.l01.textContent = fmt(game.low01_fps);
      r.lows.st.textContent = fmt(game.stutters);
      r.lows.dur.textContent = duration(game.duration_s, true);
      const pctGpu = isNum(game.gpu_bound_pct) ? game.gpu_bound_pct : 50;
      r.dot.style.left = Math.max(3, Math.min(97, pctGpu)) + "%";
      const bn = BOTTLENECK[game.bottleneck] || BOTTLENECK.unknown;
      r.bnLabel.textContent = bn.label + (isNum(game.gpu_bound_pct) ? ` · GPU à fond ${fmt(game.gpu_bound_pct)} % du temps` : "") + (game.fps_cap ? ` · plafond ${fmt(game.fps_cap)} FPS` : "");
      r.bnTip.textContent = bn.tip;
      const fts = (game.frametimes || []).filter(isNum);
      const sorted = [...fts].sort((x, y) => x - y), med = sorted[Math.floor(sorted.length / 2)] || 0;
      frameChart?.setData(fts.map((v) => ({ ft: v, spike: v > med * 2 && v - med > 8 })));
    }

    // ---- jauges
    const ghz = isNum(s.cpu_clock) ? `${fmt(s.cpu_clock / 1000, 1)} GHz` : "";
    gCpu.set(online ? s.cpu_load : null, [ghz, isNum(s.cpu_power) ? `${fmt(s.cpu_power)} W` : ""].filter(Boolean).join(" · "));
    gCpuT.set(online ? s.cpu_temp : null, cpu.distance_tjmax != null ? `TjMax −${fmt(cpu.distance_tjmax)} °C` : "");
    gGpu.set(online ? s.gpu_load : null, [isNum(s.gpu_clock) ? `${fmt(s.gpu_clock)} MHz` : "", isNum(s.gpu_power) ? `${fmt(s.gpu_power)} W` : ""].filter(Boolean).join(" · "));
    gGpuT.set(online ? s.gpu_temp : null, isNum(s.gpu_hotspot) ? `Hotspot ${fmt(s.gpu_hotspot)} °C` : "");
    gVram.set(online ? s.vram_pct : null, isNum(s.vram_used) ? `${fmt(s.vram_used / 1024, 1)} / ${fmt(s.vram_total / 1024, 1)} Go` : "", h("span", { class: "small muted", text: s.gpu_name || "" }));
    const ramUsed = isNum(mem.total) && isNum(mem.available) ? mem.total - mem.available : null;
    gRam.set(online ? s.ram_pct : null, ramUsed != null ? `${bytes(ramUsed)} / ${bytes(mem.total)}` : "");

    // ---- Boost
    const gm = d.game_mode || {}, br = gm.boost_report;
    if (online && gm.boost && br) {
      const k = (label, value, sub) => h("div", { class: "kpi" }, h("span", { class: "k", text: label }),
        h("span", { class: "v", style: { fontSize: "22px" }, text: value }), sub ? h("span", { class: "s", text: sub }) : null);
      boostCard.replaceChildren(h("div", { class: "card boost-card" },
        h("div", { class: "row", style: { marginBottom: "14px" } },
          h("span", { class: "boost-badge" }, icon("rocket"), "Boost actif"),
          h("span", { class: "muted small", text: `depuis ${duration((Date.now() - new Date(gm.boost_since || br.at)) / 1000)} · tout sera restauré à la fin de la partie` })),
        h("div", { class: "kpis" },
          k("RAM utilisée", isNum(br.ram_before_pct) ? `${fmt(br.ram_before_pct)} % → ${fmt(br.ram_after_pct)} %` : "—", "avant → après le Boost"),
          k("RAM libérée", isNum(br.ram_freed_mb) ? bytes(br.ram_freed_mb * 1048576) : "—", "rendue au jeu"),
          k("Applis en arrière-plan", fmt(br.lowered), "priorité basse + mode éco"),
          k("Services en pause", fmt((br.services || []).length), (br.services || []).map((x) => ({ WSearch: "Indexation", wuauserv: "Windows Update", UsoSvc: "Orchestrateur de MAJ", DoSvc: "Optimisation de distribution", BITS: "Transferts en arrière-plan", SysMain: "Préchargement (SysMain)" }[x] || x)).join(", ") || "aucun"),
          k("Alimentation", br.power_plan || "inchangée", br.game_prioritized ? "jeu en priorité haute" : "le jeu sera priorisé dès son lancement")),
        (br.suspended || []).length ? h("p", { class: "muted small", style: { marginTop: "10px" }, text: "En pause : " + br.suspended.join(", ") }) : null));
    } else boostCard.replaceChildren();

    // ---- throttling
    const thr = [];
    if (online && s.cpu_throttle > 0) thr.push(`le CPU (${cpu.throttle || "limite"})`);
    if (online && s.gpu_throttle > 0) thr.push(`le GPU (${gpu.throttle || "limite"})`);
    throttleSlot.replaceChildren(thr.length
      ? h("div", { class: "callout warn" }, icon("flame"), h("div", null, h("strong", { text: `Baisse de fréquence en cours : ${thr.join(" et ")}.` }),
          h("div", { class: "muted small", text: "Le composant réduit sa vitesse pour se protéger (chaleur) ou respecter sa limite de puissance : les performances sont bridées." })))
      : "");

    // ---- cœurs
    document.getElementById("cpu-name").textContent = cpu.name || "";
    const cs = cpu.cores || [];
    cores.replaceChildren(...(cs.length ? cs.map((c) => h("div", { class: "core", title: c.n },
      h("div", { class: "fill", style: { height: Math.max(0, Math.min(100, c.load || 0)) + "%" } }),
      h("div", { class: "t", text: c.n.replace("Core #", "C") }),
      h("div", { class: "l", text: online ? pct(c.load) : "—" }),
      h("div", { class: "c", text: online && isNum(c.clock) ? `${fmt(c.clock / 1000, 1)} GHz` : "" }))) : [h("p", { class: "muted", text: "Données par cœur indisponibles." })]));

    // ---- puissance / ventilateurs
    const k = (label, val, unit) => h("div", { class: "kpi" }, h("span", { class: "k", text: label }), h("span", { class: "v", style: { fontSize: "24px" } }, val, unit ? h("small", { text: unit }) : null));
    const total = (s.cpu_power || 0) + (s.gpu_power || 0);
    power.replaceChildren(k("CPU", fmt(s.cpu_power), "W"), k("GPU", fmt(s.gpu_power), "W"), k("CPU + GPU", total ? fmt(total) : "—", "W"));
    const fl = d.fans || [];
    const maxRpm = Math.max(2500, ...fl.map((f) => f.rpm || 0));
    fans.replaceChildren(...(fl.length ? fl.map((f) => h("div", { class: "bar-row" },
      h("span", { class: "name", text: f.name }), h("div", { class: "track" }, h("span", { style: { width: (100 * (f.rpm || 0)) / maxRpm + "%" } })),
      h("span", { class: "val", text: `${fmt(f.rpm)} tr/min` }))) : [h("p", { class: "muted small", text: "Aucun ventilateur détecté (pilote de la carte mère non supporté ?)." })]));

    // ---- températures diverses
    const tl = [...(d.storage || []).map((x) => ({ ...x, group: "SSD / disque" })), ...(d.board || []).slice(0, 8).map((x) => ({ ...x, group: "Carte mère" }))];
    tempsList.replaceChildren(...(tl.length ? tl.map((x) => h("div", { class: "bar-row" },
      h("span", { class: "name", text: x.name, title: x.group }), h("div", { class: "track" }, h("span", { style: { width: Math.min(100, x.temp) + "%" } })),
      h("span", { class: "val", text: temp(x.temp) }))) : [h("p", { class: "muted small", text: "Aucune donnée." })]));

    // ---- disques
    const dk = d.disks || [];
    disks.replaceChildren(...(dk.length ? dk.map((x) => {
      const used = x.total - x.free, p = x.total ? (used / x.total) * 100 : 0;
      return h("div", { class: "stack", style: { gap: "6px" } },
        h("div", { class: "row", style: { justifyContent: "space-between" } }, h("strong", { text: `${x.name} ${x.label ? "· " + x.label : ""}` }),
          h("span", { class: "muted small num", text: `${bytes(x.free)} libres sur ${bytes(x.total)}` })),
        meter(p, 85, 95));
    }) : [h("p", { class: "muted small", text: "Aucune donnée." })]));

    // ---- processus
    const pr = d.processes || [];
    procs.replaceChildren(pr.length ? h("table", null,
      h("thead", null, h("tr", null, h("th", { text: "Processus" }), h("th", { class: "r", text: "CPU" }), h("th", { class: "r", text: "Mémoire" }))),
      h("tbody", null, pr.slice(0, 10).map((p) => h("tr", null, h("td", { text: p.name + (p.count > 1 ? ` ×${p.count}` : "") }),
        h("td", { class: "r", text: pct(p.cpu) }), h("td", { class: "r", text: bytes(p.mem) })))))
      : h("p", { class: "muted small", text: "Liste désactivée ou aucune donnée." }));
  };

  paint(initial);
  ctx.poll(async () => {
    const a = await q(sb.from("agents").select("id,name,revoked,last_seen,last_ip,online_state,last_data").eq("id", ctx.agentId).maybeSingle());
    if (a) paint(a);
  }, 2000);
  ctx.poll(loadHistory, 30e3);
}

// ======================================================================= JEUX (machine)
async function games(ctx) {
  const rows = await q(sb.from("game_sessions").select(SESSION_COLS).eq("agent_id", ctx.agentId).order("started_at", { ascending: false }).limit(300));
  const byGame = new Map();
  for (const s of rows) {
    const g = byGame.get(s.game_key) || { key: s.game_key, name: s.game_name, time: 0, n: 0, best: 0, last: s.started_at };
    g.time += s.duration_s; g.n++; g.best = Math.max(g.best, s.avg_fps || 0);
    byGame.set(s.game_key, g);
  }
  const top = [...byGame.values()].sort((a, b) => b.time - a.time);
  const compareHost = h("div");
  const select = h("select", { style: { width: "auto", minWidth: "240px" } }, top.map((g) => h("option", { value: g.key, text: g.name })));
  const showCompare = () => compareHost.replaceChildren(compareTable(rows.filter((s) => s.game_key === select.value)));
  select.addEventListener("change", showCompare);

  put(ctx.root, 
    top.length ? h("div", { class: "grid g4" }, top.slice(0, 8).map((g) => h("div", { class: "card", style: { padding: "0", overflow: "hidden" } },
      cover(g.key, g.name),
      h("div", { style: { padding: "14px 16px" }, class: "stack" },
        h("strong", { text: g.name }),
        h("div", { class: "row small muted" }, h("span", { text: `${duration(g.time, true)} · ${g.n} session(s)` }), h("span", { class: "spacer" }), h("span", { text: `record ${fmt(g.best)} FPS` })))))) : null,
    top.length ? h("div", { class: "card" }, cardHead("Comparer avant / après", "sparkles", select), compareHost) : null,
    h("div", { class: "card" }, cardHead("Sessions", "clock"), sessionsTable(rows)));
  if (top.length) showCompare();
}

// ======================================================================= RÉSEAU
function network(ctx) {
  const linkCard = h("div", { class: "card" });
  const diag = h("div");
  const pings = h("div", { class: "grid g3" });
  const topCard = h("div");
  const chartHost = { ping: h("div"), loss: h("div") };
  put(ctx.root, diag, h("div", { class: "grid g2" }, linkCard, h("div", { class: "card" }, cardHead("Qui utilise la connexion ?", "download"), topCard)), pings,
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("Ping & gigue", "pulse"), chartHost.ping),
      h("div", { class: "card" }, cardHead("Perte de paquets", "alert"), chartHost.loss)));
  const cPing = new LineChart(chartHost.ping, { series: [{ key: "ping_ms", label: "Ping", color: "--s1" }, { key: "jitter_ms", label: "Gigue", color: "--s2" }], format: ms, threshold: { value: 100, label: "100 ms", color: "--warn" } });
  const cLoss = new LineChart(chartHost.loss, { series: [{ key: "loss_pct", label: "Perte", color: "--s4" }], format: pct, yMax: 20 });

  const pingCard = (title, ic, s, note) => h("div", { class: "card" }, cardHead(title, ic, s?.host ? h("span", { class: "muted small mono", text: s.host }) : null),
    s ? h("div", { class: "kpis", style: { gridTemplateColumns: "repeat(3, 1fr)" } },
      h("div", { class: "kpi" }, h("span", { class: "k", text: "Ping" }), h("span", { class: "v", style: { fontSize: "24px" } }, fmt(s.avg), h("small", { text: "ms" }))),
      h("div", { class: "kpi" }, h("span", { class: "k", text: "Gigue" }), h("span", { class: "v", style: { fontSize: "24px" } }, fmt(s.jitter, 1), h("small", { text: "ms" }))),
      h("div", { class: "kpi" }, h("span", { class: "k", text: "Perte" }), h("span", { class: "v", style: { fontSize: "24px", color: s.loss >= 2 ? "var(--crit-ink)" : null } }, fmt(s.loss, 1), h("small", { text: "%" }))))
      : h("p", { class: "muted small", text: note }));

  const paint = (a) => {
    ctx.header(a);
    const n = a.last_data?.network || {}, link = n.link || {};
    const v = n.diagnosis?.verdict;
    diag.replaceChildren(n.diagnosis ? h("div", { class: "callout " + (v === "Ok" ? "good" : v === "Unknown" ? "" : "warn") }, icon(v === "Ok" ? "check" : "alert"),
      h("div", null, h("strong", { text: v === "Ok" ? "Connexion stable" : v === "LocalWifi" ? "Le Wi-Fi est en cause" : v === "LocalWired" ? "Problème sur le réseau local" : v === "Isp" ? "Internet dégradé" : v === "GameServer" ? "Serveur du jeu instable" : "Diagnostic" }),
        h("div", { class: "muted small", text: n.diagnosis.message }))) : "");

    const wifi = link.type === "wifi";
    linkCard.replaceChildren(cardHead(wifi ? "Wi-Fi" : link.type === "ethernet" ? "Ethernet (câble)" : "Connexion", wifi ? "wifi" : "ethernet"),
      link.type ? h("div", { class: "kpis" },
        wifi ? h("div", { class: "kpi" }, h("span", { class: "k", text: "Signal" }), h("span", { class: "v" }, fmt(link.signal), h("small", { text: "%" })), meter(link.signal, 101, 101)) : null,
        h("div", { class: "kpi" }, h("span", { class: "k", text: wifi ? "Débit du lien" : "Vitesse du lien" }), h("span", { class: "v" }, fmt(wifi ? link.rx_mbps : link.speed_mbps), h("small", { text: "Mbit/s" }))),
        h("div", { class: "kpi" }, h("span", { class: "k", text: "Trafic actuel" }), h("span", { class: "v", style: { fontSize: "20px" } }, bits(a.last_data?.summary?.net_down)),
          h("span", { class: "s", text: "envoi " + bits(a.last_data?.summary?.net_up) })))
        : h("p", { class: "muted", text: "Aucune information de lien." }),
      wifi ? h("div", { class: "row small muted", style: { marginTop: "12px" } },
        link.ssid ? h("span", { class: "badge", text: link.ssid }) : null, link.band ? h("span", { class: "badge brand", text: link.band }) : null,
        link.phy ? h("span", { class: "badge", text: link.phy }) : null, link.channel ? h("span", { class: "badge", text: "canal " + link.channel }) : null) : null,
      wifi && link.band === "2,4 GHz" ? h("div", { class: "callout warn", style: { marginTop: "12px" } }, icon("info"), h("span", { text: "Connecté en 2,4 GHz : plus lent et plus sujet aux interférences. Passe en 5 GHz (ou 6 GHz) si ta box le permet, ou utilise un câble." })) : null);

    const tops = n.top || [];
    const max = Math.max(1, ...tops.map((t) => t.rx + t.tx));
    topCard.replaceChildren(tops.length ? h("div", { class: "bars" }, tops.map((t) => h("div", { class: "bar-row" },
      h("span", { class: "name", text: t.name }), h("div", { class: "track" }, h("span", { style: { width: (100 * (t.rx + t.tx)) / max + "%" } })),
      h("span", { class: "val", text: bytes(t.rx + t.tx, true) })))) : h("p", { class: "muted small", text: "Aucun trafic notable (ou suivi par processus indisponible)." }));

    const targets = n.targets || [];
    pings.replaceChildren(
      pingCard("Box (passerelle)", "ethernet", n.gateway, "Passerelle introuvable."),
      pingCard("Internet", "globe", targets[0], "Mesure en cours…"),
      pingCard("Serveur du jeu", "gamepad", n.game_server, "Détecté automatiquement pendant une partie en ligne. Certains serveurs ignorent le ping."));
  };

  ctx.poll(async () => {
    const a = await q(sb.from("agents").select("id,name,revoked,last_seen,online_state,last_data").eq("id", ctx.agentId).maybeSingle());
    if (a) paint(a);
  }, 3000);
  ctx.poll(async () => {
    const rows = (await rpc("get_history", { p_agent: ctx.agentId, p_minutes: rangeMinutes })).map((r) => ({ ...r, ts: new Date(r.ts) }));
    cPing.setData(rows); cLoss.setData(rows);
  }, 30e3);
}

