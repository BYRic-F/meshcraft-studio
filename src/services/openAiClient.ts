/**
 * Client OpenAI Cloud officiel pour MeSHcraft Studio
 *
 * Centralise :
 * - la liste blanche des modèles autorisés (`gpt-5-mini`, `gpt-5.4`, `gpt-5-nano`) et leur table de capacités ;
 * - les appels structurés (`response_format: { type: 'json_schema', strict: true }`) ;
 * - la résilience réseau (fail-fast 401/403, backoff + jitter sur 429/5xx, fallback modèles, AbortSignal) ;
 * - le masquage des secrets (`sk-...`) et le suivi d'utilisation (`usage`).
 */

export const OPENAI_ALLOWED_MODELS = ['gpt-5-mini', 'gpt-5.4', 'gpt-5-nano'] as const;
export type OpenAiAllowedModel = (typeof OPENAI_ALLOWED_MODELS)[number];

export const DEFAULT_FAST_MODEL: OpenAiAllowedModel = 'gpt-5-mini';
export const DEFAULT_REASONING_MODEL: OpenAiAllowedModel = 'gpt-5.4';

export type OpenAiReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface OpenAiModelCapabilities {
  readonly supportsTemperature: boolean;
  readonly supportedEfforts: readonly OpenAiReasoningEffort[];
  readonly minimalEffortToken: 'minimal' | 'none';
}

export const OPENAI_MODEL_CAPABILITIES: Readonly<Record<OpenAiAllowedModel, OpenAiModelCapabilities>> = {
  'gpt-5-mini': {
    supportsTemperature: false,
    supportedEfforts: ['minimal', 'low', 'medium', 'high'],
    minimalEffortToken: 'minimal'
  },
  'gpt-5-nano': {
    supportsTemperature: false,
    supportedEfforts: ['minimal', 'low', 'medium', 'high'],
    minimalEffortToken: 'minimal'
  },
  'gpt-5.4': {
    supportsTemperature: false,
    supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    minimalEffortToken: 'none'
  }
};

export function resolveReasoningEffortForModel(
  model: string,
  requestedEffort?: OpenAiReasoningEffort
): OpenAiReasoningEffort | undefined {
  if (!requestedEffort) return undefined;
  const caps = OPENAI_MODEL_CAPABILITIES[model as OpenAiAllowedModel];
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
  const safeFallback = (OPENAI_ALLOWED_MODELS as readonly string[]).includes(fallback)
    ? fallback
    : DEFAULT_FAST_MODEL;
  const cleaned = (model || '').trim();
  if (!cleaned || !(OPENAI_ALLOWED_MODELS as readonly string[]).includes(cleaned)) {
    return safeFallback;
  }
  return cleaned;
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
    return {
      prompt_tokens: u.prompt_tokens,
      completion_tokens: u.completion_tokens,
      total_tokens: u.total_tokens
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
    const modelCaps = OPENAI_MODEL_CAPABILITIES[currentModel as OpenAiAllowedModel];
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
          return {
            rawText: payload?.choices?.[0]?.message?.content ?? '',
            usage: parseUsage(payload?.usage),
            modelUsed: currentModel
          };
        }

        if (res.status === 404) break;

        const errJson = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        const errMsg = redactSecretPatterns(errJson?.error?.message || `HTTP ${res.status}`);
        lastErrorMessage = `OpenAI (${res.status}) : ${errMsg}`;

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
          : raw.replace(/^Error:\s*/i, '');
    return { ok: false, latencyMs, message };
  }
}
