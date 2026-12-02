/* « Combien vaut mon PC ? » : estimation de revente, meilleure upgrade pour un budget, garanties. */
import { h, put, fill, icon, busy, toast, seg, dateOnly, dateTime, secretBox } from "../ui.js";
import { sb, rpc } from "../supa.js";
import { loadPrices, loadMarket, pcFrom, estimateValue, bestUpgrades, warranty, euro, brand, usableModel, laptopKey, marketRow } from "../valuation.js";

let budget = 300, market = "new";

export async function render(ctx) {
  const prices = await loadPrices();
  let market = await loadMarket(sb);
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
    fill(valueHost, valueCard(estimateValue(pc, prices, new Date(), market), pc, ctx.agent, lookup));
    fill(upgradeHost, upgradeCard(pc, prices, market));
    fill(warrantyHost, warrantyCard(ctx, pc, draw));
  };
  // Portable : prix du même modèle sur le marché, cherché à la demande (mis en cache 3 jours côté serveur).
  let looking = false;
  async function lookup(force) {
    const pc = pcOf();
    if (!pc.laptop || !usableModel(pc.model) || looking) return;
    const key = laptopKey(brand(pc.manufacturer), pc.model);
    if (!force && (marketRow(market, key) || sessionStorage.getItem("pcm-lookup:" + key))) return;
    looking = true;
    try { sessionStorage.setItem("pcm-lookup:" + key, "1"); } catch { /* ignore */ }
    try {
      const { error } = await sb.functions.invoke("market", { body: { action: "laptop", brand: brand(pc.manufacturer), model: pc.model } });
      if (!error) { market = await loadMarket(sb); draw(); }
    } catch { /* fonction non déployée : on garde l'estimation par la table */ }
    finally { looking = false; }
  }
  draw();
  lookup(false);
}

// ------------------------------------------------------------------ valeur

function sourceLine(v) {
  if (v.market.parts) return h("div", { class: "callout good" }, icon("check"), h("span", { text:
    `Prix du marché : ${v.market.samples} annonce${v.market.samples > 1 ? "s" : ""} d'occasion en cours sur eBay France${v.market.at ? ", relevées le " + dateTime(v.market.at) : ""}. Les pièces marquées « table » n'ont pas encore assez d'annonces.` }));
  return h("div", { class: "callout" }, icon("info"), h("span", { text: `Prix de la table de référence (${v.updated}) : le relevé des prix du marché n'est pas encore actif ou n'a pas trouvé assez d'annonces.` }));
}

function valueCard(v, pc, a) {
  return h("div", { class: "card stack", style: { gap: "18px" } },
    h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("euro")), h("h2", { text: "Combien vaut ton PC ?" }),
      h("span", { class: "badge " + (v.confidence === "bonne" ? "good" : v.confidence === "faible" ? "warn" : ""), text: "Fiabilité " + v.confidence })),
    h("div", { class: "value-hero" },
      h("div", { class: "value-big" }, `${v.low.toLocaleString("fr-FR")} – ${v.high.toLocaleString("fr-FR")}`, h("span", { class: "cur", text: "€" })),
      h("div", { class: "muted small", text: v.laptop ? "Prix de revente réaliste d'un portable d'occasion comparable." : "Prix de revente réaliste du PC complet, entre particuliers." }),
      v.retainedPct ? h("div", { class: "small", text: `Tu l'as payé ${euro(pc.purchase.price)} : il garde environ ${v.retainedPct} % de sa valeur.` }) : null),
    h("div", { class: "breakdown" }, v.parts.map((p) => h("div", { class: "line" },
      h("div", { class: "what" }, h("span", { text: p.label }), h("small", { text: p.name + (p.known ? "" : " · pièce non reconnue, estimation prudente") + (p.source === "market" ? ` · marché (${p.samples} annonces)` : p.source === "table" ? " · table" : "") })),
      h("span", { class: "amount", text: euro(p.value) })))),
    v.adjustments.length ? h("div", { class: "stack", style: { gap: "8px" } }, v.adjustments.map((x) =>
      h("div", { class: "adj" + (x.good ? " good" : "") }, h("b", { text: x.good ? "✓" : x.pct ? `${x.pct} %` : `${x.eur} €` }), h("span", { text: x.text })))) : null,
    sourceLine(v),
    !a.health_at ? h("div", { class: "callout" }, icon("info"), h("span", { text: "Fais l'analyse (onglet Certificat de revente) : l'état réel des disques, de la batterie et du refroidissement affine l'estimation." })) : null,
    h("p", { class: "tiny faint", text: "Prix de vente réaliste ≈ 90 % du prix médian des annonces (une annonce se vend en général un peu sous son prix affiché). L'état esthétique, les accessoires et la demande locale peuvent le faire varier." }));
}

// ------------------------------------------------------------------ upgrade

function upgradeCard(pc, prices, marketData) {
  const amount = h("div", { class: "amount num" });
  const range = h("input", { type: "range", min: "50", max: "1500", step: "10", value: String(budget), attrs: { "aria-label": "Budget" } });
  const list = h("div", { class: "upgrades" });
  const redraw = () => {
    amount.textContent = euro(budget);
    const { items, hint } = bestUpgrades(pc, prices, budget, market, marketData);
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
