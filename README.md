# PC Monitor

**Vends ton PC sans bluff, sache ce qu'il vaut, et booste-le quand tu joues.**

Un petit agent Windows installé sur le PC + un site (GitHub Pages) au design « liquid glass ».
Trois fonctions, rien d'autre :

| | |
|---|---|
| **Certificat de santé pour la revente** | L'agent analyse le PC (santé des disques, usure de la batterie, Windows activé, températures pendant un test de charge, performances). Tu obtiens un **lien public** à coller dans ton annonce Leboncoin / Vinted / Back Market. L'acheteur voit une page vérifiée : les données viennent du PC lui-même, le vendeur ne peut pas les modifier. |
| **Combien vaut mon PC ?** | Estimation de revente **au prix du marché du jour** (l'IA Gemini cherche les annonces et ventes actuelles de ton modèle), avec une estimation de repère hors ligne, détail pièce par pièce, effet de l'état mesuré ; **meilleure upgrade pour ton budget** (neuf ou occasion, gain estimé, revente de l'ancienne pièce déduite) et **dates de fin de garantie**. |
| **Boost** | Un bouton : le PC se consacre au jeu ou à l'appli au premier plan (priorité, mémoire libérée, applis de fond et synchronisations en pause, alimentation max). Tout est restauré à l'arrêt. |

Et l'essentiel autour : comptes avec **A2F obligatoire**, profil (ajout de PC, mot de passe), administration (utilisateurs, PC, journal d'audit), appli installable sur téléphone, mise à jour automatique de l'agent.

| Dossier | Contenu |
|---|---|
| `agent/` | Agent Windows (.NET 8, un seul `.exe` autonome) et sa logique testée (`Core`, `Tests`) |
| `web/` | Le site : `index.html` (app), `certificat.html` (page publique), `data/prices.json` (prix du marché) |
| `supabase/migrations` | `0001` → `0010`, à exécuter dans l'ordre |
| `supabase/functions/admin-users` | Gestion des comptes (clé service, côté serveur uniquement) |
| `supabase/functions/estimate` | Prix du marché du jour par l'IA Gemini (recherche Google en direct) |

---

## Comment ça marche

### Le certificat
1. Sur la fiche du PC → **Certificat** → **Analyser mon PC** (~1 min). L'agent relève :
   - les disques : compteurs de fiabilité Windows (usure %, heures d'utilisation, erreurs non corrigées, état) ;
   - la batterie des portables : capacité actuelle / d'origine, cycles ;
   - Windows : édition et activation ; fabricant, modèle, numéro de série ;
   - les températures au repos puis **pendant un test de charge** (benchmark processeur, mémoire, disque) et un éventuel bridage thermique.
2. **Créer le lien public** (avec une note facultative, marquée « déclaration du vendeur, non vérifiée », et l'estimation de prix si tu veux).
3. La page `certificat.html#<identifiant>` est lisible **sans compte**, 30 jours, désactivable à tout moment. Elle montre un score de santé, les points vérifiés, la fiche technique et explique à l'acheteur comment vérifier (fin du numéro de série à comparer avec l'étiquette du PC, refaire l'analyse devant lui…).

Le certificat est une **copie figée** construite côté serveur à partir des seules données envoyées par l'agent. Il n'affiche jamais le nom du PC, l'adresse IP, le compte Windows ni le numéro de série complet.

### Le prix du marché du jour (IA Gemini)
Sur l'onglet **Valeur**, le bouton **« Vérifier le prix du marché du jour »** demande à Gemini, avec une **recherche Google en direct**, le prix de revente actuel du PC : annonces et ventes récentes du même modèle (Leboncoin, eBay, Back Market…), prix d'occasion de chaque pièce, état mesuré pris en compte. Tu obtiens une fourchette, une explication, les annonces comparables trouvées et les sources (liens).
- Seule la **configuration** du PC est envoyée à Google (processeur, carte graphique, mémoire, disques, modèle, état) : jamais son nom, l'adresse IP ni le numéro de série.
- La réponse est validée (montants bornés, textes nettoyés) puis gardée **3 jours** ; le certificat de revente reprend l'estimation si elle a moins de 7 jours.
- Limites : une estimation toutes les 2 minutes par PC, 20 par jour et par personne.

### L'estimation de repère (sans IA)
- **Les prix** sont dans **`web/data/prices.json`** : 84 cartes graphiques (avec leur mémoire vidéo), 29 cartes de portables, 82 processeurs, la mémoire et le stockage. Ils sont **recalés sur le marché de fin novembre 2026** : ventes d'occasion constatées, prix neufs de rue et annonces en France.
- **Pénurie de mémoire prise en compte** : en 2026 la RAM (≈ 10 €/Go en DDR5 d'occasion, 5 €/Go en DDR4), les SSD (≈ 180 € le To neuf) et les cartes graphiques avec beaucoup de mémoire vidéo (RTX 3090/4090, 16 Go et plus) ont fortement augmenté. La valeur de chaque carte tient compte de sa quantité de mémoire vidéo.
- **PC fixe** : somme des pièces (processeur, carte graphique, mémoire, stockage, reste du PC selon la plateforme), ajustée selon l'état mesuré (disque défaillant ou usé, surchauffe, Windows non activé).
- **Portable** : valeur d'un portable d'occasion équipé de la même carte graphique (ou selon l'année pour les portables sans carte dédiée), plus la mémoire au-delà de 16 Go et le SSD au-delà de 512 Go, moins l'usure de la batterie.
- **Mise à jour** : le marché bouge vite en ce moment. Pour recaler les prix, modifie `web/data/prices.json` (ou demande-le-moi) : le site le relit à chaque visite, sans rien redéployer côté Supabase.

### La meilleure upgrade
Un modèle d'équilibre processeur / carte graphique estime le gain en jeu de chaque pièce compatible (même socket pour le processeur), dans ton budget (neuf ou occasion, au choix), en déduisant la revente de l'ancienne pièce. Il propose aussi un SSD si le PC démarre sur un disque dur, de la mémoire sous 16 Go, ou un changement de plateforme quand le socket est en fin de vie. Sur un portable : uniquement mémoire et SSD.

### Le journal en direct
Sur la fiche du PC (onglet **Aperçu**), le **journal en direct** montre, toutes les 3 secondes :
- les actions envoyées depuis le site (mise à jour de l'agent, Boost, analyse…) et leur suivi : en attente, reçue par le PC, terminée, échec avec la raison ;
- les messages de l'agent : démarrage, commande reçue, téléchargement et vérification d'une mise à jour, redémarrage, retour arrière éventuel, erreurs de connexion.

Visible seulement par le propriétaire du PC et l'admin, conservé 7 jours. Les messages de l'agent demandent la version **2.7.0** (Release `agent-v2.7.0`) et la migration `0010_agent_logs.sql`.

### La garantie
Avec la date d'achat (et neuf / occasion pro / entre particuliers) : garantie légale de conformité (2 ans en neuf), garanties habituelles des pièces pour un PC monté, garantie constructeur pour les PC de marque, avec le lien du site du fabricant et le numéro de série (visible par toi seul). Sans date : estimation d'après la date du BIOS.

---

## Installation

### 1. Supabase
1. Crée un projet sur [supabase.com](https://supabase.com) (région Europe conseillée).
2. **SQL Editor** : exécute dans l'ordre `0001_init.sql` → `0010_agent_logs.sql`. Pour une base déjà en place, exécute seulement les nouvelles. `0008` retire le relevé eBay ajouté par `0007` : si tu as déjà exécuté `0007`, exécute `0008` ; sinon les deux s'annulent. Toutes sauf 0001 peuvent être rejouées sans risque. Vérifie que `pg_cron` et `pg_net` sont actifs (**Database → Extensions**).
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

### 3. Prix du marché du jour (Gemini)
1. Crée une clé sur [Google AI Studio](https://aistudio.google.com/apikey) (**Get API key**, gratuite, immédiate).
2. Supabase → *Edge Functions → Secrets* : `GEMINI_API_KEY` = ta clé. Modèle utilisé : **Gemini 3.5 Flash-Lite** (puis 3.5 Flash si besoin ; le nom exact est trouvé automatiquement). Sur Gemini 3.5, la recherche Google demande d'**activer la facturation** dans Google AI Studio (quelques centimes par estimation). Facultatif : `GEMINI_MODEL` pour forcer un modèle précis.
3. Déploie la fonction (ou colle `supabase/functions/estimate/index.ts` dans *Deploy a new function* → nom `estimate`) :

```bash
supabase functions deploy estimate
```

Sans cette étape, le site affiche seulement l'estimation de repère.

### 4. Premier administrateur
Dans **Authentication → Users → Add user**, crée ton compte avec *Auto Confirm User*. Puis, dans le SQL Editor :

```sql
update public.profiles set role = 'admin' where email = 'ton@email.fr';
```

### 5. Site sur GitHub Pages
1. Renseigne `web/js/config.js` (URL + clé publique).
2. **Settings → Pages → Source : GitHub Actions**. Chaque push sur `main` redéploie le site.
3. À la première connexion, configure l'A2F (QR code).

### 6. Agent sur chaque PC
1. Sur le site : **Profil → Mes PC → Ajouter** (3 PC maximum). Un code s'affiche une seule fois.
2. Télécharge `PcMonitorAgent.exe` dans la dernière **Release** du dépôt.
3. Double-clique (UAC) : l'assistant demande l'URL, la clé et le code. Réponds « o » aux **actions à distance** pour pouvoir utiliser le Boost.

L'analyse pour le certificat ne demande pas les actions à distance : elle ne fait que lire l'état du PC et lancer un test de charge.

### 7. Nouvelle version de l'agent
*Releases → Draft a new release* → tag `agent-vX.Y.Z` (plus grand que le précédent) → *Publish*. Le workflow compile l'exe et l'attache à la Release ; chaque PC s'installe la nouvelle version tout seul (vérification toutes les 6 h), ou tout de suite via **Fiche du PC → Aperçu → Version de l'agent → Mettre à jour**. Empreinte SHA-256 vérifiée, retour automatique à l'ancienne version si la nouvelle ne démarre pas.

**Cette version demande l'agent `2.6.0`** (analyse de santé) : publie la Release `agent-v2.6.0`.

---

## Sécurité

| Menace | Protection |
|---|---|
| Inscription d'un inconnu | Inscriptions fermées : seul un admin crée les comptes |
| Mot de passe volé | **A2F obligatoire** : toutes les règles d'accès exigent une session `aal2` |
| Faux certificat | Les mesures viennent uniquement de l'agent (authentifié par son code secret, stocké haché) ; le certificat est figé côté serveur, champ par champ (liste fermée), et le vendeur ne peut qu'ajouter une note signalée comme non vérifiée. La fin du numéro de série permet à l'acheteur de vérifier qu'il s'agit bien de la machine |
| Fuite de données via le lien public | Identifiant aléatoire de 128 bits, 30 jours maximum, désactivable, lecture uniquement via une fonction qui renvoie ce seul certificat. Ni nom du PC, ni IP, ni compte, ni numéro de série complet |
| Abus de l'estimation IA | La fonction `estimate` demande à la base, avec le jeton de l'utilisateur, s'il contrôle ce PC (propriétaire ou admin, A2F) et applique les limites ; la clé Gemini reste dans les secrets Supabase ; seule la configuration du PC est envoyée |
| Prise de contrôle des PC | Commandes en **liste fermée** (Boost, analyse, mise à jour de l'agent…), sans argument libre ; seuls le propriétaire et l'admin peuvent les envoyer ; le Boost exige l'accord donné sur le PC lui-même |
| Vol du code d'un PC | Stocké **haché** ; sur le PC, chiffré par DPAPI dans un dossier réservé à SYSTEM et aux Administrateurs ; régénérable à tout moment |
| XSS | Aucune insertion HTML (tout passe par `textContent`), CSP stricte, scripts et polices hébergés dans le dépôt |
| Clickjacking / session oubliée | Refus d'affichage dans une iframe. Session limitée à l'onglet et coupée après 15 min d'inactivité, sauf si tu choisis « rester connecté » (30 jours, sur ton appareil) |

### Limites à connaître
- **Non testé sur un vrai PC Windows** dans ce dépôt : le code compile et la logique (estimation, garantie, score, certificat en base) est testée, mais les lectures Windows (compteurs de fiabilité des disques, batterie, activation) n'ont pas pu être exécutées ici. Fais une première analyse sur ton propre PC.
- Certains disques (vieux SATA, contrôleurs RAID, clés USB) ne remontent pas leur usure à Windows : la ligne indique alors seulement « aucun problème signalé ».
- L'**estimation IA** dépend de ce que Google trouve : pour un modèle rare, elle peut être moins précise (l'indice de fiabilité le signale). Vérifie toujours quelques annonces avant de fixer ton prix.
- Les **prix de repère sont des moyennes du marché** à une date donnée (`updated` dans `prices.json`) : ils ne remplacent pas un coup d'œil aux annonces du moment, et l'état esthétique comme les accessoires ne sont pas mesurables.
- La garantie constructeur exacte dépend du modèle : le site donne le lien et le numéro de série pour la vérifier.
- L'exe n'est **pas signé** : SmartScreen affichera un avertissement. Vérifie l'empreinte SHA-256 de la Release.
- Les données des anciennes fonctions (QG entre potes, pings, statistiques de jeu) restent dans la base mais ne sont plus affichées.

---

## Développement

```bash
dotnet test agent/Tests/PcMonitor.Tests.csproj
```

```bash
dotnet publish agent/Agent/PcMonitorAgent.csproj -c Release -o out
```
