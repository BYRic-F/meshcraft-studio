# MeSHcraft Studio

Application web d'aide à la conception d'équations booléennes biomédicales et à la conduite d'une revue systématique de la littérature selon les recommandations **PRISMA 2020**, **PRISMA-S**, **PRESS** et le **Cochrane Handbook**.

---

## Parcours en 4 étapes

1. **Question clinique et cadrage (PICO / PECO)**
   - Saisie guidée en mode **PICO** ou **PECO** (**P**opulation, **I**ntervention / **E**xposition, **C**omparateur, **O**utcome, critère d'exclusion **NOT**) ou structuration assistée par IA à partir d'une question rédigée en langage naturel (français ou anglais).
   - Extraction PICO/PECO structurée en axes et groupes de concepts (`structuredAxes` / `ConceptGroup`) avec gestion automatique des opérateurs inter-groupes (`OR` sur les populations disjonctives « ou » / gériatriques, `AND` sur les comorbidités cumulatives), dépouillement des clauses d'exclusion en ligne, déduplication intra-axe et synchronisation des cases actives (`recommendedActivePico` : maintien actif de `P` dès qu'une pathologie ou condition clinique est présente, désactivation automatique des comparateurs passifs).
   - Paramètres de recherche : stratégie de sensibilité, bornes de dates, exclusion animale Cochrane non destructive (`NOT ("Animals"[Mesh] NOT "Humans"[Mesh])`), sous-rubriques MeSH et troncatures contrôlées (≥ 5 caractères ; seuil monolexical ≥ 6 caractères).

2. **Validation terminologique MeSH, expansion pharmacologique ANSM/BDPM, équations multi-bases et PROSPERO**
   - Résolution dynamique des descripteurs MeSH officiels via **HeTOP / CISMeF** (CHU de Rouen) et **NCBI Entrez E-Utilities (`db=mesh`)** : aucun dictionnaire médical rédigé à la main.
   - Garde-fous terminologiques déterministes :
     - **SCR (`Cxxxxxx`)** : émission d'un unique nom canonique en `[nm]` et plafonnement des synonymes `[tiab]`.
     - **Descripteurs pharmacologiques (`Dxxxxxx`)** : plafonnement strict des *Entry Terms* et filtrage des codes laboratoire / IUPAC et chaînes parenthésées parasites.
     - **Protection des troncatures sur *Entry Terms* composés** : empêche toute fuite d'adjectif générique tronqué issu d'un synonyme multi-mots (ex. évite `rheumatoid*[tiab]` sur `"Spondylitis, Ankylosing"`).
     - **Repli `broaderMeshRoot` contrôlé** (rejet des racines trop génériques de profondeur ≤ 1, support des virgules NLM inversées) et déduplication automatique des collisions MeSH `I ∩ C` et `P ∩ O`.
   - **Expansion pharmacologique déterministe (DCI commercialisées en France — ANSM/BDPM × NLM MeSH × NLM RxNorm)** :
     - Sur les axes `I` et `C`, détection automatique des classes pharmacologiques (`Dxxxxxx`) et clés secondaires OMS ATC4 à partir de l'instantané officiel compilé par CI [`src/data/bdpm-mesh-inn-index.json`](./src/data/bdpm-mesh-inn-index.json) (chargé paresseusement dans un chunk Vite dédié ~64 kB gzip, zéro appel LLM, zéro token) : **310 classes MeSH** (périmètre clinique thérapeutique épuré hors CYP450 / imagerie / galénique), **223 clés secondaires ATC4 systémiques**, **1 019 DCI anglaises (WHO INN)** commercialisées en France, **1 161 DCI internationales** optionnelles et **65 DCI enrichies en alias USAN officiels** via NLM RxNorm (`aspirin`, `acetaminophen`, `epinephrine`, `albuterol`, `cyclosporine`, `glyburide`, etc.).
     - Tiroir déplié par défaut dès qu'une classe éligible est détectée (repliable manuellement), avec **cases décochées par défaut** pour préserver le contrôle méthodologique PRISMA-S, actions `Tout sélectionner` / `Tout décocher` avec états `disabled`, badge `Association uniquement`, badge discret **`Déjà dans l'axe`** pour les DCI déjà couvertes par un groupe frère `drug_inn` sur un axe `OR`, et champ `+ Ajouter` pour les DCI hors France.
     - Injection exacte en `OR` interne dans **PubMed** (`[tiab]`), **Embase** (`:ti,ab,kw`) et **Cochrane CENTRAL** (`:ti,ab,kw`) **sans troncature `*`**, dédoublonnage inter-groupes sur axe `OR`, garde-fou de longueur d'URL GET PubMed (`> 3 800` caractères encodés), garde-fou pour les cibles cytokines (`L04AC`, ex. anti-IL-17, anti-IL-23) en mode PECO sans intention inhibitrice, et traçabilité transparente ANSM/BDPM (`MM/AAAA` + ajouts hors France) dans le rapport PRISMA-S Section C.
     - **Synchronisation avec l'affinage IA** : tout terme ajouté par un patch IA (`add_synonyms`) correspondant à une DCI ou un alias connu de la classe est routé automatiquement vers `expandedInnTerms` (la case se coche seule, sans troncature `*`), et les DCI étendues sont protégées contre les opérations `remove_synonyms` et `remove_group`.
   - Génération simultanée d'équations équilibrées pour **PubMed / MEDLINE**, **Embase.com** et **Cochrane CENTRAL**, vérifiée par un **contrôleur déterministe 100 % hors-ligne** :
     - Syntaxe **Embase.com** assainie : troncatures `*` non guillemetées (`parkinsonis*:ti,ab,kw`), texte libre sur `:ti,ab,kw` (réservant `/exp` et `/de` au vocabulaire contrôlé), neutralisation des apostrophes internes (`alzheimer's`), scanner séquentiel des littéraux `'...'` sans faux positif inter-littéraux.
     - Parenthésage global non ambigu avant `NOT` et double `NOT` (`(((P) AND (I)) NOT (user_not)) NOT (animal_not)`) sur Embase et Cochrane CENTRAL.
   - Interrogation en direct de PubMed (`esearch.fcgi`, `esummary.fcgi`, `efetch.fcgi`, `db=mesh`) : `esearch.fcgi` utilise `GET` pour les requêtes courtes (< 1 800 caractères) et bascule automatiquement en `POST` (`application/x-www-form-urlencoded`) au-delà.
   - Audit qualitatif stratifié (Tête / Milieu / Queue) découplé à la demande, contrôle des PMIDs repères (*gold standard*), statut de conformité PRESS (`Conforme`, `À affiner`, `Révision requise`), moteur de patch incrémental transactionnel (`queryPatchEngine`) et panneau de **préparation PROSPERO** (rédaction structurée EN + export **PDF** via `jsPDF` en parité stricte avec l'équation PubMed).

3. **Sélection des études (titre/résumé), imports multi-bases RIS et pont Rayyan / Zotero**
   - Chargement paginé du corpus PubMed via `efetch` XML par lots de 500 jusqu'à **5 000 notices** (avec gestion transparente des articles classiques et chapitres NCBI Bookshelf `<PubmedBookArticle>`, DOI et `<PublicationType>` officiels NLM).
   - Import multi-bases de fichiers **`.ris`** (**Embase**, **Cochrane Reviews**, **Cochrane CENTRAL**, autres sources RIS et registres d'essais) avec **dédoublonnage canonique Bramer** idempotent (PMID, DOI normalisé, identifiants Embase/Cochrane, titre normalisé + année/premier auteur) et comptabilité PRISMA 2020 fidèle par source (conservation de la source `Embase` pour les revues Cochrane indexées dans un export Embase `.ris`).
   - Tri manuel (`Inclure`, `À vérifier`, `Exclure`) ou pré-dépouillement IA contextualisé par lots de **25 notices** : compression clinique des résumés préservant `METHODS`/`RESULTS`/`CONCLUSIONS` et identifiants de registres (`NCT`/`ISRCTN`/`EUCTR`/`CRD`), pré-filtrage **avant** découpage des notices sans résumé (`À vérifier` selon le principe de précaution Cochrane, sans appel IA), garde-fou pour revues narratives/protocoles, interruption immédiate via `AbortController` et cadencement configurable (*Compte facturé* ou *Quota gratuit*).
   - Export et ré-import bidirectionnels **Rayyan / Zotero** (`.ris` et `.csv` RFC 4180, lecture des balises `RAYYAN-INCLUSION` et `RAYYAN-EXCLUSION-REASONS`), protégés contre l'injection de formules CSV/Excel (`CWE-1236`) et l'injection de balises RIS par sauts de ligne (`\r`/`\n`).

4. **Diagramme PRISMA 2020, risque de biais, matrice de synthèse et chapitre Méthodes**
   - Diagramme de flux PRISMA 2020 et rapport Méthodes (Section C PRISMA-S avec traçabilité ANSM/BDPM + flux détaillé Section D) avec **exactitude arithmétique garantie des motifs d'exclusion** : affichage exhaustif de tous les motifs et regroupement automatique des motifs vides ou absents dans **`Motif non précisé`** (FR) / **`Reason not specified`** (EN).
   - Pré-repérage du risque de biais (**RoB 2** pour les ECR, grilles **ROBINS-I / JBI** pour les études non randomisées) par lots isolés de **20 études** avec bissection automatique en cas de lot JSON corrompu :
     - Transmission du contexte PICO et du critère de jugement, compression clinique des résumés avant troncature (`METHODS`, `RESULTS`, `CONCLUSIONS`, identifiants `NCT`/`ISRCTN`/`EUCTR`/`CRD`).
     - **Calcul déterministe du jugement global** (*Overall risk of bias*) selon l'algorithme officiel Cochrane (jamais laissé libre au LLM).
     - **Garde-fou local sans résumé** (`< 25` caractères) : classement déterministe `moderate` sur D1–D5 et global sans appel LLM, avec mention explicite de vérification sur texte intégral.
     - Classification du plan d'étude priorisant les `<PublicationType>` NLM et exclusion des revues narratives, recommandations et protocoles/registres d'essais (`NCT`/`ISRCTN` sans résultats publiés) hors grille RoB.
   - Matrice de synthèse enrichie avec **colonnes D1–D5 détaillées + jugement global**, exportable en **CSV (Excel UTF-8)** et **Markdown** sécurisés, avec **formatage strict des identifiants** (`PMID:`, `DOI:`, `NCT:`, `URL:`).
   - Génération du chapitre **Matériel & Méthodes** prêt à être copié ou téléchargé (`.md`).

---

## Référentiel pharmacologique ANSM/BDPM × NLM MeSH × RxNorm et CI mensuelle

Le fichier [`src/data/bdpm-mesh-inn-index.json`](./src/data/bdpm-mesh-inn-index.json) est un **instantané compilé automatiquement** (jamais édité manuellement) par un pipeline Python **100 % bibliothèque standard** (`scripts/pharma/`, zéro `pip install`) croisant **4 sources publiques officielles** :

1. **ANSM / BDPM** (`CIS_bdpm.txt`, `CIS_CIP_bdpm.txt`, `CIS_COMPO_bdpm.txt`) : spécialités à AMM active et effectivement commercialisées en France (distinction `monotherapy` vs `combination_only`, fraction thérapeutique prioritaire).
2. **ANS SMT** (`terminologie-atc` OMS ATC FR↔EN, `terminologie-sms` EMA SMS FR↔EN + `Parent_Substance`).
3. **NLM MeSH XML** (`pa{Y}.xml`, `desc{Y}.gz`, `supp{Y}.gz`) : classes *Pharmacological Actions* thérapeutiques (`D27.505.*`, hors classes pharmacocinétiques CYP450, diagnostiques `D27.505.259*` et galéniques), arbres chimiques alignés ATC (`chemical_tree`) et cibles cytokines (`L04AC`).
4. **NLM RxNorm (`tty=IN`)** : pivot exact `WHO INN ↔ USAN` (cache incrémental versionné [`scripts/pharma/rxnorm_inn_usan.json`](./scripts/pharma/rxnorm_inn_usan.json)) pour enrichir automatiquement les `aliases` PubMed/USAN (ex. `acetylsalicylic acid` → `aspirin`, `paracetamol` → `acetaminophen`, `adrenaline` → `epinephrine`, `salbutamol` → `albuterol`) et dédupliquer via `RxCUI` les doublons FR↔FR (`colecalciferol`/`cholecalciferol`) et FR↔International (`adrenaline`/`epinephrine`).

### Gouvernance, garde-fous qualité & automatisation GitHub Actions
- **Correctifs déclaratifs bornés ([`scripts/pharma/curated_overrides.json`](./scripts/pharma/curated_overrides.json))** : corrige exclusivement les anomalies documentées des référentiels amont (P-CAB hors `D054328`/`A02BC`, nettoyage `D000082082` + `L01FF`, complétion pénicillines `D010406` + `J01CE`/`J01CF`, exclusion `ensitrelvir` hors `D017320`, omissions `prednisone`/`methylprednisolone` dans `D000305`, intrus précliniques `pa.xml`, super-classes curatées `D000097902`/`D011480`/`D000074322`, liaisons `linkedMeshUi` dont `J05AE` → `D000084762`). Encadré par le disjoncteur CI : **plafond dur ≤ 30 entrées** (**21 actives**), champs `reason` + `reviewedAt` ISO obligatoires, **zéro invention de DCI** (toute inclusion est vérifiée contre ANSM/BDPM ou un code OMS ATC4 officiel) et détection automatique des exclusions devenues obsolètes.
- **Périmètre clinique recentré** : seuil utile `len(molecules) + len(internationalInns) >= 2` sur les classes MeSH et élagage des clés secondaires `atc4Classes` topiques/locales ou diagnostiques (`V04/V06/V08/V09/V10`) déjà inéligibles côté front-end.
- **Découverte atomique d'année MeSH ([`scripts/pharma/build_bdpm_mesh_index.py`](./scripts/pharma/build_bdpm_mesh_index.py))** : sonde réellement les premiers octets (`Range: bytes=0-511`) des 3 fichiers (`pa{Y}.xml`, `desc{Y}.gz`, `supp{Y}.gz`) sur `year+1`, `year`, `year-1`, rejette les pages HTML soft-404 et bascule automatiquement sur le dernier millésime complet exploitable ; ouverture défensive gzip/XML avec purge de cache en cas de fichier corrompu.
- **Disjoncteur intégré + Golden Set ([`scripts/pharma/golden_set.json`](./scripts/pharma/golden_set.json))** : vérification du schéma, de `curated_overrides.json`, hygiène ASCII/DCI, plafond ≤ 35 DCI/classe, dérive volumétrique **±10 %** par rapport au snapshot précédent et **73 classes sentinelles** (anti-TNF, statines, iSGLT2, GLP-1, AOD, sartans, IPP sans P-CAB, ICI `L01FF`, pénicillines G/V/M/A, vitamines `B12`/folates, anti-JAK, anti-IL-17/23, macrolides, alias USAN critiques, etc.).
- **Audit exhaustif bloquant ([`scripts/pharma/audit_index.py`](./scripts/pharma/audit_index.py))** : inspecte 100 % des classes et des DCI sur **11 catégories critiques `[CRITIQUE-1]` à `[CRITIQUE-11]`** (tokens tronqués, sels résiduels, intrus sentinelles, conflits de polarité, branches non thérapeutiques, collisions de cations, doublons BAN/USAN/INN intra-classe et globaux, collisions ATC5, violations disjoncteur/overrides et hygiène `internationalInns`), exécuté en mode complet en CI mensuelle et en mode `--offline --fail-on-critical` accompagné d'un job Node 22 (`npm run typecheck` + Vitest pharma) sur chaque PR ([`.github/workflows/pharma-ci.yml`](./.github/workflows/pharma-ci.yml)).
- **Diff fonctionnel ([`scripts/pharma/diff_index.py`](./scripts/pharma/diff_index.py))** : compare `classes`, `excludedSuperclasses`, `atc4Classes`, `stats`, `sources` et `freshnessMonth` (en ignorant `generatedAt`) et produit un résumé Markdown prêt pour la PR (`has_changes=true|false`).
- **Workflow GitHub Actions mensuel ([`.github/workflows/update-bdpm-pharma-index.yml`](./.github/workflows/update-bdpm-pharma-index.yml))** :
  - Planifié le **5 de chaque mois à 06h00 UTC** (`cron: '0 6 5 * *'`) + déclenchement manuel `workflow_dispatch` (`base_branch`, `dry_run`).
  - S'appuie sur le cache versionné `scripts/pharma/rxnorm_inn_usan.json` (préservé lors de `--refresh` et inclus dans la PR via `add-paths`), exécute les tests Python hors-ligne → `build_bdpm_mesh_index.py` → `audit_index.py --fail-on-critical` → `diff_index.py` → (si `has_changes == 'true'`) `npm ci && npm run typecheck && npm run lint && npm test && npm run build` → ouvre ou met à jour la Pull Request `chore/update-bdpm-pharma-index` (uniquement si un changement fonctionnel réel est détecté et `dry_run != true`).

---

## Architecture, sécurité et confidentialité (*local-first*)

- **Exécution 100 % côté navigateur** : l'interface et la logique d'orchestration s'exécutent localement dans le navigateur de l'utilisateur, sans base de données distante ni compte applicatif.
- **Persistance locale (`IndexedDB`) et portabilité (`.json`)** :
  - Auto-sauvegarde automatique de la session active dans `IndexedDB` (reprise transparente après actualisation de la page, avec gestion explicite des quotas de stockage).
  - Tiroir **« Mes revues »** permettant de sauvegarder, reprendre sans ré-interroger les API, exporter et ré-importer une revue complète au format `.json` (PICO/PECO, paramètres de recherche, équations, expansions DCI ANSM/BDPM, brouillon PROSPERO, corpus multi-bases, décisions de tri et pré-évaluations de biais), avec rétrocompatibilité complète des revues sauvegardées antérieurement.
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

- **Famille OpenAI GPT-5 & table de capacités** ([`src/services/openAiClient.ts`](./src/services/openAiClient.ts)) :
  - **`gpt-5.4`** sur le tier `reasoning` (structuration clinique Étape 1, audit PRESS et propositions de patch incrémental).
  - **`gpt-5-mini`** par défaut sur les tiers `fast` et `batch` (pré-dépouillement titre/résumé et pré-repérage RoB 2 / ROBINS-I).
  - **`gpt-5-nano`** comme modèle de secours léger en fin de cascade.
  - Table de capacités centralisée par modèle résolue dynamiquement dans la boucle de cascade : adaptation automatique de `reasoning_effort` (`minimal` sur `gpt-5-mini`/`gpt-5-nano`, `none` sur `gpt-5.4`) et omission des paramètres non supportés (`temperature`).
- **Cascades de résilience sans escalade coûteuse** :
  - `fast` / `batch` : `gpt-5-mini` → `gpt-5-nano` (aucune escalade vers `gpt-5.4` en cas de `429` ou `503`).
  - `reasoning` : `gpt-5.4` → `gpt-5-mini` → `gpt-5-nano`.
  - *Exponential Backoff + Full Jitter* sur `429`/`5xx`, *fail-fast* sur `401`/`403`, isolation par lot (*Batch Fault Isolation*) et *Prompt Caching* OpenAI.
- **Réduction de charge par lot** : pré-filtrage des notices sans résumé avant découpage par lots, schémas JSON compacts, compression clinique des résumés, garde-fou local RoB sans appel LLM sur les notices sans résumé et cache d'idempotence par empreinte PICO/PMID.

---

## Stack technique

- **Interface** : React 19, TypeScript (`strict: true`, zéro `any`), Tailwind CSS v4, Lucide Icons, `jsPDF`, Vite 8
- **Moteur booléen et validation syntaxique** : compilateur Rust (`rust_engine/`) et miroir TypeScript ([`src/services/rustEngineService.ts`](./src/services/rustEngineService.ts)) vérifiés par tests de parité champ par champ
- **Référentiel pharmacologique & CI** : scripts Python 3.12 stdlib (`scripts/pharma/`), instantané JSON chargé paresseusement (`src/data/bdpm-mesh-inn-index.json`), workflow mensuel GitHub Actions
- **Persistance** : API native `IndexedDB` (revues) et `sessionStorage` (secrets de session)
- **Qualité et tests** : Vitest (**32 suites / 318 tests** couvrant syntaxe multi-bases, expansion pharmacologique BDPM/RxNorm, dédoublonnage Bramer/RIS, PRISMA, PROSPERO, RoB 2, sécurité, résilience réseau et parité Rust/TS), `tsc --noEmit`, `oxlint` et `cargo test` (`rust_engine/`)

---

## Installation et commandes locales

### Prérequis

- **Node.js** ≥ 20 et `npm`
- **Python** ≥ 3.12 (optionnel, uniquement pour régénérer/auditer l'index pharmacologique ANSM/BDPM ; aucune dépendance `pip`)
- **Rust / `cargo`** (optionnel, uniquement si vous modifiez `rust_engine/`)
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

# Vérifier le typage TypeScript strict (0 erreur)
npm run typecheck

# Exécuter le linter (oxlint)
npm run lint

# Exécuter les tests unitaires et d'intégration (Vitest)
npm test

# Compiler le bundle de production (dist/)
npm run build

# Exécuter les tests Rust du moteur booléen (hors-ligne)
cd rust_engine && cargo test --offline

# Régénérer et auditer l'index pharmacologique ANSM/BDPM × NLM MeSH (Python stdlib)
python scripts/pharma/build_bdpm_mesh_index.py --refresh --audit-report
python scripts/pharma/audit_index.py --fail-on-critical

# Suites d'évaluation / benchmark live (nécessite des clés API dans .env.local)
npm run test:eval
npm run test:benchmark
```

*(Sous Windows PowerShell, utiliser `npm.cmd` et `npx.cmd` si nécessaire.)*

---

## Déploiement statique (Cloudflare Pages)

Le projet ne nécessite ni serveur Node.js en production ni compilation Rust côté hébergeur :

- **Build command** : `npm run build`
- **Build output directory** : `dist` (inclut automatiquement [`public/_headers`](./public/_headers) et le chunk paresseux `bdpm-mesh-inn-index-*.js`)
- **Functions directory** : `functions` (détecté automatiquement par Cloudflare Pages pour activer le relais `/api/hetop/*`)
- **Variables d'environnement** : aucune variable `VITE_*` requise ni recommandée ; variable optionnelle `ALLOWED_ORIGIN` côté Pages Function pour fixer explicitement l'origine CORS autorisée du relais HeTOP.

---

## Limites méthodologiques

- Les modèles de langage assistent la structuration PICO/PECO, l'audit des équations, le pré-tri titre/résumé et le pré-repérage des biais.
- L'expansion pharmacologique par classe reflète le périmètre des **spécialités effectivement commercialisées en France** (ANSM/BDPM) à la date du snapshot ; pour une revue internationale, les DCI non commercialisées en France peuvent être ajoutées manuellement via le champ dédié (`+ Ajouter`).
- **La décision finale d'inclusion/exclusion** (idéalement en double lecture humaine en aveugle via Rayyan) et **l'évaluation définitive du risque de biais** (RoB 2, ROBINS-I, AMSTAR 2) requièrent impérativement la lecture humaine des textes intégraux.
- Les résultats PubMed reflètent l'état de la base MEDLINE/PubMed à la date d'interrogation ; une revue systématique conforme aux recommandations PRISMA 2020 implique d'exécuter également les équations générées sur **Embase** et **Cochrane CENTRAL**.

Pour le détail des options de recherche et de leurs justifications méthodologiques, voir [`docs/guide-methodologie.md`](./docs/guide-methodologie.md).
