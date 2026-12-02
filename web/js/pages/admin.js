/* Administration : utilisateurs, agents, journal d'audit. */
import { h, put, icon, cardHead, tabs, busy, toast, dialog, confirmDialog, secretBox, statusEl, agentStatus, ago, dateTime } from "../ui.js";
import { sb, q, rpc, adminApi, CFG } from "../supa.js";

let tab = "users";
let usersCache = [], agentsCache = [];

export async function render(ctx) {
  const body = h("div", { class: "stack", style: { gap: "18px" } });
  put(ctx.root, 
    h("div", { class: "page-head" }, h("div", { class: "titles" },
      h("span", { class: "upper", text: "Administration" }), h("h1", null, "Utilisateurs ", h("span", { class: "iris-text", text: "& PC" })),
      h("p", { class: "muted", text: "Toutes les actions sont vérifiées côté serveur (rôle admin + A2F) et journalisées." }))),
    tabs([
      { id: "users", label: "Utilisateurs", icon: "user" }, { id: "agents", label: "Agents", icon: "cpu" },
      { id: "market", label: "Prix du marché", icon: "euro" }, { id: "audit", label: "Journal d'audit", icon: "list" },
    ], tab, (t) => { tab = t; show(); }),
    body);

  async function show() {
    body.replaceChildren(h("div", { class: "card skel", style: { height: "200px" } }));
    try {
      if (tab === "users") await users(body);
      else if (tab === "agents") await agents(body);
      else if (tab === "market") await marketAdmin(body);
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

// ------------------------------------------------------------------ prix du marché
async function marketAdmin(body) {
  const st = await rpc("admin_market_status");
  const rows = await q(sb.from("market_prices").select("key,query,median,samples,new_median,updated_at").order("updated_at", { ascending: false, nullsFirst: false }).limit(400));
  const fnUrl = `${CFG.supabaseUrl.replace(/\/$/, "")}/functions/v1/market`;
  const activate = h("button", { type: "button", class: "btn primary" }, icon("check"), st.configured ? "Réactiver le relevé" : "Activer le relevé");
  activate.addEventListener("click", () => busy(activate, async () => {
    await rpc("admin_setup_market", { p_function_url: fnUrl, p_anon_key: CFG.supabaseKey });
    toast("Relevé activé : premiers prix d'ici une minute, tout le catalogue dans la journée.");
    marketAdmin(body);
  }));
  const refresh = h("button", { type: "button", class: "btn" }, icon("refresh"), "Relever maintenant");
  refresh.disabled = !st.configured;
  refresh.addEventListener("click", () => busy(refresh, async () => { await rpc("admin_market_refresh"); toast("Relevé lancé (40 pièces)."); }));
  const kpi = (label, v) => h("div", { class: "card kpi" }, h("span", { class: "k", text: label }), h("span", { class: "v", text: String(v) }));
  const priced = rows.filter((r) => r.samples >= 5);
  body.replaceChildren(
    h("div", { class: "kpis" }, kpi("Pièces avec un prix du marché", `${st.priced} / ${st.tracked}`), kpi("Modèles de portables", st.laptops), kpi("Dernier relevé", st.last ? ago(st.last) : "jamais")),
    h("div", { class: "card stack" },
      h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("euro")), h("h2", { text: "Relevé des prix sur eBay France" }),
        h("span", { class: "badge " + (st.configured ? "good" : ""), text: st.configured ? "actif" : "à configurer" })),
      h("ol", { class: "steps" },
        h("li", null, h("span", null, "Crée un compte gratuit sur ", h("a", { href: "https://developer.ebay.com/", target: "_blank", rel: "noopener", text: "developer.ebay.com" }), ", puis un jeu de clés « Production » (App ID et Cert ID).")),
        h("li", null, h("span", { text: "Supabase → Edge Functions → Secrets : EBAY_CLIENT_ID = App ID, EBAY_CLIENT_SECRET = Cert ID." })),
        h("li", null, h("span", { text: "Supabase → Edge Functions → Deploy a new function → nom « market » → colle supabase/functions/market/index.ts → Deploy." })),
        h("li", null, h("span", { text: "Clique sur « Activer le relevé » : 40 pièces toutes les 2 heures, tout le catalogue est à jour chaque jour." }))),
      !st.pg_net ? h("div", { class: "callout warn" }, icon("alert"), h("span", { text: "Extension pg_net absente : active-la (Database → Extensions → pg_net)." })) : null,
      h("div", { class: "row" }, activate, refresh)),
    priced.length ? h("div", { class: "card" },
      h("div", { class: "card-head" }, h("span", { class: "ico" }, icon("list")), h("h2", { text: "Derniers prix relevés" })),
      h("div", { class: "table-wrap" }, h("table", null,
        h("thead", null, h("tr", null, h("th", { text: "Pièce" }), h("th", { text: "Occasion (médiane)" }), h("th", { text: "Neuf" }), h("th", { text: "Annonces" }), h("th", { text: "Relevé" }))),
        h("tbody", null, priced.slice(0, 60).map((r) => h("tr", null,
          h("td", { text: r.query }), h("td", { text: r.median ? `${r.median} €` : "—" }), h("td", { text: r.new_median ? `${r.new_median} €` : "—" }),
          h("td", { text: String(r.samples) }), h("td", { class: "muted", text: ago(r.updated_at) }))))))) : null);
}

// ------------------------------------------------------------------ audit
const AUDIT = {
  "agent.create": "Agent créé", "agent.rotate_token": "Token régénéré", "agent.revoke": "Agent révoqué", "agent.unrevoke": "Agent réactivé",
  "agent.rename": "Agent renommé", "agent.delete": "Agent supprimé", "user.create": "Utilisateur créé", "user.set_role": "Rôle modifié",
  "user.reset_password": "Mot de passe réinitialisé", "user.reset_mfa": "A2F réinitialisée", "user.disable": "Utilisateur désactivé",
  "user.enable": "Utilisateur réactivé", "user.delete": "Utilisateur supprimé", "user.password_changed": "Mot de passe changé",
  "access.grant": "Accès accordé", "access.revoke": "Accès retiré", "policy.set": "Politique modifiée", "command.queue": "Commande envoyée",
  "settings.discord_webhook": "Webhook Discord modifié", "settings.discord_kinds": "Types d'alertes Discord", "maintenance.cleaned": "Dépoussiérage noté", "certificate.create": "Certificat créé", "settings.market": "Relevé des prix activé", "certificate.revoke": "Certificat désactivé",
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
