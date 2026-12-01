# PC Monitor

Panneau web de supervision de tes PC Windows : températures, charge CPU/GPU, RAM, disques, réseau, ventilateurs, tensions, processus… Les mesures sont envoyées par un petit agent `.exe` installé en service Windows.

```
 ┌──────────────────────┐   HTTPS sortant uniquement    ┌───────────────────────────┐
 │  PC Windows          │  ───────────────────────────▶ │  Supabase                 │
 │  PcMonitorAgent.exe  │   token 256 bits (haché)      │  Postgres + RLS + Auth    │
 │  (service, SYSTEM)   │                               │  A2F TOTP obligatoire     │
 └──────────────────────┘                               │  Edge Function (admin)    │
                                                        └─────────────▲─────────────┘
                                                                      │ HTTPS (JWT aal2)
                                                        ┌─────────────┴─────────────┐
                                                        │  Panneau web statique     │
                                                        │  GitHub Pages             │
                                                        └───────────────────────────┘
```

**Pourquoi Supabase ?** GitHub Pages n'héberge que des fichiers statiques : il ne peut ni authentifier, ni stocker, ni vérifier quoi que ce soit. Supabase (offre gratuite suffisante) fournit l'authentification avec A2F, la base de données et les contrôles d'accès côté serveur. Le panneau sur GitHub Pages n'est qu'une interface : **toute la sécurité est appliquée côté serveur**.

| Dossier | Contenu |
|---|---|
| `agent/` | Agent Windows en C# / .NET 8 (LibreHardwareMonitor), compilé en un seul `.exe` autonome |
| `web/` | Panneau web (HTML/CSS/JS sans framework, aucun script tiers) publié sur GitHub Pages |
| `supabase/migrations/` | Schéma SQL : tables, RLS, fonctions d'administration, réception des mesures |
| `supabase/functions/admin-users/` | Edge Function de gestion des comptes (création, désactivation, réinitialisation A2F…) |
| `.github/workflows/` | Déploiement automatique du panneau + compilation de l'agent |

---

## Installation pas à pas

### 1. Créer le projet Supabase

1. Crée un compte sur [supabase.com](https://supabase.com), puis un projet (région Europe conseillée). Choisis un mot de passe de base de données fort.
2. **SQL Editor** → *New query* → colle tout le contenu de `supabase/migrations/0001_init.sql` → *Run*.
3. **Authentication → Sign In / Providers** :
   - **désactive** *Allow new users to sign up* (indispensable : seul un admin crée les comptes) ;
   - Email : laisse activé.
4. **Authentication → Multi-Factor** : vérifie que **TOTP** est activé (c'est le cas par défaut).
5. **Authentication → Attack Protection / Password** : longueur minimale **12**, exige minuscules + majuscules + chiffres + symboles. Active la protection contre les mots de passe divulgués si ton offre le permet.
6. **Authentication → URL Configuration** : *Site URL* = `https://<ton-user>.github.io/<ton-repo>/`.
7. **Project Settings → API Keys** : note l'**URL du projet** et la **clé publique** (`anon` ou `sb_publishable_…`).
   ⚠️ Ne copie **jamais** la clé `service_role` / `sb_secret_…` ailleurs que dans Supabase.

### 2. Déployer l'Edge Function de gestion des utilisateurs

Avec la [CLI Supabase](https://supabase.com/docs/guides/cli) :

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

`ALLOWED_ORIGIN` est l'**origine seule** (sans chemin, sans `/` final). Seul le panneau pourra appeler la fonction.

> Si la fonction répond 401 alors que tu es bien connecté (nouvelles clés JWT asymétriques), redéploie avec `--no-verify-jwt` : la fonction vérifie elle-même le jeton et le rôle admin + A2F en base.

### 3. Créer le premier administrateur

1. **Authentication → Users → Add user → Create new user** : ton e-mail, un mot de passe fort, coche *Auto Confirm User*.
2. **SQL Editor** :
   ```sql
   update public.profiles set role = 'admin' where email = 'ton@email.fr';
   ```

Les autres comptes se créent ensuite depuis le panneau.

### 4. Publier le panneau sur GitHub Pages

1. Renseigne `web/js/config.js` avec l'URL et la clé **publique** du projet.
2. Crée un dépôt GitHub et pousse ce projet sur `main`.
3. **Settings → Pages → Build and deployment → Source : GitHub Actions**.
4. Le workflow *Déployer le panneau* publie `web/` à chaque modification. Il refuse de publier si `config.js` n'est pas rempli ou contient une clé secrète.

À la première connexion, le panneau impose la configuration de l'A2F (QR code à scanner avec Google Authenticator, Microsoft Authenticator, Aegis, Bitwarden…).

### 5. Installer l'agent sur un PC

1. Dans le panneau : **Administration → Agents → Ajouter une machine**. Un token `pcm_…` s'affiche **une seule fois** : copie-le.
2. Récupère `PcMonitorAgent.exe` :
   - onglet **Actions** du dépôt → workflow *Compiler l'agent Windows* → artefact `PcMonitorAgent` ;
   - ou crée un tag `agent-v1.0.0` pour obtenir une **Release** avec l'exe et son empreinte SHA-256.
3. Double-clique sur l'exe (il demande les droits administrateur). L'assistant demande l'URL, la clé publique et le token, puis installe et démarre le service **PC Monitor Agent**.

En ligne de commande (PowerShell administrateur) :

```powershell
.\PcMonitorAgent.exe setup --url https://xxxx.supabase.co --key <clé publique> --token pcm_...
```

```powershell
.\PcMonitorAgent.exe install
```

Autres commandes : `test` (affiche une mesure sans l'envoyer), `run` (mode console pour déboguer), `status`, `uninstall`. Options de `setup` : `--interval 5` (secondes, 2 à 300) et `--no-processes` (n'envoie pas la liste des processus).

> **Températures CPU absentes ?** LibreHardwareMonitor passe par le pilote [PawnIO](https://pawnio.eu) pour lire certains capteurs. Installe-le puis redémarre le service (`sc stop PcMonitorAgent` puis `sc start PcMonitorAgent`).
>
> **Avertissement SmartScreen :** l'exe n'est pas signé numériquement. Vérifie son empreinte SHA-256 avec celle publiée dans la Release.

---

## Gestion des utilisateurs

Dans **Administration → Utilisateurs** :

- **Créer** un compte (Lecteur ou Admin). Un mot de passe provisoire de 20 caractères s'affiche une fois. À sa première connexion, l'utilisateur configure son A2F puis choisit son propre mot de passe.
- **Rôle** : un *Admin* voit toutes les machines et administre. Un *Lecteur* ne voit que les machines qui lui sont attribuées (bouton *machine(s)…*).
- **Réinit. mot de passe** : nouveau mot de passe provisoire.
- **Réinit. A2F** : téléphone perdu. L'utilisateur reconfigurera l'A2F à sa prochaine connexion.
- **Désactiver** : accès coupé immédiatement (bannissement Auth + blocage par la RLS).
- **Supprimer** : confirmation en retapant l'e-mail.
- Un admin ne peut ni se désactiver, ni se supprimer, ni se rétrograder lui-même.

**Agents** : renommer, régénérer le token (l'ancien cesse aussitôt de fonctionner), révoquer, supprimer.
**Journal d'audit** : chaque action d'administration est horodatée avec son auteur.

---

## Sécurité : ce qui est en place

| Menace | Protection |
|---|---|
| Inscription d'un inconnu | Inscriptions désactivées, comptes créés uniquement par un admin |
| Mot de passe volé | **A2F TOTP obligatoire**. Toutes les règles d'accès (RLS) exigent une session `aal2` : sans second facteur, la base ne renvoie **rien**, même via l'API directe |
| Élévation de privilèges | Aucune écriture directe sur les tables. Les écritures passent par des fonctions qui revérifient en base « admin + A2F + compte actif ». Le droit `EXECUTE` est retiré par défaut |
| Lecteur curieux | RLS : un lecteur ne voit que ses machines, pas les autres comptes ni l'audit |
| Vol du token d'un agent | Token aléatoire de 256 bits, stocké uniquement **haché (SHA-256)** dans une table illisible via l'API. Révocable et régénérable. Sur le PC, il est **chiffré par DPAPI** dans un dossier réservé à SYSTEM et aux Administrateurs |
| Agent compromis / faux agent | Il ne peut qu'**envoyer** des mesures pour sa propre machine : taille limitée (128 Ko), débit limité, valeurs filtrées, horodatage fait par le serveur |
| Attaque sur le PC via l'agent | Aucun port ouvert, aucune commande reçue : connexions **sortantes HTTPS uniquement**. Binaire installé dans `Program Files` (non modifiable sans droits admin) |
| XSS (ex. nom de processus piégé) | Aucune insertion HTML : tout est inséré en texte. CSP stricte : aucun script inline ni tiers, connexions limitées à `*.supabase.co`. Bibliothèque Supabase hébergée dans le dépôt (pas de CDN) |
| Clickjacking | Le panneau refuse de s'afficher dans une iframe |
| Session oubliée | Session en `sessionStorage` (fermer l'onglet déconnecte). Déconnexion après 15 min d'inactivité |
| Abus de la fonction d'admin | CORS limité à l'origine du panneau. Contrôle admin + A2F fait en base. Clé `service_role` uniquement côté Supabase |
| Brute force | Limites de débit natives de Supabase Auth sur la connexion et la vérification A2F |
| Traçabilité | Journal d'audit des actions d'administration, et journaux Auth dans le tableau de bord Supabase |

Le schéma a été testé sur PostgreSQL 16 (sans A2F rien n'est visible, isolation des lecteurs, anon limité à l'envoi, révocation, limitation de débit, filtrage des valeurs).

### Limites à connaître

- **GitHub Pages ne permet pas d'en-têtes HTTP personnalisés** : la CSP passe par une balise `<meta>`, et l'anti-iframe par JavaScript. Pour aller plus loin, sers `web/` derrière Cloudflare Pages ou Netlify avec de vrais en-têtes.
- Avec un compte GitHub gratuit, **le dépôt doit être public** pour utiliser Pages. Ce n'est pas un problème : il ne contient aucun secret (l'URL et la clé publique Supabase sont publiques par conception).
- L'agent tourne en **SYSTEM** : c'est nécessaire pour lire les capteurs. Il ne fait qu'envoyer des données, mais garde-le à jour.
- Le panneau voit les **noms des processus**. Utilise `--no-processes` si tu ne veux pas les envoyer.
- L'**exe n'est pas signé**. Un certificat de signature de code supprimerait l'avertissement SmartScreen.
- L'historique est conservé **7 jours**. Une machine qui envoie toutes les 5 s occupe environ 15 à 20 Mo, ce qui tient largement dans les 500 Mo de l'offre gratuite.

---

## Développement

Compiler l'agent (Windows ou Linux avec le SDK .NET 8) :

```bash
dotnet publish agent/PcMonitorAgent.csproj -c Release -o out
```

Tester le panneau en local :

```bash
python3 -m http.server -d web 8080
```

Pour le test local, ajoute `http://localhost:8080` dans *Authentication → URL Configuration → Redirect URLs*. Utilise aussi une variable `ALLOWED_ORIGIN` adaptée si tu testes l'Edge Function.
