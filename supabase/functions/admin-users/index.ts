// =============================================================================
//  Edge Function « admin-users » — gestion des comptes (nécessite la clé service).
//
//  Sécurité :
//   * L'appelant est authentifié avec SON jeton ; on vérifie en base (RPC is_admin)
//     qu'il est admin ET que sa session est en A2F (aal2). Rien n'est décidé côté client.
//   * La clé service_role n'existe que dans l'environnement de la fonction.
//   * CORS limité à l'origine du panneau (variable ALLOWED_ORIGIN).
//   * Un admin ne peut pas se désactiver / se supprimer / réinitialiser sa propre A2F.
// =============================================================================
import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") ?? "";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

function cors(origin: string | null): Record<string, string> {
  const allowed = origin && origin === ALLOWED_ORIGIN ? origin : "null";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };
}

function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(origin), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// Mot de passe provisoire : 20 caractères, ~118 bits d'entropie.
function tempPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#%+=?";
  const out: string[] = [];
  const buf = new Uint32Array(20);
  crypto.getRandomValues(buf);
  for (const v of buf) out.push(alphabet[v % alphabet.length]);
  return out.join("");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405, origin);
  if (!ALLOWED_ORIGIN || origin !== ALLOWED_ORIGIN) return json({ error: "origin not allowed" }, 403, origin);

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401, origin);

  // 1) Vérification côté base : admin + A2F (aal2), avec le jeton de l'appelant.
  const asCaller = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await asCaller.auth.getUser(auth.slice(7));
  if (userErr || !userData?.user) return json({ error: "unauthorized" }, 401, origin);
  const { data: isAdmin, error: adminErr } = await asCaller.rpc("is_admin");
  if (adminErr || isAdmin !== true) return json({ error: "forbidden" }, 403, origin);
  const actor = userData.user.id;

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 4096) return json({ error: "payload too large" }, 413, origin);
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad request" }, 400, origin);
  }

  const action = String(body.action ?? "");
  const userId = typeof body.user_id === "string" ? body.user_id : "";
  const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const mark = (user: string, disabled: boolean | null, mustChange: boolean | null, act: string, details = {}) =>
    admin.rpc("admin_mark_user", {
      p_actor: actor, p_user: user, p_disabled: disabled, p_must_change: mustChange,
      p_action: act, p_details: details,
    });

  const needUser = () => {
    if (!UUID_RE.test(userId)) throw new Response("bad user", { status: 400 });
    if (userId === actor) throw new Response("self", { status: 409 });
  };

  try {
    switch (action) {
      case "list": {
        const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
        if (error) throw error;
        const { data: profiles, error: pErr } = await admin.from("profiles").select("*");
        if (pErr) throw pErr;
        const { data: access } = await admin.from("machine_access").select("user_id, agent_id");
        const byId = new Map((profiles ?? []).map((p) => [p.id, p]));
        const users = data.users.map((u) => {
          const p = byId.get(u.id) ?? {};
          return {
            id: u.id,
            email: u.email,
            created_at: u.created_at,
            last_sign_in_at: u.last_sign_in_at,
            banned: !!u.banned_until && new Date(u.banned_until) > new Date(),
            mfa_factors: (u.factors ?? []).filter((f) => f.status === "verified").length,
            role: p.role ?? "viewer",
            disabled: p.disabled ?? false,
            must_change_password: p.must_change_password ?? false,
            agents: (access ?? []).filter((a) => a.user_id === u.id).map((a) => a.agent_id),
          };
        });
        return json({ users, self: actor }, 200, origin);
      }

      case "create": {
        const email = String(body.email ?? "").trim().toLowerCase();
        const role = body.role === "admin" ? "admin" : "viewer";
        if (!EMAIL_RE.test(email)) return json({ error: "email invalide" }, 400, origin);
        const password = tempPassword();
        const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
        if (error) return json({ error: error.message }, 400, origin);
        const id = data.user.id;
        await admin.from("profiles").upsert({ id, email, role, must_change_password: true });
        await mark(id, null, true, "user.create", { email, role });
        // Le mot de passe provisoire n'est renvoyé qu'une fois, à l'admin.
        return json({ id, email, temp_password: password }, 200, origin);
      }

      case "reset_password": {
        needUser();
        const password = tempPassword();
        const { error } = await admin.auth.admin.updateUserById(userId, { password });
        if (error) throw error;
        await mark(userId, null, true, "user.reset_password");
        return json({ temp_password: password }, 200, origin);
      }

      case "reset_mfa": {
        needUser();
        const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
        if (error) throw error;
        for (const f of data.factors ?? []) {
          const { error: dErr } = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId });
          if (dErr) throw dErr;
        }
        await mark(userId, null, null, "user.reset_mfa", { removed: data.factors?.length ?? 0 });
        return json({ ok: true }, 200, origin);
      }

      case "set_disabled": {
        needUser();
        const disabled = body.disabled === true;
        const { error } = await admin.auth.admin.updateUserById(userId, {
          ban_duration: disabled ? "876000h" : "none",
        });
        if (error) throw error;
        await mark(userId, disabled, null, disabled ? "user.disable" : "user.enable");
        return json({ ok: true }, 200, origin);
      }

      case "delete": {
        needUser();
        await mark(userId, true, null, "user.delete");
        const { error } = await admin.auth.admin.deleteUser(userId);
        if (error) throw error;
        return json({ ok: true }, 200, origin);
      }

      default:
        return json({ error: "unknown action" }, 400, origin);
    }
  } catch (e) {
    if (e instanceof Response) {
      const msg = e.status === 409 ? "action impossible sur votre propre compte" : "requête invalide";
      return json({ error: msg }, e.status, origin);
    }
    console.error(e);
    return json({ error: "internal error" }, 500, origin);
  }
});
