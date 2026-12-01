# PC Monitor

Panneau de supervision « gaming » pour tes PC Windows : capteurs en temps réel, FPS et frametimes par jeu, réseau, entretien, alertes Discord, overlay en jeu et gestion de plusieurs machines. Un agent `.exe` envoie les mesures ; le panneau web (GitHub Pages) les affiche ; Supabase gère comptes, A2F et données.

```
 ┌──────────────────────────────┐  HTTPS sortant uniquement  ┌────────────────────────────┐
 │ PC Windows                   │ ─────────────────────────▶ │ Supabase                   │
 │ PcMonitorAgent.exe (service) │   token 256 bits (haché)   │ Postgres + RLS + A2F       │
 │  ├ LibreHardwareMonitor      │                            │ pg_cron (hors ligne)       │
 │  ├ PresentMon (FPS)          │                            │ pg_net ──▶ Discord         │
 │  ├ ETW réseau, Wi-Fi, WMI    │                            │ Edge Function (comptes)    │
 │  └ overlay (session user) ◀── named pipe local           └─────────────▲──────────────┘
 └──────────────────────────────┘                                          │ HTTPS (JWT aal2)
                                                            ┌──────────────┴──────────────┐
                                                            │ Panneau web — GitHub Pages  │
                                                            └─────────────────────────────┘
```

| Dossier | Contenu |
|---|---|
| `agent/Agent` | Agent Windows (.NET 8, un seul `.exe` autonome) : service + overlay |
| `agent/Core` | Logique pure testable sous Linux : FPS / 1 % low, goulot, throttling, réseau, bibliothèques, OpenRGB |
| `agent/Tests` | 27 tests unitaires |
| `web/` | Panneau (HTML/CSS/JS en modules, aucun script ni police tiers) |
| `supabase/migrations` | `0001_init.sql` puis `0002_gaming.sql` |
| `supabase/functions/admin-users` | Gestion des comptes (clé service, côté serveur uniquement) |

---

## Fonctionnalités

### 1. Matériel en temps réel
- Températures CPU, GPU (+ hotspot, mémoire), SSD NVMe, carte mère, avec historique jusqu'à 7 jours.
- Charge et fréquence par cœur, charge GPU, VRAM, RAM.
- **Throttling** : CPU via le compteur Windows « % Performance Limit » (thermique ou puissance). GPU NVIDIA via NVML (raisons exactes). AMD et Intel par heuristique (chute de fréquence + température).
- Consommation CPU et GPU, vitesse de tous les ventilateurs détectés.
- **Goulot d'étranglement** : méthode « GPU Busy » de PresentMon. Le panneau indique si le jeu est limité par le CPU, par le GPU, équilibré, ou plafonné par un limiteur de FPS, avec un conseil.

### 2. Performances en jeu
- FPS moyen, **1 % low** et **0,1 % low** (99e et 99,9e percentiles des frametimes), nombre de saccades.
- Frametime image par image en direct (pics de saccade en rouge), et pire frametime par seconde sur toute la session.
- Détection automatique du jeu (exécutable dans une bibliothèque Steam, Epic, GOG, Battle.net, EA, Ubisoft…, ou jeu plein écran inconnu). Résumé de fin de session : durée, FPS, températures max, throttling, ping, pilote, applications gourmandes en arrière-plan.
- **Avant / après** : ajoute une note à une session (« OC +100 MHz », « DLSS Qualité ») ; le panneau compare automatiquement par note, sinon par version du pilote.

### 3. Réseau
- Ping, gigue et perte vers la box, vers une cible fixe et **vers le serveur du jeu** (détecté via ETW pendant la partie).
- **Diagnostic** : Wi-Fi en cause, réseau local, fournisseur d'accès ou serveur du jeu, avec conseils (2,4 GHz → 5/6 GHz, câble…).
- Wi-Fi : signal, débit du lien, norme, bande, canal. Ethernet : vitesse du lien. Débit réel en direct et test de débit à la demande.
- Débit **par processus** : qui consomme la connexion (Steam, OneDrive…), avec alerte si ça arrive en pleine partie.

### 4. Optimisation et entretien
- Pilotes GPU, chipset, audio et réseau avec leur date : badge « ancien » au-delà de 9 mois, « plus récent sur PC X » si une autre machine a une version plus récente, et lien vers la page officielle.
- **Mode jeu** automatique : plan « Performances élevées », suspension des applis listées (reprises en fin de partie), fermeture optionnelle d'applis.
- Espace disque par bibliothèque et par disque, suggestions de gros jeux non lancés depuis 90 jours.
- **Rappel de dépoussiérage** : comparaison de la température à charge égale (tranches de charge ≥ 50 %) entre une période de référence et les 7 derniers jours, plus un bouton « J'ai dépoussiéré » qui remet la référence à zéro.

### 5. Visualisation et fun
- **Overlay en jeu** : fenêtre transparente au premier plan (FPS, lows, mini-graphe de frametime, températures, VRAM, ping, goulot). Raccourci Ctrl+Maj+F10. Rien n'est injecté dans le jeu, donc pas de risque avec les anti-triches.
- Panneau adapté au mobile pour suivre le PC depuis un téléphone ou un second écran.
- Statistiques du joueur : temps de jeu par semaine et par titre, records (meilleurs FPS, partie la plus fluide, marathon).
- Benchmarks intégrés (CPU mono et multi, mémoire, disque, débit Internet) et classement entre tes machines.
- **RGB** selon la température, via le serveur SDK d'OpenRGB (dégradé configurable).
- **Alertes Discord** (webhook) : température critique, plantage (écran bleu, arrêt brutal, crash du pilote GPU), PC injoignable, téléchargement Steam terminé, connexion dégradée, throttling, disque plein…

### 6. Multi-PC
- Vue d'ensemble : qui joue à quoi (avec jaquette et FPS), quel PC chauffe, qui est à jour.
- **Déploiement groupé** : une politique (mode jeu, RGB, seuils, cibles de ping) et des actions (benchmark, mode jeu, rescan, installation Steam) envoyées à une sélection de machines.
- Classements : benchmarks, FPS sur les jeux en commun, chaleur, temps de jeu, versions des pilotes.

### Choix volontaires
- **Pas de déploiement de pilotes à distance.** Installer un pilote sans contrôle sur plusieurs PC est un risque de sécurité et de stabilité.
- **L'installation Steam à distance** ouvre la fenêtre de confirmation de Steam sur le PC. Quelqu'un doit cliquer.
- **Comparaison avec d'autres configurations** : uniquement entre tes machines. Une base publique demanderait de partager tes données hors de ton projet.
- **« Nouvelle version de pilote disponible »** : NVIDIA, AMD et Intel ne proposent pas d'API publique fiable. Le panneau signale donc l'âge du pilote et les versions plus récentes présentes sur ton parc.

---

## Installation

### 1. Supabase
1. Crée un projet sur [supabase.com](https://supabase.com) (région Europe conseillée).
2. **SQL Editor** : exécute `supabase/migrations/0001_init.sql`, puis `0002_gaming.sql`.
   La migration 0002 active `pg_cron` (détection des PC injoignables) et `pg_net` (Discord). Si un message indique qu'ils sont indisponibles, active-les dans **Database → Extensions**, puis relance 0002 (elle peut être rejouée sans risque).
3. **Authentication → Sign In / Providers** : **désactive** *Allow new users to sign up*.
4. **Authentication → Multi-Factor** : TOTP activé (c'est le défaut).
5. **Authentication → mots de passe** : 12 caractères minimum, tous les types de caractères exigés.
6. **Authentication → URL Configuration** : *Site URL* = `https://<ton-user>.github.io/<ton-repo>/`.
7. **Project Settings → API Keys** : note l'URL et la **clé publique** (`anon` ou `sb_publishable_…`). Ne copie jamais la clé secrète ailleurs que dans Supabase.

### 2. Fonction de gestion des comptes

```bash
supabase login
```

```bash
supabase link --project-ref <id-du-projet>
```

```bash
supabase secrets set ALLOWED_ORIGIN=https://<ton-user>.github.io
```

```bash
supabase functions deploy admin-users
```

Si la fonction répond 401 alors que tu es connecté, redéploie avec `--no-verify-jwt` : elle revérifie elle-même le jeton, le rôle admin et l'A2F.

### 3. Premier administrateur
Dans **Authentication → Users → Add user**, crée ton compte avec *Auto Confirm User*. Puis, dans le SQL Editor :

```sql
update public.profiles set role = 'admin' where email = 'ton@email.fr';
```

### 4. Panneau sur GitHub Pages
1. Renseigne `web/js/config.js` (URL + clé publique).
2. Pousse le dépôt sur GitHub, puis **Settings → Pages → Source : GitHub Actions**.
3. À la première connexion, configure l'A2F (QR code).

### 5. Agent sur chaque PC
1. Panneau : **Utilisateurs & agents → Agents → Générer un token**.
2. Récupère `PcMonitorAgent.exe` dans l'onglet **Actions** (artefact) ou dans une **Release** (tag `agent-v2.0.0`). PresentMon y est intégré et son empreinte est vérifiée au build.
3. Double-clique sur l'exe (UAC) : l'assistant demande l'URL, la clé, le token, puis si tu **autorises les actions à distance** (benchmark, mode jeu, installation Steam). Il installe le service et l'overlay.

En ligne de commande :

```powershell
.\PcMonitorAgent.exe setup --url https://xxxx.supabase.co --key <clé publique> --token pcm_... --allow-remote
```

```powershell
.\PcMonitorAgent.exe install
```

Autres commandes : `test`, `run`, `status`, `uninstall`.

**Options :**
- **RGB** : installe [OpenRGB](https://openrgb.org), active *SDK Server → Start Server*, puis active le RGB dans l'onglet Réglages de la machine.
- **Températures CPU absentes** : installe le pilote [PawnIO](https://pawnio.eu) utilisé par LibreHardwareMonitor, puis redémarre le service.
- **Discord** : panneau → *Utilisateurs & agents → Discord* → colle l'URL du webhook → *Envoyer un test*.

---

## Sécurité

| Menace | Protection |
|---|---|
| Inscription d'un inconnu | Inscriptions fermées : seul un admin crée les comptes |
| Mot de passe volé | **A2F TOTP obligatoire** : toutes les règles d'accès exigent une session `aal2`. Sans second facteur, la base ne renvoie rien, même en l'interrogeant directement |
| Élévation de privilèges | Aucune écriture directe : les fonctions revérifient « admin + A2F + compte actif ». Droit `EXECUTE` retiré par défaut |
| Lecteur curieux | Il ne voit que ses machines, ni les comptes, ni l'audit, ni les commandes |
| **Prise de contrôle des PC via le panneau** | Les commandes forment une **liste fermée** (benchmark, test de débit, mode jeu, rescan, installation Steam par AppID numérique). Aucune exécution arbitraire n'existe, même pour un admin. Le PC doit aussi avoir accepté les actions à distance localement (refusé par défaut) |
| Mode jeu détourné | Noms de processus validés côté serveur et côté agent. Les processus système, anti-triches, Steam et l'agent lui-même ne peuvent jamais être suspendus ni fermés |
| Vol du token d'un agent | 256 bits, stocké **haché** dans une table illisible ; révocable et régénérable. Sur le PC : chiffré par DPAPI dans un dossier réservé à SYSTEM et aux Administrateurs |
| Faux agent | Il ne peut écrire que pour sa propre machine : tailles plafonnées, débit limité, valeurs filtrées, horodatage fait par le serveur, types d'événements en liste fermée |
| Attaque réseau sur le PC | Aucun port ouvert : HTTPS sortant uniquement. Le canal local de l'overlay est en sortie seule |
| Fuite du webhook Discord | Stocké côté serveur, jamais renvoyé au navigateur (seulement ses 6 derniers caractères) ; seules les URL `discord.com/api/webhooks/…` sont acceptées |
| XSS (nom de processus ou de jeu piégé) | Aucune insertion HTML (vérifié avec un nom de processus piégé). CSP stricte, scripts et polices hébergés dans le dépôt |
| Clickjacking / session oubliée | Refus d'affichage dans une iframe. Session en `sessionStorage`, déconnexion après 15 min d'inactivité |
| Traçabilité | Journal d'audit des actions d'administration, des politiques et des commandes |

Le schéma a été testé sur PostgreSQL 16 :
- sans A2F, rien n'est visible ;
- un lecteur n'a accès qu'à ses machines ;
- une commande hors liste est refusée, même pour un admin ;
- une URL de webhook autre que Discord est refusée ;
- les réglages ne sont pas lisibles via l'API ;
- les politiques hostiles sont nettoyées ;
- le PC est marqué hors ligne et Discord est déclenché.

### Limites à connaître
- **Non testé sur un vrai PC Windows** dans ce dépôt. Le code compile sans avertissement (cross-compilation) et la logique est couverte par des tests, mais l'appel aux capteurs, à PresentMon, à ETW, au Wi-Fi et à WMI n'a pas pu être exécuté ici. Lance d'abord `PcMonitorAgent.exe test`, puis `run` pour voir le journal.
- L'**overlay** fonctionne en plein écran fenêtré / sans bordure (mode par défaut de la plupart des jeux récents), pas en plein écran exclusif.
- Wi-Fi : sous Windows 11 24H2, le nom du réseau (SSID) peut être masqué si l'accès à la localisation est désactivé.
- L'exe pèse environ 75 Mo (runtime .NET, WinForms et ETW intégrés) et **n'est pas signé** : SmartScreen affichera un avertissement. Vérifie l'empreinte SHA-256 de la Release.
- GitHub Pages ne permet pas d'en-têtes HTTP personnalisés : la CSP passe par une balise `<meta>`.
- Le suivi réseau par processus (ETW) coûte un peu de CPU lors des très gros téléchargements.
- Quota gratuit Supabase : l'historique fin est gardé 7 jours (environ 30 à 40 Mo par PC), les agrégats thermiques 13 mois.

---

## Développement

```bash
dotnet test agent/Tests/PcMonitor.Tests.csproj
```

```bash
dotnet publish agent/Agent/PcMonitorAgent.csproj -c Release -o out
```

```bash
python3 -m http.server -d web 8080
```

Pour servir le panneau en local, ajoute `http://localhost:8080` dans les *Redirect URLs* de Supabase.
