/* Configuration publique du panneau.
   Ces deux valeurs sont PUBLIQUES par conception (visibles par tout navigateur) :
   la sécurité repose sur la RLS + A2F côté Supabase, pas sur leur secret.
   NE METTEZ JAMAIS ici la clé « service_role » / « secret ». */
window.PCM_CONFIG = Object.freeze({
  supabaseUrl: "https://bwecxfbblzrluhlrqagg.supabase.co",
  supabaseKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJ3ZWN4ZmJibHpybHVobHJxYWdnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxNDQzNjUsImV4cCI6MjExMTcyMDM2NX0.mU92Rtz6vMrbzqvCrSRbMvI93WgL5BR_Bn-EZcGcY6M",
  inactivityMinutes: 15,   // déconnexion automatique après inactivité
  offlineAfterSeconds: 30, // machine considérée hors ligne au-delà
  repo: "EvannDV/monitoring",
  // Notifications push (iPhone, Android, PC) : clé PUBLIQUE VAPID générée dans Administration → Notifications.
  vapidPublicKey: "BAC9ZXHyDiXQV7s0GMFV3GFi8djoOilCuCLxb-AwE_9ggNJYd71-w9mSPJ671nhQZzMAcOQKtYBv1fXOaRL0JMc", // dépôt GitHub dont les Releases (agent-vX.Y.Z) fournissent les mises à jour de l'agent
});
