/**
 * Service de configuration IA (modèles actifs) pour MeSHcraft Studio.
 *
 * Lot 3 (zéro-egress) :
 * - Aucune clé API n'est lue ni écrite dans `localStorage`, `sessionStorage` ou en mémoire globale.
 * - `getAiConfig().apiKey` vaut toujours `''` ; la disponibilité d'une clé OpenAI provient
 *   exclusivement du statut serveur (`secretsService.isOpenAiSecretConfigured()`).
 * - Les modèles actifs (`fastModel`, `reasoningModel`) sont strictement verrouillés sur
 *   `src/config/models.json` (aucune surcharge utilisateur possible).
 */

import { clearHetopCredentials, resetHetopCircuitBreaker } from './hetopService';
import { setNcbiApiKey } from './pubmedApi';
import { buildRoleModelCascade, getBatchSafeModels } from './modelRegistry';
import {
  OPENAI_ALLOWED_MODELS,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL,
  cleanApiKey,
  testOpenAiConnection
} from './openAiClient';
import {
  purgeLegacyClientSecrets,
  resetCachedSecretsStatus,
  setCachedSecretsStatus
} from './secretsService';

export type AiProvider = 'openai';
export type AiTaskTier = 'reasoning' | 'batch' | 'fast';

export interface AiConfig {
  provider: 'openai';
  apiKey: string;
  fastModel: string;
  reasoningModel: string;
}

export interface LocalModelStatus {
  online: boolean;
  provider: string;
  models: string[];
  activeModel: string;
  batchModel?: string;
  message: string;
}

export interface LiveAiConnectionResult extends LocalModelStatus {
  readonly latencyMs?: number;
  readonly httpStatus?: number;
}

const DEFAULT_CONFIG: AiConfig = {
  provider: 'openai',
  apiKey: '',
  fastModel: DEFAULT_FAST_MODEL,
  reasoningModel: DEFAULT_REASONING_MODEL
};

export function getFallbackModelsForTier(taskTier: AiTaskTier, primaryModel: string): readonly string[] {
  if (taskTier === 'batch' || taskTier === 'fast') {
    return getBatchSafeModels().filter((m) => m !== primaryModel);
  }
  return buildRoleModelCascade('extract_pico', primaryModel).fallbacks;
}

/**
 * Retourne le modèle OpenAI canonique défini dans `src/config/models.json` selon le tier :
 * - 'reasoning' -> DEFAULT_REASONING_MODEL
 * - 'fast' / 'batch' -> DEFAULT_FAST_MODEL
 * Toute surcharge utilisateur est ignorée.
 */
export function resolveActiveModelForTask(_config: AiConfig, taskTier: AiTaskTier = 'reasoning'): string {
  if (taskTier === 'reasoning') {
    return DEFAULT_REASONING_MODEL;
  }
  return DEFAULT_FAST_MODEL;
}

export function getActiveProviderLabel(config?: AiConfig, taskTier: AiTaskTier = 'reasoning'): string {
  const active = config || getAiConfig();
  const modelName = resolveActiveModelForTask(active, taskTier);
  return `OpenAI · ${modelName}`;
}

export function getAiConfig(): AiConfig {
  return {
    provider: 'openai',
    apiKey: '',
    fastModel: DEFAULT_FAST_MODEL,
    reasoningModel: DEFAULT_REASONING_MODEL
  };
}

export function saveAiConfig(config: Partial<AiConfig>): AiConfig {
  const legacyRecord = config as Record<string, unknown>;

  // Les modèles sont strictement verrouillés sur `src/config/models.json` :
  // toute tentative de surcharge `fastModel` / `reasoningModel` est ignorée.
  // Ne conserve JAMAIS la valeur de la clé API côté client ; met uniquement à jour
  // le drapeau booléen de configuration en mémoire si fourni (rétrocompatibilité tests).
  const hasExplicitKeyField =
    config.apiKey !== undefined || typeof legacyRecord.openaiApiKey === 'string';
  if (hasExplicitKeyField) {
    const rawKey =
      config.apiKey !== undefined
        ? config.apiKey
        : typeof legacyRecord.openaiApiKey === 'string'
          ? legacyRecord.openaiApiKey
          : '';
    const isConfigured = cleanApiKey(rawKey).length > 0;
    setCachedSecretsStatus({
      openai: isConfigured
        ? { configured: true, isValidated: false, validatedAt: null, hint: '••••', updatedAt: Date.now() }
        : { configured: false, isValidated: false, validatedAt: null, hint: null, updatedAt: null }
    });
  }

  purgeLegacyClientSecrets();
  return getAiConfig();
}

export function clearAiConfig(): AiConfig {
  purgeLegacyClientSecrets();
  resetCachedSecretsStatus();
  return { ...DEFAULT_CONFIG };
}

/**
 * Purge intégralement toutes les anciennes clés locales (OpenAI, HeTOP, NCBI)
 * et réinitialise les caches RAM.
 */
export function clearAllCredentials(): AiConfig {
  const emptyConfig = clearAiConfig();
  setNcbiApiKey('');
  clearHetopCredentials();
  resetHetopCircuitBreaker();
  return emptyConfig;
}

/**
 * Effectue un appel de vérification OpenAI via le serveur (`POST /api/secrets/openai/test`)
 * en mesurant la latence et en remontant toute erreur HTTP/réseau réelle.
 */
export async function testAiConnectionLive(
  overrideConfig?: Partial<AiConfig>
): Promise<LiveAiConnectionResult> {
  const baseConfig = getAiConfig();
  const activeReasoningModel = resolveActiveModelForTask(baseConfig, 'reasoning');
  const activeBatchModel = resolveActiveModelForTask(baseConfig, 'batch');
  const temporaryKey = cleanApiKey(overrideConfig?.apiKey);
  const testResult = await testOpenAiConnection(temporaryKey || undefined, activeReasoningModel);

  return {
    online: testResult.ok,
    provider: 'OpenAI',
    models: [...OPENAI_ALLOWED_MODELS],
    activeModel: activeReasoningModel,
    batchModel: activeBatchModel,
    ...(testResult.latencyMs > 0 ? { latencyMs: testResult.latencyMs } : {}),
    ...(testResult.httpStatus !== undefined ? { httpStatus: testResult.httpStatus } : {}),
    message: testResult.message
  };
}

export async function checkLocalAiStatus(overrideConfig?: Partial<AiConfig>): Promise<LocalModelStatus> {
  return testAiConnectionLive(overrideConfig);
}

export function canUnlockPrerequisitesModal(params: {
  readonly activeKey: string;
  readonly testedStatus: LiveAiConnectionResult | null;
  readonly isOpenAiConfiguredOnServer?: boolean;
}): boolean {
  if (params.testedStatus?.online) return true;
  if (params.testedStatus && !params.testedStatus.online && params.testedStatus.httpStatus) {
    return false;
  }
  if (params.isOpenAiConfiguredOnServer && !params.activeKey.trim()) {
    return true;
  }
  return params.activeKey.trim().length >= 10;
}

export function canUnlockAllPrerequisites(params: {
  readonly activeKey: string;
  readonly testedStatus: LiveAiConnectionResult | null;
  readonly ncbiKey: string;
  readonly ncbiTestedStatus: { readonly ok: boolean; readonly httpStatus?: number } | null;
  readonly hetopUser: string;
  readonly hetopPass: string;
  readonly hetopTestedStatus: { readonly ok: boolean } | null;
  readonly isOpenAiConfiguredOnServer?: boolean;
  readonly isNcbiConfiguredOnServer?: boolean;
  readonly isHetopConfiguredOnServer?: boolean;
}): boolean {
  if (
    !canUnlockPrerequisitesModal({
      activeKey: params.activeKey,
      testedStatus: params.testedStatus,
      isOpenAiConfiguredOnServer: params.isOpenAiConfiguredOnServer
    })
  ) {
    return false;
  }
  const ncbiOk = params.ncbiTestedStatus
    ? params.ncbiTestedStatus.ok
    : params.ncbiKey.trim().length >= 8 ||
      Boolean(params.isNcbiConfiguredOnServer && !params.ncbiKey.trim());
  if (!ncbiOk) {
    return false;
  }
  const hasHetopDraft = Boolean(params.hetopUser.trim() && params.hetopPass.trim());
  const hetopOk = params.hetopTestedStatus
    ? params.hetopTestedStatus.ok
    : hasHetopDraft || Boolean(params.isHetopConfiguredOnServer && !params.hetopUser.trim() && !params.hetopPass.trim());
  return hetopOk;
}
