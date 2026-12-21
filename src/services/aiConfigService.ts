/**
 * Service de configuration IA & gestion des identifiants locaux (sessionStorage) pour MeSHcraft Studio.
 *
 * Centralise la configuration OpenAI (`AiConfig`), la résolution du modèle par tier,
 * la vérification live de connexion et les prédicats de déverrouillage des prérequis.
 * Ré-exporté intégralement par `localAiService.ts` pour rétrocompatibilité.
 */

import { clearHetopCredentials, resetHetopCircuitBreaker } from './hetopService';
import { setNcbiApiKey } from './pubmedApi';
import { buildRoleModelCascade, getBatchSafeModels } from './modelRegistry';
import {
  OPENAI_ALLOWED_MODELS,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL,
  cleanApiKey,
  validateOpenAiModel,
  testOpenAiConnection
} from './openAiClient';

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

const CONFIG_STORAGE_KEY = 'meshcraft_ai_config';

export function getFallbackModelsForTier(taskTier: AiTaskTier, primaryModel: string): readonly string[] {
  if (taskTier === 'batch' || taskTier === 'fast') {
    return getBatchSafeModels().filter((m) => m !== primaryModel);
  }
  return buildRoleModelCascade('extract_pico', primaryModel).fallbacks;
}

/**
 * Sélectionne automatiquement le modèle OpenAI optimal selon la criticité de la tâche :
 * - 'reasoning' (Audit PRESS, affinage PICO) -> config.reasoningModel
 * - 'fast' / 'batch' (Structuration PICO, normalisation, dépouillement, RoB 2) -> config.fastModel
 */
export function resolveActiveModelForTask(config: AiConfig, taskTier: AiTaskTier = 'reasoning'): string {
  if (taskTier === 'reasoning') {
    return validateOpenAiModel(config.reasoningModel, DEFAULT_REASONING_MODEL);
  }
  return validateOpenAiModel(config.fastModel, DEFAULT_FAST_MODEL);
}

export function getActiveProviderLabel(config?: AiConfig, taskTier: AiTaskTier = 'reasoning'): string {
  const active = config || getAiConfig();
  const modelName = resolveActiveModelForTask(active, taskTier);
  return `OpenAI · ${modelName}`;
}

export function getAiConfig(): AiConfig {
  try {
    const saved = sessionStorage.getItem(CONFIG_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as Record<string, unknown>;
      const rawKey =
        typeof parsed.apiKey === 'string'
          ? parsed.apiKey
          : typeof parsed.openaiApiKey === 'string'
            ? parsed.openaiApiKey
            : '';
      const rawFastModel =
        typeof parsed.fastModel === 'string'
          ? parsed.fastModel
          : typeof parsed.openaiBatchModel === 'string'
            ? parsed.openaiBatchModel
            : undefined;
      const rawReasoningModel =
        typeof parsed.reasoningModel === 'string'
          ? parsed.reasoningModel
          : typeof parsed.openaiModel === 'string'
            ? parsed.openaiModel
            : undefined;

      return {
        provider: 'openai',
        apiKey: cleanApiKey(rawKey),
        fastModel: validateOpenAiModel(rawFastModel, DEFAULT_FAST_MODEL),
        reasoningModel: validateOpenAiModel(rawReasoningModel, DEFAULT_REASONING_MODEL)
      };
    }
  } catch {}
  return { ...DEFAULT_CONFIG };
}

export function saveAiConfig(config: Partial<AiConfig>): AiConfig {
  const current = getAiConfig();
  const legacyRecord = config as Record<string, unknown>;
  const rawKey =
    config.apiKey !== undefined
      ? config.apiKey
      : typeof legacyRecord.openaiApiKey === 'string'
        ? legacyRecord.openaiApiKey
        : current.apiKey;
  const rawFast =
    config.fastModel !== undefined
      ? config.fastModel
      : typeof legacyRecord.openaiBatchModel === 'string'
        ? legacyRecord.openaiBatchModel
        : current.fastModel;
  const rawReasoning =
    config.reasoningModel !== undefined
      ? config.reasoningModel
      : typeof legacyRecord.openaiModel === 'string'
        ? legacyRecord.openaiModel
        : current.reasoningModel;

  const updated: AiConfig = {
    provider: 'openai',
    apiKey: cleanApiKey(rawKey),
    fastModel: validateOpenAiModel(rawFast, DEFAULT_FAST_MODEL),
    reasoningModel: validateOpenAiModel(rawReasoning, DEFAULT_REASONING_MODEL)
  };

  try {
    sessionStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(updated));
    try {
      localStorage.removeItem(CONFIG_STORAGE_KEY);
    } catch {}
  } catch {}
  return updated;
}

export function clearAiConfig(): AiConfig {
  try {
    sessionStorage.removeItem(CONFIG_STORAGE_KEY);
  } catch {}
  try {
    localStorage.removeItem(CONFIG_STORAGE_KEY);
  } catch {}
  return { ...DEFAULT_CONFIG };
}

/**
 * Purge intégralement toutes les clés API (OpenAI, NCBI)
 * et identifiants HeTOP/CISMeF en sessionStorage, localStorage (héritage) et caches RAM.
 */
export function clearAllCredentials(): AiConfig {
  const emptyConfig = clearAiConfig();
  setNcbiApiKey('');
  clearHetopCredentials();
  resetHetopCircuitBreaker();
  return emptyConfig;
}

/**
 * Effectue un appel léger de vérification de la connexion OpenAI (clé + modèle d'analyse)
 * en mesurant la latence et en remontant toute erreur HTTP/réseau réelle.
 */
export async function testAiConnectionLive(
  overrideConfig?: Partial<AiConfig>
): Promise<LiveAiConnectionResult> {
  const baseConfig = getAiConfig();
  const merged: AiConfig = {
    provider: 'openai',
    apiKey: cleanApiKey(overrideConfig?.apiKey !== undefined ? overrideConfig.apiKey : baseConfig.apiKey),
    fastModel: validateOpenAiModel(overrideConfig?.fastModel ?? baseConfig.fastModel, DEFAULT_FAST_MODEL),
    reasoningModel: validateOpenAiModel(
      overrideConfig?.reasoningModel ?? baseConfig.reasoningModel,
      DEFAULT_REASONING_MODEL
    )
  };
  const activeReasoningModel = resolveActiveModelForTask(merged, 'reasoning');
  const activeBatchModel = resolveActiveModelForTask(merged, 'batch');
  const testResult = await testOpenAiConnection(merged.apiKey, activeReasoningModel);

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
}): boolean {
  if (params.testedStatus?.online) return true;
  if (params.testedStatus && !params.testedStatus.online && params.testedStatus.httpStatus) {
    return false;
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
}): boolean {
  if (!canUnlockPrerequisitesModal({ activeKey: params.activeKey, testedStatus: params.testedStatus })) {
    return false;
  }
  const ncbiOk = params.ncbiTestedStatus
    ? params.ncbiTestedStatus.ok
    : params.ncbiKey.trim().length >= 8;
  if (!ncbiOk) {
    return false;
  }
  const hetopOk = params.hetopTestedStatus
    ? params.hetopTestedStatus.ok
    : Boolean(params.hetopUser.trim() && params.hetopPass.trim());
  return hetopOk;
}
