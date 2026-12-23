/**
 * Façade de ré-export du service d'Intelligence Artificielle Cloud (OpenAI) pour MeSHcraft Studio.
 *
 * L'implémentation est découpée en sous-modules cohérents (DAG acyclique) sous `src/services/ai/*`.
 * Ce module préserve intégralement la surface publique historique (zéro rupture d'import).
 */

export {
  OPENAI_ALLOWED_MODELS,
  LEGACY_OPENAI_MODEL_ALIASES,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL,
  cleanApiKey,
  resolveLegacyOpenAiModelAlias,
  validateOpenAiModel,
  redactSecretPatterns,
  computeBackoffDelayMs,
  callOpenAiStructured,
  testOpenAiConnection
} from './openAiClient';

export type {
  OpenAiUsage,
  OpenAiJsonSchemaSpec,
  OpenAiStructuredCallParams,
  OpenAiStructuredResult
} from './openAiClient';

export {
  getFallbackModelsForTier,
  resolveActiveModelForTask,
  getActiveProviderLabel,
  getAiConfig,
  saveAiConfig,
  clearAiConfig,
  clearAllCredentials,
  testAiConnectionLive,
  checkLocalAiStatus,
  canUnlockPrerequisitesModal,
  canUnlockAllPrerequisites
} from './aiConfigService';

export type {
  AiProvider,
  AiTaskTier,
  AiConfig,
  LocalModelStatus,
  LiveAiConnectionResult
} from './aiConfigService';

export * from './ai/shared';
export * from './ai/picoQualification';
export * from './ai/pico';
export * from './ai/audit';
export * from './ai/patch';
export * from './ai/screening';
export * from './ai/rob2';
export * from './ai/robFullText';
