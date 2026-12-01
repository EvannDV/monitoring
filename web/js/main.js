/* PC Monitor — point d'entrée : authentification (mot de passe + A2F), routeur, thème. */
import { $, $$, h, hydrateIcons, toast, busy, errMsg } from "./ui.js";
import { sb, CFG, state, isAdmin, rpc, q, rememberedUntil, setRemember } from "./supa.js";
import { checkNewPings } from "./pings.js";
import { registerServiceWorker, isStandalone, isIOS, isMobile, canPromptInstall, promptInstall, pushState } from "./push.js";
import { pruneCharts, redrawAll } from "./charts.js";

// ------------------------------------------------------------ anti-iframe (clickjacking)
if (window.top !== window.self) {
  document.documentElement.replaceChildren();
  throw new Error("framed");
}

hydrateIcons();

// ============================================================ AUTHENTIFICATION
const authForms = ["#form-login", "#form-enroll", "#form-mfa", "#form-password"];
let enrollFactorId = null;

function showAuth(formSel, error) {
  leavePage();
  $("#view-app").hidden = true;
  $("#view-auth").hidden = false;
  for (const f of authForms) $(f).hidden = f !== formSel;
  const err = $("#auth-error");
  err.hidden = !error;
  err.textContent = error || "";
  const form = $(formSel);
  form.reset();
  setTimeout(() => form.querySelector("input")?.focus(), 0);
}

async function resolveAuthState() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return showAuth("#form-login");
  const { data: aal, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) return showAuth("#form-login", "Session invalide, reconnecte-toi.");
  if (aal.currentLevel !== "aal2") return aal.nextLevel === "aal2" ? showAuth("#form-mfa") : startEnroll();

  const { data: { user }, error: uErr } = await sb.auth.getUser();
  if (uErr || !user) return logout("Session expirée.");
  const { data: profile, error: pErr } = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
  if (pErr || !profile) return logout("Compte non autorisé.");
  if (profile.disabled) return logout("Compte désactivé.");
  state.user = user; state.profile = profile;
  if (profile.must_change_password) return showAuth("#form-password");
  startApp();
}

async function startEnroll() {
  showAuth("#form-enroll");
  $("#enroll-qr").removeAttribute("src");
  const { data: list } = await sb.auth.mfa.listFactors();
  for (const f of list?.all || []) if (f.status !== "verified") await sb.auth.mfa.unenroll({ factorId: f.id });
  const { data, error } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "PC Monitor " + new Date().toISOString().slice(0, 10) });
  if (error) return showAuth("#form-login", "Impossible d'activer l'A2F : " + error.message);
  enrollFactorId = data.id;
  $("#enroll-qr").src = data.totp.qr_code;
  $("#enroll-secret").textContent = data.totp.secret;
}

const codeOf = (f) => f.code.value.replace(/\s/g, "");

$("#form-login").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  busy(f.querySelector("[type=submit]"), async () => {
    setRemember(f.remember.checked);   // avant la connexion : choisit où la session est gardée
    const { error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
    if (error) return showAuth("#form-login", /rate|too many/i.test(error.message) ? "Trop de tentatives, réessaie plus tard." : "Identifiants invalides ou compte désactivé.");
    await resolveAuthState();
  });
});

$("#form-enroll").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.currentTarget, code = codeOf(f);
  if (!/^\d{6}$/.test(code)) return toast("Le code doit contenir 6 chiffres.", true);
  busy(f.querySelector("[type=submit]"), async () => {
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: enrollFactorId, code });
    if (error) { f.code.value = ""; return toast("Code incorrect.", true); }
    enrollFactorId = null;
    $("#enroll-secret").textContent = "";
    await resolveAuthState();
  });
});

$("#form-mfa").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.currentTarget, code = codeOf(f);
  if (!/^\d{6}$/.test(code)) return toast("Le code doit contenir 6 chiffres.", true);
  busy(f.querySelector("[type=submit]"), async () => {
    const { data } = await sb.auth.mfa.listFactors();
    const factor = data?.totp?.find((x) => x.status === "verified");
    if (!factor) return startEnroll();
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    if (error) { f.code.value = ""; return toast(/rate|too many/i.test(error.message) ? "Trop de tentatives." : "Code incorrect.", true); }
    await resolveAuthState();
  });
});

$("#form-password").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.currentTarget, pw = f.password.value;
  if (pw !== f.confirm.value) return toast("Les mots de passe ne correspondent pas.", true);
  if (pw.length < 12 || !/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw) || !/[^A-Za-z0-9]/.test(pw))
    return toast("12 caractères minimum, avec majuscule, minuscule, chiffre et symbole.", true);
  busy(f.querySelector("[type=submit]"), async () => {
    const { error } = await sb.auth.updateUser({ password: pw });
    if (error) return toast(error.message, true);
    await rpc("clear_must_change_password");
    toast("Mot de passe mis à jour.");
    await resolveAuthState();
  });
});

async function logout(message) {
  leavePage();
  state.user = null; state.profile = null;
  try { await sb.auth.signOut(); } catch { /* ignore */ }
  sessionStorage.clear();
  setRemember(false);
  history.replaceState(null, "", location.pathname);
  showAuth("#form-login", message);
}
document.addEventListener("click", (e) => { if (e.target.closest("[data-action=logout]")) logout(); });

// Déconnexion automatique après inactivité.
let lastActivity = Date.now();
for (const ev of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"])
  window.addEventListener(ev, () => (lastActivity = Date.now()), { passive: true });
setInterval(() => {
  // Appareil de confiance (« rester connecté ») : pas de déconnexion pour inactivité.
  if (state.user && !rememberedUntil() && Date.now() - lastActivity > CFG.inactivityMinutes * 60e3) logout("Déconnecté après inactivité.");
}, 15e3);
sb.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_OUT" && state.user) { state.user = null; showAuth("#form-login", "Session terminée."); }
});

// ============================================================ APPLICATION
function startApp() {
  $("#view-auth").hidden = true;
  $("#view-app").hidden = false;
  const email = state.user.email || "";
  $("#me-email").textContent = email;
  $("#me-role").textContent = isAdmin() ? "Administrateur" : "Lecteur";
  $("#me-avatar").textContent = (email[0] || "?").toUpperCase();
  for (const e of $$(".admin-only")) e.hidden = !isAdmin();
  refreshAlertCount();
  route();
  installBanner();
}

// Téléphone : proposer d'installer l'app (indispensable pour les notifications sur iPhone).
async function installBanner() {
  const host = $("#install-banner");
  let dismissed = 0;
  try { dismissed = parseInt(localStorage.getItem("pcm-install-dismissed"), 10) || 0; } catch { /* ignore */ }
  if (!isMobile() || Date.now() - dismissed < 14 * 864e5) return;
  const close = h("button", { type: "button", class: "btn ghost icon sm", attrs: { "aria-label": "Masquer" } }, h("span", { text: "✕" }));
  close.addEventListener("click", () => { host.hidden = true; try { localStorage.setItem("pcm-install-dismissed", String(Date.now())); } catch { /* ignore */ } });
  let body;
  if (!isStandalone()) {
    if (isIOS()) {
      body = [h("strong", { text: "Installe l'app sur ton iPhone" }),
        h("span", { class: "small muted", text: "Dans Safari : touche Partager (carré avec une flèche) → « Sur l'écran d'accueil ». Les notifications (pings, appels, alertes) ne marchent qu'une fois l'app installée." })];
    } else {
      const btn = h("button", { type: "button", class: "btn primary sm", text: "Installer" });
      btn.addEventListener("click", async () => { if (await promptInstall()) host.hidden = true; else toast("Menu ⋮ du navigateur → « Installer l'application ».", true); });
      body = [h("strong", { text: "Installe l'app sur ton téléphone" }),
        h("span", { class: "small muted", text: canPromptInstall() ? "Une icône sur l'écran d'accueil, et les notifications des potes." : "Menu ⋮ du navigateur → « Installer l'application » (ou « Ajouter à l'écran d'accueil »)." }),
        canPromptInstall() ? btn : null];
    }
  } else {
    if (["on", "unsupported", "not-configured", "denied"].includes(await pushState())) return;
    body = [h("strong", { text: "Active les notifications" }),
      h("span", { class: "small muted", text: "Pings des potes, appels « qui est chaud ? », alertes de tes PC." }),
      h("a", { class: "btn primary sm", href: "#/me", text: "Activer" })];
  }
  host.replaceChildren(h("div", { class: "install-banner card" }, h("div", { class: "stack", style: { gap: "4px", flex: 1 } }, body), close));
  host.hidden = false;
}

async function refreshAlertCount() {
  try {
    const { count } = await sb.from("alerts").select("id", { count: "exact", head: true })
      .eq("acknowledged", false).neq("severity", "info").gt("ts", new Date(Date.now() - 7 * 864e5).toISOString());
    const b = $("#alert-count");
    b.hidden = !count;
    b.textContent = count > 99 ? "99+" : String(count || "");
  } catch { /* ignore */ }
}
setInterval(() => state.user && !document.hidden && refreshAlertCount(), 60e3);
setInterval(checkNewPings, 8e3);   // ping reçu pendant qu'on est sur le site

// ------------------------------------------------------------ contexte de page
let current = null;
function leavePage() {
  if (!current) return;
  current.timers.forEach(clearInterval);
  current.leave.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
  current = null;
}

function makeCtx(root) {
  const ctx = {
    root,
    timers: [],
    leave: [],
    alive: true,
    /** Exécute fn tout de suite puis toutes les `msec` (en pause si l'onglet est caché). */
    poll(fn, msec) {
      const run = async () => {
        if (!ctx.alive || document.hidden) return;
        try { await fn(); } catch (e) { console.warn(e); if (!ctx.warned) { ctx.warned = true; toast(errMsg(e), true); } }
      };
      run();
      ctx.timers.push(setInterval(run, msec));
    },
    onLeave(fn) { ctx.leave.push(fn); },
    refreshAlerts: refreshAlertCount,
  };
  ctx.leave.push(() => (ctx.alive = false));
  return ctx;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTES = [
  { re: /^#\/?$/, nav: "hq", load: () => import("./pages/hq.js") },
  { re: /^#\/chat$/, nav: "chat", load: () => import("./pages/chat.js") },
  { re: /^#\/u\/([^/]+)$/, nav: "hq", load: () => import("./pages/profile.js"), check: (m) => UUID.test(m[1]) },
  { re: /^#\/me$/, nav: "me", load: () => import("./pages/me.js") },
  { re: /^#\/machines$/, nav: "machines", load: () => import("./pages/overview.js") },
  { re: /^#\/m\/([^/]+)(?:\/(\w+))?$/, nav: "machines", load: () => import("./pages/machine.js"), check: (m) => UUID.test(m[1]) },
  { re: /^#\/games$/, nav: "games", load: () => import("./pages/games.js") },
  { re: /^#\/session\/(\d+)$/, nav: "games", load: () => import("./pages/session.js") },
  { re: /^#\/ranking$/, nav: "ranking", load: () => import("./pages/ranking.js") },
  { re: /^#\/challenge\/(\d+)$/, nav: "ranking", load: () => import("./pages/challenge.js") },
  { re: /^#\/wrapped(?:\/(\d{4}))?$/, nav: "chat", load: () => import("./pages/wrapped.js") },
  { re: /^#\/compare(?:\/([^/]+)\/([^/]+))?$/, nav: "ranking", load: () => import("./pages/compare.js"), check: (m) => !m[1] || (UUID.test(m[1]) && UUID.test(m[2])) },
  { re: /^#\/alerts$/, nav: "alerts", load: () => import("./pages/alerts.js") },
  { re: /^#\/support$/, nav: "support", load: () => import("./pages/support.js"), admin: true },
  { re: /^#\/fleet$/, nav: "fleet", load: () => import("./pages/fleet.js"), admin: true },
  { re: /^#\/admin$/, nav: "admin", load: () => import("./pages/admin.js"), admin: true },
];

let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  leavePage();
  const hash = location.hash || "#/";
  let found = null, match = null;
  for (const r of ROUTES) {
    const m = hash.match(r.re);
    if (m && (!r.check || r.check(m)) && (!r.admin || isAdmin())) { found = r; match = m; break; }
  }
  if (!found) { location.hash = "#/"; return; }
  for (const a of $$("[data-nav]")) a.classList.toggle("active", a.dataset.nav === found.nav);

  const root = h("div", { class: "page" });
  $("#page").replaceChildren(root);
  pruneCharts();
  const ctx = makeCtx(root);
  current = ctx;
  try {
    const mod = await found.load();
    if (seq !== routeSeq) return;
    await mod.render(ctx, match.slice(1));
  } catch (e) {
    console.error(e);
    root.replaceChildren(h("div", { class: "card empty", text: "Erreur de chargement : " + errMsg(e) }));
  }
  window.scrollTo({ top: 0 });
}
window.addEventListener("hashchange", () => state.user && route());

// ============================================================ thème
(function theme() {
  let t = null;
  try { t = localStorage.getItem("pcm-theme"); } catch { /* ignore */ }
  if (t === "light") document.documentElement.dataset.theme = "light";
  const toggle = () => {
    const light = document.documentElement.dataset.theme === "light";
    if (light) delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = "light";
    try { localStorage.setItem("pcm-theme", light ? "dark" : "light"); } catch { /* ignore */ }
    $('meta[name="theme-color"]').content = light ? "#06070c" : "#eef1f7";
    redrawAll();
  };
  $("#theme-toggle").addEventListener("click", toggle);
  $("#theme-toggle-m").addEventListener("click", toggle);
})();

// ============================================================ démarrage
document.body.classList.remove("booting");
registerServiceWorker();
if (!CFG || /VOTRE-PROJET/.test(CFG.supabaseUrl)) {
  showAuth("#form-login", "Panneau non configuré : renseigne web/js/config.js (URL et clé publique Supabase).");
} else {
  resolveAuthState().catch((e) => showAuth("#form-login", errMsg(e)));
}

export { q };
