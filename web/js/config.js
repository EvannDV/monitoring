/* Configuration publique du panneau.
   Ces deux valeurs sont PUBLIQUES par conception (visibles par tout navigateur) :
   la sécurité repose sur la RLS + A2F côté Supabase, pas sur leur secret.
   NE METTEZ JAMAIS ici la clé « service_role » / « secret ». */
window.PCM_CONFIG = Object.freeze({
  supabaseUrl: "https://VOTRE-PROJET.supabase.co",
  supabaseKey: "VOTRE_CLE_PUBLIQUE_ANON_OU_PUBLISHABLE",
  inactivityMinutes: 15,   // déconnexion automatique après inactivité
  offlineAfterSeconds: 30, // machine considérée hors ligne au-delà
});
