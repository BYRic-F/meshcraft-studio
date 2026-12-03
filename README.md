# MeSHcraft Studio

Application web d'aide à la conception d'équations booléennes biomédicales et à la conduite d'une revue systématique de la littérature selon les recommandations **PRISMA 2020**, **PRISMA-S**, **PRESS 2015**, **PROSPERO 2025/2026** et le **Cochrane Handbook**.

---

## Parcours en 4 étapes

1. **Question clinique et cadrage (PICO / PECO)**
   - Saisie guidée par axe (**P**opulation, **I**ntervention / **E**xposition, **C**omparateur, **O**utcome, critère d'exclusion **NOT**) ou structuration assistée par IA (`gpt-5.4`, `reasoning_effort: 'low'`) à partir d'une question clinique libre en français ou en anglais.
   - Extraction PICO/PECO structurée en axes et groupes de concepts (`structuredAxes` / `ConceptGroup`) avec :
     - nettoyage déterministe des clauses d'exclusion inline (`stripInlineExclusionClauses` : `(hors ...)`, `(sauf ...)`, `(exclusion: ...)`) pour ne pas polluer les axes positifs de l'équation tout en préservant le texte clinique complet pour PROSPERO et PRISMA ;
     - gestion automatique des opérateurs inter-groupes (`OR` sur les populations disjonctives « ou » / gériatriques, `AND` sur les comorbidités cumulatives) et déduplication intra-axe (`deduplicateIntraAxisGroups`) ;
     - synchronisation fiable des cases actives (`recommendedActivePico`) : maintien actif de `P` pour toute condition clinique/physiologique, désactivation automatique des comparateurs passifs (y compris avec parenthèses récursives, ex. `placebo ou surveillance active (soins usuels)`, `abstention hormonale (suivi habituel)`), et préservation des comparateurs actifs (médicaments, dispositifs, procédures).
   - Paramètres de recherche : stratégie de sensibilité, bornes de dates, exclusion animale Cochrane non destructive (`NOT ("Animals"[Mesh] NOT "Humans"[Mesh])`), sous-rubriques MeSH et troncatures contrôlées (≥ 5 caractères ; seuil monolexical ≥ 6 caractères).

2. **Validation terminologique MeSH, équations multi-bases, audit PRESS & dossier PROSPERO**
   - Résolution dynamique des descripteurs MeSH officiels via **HeTOP / CISMeF** (CHU de Rouen) et **NCBI Entrez E-Utilities (`db=mesh`)** : **zéro dictionnaire médical codé en dur**, préservation des acronymes médicaux en majuscules (`DES`, `LES`, `ET-1`) et locutions/éponymes reconnus (`torsades de pointes`, `de novo`).
   - Garde-fous terminologiques déterministes :
     - **SCR (`Cxxxxxx`)** : émission d'un unique nom canonique en `[nm]` et plafonnement des synonymes `[tiab]`.
     - **Descripteurs pharmacologiques (`Dxxxxxx`)** : plafonnement strict des *Entry Terms* et filtrage des codes laboratoire / formules IUPAC brutes.
     - **Branches cliniques/physiologiques (`G08`, `C`, `F`, `E`)** : préservation des concepts cliniques sur `P` (ex. `Menopause`, `Pregnancy`) tout en maintenant l'exclusion Cochrane par défaut sur les *check tags* purement démographiques de branche `M` (`Aged`).
     - **Repli `broaderMeshRoot` contrôlé** (rejet des racines trop génériques de profondeur ≤ 1) et déduplication automatique des collisions MeSH `I ∩ C` et `P ∩ O`.
   - Compilation algébrique déterministe simultanée pour **PubMed / MEDLINE**, **Embase.com** et **Cochrane CENTRAL**, vérifiée par un contrôleur syntaxique 100 % hors-ligne :
     - Syntaxe **Embase.com** assainie : troncatures `*` non guillemetées (`parkinsonis*:ti,ab,kw`), texte libre sur `:ti,ab,kw`, neutralisation des apostrophes internes, parenthésage global non ambigu avant `NOT` et double `NOT`.
   - Interrogation en direct de PubMed (`esearch.fcgi`, `esummary.fcgi`, `efetch.fcgi`, `db=mesh`) avec bascule automatique en `POST` (`application/x-www-form-urlencoded`) dès qu'une clé API NCBI est configurée ou que l'équation dépasse 1 800 caractères.
   - Audit qualitatif stratifié (Tête / Milieu / Queue), contrôle des PMIDs repères (*gold standard*), statut PRESS (`Conforme`, `À affiner`, `Révision requise`), bouton manuel **« Relancer l'audit IA »** (les retouches manuelles d'équations ne recalculent que le score PRESS déterministe à coût nul), et **moteur de patch AST transactionnel** (`queryPatchEngine.ts`) à 7 primitives atomiques :
     - `add_group`, `add_synonyms`, `remove_synonyms` (avec protection contre le vidage de groupe et les DCI canoniques), `update_broader_root` (support des virgules NLM inversées ex. `Nephritis, Interstitial`), `set_axis_operator`, `remove_group`, et `deactivate_axis` (réversible, autorisé sur `O` si volume < 2 500 et sur `C` uniquement en silence documentaire < 25 ou comparateur passif).
   - **Préparation PROSPERO 2025/2026** (`ProsperoPrepPanel` + exports Markdown & PDF) :
     - parité stricte entre les descripteurs présents dans `pubmedQuery` et la Section 12.3 / *Similar reviews* ;
     - verrou `approach === 'pico'` (un PICO interventionnel sur effets indésirables conserve *Intervention review*, *Randomised studies* et `Cochrane RoB-2`) ;
     - ventilation multi-outcomes (`Main outcomes` + `Additional outcomes`) et cohérence automatique du radio *Comparator*.

3. **Sélection des études (titre/résumé), imports multi-bases RIS et pont Rayyan / Zotero**
   - Chargement paginé du corpus PubMed jusqu'à **5 000 notices** (`MAX_PUBMED_IMPORT_LIMIT = 5000`) via tranches `efetch` POST de 500 PMIDs avec progression en direct, retry sur HTTP 429 et gestion d'annulation (`AbortController` + gardes d'époque).
   - Import multi-bases de fichiers **`.ris`** (**Embase**, **Cochrane Reviews**, **Cochrane CENTRAL**, registres d'essais) avec **dédoublonnage canonique idempotent** (DOI, PMID, fusion des doublons d'abstracts Embase aux accession numbers `L...` distincts sur titre normalisé + année/auteur, variantes orthographiques UK/US et titres bilingues).
   - Tri manuel (`Inclure`, `À vérifier`, `Exclure`) ou pré-dépouillement IA par lots de **25 notices** (traitement O(N) par lots, pré-filtrage des notices sans résumé en `À vérifier` sans appel IA, pagination/mémoïsation fluide jusqu'à 5 000 notices).
   - **Garde-fous de précaution Cochrane post-IA (`applyScreeningPrecautionGuardrail`)** : plafonnement déterministe `included` → `maybe` (*À vérifier*) pour les protocoles/registres sans résultats publiés (`Study protocol`, `Rationale and design for...`), les communications de congrès isolées (`Conference Abstract` / `Meeting Abstract`) et les revues narratives / éditoriaux dépourvus de marqueurs d'étude primaire ou de synthèse systématique.
   - Export et ré-import bidirectionnels **Rayyan / Zotero** (`.ris` et `.csv` conforme RFC 4180, lecture des balises `RAYYAN-INCLUSION` et `RAYYAN-EXCLUSION-REASONS`), protégés contre l'injection de formules CSV/Excel (`CWE-1236`) et l'injection de balises RIS par sauts de ligne.

4. **Diagramme PRISMA 2020, risque de biais, matrice de synthèse et chapitre Méthodes**
   - Diagramme de flux PRISMA 2020 et rapport Méthodes (flux détaillé + Section B adaptée aux plans d'étude inclus + Section D) avec exactitude arithmétique garantie des motifs d'exclusion (`Motif non précisé` / `Reason not specified`).
   - Pré-repérage indicatif du risque de biais (**Cochrane RoB 2 / ROBINS-I / AMSTAR 2**) par lots isolés de **20 études** (`runRoB2BatchEvaluationIsolated`, `concurrency = 2`) avec **bissection automatique** sur JSON corrompu, compteur unifié `X / Y évaluées` synchronisé avec le tableau, et inférence étendue du plan d'étude (essais phase II / I-II non randomisés, faisabilité/pilotes, monobras, cohortes rétrospectives/prospectives → `ROBINS-I / JBI` ; revues systématiques priorisées ; registres d'essais et revues narratives classés `Hors grille (N/A)`).
   - Matrice de synthèse exportable en **CSV (Excel UTF-8)** et **Markdown** sécurisés (`escapeMarkdownTableCell` neutralisant `|`, sauts de ligne, balises HTML, images `![]()` et liens `javascript:`/`data:`), avec formatage strict des identifiants (`PMID:`, `DOI:`, `NCT:`, `URL:`).
   - Génération du chapitre **Matériel & Méthodes** prêt à être copié ou téléchargé (`.md`).

---

## Architecture, sécurité et confidentialité (*local-first*)

- **Exécution 100 % côté navigateur** : aucune base de données distante ni compte applicatif.
- **Persistance locale (`IndexedDB`) et portabilité (`.json`)** :
  - Auto-sauvegarde transparente dans `IndexedDB` avec gestion explicite des erreurs de quota (`StorageQuotaExceededError`).
  - Tiroir **« Mes revues »** : sauvegarde, reprise sans ré-interroger les API, export et ré-import complet `.json` (nettoyé de tout secret).
- **Cycle de vie éphémère des clés API (`sessionStorage`)** :
  - Les 3 accès configurés au démarrage ou dans *Paramètres & API* — **OpenAI**, **NCBI PubMed** et **HeTOP / CISMeF** (chacun avec test de connexion dédié) — résident uniquement dans `sessionStorage` et sont effacés à la fermeture de l'onglet (bouton explicite **« Déconnecter / Effacer mes clés »**, champs `autoComplete="off"`, `spellCheck={false}`).
- **Durcissement sécurité (Réseau, LLM, Exports, XSS/CSP)** :
  - **Clé NCBI jamais exposée en URL GET** : toutes les requêtes NCBI (`testNcbiConnection`, `fetchNcbi`, `fetchNcbiMeshWithBackoff`) basculent automatiquement en `POST` (`application/x-www-form-urlencoded`) dès qu'une `api_key` est définie.
  - **Défense contre la Prompt Injection indirecte** : les titres, résumés et métadonnées tiers sont sérialisés en JSON confiné dans `<untrusted_records>...</untrusted_records>` (échappement Unicode `<`/`>` en `\u003c`/`\u003e`, troncature et nettoyage des caractères de contrôle) accompagné d'une directive système dédiée.
  - **HeTOP Basic Auth UTF-8** (`encodeBasicAuthUtf8`) : prise en charge sûre des identifiants/mots de passe accentués ou non Latin-1 sans erreur `btoa`.
  - **Zéro stacktrace / secret exposé dans l'UI** : masquage `redactSecretPatterns` et traduction clinique systématique via `mapErrorToUserMessage`.
  - **En-têtes HTTP & CSP** dans [`public/_headers`](./public/_headers) pour Cloudflare Pages, validation `http:`/`https:` des liens externes (`sanitizeExternalUrl`), échappement CSV (`escapeCsvCell`), RIS et tableaux Markdown (`escapeMarkdownTableCell`).
  - **Relais léger HeTOP** : proxy Vite `/api/hetop/*` en développement et Cloudflare Pages Function [`functions/api/hetop/[[path]].ts`](./functions/api/hetop/%5B%5Bpath%5D%5D.ts) en production (liste blanche stricte, anti-*path traversal*, timeout 8 s, CORS restreint).

---

## Modèles IA, Prompt Caching et FinOps (BYOK)

- **Famille OpenAI GPT-5 & table de capacités** (`src/services/openAiClient.ts`) :
  - **`gpt-5.4`** (`reasoning` tier) : extraction/normalisation clinique Étape 1 (`reasoning_effort: 'low'`), audit PRESS (`medium`) et patch incrémental (`low`).
  - **`gpt-5-mini`** (`fast` / `batch` tier, `reasoning_effort: 'minimal'`) : dépouillement titre/résumé par lots de 25, pré-évaluation RoB 2 par lots de 20 et rédaction anglaise PROSPERO.
  - **`gpt-5-nano`** : modèle de secours léger en fin de cascade.
- **Cascades sans escalade coûteuse** :
  - `fast` / `batch` : `gpt-5-mini` → `gpt-5-nano` (jamais d'escalade sur `gpt-5.4`).
  - `reasoning` : `gpt-5.4` → `gpt-5-mini` → `gpt-5-nano`.
  - *Exponential Backoff + Full Jitter* sur `429`/`5xx`, *fail-fast* sur `401`/`403`, *Batch Fault Isolation* et bissection automatique sur erreur de parsing JSON.
- **OpenAI Prompt Caching & suivi FinOps** :
  - Préfixes `systemPrompt` strictement invariants (≥ 1 024 tokens) avec `prompt_cache_key` dédié sur le screening, RoB 2, PROSPERO, l'audit et le patcher.
  - Suivi de session (`getSessionOpenAiUsage()` / `resetSessionOpenAiUsage()`) agrégeant `prompt_tokens`, `cached_tokens`, `completion_tokens` et `reasoning_tokens` par modèle.

---

## Stack technique

- **Interface & Build** : React 19, TypeScript (`strict: true`, zéro `any`), Tailwind CSS v4, Lucide Icons, Vite 8
- **Moteur booléen & validation syntaxique** : 100 % TypeScript déterministe (`src/services/rustEngineService.ts`, `src/services/queryPatchEngine.ts`, `src/services/meshDatabase.ts`)
- **Persistance & Exports** : `IndexedDB`, `sessionStorage`, `jsPDF` (PDF stratégie PROSPERO), `.ris`, `.csv`, `.md`, `.json`
- **Qualité et tests** : `tsc --noEmit`, `oxlint`, Vitest avec séparation stricte des suites hors-ligne (**20 fichiers, 225 tests**), live API (`vitest.live.config.ts`), vignettes cliniques (`vitest.eval.config.ts`) et benchmark multi-spécialités (`vitest.benchmark.config.ts`)

---

## Installation et commandes locales

### Prérequis

- **Node.js** ≥ 20 et `npm`
- Les 3 accès API configurables et testables directement depuis l'interface (*Paramètres & API*) :
  - Clé API **OpenAI** (`sk-...`)
  - Clé API **NCBI PubMed** (gratuite sur [ncbi.nlm.nih.gov](https://www.ncbi.nlm.nih.gov/account/settings/))
  - Identifiants **HeTOP / CISMeF** (CHU de Rouen)
- Pour les suites *live* en ligne de commande uniquement : copier [`.env.example`](./.env.example) vers `.env.local` (variables `OPENAI_API_KEY`, `NCBI_API_KEY`, `HETOP_USER`, `HETOP_PASS`, sans préfixe `VITE_`).

### Commandes

```bash
# Installer les dépendances
npm install

# Lancer le serveur de développement local (Vite)
npm run dev

# Vérification stricte TypeScript (tsc --noEmit)
npm run typecheck

# Linter (oxlint)
npm run lint

# Compiler le bundle de production (tsc --noEmit && vite build -> dist/)
npm run build

# Exécuter la suite complète de tests hors-ligne (20 fichiers, 225 tests)
npm test

# Suites réseau / évaluation live (nécessitent un accès réseau et des clés dans .env.local)
npm run test:live
npm run test:eval
npm run test:benchmark
```

*(Sous Windows PowerShell, utiliser `npm.cmd` et `npx.cmd` si nécessaire.)*

---

## Déploiement statique (Cloudflare Pages)

Le projet est 100 % statique et ne nécessite aucun serveur Node.js en production :

- **Build command** : `npm run build`
- **Build output directory** : `dist` (inclut automatiquement [`public/_headers`](./public/_headers))
- **Functions directory** : `functions` (détecté automatiquement par Cloudflare Pages pour activer le relais `/api/hetop/*`)
- **Variables d'environnement** : aucune variable `VITE_*` requise ; variable optionnelle `ALLOWED_ORIGIN` côté Pages Function pour fixer l'origine CORS autorisée du relais HeTOP.

---

## Limites méthodologiques

- Les modèles de langage assistent la structuration PICO/PECO, l'audit des équations, le pré-tri titre/résumé, la préparation PROSPERO et le pré-repérage des biais.
- **La décision finale d'inclusion/exclusion** (idéalement en double lecture humaine en aveugle via Rayyan) et **l'évaluation définitive du risque de biais** (RoB 2, ROBINS-I, AMSTAR 2) requièrent impérativement la lecture humaine des textes intégraux.
- Les résultats PubMed reflètent l'état de la base MEDLINE/PubMed à la date d'interrogation ; une revue systématique conforme aux recommandations PRISMA 2020 implique d'exécuter également les équations générées sur **Embase** et **Cochrane CENTRAL**.

Pour le détail des options de recherche et de leurs justifications méthodologiques, voir [`docs/guide-methodologie.md`](./docs/guide-methodologie.md).
