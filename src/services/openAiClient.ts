/**
 * Client OpenAI Cloud officiel pour MeSHcraft Studio
 *
 * Centralise :
 * - les modèles autorisés, alias rétrocompatibles et capacités dérivés du registre `src/config/models.json` ;
 * - les appels structurés (`response_format: { type: 'json_schema', strict: true }`) ;
 * - la résilience réseau (fail-fast 401/403, remontée explicite 404 model_not_found/deprecated,
 *   backoff + jitter sur 429/5xx, fallback modèles, AbortSignal) ;
 * - le masquage des secrets (`sk-...`) et le suivi d'utilisation (`usage`).
 */

import { inspectResponseForAuthInvalidation } from './authService';
import { testSecret } from './secretsService';
import {
  getAllowedModels,
  getDefaultFastModel,
  getDefaultReasoningModel,
  getLegacyModelAliases,
  getModelCapabilities,
  getModelCapabilitiesMap,
  isReasoningFamilyModel,
  resolveModelAlias,
  type OpenAiAllowedModel,
  type OpenAiModelCapabilities,
  type OpenAiModelRole,
  type OpenAiReasoningEffort
} from './modelRegistry';

export type { OpenAiAllowedModel, OpenAiModelCapabilities, OpenAiModelRole, OpenAiReasoningEffort };

export const OPENAI_ALLOWED_MODELS: readonly OpenAiAllowedModel[] = getAllowedModels();

export const DEFAULT_FAST_MODEL: OpenAiAllowedModel = getDefaultFastModel();
export const DEFAULT_REASONING_MODEL: OpenAiAllowedModel = getDefaultReasoningModel();

/**
 * Table de migration transparente des modèles OpenAI dépréciés
 * vers leurs remplaçants officiels actifs (source : `src/config/models.json`).
 */
export const LEGACY_OPENAI_MODEL_ALIASES: Readonly<Record<string, OpenAiAllowedModel>> =
  getLegacyModelAliases();

export function resolveLegacyOpenAiModelAlias(model: string | undefined): OpenAiAllowedModel | null {
  return resolveModelAlias(model);
}

export const OPENAI_MODEL_CAPABILITIES: Readonly<Record<OpenAiAllowedModel, OpenAiModelCapabilities>> =
  getModelCapabilitiesMap();

export function isReasoningFamilyOpenAiModel(model: string): boolean {
  return isReasoningFamilyModel(model);
}

export function getOpenAiModelCapabilities(model: string): OpenAiModelCapabilities | undefined {
  return getModelCapabilities(model);
}

export function resolveReasoningEffortForModel(
  model: string,
  requestedEffort?: OpenAiReasoningEffort
): OpenAiReasoningEffort | undefined {
  if (!requestedEffort) return undefined;
  const caps = getOpenAiModelCapabilities(model);
  if (!caps) return requestedEffort;
  if (caps.supportedEfforts.includes(requestedEffort)) {
    return requestedEffort;
  }
  if (requestedEffort === 'minimal' || requestedEffort === 'none') {
    return caps.minimalEffortToken;
  }
  if (requestedEffort === 'xhigh' && caps.supportedEfforts.includes('high')) {
    return 'high';
  }
  return caps.supportedEfforts[0];
}

export interface OpenAiUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: {
    readonly cached_tokens?: number;
  };
  completion_tokens_details?: {
    readonly reasoning_tokens?: number;
  };
}

export interface SessionOpenAiUsageBucket {
  readonly calls: number;
  readonly promptTokens: number;
  readonly cachedTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
}

export interface SessionOpenAiUsageSummary {
  readonly callCount: number;
  readonly promptTokens: number;
  readonly cachedTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly totalTokens: number;
  readonly pdfSha256CacheHits: number;
  readonly byModel: Readonly<Record<string, SessionOpenAiUsageBucket>>;
  readonly byRole: Readonly<Record<string, SessionOpenAiUsageBucket>>;
}

interface MutableUsageBucket {
  calls: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
}

let sessionUsageState: {
  callCount: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  pdfSha256CacheHits: number;
  byModel: Record<string, MutableUsageBucket>;
  byRole: Record<string, MutableUsageBucket>;
} = {
  callCount: 0,
  promptTokens: 0,
  cachedTokens: 0,
  completionTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
  pdfSha256CacheHits: 0,
  byModel: {},
  byRole: {}
};

function accumulateUsageBucket(
  map: Record<string, MutableUsageBucket>,
  key: string,
  usage: OpenAiUsage,
  cached: number,
  reasoning: number
): void {
  const prev = map[key] ?? {
    calls: 0,
    promptTokens: 0,
    cachedTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0
  };
  map[key] = {
    calls: prev.calls + 1,
    promptTokens: prev.promptTokens + usage.prompt_tokens,
    cachedTokens: prev.cachedTokens + cached,
    completionTokens: prev.completionTokens + usage.completion_tokens,
    reasoningTokens: prev.reasoningTokens + reasoning
  };
}

function recordSessionOpenAiUsage(
  modelUsed: string,
  usage?: OpenAiUsage,
  role?: OpenAiModelRole
): void {
  if (!usage) return;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? 0;
  sessionUsageState.callCount += 1;
  sessionUsageState.promptTokens += usage.prompt_tokens;
  sessionUsageState.cachedTokens += cached;
  sessionUsageState.completionTokens += usage.completion_tokens;
  sessionUsageState.reasoningTokens += reasoning;
  sessionUsageState.totalTokens += usage.total_tokens;

  accumulateUsageBucket(sessionUsageState.byModel, modelUsed, usage, cached, reasoning);
  if (role) {
    accumulateUsageBucket(sessionUsageState.byRole, role, usage, cached, reasoning);
  }
}

/**
 * Incrémente le compteur de court-circuits PDF par `sha256` (0 token consommé ou reprise granulaire).
 */
export function recordPdfSha256CacheHit(count = 1): void {
  if (!Number.isFinite(count) || count <= 0) return;
  sessionUsageState.pdfSha256CacheHits += Math.floor(count);
}

/**
 * Retourne un instantané immuable de la consommation OpenAI de la session courante (FinOps).
 */
export function getSessionOpenAiUsage(): SessionOpenAiUsageSummary {
  const byModelCopy: Record<string, SessionOpenAiUsageBucket> = {};
  for (const [model, stats] of Object.entries(sessionUsageState.byModel)) {
    byModelCopy[model] = { ...stats };
  }
  const byRoleCopy: Record<string, SessionOpenAiUsageBucket> = {};
  for (const [role, stats] of Object.entries(sessionUsageState.byRole)) {
    byRoleCopy[role] = { ...stats };
  }
  return {
    callCount: sessionUsageState.callCount,
    promptTokens: sessionUsageState.promptTokens,
    cachedTokens: sessionUsageState.cachedTokens,
    completionTokens: sessionUsageState.completionTokens,
    reasoningTokens: sessionUsageState.reasoningTokens,
    totalTokens: sessionUsageState.totalTokens,
    pdfSha256CacheHits: sessionUsageState.pdfSha256CacheHits,
    byModel: byModelCopy,
    byRole: byRoleCopy
  };
}

/**
 * Réinitialise les compteurs FinOps de la session (utile en tests unitaires ou nouvelle session).
 */
export function resetSessionOpenAiUsage(): void {
  sessionUsageState = {
    callCount: 0,
    promptTokens: 0,
    cachedTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    pdfSha256CacheHits: 0,
    byModel: {},
    byRole: {}
  };
}

export interface OpenAiJsonSchemaSpec {
  readonly name: string;
  readonly schema: Record<string, unknown>;
}

export interface OpenAiStructuredCallParams {
  readonly apiKey?: string;
  readonly model: string;
  readonly fallbackModels?: readonly string[];
  readonly systemPrompt?: string;
  readonly prompt: string;
  readonly jsonSchema: OpenAiJsonSchemaSpec;
  readonly reasoningEffort?: OpenAiReasoningEffort;
  readonly maxCompletionTokens?: number;
  readonly timeoutMs?: number;
  readonly abortSignal?: AbortSignal;
  readonly promptCacheKey?: string;
  readonly role?: OpenAiModelRole;
}

export interface OpenAiStructuredResult<T> {
  readonly data: T;
  readonly rawText: string;
  readonly usage?: OpenAiUsage;
  readonly modelUsed: string;
}

export interface OpenAiConnectionTestResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly httpStatus?: number;
  readonly message: string;
}

export class OpenAiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenAiAuthError';
  }
}

export class OpenAiFatalRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'OpenAiFatalRequestError';
    this.status = status;
  }
}

export class OpenAiParseError extends Error {
  readonly rawText: string;

  constructor(message: string, rawText: string) {
    super(message);
    this.name = 'OpenAiParseError';
    this.rawText = rawText;
  }
}

/**
 * Identifie une erreur OpenAI indiquant qu'un modèle est introuvable, inexistant ou déprécié
 * (y compris un HTTP 400 ou 404 portant `model_not_found` / `has been deprecated` / `does not exist`).
 */
export function isModelUnavailableOrDeprecatedError(
  status: number,
  errCode?: string,
  errMsg?: string
): boolean {
  if (status === 404) return true;
  const code = (errCode || '').trim().toLowerCase();
  const msg = (errMsg || '').trim().toLowerCase();
  if (code === 'model_not_found' || code === 'model_deprecated') {
    return true;
  }
  if (status === 400 || status === 410) {
    return (
      msg.includes('model_not_found') ||
      msg.includes('has been deprecated') ||
      msg.includes('is deprecated') ||
      msg.includes('does not exist') ||
      msg.includes('no longer available') ||
      /\bmodel\b.*\bnot found\b/i.test(msg)
    );
  }
  return false;
}

/**
 * Identifie un épuisement de quota / facturation OpenAI (non récupérable par retry ou bascule de modèle).
 */
export function isQuotaExhaustedError(
  status: number,
  errCode?: string,
  errMsg?: string
): boolean {
  const code = (errCode || '').trim().toLowerCase();
  const msg = (errMsg || '').trim().toLowerCase();
  if (code === 'insufficient_quota' || code === 'billing_hard_limit_reached') {
    return true;
  }
  if (status === 429) {
    return (
      msg.includes('insufficient_quota') ||
      msg.includes('exceeded your current quota') ||
      msg.includes('quota exceeded') ||
      msg.includes('billing') ||
      msg.includes('hard limit')
    );
  }
  return false;
}

export function cleanApiKey(key?: string): string {
  if (!key) return '';
  return key.trim().replace(/^["']|["']$/g, '').trim();
}

export function validateOpenAiModel(model: string | undefined, fallback: string): string {
  const aliasedFallback = resolveLegacyOpenAiModelAlias(fallback);
  const safeFallback = (OPENAI_ALLOWED_MODELS as readonly string[]).includes(fallback)
    ? fallback
    : aliasedFallback ?? DEFAULT_FAST_MODEL;
  const cleaned = (model || '').trim();
  if (!cleaned) {
    return safeFallback;
  }
  if ((OPENAI_ALLOWED_MODELS as readonly string[]).includes(cleaned)) {
    return cleaned;
  }
  const aliasedModel = resolveLegacyOpenAiModelAlias(cleaned);
  if (aliasedModel) {
    return aliasedModel;
  }
  return safeFallback;
}

export function redactSecretPatterns(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/\bsk-[0-9A-Za-z_-]{6,}\b/gi, '[CLÉ MASQUÉE]')
    .replace(/([?&](?:api_)?key=)[^&\s"'`]+/gi, '$1[MASQUÉ]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [MASQUÉ]');
}

export function computeBackoffDelayMs(attempt: number, baseDelayMs = 1500, maxDelayMs = 30000): number {
  const safeAttempt = Math.max(0, Math.min(10, attempt));
  const exponential = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, safeAttempt));
  const jitter = Math.floor(Math.random() * 1000);
  return exponential + jitter;
}

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function isExternalAbortError(err: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return true;
  return err instanceof DOMException && err.name === 'AbortError' && Boolean(externalSignal?.aborted);
}

function isClientTimeoutError(err: unknown): boolean {
  if (err instanceof DOMException) {
    return err.name === 'TimeoutError' || err.name === 'AbortError';
  }
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return true;
    }
    return /\b(?:timed?\s*out|timeout)\b/i.test(err.message);
  }
  return false;
}

function combineAbortSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
}

async function sleepWithAbort(ms: number, abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) throw createAbortError();
  await new Promise<void>((resolve, reject) => {
    let onAbort: (() => void) | undefined;
    const timerId = setTimeout(() => {
      if (abortSignal && onAbort) abortSignal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (abortSignal) {
      onAbort = () => {
        clearTimeout(timerId);
        reject(createAbortError());
      };
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function parseUsage(raw: unknown): OpenAiUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  if (
    typeof u.prompt_tokens === 'number' &&
    typeof u.completion_tokens === 'number' &&
    typeof u.total_tokens === 'number'
  ) {
    const rawPromptDetails =
      u.prompt_tokens_details && typeof u.prompt_tokens_details === 'object'
        ? (u.prompt_tokens_details as Record<string, unknown>)
        : null;
    const rawCompletionDetails =
      u.completion_tokens_details && typeof u.completion_tokens_details === 'object'
        ? (u.completion_tokens_details as Record<string, unknown>)
        : null;
    const cachedTokens =
      rawPromptDetails && typeof rawPromptDetails.cached_tokens === 'number'
        ? rawPromptDetails.cached_tokens
        : undefined;
    const reasoningTokens =
      rawCompletionDetails && typeof rawCompletionDetails.reasoning_tokens === 'number'
        ? rawCompletionDetails.reasoning_tokens
        : undefined;

    return {
      prompt_tokens: u.prompt_tokens,
      completion_tokens: u.completion_tokens,
      total_tokens: u.total_tokens,
      ...(cachedTokens !== undefined
        ? { prompt_tokens_details: { cached_tokens: cachedTokens } }
        : {}),
      ...(reasoningTokens !== undefined
        ? { completion_tokens_details: { reasoning_tokens: reasoningTokens } }
        : {})
    };
  }
  return undefined;
}

export async function callOpenAiChatRaw(params: {
  readonly apiKey?: string;
  readonly model: string;
  readonly fallbackModels?: readonly string[];
  readonly systemPrompt?: string;
  readonly prompt: string;
  readonly jsonSchema?: OpenAiJsonSchemaSpec;
  readonly reasoningEffort?: OpenAiReasoningEffort;
  readonly maxCompletionTokens?: number;
  readonly timeoutMs?: number;
  readonly abortSignal?: AbortSignal;
  readonly promptCacheKey?: string;
  readonly role?: OpenAiModelRole;
}): Promise<{ readonly rawText: string; readonly usage?: OpenAiUsage; readonly modelUsed: string }> {
  if (params.abortSignal?.aborted) throw createAbortError();

  const primary = validateOpenAiModel(params.model, DEFAULT_FAST_MODEL);
  const cascade = Array.from(
    new Set([primary, ...(params.fallbackModels ?? []).map((m) => validateOpenAiModel(m, primary))])
  );
  const timeoutMs = Math.min(90000, Math.max(5000, params.timeoutMs ?? 45000));
  const maxCompletionTokens = params.maxCompletionTokens ?? 4096;
  const responseFormat = params.jsonSchema
    ? {
        type: 'json_schema' as const,
        json_schema: {
          name: params.jsonSchema.name,
          strict: true,
          schema: params.jsonSchema.schema
        }
      }
    : { type: 'json_object' as const };

  let lastErrorMessage = 'Serveur OpenAI indisponible';

  for (let modelIdx = 0; modelIdx < cascade.length; modelIdx++) {
    const currentModel = cascade[modelIdx];
    const hasFallback = modelIdx + 1 < cascade.length;
    const maxAttempts = 2;
    const modelCaps = getOpenAiModelCapabilities(currentModel);
    const resolvedEffort = resolveReasoningEffortForModel(currentModel, params.reasoningEffort);

    const requestBody: Record<string, unknown> = {
      model: currentModel,
      messages: [
        ...(params.systemPrompt ? [{ role: 'system', content: params.systemPrompt }] : []),
        { role: 'user', content: params.prompt }
      ],
      max_completion_tokens: maxCompletionTokens,
      response_format: responseFormat
    };
    if (modelCaps?.supportsTemperature) {
      requestBody.temperature = 0.1;
    }
    if (resolvedEffort) {
      requestBody.reasoning_effort = resolvedEffort;
    }
    if (params.promptCacheKey && params.promptCacheKey.trim().length > 0) {
      requestBody.prompt_cache_key = params.promptCacheKey.trim().slice(0, 64);
    }
    if (params.role) {
      requestBody.role = params.role;
    }

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (params.abortSignal?.aborted) throw createAbortError();
      try {
        const res = await fetch('/api/ai/chat', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify(requestBody),
          signal: combineAbortSignals(timeoutMs, params.abortSignal)
        });

        const authInvalidated = inspectResponseForAuthInvalidation(res);
        if (authInvalidated) {
          throw new OpenAiAuthError('Session expirée ou accès non autorisé. Veuillez vous reconnecter.');
        }

        if (res.ok) {
          const payload = (await res.json()) as {
            choices?: Array<{ message?: { content?: string | null } }>;
            usage?: unknown;
          };
          const parsedUsage = parseUsage(payload?.usage);
          recordSessionOpenAiUsage(currentModel, parsedUsage, params.role);
          return {
            rawText: payload?.choices?.[0]?.message?.content ?? '',
            usage: parsedUsage,
            modelUsed: currentModel
          };
        }

        const errJson = (await res.json().catch(() => null)) as {
          error?: string | { message?: string; code?: string };
          message?: string;
        } | null;
        const topLevelErrorCode = typeof errJson?.error === 'string' ? errJson.error.trim() : '';
        const nestedErrorObj =
          errJson?.error && typeof errJson.error === 'object' ? errJson.error : null;

        if (res.status === 422 && topLevelErrorCode === 'openai_key_not_configured') {
          throw new OpenAiAuthError('Clé API OpenAI non configurée.');
        }

        const rawCode =
          typeof nestedErrorObj?.code === 'string'
            ? nestedErrorObj.code.trim()
            : topLevelErrorCode;
        const rawMsg =
          (typeof nestedErrorObj?.message === 'string' && nestedErrorObj.message) ||
          (typeof errJson?.message === 'string' && errJson.message) ||
          `HTTP ${res.status}`;
        const combinedErrMsg =
          rawCode && !rawMsg.toLowerCase().includes(rawCode.toLowerCase())
            ? `${rawCode}: ${rawMsg}`
            : rawMsg;
        const errMsg = redactSecretPatterns(combinedErrMsg);
        lastErrorMessage = `OpenAI (${res.status}) : ${errMsg}`;

        if (res.status === 401 || res.status === 403) {
          throw new OpenAiAuthError(`Clé API OpenAI invalide ou refusée (HTTP ${res.status}) — ${errMsg}`);
        }

        if (isModelUnavailableOrDeprecatedError(res.status, rawCode, rawMsg)) {
          break;
        }

        if (isQuotaExhaustedError(res.status, rawCode, rawMsg)) {
          throw new OpenAiFatalRequestError(lastErrorMessage, res.status);
        }

        if (res.status === 429 && hasFallback) break;

        if (res.status === 504) break;

        if (res.status === 429 || res.status >= 500) {
          if (attempt + 1 < maxAttempts) {
            const retryHeader = res.headers?.get?.('retry-after');
            const retrySec = retryHeader ? Number.parseFloat(retryHeader) : Number.NaN;
            const delayMs =
              res.status === 429 && Number.isFinite(retrySec) && retrySec > 0
                ? Math.min(15000, Math.ceil(retrySec * 1000) + 250)
                : computeBackoffDelayMs(attempt, 1500, 10000);
            await sleepWithAbort(delayMs, params.abortSignal);
            continue;
          }
          break;
        }

        // Tout autre 400 / 4xx (schéma invalide, contexte dépassé, requête malformée non liée au modèle) :
        // fail-fast immédiat sans masquer l'erreur par une bascule vers un autre modèle.
        throw new OpenAiFatalRequestError(lastErrorMessage, res.status);
      } catch (err: unknown) {
        if (err instanceof OpenAiAuthError || err instanceof OpenAiFatalRequestError) throw err;
        if (isExternalAbortError(err, params.abortSignal)) throw createAbortError();
        const msg = redactSecretPatterns(err instanceof Error ? err.message : String(err));
        lastErrorMessage = msg;
        if (isClientTimeoutError(err)) {
          break;
        }
        if (attempt + 1 < maxAttempts) {
          await sleepWithAbort(computeBackoffDelayMs(attempt, 1500, 8000), params.abortSignal);
          continue;
        }
      }
    }
  }

  throw new Error(redactSecretPatterns(lastErrorMessage));
}

export async function callOpenAiStructured<T>(
  params: OpenAiStructuredCallParams,
  parseFn?: (rawText: string) => T | null
): Promise<OpenAiStructuredResult<T>> {
  const { rawText, usage, modelUsed } = await callOpenAiChatRaw(params);
  if (!rawText || !rawText.trim()) {
    throw new OpenAiParseError('Le modèle OpenAI a renvoyé une réponse vide.', rawText);
  }
  let parsed: T | null = null;
  if (parseFn) {
    parsed = parseFn(rawText);
  } else {
    try {
      parsed = JSON.parse(rawText) as T;
    } catch {
      parsed = null;
    }
  }
  if (parsed === null || parsed === undefined) {
    throw new OpenAiParseError("La réponse OpenAI n'a pas pu être interprétée comme un JSON valide.", rawText);
  }
  return { data: parsed, rawText, ...(usage ? { usage } : {}), modelUsed };
}

export async function testOpenAiConnection(
  apiKey?: string,
  model: string = DEFAULT_REASONING_MODEL
): Promise<OpenAiConnectionTestResult> {
  const cleanKey = cleanApiKey(apiKey);
  const validatedModel = validateOpenAiModel(model, DEFAULT_REASONING_MODEL);
  const result = await testSecret('openai', cleanKey ? { apiKey: cleanKey } : undefined);
  const latencyMs = result.latencyMs ?? 0;

  if (result.ok) {
    return {
      ok: true,
      latencyMs,
      httpStatus: result.httpStatus ?? 200,
      message: `Clé reconnue · ${validatedModel} (${latencyMs} ms) — solde prépayé vérifié au 1er appel IA`
    };
  }

  return {
    ok: false,
    latencyMs,
    ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
    message: redactSecretPatterns(result.message)
  };
}
