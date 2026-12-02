/* « Combien vaut mon PC ? » : estimation de revente, meilleure upgrade pour un budget, garanties. */
import { h, put, fill, icon, busy, toast, seg, dateOnly, dateTime, secretBox, dialog } from "../ui.js";
import { sb, q, rpc } from "../supa.js";
import { loadPrices, pcFrom, estimateValue, bestUpgrades, warranty, euro } from "../valuation.js";

let budget = 300, market = "new";

export async function render(ctx) {
  const prices = await loadPrices();
  let ai = await q(sb.from("ai_estimates").select("*").eq("agent_id", ctx.agent.id).maybeSingle()).catch(() => null);
  const valueHost = h("div");
  const upgradeHost = h("div");
  const warrantyHost = h("div");
  put(ctx.root, h("div", { class: "grid g2" }, valueHost, warrantyHost), upgradeHost);

  const pcOf = () => {
    const a = ctx.agent;
    return pcFrom({
      hardware: a.inventory?.hardware || {}, health: a.health || {},
      purchase: { date: a.purchase_date, condition: a.purchase_condition, price: a.purchase_price },
      disksLive: a.last_data?.disks,
    });
  };

  const draw = () => {
    if (!ctx.agent.inventory?.hardware?.cpu) {
      fill(valueHost, h("div", { class: "card empty" }, icon("clock"), h("p", { text: "Le PC n'a pas encore envoyé sa configuration : l'estimation apparaîtra d'ici quelques minutes." })));
      return;
    }
    const pc = pcOf();
    fill(valueHost, valueCard(estimateValue(pc, prices), pc, ctx.agent, ai, ask));
    fill(upgradeHost, upgradeCard(pc, prices));
    fill(warrantyHost, warrantyCard(ctx, pc, draw));
  };
  // Estimation IA : Gemini cherche les annonces et ventes du jour (fonction « estimate »).
  async function ask(btn) {
    await busy(btn, async () => {
      btn.lastChild.textContent = "Recherche des annonces du jour…";
      const { data, error } = await sb.functions.invoke("estimate", { body: { agent_id: ctx.agent.id } });
      if (error) {
        let msg = "L'estimation IA n'est pas disponible pour le moment.", detail = "";
        try { const j = await error.context.json(); if (j?.error) msg = j.error; detail = j?.detail || ""; } catch { /* fonction non déployée */ }
        if (!detail) throw new Error(msg);
        // Message clair + réponse exacte de Google (utile pour savoir quelle limite bloque).
        await dialog("Estimation IA impossible", [
          h("p", { text: msg }),
          h("p", { class: "small muted", text: "Réponse de Google :" }),
          h("code", { class: "secret", text: detail }),
        ]);
        return;
      }
      ai = data;
      toast("Prix du marché du jour mis à jour.");
      draw();
    });
  }
  draw();
}

// ------------------------------------------------------------------ valeur

function sourceLine(v) {
  return h("div", { class: "callout" }, icon("info"), h("span", { text:
    `Prix du marché de l'occasion constatés en ${monthLabel(v.updated)} (ventes et annonces en France et sur eBay). La pénurie mondiale de mémoire est prise en compte : RAM, SSD et cartes graphiques avec beaucoup de mémoire vidéo valent nettement plus qu'il y a un an.` }));
}

const monthLabel = (ym) => {
  const [y, m] = String(ym || "").split("-").map(Number);
  return y && m ? new Date(y, m - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }) : "fin 2026";
};

const AI_FRESH_MS = 3 * 864e5;

function aiButton(onAsk, again) {
  const b = h("button", { type: "button", class: "btn " + (again ? "sm" : "primary") }, icon(again ? "refresh" : "sparkles"), h("span", { text: again ? "Actualiser" : "Vérifier le prix du marché du jour" }));
  b.addEventListener("click", () => onAsk(b));
  return b;
}

/** Bloc « prix du marché du jour » donné par l'IA, avec ses sources. */
function aiBlock(ai, v, onAsk) {
  const d = ai.data || {};
  const domain = (s) => s.title || (() => { try { return new URL(s.uri).hostname; } catch { return "source"; } })();
  return h("div", { class: "stack", style: { gap: "16px" } },
    h("div", { class: "value-hero" },
      h("div", { class: "row" }, h("span", { class: "badge iris" }, icon("sparkles"), "Prix du marché du jour"), h("span", { class: "small muted", text: "vérifié " + dateTime(ai.created_at) })),
      h("div", { class: "value-big" }, `${d.low.toLocaleString("fr-FR")} – ${d.high.toLocaleString("fr-FR")}`, h("span", { class: "cur", text: "€" })),
      d.summary ? h("p", { class: "small", text: d.summary }) : null),
    (d.parts || []).length ? h("div", { class: "breakdown" }, d.parts.map((p) => h("div", { class: "line" },
      h("div", { class: "what" }, h("span", { text: p.label }), h("small", { text: p.name })), h("span", { class: "amount", text: euro(p.value) })))) : null,
    (d.comparables || []).length ? h("div", { class: "stack", style: { gap: "6px" } },
      h("div", { class: "upper", text: "Annonces comparables trouvées" }),
      h("div", { class: "breakdown" }, d.comparables.map((c) => h("div", { class: "line" },
        h("div", { class: "what" }, h("span", { text: c.title }), c.site ? h("small", { text: c.site }) : null), h("span", { class: "amount", text: euro(c.price) }))))) : null,
    (ai.sources || []).length || (ai.queries || []).length ? h("div", { class: "stack", style: { gap: "8px" } },
      h("div", { class: "upper", text: "Sources (recherche Google)" }),
      h("div", { class: "row", style: { gap: "6px" } },
        (ai.sources || []).map((s) => h("a", { class: "badge", href: s.uri, target: "_blank", rel: "noopener noreferrer", text: domain(s) })),
        (ai.queries || []).map((qq) => h("a", { class: "badge", href: "https://www.google.com/search?q=" + encodeURIComponent(qq), target: "_blank", rel: "noopener noreferrer" }, icon("globe"), qq)))) : null,
    h("div", { class: "row" }, aiButton(onAsk, true),
      h("span", { class: "small muted", text: `Repère PC Monitor (prix de ${monthLabel(v.updated)}) : ${euro(v.low)} – ${euro(v.high)}` })));
}

function valueCard(v, pc, a, ai, onAsk) {
  const aiFresh = ai?.data?.high > 0 && Date.now() - new Date(ai.created_at) < AI_FRESH_MS;
  if (aiFresh) {
    return h("div", { class: "card stack", style: { gap: "18px" } },
      h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("euro")), h("h2", { text: "Combien vaut ton PC ?" }),
        h("span", { class: "badge " + (ai.data.confidence === "haute" ? "good" : ai.data.confidence === "faible" ? "warn" : ""), text: "Fiabilité " + ai.data.confidence })),
      aiBlock(ai, v, onAsk),
      v.retainedPct && pc.purchase.price ? h("div", { class: "small", text: `Tu l'as payé ${euro(pc.purchase.price)} : il garde environ ${Math.round((ai.data.mid / pc.purchase.price) * 100)} % de sa valeur.` }) : null,
      h("p", { class: "tiny faint", text: "Estimation faite par l'IA Gemini à partir d'annonces et de ventes trouvées sur le web aujourd'hui. Seule la configuration du PC lui est envoyée (jamais son nom, ton adresse IP ni le numéro de série). Vérifie toujours quelques annonces avant de fixer ton prix." }));
  }
  return h("div", { class: "card stack", style: { gap: "18px" } },
    h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("euro")), h("h2", { text: "Combien vaut ton PC ?" }),
      h("span", { class: "badge " + (v.confidence === "bonne" ? "good" : v.confidence === "faible" ? "warn" : ""), text: "Fiabilité " + v.confidence })),
    h("div", { class: "value-hero" },
      h("div", { class: "value-big" }, `${v.low.toLocaleString("fr-FR")} – ${v.high.toLocaleString("fr-FR")}`, h("span", { class: "cur", text: "€" })),
      h("div", { class: "muted small", text: v.laptop ? "Prix de revente réaliste d'un portable d'occasion comparable." : "Prix de revente réaliste du PC complet, entre particuliers." }),
      v.retainedPct ? h("div", { class: "small", text: `Tu l'as payé ${euro(pc.purchase.price)} : il garde environ ${v.retainedPct} % de sa valeur.` }) : null),
    h("div", { class: "breakdown" }, v.parts.map((p) => h("div", { class: "line" },
      h("div", { class: "what" }, h("span", { text: p.label }), h("small", { text: p.name + (p.known ? "" : " · pièce non reconnue, estimation prudente") })),
      h("span", { class: "amount", text: euro(p.value) })))),
    v.adjustments.length ? h("div", { class: "stack", style: { gap: "8px" } }, v.adjustments.map((x) =>
      h("div", { class: "adj" + (x.good ? " good" : "") }, h("b", { text: x.good ? "✓" : x.pct ? `${x.pct} %` : `${x.eur} €` }), h("span", { text: x.text })))) : null,
    sourceLine(v),
    h("div", { class: "callout good" }, icon("sparkles"), h("div", { class: "stack", style: { gap: "10px" } },
      h("span", { text: "Pour le prix exact d'aujourd'hui, l'IA cherche les annonces et ventes actuelles de ton modèle (≈ 15 secondes)." }),
      h("div", { class: "row" }, aiButton(onAsk, false)))),
    !a.health_at ? h("div", { class: "callout" }, icon("info"), h("span", { text: "Fais l'analyse (onglet Certificat de revente) : l'état réel des disques, de la batterie et du refroidissement affine l'estimation." })) : null,
    h("p", { class: "tiny faint", text: "Prix de vente réaliste entre particuliers (un peu sous les prix affichés dans les annonces). L'état esthétique, les accessoires et la demande locale peuvent le faire varier." }));
}

// ------------------------------------------------------------------ upgrade

function upgradeCard(pc, prices) {
  const amount = h("div", { class: "amount num" });
  const range = h("input", { type: "range", min: "50", max: "1500", step: "10", value: String(budget), attrs: { "aria-label": "Budget" } });
  const list = h("div", { class: "upgrades" });
  const redraw = () => {
    amount.textContent = euro(budget);
    const { items, hint } = bestUpgrades(pc, prices, budget, market);
    const rows = items.map((u, i) => h("div", { class: "card upgrade" },
      h("span", { class: "rank", text: String(i + 1) }),
      h("div", { class: "stack", style: { gap: "3px" } },
        h("div", { class: "u-title", text: u.title }),
        h("div", { class: "u-gain", text: u.gain }),
        u.detail ? h("div", { class: "u-detail", text: u.detail }) : null),
      h("div", { class: "u-cost" },
        h("strong", { class: "num", text: euro(u.net) }),
        u.resale ? h("small", { text: `${euro(u.cost)} − ${euro(u.resale)} en revendant l'ancienne pièce` }) : h("small", { text: market === "used" && u.used ? "prix d'occasion" : "prix neuf" }))));
    fill(list, ...(rows.length ? rows : [h("div", { class: "card empty" }, icon("check"),
      h("p", { text: pc.laptop ? "Sur un portable, seuls la mémoire et le SSD se changent : les tiens sont déjà bien. Rien d'utile à ajouter." : "Rien de vraiment rentable avec ce budget." }))]),
      hint ? h("div", { class: "callout" }, icon("upgrade"), h("span", { text: `À partir d'environ ${euro(hint.budget)} : ${hint.title} (${hint.gain}).` })) : null);
  };
  range.addEventListener("input", () => { budget = +range.value; redraw(); });
  redraw();
  return h("div", { class: "card stack", style: { gap: "18px" } },
    h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("upgrade")), h("h2", { text: "La meilleure upgrade pour ton budget" }),
      seg([{ value: "new", label: "Neuf" }, { value: "used", label: "Occasion" }], market, (m) => { market = m; redraw(); })),
    h("div", { class: "budget" }, h("div", { class: "row" }, h("span", { class: "muted small", text: "Budget" }), amount), range),
    list,
    h("p", { class: "tiny faint", text: "Les gains sont des estimations en jeu, d'après l'équilibre entre ton processeur et ta carte graphique. Vérifie toujours la compatibilité (alimentation, taille du boîtier) avant d'acheter." }));
}

// ------------------------------------------------------------------ garantie

function warrantyCard(ctx, pc, redrawAll) {
  const w = warranty(pc);
  const a = ctx.agent;
  const date = h("input", { type: "date", value: a.purchase_date || "", max: new Date().toISOString().slice(0, 10) });
  const cond = h("select", null,
    [["new", "Neuf, chez un vendeur pro"], ["used_pro", "D'occasion, chez un pro"], ["used_private", "D'occasion, entre particuliers"]]
      .map(([v, l]) => h("option", { value: v, text: l, selected: (a.purchase_condition || "new") === v })));
  const price = h("input", { type: "number", min: "0", max: "100000", step: "1", inputMode: "numeric", placeholder: "ex. 1200", value: a.purchase_price ?? "" });
  const save = h("button", { type: "button", class: "btn primary" }, icon("check"), "Enregistrer");
  save.addEventListener("click", () => busy(save, async () => {
    await rpc("set_machine_purchase", { p_agent: a.id, p_date: date.value || null, p_condition: cond.value, p_price: price.value ? parseInt(price.value, 10) : null });
    await ctx.reload();
    toast("Achat enregistré.");
    redrawAll();
  }));

  return h("div", { class: "card stack", style: { gap: "18px" } },
    h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("calendar")), h("h2", { text: "Garantie" })),
    w.known ? h("div", { class: "timeline" }, w.items.map((it) => h("div", { class: "t-item" },
      h("span", { class: "dot" + (it.active ? " on" : "") }),
      h("div", null, h("div", { text: it.label }), it.note ? h("div", { class: "small muted", text: it.note }) : null),
      it.until ? h("span", { class: "t-date", style: { color: it.active ? "var(--good-ink)" : "var(--text-3)" }, text: (it.active ? "jusqu'au " : "fini le ") + dateOnly(it.until) }) : h("span")))) :
      h("div", { class: "callout" }, icon("info"), h("span", { text: w.estimate })),
    ctx.control ? h("div", { class: "stack" },
      h("div", { class: "grid g2", style: { gap: "12px" } }, h("label", null, "Date d'achat", date), h("label", null, "Prix payé (€)", price)),
      h("label", null, "Acheté", cond),
      h("div", { class: "row" }, save)) : null,
    w.site || w.serial ? h("div", { class: "stack", style: { gap: "10px" } },
      h("div", { class: "small muted", text: "Garantie du fabricant : vérifie-la avec le numéro de série de ton PC." }),
      w.serial && ctx.control ? secretBox(w.serial) : null,
      w.site ? h("a", { class: "btn", href: w.site.url, target: "_blank", rel: "noopener" }, icon("external"), `Vérifier sur le site ${w.site.name}`) : null) : null);
}
