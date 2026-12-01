/* Administration : utilisateurs, agents, Discord, journal d'audit. */
import { h, put, icon, cardHead, tabs, busy, toast, dialog, confirmDialog, secretBox, statusEl, agentStatus, ago, dateTime } from "../ui.js";
import { sb, q, rpc, adminApi, CFG } from "../supa.js";

let tab = "users";
let usersCache = [], agentsCache = [];

export async function render(ctx) {
  const body = h("div", { class: "stack", style: { gap: "18px" } });
  put(ctx.root, 
    h("div", { class: "page-head" }, h("div", { class: "titles" },
      h("h1", null, "Utilisateurs ", h("span", { class: "grad-text", text: "& agents" })),
      h("p", { class: "muted", text: "Toutes les actions sont vérifiées côté serveur (rôle admin + A2F) et journalisées." }))),
    tabs([
      { id: "users", label: "Utilisateurs", icon: "user" }, { id: "agents", label: "Agents", icon: "cpu" },
      { id: "discord", label: "Discord", icon: "discord" }, { id: "push", label: "Notifications", icon: "bell" },
      { id: "audit", label: "Journal d'audit", icon: "list" },
    ], tab, (t) => { tab = t; show(); }),
    body);

  async function show() {
    body.replaceChildren(h("div", { class: "card skel", style: { height: "200px" } }));
    try {
      if (tab === "users") await users(body);
      else if (tab === "agents") await agents(body);
      else if (tab === "discord") await discord(body);
      else if (tab === "push") await pushAdmin(body);
      else await audit(body);
    } catch (e) { body.replaceChildren(h("div", { class: "card empty", text: e.message })); }
  }
  await show();
}

async function fetchAgents() {
  agentsCache = await q(sb.from("agents").select("id,name,owner_id,revoked,last_seen,last_ip,created_at,ver:last_data->>agent_version,remote:inventory->remote_actions").order("name"));
  return agentsCache;
}

// ------------------------------------------------------------------ utilisateurs
async function users(body) {
  const [res] = await Promise.all([adminApi("list"), fetchAgents()]);
  usersCache = res.users;
  const email = h("input", { type: "email", placeholder: "prenom@exemple.fr" });
  const role = h("select", null, h("option", { value: "viewer", text: "Lecteur" }), h("option", { value: "admin", text: "Administrateur" }));
  const create = h("button", { type: "button", class: "btn primary" }, icon("user"), "Créer");
  create.addEventListener("click", () => busy(create, async () => {
    const e = email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return toast("E-mail invalide.", true);
    const r = await adminApi("create", { email: e, role: role.value });
    await dialog("Utilisateur créé", [h("p", { text: `Compte : ${r.email}` }), h("p", { class: "muted", text: "Mot de passe provisoire (affiché une seule fois) :" }), secretBox(r.temp_password),
      h("div", { class: "callout" }, icon("info"), h("span", { text: "Transmets-le par un canal sûr. À sa première connexion, l'utilisateur configure l'A2F puis choisit son propre mot de passe." }))]);
    users(body);
  }));

  const rows = res.users.sort((a, b) => a.email.localeCompare(b.email)).map((u) => {
    const self = u.id === res.self;
    const roleSel = h("select", { disabled: self }, h("option", { value: "viewer", text: "Lecteur", selected: u.role === "viewer" }), h("option", { value: "admin", text: "Admin", selected: u.role === "admin" }));
    roleSel.addEventListener("change", () => busy(roleSel, async () => { await rpc("admin_set_role", { p_user: u.id, p_role: roleSel.value }); toast("Rôle mis à jour."); }));
    const st = u.disabled || u.banned ? ["crit", "Désactivé"] : u.must_change_password ? ["warn", "Mot de passe provisoire"] : ["good", "Actif"];
    const act = (label, fn, cls = "") => { const b = h("button", { type: "button", class: "btn sm " + cls, text: label, disabled: self }); b.addEventListener("click", () => busy(b, fn)); return b; };
    return h("tr", null,
      h("td", null, h("strong", { text: u.email }), self ? h("span", { class: "badge brand", style: { marginLeft: "8px" }, text: "vous" }) : null),
      h("td", null, roleSel),
      h("td", null, statusEl(u.mfa_factors > 0 ? ["good", "Activée"] : ["warn", "À configurer"])),
      h("td", { class: "muted", text: u.last_sign_in_at ? ago(u.last_sign_in_at) : "jamais" }),
      h("td", null, statusEl(st)),
      h("td", null, u.role === "admin" ? h("span", { class: "muted", text: "toutes" })
        : (() => { const b = h("button", { type: "button", class: "btn sm", text: `${u.agents.length} machine(s)…` }); b.addEventListener("click", () => access(u, body)); return b; })()),
      h("td", null, h("div", { class: "actions" },
        act("Mot de passe", async () => {
          if (!(await confirmDialog("Réinitialiser le mot de passe", `Générer un mot de passe provisoire pour ${u.email} ?`))) return;
          const r = await adminApi("reset_password", { user_id: u.id });
          await dialog("Mot de passe provisoire", [h("p", { class: "muted", text: `À transmettre à ${u.email} par un canal sûr. Il ne sera plus affiché.` }), secretBox(r.temp_password)]);
          users(body);
        }),
        act("Réinit. A2F", async () => {
          if (!(await confirmDialog("Réinitialiser l'A2F", `${u.email} devra reconfigurer son application d'authentification à la prochaine connexion.`))) return;
          await adminApi("reset_mfa", { user_id: u.id }); toast("A2F réinitialisée."); users(body);
        }),
        act(u.disabled ? "Réactiver" : "Désactiver", async () => {
          if (!u.disabled && !(await confirmDialog("Désactiver le compte", `L'accès de ${u.email} est coupé immédiatement.`, "Désactiver", true))) return;
          await adminApi("set_disabled", { user_id: u.id, disabled: !u.disabled }); toast("Statut mis à jour."); users(body);
        }),
        act("Supprimer", async () => {
          const input = h("input", { placeholder: u.email });
          const r = await dialog("Supprimer définitivement", [h("p", { class: "muted", text: "Pour confirmer, tape l'e-mail du compte :" }), input],
            [{ label: "Annuler", value: "cancel", cls: "ghost" }, { label: "Supprimer", value: "ok", cls: "danger" }]);
          if (r !== "ok") return;
          if (input.value.trim() !== u.email) return toast("L'e-mail ne correspond pas.", true);
          await adminApi("delete", { user_id: u.id }); toast("Utilisateur supprimé."); users(body);
        }, "danger"))));
  });

  body.replaceChildren(
    h("div", { class: "card" }, cardHead("Créer un utilisateur", "user"),
      h("div", { class: "row", style: { alignItems: "flex-end" } }, h("label", { style: { flex: "2 1 240px" } }, "E-mail", email), h("label", { style: { flex: "1 1 160px" } }, "Rôle", role), create)),
    h("div", { class: "card" }, h("div", { class: "table-wrap" }, h("table", null,
      h("thead", null, h("tr", null, ["E-mail", "Rôle", "A2F", "Dernière connexion", "Statut", "Machines", ""].map((t) => h("th", { text: t })))),
      h("tbody", null, rows)))));
}

async function access(u, body) {
  const granted = new Set(u.agents);
  const list = h("div", { class: "checklist" }, agentsCache.length ? agentsCache.map((a) => {
    const cb = h("input", { type: "checkbox", checked: granted.has(a.id) });
    cb.addEventListener("change", () => busy(null, async () => {
      try { await rpc("admin_set_access", { p_user: u.id, p_agent: a.id, p_grant: cb.checked }); }
      catch (err) { cb.checked = !cb.checked; throw err; }
    }));
    return h("label", { class: "check" }, cb, a.name);
  }) : h("p", { class: "muted", text: "Aucune machine : crée d'abord un agent." }));
  await dialog(`Machines visibles par ${u.email}`, list);
  users(body);
}

// ------------------------------------------------------------------ agents
function tokenDialog(name, token) {
  const cmd = `PcMonitorAgent.exe setup --url ${CFG.supabaseUrl} --key ${CFG.supabaseKey} --token ${token}`;
  return dialog(`Token de « ${name} »`, [
    h("div", { class: "callout warn" }, icon("shield"), h("span", { text: "Affiché une seule fois, stocké uniquement sous forme de hash. Ne le partage pas." })),
    secretBox(token),
    h("p", { class: "small muted", text: "Sur le PC : double-clique sur PcMonitorAgent.exe et colle l'URL, la clé publique et ce token. Ou dans un terminal administrateur :" }),
    secretBox(cmd + " --allow-remote"),
    h("p", { class: "small muted", text: "puis : PcMonitorAgent.exe install — retire --allow-remote si tu ne veux aucune action à distance sur ce PC." }),
  ]);
}

async function agents(body) {
  const list = await fetchAgents();
  if (!usersCache.length) { try { usersCache = (await adminApi("list")).users; } catch { /* ignore */ } }
  const name = h("input", { placeholder: "ex. PC de Léo", maxLength: 64 });
  const create = h("button", { type: "button", class: "btn primary" }, icon("sparkles"), "Générer un token");
  create.addEventListener("click", () => busy(create, async () => {
    const n = name.value.trim();
    if (!n) return toast("Nom requis.", true);
    const r = await rpc("admin_create_agent", { p_name: n });
    await tokenDialog(n, r.token);
    agents(body);
  }));
  const rows = list.map((a) => {
    const act = (label, fn, cls = "") => { const b = h("button", { type: "button", class: "btn sm " + cls, text: label }); b.addEventListener("click", () => busy(b, fn)); return b; };
    return h("tr", null,
      h("td", null, h("a", { href: "#/m/" + a.id, text: a.name })),
      h("td", null, statusEl(agentStatus(a, CFG.offlineAfterSeconds))),
      h("td", { class: "muted", text: ago(a.last_seen) }),
      h("td", { class: "mono small", text: a.last_ip || "—" }),
      h("td", { text: a.ver || "—" }),
      h("td", null, (() => {
        const sel = h("select", null, h("option", { value: "", text: "—" }), usersCache.map((u) => h("option", { value: u.id, text: u.email, selected: u.id === a.owner_id })));
        sel.addEventListener("change", () => busy(sel, async () => { await rpc("admin_set_owner", { p_agent: a.id, p_user: sel.value || null }); toast("Propriétaire mis à jour."); }));
        return sel;
      })()),
      h("td", null, a.remote == null ? h("span", { class: "muted", text: "—" }) : h("span", { class: "badge " + (a.remote ? "brand" : ""), text: a.remote ? "autorisées" : "refusées" })),
      h("td", null, h("div", { class: "actions" },
        act("Renommer", async () => {
          const input = h("input", { value: a.name, maxLength: 64 });
          if ((await dialog("Renommer", input, [{ label: "Annuler", value: "c", cls: "ghost" }, { label: "Renommer", value: "ok", cls: "primary" }])) !== "ok") return;
          if (input.value.trim() && input.value.trim() !== a.name) { await rpc("admin_rename_agent", { p_agent: a.id, p_name: input.value.trim() }); agents(body); }
        }),
        act("Nouveau token", async () => {
          if (!(await confirmDialog("Nouveau token", `L'ancien token de « ${a.name} » cessera immédiatement de fonctionner.`, "Générer"))) return;
          const r = await rpc("admin_rotate_agent_token", { p_agent: a.id });
          await tokenDialog(a.name, r.token);
        }),
        act(a.revoked ? "Réactiver" : "Révoquer", async () => { await rpc("admin_set_agent_revoked", { p_agent: a.id, p_revoked: !a.revoked }); agents(body); }),
        act("Supprimer", async () => {
          if (!(await confirmDialog("Supprimer la machine", `« ${a.name} » et tout son historique (sessions, alertes…) seront supprimés.`, "Supprimer", true))) return;
          await rpc("admin_delete_agent", { p_agent: a.id }); agents(body);
        }, "danger"))));
  });
  body.replaceChildren(
    h("div", { class: "card" }, cardHead("Ajouter une machine", "cpu"),
      h("div", { class: "row", style: { alignItems: "flex-end" } }, h("label", { style: { flex: "1 1 260px" } }, "Nom", name), create)),
    h("div", { class: "card" }, h("div", { class: "table-wrap" }, h("table", null,
      h("thead", null, h("tr", null, ["Nom", "Statut", "Dernier contact", "IP", "Version", "Propriétaire", "Actions à distance", ""].map((t) => h("th", { text: t })))),
      h("tbody", null, rows)))));
}

// ------------------------------------------------------------------ Discord
const DISCORD_KINDS = [
  ["temp_critical", "Température critique"], ["crash", "Plantage (BSOD, arrêt brutal, pilote GPU)"], ["offline", "PC injoignable"],
  ["download_complete", "Téléchargement Steam terminé"], ["network_degraded", "Connexion dégradée en jeu"], ["throttling", "Throttling en jeu"],
  ["bandwidth_hog", "Appli qui consomme la connexion en jeu"], ["disk_space", "Disque presque plein"], ["back_online", "PC de nouveau en ligne"], ["game_mode", "Mode jeu activé"],
  ["lfg", "« Qui est chaud pour une game ? »"], ["recap", "Récap du dimanche"], ["driver_update", "Pilote installé"],
];

async function discord(body) {
  const s = await rpc("admin_get_settings");
  const url = h("input", { type: "password", placeholder: s.discord_webhook_set ? `Webhook configuré (${s.discord_webhook_hint}) — colle une nouvelle URL pour le remplacer` : "https://discord.com/api/webhooks/…", autocomplete: "off" });
  const save = h("button", { type: "button", class: "btn primary" }, icon("check"), "Enregistrer");
  const clear = h("button", { type: "button", class: "btn danger", disabled: !s.discord_webhook_set }, icon("trash"), "Retirer");
  const test = h("button", { type: "button", class: "btn", disabled: !s.discord_webhook_set }, icon("discord"), "Envoyer un test");
  save.addEventListener("click", () => busy(save, async () => { await rpc("admin_set_setting", { p_key: "discord_webhook", p_value: url.value.trim() }); toast("Webhook enregistré."); discord(body); }));
  clear.addEventListener("click", () => busy(clear, async () => { await rpc("admin_set_setting", { p_key: "discord_webhook", p_value: "" }); toast("Webhook retiré."); discord(body); }));
  test.addEventListener("click", () => busy(test, async () => { await rpc("admin_test_discord"); toast("Message de test envoyé : vérifie ton salon Discord."); }));

  const enabled = new Set(Array.isArray(s.discord_kinds) ? s.discord_kinds : DISCORD_KINDS.map(([k]) => k).filter((k) => !["back_online", "game_mode"].includes(k)));
  const boxes = DISCORD_KINDS.map(([k, label]) => { const cb = h("input", { type: "checkbox", checked: enabled.has(k), value: k }); return [cb, h("label", { class: "check" }, cb, label)]; });
  const saveKinds = h("button", { type: "button", class: "btn" }, icon("check"), "Enregistrer les types");
  saveKinds.addEventListener("click", () => busy(saveKinds, async () => {
    await rpc("admin_set_setting", { p_key: "discord_kinds", p_value: boxes.filter(([cb]) => cb.checked).map(([cb]) => cb.value) });
    toast("Types d'alertes enregistrés.");
  }));

  body.replaceChildren(
    h("div", { class: "card" }, cardHead("Webhook Discord", "discord", s.discord_webhook_set ? h("span", { class: "badge good", text: "configuré" }) : h("span", { class: "badge", text: "non configuré" })),
      h("div", { class: "stack" },
        h("p", { class: "muted small", text: "Dans Discord : Paramètres du salon → Intégrations → Webhooks → Nouveau webhook → Copier l'URL. L'URL est stockée côté serveur et n'est plus jamais réaffichée ; les notifications partent de Supabase, pas des PC." }),
        url, h("div", { class: "row" }, save, test, h("span", { class: "spacer" }), clear))),
    h("div", { class: "card" }, cardHead("Récap & badges", "sparkles"),
      h("p", { class: "muted small", text: "Le récap est publié automatiquement chaque dimanche à 19 h UTC dans le chat (et sur Discord) ; les badges sont recalculés toutes les 15 min. Tu peux forcer les deux maintenant." }),
      (() => { const b = h("button", { type: "button", class: "btn" }, icon("sparkles"), "Publier le récap maintenant"); b.addEventListener("click", () => busy(b, async () => { await rpc("admin_run_recap"); toast("Récap publié dans le chat."); })); return b; })()),
    h("div", { class: "card" }, cardHead("Quelles alertes envoyer ?", "bell"),
      h("div", { class: "grid g2", style: { gap: "10px" } }, boxes.map(([, l]) => l)),
      h("div", { class: "row", style: { marginTop: "14px" } }, saveKinds)));
}

// ------------------------------------------------------------------ notifications push
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function pushAdmin(body) {
  const st = await rpc("admin_push_status");
  const fnUrl = `${CFG.supabaseUrl.replace(/\/$/, "")}/functions/v1/push`;
  const keyOk = typeof CFG.vapidPublicKey === "string" && /^[A-Za-z0-9_-]{86,88}$/.test(CFG.vapidPublicKey);
  const keysHost = h("div", { class: "stack" });

  const gen = h("button", { type: "button", class: "btn" + (keyOk ? "" : " primary") }, icon("shield"), keyOk ? "Générer de nouvelles clés" : "Générer les clés");
  gen.addEventListener("click", () => busy(gen, async () => {
    if (keyOk && !(await confirmDialog("Nouvelles clés", "Tous les appareils déjà abonnés devront réactiver les notifications. Continuer ?", "Générer", true))) return;
    // Générées dans CE navigateur : la clé privée n'est envoyée nulle part.
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
    const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
    const pub = new Uint8Array([4, ...unb64u(jwk.x), ...unb64u(jwk.y)]);
    keysHost.replaceChildren(
      h("div", { class: "callout warn" }, icon("shield"), h("span", { text: "La clé privée n'est affichée qu'ici et maintenant : copie-la directement dans Supabase, ne la mets JAMAIS dans config.js ni dans le dépôt." })),
      h("p", { class: "small", text: "1. Clé publique → web/js/config.js (vapidPublicKey) ET secret Supabase VAPID_PUBLIC_KEY :" }), secretBox(b64u(pub)),
      h("p", { class: "small", text: "2. Clé privée → secret Supabase VAPID_PRIVATE_KEY uniquement :" }), secretBox(jwk.d));
  }));

  const activate = h("button", { type: "button", class: "btn primary" }, icon("check"), st.configured ? "Réactiver l'envoi" : "Activer l'envoi");
  activate.addEventListener("click", () => busy(activate, async () => {
    await rpc("admin_setup_push", { p_function_url: fnUrl, p_anon_key: CFG.supabaseKey });
    toast("Envoi activé : la base appellera la fonction « push » à chaque notification.");
    pushAdmin(body);
  }));
  const test = h("button", { type: "button", class: "btn" }, icon("bell"), "M'envoyer un test");
  test.addEventListener("click", () => busy(test, async () => {
    const n = await rpc("test_my_push");
    toast(n ? `Test envoyé vers ${n} appareil(s).` : "Aucun appareil abonné : active d'abord les notifications dans Mon profil.", !n);
  }));

  const kpi = (label, v) => h("div", { class: "card kpi" }, h("span", { class: "k", text: label }), h("span", { class: "v", text: String(v) }));
  const step = (n, title, ok, ...content) => h("div", { class: "card stack" },
    cardHead(`${n}. ${title}`, ok ? "check" : "clock", h("span", { class: "badge " + (ok ? "good" : ""), text: ok ? "fait" : "à faire" })), ...content);

  body.replaceChildren(
    h("div", { class: "kpis" }, kpi("Appareils abonnés", st.devices), kpi("Potes équipés", st.users), kpi("En attente", st.pending), kpi("Envoyées (24 h)", st.sent_24h)),
    step(1, "Clés VAPID", keyOk,
      h("p", { class: "muted small", text: "Une paire de clés identifie ton serveur auprès d'Apple, Google et Microsoft. Génère-la ici (dans ton navigateur), puis : clé publique dans config.js (et commit), les deux en secrets Supabase (Edge Functions → Secrets)." }),
      keyOk ? h("p", { class: "small" }, "Clé publique actuelle : ", h("code", { class: "mono", text: CFG.vapidPublicKey.slice(0, 16) + "…" })) : null,
      h("div", { class: "row" }, gen), keysHost),
    step(2, "Fonction « push »", st.sent_24h > 0,
      h("p", { class: "muted small", text: "Supabase → Edge Functions → Deploy a new function → nom « push » → colle le contenu de supabase/functions/push/index.ts → Deploy. Garde « Verify JWT » activé." })),
    step(3, "Activer l'envoi", st.configured,
      !st.pg_net ? h("div", { class: "callout warn" }, icon("alert"), h("span", { text: "Extension pg_net absente : active-la (Database → Extensions → pg_net), sinon aucune notification ne part." })) : null,
      h("p", { class: "muted small", text: "Enregistre l'adresse de la fonction en base et génère un secret partagé (jamais affiché). Ensuite, chaque ping, appel ou alerte part tout seul." }),
      h("div", { class: "row" }, activate, test)));
}

// ------------------------------------------------------------------ audit
const AUDIT = {
  "agent.create": "Agent créé", "agent.rotate_token": "Token régénéré", "agent.revoke": "Agent révoqué", "agent.unrevoke": "Agent réactivé",
  "agent.rename": "Agent renommé", "agent.delete": "Agent supprimé", "user.create": "Utilisateur créé", "user.set_role": "Rôle modifié",
  "user.reset_password": "Mot de passe réinitialisé", "user.reset_mfa": "A2F réinitialisée", "user.disable": "Utilisateur désactivé",
  "user.enable": "Utilisateur réactivé", "user.delete": "Utilisateur supprimé", "user.password_changed": "Mot de passe changé",
  "access.grant": "Accès accordé", "access.revoke": "Accès retiré", "policy.set": "Politique modifiée", "command.queue": "Commande envoyée",
  "settings.discord_webhook": "Webhook Discord modifié", "settings.discord_kinds": "Types d'alertes Discord", "maintenance.cleaned": "Dépoussiérage noté", "settings.push": "Notifications push configurées",
};

async function audit(body) {
  if (!usersCache.length) { try { usersCache = (await adminApi("list")).users; } catch { /* ignore */ } }
  if (!agentsCache.length) await fetchAgents();
  const users = new Map(usersCache.map((u) => [u.id, u.email]));
  const agents = new Map(agentsCache.map((a) => [a.id, a.name]));
  const rows = await q(sb.from("audit_log").select("*").order("ts", { ascending: false }).limit(300));
  body.replaceChildren(h("div", { class: "card" }, h("div", { class: "table-wrap" }, h("table", null,
    h("thead", null, h("tr", null, ["Date", "Auteur", "Action", "Détails"].map((t) => h("th", { text: t })))),
    h("tbody", null, rows.map((r) => {
      const d = { ...(r.details || {}) };
      if (d.user_id) { d.utilisateur = users.get(d.user_id) || d.user_id; delete d.user_id; }
      if (d.agent_id) { d.machine = agents.get(d.agent_id) || d.agent_id; delete d.agent_id; }
      if (Array.isArray(d.agents)) d.agents = d.agents.map((id) => agents.get(id) || id).join(", ");
      delete d.policy;
      return h("tr", null,
        h("td", { class: "muted", text: dateTime(r.ts) }),
        h("td", { text: users.get(r.actor) || (r.actor ? r.actor.slice(0, 8) : "système") }),
        h("td", { text: AUDIT[r.action] || r.action }),
        h("td", { class: "small muted", text: Object.entries(d).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ") }));
    }))))));
}
