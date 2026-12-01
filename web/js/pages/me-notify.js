/* Mon profil → Notifications (cet appareil) et réglages des pings. */
import { h, icon, cardHead, busy, toast, dateTime } from "../ui.js";
import { rpc } from "../supa.js";
import { pushState, enablePush, disablePush, updatePushPrefs, currentEndpoint, isIOS } from "../push.js";

const CATS = [
  ["pings", "Pings des potes", "« Viens, on lance ! », « GG 🔥 »…"],
  ["lfg", "Appels « qui est chaud ? »", "Quand quelqu'un cherche des joueurs."],
  ["alerts", "Alertes de mes PC", "Surchauffe, plantage, disque plein, PC injoignable."],
  ["social", "Défis, badges et récap", "Nouveau défi, badge débloqué, récap du dimanche."],
];

export function notificationsCard() {
  const body = h("div", { class: "stack" }, h("p", { class: "muted small", text: "Chargement…" }));
  const card = h("div", { class: "card stack" }, cardHead("Notifications", "bell"), body);
  render(body);
  return card;
}

async function render(body) {
  const [state, devices, endpoint] = await Promise.all([pushState(), rpc("my_push_devices").catch(() => []), currentEndpoint().catch(() => null)]);
  const mine = devices.find((d) => d.endpoint === endpoint);
  const prefs = { pings: true, lfg: true, alerts: true, social: false, ...(mine?.prefs || {}) };

  const boxes = CATS.map(([k, label, tip]) => {
    const i = h("input", { type: "checkbox", checked: !!prefs[k] });
    i.addEventListener("change", async () => {
      prefs[k] = i.checked;
      if (state === "on") { try { await updatePushPrefs(prefs); toast("Préférences enregistrées."); } catch (e) { toast(e.message, true); } }
    });
    return h("label", { class: "check" }, i, h("span", null, label, h("span", { class: "muted small", text: " — " + tip })));
  });

  const status = {
    "unsupported": ["", "Ce navigateur ne gère pas les notifications push."],
    "install-first": ["warn", "Sur iPhone, installe d'abord l'app : Safari → Partager → « Sur l'écran d'accueil », puis ouvre-la depuis l'icône."],
    "not-configured": ["warn", "Les notifications ne sont pas encore activées par l'admin (clé VAPID absente de config.js)."],
    "denied": ["crit", isIOS() ? "Bloquées : Réglages de l'iPhone → Notifications → PC Monitor → Autoriser." : "Bloquées par le navigateur : autorise-les dans les réglages du site (icône à gauche de l'adresse)."],
    "off": ["", "Désactivées sur cet appareil."],
    "on": ["good", "Activées sur cet appareil."],
  }[state];

  const actions = h("div", { class: "row" });
  if (state === "off") {
    const on = h("button", { type: "button", class: "btn primary" }, icon("bell"), "Activer sur cet appareil");
    on.addEventListener("click", () => busy(on, async () => {
      await enablePush(prefs);
      toast("Notifications activées !");
      await rpc("test_my_push").catch(() => {});
      render(body);
    }));
    actions.append(on);
  } else if (state === "on") {
    const test = h("button", { type: "button", class: "btn" }, icon("bell"), "Envoyer un test");
    test.addEventListener("click", () => busy(test, async () => { await rpc("test_my_push"); toast("Test envoyé : il arrive dans quelques secondes."); }));
    const off = h("button", { type: "button", class: "btn ghost" }, icon("x"), "Désactiver ici");
    off.addEventListener("click", () => busy(off, async () => { await disablePush(); toast("Notifications désactivées sur cet appareil."); render(body); }));
    actions.append(test, off);
  }

  const others = devices.filter((d) => d.endpoint !== endpoint);
  body.replaceChildren(
    h("div", { class: "row", style: { gap: "10px" } }, h("span", { class: "badge " + status[0], text: state === "on" ? "Activées" : state === "off" ? "Désactivées" : "Indisponibles" }),
      h("span", { class: "small muted", style: { flex: 1, minWidth: "180px" }, text: status[1] })),
    actions,
    h("div", { class: "stack", style: { gap: "8px" } }, boxes),
    others.length ? h("div", { class: "push-devices" }, h("div", { class: "small muted", text: "Tes autres appareils :" }), others.map((d) => {
      const del = h("button", { type: "button", class: "btn sm ghost", text: "Retirer" });
      del.addEventListener("click", () => busy(del, async () => { await rpc("delete_push_subscription", { p_endpoint: d.endpoint }); render(body); }));
      return h("div", { class: "row", style: { justifyContent: "space-between" } },
        h("span", { class: "small" }, h("strong", { text: d.label || "Appareil" }), h("span", { class: "muted", text: d.last_ok_at ? ` · dernière notif ${dateTime(d.last_ok_at)}` : " · aucune notif reçue" })), del);
    })) : null,
  );
}

export function pingSettingsCard() {
  const body = h("div", { class: "stack" });
  const card = h("div", { class: "card stack" }, cardHead("Pings en jeu", "pulse"), body);
  const draw = async () => {
    const s = await rpc("my_ping_settings");
    const paused = s.paused_until && new Date(s.paused_until) > new Date();
    const on = h("input", { type: "checkbox", checked: s.enabled });
    on.addEventListener("change", async () => { await rpc("set_my_pings", { p_enabled: on.checked, p_pause_minutes: 0 }); toast(on.checked ? "Pings activés." : "Pings coupés."); draw(); });
    const pause = (min, label) => {
      const b = h("button", { type: "button", class: "btn sm", text: label });
      b.addEventListener("click", () => busy(b, async () => { await rpc("set_my_pings", { p_enabled: true, p_pause_minutes: min }); toast(min ? `Pings en pause (${label}).` : "Pings réactivés."); draw(); }));
      return b;
    };
    body.replaceChildren(
      h("p", { class: "muted small", text: "Les potes peuvent t'envoyer un message court qui s'affiche par-dessus ton jeu (overlay PC Monitor) et sur ton téléphone. Sur le PC : Ctrl+Maj+F9 pour les couper tout de suite." }),
      h("label", { class: "check" }, on, "Recevoir les pings des potes"),
      s.enabled ? h("div", { class: "row" },
        paused ? h("span", { class: "badge warn", text: "En pause jusqu'à " + dateTime(s.paused_until) }) : h("span", { class: "small muted", text: "Pause (ranked, sieste…) :" }),
        paused ? pause(0, "Reprendre") : [pause(60, "1 h"), pause(180, "3 h"), pause(720, "12 h")]) : null);
  };
  draw().catch((e) => body.replaceChildren(h("p", { class: "small muted", text: e.message })));
  return card;
}
