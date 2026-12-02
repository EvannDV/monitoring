# PC Monitor

**Vends ton PC sans bluff, sache ce qu'il vaut, et booste-le quand tu joues.**

Un petit agent Windows installé sur le PC + un site (GitHub Pages) au design « liquid glass ».
Trois fonctions, rien d'autre :

| | |
|---|---|
| **Certificat de santé pour la revente** | L'agent analyse le PC (santé des disques, usure de la batterie, Windows activé, températures pendant un test de charge, performances). Tu obtiens un **lien public** à coller dans ton annonce Leboncoin / Vinted / Back Market. L'acheteur voit une page vérifiée : les données viennent du PC lui-même, le vendeur ne peut pas les modifier. |
| **Combien vaut mon PC ?** | Estimation de revente **aux prix actuels du marché** (annonces d'occasion en cours sur eBay France, relevées chaque jour), détail pièce par pièce, effet de l'état mesuré ; **meilleure upgrade pour ton budget** (neuf ou occasion, gain estimé, revente de l'ancienne pièce déduite) et **dates de fin de garantie**. |
| **Boost** | Un bouton : le PC se consacre au jeu ou à l'appli au premier plan (priorité, mémoire libérée, applis de fond et synchronisations en pause, alimentation max). Tout est restauré à l'arrêt. |

Et l'essentiel autour : comptes avec **A2F obligatoire**, profil (ajout de PC, mot de passe), administration (utilisateurs, PC, journal d'audit), appli installable sur téléphone, mise à jour automatique de l'agent.

| Dossier | Contenu |
|---|---|
| `agent/` | Agent Windows (.NET 8, un seul `.exe` autonome) et sa logique testée (`Core`, `Tests`) |
| `web/` | Le site : `index.html` (app), `certificat.html` (page publique), `data/prices.json` (table des prix) |
| `supabase/migrations` | `0001` → `0007`, à exécuter dans l'ordre |
| `supabase/functions/admin-users` | Gestion des comptes (clé service, côté serveur uniquement) |
| `supabase/functions/market` | Relevé des prix du marché (API officielle eBay) |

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

### L'estimation de valeur : les prix du marché
- **Source** : l'API officielle d'eBay (« Browse API »), annonces d'occasion **à prix fixe en cours sur eBay France**. Leboncoin n'a pas d'API publique et interdit la collecte automatique de ses annonces.
- **Relevé quotidien** (fonction `market`, lancée toutes les 2 h par la base, 40 pièces à chaque fois) des 84 cartes graphiques et 82 processeurs suivis : prix médian d'occasion et, pour les pièces encore vendues, prix médian du neuf.
- **Annonces écartées** : boîte vide, pièce HS ou « pour pièces », accessoire (ventilateur, backplate…), PC complet ou kit, autre variante du modèle (une « RTX 4070 Ti » ne compte pas pour une « RTX 4070 »), portables pour les cartes de bureau. Les prix aberrants sont retirés avant de calculer la médiane, et il faut au moins 5 annonces.
- **Prix de vente réaliste** = 90 % de la médiane des annonces (une annonce se vend en général un peu sous son prix affiché).
- **Portables** : le site cherche le **modèle exact** (« Lenovo Legion 5 16IRH8 ») la première fois qu'on ouvre l'onglet Valeur ; le résultat est gardé 3 jours.
- PC fixe : somme des pièces (processeur et carte graphique au prix du marché ; mémoire, stockage et reste du PC d'après la table), ajustée selon l'état mesuré (disque défaillant ou usé, surchauffe, Windows non activé).
- **Secours** : sans relevé récent ou avec trop peu d'annonces, la pièce est estimée avec **`web/data/prices.json`**, et le site l'indique (« table » au lieu de « marché (N annonces) »).

### La meilleure upgrade
Un modèle d'équilibre processeur / carte graphique estime le gain en jeu de chaque pièce compatible (même socket pour le processeur), dans ton budget, aux prix du marché (neuf ou occasion, au choix), en déduisant la revente de l'ancienne pièce. Il propose aussi un SSD si le PC démarre sur un disque dur, de la mémoire sous 16 Go, ou un changement de plateforme quand le socket est en fin de vie. Sur un portable : uniquement mémoire et SSD.

### La garantie
Avec la date d'achat (et neuf / occasion pro / entre particuliers) : garantie légale de conformité (2 ans en neuf), garanties habituelles des pièces pour un PC monté, garantie constructeur pour les PC de marque, avec le lien du site du fabricant et le numéro de série (visible par toi seul). Sans date : estimation d'après la date du BIOS.

---

## Installation

### 1. Supabase
1. Crée un projet sur [supabase.com](https://supabase.com) (région Europe conseillée).
2. **SQL Editor** : exécute dans l'ordre `0001_init.sql`, `0002_gaming.sql`, `0003_social.sql`, `0004_update.sql`, `0005_pings_push.sql`, `0006_resale.sql`, `0007_market.sql`. Pour une base déjà en place : exécute seulement les nouvelles (ici **`0006_resale.sql`** puis **`0007_market.sql`**). Toutes sauf 0001 peuvent être rejouées sans risque. Vérifie que `pg_cron` et `pg_net` sont actifs (**Database → Extensions**).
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

### 3. Prix du marché (eBay)
1. Crée un compte gratuit sur [developer.ebay.com](https://developer.ebay.com/), puis une application et son jeu de clés **Production** : note l'**App ID** et le **Cert ID**. (eBay demande aussi de choisir, pour les notifications de suppression de compte, l'option « je ne stocke pas de données d'utilisateurs eBay » : c'est le cas, seuls des prix sont gardés.)
2. Supabase → *Edge Functions → Secrets* : `EBAY_CLIENT_ID` = App ID, `EBAY_CLIENT_SECRET` = Cert ID.
3. Déploie la fonction :

```bash
supabase functions deploy market
```

4. Sur le site : **Admin → Prix du marché → Activer le relevé**. Les premiers prix arrivent dans la minute, tout le catalogue dans la journée.

Sans cette étape, le site fonctionne avec la table de référence `web/data/prices.json`.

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
| Abus de la fonction de prix | Le relevé automatique n'est accepté qu'avec un secret généré par la base ; la recherche d'un portable exige un compte actif avec A2F et son résultat est mis en cache 3 jours. Les clés eBay restent dans les secrets Supabase. La table des prix ne contient aucune donnée personnelle |
| Prise de contrôle des PC | Commandes en **liste fermée** (Boost, analyse, mise à jour de l'agent…), sans argument libre ; seuls le propriétaire et l'admin peuvent les envoyer ; le Boost exige l'accord donné sur le PC lui-même |
| Vol du code d'un PC | Stocké **haché** ; sur le PC, chiffré par DPAPI dans un dossier réservé à SYSTEM et aux Administrateurs ; régénérable à tout moment |
| XSS | Aucune insertion HTML (tout passe par `textContent`), CSP stricte, scripts et polices hébergés dans le dépôt |
| Clickjacking / session oubliée | Refus d'affichage dans une iframe. Session limitée à l'onglet et coupée après 15 min d'inactivité, sauf si tu choisis « rester connecté » (30 jours, sur ton appareil) |

### Limites à connaître
- **Non testé sur un vrai PC Windows** dans ce dépôt : le code compile et la logique (estimation, garantie, score, certificat en base) est testée, mais les lectures Windows (compteurs de fiabilité des disques, batterie, activation) n'ont pas pu être exécutées ici. Fais une première analyse sur ton propre PC.
- Certains disques (vieux SATA, contrôleurs RAID, clés USB) ne remontent pas leur usure à Windows : la ligne indique alors seulement « aucun problème signalé ».
- Les prix viennent des **annonces en cours**, pas des ventes conclues (eBay réserve l'historique des ventes à ses partenaires) : d'où la décote de 10 %. Une seule plateforme (eBay France) : les prix de Leboncoin peuvent être un peu différents. L'état esthétique et les accessoires ne sont pas mesurables.
- Le relevé eBay n'a **pas pu être testé ici** (pas de clés eBay dans cet environnement) : le filtrage des annonces et le calcul des médianes sont testés sur des titres réalistes, mais regarde l'onglet *Admin → Prix du marché* après le premier relevé pour vérifier que les prix sont cohérents.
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
