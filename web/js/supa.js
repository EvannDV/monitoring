/* Client Supabase + accès aux données. La sécurité réelle est côté serveur (RLS + A2F). */
export const CFG = window.PCM_CONFIG;

export const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
  auth: {
    storage: window.sessionStorage,   // fermer l'onglet = se déconnecter
    storageKey: "pcm-auth",
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});

export const state = { user: null, profile: null };
export const isAdmin = () => state.profile?.role === "admin";

export async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
}

export async function q(promise) {
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}

export async function adminApi(action, payload = {}) {
  const { data, error } = await sb.functions.invoke("admin-users", { body: { action, ...payload } });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return data;
}

/** Liste légère des machines (sans les gros blocs JSON). */
export function listAgents() {
  return q(sb.from("agents")
    .select("id,name,revoked,last_seen,online_state,summary:last_data->summary,host:last_data->host," +
            "game_name:last_data->game->>name,game_key:last_data->game->>key,game_fps:last_data->game->fps," +
            "agent_version:last_data->>agent_version")
    .order("name"));
}
