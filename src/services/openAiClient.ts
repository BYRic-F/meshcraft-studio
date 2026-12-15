/**
 * Client OpenAI Cloud officiel pour MeSHcraft Studio
 *
 * Centralise :
 * - la liste blanche des modèles autorisés (`gpt-6.1-terra`, `gpt-5.4`, `gpt-6-luna`, `gpt-6.2-sol`),
 *   les alias rétrocompatibles (`LEGACY_OPENAI_MODEL_ALIASES`) et leur table de capacités ;
 * - les appels structurés (`response_format: { type: 'json_schema', strict: true }`) ;
 * - la résilience réseau (fail-fast 401/403, remontée explicite 404 model_not_found/deprecated,
 *   backoff + jitter sur 429/5xx, fallback modèles, AbortSignal) ;
 * - le masquage des secrets (`sk-...`) et le suivi d'utilisation (`usage`).
 */

export const OPENAI_ALLOWED_MODELS = [
  'gpt-6.1-terra',
  'gpt-5.4',
  'gpt-6-luna',
  'gpt-6.2-sol'
] as const;
export type OpenAiAllowedModel = (typeof OPENAI_ALLOWED_MODELS)[number];

export const DEFAULT_FAST_MODEL: OpenAiAllowedModel = 'gpt-6.1-terra';
export const DEFAULT_REASONING_MODEL: OpenAiAllowedModel = 'gpt-5.4';

/**
 * Table de migration transparente des modèles OpenAI dépréciés (11/12/2026)
 * vers leurs remplaçants officiels actifs. `gpt-5.4` reste actif et n'est pas remappé.
 */
export const LEGACY_OPENAI_MODEL_ALIASES: Readonly<Record<string, OpenAiAllowedModel>> = {
  'gpt-5-mini': 'gpt-6.1-terra',
  'gpt-5-mini-2025-08-07': 'gpt-6.1-terra',
  'gpt-5-nano': 'gpt-6-luna',
  'gpt-5-nano-2025-08-07': 'gpt-6-luna',
  'gpt-5': 'gpt-6.2-sol',
  'gpt-5-2025-08-07': 'gpt-6.2-sol',
  'gpt-5-pro': 'gpt-6.2-sol',
  o3: 'gpt-6.2-sol',
  'o3-pro': 'gpt-6.2-sol'
};

export function resolveLegacyOpenAiModelAlias(model: string | undefined): OpenAiAllowedModel | null {
  const cleaned = (model || '').trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned in LEGACY_OPENAI_MODEL_ALIASES) {
    return LEGACY_OPENAI_MODEL_ALIASES[cleaned];
  }
  if (cleaned.startsWith('gpt-5-mini')) return 'gpt-6.1-terra';
  if (cleaned.startsWith('gpt-5-nano')) return 'gpt-6-luna';
  if (
    cleaned === 'gpt-5' ||
    cleaned.startsWith('gpt-5-2025-') ||
    cleaned.startsWith('gpt-5-pro') ||
    /^o3(?:$|-)/.test(cleaned)
  ) {
    return 'gpt-6.2-sol';
  }
  return null;
}

export type OpenAiReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface OpenAiModelCapabilities {
  readonly supportsTemperature: boolean;
  readonly supportedEfforts: readonly OpenAiReasoningEffort[];
  readonly minimalEffortToken: 'minimal' | 'none';
}

const DEFAULT_GPT6_REASONING_CAPABILITIES: OpenAiModelCapabilities = {
  supportsTemperature: false,
  supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
  minimalEffortToken: 'none'
};

export const OPENAI_MODEL_CAPABILITIES: Readonly<Record<OpenAiAllowedModel, OpenAiModelCapabilities>> = {
  'gpt-6.1-terra': {
    supportsTemperature: false,
    supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    minimalEffortToken: 'none'
  },
  'gpt-6-luna': {
    supportsTemperature: false,
    supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    minimalEffortToken: 'none'
  },
  'gpt-5.4': {
    supportsTemperature: false,
    supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    minimalEffortToken: 'none'
  },
  'gpt-6.2-sol': {
    supportsTemperature: false,
    supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    minimalEffortToken: 'none'
  }
};

export function isReasoningFamilyOpenAiModel(model: string): boolean {
  const normalized = (model || '').trim().toLowerCase();
  return /^(?:gpt-[56](?:$|[.-])|o[134](?:$|-))/.test(normalized);
}

export function getOpenAiModelCapabilities(model: string): OpenAiModelCapabilities | undefined {
  const normalized = (model || '').trim();
  if (normalized in OPENAI_MODEL_CAPABILITIES) {
    return OPENAI_MODEL_CAPABILITIES[normalized as OpenAiAllowedModel];
  }
  if (isReasoningFamilyOpenAiModel(normalized)) {
    return DEFAULT_GPT6_REASONING_CAPABILITIES;
  }
  return undefined;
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

export interface SessionOpenAiUsageSummary {
  readonly callCount: number;
  readonly promptTokens: number;
  readonly cachedTokens: number;
  readonly completionTokens: number;
  readonly reasoningTokens: number;
  readonly totalTokens: number;
  readonly byModel: Readonly<Record<string, {
    readonly calls: number;
    readonly promptTokens: number;
    readonly cachedTokens: number;
    readonly completionTokens: number;
    readonly reasoningTokens: number;
  }>>;
}

let sessionUsageState: {
  callCount: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  byModel: Record<string, {
    calls: number;
    promptTokens: number;
    cachedTokens: number;
    completionTokens: number;
    reasoningTokens: number;
  }>;
} = {
  callCount: 0,
  promptTokens: 0,
  cachedTokens: 0,
  completionTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
  byModel: {}
};

function recordSessionOpenAiUsage(modelUsed: string, usage?: OpenAiUsage): void {
  if (!usage) return;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? 0;
  sessionUsageState.callCount += 1;
  sessionUsageState.promptTokens += usage.prompt_tokens;
  sessionUsageState.cachedTokens += cached;
  sessionUsageState.completionTokens += usage.completion_tokens;
  sessionUsageState.reasoningTokens += reasoning;
  sessionUsageState.totalTokens += usage.total_tokens;

  const prev = sessionUsageState.byModel[modelUsed] ?? {
    calls: 0,
    promptTokens: 0,
    cachedTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0
  };
  sessionUsageState.byModel[modelUsed] = {
    calls: prev.calls + 1,
    promptTokens: prev.promptTokens + usage.prompt_tokens,
    cachedTokens: prev.cachedTokens + cached,
    completionTokens: prev.completionTokens + usage.completion_tokens,
    reasoningTokens: prev.reasoningTokens + reasoning
  };
}

/**
 * Retourne un instantané immuable de la consommation OpenAI de la session courante (FinOps).
 */
export function getSessionOpenAiUsage(): SessionOpenAiUsageSummary {
  const byModelCopy: Record<string, {
    readonly calls: number;
    readonly promptTokens: number;
    readonly cachedTokens: number;
    readonly completionTokens: number;
    readonly reasoningTokens: number;
  }> = {};
  for (const [model, stats] of Object.entries(sessionUsageState.byModel)) {
    byModelCopy[model] = { ...stats };
  }
  return {
    callCount: sessionUsageState.callCount,
    promptTokens: sessionUsageState.promptTokens,
    cachedTokens: sessionUsageState.cachedTokens,
    completionTokens: sessionUsageState.completionTokens,
    reasoningTokens: sessionUsageState.reasoningTokens,
    totalTokens: sessionUsageState.totalTokens,
    byModel: byModelCopy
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
    byModel: {}
  };
}

export interface OpenAiJsonSchemaSpec {
  readonly name: string;
  readonly schema: Record<string, unknown>;
}

export interface OpenAiStructuredCallParams {
  readonly apiKey: string;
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

export class OpenAiParseError extends Error {
  readonly rawText: string;

  constructor(message: string, rawText: string) {
    super(message);
    this.name = 'OpenAiParseError';
    this.rawText = rawText;
  }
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
  readonly apiKey: string;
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
}): Promise<{ readonly rawText: string; readonly usage?: OpenAiUsage; readonly modelUsed: string }> {
  if (params.abortSignal?.aborted) throw createAbortError();
  const cleanKey = cleanApiKey(params.apiKey);
  if (!cleanKey) {
    throw new OpenAiAuthError('Clé API OpenAI non configurée.');
  }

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

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (params.abortSignal?.aborted) throw createAbortError();
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cleanKey}`
          },
          body: JSON.stringify(requestBody),
          signal: combineAbortSignals(timeoutMs, params.abortSignal)
        });

        if (res.ok) {
          const payload = (await res.json()) as {
            choices?: Array<{ message?: { content?: string | null } }>;
            usage?: unknown;
          };
          const parsedUsage = parseUsage(payload?.usage);
          recordSessionOpenAiUsage(currentModel, parsedUsage);
          return {
            rawText: payload?.choices?.[0]?.message?.content ?? '',
            usage: parsedUsage,
            modelUsed: currentModel
          };
        }

        const errJson = (await res.json().catch(() => null)) as {
          error?: { message?: string; code?: string };
        } | null;
        const rawCode = typeof errJson?.error?.code === 'string' ? errJson.error.code.trim() : '';
        const rawMsg = errJson?.error?.message || `HTTP ${res.status}`;
        const combinedErrMsg =
          rawCode && !rawMsg.toLowerCase().includes(rawCode.toLowerCase())
            ? `${rawCode}: ${rawMsg}`
            : rawMsg;
        const errMsg = redactSecretPatterns(combinedErrMsg);
        lastErrorMessage = `OpenAI (${res.status}) : ${errMsg}`;

        if (res.status === 404) break;

        if (res.status === 401 || res.status === 403) {
          throw new OpenAiAuthError(`Clé API OpenAI invalide ou refusée (HTTP ${res.status}) — ${errMsg}`);
        }

        if (res.status === 429 && hasFallback) break;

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
        break;
      } catch (err: unknown) {
        if (err instanceof OpenAiAuthError) throw err;
        if (isExternalAbortError(err, params.abortSignal)) throw createAbortError();
        const msg = redactSecretPatterns(err instanceof Error ? err.message : String(err));
        lastErrorMessage = msg;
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
  apiKey: string,
  model: string = DEFAULT_REASONING_MODEL
): Promise<OpenAiConnectionTestResult> {
  const cleanKey = cleanApiKey(apiKey);
  const validatedModel = validateOpenAiModel(model, DEFAULT_REASONING_MODEL);
  if (!cleanKey || cleanKey.length < 10) {
    return { ok: false, latencyMs: 0, message: 'Clé API OpenAI manquante.' };
  }

  const startMs = Date.now();
  try {
    const url = `https://api.openai.com/v1/models/${encodeURIComponent(validatedModel)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${cleanKey}` },
      signal: AbortSignal.timeout(8000)
    });
    const latencyMs = Math.max(1, Date.now() - startMs);

    if (res.ok) {
      return {
        ok: true,
        latencyMs,
        httpStatus: res.status,
        message: `Connecté · ${validatedModel} (${latencyMs} ms)`
      };
    }

    let errDetail = '';
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      errDetail = redactSecretPatterns(errJson?.error?.message || '').trim();
    } catch {
      errDetail = '';
    }

    const message =
      res.status === 400 || res.status === 401 || res.status === 403
        ? `Clé API OpenAI invalide ou refusée (HTTP ${res.status})${errDetail ? ` — ${errDetail.slice(0, 120)}` : ''}.`
        : res.status === 404
          ? `Modèle introuvable sur OpenAI : ${validatedModel} (HTTP 404).`
          : res.status === 429
            ? 'Quota ou limite de requêtes atteinte sur OpenAI (HTTP 429).'
            : res.status >= 500
              ? `Serveur OpenAI temporairement indisponible (HTTP ${res.status}).`
              : `Erreur OpenAI (HTTP ${res.status})${errDetail ? ` — ${errDetail.slice(0, 120)}` : ''}.`;

    return { ok: false, latencyMs, httpStatus: res.status, message };
  } catch (err: unknown) {
    const latencyMs = Math.max(1, Date.now() - startMs);
    const raw = redactSecretPatterns(err instanceof Error ? err.message : String(err));
    const lower = raw.toLowerCase();
    const message =
      lower.includes('timeout') || lower.includes('timed out') || lower.includes('aborted')
        ? 'Le serveur OpenAI a mis trop de temps à répondre (délai dépassé).'
        : lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed')
          ? 'Connexion réseau interrompue ou serveur OpenAI injoignable.'
          : 'Impossible de joindre le serveur OpenAI. Vérifiez votre connexion et votre clé API.';
    return { ok: false, latencyMs, message };
  }
}
