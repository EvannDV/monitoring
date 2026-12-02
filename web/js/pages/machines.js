/* Accueil : mes PC. */
import { h, put, icon } from "../ui.js";
import { sb, q, state, isAdmin } from "../supa.js";
import { AGENT_COLS, modelLine, specs, status } from "../pc.js";
import { loadPrices, loadMarket, pcFrom, estimateValue, euro } from "../valuation.js";

export async function render(ctx) {
  const grid = h("div", { class: "pc-grid" }, [1, 2].map(() => h("div", { class: "card skel", style: { height: "250px" } })));
  const othersHost = h("div", { class: "stack" });
  put(ctx.root,
    h("div", { class: "page-head" },
      h("div", { class: "titles" },
        h("span", { class: "upper", text: "Mes PC" }),
        h("h1", null, "Tes machines, ", h("span", { class: "iris-text", text: "en un coup d'œil" }))),
      h("a", { class: "btn", href: "#/me" }, icon("plus"), "Ajouter un PC")),
    grid, othersHost);

  const [prices, market] = await Promise.all([loadPrices().catch(() => null), loadMarket(sb)]);
  ctx.poll(async () => {
    const all = await q(sb.from("agents").select(AGENT_COLS).eq("revoked", false).order("name"));
    const mine = all.filter((a) => a.owner_id === state.user.id);
    const others = isAdmin() ? all.filter((a) => a.owner_id !== state.user.id) : [];
    grid.replaceChildren(...(mine.length ? mine.map((a) => card(a, prices, market)) : [empty()]));
    othersHost.replaceChildren(...(others.length ? [h("h2", { class: "upper", text: "Les autres PC (administration)" }), h("div", { class: "pc-grid" }, others.map((a) => card(a, prices, market)))] : []));
  }, 15e3);
}

function card(a, prices, market) {
  const s = specs(a);
  const laptop = a.health?.system?.laptop;
  let value = null;
  if (prices && a.inventory?.hardware) {
    try {
      const v = estimateValue(pcFrom({ hardware: a.inventory.hardware, health: a.health || {}, purchase: { date: a.purchase_date } }), prices, new Date(), market);
      if (v.mid > 0) value = v;
    } catch { /* estimation indisponible */ }
  }
  return h("a", { class: "card pc-card", href: "#/m/" + a.id },
    h("div", { class: "pc-top" },
      h("span", { class: "pc-ico" }, icon(laptop ? "laptop" : "desktop")),
      h("div", { style: { flex: 1, minWidth: 0 } },
        h("div", { class: "pc-name", text: a.name }),
        h("div", { class: "small muted", text: modelLine(a) })),
      status(a)),
    h("div", { class: "pc-specs" },
      s.cpu ? h("span", null, icon("cpu"), s.cpu) : null,
      s.gpu ? h("span", null, icon("gpu"), s.gpu) : null,
      s.ram ? h("span", null, icon("memory"), s.ram) : null,
      !s.cpu ? h("span", { text: "En attente des premières informations du PC…" }) : null),
    h("div", { class: "pc-foot" },
      value ? h("div", null, h("div", { class: "tiny muted", text: "Valeur estimée" }), h("div", { class: "pc-value num", text: `${euro(value.low)} – ${euro(value.high)}` })) : h("div", { class: "small muted", text: "Valeur : bientôt disponible" }),
      h("span", { class: "spacer" }),
      a.health_at ? h("span", { class: "badge good" }, icon("seal"), "Bilan fait") : null,
      h("span", { class: "btn sm" }, "Ouvrir")));
}

function empty() {
  return h("div", { class: "card empty", style: { gridColumn: "1 / -1" } },
    h("span", { class: "pc-ico", style: { width: "56px", height: "56px", borderRadius: "18px", display: "grid", placeItems: "center", background: "var(--glass-hi)" } }, icon("desktop")),
    h("h2", { text: "Aucun PC pour l'instant" }),
    h("p", { class: "muted", text: "Ajoute ton PC en 2 minutes : on te donne un code, tu lances l'agent, c'est tout." }),
    h("a", { class: "btn primary", href: "#/me" }, icon("plus"), "Ajouter mon PC"));
}
