/* PC Monitor — panneau web (GitHub Pages)
   Sécurité côté client (la vraie barrière est côté Supabase : RLS + A2F) :
   - aucune donnée n'est injectée en HTML (textContent uniquement) => pas de XSS
   - session stockée en sessionStorage (fermeture de l'onglet = déconnexion)
   - déconnexion automatique après inactivité
   - refus d'affichage dans une iframe (anti-clickjacking) */
(function () {
  "use strict";

  // ------------------------------------------------------------ anti-iframe
  if (window.top !== window.self) {
    document.documentElement.replaceChildren();
    return;
  }

  const CFG = window.PCM_CONFIG;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: {
      storage: window.sessionStorage,
      storageKey: "pcm-auth",
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  });

  // ------------------------------------------------------------ utilitaires DOM
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /** Crée un élément. props: {class, text, on:{click}, attrs, ...propriétés} */
  function h(tag, props, ...children) {
    const e = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === "class") e.className = v;
        else if (k === "text") e.textContent = v;
        else if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
        else if (k === "attrs") for (const [a, av] of Object.entries(v)) e.setAttribute(a, av);
        else if (k === "style") Object.assign(e.style, v);
        else e[k] = v;
      }
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return e;
  }

  let toastTimer;
  function toast(msg, isError) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = isError ? "err" : "";
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), isError ? 6000 : 3000);
  }

  function showDialog(title, ...body) {
    const d = $("#dialog");
    $("#dialog-title").textContent = title;
    $("#dialog-body").replaceChildren(...body.flat());
    d.showModal();
    return new Promise((resolve) => d.addEventListener("close", () => {
      $("#dialog-body").replaceChildren(); // efface les secrets du DOM
      resolve();
    }, { once: true }));
  }

  function secretBox(value) {
    const code = h("code", { text: value });
    const btn = h("button", {
      type: "button", class: "btn", text: "Copier",
      on: { click: async () => { try { await navigator.clipboard.writeText(value); btn.textContent = "Copié ✓"; } catch { toast("Copie impossible, sélectionnez le texte.", true); } } },
    });
    return h("div", { class: "secret-box" }, code, btn);
  }

  async function busy(button, fn) {
    if (button) button.disabled = true;
    try { return await fn(); }
    catch (e) { toast(errMsg(e), true); }
    finally { if (button) button.disabled = false; }
  }

  function errMsg(e) {
    if (!e) return "Erreur inconnue";
    const m = e.message || String(e);
    if (/forbidden|42501|permission/i.test(m)) return "Action non autorisée.";
    return m.length > 200 ? m.slice(0, 200) + "…" : m;
  }

  // ------------------------------------------------------------ formats
  const nf1 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
  const nf0 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
  const isNum = (v) => typeof v === "number" && isFinite(v);
  const pct = (v) => (isNum(v) ? nf0.format(v) + " %" : "—");
  const temp = (v) => (isNum(v) ? nf0.format(v) + " °C" : "—");
  function bytesParts(v, perSec) {
    if (!isNum(v)) return ["—", ""];
    const u = ["o", "Ko", "Mo", "Go", "To"];
    let i = 0;
    while (Math.abs(v) >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return [(i ? nf1 : nf0).format(v), u[i] + (perSec ? "/s" : "")];
  }
  function bytes(v, perSec) {
    const [n, u] = bytesParts(v, perSec);
    return u ? n + " " + u : n;
  }
  function duration(s) {
    if (!isNum(s)) return "—";
    const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60);
    return d ? `${d} j ${hh} h` : hh ? `${hh} h ${mm} min` : `${mm} min`;
  }
  function ago(iso) {
    if (!iso) return "jamais";
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return `il y a ${Math.round(s)} s`;
    if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
    if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
    return new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
  }
  const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "medium" }) : "—");

  function tempStatus(v) {
    if (!isNum(v)) return null;
    if (v >= 85) return ["crit", "Critique"];
    if (v >= 70) return ["warn", "Élevée"];
    return ["good", "Normale"];
  }
  function agentStatus(a) {
    if (a.revoked) return ["off", "Révoqué"];
    if (!a.last_seen) return ["off", "Jamais connecté"];
    const age = (Date.now() - new Date(a.last_seen).getTime()) / 1000;
    return age <= CFG.offlineAfterSeconds ? ["good", "En ligne"] : ["off", "Hors ligne"];
  }
  const statusEl = ([cls, label]) => h("span", { class: "status " + cls, text: label });

  // ============================================================ AUTHENTIFICATION
  const authForms = ["#form-login", "#form-enroll", "#form-mfa", "#form-password"];
  let enrollFactorId = null;
  let me = null; // { user, profile }

  function showAuth(formSel, error) {
    stopPolling();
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
    if (error) return showAuth("#form-login", "Session invalide, reconnectez-vous.");
    if (aal.currentLevel !== "aal2") {
      if (aal.nextLevel === "aal2") return showAuth("#form-mfa");
      return startEnroll();
    }

    const { data: { user }, error: uErr } = await sb.auth.getUser();
    if (uErr || !user) return logout("Session expirée.");
    const { data: profile, error: pErr } = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
    if (pErr || !profile) return logout("Compte non autorisé.");
    if (profile.disabled) return logout("Compte désactivé.");
    me = { user, profile };
    if (profile.must_change_password) return showAuth("#form-password");
    startApp();
  }

  async function startEnroll() {
    showAuth("#form-enroll");
    $("#enroll-qr").removeAttribute("src");
    // Supprime d'éventuelles tentatives d'enrôlement non finalisées.
    const { data: list } = await sb.auth.mfa.listFactors();
    for (const f of list?.all || []) {
      if (f.status !== "verified") await sb.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "PC Monitor " + new Date().toISOString().slice(0, 10) });
    if (error) return showAuth("#form-login", "Impossible d'activer l'A2F : " + error.message);
    enrollFactorId = data.id;
    $("#enroll-qr").src = data.totp.qr_code;
    $("#enroll-secret").textContent = data.totp.secret;
  }

  $("#form-login").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f.querySelector("button[type=submit]"), async () => {
      const { error } = await sb.auth.signInWithPassword({
        email: f.email.value.trim(),
        password: f.password.value,
      });
      if (error) {
        const msg = /rate|too many/i.test(error.message) ? "Trop de tentatives, réessayez plus tard." : "Identifiants invalides ou compte désactivé.";
        return showAuth("#form-login", msg);
      }
      await resolveAuthState();
    });
  });

  $("#form-enroll").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const code = f.code.value.replace(/\s/g, "");
    if (!/^\d{6}$/.test(code)) return toast("Le code doit contenir 6 chiffres.", true);
    busy(f.querySelector("button[type=submit]"), async () => {
      const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: enrollFactorId, code });
      if (error) { f.code.value = ""; return toast("Code incorrect.", true); }
      enrollFactorId = null;
      $("#enroll-secret").textContent = "";
      await resolveAuthState();
    });
  });

  $("#form-mfa").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const code = f.code.value.replace(/\s/g, "");
    if (!/^\d{6}$/.test(code)) return toast("Le code doit contenir 6 chiffres.", true);
    busy(f.querySelector("button[type=submit]"), async () => {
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
    const f = e.currentTarget;
    const pw = f.password.value;
    if (pw !== f.confirm.value) return toast("Les mots de passe ne correspondent pas.", true);
    if (pw.length < 12 || !/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw) || !/[^A-Za-z0-9]/.test(pw))
      return toast("12 caractères minimum, avec majuscule, minuscule, chiffre et symbole.", true);
    busy(f.querySelector("button[type=submit]"), async () => {
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) return toast(error.message, true);
      const { error: rErr } = await sb.rpc("clear_must_change_password");
      if (rErr) return toast(errMsg(rErr), true);
      toast("Mot de passe mis à jour.");
      await resolveAuthState();
    });
  });

  async function logout(message) {
    stopPolling();
    me = null;
    try { await sb.auth.signOut(); } catch { /* ignore */ }
    sessionStorage.clear();
    history.replaceState(null, "", location.pathname);
    showAuth("#form-login", message);
  }
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-action=logout]")) logout();
  });

  // Déconnexion automatique après inactivité.
  let lastActivity = Date.now();
  for (const ev of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"])
    window.addEventListener(ev, () => (lastActivity = Date.now()), { passive: true });
  setInterval(() => {
    if (me && Date.now() - lastActivity > CFG.inactivityMinutes * 60e3) logout("Déconnecté après inactivité.");
  }, 15e3);

  sb.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT" && me) { me = null; showAuth("#form-login", "Session terminée."); }
  });

  // ============================================================ APPLICATION
  const isAdmin = () => me?.profile?.role === "admin";

  function startApp() {
    $("#view-auth").hidden = true;
    $("#view-app").hidden = false;
    $("#me-email").textContent = me.user.email;
    for (const e of $$(".admin-only")) e.hidden = !isAdmin();
    route();
  }

  // ------------------------------------------------------------ polling
  let pollTimers = [];
  function poll(fn, ms) {
    const run = async () => { if (!document.hidden) { try { await fn(); } catch (e) { console.warn(e); } } };
    run();
    pollTimers.push(setInterval(run, ms));
  }
  function stopPolling() { pollTimers.forEach(clearInterval); pollTimers = []; }

  // ------------------------------------------------------------ routeur
  window.addEventListener("hashchange", () => me && route());

  function route() {
    stopPolling();
    const hash = location.hash || "#/";
    const pages = ["#page-machines", "#page-machine", "#page-admin"];
    let page = "#page-machines", nav = "machines";
    const m = hash.match(/^#\/m\/([^/]+)$/);
    if (m && UUID_RE.test(m[1])) { page = "#page-machine"; nav = "machines"; }
    else if (hash === "#/admin" && isAdmin()) { page = "#page-admin"; nav = "admin"; }
    else if (hash !== "#/") { location.hash = "#/"; return; }

    for (const p of pages) $(p).hidden = p !== page;
    for (const a of $$("[data-nav]")) a.classList.toggle("active", a.dataset.nav === nav);

    if (page === "#page-machines") pageMachines();
    else if (page === "#page-machine") pageMachine(m[1]);
    else pageAdmin();
  }

  // ============================================================ PAGE : MACHINES
  function pageMachines() {
    poll(async () => {
      const { data, error } = await sb.from("agents")
        .select("id,name,revoked,last_seen,summary:last_data->summary,host:last_data->host")
        .order("name");
      if (error) throw error;
      const grid = $("#machines-grid");
      $("#machines-empty").hidden = data.length > 0;
      grid.replaceChildren(...data.map(machineCard));
      $("#machines-updated").textContent = "Mis à jour à " + new Date().toLocaleTimeString("fr-FR");
    }, 10e3);
  }

  function machineCard(a) {
    const s = a.summary || {}, host = a.host || {};
    const st = agentStatus(a);
    const kv = (k, v) => h("div", null, h("span", { class: "k", text: k }), h("span", { class: "v", text: v }));
    return h("a", { class: "card machine", href: "#/m/" + a.id },
      h("div", { class: "machine-head" },
        h("div", null,
          h("div", { class: "machine-name", text: a.name }),
          h("div", { class: "muted small", text: [host.name, host.os].filter(Boolean).join(" · ") || "—" })),
        statusEl(st)),
      h("div", { class: "kv" },
        kv("CPU", pct(s.cpu_load)),
        kv("Temp. CPU", temp(s.cpu_temp)),
        kv("Mémoire", pct(s.ram_pct)),
        kv("Temp. GPU", temp(s.gpu_temp))),
      h("div", { class: "muted small", text: st[1] === "En ligne" ? "Allumé depuis " + duration(host.uptime_s) : "Dernier contact : " + ago(a.last_seen) }));
  }

  // ============================================================ PAGE : DÉTAIL
  let rangeMinutes = 60;
  try { rangeMinutes = parseInt(localStorage.getItem("pcm-range"), 10) || 60; } catch { /* ignore */ }

  let currentCharts = [];
  const redrawCharts = () => currentCharts.forEach((c) => c.draw());
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redrawCharts);

  function pageMachine(id) {
    const charts = {
      cpu: new LineChart($("#chart-cpu"), { series: [{ key: "cpu_load", label: "CPU", color: "--series-1" }], yMax: 100, format: pct }),
      temp: new LineChart($("#chart-temp"), {
        series: [{ key: "cpu_temp", label: "CPU", color: "--series-1" }, { key: "gpu_temp", label: "GPU", color: "--series-2" }],
        format: temp,
      }),
      ram: new LineChart($("#chart-ram"), { series: [{ key: "ram_pct", label: "RAM", color: "--series-1" }], yMax: 100, format: pct }),
      gpu: new LineChart($("#chart-gpu"), { series: [{ key: "gpu_load", label: "GPU", color: "--series-1" }], yMax: 100, format: pct }),
      net: new LineChart($("#chart-net"), {
        series: [{ key: "net_down", label: "Réception", color: "--series-1" }, { key: "net_up", label: "Envoi", color: "--series-2" }],
        format: (v) => bytes(v, true),
      }),
    };
    currentCharts = Object.values(charts);
    $("#m-name").textContent = "Chargement…";
    $("#m-sub").textContent = "";
    $("#m-tiles").replaceChildren();
    $("#m-disks").replaceChildren();
    $("#m-procs").replaceChildren();
    $("#m-sensors").replaceChildren();
    let lastData = null;

    const loadHistory = async () => {
      const { data, error } = await sb.rpc("get_history", { p_agent: id, p_minutes: rangeMinutes });
      if (error) throw error;
      const rows = data.map((r) => ({ ...r, ts: new Date(r.ts) }));
      for (const c of Object.values(charts)) c.setData(rows);
    };

    for (const b of $$("[data-range]")) {
      b.classList.toggle("active", +b.dataset.range === rangeMinutes);
      b.onclick = () => {
        rangeMinutes = +b.dataset.range;
        try { localStorage.setItem("pcm-range", String(rangeMinutes)); } catch { /* ignore */ }
        for (const x of $$("[data-range]")) x.classList.toggle("active", x === b);
        loadHistory().catch((e) => toast(errMsg(e), true));
      };
    }

    $("#sensor-filter").value = "";
    $("#sensor-filter").oninput = () => lastData && renderSensors(lastData);

    poll(async () => {
      const { data: a, error } = await sb.from("agents").select("id,name,revoked,last_seen,last_ip,last_data").eq("id", id).maybeSingle();
      if (error) throw error;
      if (!a) { toast("Machine introuvable ou accès refusé.", true); location.hash = "#/"; return; }
      lastData = a.last_data || {};
      renderMachine(a);
    }, 5e3);
    poll(loadHistory, 30e3);
  }

  function renderMachine(a) {
    const d = a.last_data || {}, s = d.summary || {}, host = d.host || {}, mem = d.memory || {};
    $("#m-name").replaceChildren(document.createTextNode(a.name + " "), statusEl(agentStatus(a)));
    $("#m-sub").textContent = [host.name, host.os, host.logical_cores && host.logical_cores + " threads",
      host.uptime_s != null && "allumé depuis " + duration(host.uptime_s), "contact " + ago(a.last_seen)].filter(Boolean).join(" · ");

    const tile = (k, v, unit, extra) => h("div", { class: "card tile" },
      h("span", { class: "k", text: k }),
      h("span", { class: "v" }, v, unit ? h("small", { text: unit }) : null),
      h("div", { class: "s" }, extra || null));
    const meter = (v) => {
      const lvl = v >= 90 ? " crit" : v >= 75 ? " warn" : "";
      return h("div", { class: "meter" + lvl }, h("span", { style: { width: Math.max(0, Math.min(100, v || 0)) + "%" } }));
    };
    const num = (v, digits = 0) => (isNum(v) ? new Intl.NumberFormat("fr-FR", { maximumFractionDigits: digits }).format(v) : "—");
    const ts = (v) => { const x = tempStatus(v); return x ? statusEl(x) : null; };

    const ramUsed = isNum(mem.total) && isNum(mem.available) ? mem.total - mem.available : null;
    $("#m-tiles").replaceChildren(
      tile("Charge CPU", num(s.cpu_load), "%", meter(s.cpu_load)),
      tile("Temp. CPU", num(s.cpu_temp), "°C", ts(s.cpu_temp)),
      tile("Puissance CPU", num(s.cpu_power, 1), "W"),
      tile("Mémoire", num(s.ram_pct), "%", h("div", null, meter(s.ram_pct),
        h("div", { class: "muted small", text: ramUsed != null ? `${bytes(ramUsed)} / ${bytes(mem.total)}` : "" }))),
      tile("Charge GPU", num(s.gpu_load), "%", meter(s.gpu_load)),
      tile("Temp. GPU", num(s.gpu_temp), "°C", ts(s.gpu_temp)),
      tile("Réception", ...bytesParts(s.net_down, true)),
      tile("Envoi", ...bytesParts(s.net_up, true)),
    );

    // Disques
    const disks = Array.isArray(d.disks) ? d.disks : [];
    $("#m-disks").replaceChildren(...(disks.length ? disks.map((x) => {
      const used = x.total - x.free, p = x.total ? (used / x.total) * 100 : 0;
      return h("div", { class: "disk" },
        h("div", { class: "disk-row" },
          h("strong", { text: `${x.name} ${x.label ? "(" + x.label + ")" : ""}` }),
          h("span", { class: "muted", text: `${bytes(used)} / ${bytes(x.total)} · ${nf0.format(p)} %` })),
        meter(p));
    }) : [h("p", { class: "muted", text: "Aucune donnée." })]));

    // Processus
    const procs = Array.isArray(d.processes) ? d.processes : [];
    $("#m-procs").replaceChildren(procs.length
      ? h("table", null,
          h("thead", null, h("tr", null, h("th", { text: "Processus" }), h("th", { text: "CPU", class: "num" }), h("th", { text: "Mémoire", class: "num" }))),
          h("tbody", null, procs.map((p) => h("tr", null,
            h("td", { text: p.name + (p.count > 1 ? ` (×${p.count})` : "") }),
            h("td", { class: "num", text: pct(p.cpu) }),
            h("td", { class: "num", text: bytes(p.mem) })))))
      : h("p", { class: "muted", text: "Désactivé ou aucune donnée." }));

    renderSensors(d);
  }

  const SENSOR_UNITS = {
    Temperature: (v) => nf1.format(v) + " °C", Load: (v) => nf1.format(v) + " %", Control: (v) => nf1.format(v) + " %",
    Level: (v) => nf1.format(v) + " %", Humidity: (v) => nf1.format(v) + " %", Clock: (v) => nf0.format(v) + " MHz",
    Voltage: (v) => v.toFixed(3) + " V", Current: (v) => nf1.format(v) + " A", Power: (v) => nf1.format(v) + " W",
    Fan: (v) => nf0.format(v) + " tr/min", Flow: (v) => nf1.format(v) + " L/h", Data: (v) => nf1.format(v) + " Go",
    SmallData: (v) => nf0.format(v) + " Mo", Throughput: (v) => bytes(v, true), Frequency: (v) => nf0.format(v) + " Hz",
    Energy: (v) => nf0.format(v) + " mWh", Noise: (v) => nf1.format(v) + " dBA", TimeSpan: (v) => duration(v),
  };

  function renderSensors(d) {
    const q = $("#sensor-filter").value.trim().toLowerCase();
    const hw = Array.isArray(d.hardware) ? d.hardware : [];
    const blocks = [];
    for (const x of hw) {
      const sensors = (x.sensors || []).filter((s) => !q || `${x.name} ${s.n} ${s.t}`.toLowerCase().includes(q));
      if (!sensors.length) continue;
      blocks.push(h("div", { class: "hw" },
        h("h3", null, x.name, h("span", { class: "muted small", text: x.type })),
        h("div", { class: "sensors" }, sensors.map((s) => h("div", { class: "sensor" },
          h("span", { text: `${s.n}`, title: s.t }),
          h("span", { class: "v", text: isNum(s.v) ? (SENSOR_UNITS[s.t] || nf1.format)(s.v) : "—" }))))));
    }
    $("#m-sensors").replaceChildren(...(blocks.length ? blocks : [h("p", { class: "muted", text: q ? "Aucun capteur ne correspond." : "Aucune donnée." })]));
  }

  // ============================================================ PAGE : ADMIN
  let adminTab = "users";
  let usersCache = [];
  let agentsCache = [];

  async function adminApi(action, payload = {}) {
    const { data, error } = await sb.functions.invoke("admin-users", { body: { action, ...payload } });
    if (error) {
      let msg = error.message;
      try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
      throw new Error(msg);
    }
    return data;
  }

  async function rpc(name, args) {
    const { data, error } = await sb.rpc(name, args);
    if (error) throw error;
    return data;
  }

  for (const b of $$("[data-admin-tab]")) {
    b.addEventListener("click", () => { adminTab = b.dataset.adminTab; pageAdmin(); });
  }

  function pageAdmin() {
    stopPolling();
    for (const b of $$("[data-admin-tab]")) b.classList.toggle("active", b.dataset.adminTab === adminTab);
    $("#admin-users").hidden = adminTab !== "users";
    $("#admin-agents").hidden = adminTab !== "agents";
    $("#admin-audit").hidden = adminTab !== "audit";
    const load = { users: loadUsers, agents: loadAgents, audit: loadAudit }[adminTab];
    load().catch((e) => toast(errMsg(e), true));
    if (adminTab === "agents") poll(loadAgents, 15e3);
  }

  async function fetchAgents() {
    const { data, error } = await sb.from("agents")
      .select("id,name,revoked,last_seen,last_ip,created_at,ver:last_data->>agent_version").order("name");
    if (error) throw error;
    agentsCache = data;
    return data;
  }

  // ---------------- utilisateurs
  async function loadUsers() {
    const [res] = await Promise.all([adminApi("list"), fetchAgents()]);
    usersCache = res.users;
    const self = res.self;
    const tbody = $("#users-table tbody");
    tbody.replaceChildren(...res.users.sort((a, b) => a.email.localeCompare(b.email)).map((u) => {
      const isSelf = u.id === self;
      const roleSel = h("select", {
        disabled: isSelf, attrs: { "aria-label": "Rôle de " + u.email },
        on: { change: (e) => busy(e.target, async () => { await rpc("admin_set_role", { p_user: u.id, p_role: e.target.value }); toast("Rôle mis à jour."); }) },
      }, h("option", { value: "viewer", text: "Lecteur", selected: u.role === "viewer" }), h("option", { value: "admin", text: "Admin", selected: u.role === "admin" }));

      const status = u.disabled || u.banned ? ["crit", "Désactivé"] : u.must_change_password ? ["warn", "Mot de passe provisoire"] : ["good", "Actif"];
      const btn = (text, fn, cls = "") => h("button", { type: "button", class: "btn small " + cls, text, disabled: isSelf, on: { click: (e) => busy(e.currentTarget, fn) } });

      return h("tr", null,
        h("td", null, u.email, isSelf ? h("span", { class: "badge", text: "vous", style: { marginLeft: "6px" } }) : null),
        h("td", null, roleSel),
        h("td", null, statusEl(u.mfa_factors > 0 ? ["good", "Activée"] : ["warn", "À configurer"])),
        h("td", { text: u.last_sign_in_at ? ago(u.last_sign_in_at) : "jamais" }),
        h("td", null, statusEl(status)),
        h("td", null, u.role === "admin" ? h("span", { class: "muted", text: "toutes" }) :
          h("button", { type: "button", class: "btn small", text: `${u.agents.length} machine(s)…`, on: { click: () => editAccess(u) } })),
        h("td", null, h("div", { class: "actions" },
          btn("Réinit. mot de passe", async () => {
            if (!confirm(`Générer un nouveau mot de passe provisoire pour ${u.email} ?`)) return;
            const r = await adminApi("reset_password", { user_id: u.id });
            await showDialog("Mot de passe provisoire", h("p", { text: `Transmettez ce mot de passe à ${u.email} par un canal sûr. Il ne sera plus affiché.` }), secretBox(r.temp_password));
            loadUsers();
          }),
          btn("Réinit. A2F", async () => {
            if (!confirm(`Supprimer l'A2F de ${u.email} ? Il devra la reconfigurer à sa prochaine connexion.`)) return;
            await adminApi("reset_mfa", { user_id: u.id });
            toast("A2F réinitialisée."); loadUsers();
          }),
          btn(u.disabled ? "Réactiver" : "Désactiver", async () => {
            if (!u.disabled && !confirm(`Désactiver ${u.email} ? L'accès est coupé immédiatement.`)) return;
            await adminApi("set_disabled", { user_id: u.id, disabled: !u.disabled });
            toast("Statut mis à jour."); loadUsers();
          }),
          btn("Supprimer", async () => {
            if (prompt(`Pour supprimer définitivement ce compte, tapez son e-mail :\n${u.email}`) !== u.email) return;
            await adminApi("delete", { user_id: u.id });
            toast("Utilisateur supprimé."); loadUsers();
          }, "danger"))));
    }));
  }

  async function editAccess(u) {
    const granted = new Set(u.agents);
    const list = h("div", { class: "checklist" }, agentsCache.length ? agentsCache.map((a) => {
      const cb = h("input", {
        type: "checkbox", checked: granted.has(a.id),
        on: { change: (e) => busy(null, async () => {
          try { await rpc("admin_set_access", { p_user: u.id, p_agent: a.id, p_grant: e.target.checked }); }
          catch (err) { e.target.checked = !e.target.checked; throw err; }
        }) },
      });
      return h("label", null, cb, a.name);
    }) : h("p", { class: "muted", text: "Aucune machine. Créez d'abord un agent." }));
    await showDialog(`Machines visibles par ${u.email}`, list);
    loadUsers();
  }

  $("#form-new-user").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f.querySelector("button[type=submit]"), async () => {
      const email = f.email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast("E-mail invalide.", true);
      const r = await adminApi("create", { email, role: f.role.value });
      f.reset();
      await showDialog("Utilisateur créé",
        h("p", { text: `Compte : ${r.email}` }),
        h("p", { text: "Mot de passe provisoire (affiché une seule fois) :" }),
        secretBox(r.temp_password),
        h("div", { class: "warnbox", text: "Transmettez-le par un canal sûr. À sa première connexion, l'utilisateur devra configurer l'A2F puis choisir un nouveau mot de passe." }));
      loadUsers();
    });
  });

  // ---------------- agents
  async function loadAgents() {
    const agents = await fetchAgents();
    const tbody = $("#agents-table tbody");
    tbody.replaceChildren(...agents.map((a) => {
      const btn = (text, fn, cls = "") => h("button", { type: "button", class: "btn small " + cls, text, on: { click: (e) => busy(e.currentTarget, fn) } });
      return h("tr", null,
        h("td", null, h("a", { href: "#/m/" + a.id, text: a.name })),
        h("td", null, statusEl(agentStatus(a))),
        h("td", { text: ago(a.last_seen) }),
        h("td", { class: "mono", text: a.last_ip || "—" }),
        h("td", { text: a.ver || "—" }),
        h("td", null, h("div", { class: "actions" },
          btn("Renommer", async () => {
            const name = prompt("Nouveau nom :", a.name);
            if (!name || name.trim() === a.name) return;
            await rpc("admin_rename_agent", { p_agent: a.id, p_name: name.trim() });
            loadAgents();
          }),
          btn("Nouveau token", async () => {
            if (!confirm(`Générer un nouveau token pour « ${a.name} » ? L'ancien cessera immédiatement de fonctionner.`)) return;
            const r = await rpc("admin_rotate_agent_token", { p_agent: a.id });
            await tokenDialog(a.name, r.token);
          }),
          btn(a.revoked ? "Réactiver" : "Révoquer", async () => {
            await rpc("admin_set_agent_revoked", { p_agent: a.id, p_revoked: !a.revoked });
            loadAgents();
          }),
          btn("Supprimer", async () => {
            if (!confirm(`Supprimer « ${a.name} » et tout son historique ?`)) return;
            await rpc("admin_delete_agent", { p_agent: a.id });
            loadAgents();
          }, "danger"))));
    }));
  }

  function tokenDialog(name, token) {
    const cmd = `PcMonitorAgent.exe setup --url ${CFG.supabaseUrl} --key ${CFG.supabaseKey} --token ${token}`;
    return showDialog(`Token de « ${name} »`,
      h("div", { class: "warnbox", text: "Ce token n'est affiché qu'une seule fois et n'est stocké que sous forme de hash. Ne le partagez pas." }),
      secretBox(token),
      h("p", { class: "small", text: "Sur le PC, lancez PcMonitorAgent.exe (double-clic) et collez l'URL, la clé publique et ce token. Ou en ligne de commande (PowerShell administrateur) :" }),
      secretBox(cmd),
      h("p", { class: "small muted", text: "puis : PcMonitorAgent.exe install" }),
      h("p", { class: "small muted", text: `URL : ${CFG.supabaseUrl}` }));
  }

  $("#form-new-agent").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f.querySelector("button[type=submit]"), async () => {
      const name = f.name.value.trim();
      if (!name) return toast("Nom requis.", true);
      const r = await rpc("admin_create_agent", { p_name: name });
      f.reset();
      await tokenDialog(name, r.token);
      loadAgents();
    });
  });

  // ---------------- audit
  const AUDIT_LABELS = {
    "agent.create": "Agent créé", "agent.rotate_token": "Token régénéré", "agent.revoke": "Agent révoqué",
    "agent.unrevoke": "Agent réactivé", "agent.rename": "Agent renommé", "agent.delete": "Agent supprimé",
    "user.create": "Utilisateur créé", "user.set_role": "Rôle modifié", "user.reset_password": "Mot de passe réinitialisé",
    "user.reset_mfa": "A2F réinitialisée", "user.disable": "Utilisateur désactivé", "user.enable": "Utilisateur réactivé",
    "user.delete": "Utilisateur supprimé", "user.password_changed": "Mot de passe changé",
    "access.grant": "Accès accordé", "access.revoke": "Accès retiré",
  };

  async function loadAudit() {
    if (!usersCache.length) { try { usersCache = (await adminApi("list")).users; } catch { /* ignore */ } }
    if (!agentsCache.length) await fetchAgents();
    const users = new Map(usersCache.map((u) => [u.id, u.email]));
    const agents = new Map(agentsCache.map((a) => [a.id, a.name]));
    const { data, error } = await sb.from("audit_log").select("*").order("ts", { ascending: false }).limit(300);
    if (error) throw error;
    $("#audit-table tbody").replaceChildren(...data.map((r) => {
      const det = { ...(r.details || {}) };
      if (det.user_id) { det.utilisateur = users.get(det.user_id) || det.user_id; delete det.user_id; }
      if (det.agent_id) { det.machine = agents.get(det.agent_id) || det.agent_id; delete det.agent_id; }
      return h("tr", null,
        h("td", { text: dateTime(r.ts) }),
        h("td", { text: users.get(r.actor) || r.actor || "—" }),
        h("td", { text: AUDIT_LABELS[r.action] || r.action }),
        h("td", { class: "small", text: Object.entries(det).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ") }));
    }));
  }

  // ============================================================ thème
  (function theme() {
    let t = null;
    try { t = localStorage.getItem("pcm-theme"); } catch { /* ignore */ }
    if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
    $("#theme-toggle").addEventListener("click", () => {
      const cur = document.documentElement.dataset.theme ||
        (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
      const next = cur === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("pcm-theme", next); } catch { /* ignore */ }
      redrawCharts();
    });
  })();

  // ============================================================ démarrage
  document.body.classList.remove("booting");
  if (!CFG || /VOTRE-PROJET/.test(CFG.supabaseUrl)) {
    showAuth("#form-login", "Panneau non configuré : renseignez web/js/config.js (URL et clé publique Supabase).");
  } else {
    resolveAuthState().catch((e) => showAuth("#form-login", errMsg(e)));
  }
})();
