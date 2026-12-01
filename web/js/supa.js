/* Client Supabase + accès aux données. La sécurité réelle est côté serveur (RLS + A2F). */
export const CFG = window.PCM_CONFIG;

/* Par défaut, la session vit dans l'onglet (fermer = se déconnecter). Option « rester connecté
   sur cet appareil » (30 jours, choisie à la connexion) : la session est gardée sur l'appareil,
   pratique pour l'app sur téléphone. L'A2F reste exigée à chaque nouvelle connexion. */
const REMEMBER_KEY = "pcm-remember-until";
const REMEMBER_DAYS = 30;
function safe(fn, fallback) { try { return fn(); } catch { return fallback; } }
export function rememberedUntil() {
  const t = safe(() => parseInt(localStorage.getItem(REMEMBER_KEY), 10), NaN);
  return Number.isFinite(t) && t > Date.now() ? t : 0;
}
export function setRemember(on) {
  safe(() => {
    if (on) localStorage.setItem(REMEMBER_KEY, String(Date.now() + REMEMBER_DAYS * 864e5));
    else { localStorage.removeItem(REMEMBER_KEY); localStorage.removeItem("pcm-auth"); }
  });
}
// Souvenir expiré : on efface la session gardée.
if (!rememberedUntil()) safe(() => { localStorage.removeItem(REMEMBER_KEY); localStorage.removeItem("pcm-auth"); });
const authStorage = {
  getItem: (k) => safe(() => (rememberedUntil() ? localStorage : sessionStorage).getItem(k), null),
  setItem: (k, v) => safe(() => (rememberedUntil() ? localStorage : sessionStorage).setItem(k, v)),
  removeItem: (k) => safe(() => { localStorage.removeItem(k); sessionStorage.removeItem(k); }),
};

export const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
  auth: {
    storage: authStorage,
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
