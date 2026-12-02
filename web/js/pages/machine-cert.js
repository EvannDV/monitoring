/* Certificat de santé pour la revente : analyse du PC, lien public vérifié, partage. */
import { h, put, fill, icon, busy, toast, confirmDialog, dateOnly, dateTime, ago, errMsg } from "../ui.js";
import { sb, q, rpc } from "../supa.js";
import { scoreRing, healthItems, detailCards, summaryFromHealth } from "../health-view.js";
import { healthScore } from "../valuation.js";
import { cmpVersion } from "../updates.js";

const FRESH_MS = 24 * 3600e3;
export const certUrl = (id) => new URL("certificat.html#" + id, location.href.split("#")[0]).href;

export async function render(ctx) {
  const statusHost = h("div");
  const createHost = h("div");
  const listHost = h("div");
  const detailHost = h("div", { class: "grid g2" });
  put(ctx.root, statusHost, h("div", { class: "grid g2" }, createHost, listHost), detailHost);

  const draw = async () => {
    const a = ctx.agent;
    const fresh = a.health_at && Date.now() - new Date(a.health_at) < FRESH_MS;
    const version = a.last_data?.agent_version;
    const tooOld = version && cmpVersion(version, "2.6.0") < 0;

    if (!a.health_at || !fresh) {
      fill(statusHost, analyzeCard(ctx, tooOld, !!a.health_at));
      fill(createHost, null); fill(detailHost, null);
    } else {
      const d = summaryFromHealth(a);
      const sc = healthScore(d);
      fill(statusHost, h("section", { class: "glass hero" },
        h("div", { class: "stack", style: { gap: "14px" } },
          h("span", { class: "upper", text: "Bilan de santé" }),
          h("h2", { style: { fontSize: "26px", fontWeight: 300, letterSpacing: "-.03em" }, text: sc.score >= 75 ? "Ton PC est en forme pour être vendu." : "Quelques points à regarder avant la vente." }),
          h("div", { class: "small muted", text: `Analysé ${ago(a.health_at)} · valable 24 h pour créer un certificat` }),
          healthItems(sc.items),
          ctx.control ? h("div", { class: "row" }, rerun(ctx)) : null),
        scoreRing(sc.score, sc.grade)));
      fill(createHost, ctx.control ? createCard(ctx, loadList) : null);
      fill(detailHost, ...detailCards(d));
    }
  };

  const loadList = async () => {
    const rows = await q(sb.from("certificates").select("id,created_at,expires_at,revoked,views,note,show_value").eq("agent_id", ctx.agent.id).order("created_at", { ascending: false }).limit(10));
    fill(listHost, rows.length ? h("div", { class: "card" },
      h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("link")), h("h2", { text: "Mes certificats" })),
      h("div", { class: "cert-list" }, rows.map((c) => certRow(c, loadList)))) : null);
  };

  await draw();
  await loadList().catch(() => {});
  ctx.redraw = async () => { await ctx.reload(); await draw(); await loadList(); };
}

// ------------------------------------------------------------------ analyse

function analyzeCard(ctx, tooOld, hadOld) {
  const btn = h("button", { type: "button", class: "btn primary lg" }, icon("seal"), hadOld ? "Refaire l'analyse" : "Analyser mon PC");
  const progress = h("div", { class: "row", hidden: true }, h("div", { class: "progress-ring" }), h("div", { class: "stack", style: { gap: "2px" } },
    h("strong", { text: "Analyse en cours…" }), h("span", { class: "small muted", text: "Disques, batterie, Windows, puis test de charge d'environ 30 secondes. Laisse le PC allumé." })));
  btn.disabled = !ctx.control || tooOld;
  btn.addEventListener("click", () => startAnalysis(ctx, btn, progress));
  return h("section", { class: "glass hero" },
    h("div", { class: "stack", style: { gap: "16px" } },
      h("span", { class: "upper", text: "Certificat de revente" }),
      h("h2", { style: { fontSize: "28px", fontWeight: 300, letterSpacing: "-.03em" }, text: "Prouve l'état de ton PC à l'acheteur." }),
      h("ol", { class: "steps" },
        h("li", null, h("div", null, h("strong", { text: "On analyse ton PC" }), h("div", { class: "small muted", text: "Santé des disques, usure de la batterie, températures sous charge, performances. Environ 1 minute." }))),
        h("li", null, h("div", null, h("strong", { text: "Tu obtiens un lien" }), h("div", { class: "small muted", text: "Une page publique que tu colles dans ton annonce Leboncoin, Vinted ou Back Market." }))),
        h("li", null, h("div", null, h("strong", { text: "L'acheteur sait que ce n'est pas du bluff" }), h("div", { class: "small muted", text: "Les données viennent du PC lui-même : tu ne peux pas les modifier." })))),
      tooOld ? h("div", { class: "callout warn" }, icon("alert"), h("span", { text: "L'agent de ce PC est trop ancien : mets-le à jour (onglet Aperçu) pour pouvoir l'analyser." })) : null,
      h("div", { class: "row" }, btn, progress)),
    h("div", { class: "orb-wrap" }, h("span", { class: "pc-ico", style: { width: "110px", height: "110px", borderRadius: "34px", display: "grid", placeItems: "center", background: "var(--glass-hi)", boxShadow: "inset 0 1px 0 var(--glass-spec)", color: "var(--accent-ink)" } }, icon("seal"))));
}

function rerun(ctx) {
  const b = h("button", { type: "button", class: "btn sm" }, icon("refresh"), "Refaire l'analyse");
  const progress = h("div", { class: "row small muted", hidden: true }, h("div", { class: "progress-ring", style: { width: "22px", height: "22px", borderWidth: "2px" } }), "Analyse en cours (≈ 1 min)…");
  b.addEventListener("click", () => startAnalysis(ctx, b, progress));
  return h("span", { class: "row" }, b, progress);
}

async function startAnalysis(ctx, btn, progress) {
  const a = ctx.agent;
  btn.disabled = true;
  try {
    const before = a.health_at;
    const cmd = await rpc("queue_my_command", { p_agent: a.id, p_kind: "health_check", p_args: {} });
    progress.hidden = false;
    const t0 = Date.now();
    while (ctx.root.isConnected && Date.now() - t0 < 4 * 60e3) {
      await new Promise((r) => setTimeout(r, 3000));
      const [c] = await q(sb.from("commands").select("status,result").eq("id", cmd));
      if (c && ["failed", "rejected", "expired"].includes(c.status)) throw new Error(c.result?.error || "Le PC n'a pas pu faire l'analyse.");
      const fresh = await ctx.reload();
      if (fresh.health_at && fresh.health_at !== before) { toast("Analyse terminée ✓"); await ctx.redraw(); return; }
    }
    throw new Error("Le PC n'a pas répondu : est-il allumé et connecté ?");
  } catch (e) { toast(errMsg(e), true); }
  finally { btn.disabled = false; progress.hidden = true; }
}

// ------------------------------------------------------------------ création et partage

function createCard(ctx, onCreated) {
  const note = h("textarea", { maxLength: 300, placeholder: "Facultatif : « Vendu avec boîte et facture », « jamais overclocké »… (affiché comme ta déclaration, non vérifiée)" });
  const showValue = h("input", { type: "checkbox", checked: true });
  const resultHost = h("div");
  const btn = h("button", { type: "button", class: "btn primary" }, icon("link"), "Créer le lien public");
  btn.addEventListener("click", () => busy(btn, async () => {
    const r = await rpc("create_certificate", { p_agent: ctx.agent.id, p_note: note.value, p_show_value: showValue.checked });
    fill(resultHost, linkBox(r.id));
    toast("Certificat créé : copie le lien dans ton annonce.");
    onCreated();
  }));
  return h("div", { class: "card stack" },
    h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("share")), h("h2", { text: "Créer le certificat" })),
    h("label", null, "Ta note pour l'acheteur", note),
    h("label", { class: "switch" }, showValue, "Afficher une estimation de prix"),
    h("p", { class: "small muted", text: "Le lien est valable 30 jours, sans compte, et tu peux le désactiver à tout moment. Le nom de ton PC, ton adresse IP et le numéro de série complet ne sont jamais affichés." }),
    h("div", { class: "row" }, btn),
    resultHost);
}

function linkBox(id) {
  const url = certUrl(id);
  const copy = h("button", { type: "button", class: "btn sm" }, icon("copy"), "Copier");
  copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(url); copy.lastChild.textContent = "Copié ✓"; } catch { toast("Copie impossible : sélectionne le lien.", true); } });
  const share = navigator.share ? h("button", { type: "button", class: "btn sm" }, icon("share"), "Partager") : null;
  share?.addEventListener("click", () => navigator.share({ title: "Certificat de santé de mon PC", url }).catch(() => {}));
  return h("div", { class: "cert-link" },
    h("div", { class: "url", text: url }),
    h("div", { class: "row" }, copy, share, h("a", { class: "btn sm ghost", href: url, target: "_blank", rel: "noopener" }, icon("external"), "Voir la page")));
}

function certRow(c, reload) {
  const expired = new Date(c.expires_at) < new Date();
  const st = c.revoked ? ["", "Désactivé"] : expired ? ["", "Expiré"] : ["good", "Actif"];
  const actions = h("span", { class: "row", style: { gap: "6px" } });
  if (!c.revoked && !expired) {
    const copy = h("button", { type: "button", class: "btn sm icon", title: "Copier le lien", attrs: { "aria-label": "Copier le lien" } }, icon("copy"));
    copy.addEventListener("click", async () => { try { await navigator.clipboard.writeText(certUrl(c.id)); toast("Lien copié."); } catch { toast(certUrl(c.id)); } });
    const off = h("button", { type: "button", class: "btn sm ghost danger", text: "Désactiver" });
    off.addEventListener("click", () => busy(off, async () => {
      if (!(await confirmDialog("Désactiver ce lien ?", "Les personnes qui l'ont reçu ne pourront plus voir le certificat.", "Désactiver", true))) return;
      await rpc("revoke_certificate", { p_id: c.id });
      reload();
    }));
    actions.append(copy, h("a", { class: "btn sm icon", href: certUrl(c.id), target: "_blank", rel: "noopener", title: "Ouvrir", attrs: { "aria-label": "Ouvrir" } }, icon("external")), off);
  }
  return h("div", { class: "cert-row" },
    h("span", { class: "badge " + st[0], text: st[1] }),
    h("div", { style: { flex: 1, minWidth: "140px" } },
      h("div", { text: "Créé le " + dateTime(c.created_at) }),
      h("div", { class: "small muted", text: `${c.views} vue${c.views > 1 ? "s" : ""} · ${c.revoked || expired ? "" : "expire le " + dateOnly(c.expires_at)}` })),
    actions);
}
