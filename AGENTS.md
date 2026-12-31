# AGENTS.md — MeSHcraft Studio

> Lean operational guide for coding agents. See `gemini.md` for full scientific/PRISMA rules. Keep edits surgical and token-efficient.

---

## 1. Project Snapshot

- **Domain:** Medical systematic review & Boolean query platform (PRISMA 2020, PRISMA-S, PRESS 2015, Cochrane Handbook, PROSPERO, RoB 2).
- **Bilingual UI:** Strictly FR / EN via `src/i18n/index.tsx` (zero hardcoded UI strings in `.tsx`).
- **Stack:** React 19, TypeScript 7 (`strict: true`, zero `any`), Vite 8, Tailwind CSS 4, Vitest 5, Oxlint; backend on Cloudflare Pages Functions (`functions/`) + D1 (`migrations/0001..0005*.sql`) + IndexedDB; OpenAI Structured Outputs via `/api/ai/chat`.
- **Query Engine:** Pure deterministic TypeScript in `src/services/rustEngineService.ts` (no Rust/WASM crate in this repo — do not look for `Cargo.toml` or WASM builds). Compiles PubMed/MEDLINE, Embase.com, and Cochrane CENTRAL.
- **Auth & Branches:** Private OAuth2 PKCE (`google`, `microsoft`, `orcid`) with admin approval gate (no guest mode). Active work on `develop`; production on `main`. Never commit or push without explicit user approval.

---

## 2. Fast File Map

| Path | Responsibility |
| :--- | :--- |
| `src/App.tsx` (~2.0k L) | 4-step wizard state, `resultDataRef`, `step2LockEpochRef`, `handleUpdatePubMedQuery` / `handleRunManualAiAudit` / `handleRefreshPubMedAndAudit`, draft/D1 sync. |
| `src/components/PicoForm.tsx` | Step 1 clinical question, PICO/PECO toggle, filters, date range, AI extraction trigger. |
| `src/components/EquationOutput.tsx` (~1.1k L) | Step 2 root orchestrator (`QuerySyncPayload`, `EquationOutputProps`), 3-DB editor, unified CTA bar, benchmark PMIDs & PROSPERO accordion (`src/components/equation/*`). |
| `src/components/equation/` (`equationHelpers`, `useEquationMutations`, `PharmaExpansionDrawer`, `MeshAxesColumn`, `RefinementPreviewPanel`, `PressAuditPanel`) | Modular Step 2 layer (acyclic DAG): pure PRESS/editorial helpers, BDPM/mutation hook, BDPM/ATC drawer, MeSH/qualifier axis cards, AST refinement diff preview, 5-bucket PRESS audit panel. |
| `src/components/PrismaFlowchart.tsx` (~665 L) | Steps 3–4 root `React.memo` orchestrator (`PrismaFlowchartProps`), session state & unconditional hook lifecycle (`src/components/prisma/*`). |
| `src/components/prisma/` (`prismaHelpers`, `usePrismaWorkflowActions`, `Step3ScreeningView`, `Step4Rob2Tab`, `Step4PdfDropzone`, `Step4RobSignalingDrawer`, `Step4SynthesisViews`) | Modular Steps 3–4 layer (acyclic DAG): pure PRISMA/RoB/report/badge helpers, corpus/screening/RoB/PMC/PDF async hook, Step 3 screening view, Step 4 RoB 2/ROBINS-I grid, PDF/PMC dropzone, SQ drawer & PRISMA/Matrix/Report tabs. |
| `src/components/OnboardingModal.tsx`, `VideoTutorialModal.tsx`, `VideoTutorialContent.tsx`, `LinkedAccountsPanel.tsx`, `RootErrorBoundary.tsx` | 3-step onboarding wizard (Discovery → API Keys → Linked OAuth), standalone YouTube no-cookie tutorial modal (7 chapter jumps), shared OAuth panel, and root ErrorBoundary with sanitized diagnostic copy (`src/services/clientDiagnosticService.ts`). |
| `src/config/models.json` | Single source of truth: allowed OpenAI models, capabilities, legacy aliases, and per-role configs (`extract_pico`, `normalize_pico`, `audit_press`, `patch_ast`, `screen_batch`, `rob_batch`, `rob_fulltext`, `extract_study_data`, `prospero_draft`). |
| `src/services/modelRegistry.ts` | Static loader for `models.json`, `getRoleModelConfig`, `buildRoleModelCascade`, FinOps `batchSafe` guard. |
| `src/services/openAiClient.ts` | `/api/ai/chat` client, `strict: true` JSON Schema transport, `reasoning_effort` normalization, retry/backoff, timeout fail-fast cascade. |
| `src/services/localAiService.ts` (~60 L) | Pure re-export facade preserving all public AI exports (`openAiClient`, `aiConfigService`, `src/services/ai/*`). |
| `src/services/ai/` (`shared`, `picoQualification`, `pico`, `audit`, `patch`, `screening`, `rob2`, `robFullText`) | Modular LLM layer (acyclic DAG): shared utils/JSON/compression, PICO qualification & extraction, PRESS audit + schemas, AST patch, screening cache/batch, RoB 2 batch & full-text RoB/matrix extraction. |
| `src/services/multiAgentWorkflow.ts` (~55 L) | Pure re-export facade preserving all public workflow exports (`src/services/workflow/*` + legacy re-exports). |
| `src/services/workflow/` (`shared`, `queryCompiler`, `blockMutations`, `editorialGuards`, `pipeline`) | Modular workflow layer (acyclic DAG): core types/fingerprints/dates, 3-DB compiler & collision dedup, pure `MappedBlock` mutations, pharma/editorial guards & BDPM reconciliation, multi-agent pipeline orchestration. |
| `src/services/rustEngineService.ts` (~45 L) | Pure TypeScript re-export facade preserving all 62 public engine exports (`src/services/engine/*`). |
| `src/services/engine/` (`textNormalization`, `axisCompiler`, `auditObservations`, `pressAudit`, `multiBaseAudit`) | Pure deterministic TypeScript engine (acyclic DAG): normalization/truncation/subsumption/qualifiers (`excludedQualifiers`), 3-DB Boolean compiler, 5-bucket `partitionAuditObservations` & CTA state machine, PRESS scoring & `INPUT_TERM_NOISE_WORDS`, multi-base translation audit. |
| `src/services/queryPatchEngine.ts` | Atomic AST patch transaction (`add_group`, `add_synonyms`, `remove_synonyms`, `update_broader_root`, `set_axis_operator`, `remove_group`, `deactivate_axis`), rollback & diff preview. |
| `src/services/meshDatabase.ts` | HeTOP + NCBI Entrez MeSH/SCR resolution, Tree Numbers & subheadings. |
| `src/services/pharmaExpansionService.ts` | Lazy `src/data/bdpm-mesh-inn-index.json` lookup, bilingual `searchPharmaClassesSync`, `resolveVerifiedPharmaHints`. |
| `src/services/robDecisionEngine.ts`, `pdfTextExtractor.ts`, `pmcXmlExtractor.ts` | Deterministic RoB 2 (22 SQ) & adapted ROBINS-I (7 domains, 17 SQ) decision trees, lazy `pdfjs-dist` browser PDF extractor, and PMC JATS XML OA full-text extractor. |
| `src/services/matrixExcelExport.ts`, `docxExportService.ts`, `step4VisualExports.ts` | Lazy `write-excel-file` `.xlsx` matrix exporter, lazy `docx` Word exporter (PROSPERO, Landscape matrix, Portrait+Landscape PRISMA report), PRISMA 2020 & RoB SVG/PNG HD exporters. |
| `src/services/onboardingState.ts` | Persisted 3-step onboarding state machine (OAuth redirect TTL resume) & YouTube no-cookie chapter URLs. |
| `src/services/prismaReport.ts` | PRISMA 2020 counts, structured `buildThesisMethodologyDocument` (Sections A–F incl. ICMJE/PRISMA-trAIce AI disclosure), Markdown/Word methods report, `buildPharmaExpansionMethodologyNote`. |
| `src/services/prosperoService.ts` | Deterministic PROSPERO 2025/2026 fields, `extractValidatedDescriptorsFromBlocks`, draft & PDF export. |
| `src/services/reviewStorageService.ts` | IndexedDB persistence, `__active_draft__`, `stripSensitiveKeys`, JSON import/export. |
| `src/services/cloudReviewStorageAdapter.ts` | Cloudflare D1 review sync adapter (`/api/reviews/*`). |
| `src/i18n/index.tsx` (~2.6k L) | Typed FR/EN dictionaries (`frDictionary`, `enDictionary`, `useTranslation`). |
| `functions/api/ai/chat.ts` | Zero-egress OpenAI proxy (90s upstream timeout, `models.json` allowlist, secret redaction). |
| `functions/api/_middleware.ts` | Fail-closed session cookie auth (`status === 'approved'`), CSRF `Origin` check, `X-Request-Id` header, and structured JSON `console.error` logging on `5xx`/`429`/unhandled errors. |
| `public/_headers` | Strict CSP (`connect-src 'self'`, `frame-src https://www.youtube-nocookie.com`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`. |
| `scripts/pharma/build_bdpm_mesh_index.py` | CI builder for `src/data/bdpm-mesh-inn-index.json` (never hand-edit the JSON snapshot). |

---

## 3. Commands & Fast Feedback Loop

### Single-File Iteration (always prefer during development)
```bash
npx vitest run tests/unit/<file>.test.ts
```

### Mandatory Pre-Commit Gate (all 4 must exit 0)
```bash
npm run typecheck   # tsc --noEmit && tsc -p tsconfig.functions.json --noEmit
npm run lint        # oxlint src tests (0 errors; only 4 preexisting only-export-components warnings)
npm test            # vitest run (full offline unit suite)
npm run build       # tsc --noEmit && vite build
```

- **Windows PowerShell 5.1:** chain with `;` and check `$LASTEXITCODE` (never `&&`); use `npm.cmd` / `npx.cmd`.
- **Optional suites (manual/CI only):** `npm run test:live`, `npm run test:eval`, `npm run test:benchmark`.

---

## 4. Non-Negotiable Invariants

### Query & Multi-Base Engine
- Keep Boolean parsing, compilation, subsumption, and PRESS scoring in pure engine services — never in `.tsx`.
- Guarantee strict 3-base parity (**PubMed**, **Embase.com**, **Cochrane CENTRAL**), balanced `()`/`""`/`''`, and truncation stems `>= 5` chars.
- Use non-destructive Cochrane animal exclusion: `NOT ("Animals"[Mesh] NOT "Humans"[Mesh])` (never default `AND "Humans"[mh]`).
- Expose `prunedBySubsumption` in `compiledInventory` so audits never flag subsumed `[tiab]` terms as missing.
- Subtract `excludedQualifiers` in `resolveActiveSubheadingsRust` across all 3 bases so unchecked inferred qualifiers survive recompilation.
- **Zero hardcoded medical dictionaries** in `src/` (only generic grammatical rules + official APIs + CI-built BDPM snapshot).

### Inactive Axes Isolation (`active === false`)
- Always check `isMappedBlockActive(block)` (`block.active !== false && block.structuredAxis?.active !== false`) when consuming `mappedBlocks`.
- Exclude inactive axes from 3-base compilation (`buildQuerySyntax`), manual AI re-audit (`activeMappedBlocks` in `App.tsx`), PRISMA-S methods (`buildPharmaExpansionMethodologyNote`), and PROSPERO (`extractValidatedDescriptorsFromBlocks`).
- Preserve inactive block descriptors, synonyms, and BDPM selections in state for reversible re-enable.

### LLM Registry, Strict Schemas & Latency
- Keep all model IDs, tiers, `reasoningEffort`, `maxCompletionTokens`, and `timeoutMs` strictly locked to `src/config/models.json` (no user model overrides; `PUT /api/preferences` updates `locale` only).
- `audit_press` defaults to `gpt-6.1-terra` (`reasoningEffort: "medium"`, `timeoutMs: 60000`); `patch_ast` defaults to `gpt-6.1-terra` (`reasoningEffort: "low"`, `timeoutMs: 45000`); `screen_batch` / `rob_batch` strictly require `batchSafe: true`.
- Never hardcode active model IDs in unit tests; import helpers/constants from `modelRegistry.ts` or `localAiService.ts`.
- Every OpenAI `json_schema` must enforce `strict: true`: `additionalProperties: false` and all keys in `required` at every nested object level.
- Keep new `CritiqueReport` / `MappedBlock` fields strictly optional for D1/IndexedDB backward compatibility.
- Distinguish explicit empty arrays (e.g. `suggestedAxesToTest: []`) from absent legacy fields (`undefined`).
- In `openAiClient.ts`, client timeouts (`TimeoutError` / `AbortError`, non-external) must fail-fast to the next fallback model (1 attempt per model; keep `maxAttempts = 2` only for fast transient `429`/`5xx`/network errors).

### Audit ↔ CTA 1:1 Alignment
- `partitionAuditObservations` (`autoPatchableWarnings`) and `resolveRefinementCtaState` (`autoPatchableWarningCount`) must share the exact predicate:
  `severity === 'warning' && (resolutionOwner === 'auto_patchable' || resolutionOwner === undefined)`.
- `resolveRefinementCtaState` priority order: `isPubMedQueryModified === true` → `'refresh_pubmed_and_audit'`, then `isAiAuditStale` → `'re_audit'`.
- Render `user_editorial_decision` exclusively in the amber panel (0 duplicates in main lists).
- Route `severity: 'info'` outside `screening_stage` to `informativeNotes` (neutral `Info`, never under *Suggested technical adjustments*).
- Collapse `okItems` in `<details>`; render `resolutionOwner === 'none'` recommendations neutrally (`Info`, never amber `AlertTriangle`).

### Zero-Hallucination & Multi-Specialty Guards
- Resolve `suggestedPharmaClassHints` strictly via `resolveVerifiedPharmaHints` against `bdpm-mesh-inn-index.json` (`>= 80%` discriminant-token coverage excluding generic pharma stopwords; never display unverified hints).
- Resolve `suggestedRemovableConcepts` via `resolveVerifiedRemovableConcepts` against active blocks and require `removeDescriptorOrGroupFromBlock(...).removed === true` (`last_emittable_term`).
- Enforce `last_positive_axis` on axis toggle (`P`/`I`/`C`/`O`).
- In `isLikelyPharmaAxisBlock`, NLM Tree Numbers take absolute priority: if all resolved MeSH descriptors have non-empty `treeNumbers` (outside `GENERIC_PLACEHOLDER_MESH_IDS`: `D004364`, `D011307`, `D009585`) and none starts with `D`, return `false` immediately.
- Protect `hasPostposedDrugInducedAdjective` with `NON_PATHOLOGICAL_PROCESS_HEAD_RE` against false `/chemically induced` on process/care nouns.
- Restrict `INPUT_TERM_NOISE_WORDS` to grammatical framing words only (never clinical outcomes or care settings).

### Step 2 Concurrency, Security & i18n
- Guard all 7 Step 1–2 async handlers (`handleGenerate`, `handlePreviewAuditRefinement`, `handleCommitAuditRefinement`, `handleToggleAxisActive`, `handleUpdatePubMedQuery`, `handleRunManualAiAudit`, `handleRefreshPubMedAndAudit`) with synchronous numeric `step2LockEpochRef` (`bypassBusyLock: true` for internal chained calls only) + `pipelineEpochRef`.
- Never relax `public/_headers` CSP for third-party trackers/beacons.
- Never persist or export API keys (`stripSensitiveKeys`); keep user secrets server-side in D1 `user_secrets`.
- Add every new UI label to both `frDictionary` and `enDictionary` in `src/i18n/index.tsx`, and remove dead i18n keys immediately.

---

## 5. Agent Operating Rules (Token-Saving Protocol)

- **Targeted Reads Only:** `i18n/index.tsx` (~2.1k) and `App.tsx` (~2.0k) are large. Locate exact lines via search (`Select-String`) first, then read narrow line ranges — never dump whole files.
- **Audit Before Multi-File Edits:** Run a brief read-only diagnostic (exact files, lines, impacted tests) before implementing cross-cutting changes.
- **Surgical Diffs & Pure Helpers:** Avoid cosmetic rewrites and dead code. Extract new business rules as small exported pure functions so unit tests run in milliseconds without DOM mounting.
- **Verify Before Hand-Off:** Run single-file Vitest while iterating, then the full 4-command gate (`typecheck`, `lint`, `test`, `build`) before reporting.
- **No Unsolicited Commits:** Never commit, push, or merge without explicit user confirmation; always report verification results and `git diff --stat`.
- **Maintenance Rule:** Update `AGENTS.md` only when a core file path or invariant changes (1–3 line delta; never exceed 200 lines; never append lot changelogs).
