/**
 * Façade de ré-export du pipeline multi-agents et des mutations PICO/MeSH pour MeSHcraft Studio.
 *
 * L'implémentation est découpée en sous-modules cohérents (DAG acyclique) sous `src/services/workflow/*`.
 * Ce module préserve intégralement la surface publique historique (64 symboles, zéro rupture d'import).
 */

export type {
  ClinicalPicoExtractionResult,
  PicoSemanticQualifications
} from './localAiService';

export type {
  CritiqueReport,
  AuditObservationEntry,
  AuditObservationItem,
  PressCriterionScore,
  PressStatusLevel
} from './rustEngineService';

export { normalizeAuditObservation } from './rustEngineService';

export type {
  PicoInputs,
  PipelineSettings,
  MappedBlock,
  PipelineExecutionResult,
  LocalQuerySyncPayload,
  WizardStepAccessState,
  EffectiveDateBounds
} from './workflow/shared';

export {
  normalizeSearchStrategy,
  normalizeLegacyPicoFingerprint,
  buildEffectivePipelineSettings,
  computePicoGenerationFingerprint,
  hasMissingPubMedTitleSample,
  isPubMedCountStaleForResult,
  shouldInvalidateScreeningForPubMedUpdate,
  shouldResetScreeningAfterPatchCommit,
  canAccessWizardStep,
  isMappedBlockActive,
  resolveSessionLoadedQueryReset,
  resolveFreshReviewSettings,
  applyManualAiAuditReportToResult,
  computeRefinementStateFingerprint,
  resolvePostCommitNoOpFingerprint,
  resolveManualAuditContext,
  toEmbaseDate,
  resolveEffectiveDateBounds
} from './workflow/shared';

export * from './workflow/queryCompiler';
export * from './workflow/blockMutations';
export * from './workflow/editorialGuards';
export * from './workflow/pipeline';
