# MeSHcraft Studio

Application web d'aide à la conception d'équations booléennes biomédicales et à la conduite d'une revue systématique de la littérature selon les recommandations **PRISMA 2020**, **PRISMA-S**, **PRESS** et le **Cochrane Handbook**.

---

## Parcours en 4 étapes

1. **Question clinique et cadrage (PICO / PECO)**
   - Saisie guidée par axe (**P**opulation, **I**ntervention / **E**xposition, **C**omparateur, **O**utcome, critère d'exclusion **NOT**) ou structuration assistée par IA à partir d'une question rédigée en langage naturel (français ou anglais).
   - L'extraction PICO assistée par IA génère directement les concepts biomédicaux atomiques normalisés (`atomicConcepts`) dans la qualification des axes afin d'éviter une passe de normalisation supplémentaire lors de la compilation terminologique.
   - Paramètres de recherche : stratégie de sensibilité, bornes de dates, exclusion animale Cochrane non destructive (`NOT ("Animals"[Mesh] NOT "Humans"[Mesh])`), sous-rubriques MeSH et troncatures contrôlées (≥ 5 caractères).

2. **Validation terminologique MeSH, équations multi-bases et audit**
   - Résolution dynamique des descripteurs MeSH officiels via **HeTOP / CISMeF** (CHU de Rouen) et **NCBI Entrez E-Utilities (`db=mesh`)** : aucun dictionnaire médical codé en dur.
   - Génération simultanée d'équations équilibrées pour **PubMed / MEDLINE**, **Embase.com** et **Cochrane CENTRAL**.
   - Interrogation en direct de PubMed (`esearch.fcgi`, `esummary.fcgi`, `efetch.fcgi`, `db=mesh`) exclusivement via `POST` (`application/x-www-form-urlencoded`, clé API transmise dans le corps et jamais dans l'URL), échantillonnage stratifié (Tête / Milieu / Queue) pour l'audit qualitatif, contrôle des PMIDs repères (*gold standard*) et statut de conformité PRESS (`Conforme`, `À affiner`, `Révision requise`).

3. **Sélection des études (titre/résumé) et interopérabilité Rayyan / Zotero**
   - Chargement à la demande du corpus complet via `efetch` XML (exhaustif jusqu'à 2 500 notices ; aperçu plafonné à 1 000 au-delà avec lien direct PubMed), incluant les articles classiques et les chapitres NCBI Bookshelf (`<PubmedBookArticle>`), les DOI et les `<PublicationType>` officiels NLM.
   - Tri manuel (`Inclure`, `À vérifier`, `Exclure`) ou pré-dépouillement IA par lots de **25 notices** avec pré-filtrage **avant** découpage des notices sans résumé (`À vérifier` selon le principe de précaution Cochrane, sans appel IA), interruption immédiate via `AbortController` et cadencement configurable (*Compte facturé* sans pause ou *Quota gratuit* avec pause de 4 s).
   - Export et ré-import bidirectionnels **Rayyan / Zotero** (`.ris` et `.csv`, lecture des balises `RAYYAN-INCLUSION` et `RAYYAN-EXCLUSION-REASONS`), protégés contre l'injection de formules CSV/Excel (`CWE-1236`) et l'injection de balises RIS par sauts de ligne (`\r`/`\n`).

4. **Diagramme PRISMA 2020, risque de biais, matrice de synthèse et chapitre Méthodes**
   - Diagramme de flux PRISMA 2020 alimenté par les effectifs réels et les motifs d'exclusion triés par fréquence.
   - Pré-repérage indicatif du risque de biais (RoB 2) par lots de **20 études** avec tolérance aux lots partiels (conservation des évaluations valides si le modèle omet une notice), cadencement de 4 s en mode *Quota gratuit*, interruption via `AbortController`, classification du plan d'étude priorisant les `<PublicationType>` NLM et exclusion des revues narratives et recommandations hors grille ECR.
   - Matrice de synthèse par étude exportable en **CSV (Excel UTF-8)** et **Markdown** sécurisés, et génération du chapitre **Matériel & Méthodes** prêt à être copié ou téléchargé (`.md`).

---

## Architecture, sécurité et confidentialité (*local-first*)

- **Exécution 100 % côté navigateur** : l'interface et la logique d'orchestration s'exécutent localement dans le navigateur de l'utilisateur, sans base de données distante ni compte applicatif.
- **Persistance locale (`IndexedDB`) et portabilité (`.json`)** :
  - Auto-sauvegarde automatique de la session active dans `IndexedDB` (reprise transparente après actualisation de la page).
  - Tiroir **« Mes revues »** permettant de sauvegarder, reprendre sans ré-interroger les API, exporter et ré-importer une revue complète au format `.json` (PICO, paramètres de recherche, équations, décisions de tri et pré-évaluations de biais).
- **Cycle de vie éphémère des clés API (`sessionStorage`)** :
  - Les clés API (**Google Gemini**, **OpenAI**, **Anthropic**, **NCBI PubMed**) et identifiants **HeTOP** sont conservés **uniquement dans `sessionStorage`** (effacés automatiquement à la fermeture de l'onglet, sans écriture `localStorage`).
  - Les exports `.json` de revue filtrent et excluent systématiquement toute clé API ou mot de passe.
  - La modale *Paramètres & API* expose un bouton explicite **« Déconnecter / Effacer mes clés »**, des champs secrets protégés (`autoComplete="off"`, `spellCheck={false}`), et les modales de configuration sont montées conditionnellement afin de ne pas retenir de secrets en mémoire après fermeture.
- **Transmission sécurisée & journalisation assainie** :
  - Appels **Google Gemini** authentifiés via l'en-tête HTTP `x-goog-api-key` (aucune clé dans les paramètres d'URL) et validation stricte des identifiants de modèles contre une liste blanche.
  - Appels **NCBI Entrez** envoyés en `POST` `application/x-www-form-urlencoded` avec `api_key` dans le corps de requête.
  - Masquage automatique des motifs de secrets (`AIza...`, `sk-...`, `key=...`, jetons `Bearer`/`Basic`) via `redactSecretPatterns` avant tout message d'erreur utilisateur et suppression des objets d'erreur bruts dans les logs console réseau.
- **Protection XSS, CSP et sûreté des exports** :
  - Politique d'en-têtes HTTP définie dans [`public/_headers`](./public/_headers) pour Cloudflare Pages : `Content-Security-Policy` stricte (`default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, `connect-src` restreint aux domaines officiels Gemini/OpenAI/Anthropic/NCBI, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`), `X-Content-Type-Options: nosniff` et `Referrer-Policy: no-referrer`.
  - Validation stricte `http:` / `https:` des URLs externes (`sanitizeExternalUrl`, blocage `javascript:` / `data:`) avec `rel="noopener noreferrer"` sur tous les liens externes.
  - Échappement défensif des formules CSV (`escapeCsvCell`) et neutralisation CRLF dans les exports `.ris`.
- **Relais léger HeTOP** :
  - En développement local, Vite relaie `/api/hetop/*` vers `https://www.hetop.eu/CISMeFhetopservice/REST/*`.
  - En production sur Cloudflare Pages, la Pages Function [`functions/api/hetop/[[path]].ts`](./functions/api/hetop/%5B%5Bpath%5D%5D.ts) accepte uniquement `GET`/`OPTIONS` sur la liste blanche `searchConcepts/<terme>/fr/*` (blocage de *path traversal*), applique un timeout amont de 8 s, restreint le CORS à l'origine de l'application (ou `ALLOWED_ORIGIN`) et ajoute `X-Content-Type-Options: nosniff` et `Content-Security-Policy: default-src 'none'; sandbox`.

---

## Maîtrise des coûts et quotas (FinOps BYOK)

- **Routage par tiers sans escalade coûteuse** : séparation nette entre les tiers `reasoning` (audit, affinage PICO), `fast` (structuration PICO) et `batch` (screening titre/résumé et RoB 2). Les appels `batch` n'escaladent jamais vers les modèles `reasoning` coûteux (`gemini-pro-latest` / modèles `pro`, `gpt-4o`, `claude-3-5-sonnet-latest`) en cas de `429`, `503` ou `404`.
- **Failover inter-fournisseurs *opt-in*** : désactivé par défaut (`allowCrossProviderFailover: false`) afin d'éviter toute bascule silencieuse sur la clé facturée d'un autre fournisseur.
- **Optimisations natives Gemini 2.5** : séparation du prompt système via `systemInstruction`, désactivation de la réflexion sur les tiers rapides/lots (`thinkingBudget: 0` sur `fast` et `batch`, `thinkingBudget: 2048` sur `reasoning`), filtrage des fragments `{ thought: true }` avant parsing JSON et plafonds de sortie explicites (`4096` tokens pour extraction/normalisation/audit/affinage/RoB 2, `8192` pour le screening `batch`).
- **Réduction de charge par lot** : pré-filtrage des notices sans résumé avant découpage par lots de 25, schéma JSON de screening compacté (`evidenceSnippet` facultatif hors exclusions, omission d'`exclusionCategory` quand non exclu), compression clinique des résumés, cache d'idempotence par empreinte PICO/PMID et prompt système dédié concis pour l'affinage post-audit.

---

## Stack technique

- **Interface** : React 19, TypeScript (`strict`), Tailwind CSS v4, Lucide Icons, Vite 8
- **Moteur booléen et validation syntaxique** : compilateur Rust (`rust_engine/`) et miroir TypeScript (`src/services/rustEngineService.ts`) vérifiés par tests de parité champ par champ
- **Persistance** : API native `IndexedDB` (revues) et `sessionStorage` (secrets de session)
- **Qualité et tests** : Vitest (tests unitaires, sécurité, résilience réseau/FinOps et parité Rust/TS) et `oxlint`

---

## Installation et commandes locales

### Prérequis

- **Node.js** ≥ 20 et `npm`
- Une clé API IA au choix (Google Gemini, OpenAI ou Anthropic) ; clé **NCBI PubMed** et compte **HeTOP** optionnels, configurables directement depuis *Paramètres & API* dans l'interface.
- Pour les suites d'évaluation *live* en ligne de commande uniquement : copier [`.env.example`](./.env.example) vers `.env.local` en utilisant uniquement les variables serveur/CLI (`GEMINI_API_KEY`, `NCBI_API_KEY`, `HETOP_USER`, `HETOP_PASS`, sans préfixe `VITE_`).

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
