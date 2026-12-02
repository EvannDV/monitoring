/* Page publique d'un certificat de santé (sans compte). Données lues avec la clé publique,
   uniquement via la fonction public_certificate (identifiant exact, non révoqué, non expiré). */
import { $, h, fill, icon, hydrateIcons, dateOnly, dateTime } from "./ui.js";
import { scoreRing, healthItems, detailCards } from "./health-view.js";
import { healthScore, loadPrices, pcFrom, estimateValue, euro } from "./valuation.js";

if (window.top !== window.self) { document.documentElement.replaceChildren(); throw new Error("framed"); }
hydrateIcons();
(function theme() {
  let t = null;
  try { t = localStorage.getItem("pcm-theme"); } catch { /* ignore */ }
  if (t === "light" || (!t && matchMedia("(prefers-color-scheme: light)").matches)) document.documentElement.dataset.theme = "light";
})();

const CFG = window.PCM_CONFIG;
const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
const body = $("#cert-body");
document.body.classList.remove("booting");

const id = decodeURIComponent(location.hash.slice(1));
main().catch(() => fail("Impossible de charger le certificat pour le moment. Réessaie dans un instant."));

async function main() {
  if (!/^[A-Za-z0-9_-]{22}$/.test(id)) return fail("Ce lien de certificat est incomplet : vérifie que tu l'as copié en entier.");
  const { data: c, error } = await sb.rpc("public_certificate", { p_id: id });
  if (error) throw error;
  if (!c) return fail("Ce certificat n'existe pas, a expiré ou a été désactivé par le vendeur.");
  render(c);
}

function fail(msg) {
  fill(body, h("div", { class: "card empty" }, icon("alert"), h("h2", { text: "Certificat introuvable" }), h("p", { class: "muted", text: msg })));
}

function title(d) {
  const sys = d.system || {};
  const generic = /system product name|to be filled|default string|^ms-\w+$|^\s*$/i;
  if (sys.model && !generic.test(sys.model)) {
    const maker = (sys.manufacturer || "").replace(/,? ?(inc\.?|co\.?,? ltd\.?|corporation|international)$/i, "").trim();
    return [maker, sys.model].filter(Boolean).join(" ");
  }
  return sys.laptop ? "Ordinateur portable" : "PC fixe";
}

async function render(c) {
  const d = c.data || {};
  const sc = healthScore(d);
  document.title = `${title(d)} · Certificat de santé PC Monitor`;
  fill($("#seal-slot"), h("span", { class: "seal" }, icon("seal"), "Certificat vérifié"));

  const hw = d.hardware || {};
  const gpu = (hw.gpus || []).find((g) => g && !/microsoft basic|parsec|virtual|intel\(r\) (uhd|hd|iris)|radeon\(tm\) graphics/i.test(g)) || (hw.gpus || [])[0];
  const chips = [
    hw.cpu?.replace(/\((tm|r)\)|cpu @.*$|\d+-core processor|processor/gi, "").replace(/\s+/g, " ").trim(),
    gpu?.replace(/\((tm|r)\)/gi, "").replace(/nvidia |amd /gi, "").trim(),
    hw.ram_bytes ? `${Math.round(hw.ram_bytes / 1024 ** 3)} Go de mémoire` : null,
  ].filter(Boolean);

  const valueHost = h("div");
  fill(body,
    h("section", { class: "glass cert-hero" },
      h("div", { class: "stack", style: { gap: "14px" } },
        h("span", { class: "upper", text: "Certificat de santé" }),
        h("h1", { text: title(d) }),
        h("div", { class: "row" }, chips.map((t) => h("span", { class: "badge", text: t }))),
        h("div", { class: "small muted", text: `Mesuré le ${dateTime(d.measured_at || c.created_at)} · valable jusqu'au ${dateOnly(c.expires_at)}` })),
      scoreRing(sc.score, sc.grade)),
    h("div", { class: "grid g2" },
      h("div", { class: "card stack" },
        h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("heart")), h("h2", { text: "Points vérifiés" })),
        sc.items.length ? healthItems(sc.items) : h("p", { class: "muted", text: "Aucun point de santé n'a pu être mesuré sur ce PC." })),
      valueHost),
    c.note ? h("div", { class: "card stack" },
      h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("user")), h("h2", { text: "Le mot du vendeur" }), h("span", { class: "badge", text: "Déclaration non vérifiée" })),
      h("p", { class: "seller-note", text: c.note })) : null,
    h("div", { class: "grid g2" }, detailCards(d)),
    h("div", { class: "card stack" },
      h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("shield")), h("h2", { text: "Pourquoi tu peux faire confiance à ce certificat" })),
      h("ul", { class: "verify-list" },
        h("li", { text: "Toutes les mesures ont été relevées automatiquement par l'agent PC Monitor installé sur le PC, puis figées : le vendeur ne peut pas les modifier." }),
        d.system?.serial_hint ? h("li", { text: `Compare la fin du numéro de série (${d.system.serial_hint}) avec l'étiquette du PC ou son BIOS : c'est la preuve qu'il s'agit bien de cette machine.` }) : null,
        h("li", { text: "Vérifie que l'adresse de cette page est bien celle du site PC Monitor du vendeur, en https." }),
        h("li", { text: "Pour être sûr que rien n'a changé depuis, demande au vendeur de refaire l'analyse devant toi : un nouveau lien est créé en une minute." })),
      h("div", { class: "tiny faint", text: `Identifiant : ${c.id}` })));

  const ai = d.value_ai;
  if (c.show_value && ai?.high > 0) {
    fill(valueHost, h("div", { class: "card stack" },
      h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("euro")), h("h2", { text: "Prix du marché" })),
      h("div", { class: "value-big" }, `${ai.low.toLocaleString("fr-FR")} – ${ai.high.toLocaleString("fr-FR")}`, h("span", { class: "cur", text: "€" })),
      ai.summary ? h("p", { class: "small", text: ai.summary }) : null,
      h("p", { class: "small muted", text: `Estimation par IA (Gemini) d'après les annonces et ventes trouvées sur le web le ${dateOnly(ai.at)}. Ce n'est pas le prix demandé par le vendeur.` }),
      d.purchase?.year ? h("p", { class: "small", text: `Acheté ${d.purchase.condition === "new" ? "neuf" : "d'occasion"} en ${d.purchase.year}.` }) : null));
  } else if (c.show_value) {
    try {
      const prices = await loadPrices();
      const pc = pcFrom({ hardware: { ...hw, gpus: (hw.gpus || []).map((n) => ({ name: n })) }, health: { system: d.system, disks: d.disks, battery: d.battery, temps: d.temps }, purchase: { year: d.purchase?.year } });
      const v = estimateValue(pc, prices);
      fill(valueHost, h("div", { class: "card stack" },
        h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("euro")), h("h2", { text: "Prix de référence" })),
        h("div", { class: "value-big" }, `${v.low.toLocaleString("fr-FR")} – ${v.high.toLocaleString("fr-FR")}`, h("span", { class: "cur", text: "€" })),
        h("p", { class: "small muted", text: `Estimation PC Monitor d'après la configuration et l'état mesurés, aux prix du marché de l'occasion (${v.updated}). Ce n'est pas le prix demandé par le vendeur.` }),
        d.purchase?.year ? h("p", { class: "small", text: `Acheté ${d.purchase.condition === "new" ? "neuf" : "d'occasion"} en ${d.purchase.year}.` }) : null));
    } catch { /* estimation indisponible : on n'affiche rien */ }
  } else if (d.purchase?.year) {
    fill(valueHost, h("div", { class: "card stack" }, h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("calendar")), h("h2", { text: "Achat" })),
      h("p", { text: `Acheté ${d.purchase.condition === "new" ? "neuf" : "d'occasion"} en ${d.purchase.year}.` })));
  }
}

export { euro };
