/* PC Monitor — point d'entrée : authentification (mot de passe + A2F), navigation, thème. */
import { $, $$, h, hydrateIcons, toast, busy, errMsg } from "./ui.js";
import { sb, CFG, state, isAdmin, rpc, q, rememberedUntil, setRemember } from "./supa.js";
import { registerServiceWorker, isStandalone, isIOS, isMobile, canPromptInstall, promptInstall } from "./pwa.js";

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
  for (const e of $$(".admin-only")) e.hidden = !isAdmin();
  route();
  installBanner();
}

// Téléphone : proposer d'installer l'app sur l'écran d'accueil.
function installBanner() {
  const host = $("#install-banner");
  let dismissed = 0;
  try { dismissed = parseInt(localStorage.getItem("pcm-install-dismissed"), 10) || 0; } catch { /* ignore */ }
  if (!isMobile() || isStandalone() || Date.now() - dismissed < 14 * 864e5) return;
  const close = h("button", { type: "button", class: "btn ghost icon sm", attrs: { "aria-label": "Masquer" } }, h("span", { text: "✕" }));
  close.addEventListener("click", () => { host.hidden = true; try { localStorage.setItem("pcm-install-dismissed", String(Date.now())); } catch { /* ignore */ } });
  const btn = h("button", { type: "button", class: "btn primary sm", text: "Installer" });
  btn.addEventListener("click", async () => { if (await promptInstall()) host.hidden = true; else toast("Menu ⋮ du navigateur → « Installer l'application ».", true); });
  host.replaceChildren(h("div", { class: "glass install-banner" },
    h("div", { class: "stack", style: { gap: "4px", flex: 1 } },
      h("strong", { text: "Ajoute PC Monitor à ton écran d'accueil" }),
      h("span", { class: "small muted", text: isIOS() ? "Dans Safari : bouton Partager → « Sur l'écran d'accueil »." : canPromptInstall() ? "Une icône, comme une vraie app." : "Menu ⋮ du navigateur → « Installer l'application »." }),
      !isIOS() && canPromptInstall() ? btn : null),
    close));
  host.hidden = false;
}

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
  };
  ctx.leave.push(() => (ctx.alive = false));
  return ctx;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROUTES = [
  { re: /^#\/?$/, nav: "pcs", load: () => import("./pages/machines.js") },
  { re: /^#\/m\/([^/]+)(?:\/(\w+))?$/, nav: "pcs", load: () => import("./pages/machine.js"), check: (m) => UUID.test(m[1]) },
  { re: /^#\/me$/, nav: "me", load: () => import("./pages/me.js") },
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
  const apply = (light) => {
    if (light) document.documentElement.dataset.theme = "light"; else delete document.documentElement.dataset.theme;
    $('meta[name="theme-color"]').content = light ? "#eef1f8" : "#05060a";
  };
  apply(t === "light");
  $("#theme-toggle").addEventListener("click", () => {
    const light = document.documentElement.dataset.theme !== "light";
    apply(light);
    try { localStorage.setItem("pcm-theme", light ? "light" : "dark"); } catch { /* ignore */ }
  });
})();

// ============================================================ démarrage
document.body.classList.remove("booting");
registerServiceWorker();
if (!CFG || /VOTRE-PROJET/.test(CFG.supabaseUrl)) {
  showAuth("#form-login", "Panneau non configuré : renseigne web/js/config.js (URL et clé publique Supabase).");
} else {
  resolveAuthState().catch((e) => showAuth("#form-login", errMsg(e)));
}

export { q, rpc };
