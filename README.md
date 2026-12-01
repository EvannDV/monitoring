# PC Monitor

Le QG de ta bande de potes : chacun relie son PC, et tout le monde voit qui joue à quoi, qui est chaud pour une game, qui a le PC le plus chaud ou le meilleur FPS, avec badges, classements, défis et récap du dimanche. Pour chaque PC : capteurs en temps réel, FPS et frametimes, réseau, entretien, Boost en un clic et mises à jour de pilotes, le tout depuis le site. Un agent `.exe` envoie les mesures ; le panneau web (GitHub Pages) les affiche ; Supabase gère comptes, A2F et données.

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
| `supabase/migrations` | `0001_init.sql`, `0002_gaming.sql`, `0003_social.sql`, `0004_update.sql`, puis `0005_pings_push.sql` |
| `supabase/functions/admin-users` | Gestion des comptes (clé service, côté serveur uniquement) |
| `supabase/functions/push` | Envoi des notifications push (Web Push chiffré, clés VAPID) |

---

## Appli mobile, notifications et pings

- **Appli sur le téléphone (iPhone et Android)**, sans App Store : le site s'installe sur l'écran d'accueil (icône, plein écran, barre du bas). Une bannière explique comment faire au premier passage sur mobile.
- **Notifications push** sur le téléphone (et sur PC si on veut) : pings des potes, appels « qui est chaud ? », alertes de ses PC (surchauffe, plantage, disque plein, PC injoignable), et en option défis, badges et récap. Chacun choisit dans *Mon profil → Notifications*.
- **Pings en jeu** : bouton **Ping** sur la carte d'un pote (QG) ou sur son profil → « Viens, on lance ! », « GG 🔥 », « T'es où ?? »… ou un message libre (60 caractères). Le ping s'affiche **en bannière par-dessus son jeu** (overlay PC Monitor, rien n'est injecté) et **sur son téléphone**. Anti-spam côté serveur (6 par minute, 1 toutes les 10 s vers la même personne). Chacun peut couper les pings ou les mettre en pause 1 h / 3 h / 12 h (*Mon profil*), ou d'un coup sur le PC avec **Ctrl+Maj+F9**.
- **Rester connecté** : case à cocher à la connexion, pour 30 jours sur cet appareil (pratique sur téléphone). Sans elle, la session s'arrête à la fermeture de l'onglet ou après 15 min d'inactivité, comme avant. L'A2F reste exigée à chaque nouvelle connexion.

### Mise en route (une fois, par l'admin)
1. **SQL Editor** : exécute `0005_pings_push.sql`. **Database → Extensions** : active `pg_net` (et `pg_cron` si ce n'est pas déjà fait).
2. Panneau → *Utilisateurs & agents → **Notifications*** → **Générer les clés** (elles sont créées dans ton navigateur) :
   - la **clé publique** va dans `web/js/config.js` (`vapidPublicKey: "…"`) — modifie le fichier sur GitHub et commit ;
   - Supabase → *Edge Functions → Secrets* : `VAPID_PUBLIC_KEY` = la clé publique, `VAPID_PRIVATE_KEY` = la clé privée. **La clé privée ne va jamais dans le dépôt.**
3. Supabase → *Edge Functions → Deploy a new function* → nom **`push`** → colle `supabase/functions/push/index.ts` → *Deploy* (laisse « Verify JWT » activé).
4. Retour dans l'onglet *Notifications* → **Activer l'envoi**, puis active les notifs sur ton téléphone et clique **M'envoyer un test**.
5. Publie la Release `agent-v2.5.0` : les PC se mettent à jour tout seuls et affichent les pings en jeu.

### Pour chaque pote
- **iPhone** (iOS 16.4 ou plus) : ouvre le site dans **Safari** → bouton **Partager** → **Sur l'écran d'accueil** → ouvre l'app depuis l'icône → *Moi* → **Activer sur cet appareil** → autorise. Sur iPhone, les notifications ne marchent **que** dans l'app installée.
- **Android** : ouvre le site dans Chrome → **Installer** (bannière ou menu ⋮ → *Installer l'application*) → *Moi* → **Activer sur cet appareil**.

## Le QG entre potes

- **Statut en direct** de chaque pote, comme sur Discord mais avec les vraies infos de la machine : en jeu (jeu, FPS, durée), en ligne, AFK (10 min sans clavier ni souris, détecté par l'overlay), PC éteint.
- **« Qui est chaud pour une game ? »** : un bouton qui notifie tout le monde (sur le site, en bulle sur leur PC et sur Discord). Chacun répond *prêt*, *dans 10 min* ou *pas ce soir*.
- **Jeux en commun** : les bibliothèques Steam, Epic, GOG… sont comparées automatiquement (« vous êtes 4 à l'avoir, 3 sont en ligne »). Chacun peut désactiver le partage de sa bibliothèque.
- **Classements** :
  - temps de jeu, PC le plus chaud, plus long uptime, benchmark ;
  - FPS sur un même jeu, à réglages égaux grâce aux notes de session (« 1440p Ultra ») ;
  - records : plus longue session, le plus de jeux en un jour, meilleurs FPS, pire ping.
- **Titres de la semaine**, décernés chaque dimanche : 🌋 Le Volcan, 🔋 L'Increvable, 🧟 No-life, 🏖️ Le Touriste, 🐌 L'Escargot, 🚀 La Fusée, 📺 Le Zappeur.
- **Défis benchmark** : quelqu'un fixe une heure, chacun inscrit *son* PC, le test démarre partout en même temps et les résultats tombent en direct.
- **15 badges** débloqués automatiquement : 🦉 Noctambule, 🐓 Lève-tôt, 🚒 Pompier, 💍 Fidèle, 📚 Collectionneur, 🐧 Pingu, 🏃 Marathonien, 💯 Centurion, 🎲 Polyvalent, 🧈 Beurre fondu, 🧊 Glaçon, ⚡ Overclockeur, 🔋 Increvable, ⏱️ Chrono, 🚀 Turbo.
- **Profil** par pote : badges, titres, config, stats, jeux favoris, dernières parties.
- **Chat de groupe**. Le **récap du dimanche** y est publié automatiquement (et envoyé sur Discord) : qui a le plus joué, jeu du groupe, meilleur FPS, pire ping, plus longue session…
- **Wrapped annuel** : diaporama façon Spotify (heures de jeu, joueur et jeu de l'année, records, mois le plus chargé).
- **Entraide** :
  - diagnostic de lag visible par tous (connexion, températures ou PC saturé) ;
  - **comparateur de configs** qui explique les écarts de FPS (RAM en single channel, XMP désactivé, pilote ancien, bridage, CPU, applis gourmandes…) ;
  - page **Support IT** pour l'admin, qui liste les problèmes du parc par gravité.
- **Boost** (sur le QG et la page de la machine) : le PC se consacre au jeu.
  - le jeu passe en priorité haute et Windows ne le bride plus (EcoQoS désactivé) ;
  - toutes les autres applis de la session passent en arrière-plan : priorité basse, mode éco (cœurs efficaces sur les CPU hybrides) et mémoire rendue au système ;
  - OneDrive, Dropbox, Teams, Adobe et les programmes de mise à jour sont mis en pause ;
  - les services de fond sont en pause : indexation, Windows Update (jamais pendant une installation), optimisation de distribution, BITS, SysMain ;
  - plan d'alimentation « Performances ultimes » (sinon « Performances élevées »), puis cache mémoire vidé.

  Jamais touchés : processus système, son, Discord et vocal, OBS, overlays, anti-triches et les processus du jeu lui-même. Le bilan (RAM avant et après, applis ralenties, services en pause) s'affiche sur la page de la machine. Tout est restauré à la fin de la partie, quand tu l'arrêtes, ou au plus tard après 4 h sans jeu.
- **Mise à jour des pilotes depuis le site** par le propriétaire du PC (ou l'admin), uniquement via **Windows Update**. Voir les limites plus bas.

### Qui voit quoi ?

| | Les potes | Le propriétaire du PC | L'admin |
|---|---|---|---|
| Statut, jeu, FPS, températures, ping, config, badges, classements | ✅ | ✅ | ✅ |
| Processus, IP, capteurs détaillés, réseau par appli, historique complet | ❌ | ✅ | ✅ |
| Boost, pilotes, politique (mode jeu, RGB…), benchmark | ❌ | ✅ | ✅ |
| Inscrire un PC à un défi | ❌ (seulement le sien) | ✅ | — |

La vue des potes passe exclusivement par des fonctions serveur qui listent les champs un par un : un processus ou une IP ne peut pas y fuiter par accident.

---

## Fonctionnalités par PC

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
- **Pilotes : Windows Update uniquement, PC par PC.** Seuls les pilotes signés que Microsoft propose pour ce PC précis, et que l'agent a lui-même signalés, peuvent être installés (le serveur le vérifie). Il n'y a pas d'installation groupée ni d'exécutable téléchargé ailleurs, et aucun redémarrage n'est forcé.
  - Le CPU et la RAM n'ont pas de « pilote » au sens propre : il s'agit du chipset (proposé par Windows Update) et du BIOS.
  - Le BIOS n'est **jamais** mis à jour à distance : une coupure pendant le flash peut rendre le PC inutilisable.
  - Pour la toute dernière version GPU dès sa sortie, NVIDIA App ou AMD Adrenalin restent plus rapides que Windows Update.
- **L'installation Steam à distance** ouvre la fenêtre de confirmation de Steam sur le PC. Quelqu'un doit cliquer.
- **Comparaison avec d'autres configurations** : uniquement entre tes machines. Une base publique demanderait de partager tes données hors de ton projet.
- **« Nouvelle version de pilote disponible »** : NVIDIA, AMD et Intel ne proposent pas d'API publique fiable. Le panneau signale donc l'âge du pilote et les versions plus récentes présentes sur ton parc.

---

## Installation

### 1. Supabase
1. Crée un projet sur [supabase.com](https://supabase.com) (région Europe conseillée).
2. **SQL Editor** : exécute `supabase/migrations/0001_init.sql`, puis `0002_gaming.sql`, `0003_social.sql`, `0004_update.sql` et `0005_pings_push.sql`. (Pour rejouer plus tard : de 0002 à 0005 dans l'ordre, jamais 0001.)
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
1. Chaque pote va dans **Mon profil → Mes PC → Ajouter ce PC** (3 PC maximum). Le PC lui appartient et un token s'affiche une fois. L'admin peut aussi créer un agent et choisir son propriétaire.
2. Récupère `PcMonitorAgent.exe` dans la dernière **Release** du dépôt (onglet *Releases*). PresentMon y est intégré et son empreinte est vérifiée au build.
3. Double-clique sur l'exe (UAC). L'assistant demande l'URL, la clé et le token, puis pose deux questions :
   - autoriser les **actions à distance** (Boost, benchmark, mode jeu, installation Steam) ?
   - autoriser les **mises à jour de pilotes** depuis le site ?
   - activer les **mises à jour automatiques de l'agent** (oui par défaut) ?
   
   Il installe ensuite le service et l'overlay, qui est aussi l'icône de notifications dans la barre des tâches.

En ligne de commande :

```powershell
.\PcMonitorAgent.exe setup --url https://xxxx.supabase.co --key <clé publique> --token pcm_... --allow-remote --allow-drivers
```

```powershell
.\PcMonitorAgent.exe install
```

Autres commandes : `test`, `run`, `status`, `uninstall`. Option `--no-auto-update` pour refuser les mises à jour automatiques.

### 6. Publier une nouvelle version de l'agent (plus besoin de tout réinstaller)
À partir de la v2.4.0, l'agent se met à jour **tout seul** :
1. Sur GitHub : *Releases → Draft a new release → Choose a tag* → tape `agent-v2.5.0` (un numéro plus grand que le précédent, format `X.Y.Z`) → *Create new tag* → *Publish release*. Le workflow compile l'exe, y inscrit la version du tag et attache `PcMonitorAgent.exe` et son `.sha256` à la Release (5 à 10 min).
2. Chaque PC vérifie toutes les 6 h (jamais pendant une partie ni un Boost) et s'installe la nouvelle version.
3. Pour ne pas attendre : page de la machine → pastille **« Mise à jour dispo »** → *Réglages → Version de l'agent → Mettre à jour* (propriétaire ou admin), ou **Déploiement → Mettre à jour l'agent** pour tout le parc d'un coup.

Ce que fait l'agent : il lit la dernière Release du dépôt **figé dans l'exe à la compilation**, n'accepte qu'une version strictement plus récente, télécharge l'exe depuis `github.com/<dépôt>/releases/download/…` uniquement, vérifie l'empreinte SHA-256 et la version inscrite dans l'exe, remplace le fichier, redémarre le service et relance l'overlay. Si la nouvelle version ne démarre pas dans les 90 s, il **revient automatiquement** à l'ancienne. Journal : `%ProgramData%\PcMonitorAgent\update\update.log`.

Les agents antérieurs à la v2.4.0 n'ont pas cet updater : il faut les réinstaller **une dernière fois** à la main (même token, la configuration est réécrite).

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
| **Prise de contrôle des PC via le panneau** | Les commandes forment une **liste fermée** : Boost, benchmark, test de débit, mode jeu, rescan, installation Steam par AppID numérique, recherche et installation de pilotes Windows Update. Aucune exécution arbitraire n'existe, même pour un admin. Seuls le propriétaire du PC et l'admin peuvent les envoyer, et le PC doit les avoir acceptées localement (refusé par défaut, avec une option séparée pour les pilotes) |
| Pote malveillant | Il ne peut ni booster, ni mettre à jour, ni inscrire à un défi le PC d'un autre. Il ne voit ni ses processus ni son IP. Le chat est limité en débit et affiché en texte brut |
| Mise à jour piégée | Source unique figée dans l'exe (Releases GitHub du dépôt), HTTPS, URL vérifiée, empreinte SHA-256, version de l'exe contrôlée, jamais de retour à une version plus ancienne, retour arrière si échec. La commande `agent_update` ne prend **aucun argument** : impossible de lui faire télécharger autre chose. Limite : quelqu'un qui contrôlerait ton compte GitHub pourrait publier une Release (l'exe n'est pas signé) — active l'A2F sur GitHub |
| Notifications détournées | La fonction `push` n'envoie qu'aux services push officiels (Apple, Google, Mozilla, Microsoft : liste vérifiée en base et dans la fonction), uniquement des messages chiffrés de bout en bout pour l'appareil (RFC 8291). Elle n'est déclenchée qu'avec un secret partagé généré par la base, jamais affiché. Clé privée VAPID uniquement dans les secrets Supabase |
| Spam de pings | Limites côté serveur (6/min, 1 toutes les 10 s et 20/h vers la même personne), 60 caractères, caractères de contrôle et d'inversion de texte retirés, pause ou coupure par le destinataire, file limitée à 5 sur le PC. On ne voit que les pings qu'on a envoyés ou reçus |
| Téléphone perdu (« rester connecté ») | Option volontaire, 30 jours maximum. Le mot de passe + l'A2F restent nécessaires pour toute nouvelle connexion ; l'admin peut désactiver le compte à tout moment |
| Pilote piégé | Seules les mises à jour présentes dans la liste Windows Update **de ce PC** (identifiants vérifiés côté serveur, puis recherchés à nouveau par l'agent dans Windows Update) peuvent être installées |
| Mode jeu détourné | Noms de processus validés côté serveur et côté agent. Les processus système, anti-triches, Steam et l'agent lui-même ne peuvent jamais être suspendus ni fermés |
| Vol du token d'un agent | 256 bits, stocké **haché** dans une table illisible ; révocable et régénérable. Sur le PC : chiffré par DPAPI dans un dossier réservé à SYSTEM et aux Administrateurs |
| Faux agent | Il ne peut écrire que pour sa propre machine : tailles plafonnées, débit limité, valeurs filtrées, horodatage fait par le serveur, types d'événements en liste fermée |
| Attaque réseau sur le PC | Aucun port ouvert : HTTPS sortant uniquement. Le canal local de l'overlay est en sortie seule |
| Fuite du webhook Discord | Stocké côté serveur, jamais renvoyé au navigateur (seulement ses 6 derniers caractères) ; seules les URL `discord.com/api/webhooks/…` sont acceptées |
| XSS (nom de processus ou de jeu piégé) | Aucune insertion HTML (vérifié avec un nom de processus piégé). CSP stricte, scripts et polices hébergés dans le dépôt |
| Clickjacking / session oubliée | Refus d'affichage dans une iframe. Session en `sessionStorage`, déconnexion après 15 min d'inactivité |
| Traçabilité | Journal d'audit des actions d'administration, des politiques et des commandes |

Le schéma social a été testé sur PostgreSQL 16 :
- un pote ne peut ni booster, ni installer de pilote, ni inscrire à un défi le PC d'un autre ;
- la vue sociale ne contient ni les processus ni l'IP ;
- un pilote non proposé par Windows Update est refusé ;
- la limite de 3 PC par personne est appliquée ;
- les notifications « qui est chaud ? » arrivent à l'agent ;
- un défi démarre à l'heure prévue ;
- badges, titres, récap et Wrapped sont calculés correctement.

Le schéma v2 (base) a lui aussi été testé sur PostgreSQL 16 :
- sans A2F, rien n'est visible ;
- un lecteur n'a accès qu'à ses machines ;
- une commande hors liste est refusée, même pour un admin ;
- une URL de webhook autre que Discord est refusée ;
- les réglages ne sont pas lisibles via l'API ;
- les politiques hostiles sont nettoyées ;
- le PC est marqué hors ligne et Discord est déclenché.

### Limites à connaître
- **Non testé sur un vrai PC Windows** dans ce dépôt. Le code compile sans avertissement (cross-compilation) et la logique est couverte par des tests, mais l'appel aux capteurs, à PresentMon, à ETW, au Wi-Fi et à WMI n'a pas pu être exécuté ici. Lance d'abord `PcMonitorAgent.exe test`, puis `run` pour voir le journal.
- **Notifications et pings non testés sur un vrai téléphone ni sur Windows** : le chiffrement des notifications a été vérifié contre la bibliothèque de référence (`http_ece` / `web-push`), et le site installable, les réglages et l'envoi de pings ont été testés dans un navigateur (iPhone et Android simulés). L'envoi réel vers Apple/Google et la bannière dans l'overlay n'ont pas pu être exécutés ici : fais un test avec « M'envoyer un test » et un ping entre deux potes.
- **Mise à jour automatique non testée sur Windows** : renommage de l'exe en cours d'exécution, redémarrage du service et retour arrière compilent, mais n'ont pas pu être exécutés ici. Teste-la d'abord sur ton PC avant de compter dessus pour les potes.
- **Pilotes et Boost non testés sur Windows** : l'API Windows Update (COM) et le vidage de la mémoire en veille compilent, mais n'ont pas pu être exécutés ici. Fais un premier essai avec « Chercher maintenant » sur ton propre PC.
- Le statut AFK et les notifications sur le PC ont besoin de l'overlay (lancé à l'ouverture de session). Sans lui, le PC apparaît « en ligne » et les notifications n'arrivent que sur le site et sur Discord.
- Les badges et le récap ont besoin de `pg_cron`. Sinon, l'admin peut les lancer à la main (*Utilisateurs & agents → Discord → Publier le récap maintenant*).
- L'**overlay** s'affiche par-dessus les jeux en plein écran fenêtré, sans bordure, ou en plein écran « optimisé » par Windows (le cas de la plupart des jeux récents). En **plein écran exclusif**, aucune fenêtre ne peut s'afficher sans s'injecter dans le jeu, ce qui fait bannir par les anti-triches : l'agent détecte ce mode et affiche une notification pour passer le jeu en « sans bordure ». Réglages par clic droit sur l'icône PC Monitor près de l'horloge : affichage auto / toujours / masqué, position, taille compacte.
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
