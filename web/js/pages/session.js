/* Détail d'une session : frametime, FPS, analyse, note. */
import { h, put, icon, cardHead, fmt, ms, temp, duration, dateTime, heroImage, BOTTLENECK, LAUNCHERS, busy, toast, isNum } from "../ui.js";
import { sb, q, rpc } from "../supa.js";
import { LineChart } from "../charts.js";
import { bottleneckBadge } from "../sessions.js";

export async function render(ctx, [id]) {
  const s = await q(sb.from("game_sessions").select("*").eq("id", Number(id)).maybeSingle());
  if (!s) { put(ctx.root, h("div", { class: "card empty", text: "Session introuvable ou accès refusé." })); return; }
  const agent = await q(sb.from("agents").select("id,name").eq("id", s.agent_id).maybeSingle());

  const hero = h("section", { class: "hero" },
    h("div", { class: "hero-top" },
      h("a", { class: "crumb", href: "#/games", style: { color: "inherit" } }, icon("back"), "Jeux & stats"),
      h("span", { class: "spacer" }),
      s.launcher ? h("span", { class: "badge", text: LAUNCHERS[s.launcher] || s.launcher }) : null,
      bottleneckBadge(s.bottleneck)),
    h("h2", { text: s.game_name }),
    h("div", { class: "muted", text: `${agent?.name || ""} · ${dateTime(s.started_at)} · ${duration(s.duration_s)}` }),
    h("div", { class: "hero-stats" },
      h("div", { class: "fps-big" }, fmt(s.avg_fps), h("small", { text: "FPS moy." })),
      stat("1 % low", fmt(s.low1_fps)), stat("0,1 % low", fmt(s.low01_fps)), stat("Saccades", fmt(s.stutters)),
      stat("99e pct frametime", ms(s.p99_frametime))));
  const img = heroImage(s.game_key);
  if (img) hero.style.setProperty("--hero-img", img);

  const labelInput = h("input", { value: s.label || "", maxLength: 60, placeholder: "ex. OC GPU +100 MHz, DLSS Qualité, pilote 566.36…" });
  const saveBtn = h("button", { type: "button", class: "btn" }, icon("check"), "Enregistrer");
  saveBtn.addEventListener("click", () => busy(saveBtn, async () => { await rpc("set_session_label", { p_id: s.id, p_label: labelInput.value }); toast("Note enregistrée."); }));

  const ftHost = h("div"), fpsHost = h("div");
  const bn = BOTTLENECK[s.bottleneck] || BOTTLENECK.unknown;
  const k = (label, v) => h("div", { class: "sensor" }, h("span", { class: "muted", text: label }), h("span", { class: "v", text: v }));
  const bg = Array.isArray(s.background) ? s.background : [];

  put(ctx.root, hero,
    h("div", { class: "grid g2" },
      h("div", { class: "card" }, cardHead("FPS au cours de la partie", "gamepad"), fpsHost),
      h("div", { class: "card" }, cardHead("Pire frametime par seconde", "pulse", h("span", { class: "muted small", text: "pics = saccades ressenties" })), ftHost)),
    h("div", { class: "grid g3" },
      h("div", { class: "card bneck" }, cardHead("Goulot d'étranglement", "gauge"),
        h("div", { class: "bneck-bar" }, h("span", { class: "dot", style: { left: Math.max(3, Math.min(97, isNum(s.gpu_bound_pct) ? s.gpu_bound_pct : 50)) + "%" } })),
        h("div", { class: "bneck-labels" }, h("span", { text: "CPU" }), h("span", { text: "Équilibré" }), h("span", { text: "GPU" })),
        h("strong", { text: bn.label + (isNum(s.gpu_bound_pct) ? ` · GPU à fond ${fmt(s.gpu_bound_pct)} % du temps` : "") }),
        h("p", { class: "muted small", text: bn.tip }),
        s.fps_cap ? h("span", { class: "badge", text: `Plafond détecté : ${fmt(s.fps_cap)} FPS` }) : null),
      h("div", { class: "card" }, cardHead("Matériel pendant la partie", "temp"),
        k("CPU max", temp(s.max_cpu_temp)), k("GPU max", temp(s.max_gpu_temp)), k("Charge CPU moy.", fmt(s.avg_cpu_load) + " %"),
        k("Charge GPU moy.", fmt(s.avg_gpu_load) + " %"), k("CPU bridé", fmt(s.cpu_throttle_pct, 1) + " % du temps"),
        k("GPU bridé", fmt(s.gpu_throttle_pct, 1) + " % du temps"), k("Ping moyen", ms(s.avg_ping_ms)), k("Pilote GPU", s.gpu_driver || "—")),
      h("div", { class: "card" }, cardHead("En arrière-plan", "flame"),
        bg.length ? h("div", { class: "stack", style: { gap: "4px" } }, bg.map((b) => k(b.name, `${fmt(b.cpu, 1)} % CPU · ${fmt(b.net / 1024)} Ko/s`)))
          : h("p", { class: "muted small", text: "Aucune application gourmande pendant cette partie." }))),
    h("div", { class: "card" }, cardHead("Note (pour comparer avant/après)", "sparkles"),
      h("div", { class: "row" }, h("div", { style: { flex: 1, minWidth: "240px" } }, labelInput), saveBtn)));

  const t0 = new Date(s.started_at).getTime();
  const fpsRows = (s.fps_timeline || []).map((v, i, arr) => ({ ts: new Date(t0 + (i * s.duration_s * 1000) / Math.max(1, arr.length)), fps: v }));
  new LineChart(fpsHost, { series: [{ key: "fps", label: "FPS", color: "--s1" }], format: (v) => fmt(v) }).setData(fpsRows);
  const ft = s.frametimes || [];
  const sorted = [...ft].sort((a, b) => a - b), med = sorted[Math.floor(sorted.length / 2)] || 0;
  const ftRows = ft.map((v, i) => ({ ts: new Date(t0 + (i * s.duration_s * 1000) / Math.max(1, ft.length)), ft: v, spike: v > med * 2.5 && v - med > 15 }));
  new LineChart(ftHost, { series: [{ key: "ft", label: "Frametime max", color: "--s2" }], format: ms, area: false, spike: (v, r) => r.spike }).setData(ftRows);
}

const stat = (k, v) => h("div", { class: "hero-stat" }, h("span", { class: "k", text: k }), h("span", { class: "v", text: v }));
