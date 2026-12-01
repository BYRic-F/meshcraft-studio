# MeSHcraft Studio

Application web d'aide à la conception d'équations booléennes biomédicales et à la conduite d'une revue systématique de la littérature selon les recommandations **PRISMA 2020**, **PRISMA-S**, **PRESS** et le **Cochrane Handbook**.

---

## Parcours en 4 étapes

1. **Question clinique et cadrage (PICO / PECO)**
   - Saisie guidée par axe (**P**opulation, **I**ntervention / **E**xposition, **C**omparateur, **O**utcome, critère d'exclusion **NOT**) ou structuration assistée par IA à partir d'une question rédigée en langage naturel (français ou anglais).
   - Extraction PICO structurée en axes et groupes de concepts (`structuredAxes` / `ConceptGroup`) avec gestion automatique des opérateurs inter-groupes (`OR` sur les populations disjonctives « ou » / gériatriques, `AND` sur les comorbidités cumulatives) et synchronisation des cases actives (`recommendedActivePico` : maintien actif de `P` dès qu'une pathologie ou condition clinique est présente, désactivation automatique des comparateurs passifs).
   - Paramètres de recherche : stratégie de sensibilité, bornes de dates, exclusion animale Cochrane non destructive (`NOT ("Animals"[Mesh] NOT "Humans"[Mesh])`), sous-rubriques MeSH et troncatures contrôlées (≥ 5 caractères ; seuil monolexical ≥ 6 caractères).

2. **Validation terminologique MeSH, équations multi-bases et audit**
   - Résolution dynamique des descripteurs MeSH officiels via **HeTOP / CISMeF** (CHU de Rouen) et **NCBI Entrez E-Utilities (`db=mesh`)** : aucun dictionnaire médical codé en dur.
   - Garde-fous terminologiques déterministes :
     - **SCR (`Cxxxxxx`)** : émission d'un unique nom canonique en `[nm]` et plafonnement des synonymes `[tiab]`.
     - **Descripteurs pharmacologiques (`Dxxxxxx`)** : plafonnement strict des *Entry Terms* et filtrage des codes laboratoire / IUPAC et chaînes parenthésées parasites.
     - **Repli `broaderMeshRoot` contrôlé** (rejet des racines trop génériques de profondeur ≤ 1) et déduplication automatique des collisions MeSH `I ∩ C` et `P ∩ O`.
   - Génération simultanée d'équations équilibrées pour **PubMed / MEDLINE**, **Embase.com** et **Cochrane CENTRAL**, vérifiée par un **contrôleur déterministe 100 % hors-ligne** :
     - Syntaxe **Embase.com** assainie : troncatures `*` non guillemetées (`parkinsonis*:ti,ab,kw`), texte libre sur `:ti,ab,kw` (réservant `/exp` et `/de` au vocabulaire contrôlé), neutralisation des apostrophes internes (`alzheimer's`), scanner séquentiel des littéraux `'...'` sans faux positif inter-littéraux.
     - Parenthésage global non ambigu avant `NOT` et double `NOT` (`(((P) AND (I)) NOT (user_not)) NOT (animal_not)`) sur Embase et Cochrane CENTRAL.
   - Interrogation en direct de PubMed (`esearch.fcgi`, `esummary.fcgi`, `efetch.fcgi`, `db=mesh`) : `esearch.fcgi` utilise `GET` pour les requêtes courtes (< 1 800 caractères) et bascule automatiquement en `POST` (`application/x-www-form-urlencoded`) au-delà.
   - Audit qualitatif stratifié (Tête / Milieu / Queue), contrôle des PMIDs repères (*gold standard*), statut de conformité PRESS (`Conforme`, `À affiner`, `Révision requise`) et moteur de patch incrémental transactionnel (`queryPatchEngine`).

3. **Sélection des études (titre/résumé), imports multi-bases RIS et pont Rayyan / Zotero**
   - Chargement à la demande du corpus PubMed via `efetch` XML (exhaustif jusqu'à 2 500 notices ; aperçu plafonné à 1 000 au-delà avec lien direct PubMed), incluant les articles classiques et les chapitres NCBI Bookshelf (`<PubmedBookArticle>`), les DOI et les `<PublicationType>` officiels NLM.
   - Import multi-bases de fichiers **`.ris`** (**Embase**, **Cochrane Reviews**, **Cochrane CENTRAL**, autres sources RIS et registres d'essais) avec **dédoublonnage canonique idempotent** (PMID, DOI, identifiants Embase/Cochrane, titre normalisé).
   - Tri manuel (`Inclure`, `À vérifier`, `Exclure`) ou pré-dépouillement IA par lots de **25 notices** avec pré-filtrage **avant** découpage des notices sans résumé (`À vérifier` selon le principe de précaution Cochrane, sans appel IA), interruption immédiate via `AbortController` et cadencement configurable (*Compte facturé* ou *Quota gratuit*).
   - Export et ré-import bidirectionnels **Rayyan / Zotero** (`.ris` et `.csv`, lecture des balises `RAYYAN-INCLUSION` et `RAYYAN-EXCLUSION-REASONS`), protégés contre l'injection de formules CSV/Excel (`CWE-1236`) et l'injection de balises RIS par sauts de ligne (`\r`/`\n`).

4. **Diagramme PRISMA 2020, risque de biais, matrice de synthèse et chapitre Méthodes**
   - Diagramme de flux PRISMA 2020 et rapport Méthodes (flux détaillé + Section D) avec **exactitude arithmétique garantie des motifs d'exclusion** : affichage exhaustif de tous les motifs (aucune troncature) et regroupement automatique des motifs vides ou absents dans **`Motif non précisé`** (FR) / **`Reason not specified`** (EN) sur titre/résumé (et sur texte intégral lorsque ventilé par motif).
   - Pré-repérage indicatif du risque de biais (RoB 2) par lots de **20 études** avec tolérance aux lots partiels, interruption via `AbortController`, classification du plan d'étude priorisant les `<PublicationType>` NLM et exclusion des revues narratives, recommandations et registres d'essais hors grille ECR.
   - Matrice de synthèse par étude exportable en **CSV (Excel UTF-8)** et **Markdown** sécurisés, avec **formatage strict des identifiants** : `PMID:`, `DOI:` (réservé aux vrais DOI `10.` / `doi.org/`), `NCT: NCTxxxxxxxx` (majuscules pour les URLs ClinicalTrials.gov et identifiants `NCT`), et `URL:` pour les liens génériques.
   - Génération du chapitre **Matériel & Méthodes** prêt à être copié ou téléchargé (`.md`).

---

## Architecture, sécurité et confidentialité (*local-first*)

- **Exécution 100 % côté navigateur** : l'interface et la logique d'orchestration s'exécutent localement dans le navigateur de l'utilisateur, sans base de données distante ni compte applicatif.
- **Persistance locale (`IndexedDB`) et portabilité (`.json`)** :
  - Auto-sauvegarde automatique de la session active dans `IndexedDB` (reprise transparente après actualisation de la page).
  - Tiroir **« Mes revues »** permettant de sauvegarder, reprendre sans ré-interroger les API, exporter et ré-importer une revue complète au format `.json` (PICO, paramètres de recherche, équations, corpus multi-bases, décisions de tri et pré-évaluations de biais).
- **Cycle de vie éphémère des clés API (`sessionStorage`)** :
  - Les 3 accès requis au démarrage et dans *Paramètres & API* — **OpenAI**, **NCBI PubMed** et **HeTOP / CISMeF** (chacun doté de son bouton de test de connexion dédié) — sont conservés **uniquement dans `sessionStorage`** (effacés automatiquement à la fermeture de l'onglet, sans écriture `localStorage`).
  - Les exports `.json` de revue filtrent et excluent systématiquement toute clé API ou mot de passe.
  - La modale *Paramètres & API* expose un bouton explicite **« Déconnecter / Effacer mes clés »**, des champs secrets protégés (`autoComplete="off"`, `spellCheck={false}`), et les modales de configuration sont montées conditionnellement afin de ne pas retenir de secrets en mémoire après fermeture.
- **Transmission sécurisée & journalisation assainie** :
  - Appels **OpenAI** authentifiés par en-tête `Authorization: Bearer` avec validation stricte des modèles contre une liste blanche (`gpt-5-mini`, `gpt-5.4`, `gpt-5-nano`) et *Structured Outputs* (`json_schema`, `strict: true`).
  - Appels **NCBI Entrez** cadencés (`pacedNcbiFetch`), avec `esearch.fcgi` en `GET` sous 1 800 caractères et en `POST` `application/x-www-form-urlencoded` au-delà.
  - Masquage automatique des motifs de secrets (`sk-...`, `AIza...`, `key=...`, jetons `Bearer`/`Basic`) via `redactSecretPatterns` avant tout message d'erreur utilisateur et suppression des objets d'erreur bruts dans les logs console réseau.
- **Protection XSS, CSP et sûreté des exports** :
  - Politique d'en-têtes HTTP définie dans [`public/_headers`](./public/_headers) pour Cloudflare Pages : `Content-Security-Policy` stricte (`default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, `connect-src` restreint aux domaines officiels OpenAI/Gemini/Anthropic/NCBI, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`), `X-Content-Type-Options: nosniff` et `Referrer-Policy: no-referrer`.
  - Validation stricte `http:` / `https:` des URLs externes (`sanitizeExternalUrl`, blocage `javascript:` / `data:`) avec `rel="noopener noreferrer"` sur tous les liens externes.
  - Échappement défensif des formules CSV (`escapeCsvCell`) et neutralisation CRLF dans les exports `.ris`.
- **Relais léger HeTOP** :
  - En développement local, Vite relaie `/api/hetop/*` vers `https://www.hetop.eu/CISMeFhetopservice/REST/*`.
  - En production sur Cloudflare Pages, la Pages Function [`functions/api/hetop/[[path]].ts`](./functions/api/hetop/%5B%5Bpath%5D%5D.ts) accepte uniquement `GET`/`OPTIONS` sur la liste blanche `searchConcepts/<terme>/fr/*` (blocage de *path traversal*), applique un timeout amont de 8 s, restreint le CORS à l'origine de l'application (ou `ALLOWED_ORIGIN`) et ajoute `X-Content-Type-Options: nosniff` et `Content-Security-Policy: default-src 'none'; sandbox`.

---

## Modèles IA, résilience réseau et maîtrise des coûts (FinOps BYOK)

- **Famille OpenAI GPT-5 & table de capacités** (`src/services/openAiClient.ts`) :
  - **`gpt-5-mini`** par défaut sur les tiers `fast` (structuration PICO) et `batch` (screening titre/résumé et RoB 2).
  - **`gpt-5.4`** sur le tier `reasoning` (audit PRESS et patch incrémental).
  - **`gpt-5-nano`** comme modèle de secours léger en fin de cascade.
  - Table de capacités centralisée par modèle résolue dynamiquement dans la boucle de cascade : adaptation automatique de `reasoning_effort` (`minimal` sur `gpt-5-mini`/`gpt-5-nano`, `none` sur `gpt-5.4`) et omission des paramètres non supportés (`temperature`).
- **Cascades de résilience sans escalade coûteuse** :
  - `fast` / `batch` : `gpt-5-mini` → `gpt-5-nano` (aucune escalade vers `gpt-5.4` en cas de `429` ou `503`).
  - `reasoning` : `gpt-5.4` → `gpt-5-mini` → `gpt-5-nano`.
  - *Exponential Backoff + Full Jitter* sur `429`/`5xx`, *fail-fast* sur `401`/`403`, et isolation par lot (*Batch Fault Isolation*).
- **Réduction de charge par lot** : pré-filtrage des notices sans résumé avant découpage par lots de 25, schéma JSON de screening compacté, compression clinique des résumés et cache d'idempotence par empreinte PICO/PMID.

---

## Stack technique

- **Interface** : React 19, TypeScript (`strict`), Tailwind CSS v4, Lucide Icons, Vite 8
- **Moteur booléen et validation syntaxique** : compilateur Rust (`rust_engine/`) et miroir TypeScript (`src/services/rustEngineService.ts`) vérifiés par tests de parité champ par champ
- **Persistance** : API native `IndexedDB` (revues) et `sessionStorage` (secrets de session)
- **Qualité et tests** : Vitest (tests unitaires, syntaxe multi-bases, dédoublonnage RIS, PRISMA, sécurité, résilience réseau et parité Rust/TS), `cargo test` (`rust_engine/`) et `oxlint`

---

## Installation et commandes locales

### Prérequis

- **Node.js** ≥ 20 et `npm` (et `cargo` / Rust si vous modifiez `rust_engine/`)
- Les 3 accès API requis, configurables et testables directement depuis l'écran de connexion ou *Paramètres & API* :
  - Clé API **OpenAI** (`sk-...`)
  - Clé API **NCBI PubMed** (gratuite sur [ncbi.nlm.nih.gov](https://www.ncbi.nlm.nih.gov/account/settings/))
  - Identifiants **HeTOP / CISMeF** (CHU de Rouen)
- Pour les suites d'évaluation *live* en ligne de commande uniquement : copier [`.env.example`](./.env.example) vers `.env.local` en utilisant uniquement les variables serveur/CLI (`OPENAI_API_KEY`, `NCBI_API_KEY`, `HETOP_USER`, `HETOP_PASS`, sans préfixe `VITE_`).

### Commandes

```bash
# Installer les dépendances
npm install

# Lancer le serveur de développement local (Vite)
npm run dev

# Compiler le bundle de production (dist/)
npm run build

# Exécuter les tests Vitest
npm test

# Exécuter les tests Rust du moteur booléen (hors-ligne)
cd rust_engine && cargo test --offline

# Exécuter le linter
npm run lint

# Suites d'évaluation / benchmark live (nécessite des clés API dans .env.local)
npm run test:eval
npm run test:benchmark
```

*(Sous Windows PowerShell, utiliser `npm.cmd` et `npx.cmd` si nécessaire.)*

---

## Déploiement statique (Cloudflare Pages)

Le projet ne nécessite ni serveur Node.js en production ni compilation Rust côté hébergeur :

- **Build command** : `npm run build`
- **Build output directory** : `dist` (inclut automatiquement [`public/_headers`](./public/_headers))
- **Functions directory** : `functions` (détecté automatiquement par Cloudflare Pages pour activer le relais `/api/hetop/*`)
- **Variables d'environnement** : aucune variable `VITE_*` requise ni recommandée ; variable optionnelle `ALLOWED_ORIGIN` côté Pages Function pour fixer explicitement l'origine CORS autorisée du relais HeTOP.

---

## Limites méthodologiques

- Les modèles de langage assistent la structuration PICO/PECO, l'audit des équations, le pré-tri titre/résumé et le pré-repérage des biais.
- **La décision finale d'inclusion/exclusion** (idéalement en double lecture humaine en aveugle via Rayyan) et **l'évaluation définitive du risque de biais** (RoB 2, ROBINS-I, AMSTAR 2) requièrent impérativement la lecture humaine des textes intégraux.
- Les résultats PubMed reflètent l'état de la base MEDLINE/PubMed à la date d'interrogation ; une revue systématique conforme aux recommandations PRISMA 2020 implique d'exécuter également les équations générées sur **Embase** et **Cochrane CENTRAL**.

Pour le détail des options de recherche et de leurs justifications méthodologiques, voir [`docs/guide-methodologie.md`](./docs/guide-methodologie.md).
