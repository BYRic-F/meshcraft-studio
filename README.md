# MeSHcraft Studio

Application web bilingue (**FR / EN**) d'aide à la conception d'équations booléennes biomédicales et à la conduite d'une revue systématique de la littérature selon les recommandations **PRISMA 2020**, **PRISMA-S**, **PRESS** et le **Cochrane Handbook**.

---

## Parcours guidé en 4 étapes

1. **Question clinique et cadrage (PICO / PECO)**
   - Saisie guidée en mode **PICO** ou **PECO** (**P**opulation, **I**ntervention / **E**xposition, **C**omparateur, **O**utcome, critère d'exclusion **NOT**) ou structuration assistée par IA à partir d'une question rédigée en langage naturel (français ou anglais).
   - Extraction en axes et groupes de concepts (`structuredAxes` / `ConceptGroup`) avec gestion automatique des opérateurs inter-groupes (`OR` sur les populations disjonctives « ou » / gériatriques, `AND` sur les comorbidités cumulatives), dépouillement des exclusions en ligne, déduplication intra-axe et préservation clinique des axes (`P`, `C`, `O`, `NOT`) même lorsqu'ils sont décochés de l'équation booléenne pour préserver le rappel.
   - Paramètres de recherche : profil de sensibilité à **2 options** (*Standard · Haute sensibilité (Cochrane)* par défaut ou *Ciblé · Haute spécificité*, avec migration silencieuse des anciennes revues `'sensitive'` → `'balanced'`), bornes de dates flexibles (`YYYY`, `YYYY/MM`, `YYYY/MM/DD`), filtres de plan d'étude (y compris mode **Revues systématiques & méta-analyses exclusif**), exclusion animale Cochrane non destructive (`NOT ("Animals"[Mesh] NOT "Humans"[Mesh])`), sous-rubriques MeSH (filtrées par `allowedSubheadings` NLM sur `P`/`I`/`O`) et troncatures contrôlées (≥ 5 caractères ; seuil monolexical ≥ 6 caractères).

2. **Validation terminologique MeSH, expansion pharmacologique ANSM/BDPM, équations multi-bases et PROSPERO**
   - Résolution dynamique des descripteurs MeSH officiels via **HeTOP / CISMeF** (CHU de Rouen) et **NCBI Entrez E-Utilities (`db=mesh`)** : aucun dictionnaire médical rédigé à la main.
   - Garde-fous terminologiques et syntaxiques déterministes ([`src/services/rustEngineService.ts`](./src/services/rustEngineService.ts), [`src/services/meshDatabase.ts`](./src/services/meshDatabase.ts)) :
     - **SCR (`Cxxxxxx`)** : émission d'un unique nom canonique en `[nm]`, plafonnement des synonymes `[tiab]` et prise en compte dans la couverture officielle PRESS (`mesh_coverage`).
     - **Descripteurs pharmacologiques (`Dxxxxxx`)** : plafonnement des *Entry Terms*, filtrage des codes laboratoire / IUPAC et respect strict de la liste blanche NLM `allowedSubheadings` (y compris après patch incrémental).
     - **Troncatures morphologiques sûres** : protection contre la fuite d'adjectifs génériques issus d'expressions composées (ex. `rheumatoid*` sur `"Spondylitis, Ankylosing"`), contre la mutilation des pluriels en `-ies` (`pregnancies`, `allergies`, `injuries`) et des radicaux gréco-latins en `-tes`/`-pes`/`-ces`/`-xes` (`diabetes`, `ascites`, `herpes`, `caries`, `indices`), et préservation des locants chimiques (`3',5'-Cyclic-AMP`, `5'-nucleotidase`).
     - **Repli `broaderMeshRoot` contrôlé** (rejet des racines trop hautes de profondeur ≤ 1, élargissement effectif via `update_broader_root`, report démographique Cochrane préservé sur `add_group`) et déduplication automatique des collisions MeSH `I ∩ C` et `P ∩ O`.
   - **Expansion pharmacologique déterministe (DCI commercialisées en France — ANSM/BDPM × NLM MeSH × NLM RxNorm)** :
     - Détection sur les axes `I` et `C` des classes pharmacologiques (`Dxxxxxx`) et clés secondaires OMS ATC4 à partir du snapshot compilé par CI [`src/data/bdpm-mesh-inn-index.json`](./src/data/bdpm-mesh-inn-index.json) (chunk Vite paresseux ~66 kB gzip, 0 appel LLM) : **310 classes MeSH** thérapeutiques, **223 clés secondaires ATC4 systémiques**, **36 super-classes exclues** (avec bandeau pédagogique dédié, ex. `D047090` *beta-Lactams*), **1 019 DCI (WHO INN)** commercialisées en France, **1 161 DCI internationales** optionnelles et **65 DCI enrichies en alias USAN officiels** via NLM RxNorm (`aspirin`, `acetaminophen`, `epinephrine`, `albuterol`, `cyclosporine`, `glyburide`, etc.).
     - Repli ATC4 post-collision `I ∩ C` et par libellé officiel (dont `ICS`/`CSI` → `R03BA`, `sulfonylurées` → `A10BB`) protégé par gardes anti-négation FR/EN avec élisions (`non-vitamin k antagonist`, `pas d'AVK`, `sans DOAC`, `without anti-Xa`).
     - Tiroir BDPM/DCI **replié par défaut** (en-tête cliquable + compteur `X / Y sélectionnées`, dépliage automatique à l'ajout via le sélecteur bilingue BDPM/ATC) avec **cases décochées par défaut** (contrôle méthodologique PRISMA-S), badges `Association uniquement` et `Déjà dans l'axe`, champ `+ Ajouter` (DCI hors France), injection exacte en `OR` interne dans **PubMed** (`[tiab]`), **Embase** (`:ti,ab,kw`) et **Cochrane CENTRAL** (`:ti,ab,kw`) **sans troncature `*`**, et synchronisation automatique avec les patchs IA (`add_synonyms`).
   - **Pilotage éditorial direct à l'Étape 2** : activation/désactivation réversible des axes (`P`/`I`/`C`/`O`/`NOT`), édition des qualificateurs MeSH par descripteur (`excludedQualifiers` persistés sur les 3 bases), retrait sécurisé de descripteur générique et barre d'action **CTA unifiée** (*Actualiser PubMed & Audit IA* / *Relancer l'audit IA* / *Affiner le PICO selon l'audit*).
   - Génération simultanée d'équations équilibrées pour **PubMed / MEDLINE**, **Embase.com** et **Cochrane CENTRAL**, vérifiée par un **contrôleur déterministe 100 % hors-ligne** :
     - Syntaxe **Embase.com** assainie : descripteurs Emtree `/exp`, `/de`, `/exp/mj` et `/mj`, troncatures `*` non guillemetées (`parkinsonis*:ti,ab,kw`), texte libre sur `:ti,ab,kw`, gestion propre des apostrophes possessives et primes chimiques (`5'-nucleotidase`), bornes `/pd` normalisées (`DD-MM-YYYY`), et option dédiée **« Exclure les résumés de congrès »** (`NOT 'conference abstract'/it`) tracée en Section C PRISMA-S.
     - Parenthésage global non ambigu avant `NOT` et double `NOT`, export **Cochrane CENTRAL** mono-ligne sans retour chariot et **note informative PECO** rappelant le périmètre essais contrôlés (RCT/CCT) de CENTRAL.
     - Protection anti-perte des Étapes 3–4 lors de l'édition manuelle de l'équation (confirmation explicite avant purge au recalcul PubMed).
   - Interrogation en direct de PubMed via le relais serveur `/api/ncbi/*` (`esearch.fcgi` en `GET` sous 1 800 car. / `POST` au-delà, `esummary.fcgi`, `efetch.fcgi`, `db=mesh`), audit qualitatif stratifié (Tête / Milieu / Queue) découplé à la demande, contrôle des PMIDs repères, moteur de patch incrémental transactionnel avec rejet des *no-ops* silencieux ([`src/services/queryPatchEngine.ts`](./src/services/queryPatchEngine.ts)), et panneau **PROSPERO** (rédaction structurée EN incluant le comparateur en Section 1, mode *Overview of reviews* / AMSTAR-2 en `systematic` exclusif, export **Word natif `.docx`** 100 % EN via `docx` en chunk paresseux et export **PDF** via `jsPDF`).

3. **Sélection des études (titre/résumé), imports multi-bases RIS et pont Rayyan / Zotero**
   - Chargement paginé du corpus PubMed via `efetch` XML par lots de 500 jusqu'à **5 000 notices** (articles classiques et chapitres `<PubmedBookArticle>`, DOI et `<PublicationType>` officiels NLM).
   - Import multi-bases de fichiers **`.ris`** (**Embase**, **Cochrane Reviews**, **Cochrane CENTRAL**, autres sources RIS et registres d'essais) avec support multi-lignes, normalisation NFKD des ligatures, **badges agrégés par base** (y compris sur fichiers mixtes Cochrane) et **dédoublonnage canonique Bramer** idempotent (PMID, DOI normalisé, identifiants Embase/Cochrane, titre normalisé + année/premier auteur) avec comptabilité PRISMA 2020 par source.
   - Tri manuel (`Inclure`, `À vérifier`, `Exclure`) ou pré-dépouillement IA contextualisé par lots de **20 notices** (`CONCURRENCY = 4`, badge vert « Toutes les notices sont triées » à la fin) :
     - Pré-filtrage déterministe en amont (0 appel IA) des notices sans résumé (`À vérifier` selon Cochrane), protocoles/registres, abstracts de congrès, notices rétractées / errata (`Retracted Publication`, `Published Erratum`), éditoriaux/lettres non originaux et études primaires en mode `systematic` exclusif.
     - Prise en compte des axes `P`, `C` actif et `O` même désactivés de l'équation, équivalence *abstention / sans traitement* ↔ *placebo / sham*, rejet des comparaisons `I vs I` et des traitements de fond confondus, acceptation des ECR multi-bras (≥ 3 bras), compression structurée sans amputation des résumés (`OBJECTIVE`/`BACKGROUND`/`METHODS`/`RESULTS`/`CONCLUSIONS` + `NCT`/`ISRCTN`/`EUCTR`/`EudraCT`/`CTIS`/`CRD`), interruption immédiate via `AbortController` et coupe-circuit dès la 1re vague sur erreur fatale (`401`/`403`/quota/`404 model_not_found`).
   - Export et ré-import bidirectionnels **Rayyan / Zotero** (`.ris` et `.csv` RFC 4180, lecture des balises `RAYYAN-INCLUSION` et `RAYYAN-EXCLUSION-REASONS`), protégés contre l'injection de formules CSV/Excel (`CWE-1236`) et l'injection de balises RIS par sauts de ligne (`\r`/`\n`).

4. **Diagramme PRISMA 2020, risque de biais (Mode 1 résumé + Mode 2 texte intégral PMC/PDF), matrice chiffrée & exports Word (`.docx`) / Excel (`.xlsx`)**
   - Diagramme de flux PRISMA 2020 (exportable en **SVG** et **PNG HD**, avec mention explicite `Dont registres d'essais` / `Incl. trial registries` dans la boîte Identification) et rapport Méthodes structuré (Sections A à F incluant Section C PRISMA-S avec traçabilité ANSM/BDPM et exclusion Embase `NOT 'conference abstract'/it`, Section D distinguant le stade titre/résumé de l'évaluation sur texte intégral avec motifs d'exclusion traduits FR ↔ EN, et **Section F · Déclaration d'usage de l'IA** dynamique conforme **ICMJE / PRISMA-trAIce** listant les modèles réellement utilisés).
   - **Double mode d'évaluation du risque de biais** :
     - **Mode 1 — Pré-repérage rapide sur résumé seul** par lots isolés de 20 études (badge « Résumé seul (indicatif) ») avec bissection automatique sur JSON corrompu, garde-fou sans résumé (`< 25` car. → `moderate`), reconnaissance des registres primaires OMS ICTRP (`NCT`, `ISRCTN`, `jRCT`, `UMIN`, `DRKS`, `ChiCTR`, `ACTRN`, `CTRI`, `KCT`, `TCTR`, `PACTR`, `IRCT`, `RBR`, `EudraCT`, `CTIS`, `PROSPERO`) pour le domaine D5, et exclusion hors grille des revues narratives et protocoles sans résultats.
     - **Mode 2 — Évaluation complète sur texte intégral** :
       - **Extraction automatique PMC JATS XML Open Access** en 1 clic via `/api/ncbi/efetch.fcgi` (`PMCID` capturé passivement, détection des articles sous embargo et des tableaux-images) ;
       - **Ingestion locale multi-PDF dans le navigateur** via `pdfjs-dist` (chunk paresseux, lecture locale du PDF sans jamais le stocker sur nos serveurs ; le texte extrait — jusqu'à 60 000 caractères — est transmis à l'API OpenAI via votre clé personnelle pour l'évaluation du biais et l'extraction de la matrice, avec appariement assisté par DOI/PMID/titre et garde-fous anti-faux appariements) ;
       - **Moteur déterministe d'arbres de décision** ([`src/services/robDecisionEngine.ts`](./src/services/robDecisionEngine.ts)) : **RoB 2 (ITT, 22 SQ)** et **grille adaptée ROBINS-I (7 domaines · 17 SQ clés)**, tiroir interactif de questions de signalisation avec citations verbatim + numéro de page/section, recalcul instantané et *overrides* manuels tracés.
     - **Exports RoB prêts à publier** : graphiques **Traffic Light** et **Summary Bar** en **SVG** et **PNG HD**, plus export **CSV compatible `robvis`** (RoB 2 et ROBINS-I).
   - **Matrice de synthèse consolidée & exports Word / Excel** (parité stricte ROBINS-I `Critique`/`Sérieux`/`Modéré`/`Faible`/`NI` et RoB 2 `Élevé`/`Modéré`/`Faible` sur tous les onglets et exports) :
     - **Export Excel natif (`.xlsx`) formaté** via `write-excel-file` chargé à la demande (~15 kB gzip, en-tête gras figé, AutoFilter, `wrap`, 13 colonnes de base + 8 colonnes de données cliniques chiffrées extraites si présentes).
     - **Export Word natif (`.docx`)** via `docx` chargé à la demande (chunk paresseux isolé, 0 octet ajouté au bundle principal) : **Matrice de synthèse** en mise en page paysage (5 colonnes structurées) et **Chapitre Matériel & Méthodes PRISMA 2020** complet (Sections A–F en Portrait + annexe Matrice des études incluses en Paysage, avec préfixes `RoB 2 ` / `ROBINS-I ` harmonisés) + copie directe dans le presse-papiers.

---

## Authentification Multi-OAuth, coffre-fort serveur & persistance Cloud D1

L'application repose sur **Cloudflare Pages Functions** et **Cloudflare D1 (SQLite)** (migrations [`migrations/0001_init.sql`](./migrations/0001_init.sql) à [`migrations/0005_multi_oauth_identities.sql`](./migrations/0005_multi_oauth_identities.sql)), avec une politique **fail-closed** (zéro accès anonyme).

### 1. Multi-OAuth2 PKCE, approbation administrateur & liaison de comptes
- **Fournisseurs OAuth2 PKCE (S256)** : **Google**, **Microsoft Entra ID** (`/common/oauth2/v2.0/`, scopes `openid profile email`) et **ORCID** (`https://orcid.org/oauth/*`, scope `/authenticate`, compatible sans adresse email avec `users.email` nullable). Les fournisseurs non configurés côté environnement sont masqués automatiquement via `availableProviders` (`GET /api/auth/me`).
- **Cookie d'état signé** : `state`, `code_verifier`, `intent` (`login` | `link`) et `linkUserId` sont signés par **HMAC-SHA256** dans un cookie temporaire `HttpOnly; SameSite=Lax` (10 min), et les sessions actives sont stockées côté serveur dans `sessions` (hash SHA-256, 14 jours, révocation instantanée).
- **Verrouillage par défaut & modération admin** :
  - Tout nouveau compte est créé en statut `pending` (écran bloquant [`AuthGate.tsx`](./src/components/AuthGate.tsx) avec champ optionnel *« Nom, établissement ou sujet de thèse »* ≤ 300 car. via `PATCH /api/auth/me/note`), sauf les administrateurs racines listés dans `ADMIN_EMAILS`.
  - **Modale d'administration** ([`AdminUsersModal.tsx`](./src/components/AdminUsersModal.tsx), `GET /api/admin/users`, `POST /api/admin/users/:id/status`) : pastille `pendingUsersCount` temps réel (dans le menu avatar et sur **Accès**), affichage du contexte de demande (`request_note`), de la dernière connexion (`last_login_at`) et du nombre de revues actives (`reviews_count`), approbation / refus / révocation avec purge immédiate des sessions, journal d'audit `admin_audit_log`, alertes e-mail transactionnelles **Brevo** optionnelles (alerte admin sur nouveau compte `pending` + e-mail de validation à l'utilisateur) et garde-fous anti-lockout (impossible de se révoquer soi-même ou de révoquer un admin racine / le dernier admin).
- **Fusion vérifiée & gestion « Mon compte » ([`AccountModal.tsx`](./src/components/AccountModal.tsx) & [`LinkedAccountsPanel.tsx`](./src/components/LinkedAccountsPanel.tsx))** :
  - Accessible depuis le menu déroulant de l'avatar dans [`Header.tsx`](./src/components/Header.tsx) (regroupant *Paramètres & API*, *Accès* admin, *Langue FR/EN*, *Tutoriel vidéo*, *Mon compte & connexions* et *Se déconnecter* pour garder une barre supérieure sobre sur écran 13").
  - À la connexion, un nouveau fournisseur n'est rattaché automatiquement à un compte existant **que si** le fournisseur certifie `email_verified === true` sur une adresse identique ; sinon, la fusion automatique est refusée.
  - Liaison explicite (`GET /api/auth/login/:provider?intent=link`) pour un compte approuvé, avec refus explicite (`identity_already_linked`) si l'identité appartient déjà à un autre utilisateur, et réouverture automatique de **Mon compte** (ou de l'Étape 3/3 d'onboarding) sur le bandeau de retour (`?linked=...` / `?link_error=...`).
  - Déliaison (`DELETE /api/auth/identities/:provider`) bloquée sur la dernière identité active (`cannot_unlink_last_identity`).

### 2. Onboarding initial en 3 étapes, guide PDF, tutoriel vidéo & coffre-fort serveur (`AES-256-GCM`)
- **Parcours d'onboarding unifié en 3 étapes ([`OnboardingModal.tsx`](./src/components/OnboardingModal.tsx) & [`onboardingState.ts`](./src/services/onboardingState.ts))** :
  1. **Étape 1/3 · Découverte (facultative)** : présente la vidéo de démonstration (8 min 11) via [`VideoTutorialContent.tsx`](./src/components/VideoTutorialContent.tsx) (façade 100 % locale CSS/SVG, zéro requête externe avant clic, lecteur `youtube-nocookie.com` chargé au clic avec 7 raccourcis de chapitres).
  2. **Étape 2/3 · Clés API (seule étape bloquante)** : formulaire [`PrerequisitesModal.tsx`](./src/components/PrerequisitesModal.tsx) accompagné d'un bandeau pleine largeur vers le guide illustré `/docs/guide_premiere_connexion_meshcraft.pdf`. La validation des 3 accès ne ferme pas brutalement la modale mais débloque le passage à l'Étape 3/3.
  3. **Étape 3/3 · Comptes liés (facultative)** : réutilise [`LinkedAccountsPanel.tsx`](./src/components/LinkedAccountsPanel.tsx) avec reprise persistée (`meshcraft_onboarding_resume_step_v1`, TTL 30 min) résiliente aux redirections OAuth pleine page.
- **Tutoriel vidéo permanent ([`VideoTutorialModal.tsx`](./src/components/VideoTutorialModal.tsx))** : accessible à tout moment depuis le menu avatar (*Tutoriel vidéo*), avec fermeture au clic extérieur et à la touche `Escape`.
- **Chiffrement serveur (`user_secrets`)** : les 3 accès API personnels (**OpenAI**, **NCBI PubMed**, **HeTOP / CISMeF**) sont chiffrés côté Cloudflare Pages Functions ([`functions/_shared/vault.ts`](./functions/_shared/vault.ts)) en **AES-256-GCM** (clé maître 256 bits `VAULT_MASTER_KEY`, IV aléatoire 96 bits par écriture, AAD `user_id:provider`).
- **Zéro secret côté navigateur** : aucune clé en clair n'est jamais renvoyée au client ni stockée dans `localStorage`, `sessionStorage` ou `IndexedDB` (purge automatique des anciens stockages locaux via `purgeLegacyClientSecrets`). L'API `/api/secrets/*` expose uniquement `{ configured, isValidated, validatedAt, hint, updatedAt }`, et les champs de saisie affichent un masque purement visuel en `placeholder` (`••••••••••••8409`, `••••••••••••e.fr`, `••••••••••••••••`) avec `value` toujours vide pour éviter tout écrasement accidentel.
- **Validation persistée (`validated_at`) & accès direct** :
  - Toute sauvegarde (`PUT /api/secrets/:provider`) remet `validated_at = NULL` ; tout test réussi sur un secret stocké (`POST /api/secrets/:provider/test`) enregistre `validated_at = CURRENT_TIMESTAMP` (et le remet à `NULL` en cas d'échec).
  - Dès que les 3 accès sont validés et l'onboarding terminé, les connexions suivantes ouvrent directement l'outil ; les clés et le guide PDF restent accessibles à tout moment via **Paramètres & API** ([`AiSettingsModal.tsx`](./src/components/AiSettingsModal.tsx)).

### 3. Persistance Cloud D1 en delta & sécurité réseau / CSP
- **Synchronisation cloud en delta** ([`functions/api/reviews/`](./functions/api/reviews/), [`src/services/cloudReviewStorageAdapter.ts`](./src/services/cloudReviewStorageAdapter.ts), [`src/services/reviewSyncTracker.ts`](./src/services/reviewSyncTracker.ts)) :
  - Stockage découpé (`reviews`, `review_articles`, `review_rob_evaluations`) sous la limite D1 de 2 Mo/ligne, écritures par delta strict (`ON CONFLICT DO UPDATE`, jamais `INSERT OR REPLACE` afin de préserver les clés étrangères `ON DELETE CASCADE`) et isolation par `user_id`.
  - Cache `IndexedDB` local scopé par utilisateur (jamais ouvert sans compte approuvé, purgé à la déconnexion) + export/import portable `.json` garanti sans secrets.
- **Middleware fail-closed, relais serveur & observabilité légère** ([`functions/api/_middleware.ts`](./functions/api/_middleware.ts), [`src/components/RootErrorBoundary.tsx`](./src/components/RootErrorBoundary.tsx)) :
  - Rejet `503` si D1 indisponible, contrôle CSRF strict sur le header `Origin` pour toute méthode mutante (`POST`/`PUT`/`PATCH`/`DELETE`), validation de session et de statut `approved` sur l'ensemble des routes `/api/*`.
  - **Observabilité légère (zéro PII / zéro dépendance)** : génération d'un en-tête de corrélation `X-Request-Id` sur chaque réponse `/api/*`, journalisation JSON structurée (`console.error`, capturée par Cloudflare Logs) sur toute réponse `>= 500`, `429` ou exception non capturée (message assaini sans secrets ni e-mails, route sans query string, latence), et `RootErrorBoundary` racine offrant un bouton **« Copier le diagnostic »** ([`src/services/clientDiagnosticService.ts`](./src/services/clientDiagnosticService.ts)) sans contenu clinique, sans texte de revue ni clé API.
  - Relais dédiés avec injection des secrets côté serveur et redaction des erreurs : `/api/ai/chat` (OpenAI), `/api/ncbi/[[path]]` (NCBI Entrez allowlisté + anti-SSRF) et `/api/hetop/[[path]]` (HeTOP/CISMeF allowlisté + timeout `8 s`).
  - Côté client HeTOP ([`src/services/hetopService.ts`](./src/services/hetopService.ts)) : timeout `4,5 s` (`6,5 s` en test), cache RAM borné (`5 000` entrées), déduplication en vol et coupe-circuit `60 s` (immédiat sur `401`/`403`/`429`/`5xx`, après 2 échecs consécutifs sur timeout/réseau).
- **CSP durcie & sûreté des exports** :
  - En-têtes configurés dans [`public/_headers`](./public/_headers) : **`connect-src 'self'`** (aucun appel direct du navigateur vers `api.openai.com` ou `eutils.ncbi.nlm.nih.gov`), `default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, `img-src 'self' data: blob:` (zéro chargement de miniature distante), `frame-src https://www.youtube-nocookie.com` (strictement limité au lecteur vidéo sans cookie au clic), `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
  - Validation stricte `http:` / `https:` des URLs externes (`sanitizeExternalUrl`), échappement anti-formules CSV (`escapeCsvCell`), échappement Markdown et neutralisation CRLF dans les exports `.ris`.

---

## Référentiel pharmacologique ANSM/BDPM × NLM MeSH × RxNorm et CI mensuelle

Le fichier [`src/data/bdpm-mesh-inn-index.json`](./src/data/bdpm-mesh-inn-index.json) est un **instantané compilé automatiquement** (jamais édité manuellement) par un pipeline Python **100 % bibliothèque standard** (`scripts/pharma/`, zéro `pip install`) croisant **4 sources publiques officielles** :

1. **ANSM / BDPM** (`CIS_bdpm.txt`, `CIS_CIP_bdpm.txt`, `CIS_COMPO_bdpm.txt`) : spécialités à AMM active et effectivement commercialisées en France (`monotherapy` vs `combination_only`, fraction thérapeutique prioritaire).
2. **ANS SMT** (`terminologie-atc` OMS ATC FR↔EN, `terminologie-sms` EMA SMS FR↔EN + `Parent_Substance`).
3. **NLM MeSH XML** (`pa{Y}.xml`, `desc{Y}.gz`, `supp{Y}.gz`) : classes *Pharmacological Actions* thérapeutiques (`D27.505.*`, hors CYP450, diagnostiques `D27.505.259*` et galéniques), arbres chimiques alignés ATC (`chemical_tree`) et cibles cytokines (`L04AC`).
4. **NLM RxNorm (`tty=IN`)** : pivot exact `WHO INN ↔ USAN` (cache incrémental versionné [`scripts/pharma/rxnorm_inn_usan.json`](./scripts/pharma/rxnorm_inn_usan.json)) pour peupler automatiquement les `aliases` USAN et dédupliquer via `RxCUI` les doublons FR↔FR et FR↔International.

### Gouvernance, garde-fous qualité & automatisation GitHub Actions
- **Correctifs déclaratifs bornés ([`scripts/pharma/curated_overrides.json`](./scripts/pharma/curated_overrides.json))** : corrige exclusivement les anomalies documentées des référentiels amont (P-CAB hors `D054328`/`A02BC`, nettoyage `D000082082` + `L01FF`, complétion pénicillines `D010406` + `J01CE`/`J01CF`, exclusion `ensitrelvir` hors `D017320`, omissions `prednisone`/`methylprednisolone` dans `D000305`, intrus précliniques `pa.xml`, super-classes curatées `D047090`/`D000097902`/`D011480`/`D000074322`, liaisons `linkedMeshUi` dont `J05AE` → `D000084762`). Encadré par le disjoncteur CI : **plafond dur ≤ 30 entrées** (**22 actives**), champs `reason` + `reviewedAt` ISO obligatoires, **zéro invention de DCI** et détection automatique des exclusions obsolètes.
- **Périmètre clinique recentré** : seuil `len(molecules) + len(internationalInns) >= 2` sur les classes MeSH et élagage des clés `atc4Classes` topiques/locales ou diagnostiques (`V04/V06/V08/V09/V10`).
- **Découverte atomique d'année MeSH ([`scripts/pharma/build_bdpm_mesh_index.py`](./scripts/pharma/build_bdpm_mesh_index.py))** : sonde les premiers octets (`Range: bytes=0-511`) de `pa{Y}.xml`, `desc{Y}.gz` et `supp{Y}.gz` sur `year+1`, `year`, `year-1`, rejette les pages HTML soft-404 et purge le cache en cas de fichier corrompu.
- **Disjoncteur intégré + Golden Set ([`scripts/pharma/golden_set.json`](./scripts/pharma/golden_set.json))** : validation schéma/overrides, hygiène ASCII/DCI, plafond ≤ 35 DCI/classe, dérive volumétrique **±10 %** et **74 classes sentinelles**.
- **Audit exhaustif bloquant ([`scripts/pharma/audit_index.py`](./scripts/pharma/audit_index.py))** : contrôle 100 % des classes et des DCI sur **11 catégories critiques `[CRITIQUE-1]` à `[CRITIQUE-11]`**, exécuté en mode `--offline --fail-on-critical` avec un job Node 22 (`typecheck` + Vitest pharma) sur chaque PR ([`.github/workflows/pharma-ci.yml`](./.github/workflows/pharma-ci.yml)).
- **Diff fonctionnel ([`scripts/pharma/diff_index.py`](./scripts/pharma/diff_index.py))** et **workflow mensuel ([`.github/workflows/update-bdpm-pharma-index.yml`](./.github/workflows/update-bdpm-pharma-index.yml))** : planifié le **5 de chaque mois à 06h00 UTC** (`cron: '0 6 5 * *'`) + `workflow_dispatch` (`base_branch`, `dry_run`), exécute les tests Python → build → audit critique → diff → validation front complète (`npm ci && npm run typecheck && npm run lint && npm test && npm run build`) et ouvre/met à jour la PR `chore/update-bdpm-pharma-index` uniquement en cas de changement fonctionnel réel.

---

## Modèles IA, registre centralisé et maîtrise des coûts (FinOps BYOK)

- **Registre unique des modèles ([`src/config/models.json`](./src/config/models.json) & [`src/services/modelRegistry.ts`](./src/services/modelRegistry.ts))** :
  - Source unique de vérité (import statique, zéro `fetch` runtime) définissant les modèles autorisés, leurs capacités (`supportsTemperature`, `supportedEfforts`, `minimalEffortToken`, `isReasoningFamily`, `batchSafe`), les alias rétrocompatibles (`legacyAliases`) et la configuration par rôle métier (`extract_pico`, `normalize_pico`, `audit_press`, `patch_ast`, `screen_batch`, `rob_batch`, `rob_fulltext`, `extract_study_data`, `prospero_draft`).
  - **`gpt-5.4`** par défaut sur l'extraction/normalisation clinique Étape 1 (`extract_pico`, `normalize_pico`).
  - **`gpt-6.1-terra`** par défaut sur l'audit PRESS (`reasoningEffort: "medium"`), le patch AST (`reasoningEffort: "low"`), l'extraction chiffrée texte intégral (`extract_study_data`) et les lots massifs (`screen_batch`, `rob_batch`, `prospero_draft`).
  - **`gpt-6.2-sol`** par défaut sur l'évaluation complète RoB 2 / ROBINS-I sur texte intégral (`rob_fulltext`, repli `gpt-6.1-terra`).
  - **`gpt-6-luna`** en secours léger de fin de cascade `batch`.
  - **Migration rétrocompatible transparente (`LEGACY_OPENAI_MODEL_ALIASES`)** : remappe silencieusement les anciens modèles dépréciés (`gpt-5-mini*` → `gpt-6.1-terra`, `gpt-5-nano*` → `gpt-6-luna`, `gpt-5` / `gpt-5-pro` / `o3*` → `gpt-6.2-sol`) tout en conservant `gpt-5.4`.
  - **Verrouillage strict sur `src/config/models.json`** : aucune surcharge utilisateur des modèles n'est exposée dans l'interface (`AiSettingsModal`), `PUT /api/preferences` met à jour uniquement `locale` (et neutralise les anciennes colonnes modèles D1), garantissant la reproductibilité méthodologique et le blocage FinOps des modèles non `batchSafe` sur les lots massifs.
- **Cascades sans escalade coûteuse & coupe-circuits** ([`src/services/openAiClient.ts`](./src/services/openAiClient.ts)) :
  - `fast` / `batch` : `gpt-6.1-terra` → `gpt-6-luna` (zéro escalade vers `gpt-5.4` ou `gpt-6.2-sol`).
  - `reasoning` : `gpt-5.4` → `gpt-6.1-terra` → `gpt-6-luna` → `gpt-6.2-sol`.
  - *Structured Outputs* (`json_schema`, `strict: true`), `reasoning_effort` normalisé dans `'none' | 'low' | 'medium' | 'high' | 'xhigh'`, *Exponential Backoff + Full Jitter* sur `429`/`5xx`, *fail-fast* immédiat sur `400`/`401`/`403`/`insufficient_quota`, bascule automatique sur `404 model_not_found`, isolation par lot (*Batch Fault Isolation*) et *Prompt Caching* OpenAI (`prompt_cache_key`).

---

## Stack technique

- **Interface** : React 19, TypeScript 7 (`strict: true`, zéro `any`), Tailwind CSS v4, Lucide Icons, `jsPDF`, `docx` (lazy), `pdfjs-dist` (lazy), `write-excel-file` (lazy), Vite 8
- **Backend & Base de données** : Cloudflare Pages Functions (`functions/`, `@cloudflare/workers-types`, `tsconfig.functions.json`) et Cloudflare D1 (SQLite, 5 migrations SQL dans `migrations/`)
- **Moteur booléen et validation syntaxique** : moteur algébrique déterministe pur TypeScript ([`src/services/rustEngineService.ts`](./src/services/rustEngineService.ts), [`src/services/queryPatchEngine.ts`](./src/services/queryPatchEngine.ts))
- **Référentiel pharmacologique & CI** : scripts Python 3.12 stdlib (`scripts/pharma/`), instantané JSON paresseux (`src/data/bdpm-mesh-inn-index.json`), workflows GitHub Actions (`ci.yml`, `pharma-ci.yml`, `update-bdpm-pharma-index.yml`)
- **Persistance** : Cloudflare D1 (comptes, identités OAuth, sessions, coffre chiffré AES-256-GCM, revues en delta) + cache local `IndexedDB` scopé par utilisateur
- **Qualité et tests** : Vitest 5 (**69 suites / 631 tests unitaires** couvrant syntaxe multi-bases, moteur AST/PRESS, registre modèles verrouillé, authentification multi-OAuth / liaison / admin / onboarding vidéo, coffre AES-256-GCM / zéro-egress, observabilité & diagnostics assainis, persistance D1 en delta, expansion pharmacologique BDPM/RxNorm, HeTOP, dédoublonnage Bramer/RIS, screening, PRISMA, PROSPERO, RoB 2 / ROBINS-I texte intégral PMC/PDF, exports natifs Excel `.xlsx` & Word `.docx`, sécurité CSP et résilience réseau), **15 tests Python** (`scripts/pharma/tests/`), `tsc --noEmit && tsc -p tsconfig.functions.json --noEmit` et `oxlint`

---

## Installation et commandes locales

### Prérequis

- **Node.js** ≥ 20 et `npm`
- **Wrangler CLI** (`npx wrangler`) pour le développement local avec Cloudflare Pages Functions et D1
- **Python** ≥ 3.12 (optionnel, uniquement pour régénérer/auditer l'index pharmacologique ANSM/BDPM ; aucune dépendance `pip`)
- **Configuration locale backend (`.dev.vars`)** : copier [`.dev.vars.example`](./.dev.vars.example) vers `.dev.vars` (ignoré par Git) et renseigner :
  - `ADMIN_EMAILS` (liste d'emails administrateurs racines séparés par des virgules)
  - `VAULT_MASTER_KEY` (clé maître AES-256-GCM : 32 octets aléatoires encodés en base64, ex. `openssl rand -base64 32`)
  - Au moins un fournisseur OAuth2 : `GOOGLE_CLIENT_ID`/`SECRET`, `MICROSOFT_CLIENT_ID`/`SECRET` et/ou `ORCID_CLIENT_ID`/`SECRET`
  - `APP_ORIGIN` (ex. `http://127.0.0.1:8788` en local)
- **Les 3 accès API utilisateur** (configurés, chiffrés côté serveur et validés depuis *Configuration initiale* ou *Paramètres & API*) :
  - Clé API **OpenAI** (`sk-...`)
  - Clé API **NCBI PubMed** (gratuite sur [ncbi.nlm.nih.gov](https://www.ncbi.nlm.nih.gov/account/settings/))
  - Identifiants **HeTOP / CISMeF** (CHU de Rouen)
- Pour les suites d'évaluation *live* en ligne de commande uniquement : copier [`.env.example`](./.env.example) vers `.env.local` (`OPENAI_API_KEY`, `NCBI_API_KEY`, `HETOP_USER`, `HETOP_PASS`, sans préfixe `VITE_`).

### Commandes

```bash
# Installer les dépendances
npm install

# Appliquer les migrations D1 en local (migrations/0001 à 0005)
npx wrangler d1 migrations apply meshcraft-db --local

# Lancer les Pages Functions + D1 en local (port 8788) après build
npm run build
npx wrangler pages dev dist --port 8788

# Optionnel : lancer Vite avec proxy automatique vers Wrangler (hot-reload front)
npm run dev:wrangler

# Vérifier le typage TypeScript strict (front + Cloudflare Pages Functions, 0 erreur)
npm run typecheck

# Exécuter le linter (oxlint)
npm run lint

# Exécuter la suite unitaire complète (Vitest — 69 suites / 631 tests)
npm test

# Compiler le bundle de production (dist/)
npm run build

# Exécuter les tests Python du pipeline pharmacologique (hors-ligne)
python -m unittest discover -s scripts/pharma/tests -v

# Régénérer et auditer l'index pharmacologique ANSM/BDPM × NLM MeSH × RxNorm
python scripts/pharma/build_bdpm_mesh_index.py --refresh --audit-report
python scripts/pharma/audit_index.py --index src/data/bdpm-mesh-inn-index.json --fail-on-critical

# Suites d'évaluation / tests live (nécessite des clés API dans .env.local)
npm run test:live
npm run test:eval
npm run test:benchmark
```

*(Sous Windows PowerShell, utiliser `npm.cmd` et `npx.cmd` si nécessaire.)*

---

## Déploiement (Cloudflare Pages + D1)

Le projet se déploie directement sur **Cloudflare Pages** avec [`wrangler.jsonc`](./wrangler.jsonc) :

- **Build command** : `npm run build`
- **Build output directory** : `dist` (inclut automatiquement [`public/_headers`](./public/_headers) et le chunk paresseux `bdpm-mesh-inn-index-*.js`)
- **Functions directory** : `functions` (routes `/api/auth/*`, `/api/admin/*`, `/api/secrets/*`, `/api/reviews/*`, `/api/preferences`, `/api/ai/chat`, `/api/ncbi/*`, `/api/hetop/*`)
- **Binding D1** : `DB` → base `meshcraft-db` (`npx wrangler d1 migrations apply meshcraft-db --remote` avant mise en production)
- **Variables & secrets Cloudflare Pages** (aucune variable `VITE_*` requise) :
  - `ADMIN_EMAILS`, `VAULT_MASTER_KEY`, `APP_ORIGIN` (et optionnellement `ALLOWED_ORIGIN`)
  - Fournisseurs OAuth2 actifs : `GOOGLE_CLIENT_ID`/`SECRET`, `MICROSOFT_CLIENT_ID`/`SECRET`, `ORCID_CLIENT_ID`/`SECRET`
  - URI de redirection à déclarer chez chaque fournisseur :
    - `https://<votre-domaine>/api/auth/callback/google`
    - `https://<votre-domaine>/api/auth/callback/microsoft`
    - `https://<votre-domaine>/api/auth/callback/orcid`

---

## Limites méthodologiques

- Les modèles de langage assistent la structuration PICO/PECO, l'audit des équations, le pré-tri titre/résumé et le pré-repérage des biais.
- L'expansion pharmacologique par classe reflète les **spécialités effectivement commercialisées en France** (ANSM/BDPM) à la date du snapshot ; pour une revue internationale, les DCI hors France proposées ou saisies peuvent être ajoutées via le tiroir dédié (`+ Ajouter`).
- **La décision finale d'inclusion/exclusion** (idéalement en double lecture humaine en aveugle via Rayyan) et **l'évaluation définitive du risque de biais** (RoB 2, ROBINS-I, AMSTAR 2) requièrent impérativement la lecture humaine des textes intégraux.
- Les résultats PubMed reflètent l'état de MEDLINE/PubMed à la date d'interrogation ; une revue systématique conforme PRISMA 2020 implique d'exécuter également les équations générées sur **Embase** et **Cochrane CENTRAL**.

Pour le détail des options de recherche et de leurs justifications méthodologiques, voir [`docs/guide-methodologie.md`](./docs/guide-methodologie.md).
