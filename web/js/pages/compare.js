/* Comparateur de configs : « même GPU, pourquoi j'ai 30 FPS de moins que lui ? » */
import { h, put, icon, cardHead, cover, fmt, bytes, dateOnly, isNum } from "../ui.js";
import { rpc } from "../supa.js";
import { avatar, mainMachine } from "../social.js";

export async function render(ctx, [a, b]) {
  const board = await rpc("social_board");
  const all = board.flatMap((u) => (u.machines || []).map((m) => ({ ...m, owner: u })));
  const me = board.find((u) => u.me);
  const defA = a || mainMachine(me || {})?.id || all[0]?.id;
  const defB = b || all.find((m) => m.id !== defA)?.id;
  const opt = (sel) => all.map((m) => h("option", { value: m.id, text: `${m.owner.name} — ${m.name}`, selected: m.id === sel }));
  const selA = h("select", null, opt(defA)), selB = h("select", null, opt(defB));
  const go = () => (location.hash = `#/compare/${selA.value}/${selB.value}`);
  selA.addEventListener("change", go); selB.addEventListener("change", go);
  const body = h("div", { class: "stack", style: { gap: "20px" } });
  put(ctx.root,
    h("div", { class: "page-head" }, h("div", { class: "titles" }, h("h1", null, "Comparer ", h("span", { class: "grad-text", text: "deux configs" })),
      h("p", { class: "muted", text: "Specs, FPS sur les jeux en commun, throttling, pilotes… et les raisons probables de l'écart." }))),
    h("div", { class: "card row" }, h("label", { style: { flex: 1 } }, "Mon PC (ou un autre)", selA), h("label", { style: { flex: 1 } }, "Comparer avec", selB)),
    body);
  if (!defA || !defB || defA === defB) { put(body, h("div", { class: "card empty", text: "Choisis deux machines différentes." })); return; }

  const d = await rpc("social_compare", { p_a: defA, p_b: defB });
  const [A, B] = d.machines || [];
  if (!A || !B) { put(body, h("div", { class: "card empty", text: "Machines introuvables." })); return; }
  const sa = A.social.specs || {}, sb = B.social.specs || {};

  const row = (k, va, vb, differ) => h("div", { class: "cmp-row" }, h("span", { class: "k", text: k }),
    h("span", { class: differ ? "diff" : "", text: va ?? "—" }), h("span", { class: differ ? "diff" : "", text: vb ?? "—" }));
  const ram = (s) => s.ram_bytes ? `${bytes(s.ram_bytes)}${s.ram_mts ? ` · ${s.ram_mts} MT/s` : ""}${s.ram_sticks ? ` · ${s.ram_sticks}×` : ""}` : null;

  // ---------------------------------------------------------- explications (pour la machine la plus lente)
  const pct = (x, y) => (isNum(x) && isNum(y) && y ? ((x - y) / y) * 100 : null);
  const games = d.games || [];
  const behindA = games.filter((g) => isNum(g.a.fps) && isNum(g.b.fps) && g.a.fps < g.b.fps * 0.9);
  const behindB = games.filter((g) => isNum(g.a.fps) && isNum(g.b.fps) && g.b.fps < g.a.fps * 0.9);
  const reasons = [];
  if (sa.gpu && sb.gpu && sa.gpu === sb.gpu) reasons.push(["info", "Même carte graphique", "L'écart ne vient pas du GPU lui-même : regarde le CPU, la RAM, les pilotes, la chaleur et les réglages."]);
  const explain = (X, Y, sx, sy, behind, ga, gb) => {
    const who = X.owner;
    if (sx.cpu && sy.cpu && sx.cpu !== sy.cpu) {
      const cpuGames = behind.filter((g) => g[ga].bottleneck === "cpu" || g[gb].bottleneck === "cpu").map((g) => g.name);
      if (cpuGames.length) reasons.push(["warn", `${who} : processeur moins adapté`, `${sx.cpu} vs ${sy.cpu}. Sur ${cpuGames.join(", ")}, le jeu est limité par le CPU : c'est probablement la cause principale.`]);
    }
    const bs = pct(X.bench?.cpu_single, Y.bench?.cpu_single);
    if (bs != null && bs < -8) reasons.push(["warn", `${who} : CPU ${fmt(-bs)} % plus lent en mono-cœur`, "Les jeux compétitifs dépendent beaucoup de la performance mono-cœur."]);
    if (sx.ram_sticks === 1 && (sy.ram_sticks || 0) >= 2) reasons.push(["crit", `${who} : RAM en single channel`, "Une seule barrette = moitié moins de bande passante mémoire. Une 2e barrette identique peut donner +10 à +30 % de FPS dans certains jeux."]);
    if (isNum(+sx.ram_mts) && isNum(+sy.ram_mts) && +sy.ram_mts - +sx.ram_mts >= 400) reasons.push(["warn", `${who} : RAM plus lente`, `${sx.ram_mts} MT/s contre ${sy.ram_mts} MT/s : vérifie que le profil XMP/EXPO est activé dans le BIOS.`]);
    if (sx.gpu_driver_date && sy.gpu_driver_date && sx.gpu_driver_date < sy.gpu_driver_date) reasons.push(["warn", `${who} : pilote GPU plus ancien`, `${sx.gpu_driver || "?"} (${dateOnly(sx.gpu_driver_date)}) contre ${sy.gpu_driver || "?"} (${dateOnly(sy.gpu_driver_date)}).`]);
    if ((X.throttle?.gpu || 0) > 5 || (X.throttle?.cpu || 0) > 5) reasons.push(["crit", `${who} : le PC se bride en jeu`, `CPU bridé ${fmt(X.throttle?.cpu || 0, 1)} % du temps, GPU ${fmt(X.throttle?.gpu || 0, 1)} % (chaleur ou limite de puissance). GPU max ${fmt(X.throttle?.max_gpu_temp)} °C.`]);
    if ((X.background || []).length) reasons.push(["warn", `${who} : applis gourmandes pendant les parties`, (X.background || []).join(", ") + " — le Boost les met en pause automatiquement."]);
    if (X.policy_power === false) reasons.push(["info", `${who} : plan d'alimentation`, "Le mode jeu automatique n'active pas le plan « Performances élevées »."]);
    const labelsDiffer = behind.some((g) => JSON.stringify(g.a.labels || []) !== JSON.stringify(g.b.labels || []));
    if (labelsDiffer) reasons.push(["info", "Réglages annotés différents", "Les sessions ne portent pas les mêmes notes (réglages) : compare à réglages égaux."]);
  };
  // On explique d'abord la machine en retard sur le plus de jeux (les deux si chacun gagne quelque part).
  if (behindA.length >= behindB.length) { explain(A, B, sa, sb, behindA, "a", "b"); if (behindB.length) explain(B, A, sb, sa, behindB, "b", "a"); }
  else { explain(B, A, sb, sa, behindB, "b", "a"); if (behindA.length) explain(A, B, sa, sb, behindA, "a", "b"); }
  if (sa.resolution && sb.resolution && sa.resolution !== sb.resolution) reasons.push(["info", "Résolutions différentes", `${sa.resolution} contre ${sb.resolution} : plus de pixels = moins de FPS, c'est normal.`]);
  if (sa.gpu && sb.gpu && sa.gpu !== sb.gpu) reasons.push(["info", "Cartes graphiques différentes", `${sa.gpu} contre ${sb.gpu} : sur les jeux limités par le GPU, l'écart vient surtout de là.`]);
  const seen = new Set();
  for (let i = reasons.length - 1; i >= 0; i--) { if (seen.has(reasons[i][1])) reasons.splice(i, 1); else seen.add(reasons[i][1]); }
  if (!reasons.length) reasons.push(["good", "Rien d'anormal", "Les deux configurations se valent sur les données disponibles."]);
  const behind = behindA.length ? behindA : behindB;

  put(body,
    h("div", { class: "compare-grid" }, [A, B].map((m) => h("div", { class: "card row", style: { flexWrap: "nowrap" } }, avatar({ name: m.owner, color: m.color, avatar: m.avatar }, 48),
      h("div", null, h("strong", { style: { fontSize: "17px" }, text: m.owner }), h("div", { class: "muted small", text: m.social.name }))))),
    h("div", { class: "card" }, cardHead(behind.length ? "Pourquoi cet écart ?" : "Diagnostic", "sparkles"),
      h("div", { class: "stack", style: { gap: "10px" } }, reasons.map(([lvl, t, dsc]) => h("div", { class: "callout " + (lvl === "info" ? "" : lvl) },
        icon(lvl === "good" ? "check" : lvl === "info" ? "info" : "alert"), h("div", null, h("strong", { text: t }), h("div", { class: "muted small", text: dsc })))))),
    h("div", { class: "card" }, cardHead("Fiche technique", "cpu"),
      row("", A.owner, B.owner),
      row("Processeur", sa.cpu, sb.cpu, sa.cpu !== sb.cpu),
      row("Carte graphique", sa.gpu, sb.gpu, sa.gpu !== sb.gpu),
      row("Mémoire", ram(sa), ram(sb), ram(sa) !== ram(sb)),
      row("Écran", sa.resolution && `${sa.resolution} @ ${sa.refresh} Hz`, sb.resolution && `${sb.resolution} @ ${sb.refresh} Hz`),
      row("Pilote GPU", sa.gpu_driver, sb.gpu_driver, sa.gpu_driver !== sb.gpu_driver),
      row("CPU (multi)", A.bench?.cpu_multi && fmt(A.bench.cpu_multi) + " pts", B.bench?.cpu_multi && fmt(B.bench.cpu_multi) + " pts"),
      row("CPU (mono)", A.bench?.cpu_single && fmt(A.bench.cpu_single, 1), B.bench?.cpu_single && fmt(B.bench.cpu_single, 1)),
      row("Mémoire (débit)", A.bench?.mem_bw && fmt(A.bench.mem_bw, 1) + " Go/s", B.bench?.mem_bw && fmt(B.bench.mem_bw, 1) + " Go/s"),
      row("Bridage GPU (30 j)", fmt(A.throttle?.gpu || 0, 1) + " %", fmt(B.throttle?.gpu || 0, 1) + " %", (A.throttle?.gpu || 0) > 5)),
    h("div", { class: "card" }, cardHead("FPS sur les jeux en commun (90 jours)", "gamepad"),
      games.length ? h("div", { class: "stack", style: { gap: "12px" } }, games.map((g) => {
        const diff = pct(g.a.fps, g.b.fps);
        return h("div", { class: "row", style: { flexWrap: "nowrap" } }, cover(g.key, g.name, true),
          h("div", { style: { flex: 1, minWidth: 0 } }, h("strong", { text: g.name }),
            h("div", { class: "small muted", text: `${A.owner} : ${fmt(g.a.fps)} FPS (1 % low ${fmt(g.a.low1)}) · ${B.owner} : ${fmt(g.b.fps)} FPS (1 % low ${fmt(g.b.low1)})` })),
          diff != null ? h("span", { class: "badge " + (diff < -10 ? "crit" : diff > 10 ? "good" : ""), text: `${diff > 0 ? "+" : ""}${fmt(diff)} %` }) : null);
      })) : h("p", { class: "muted", text: "Aucun jeu joué sur les deux PC ces 90 derniers jours." })));
}
