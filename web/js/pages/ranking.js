/* Classements entre machines : benchmarks, FPS sur les jeux communs, chaleur, temps de jeu, mises à jour. */
import { h, put, cardHead, fmt, temp, duration, cover, agentStatus } from "../ui.js";
import { sb, q, CFG } from "../supa.js";

function bars(rows, format, { medal = true } = {}) {
  if (!rows.length) return h("p", { class: "muted small", text: "Pas encore de données." });
  const max = Math.max(...rows.map((r) => r.value), 1e-9);
  return h("div", { class: "bars" }, rows.map((r, i) => h("div", { class: "bar-row" },
    h("span", { class: "name" }, medal ? h("span", { text: ["🥇 ", "🥈 ", "🥉 "][i] || `${i + 1}. ` }) : null, r.name),
    h("div", { class: "track" }, h("span", { style: { width: (100 * r.value) / max + "%" } })),
    h("span", { class: "val", text: format(r.value) }))));
}

export async function render(ctx) {
  const since90 = new Date(Date.now() - 90 * 864e5).toISOString();
  const [agents, benches, sessions] = await Promise.all([
    q(sb.from("agents").select("id,name,revoked,last_seen,summary:last_data->summary,agent_version:last_data->>agent_version,drivers:inventory->drivers").order("name")),
    q(sb.from("benchmarks").select("agent_id,ts,cpu_single,cpu_multi,mem_bw,disk_read,net_down").order("ts", { ascending: false }).limit(500)),
    q(sb.from("game_sessions").select("agent_id,game_key,game_name,duration_s,avg_fps,low1_fps,started_at").gt("started_at", since90).limit(3000)),
  ]);
  const live = agents.filter((a) => !a.revoked);
  const name = new Map(live.map((a) => [a.id, a.name]));

  // Benchmarks : dernier résultat par machine et par métrique.
  const latest = (key) => {
    const seen = new Map();
    for (const b of benches) if (b[key] != null && !seen.has(b.agent_id) && name.has(b.agent_id)) seen.set(b.agent_id, b[key]);
    return [...seen.entries()].map(([id, v]) => ({ name: name.get(id), value: v })).sort((a, b) => b.value - a.value);
  };

  // Jeux communs : FPS moyen pondéré par la durée, par machine.
  const perGame = new Map();
  for (const s of sessions) {
    if (!s.avg_fps || !name.has(s.agent_id)) continue;
    const g = perGame.get(s.game_key) || { key: s.game_key, name: s.game_name, m: new Map() };
    const e = g.m.get(s.agent_id) || { w: 0, v: 0, l: 0 };
    e.w += s.duration_s; e.v += s.avg_fps * s.duration_s; e.l += (s.low1_fps || 0) * s.duration_s;
    g.m.set(s.agent_id, e);
    perGame.set(s.game_key, g);
  }
  const common = [...perGame.values()].filter((g) => g.m.size >= 2).sort((a, b) => b.m.size - a.m.size).slice(0, 6);

  // Temps de jeu (30 j)
  const play = new Map();
  for (const s of sessions) if (Date.now() - new Date(s.started_at) < 30 * 864e5 && name.has(s.agent_id)) play.set(s.agent_id, (play.get(s.agent_id) || 0) + s.duration_s);

  // Chaleur actuelle
  const online = live.filter((a) => agentStatus(a, CFG.offlineAfterSeconds)[0] !== "off");
  const heat = online.map((a) => ({ name: a.name, value: Math.max(a.summary?.cpu_temp || 0, a.summary?.gpu_temp || 0), cpu: a.summary?.cpu_temp, gpu: a.summary?.gpu_temp }))
    .filter((x) => x.value > 0).sort((a, b) => b.value - a.value);

  // À jour : version de l'agent et pilote GPU le plus récent par fabricant.
  const newestAgent = live.map((a) => a.agent_version).filter(Boolean).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  const gpuDrv = (a) => (a.drivers || []).find((d) => d.kind === "gpu");
  const newestByVendor = new Map();
  for (const a of live) {
    const d = gpuDrv(a);
    if (!d?.date) continue;
    const vendor = /nvidia/i.test(d.provider + d.name) ? "NVIDIA" : /amd|radeon|advanced/i.test(d.provider + d.name) ? "AMD" : "Intel";
    if (!newestByVendor.has(vendor) || d.date > newestByVendor.get(vendor).date) newestByVendor.set(vendor, d);
  }

  put(ctx.root, 
    h("div", { class: "page-head" }, h("div", { class: "titles" },
      h("h1", null, "Classement ", h("span", { class: "grad-text", text: "du parc" })),
      h("p", { class: "muted", text: "Compare tes machines : puissance brute, FPS réels sur les mêmes jeux, chaleur et mises à jour." }))),
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("CPU multi-cœur", "cpu", h("span", { class: "muted small", text: "points" })), bars(latest("cpu_multi"), (v) => fmt(v))),
      h("div", { class: "card" }, cardHead("CPU mono-cœur", "cpu", h("span", { class: "muted small", text: "points" })), bars(latest("cpu_single"), (v) => fmt(v, 1))),
      h("div", { class: "card" }, cardHead("Bande passante mémoire", "memory"), bars(latest("mem_bw"), (v) => fmt(v, 1) + " Go/s")),
      h("div", { class: "card" }, cardHead("Disque (lecture séquentielle)", "disk"), bars(latest("disk_read"), (v) => fmt(v) + " Mo/s"))),
    h("h2", { text: "FPS sur les jeux en commun (90 jours)" }),
    common.length ? h("div", { class: "grid g2" }, common.map((g) => h("div", { class: "card" },
      h("div", { class: "row", style: { marginBottom: "14px", flexWrap: "nowrap" } }, cover(g.key, g.name, true), h("h2", { text: g.name })),
      bars([...g.m.entries()].map(([id, e]) => ({ name: name.get(id), value: e.v / e.w })).sort((a, b) => b.value - a.value), (v) => fmt(v) + " FPS"))))
      : h("div", { class: "card empty", text: "Joue au même jeu sur au moins deux machines pour les comparer." }),
    h("div", { class: "grid g3" },
      h("div", { class: "card" }, cardHead("Qui chauffe le plus ?", "flame"), bars(heat, (v) => temp(v), { medal: false })),
      h("div", { class: "card" }, cardHead("Temps de jeu (30 j)", "clock"), bars([...play.entries()].map(([id, v]) => ({ name: name.get(id), value: v })).sort((a, b) => b.value - a.value), (v) => duration(v, true))),
      h("div", { class: "card" }, cardHead("Qui est à jour ?", "check"),
        h("div", { class: "stack", style: { gap: "10px" } }, live.map((a) => {
          const d = gpuDrv(a);
          const vendor = d ? (/nvidia/i.test(d.provider + d.name) ? "NVIDIA" : /amd|radeon|advanced/i.test(d.provider + d.name) ? "AMD" : "Intel") : null;
          const newest = vendor ? newestByVendor.get(vendor) : null;
          const drvOk = !d || !newest || d.date >= newest.date;
          const agentOk = !a.agent_version || a.agent_version === newestAgent;
          return h("div", { class: "row", style: { justifyContent: "space-between" } },
            h("strong", { text: a.name }),
            h("div", { class: "row", style: { gap: "6px" } },
              d ? h("span", { class: "badge " + (drvOk ? "good" : "warn"), text: `GPU ${d.friendly || d.version}${drvOk ? "" : " · retard"}` }) : h("span", { class: "badge", text: "pilote ?" }),
              a.agent_version ? h("span", { class: "badge " + (agentOk ? "" : "warn"), text: "agent " + a.agent_version }) : null));
        })))));
}

