import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { onRequest as hetopPagesProxyOnRequest } from '../../functions/api/hetop/[[path]]';
import {
  bytesToBase64,
  encryptSecret,
  importVaultMasterKey
} from '../../functions/_shared/vault';
import type { AuthenticatedUser } from '../../functions/_shared/types';
import {
  callOpenAiStructured,
  testOpenAiConnection,
  redactSecretPatterns,
  OPENAI_ALLOWED_MODELS,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL,
  type OpenAiJsonSchemaSpec
} from '../../src/services/openAiClient';
import {
  getAllowedModels,
  getBatchSafeModels,
  getDefaultFastModel,
  getDefaultReasoningModel,
  getModelCapabilities,
  getRoleModelConfig,
  isBatchSafeModel
} from '../../src/services/modelRegistry';
import {
  queryAiModel,
  extractJsonFromLlmResponse,
  parseScreeningResponse,
  aiExtractClinicalPico,
  aiAuditAndCritiqueQuery,
  aiScreenBatchArticles,
  aiEvaluateBatchRoB2,
  aiProposeQueryPatch,
  saveAiConfig,
  clearAiScreeningCache,
  mapErrorToUserMessage
} from '../../src/services/localAiService';
import {
  runAgentScreeningDeep,
  type ScreeningReport
} from '../../src/services/agentScreener';

interface TestArticleInput {
  pmid: string;
  title: string;
  authors: string;
  source: string;
  pubDate: string;
  abstract: string;
  meshHeadings: string[];
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    }
  };
}

function makeJsonResponse(
  status: number,
  body: unknown,
  headers?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...(headers ?? {})
    }
  });
}

function makeOpenAiOk(
  content: string | Record<string, unknown>,
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
  model: string = DEFAULT_FAST_MODEL
): Response {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  return makeJsonResponse(200, {
    model,
    choices: [{ message: { content: text } }],
    ...(usage ? { usage } : {})
  });
}

function makeSampleArticles(count: number, startPmid = 50000001): TestArticleInput[] {
  return Array.from({ length: count }, (_, idx) => {
    const pmid = String(startPmid + idx);
    return {
      pmid,
      title: `Clinical study #${idx + 1} on drug-induced parkinsonism`,
      authors: `Bayen S, Author ${idx + 1}`,
      source: 'Mov Disord',
      pubDate: '2025',
      abstract: `Randomized observational evaluation of antipsychotic exposure and secondary parkinsonism in adult primary care cohort #${idx + 1}.`,
      meshHeadings: ['Humans', 'Parkinson Disease, Secondary', 'Antipsychotic Agents']
    };
  });
}

function parseBodyJson(init?: RequestInit): Record<string, unknown> {
  if (!init || typeof init.body !== 'string') return {};
  return JSON.parse(init.body) as Record<string, unknown>;
}

function getHeaderValue(init: RequestInit | undefined, name: string): string | null {
  if (!init?.headers) return null;
  if (init.headers instanceof Headers) {
    return init.headers.get(name);
  }
  if (Array.isArray(init.headers)) {
    const found = init.headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return found ? found[1] : null;
  }
  const record = init.headers as Record<string, string>;
  const matchedKey = Object.keys(record).find(k => k.toLowerCase() === name.toLowerCase());
  return matchedKey ? record[matchedKey] : null;
}

type SettledOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

async function settleWithFakeTimers<T>(promise: Promise<T>): Promise<SettledOutcome<T>> {
  const wrapped: Promise<SettledOutcome<T>> = promise.then(
    (value): SettledOutcome<T> => ({ ok: true, value }),
    (error: unknown): SettledOutcome<T> => ({ ok: false, error })
  );
  await vi.runAllTimersAsync();
  return await wrapped;
}

function assertStrictJsonSchemaPayload(body: Record<string, unknown>): void {
  const rf = body.response_format as Record<string, unknown> | undefined;
  expect(rf).toBeDefined();
  expect(rf?.type).toBe('json_schema');
  const js = rf?.json_schema as Record<string, unknown> | undefined;
  expect(js).toBeDefined();
  expect(typeof js?.name).toBe('string');
  expect(js?.strict).toBe(true);
  const schema = js?.schema as Record<string, unknown> | undefined;
  expect(schema).toBeDefined();
  expect(schema?.type).toBe('object');
  expect(schema?.additionalProperties).toBe(false);
}

describe('Suite TDD · Résilience Cloud OpenAI-Only, Strict JSON Schema, Cache FinOps & Annulation (0 €)', () => {
  beforeEach(() => {
    vi.stubGlobal('sessionStorage', createMemoryStorage());
    vi.stubGlobal('localStorage', createMemoryStorage());
    clearAiScreeningCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // ===========================================================================
  // BLOC 1 : Client OpenAI, Cascade Reasoning, Non-Escalade Batch & Fail-Fast Auth
  // ===========================================================================
  describe('1. Client OpenAI (openAiClient.ts) & Cascade HTTP 404 / 429 / 503', () => {
    it('exporte la liste blanche officielle et les modèles par défaut OpenAI', () => {
      expect(OPENAI_ALLOWED_MODELS).toEqual(getAllowedModels());
      expect(OPENAI_ALLOWED_MODELS.length).toBeGreaterThanOrEqual(2);
      expect(OPENAI_ALLOWED_MODELS).toContain(DEFAULT_FAST_MODEL);
      expect(OPENAI_ALLOWED_MODELS).toContain(DEFAULT_REASONING_MODEL);
      expect(DEFAULT_FAST_MODEL).toBe(getDefaultFastModel());
      expect(DEFAULT_REASONING_MODEL).toBe(getDefaultReasoningModel());
      expect(isBatchSafeModel(DEFAULT_FAST_MODEL)).toBe(true);
      expect(isBatchSafeModel(DEFAULT_REASONING_MODEL)).toBe(false);
    });

    it('callOpenAiStructured envoie response_format json_schema strict sans temperature sur le modèle fast par défaut et remonte usage', async () => {
      const schemaSpec: OpenAiJsonSchemaSpec = {
        name: 'pico_probe',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            label: { type: 'string' }
          },
          required: ['ok', 'label']
        }
      };

      let capturedBody: Record<string, unknown> = {};
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        expect(String(input)).toBe('/api/ai/chat');
        expect(getHeaderValue(init, 'Authorization')).toBeNull();
        capturedBody = parseBodyJson(init);
        return makeOpenAiOk(
          { ok: true, label: 'validated' },
          { prompt_tokens: 142, completion_tokens: 38, total_tokens: 180 },
          DEFAULT_FAST_MODEL
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      const res = await callOpenAiStructured<{ ok: boolean; label: string }>({
        apiKey: 'sk-test-usage-0001',
        model: DEFAULT_FAST_MODEL,
        systemPrompt: 'System strict',
        prompt: 'User probe',
        jsonSchema: schemaSpec,
        reasoningEffort: 'minimal',
        maxCompletionTokens: 1024
      });

      assertStrictJsonSchemaPayload(capturedBody);
      expect(capturedBody.model).toBe(DEFAULT_FAST_MODEL);
      expect(capturedBody).not.toHaveProperty('temperature');
      expect(capturedBody.reasoning_effort).toBe(getModelCapabilities(DEFAULT_FAST_MODEL)?.minimalEffortToken ?? 'none');
      expect(capturedBody.max_completion_tokens).toBe(1024);
      expect(res.data).toEqual({ ok: true, label: 'validated' });
      expect(res.modelUsed).toBe(DEFAULT_FAST_MODEL);
      expect(res.usage).toEqual({
        prompt_tokens: 142,
        completion_tokens: 38,
        total_tokens: 180
      });
    });

    it('OpenAI reasoning (429 + 503 -> 200) : cascade de fallback reasoning -> premier secours avec retries 503 et zéro temperature', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const firstFallback = getRoleModelConfig('extract_pico').fallbacks[0];
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-openai-reasoning',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });

      const requestedModels: string[] = [];
      let fallbackCalls = 0;

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        if (url !== '/api/ai/chat') {
          throw new Error(`URL inattendue : ${url}`);
        }
        expect(getHeaderValue(init, 'Authorization')).toBeNull();

        const body = parseBodyJson(init);
        expect(body).not.toHaveProperty('temperature');
        const model = String(body.model ?? '');
        requestedModels.push(model);

        if (model === DEFAULT_REASONING_MODEL) {
          return makeJsonResponse(429, { error: { message: `Rate limit reached for ${DEFAULT_REASONING_MODEL}` } });
        }
        if (model === firstFallback) {
          fallbackCalls++;
          if (fallbackCalls === 1) {
            return makeJsonResponse(503, { error: { message: 'Server overloaded' } });
          }
          return makeOpenAiOk(JSON.stringify({ provider: 'openai', fallback: firstFallback }), undefined, firstFallback);
        }

        throw new Error(`Modèle OpenAI inattendu : ${model}`);
      });

      vi.stubGlobal('fetch', fetchMock);

      const outcome = await settleWithFakeTimers(queryAiModel('Test reasoning cascade', 'System', 'reasoning'));
      if (!outcome.ok) throw outcome.error;

      expect(outcome.value).toBe(JSON.stringify({ provider: 'openai', fallback: firstFallback }));
      expect(requestedModels).toEqual([DEFAULT_REASONING_MODEL, firstFallback, firstFallback]);
    });

    it('callOpenAiStructured normalise reasoning_effort minimal selon les capacités lors d une bascule en cascade 429/503 (reasoning <-> fast)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const capturedCalls: Array<{ model: string; effort?: unknown; hasTemp: boolean }> = [];
      const reasoningMinimalEffort = getModelCapabilities(DEFAULT_REASONING_MODEL)?.minimalEffortToken ?? 'none';
      const fastMinimalEffort = getModelCapabilities(DEFAULT_FAST_MODEL)?.minimalEffortToken ?? 'none';

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const body = parseBodyJson(init);
          const model = String(body.model ?? '');
          capturedCalls.push({
            model,
            effort: body.reasoning_effort,
            hasTemp: Object.prototype.hasOwnProperty.call(body, 'temperature')
          });
          if (model === DEFAULT_REASONING_MODEL) {
            return makeJsonResponse(429, { error: { message: `Rate limit on ${DEFAULT_REASONING_MODEL}` } });
          }
          return makeOpenAiOk(
            { ok: true },
            { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            DEFAULT_FAST_MODEL
          );
        })
      );

      const outcome = await settleWithFakeTimers(
        callOpenAiStructured<{ ok: boolean }>({
          apiKey: 'sk-test-structured-fallback',
          model: DEFAULT_REASONING_MODEL,
          fallbackModels: [DEFAULT_FAST_MODEL],
          reasoningEffort: 'minimal',
          prompt: 'Ping',
          jsonSchema: {
            name: 'simple_ok',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { ok: { type: 'boolean' } },
              required: ['ok']
            }
          }
        })
      );
      if (!outcome.ok) throw outcome.error;

      expect(outcome.value.modelUsed).toBe(DEFAULT_FAST_MODEL);
      expect(outcome.value.data).toEqual({ ok: true });
      expect(capturedCalls).toEqual([
        { model: DEFAULT_REASONING_MODEL, effort: reasoningMinimalEffort, hasTemp: false },
        { model: DEFAULT_FAST_MODEL, effort: fastMinimalEffort, hasTemp: false }
      ]);

      // Sens inverse : fast -> 429 -> reasoning
      const reverseCalls: Array<{ model: string; effort?: unknown; hasTemp: boolean }> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const body = parseBodyJson(init);
          const model = String(body.model ?? '');
          reverseCalls.push({
            model,
            effort: body.reasoning_effort,
            hasTemp: Object.prototype.hasOwnProperty.call(body, 'temperature')
          });
          if (model === DEFAULT_FAST_MODEL) {
            return makeJsonResponse(429, { error: { message: `Rate limit on ${DEFAULT_FAST_MODEL}` } });
          }
          return makeOpenAiOk({ ok: true }, undefined, DEFAULT_REASONING_MODEL);
        })
      );

      const revOutcome = await settleWithFakeTimers(
        callOpenAiStructured<{ ok: boolean }>({
          apiKey: 'sk-test-structured-fallback-rev',
          model: DEFAULT_FAST_MODEL,
          fallbackModels: [DEFAULT_REASONING_MODEL],
          reasoningEffort: 'minimal',
          prompt: 'Ping reverse',
          jsonSchema: {
            name: 'simple_ok',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { ok: { type: 'boolean' } },
              required: ['ok']
            }
          }
        })
      );
      if (!revOutcome.ok) throw revOutcome.error;
      expect(reverseCalls).toEqual([
        { model: DEFAULT_FAST_MODEL, effort: fastMinimalEffort, hasTemp: false },
        { model: DEFAULT_REASONING_MODEL, effort: reasoningMinimalEffort, hasTemp: false }
      ]);
    });

    it('FinOps — Non-escalade absolue du tier batch (uniquement modèles batchSafe, jamais le modèle reasoning)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const batchSafeSet = new Set<string>(getBatchSafeModels());
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-no-escalate-batch',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });

      const requestedModels: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const body = parseBodyJson(init);
          expect(body).not.toHaveProperty('temperature');
          expect(body.reasoning_effort).toBe(getRoleModelConfig('screen_batch').reasoningEffort);
          requestedModels.push(String(body.model ?? ''));
          return makeJsonResponse(429, { error: { message: 'rate limit' } });
        })
      );

      const outcome = await settleWithFakeTimers(queryAiModel('Batch prompt', 'System', 'batch'));
      expect(outcome.ok).toBe(false);
      expect(requestedModels.length).toBeGreaterThan(0);
      expect(requestedModels.every((m) => batchSafeSet.has(m) && isBatchSafeModel(m))).toBe(true);
      expect(requestedModels).not.toContain(DEFAULT_REASONING_MODEL);
    });

    it('Fail-Fast HTTP 401/403 (0 retry) + masquage des clés sk-... via redactSecretPatterns et testOpenAiConnection', async () => {
      const leakyText =
        'Bad key sk-proj-SecretOpenAi12345 and sk-legacyAbcdef12345 on https://example.org?key=mySecretParam Authorization: Bearer topSecretToken123';
      const masked = redactSecretPatterns(leakyText);
      expect(masked).not.toContain('sk-proj-SecretOpenAi12345');
      expect(masked).not.toContain('sk-legacyAbcdef12345');
      expect(masked).not.toContain('mySecretParam');
      expect(masked).not.toContain('topSecretToken123');
      expect(masked).toContain('[CLÉ MASQUÉE]');
      expect(mapErrorToUserMessage(new Error(leakyText))).not.toContain('sk-proj-SecretOpenAi12345');

      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-proj-LeakedTestKey9999',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const openAiCalls: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
          openAiCalls.push(String(input));
          return makeJsonResponse(401, {
            error: { message: 'Incorrect API key provided: sk-proj-LeakedTestKey9999' }
          });
        })
      );

      let err: unknown = null;
      try {
        await queryAiModel('Auth test OpenAI', 'System', 'reasoning');
      } catch (e: unknown) {
        err = e;
      }

      expect(err).not.toBeNull();
      expect(openAiCalls).toHaveLength(1);
      expect(String(err)).not.toContain('sk-proj-LeakedTestKey9999');
      expect(mapErrorToUserMessage(err)).toMatch(/Clé API/i);

      // Fail-fast sur 403 via callOpenAiStructured (0 retry)
      const structuredCalls: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
          structuredCalls.push(String(input));
          return makeJsonResponse(403, {
            error: { message: 'Forbidden key sk-proj-Forbidden9999' }
          });
        })
      );

      let structuredErr: unknown = null;
      try {
        await callOpenAiStructured({
          apiKey: 'sk-proj-Forbidden9999',
          model: 'gpt-4.1',
          fallbackModels: ['gpt-4o'],
          prompt: 'Auth 403',
          jsonSchema: {
            name: 'auth_probe',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { ok: { type: 'boolean' } },
              required: ['ok']
            }
          }
        });
      } catch (e: unknown) {
        structuredErr = e;
      }

      expect(structuredErr).not.toBeNull();
      expect(structuredCalls).toHaveLength(1);
      expect(String(structuredErr)).not.toContain('sk-proj-Forbidden9999');

      // testOpenAiConnection : passe par /api/secrets/openai/test (zéro appel direct api.openai.com ni header Authorization)
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          expect(String(input)).toBe('/api/secrets/openai/test');
          expect(getHeaderValue(init, 'Authorization')).toBeNull();
          return makeJsonResponse(200, { ok: true, latencyMs: 18, httpStatus: 200, message: 'OK' });
        })
      );
      const okConn = await testOpenAiConnection('sk-proj-ValidTestKey0001', DEFAULT_FAST_MODEL);
      expect(okConn.ok).toBe(true);
      expect(okConn.httpStatus).toBe(200);

      vi.stubGlobal(
        'fetch',
        vi.fn(async (): Promise<Response> =>
          makeJsonResponse(200, {
            ok: false,
            code: 'invalid_key',
            httpStatus: 401,
            message: 'Invalid sk-proj-SecretTestKey0002'
          })
        )
      );
      const errConn = await testOpenAiConnection('sk-proj-SecretTestKey0002', DEFAULT_FAST_MODEL);
      expect(errConn.ok).toBe(false);
      expect(errConn.httpStatus).toBe(401);
      expect(errConn.message).not.toContain('sk-proj-SecretTestKey0002');
    });
  });

  // ===========================================================================
  // BLOC 2 : Strict JSON Schemas sur aiExtractClinicalPico, aiScreenBatchArticles, aiEvaluateBatchRoB2
  // ===========================================================================
  describe('2. Contrats OpenAI Structured Outputs (json_schema strict: true, racine object)', () => {
    it('aiExtractClinicalPico envoie un json_schema strict racine object et retourne source=openai', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-pico-schema',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      let capturedBody: Record<string, unknown> = {};
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          capturedBody = parseBodyJson(init);
          return makeOpenAiOk({
            approach: 'peco',
            p: 'Adultes en soins primaires',
            i: 'Halopéridol, rispéridone',
            c: 'Absence d’exposition',
            o: 'Syndrome parkinsonien secondaire',
            not: 'Patients pédiatriques',
            qualifications: {
              p: {
                axisRole: 'demographic_unrestricted',
                impliedSubheadings: [],
                coreClinicalConcept: '',
                englishCoreTerms: [],
                atomicConcepts: []
              },
              i: {
                axisRole: 'drug_inn_list',
                impliedSubheadings: [],
                coreClinicalConcept: 'Halopéridol, rispéridone',
                englishCoreTerms: ['haloperidol', 'risperidone'],
                atomicConcepts: [
                  { conceptFr: 'Halopéridol', conceptEn: 'haloperidol', broaderMeshRoot: null, synonymsTiab: ['Haldol'] },
                  { conceptFr: 'Rispéridone', conceptEn: 'risperidone', broaderMeshRoot: null, synonymsTiab: ['Risperdal'] }
                ]
              },
              c: {
                axisRole: 'passive_comparator',
                impliedSubheadings: [],
                coreClinicalConcept: '',
                englishCoreTerms: [],
                atomicConcepts: []
              },
              o: {
                axisRole: 'induced_syndrome',
                impliedSubheadings: ['chemically induced'],
                coreClinicalConcept: 'Syndrome parkinsonien secondaire',
                englishCoreTerms: ['Parkinson Disease, Secondary'],
                atomicConcepts: [
                  {
                    conceptFr: 'Syndrome parkinsonien secondaire',
                    conceptEn: 'Parkinson Disease, Secondary',
                    broaderMeshRoot: null,
                    synonymsTiab: ['secondary parkinsonism']
                  }
                ]
              },
              not: {
                axisRole: 'clinical_condition',
                impliedSubheadings: [],
                coreClinicalConcept: 'Pédiatrie',
                englishCoreTerms: ['Pediatrics'],
                atomicConcepts: []
              },
              recommendedActivePico: { p: false, i: true, c: false, o: true, not: true }
            },
            confidence: 96,
            reasoning: 'Exposition médicamenteuse avec syndrome induit chimiquement.'
          });
        })
      );

      const extracted = await aiExtractClinicalPico(
        'Risque de syndrome parkinsonien secondaire sous halopéridol ou rispéridone chez l’adulte.'
      );

      const extractRoleCfg = getRoleModelConfig('extract_pico');
      expect(capturedBody.model).toBe(extractRoleCfg.primary);
      expect(capturedBody.reasoning_effort).toBe(extractRoleCfg.reasoningEffort);
      expect(capturedBody).not.toHaveProperty('temperature');
      assertStrictJsonSchemaPayload(capturedBody);
      const rfSchema = (capturedBody.response_format as { json_schema: { schema: { properties: { qualifications: { properties: Record<string, { properties: Record<string, unknown> }> } } } } }).json_schema.schema;
      expect(rfSchema.properties.qualifications.properties.p.properties).not.toHaveProperty('englishCoreTerms');
      expect(extracted.source).toBe('openai');
      expect(extracted.approach).toBe('peco');
      expect(extracted.qualifications?.recommendedActivePico?.p).toBe(false);
      expect(extracted.qualifications?.recommendedActivePico?.c).toBe(false);
      expect(extracted.qualifications?.o?.impliedSubheadings).toContain('chemically induced');
    });

    it('aiEvaluateBatchRoB2 envoie json_schema strict sur le tier batch et applique computeCochraneOverallRating', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-rob2-schema',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      let capturedBody: Record<string, unknown> = {};
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          capturedBody = parseBodyJson(init);
          return makeOpenAiOk({
            results: [
              {
                pmid: '1',
                studyDesign: 'rct',
                d1: 'low',
                d2: 'low',
                d3: 'low',
                d4: 'low',
                d5: 'low',
                justification: 'Essai randomisé double-aveugle enregistré NCT01234567 avec analyse ITT.'
              },
              {
                pmid: '2',
                studyDesign: 'observational',
                d1: 'high',
                d2: 'moderate',
                d3: 'moderate',
                d4: 'low',
                d5: 'moderate',
                justification: 'Cohorte rétrospective sans randomisation.'
              }
            ]
          });
        })
      );

      const articles = makeSampleArticles(2, 81000001).map((a, idx) =>
        idx === 0
          ? { ...a, abstract: `${a.abstract} Registered prospectively at NCT01234567 with intention-to-treat analysis.` }
          : a
      );
      const evaluations = await aiEvaluateBatchRoB2(articles);

      const robRoleCfg = getRoleModelConfig('rob_batch');
      expect(capturedBody.model).toBe(robRoleCfg.primary);
      expect(capturedBody.reasoning_effort).toBe(robRoleCfg.reasoningEffort);
      expect(capturedBody).not.toHaveProperty('temperature');
      assertStrictJsonSchemaPayload(capturedBody);
      expect(evaluations.size).toBe(2);
      const first = evaluations.get('81000001');
      const second = evaluations.get('81000002');
      expect(first?.overall).toBe('low');
      expect(first?.studyDesign).toBe('rct');
      expect(second?.overall).toBe('high');
      expect(second?.studyDesign).toBe('observational');
    });
  });

  // ===========================================================================
  // BLOC 3 : Parsing Défensif JSON
  // ===========================================================================
  describe('3. Parsing défensif JSON (markdown, wrappers, malformé, tronqué)', () => {
    it('doit extraire un tableau JSON depuis un bloc ```json ... ``` même suivi de texte contenant des crochets [1] [Cochrane]', () => {
      const raw = [
        'Voici l’analyse demandée :',
        '```json',
        '[{"pmid":"1001","status":"included","evidenceSnippet":"ECR conforme"}]',
        '```',
        'Référence méthodologique [1] selon [Cochrane].'
      ].join('\n');

      const parsed = extractJsonFromLlmResponse<Array<{ pmid: string; status: string }>>(raw);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed).toHaveLength(1);
      expect(parsed?.[0].pmid).toBe('1001');
      expect(parsed?.[0].status).toBe('included');
    });

    it('doit déballer les wrappers objets ({"results": [...]}) et normaliser les PMIDs/statuts dans aiScreenBatchArticles', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-json-wrapper',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      let capturedBody: Record<string, unknown> = {};
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        capturedBody = parseBodyJson(init);
        return makeOpenAiOk({
          results: [
            {
              pmid: 'PMID: 50000001',
              status: 'INCLUDED',
              exclusionCategory: null,
              evidenceSnippet: 'Conforme aux critères PICO'
            }
          ]
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const articles = makeSampleArticles(1, 50000001);
      const res = await aiScreenBatchArticles(articles, {
        p: 'Adultes',
        i: 'Antipsychotiques',
        c: '',
        o: 'Syndrome parkinsonien'
      });

      assertStrictJsonSchemaPayload(capturedBody);
      const screenRoleCfg = getRoleModelConfig('screen_batch');
      expect(capturedBody.model).toBe(screenRoleCfg.primary);
      expect(capturedBody.reasoning_effort).toBe(screenRoleCfg.reasoningEffort);
      expect(capturedBody).not.toHaveProperty('temperature');
      expect(res).toHaveLength(1);
      expect(res[0].pmid).toBe('50000001');
      expect(res[0].status).toBe('included');
    });

    it('doit retourner null dans extractJsonFromLlmResponse et propager une erreur explicite dans aiScreenBatchArticles sur JSON malformé', async () => {
      expect(extractJsonFromLlmResponse('Désolé, je ne peux pas répondre à cette demande.')).toBeNull();

      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-malformed',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const fetchMock = vi.fn(async (): Promise<Response> => {
        return makeOpenAiOk('Réponse textuelle non structurée { cassé [');
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        aiScreenBatchArticles(makeSampleArticles(2, 50000010), {
          p: 'Adultes',
          i: 'Halopéridol',
          c: '',
          o: 'Parkinsonisme'
        })
      ).rejects.toThrow(/JSON de dépouillement valide/i);
    });

    it('doit récupérer les objets JSON complets d’un tableau tronqué en fin de réponse (max_tokens)', async () => {
      const truncatedJson =
        '[{"pmid":"50000001","status":"included","evidenceSnippet":"ECR valide"},{"pmid":"50000002","status":"excluded","exclusionReason":"Modèle animal","evidenceSnippet":"Étude chez le rat"},{"pmid":"50000003","status":"inc';

      const directParsed = extractJsonFromLlmResponse<Array<{ pmid: string; status: string }>>(truncatedJson);
      expect(Array.isArray(directParsed)).toBe(true);
      expect(directParsed).toHaveLength(2);
      expect(directParsed?.map(item => item.pmid)).toEqual(['50000001', '50000002']);

      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-truncated',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const fetchMock = vi.fn(async (): Promise<Response> => makeOpenAiOk(truncatedJson));
      vi.stubGlobal('fetch', fetchMock);

      const batchRes = await aiScreenBatchArticles(makeSampleArticles(3, 50000001), {
        p: 'Adultes',
        i: 'Halopéridol',
        c: '',
        o: 'Parkinsonisme'
      });

      expect(batchRes).toHaveLength(2);
      expect(batchRes.map(item => item.pmid)).toEqual(['50000001', '50000002']);
    });
  });

  // ===========================================================================
  // BLOC 4 : Cache d'Idempotence PICO / PMID
  // ===========================================================================
  describe('4. Cache d’idempotence PICO / PMID', () => {
    it('Hit total (0 appel réseau) quand le PICO ne diffère que par la casse ou les espaces', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-cache-1',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      let networkCalls = 0;
      const fetchMock = vi.fn(async (): Promise<Response> => {
        networkCalls++;
        return makeOpenAiOk({
          results: [
            { pmid: '50000001', status: 'included', exclusionCategory: null, evidenceSnippet: 'Pertinent' },
            { pmid: '50000002', status: 'excluded', exclusionCategory: 'other', evidenceSnippet: 'Exclu' }
          ]
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const articles = makeSampleArticles(2, 50000001);
      const first = await aiScreenBatchArticles(articles, {
        p: 'Adultes',
        i: 'Halopéridol',
        c: 'Placebo',
        o: 'Parkinsonisme'
      });
      expect(first).toHaveLength(2);
      expect(networkCalls).toBe(1);

      const second = await aiScreenBatchArticles(articles, {
        p: '  adultes ',
        i: 'HALOPÉRIDOL',
        c: ' placebo ',
        o: 'parkinsonisme'
      });
      expect(second).toHaveLength(2);
      expect(second).toEqual(first);
      expect(networkCalls).toBe(1);
    });

    it('Hit partiel (déduplication différentielle) : n’envoie que les PMIDs absents du cache et fusionne les résultats', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-cache-2',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const sentBodies: string[] = [];
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const bodyStr = typeof init?.body === 'string' ? init.body : '';
        sentBodies.push(bodyStr);

        if (sentBodies.length === 1) {
          return makeOpenAiOk({
            results: [
              { pmid: '50000001', status: 'included', exclusionCategory: null, evidenceSnippet: 'Notice 1 OK' },
              { pmid: '50000002', status: 'maybe', exclusionCategory: null, evidenceSnippet: 'Notice 2 à vérifier' }
            ]
          });
        }
        return makeOpenAiOk({
          results: [
            {
              pmid: '50000003',
              status: 'excluded',
              exclusionCategory: 'preclinical',
              evidenceSnippet: 'Notice 3 exclue'
            }
          ]
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const pico = { p: 'Adultes', i: 'Halopéridol', c: '', o: 'Parkinsonisme' };
      const allThree = makeSampleArticles(3, 50000001);

      await aiScreenBatchArticles(allThree.slice(0, 2), pico);
      const merged = await aiScreenBatchArticles(allThree, pico);

      expect(sentBodies).toHaveLength(2);
      expect(sentBodies[1]).toContain('Clinical study #3 ');
      expect(sentBodies[1]).not.toContain('Clinical study #1 ');
      expect(sentBodies[1]).not.toContain('Clinical study #2 ');
      expect(merged).toHaveLength(3);
      expect(merged.map(m => m.pmid)).toEqual(['50000001', '50000002', '50000003']);
    });

    it('Invalidation sur modification du PICO (ex: ajout d’un critère NOT) : déclenche un nouvel appel API', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-cache-3',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      let networkCalls = 0;
      const fetchMock = vi.fn(async (): Promise<Response> => {
        networkCalls++;
        return makeOpenAiOk({
          results: [
            {
              pmid: '50000001',
              status: networkCalls === 1 ? 'included' : 'excluded',
              exclusionCategory: networkCalls === 1 ? null : 'population',
              evidenceSnippet: 'Évalué'
            }
          ]
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const art = makeSampleArticles(1, 50000001);
      const res1 = await aiScreenBatchArticles(art, {
        p: 'Adultes',
        i: 'Halopéridol',
        c: '',
        o: 'Parkinsonisme',
        not: ''
      });
      const res2 = await aiScreenBatchArticles(art, {
        p: 'Adultes',
        i: 'Halopéridol',
        c: '',
        o: 'Parkinsonisme',
        not: 'Pédiatrie'
      });

      expect(networkCalls).toBe(2);
      expect(res1[0].status).toBe('included');
      expect(res2[0].status).toBe('excluded');
    });
  });

  // ===========================================================================
  // BLOC 5 : Annulation Propre d'un Lot Parallèle en Étape 3 via AbortController
  // ===========================================================================
  describe('5. Annulation propre d’un lot parallèle en Étape 3 via AbortController', () => {
    it('doit annuler proprement entre deux vagues parallèles (65 articles : vague 1 de 4x15 complète, vague 2 jamais envoyée et 5 derniers en pending)', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-cancel-1',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const controller = new AbortController();
      const articles = makeSampleArticles(65, 50000001);
      let fetchCalls = 0;

      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        fetchCalls++;
        const callIndex = fetchCalls;
        const startOffset = (callIndex - 1) * 15;
        const payload = articles.slice(startOffset, startOffset + 15).map(a => ({
          pmid: a.pmid,
          status: 'included',
          exclusionCategory: null,
          evidenceSnippet: 'Conforme'
        }));

        if (callIndex === 4) {
          controller.abort();
        }
        void init;
        return makeOpenAiOk({ results: payload });
      });
      vi.stubGlobal('fetch', fetchMock);

      const report = await runAgentScreeningDeep(
        articles,
        { p: 'Adultes', i: 'Antipsychotiques', c: '', o: 'Syndrome parkinsonien' },
        undefined,
        undefined,
        () => controller.signal.aborted
      );

      expect(fetchCalls).toBe(4);
      expect(report.screenedArticles).toHaveLength(65);
      expect(report.totalIncluded).toBe(60);
      expect(report.totalPending).toBe(5);
      expect(report.screenedArticles.slice(60).every(a => a.status === 'pending')).toBe(true);
    });

    it('doit propager AbortSignal aux appels fetch en plein vol et laisser les 50 articles en statut pending lors de controller.abort()', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-cancel-2',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const controller = new AbortController();
      const articles = makeSampleArticles(50, 60000001);
      const capturedSignals: Array<AbortSignal | undefined> = [];
      let waveStartedResolve: (() => void) | null = null;
      const waveStarted = new Promise<void>(resolve => {
        waveStartedResolve = resolve;
      });

      const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const signal = init?.signal ?? undefined;
        capturedSignals.push(signal);
        if (capturedSignals.length === 2 && waveStartedResolve) {
          waveStartedResolve();
        }

        return new Promise<Response>((resolve, reject) => {
          const fallbackGuard = setTimeout(() => {
            resolve(
              makeOpenAiOk({
                results: articles.slice(0, 25).map(a => ({
                  pmid: a.pmid,
                  status: 'included',
                  exclusionCategory: null,
                  evidenceSnippet: 'Traité car signal non propagé'
                }))
              })
            );
          }, 1500);

          if (signal) {
            const onAbort = () => {
              clearTimeout(fallbackGuard);
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            };
            if (signal.aborted) {
              onAbort();
            } else {
              signal.addEventListener('abort', onAbort, { once: true });
            }
          }
        });
      });

      vi.stubGlobal('fetch', fetchMock);

      const runPromise: Promise<ScreeningReport> = runAgentScreeningDeep(
        articles,
        { p: 'Adultes', i: 'Antipsychotiques', c: '', o: 'Syndrome parkinsonien' },
        undefined,
        undefined,
        () => controller.signal.aborted,
        controller.signal
      );

      await waveStarted;
      controller.abort();

      const report = await runPromise;

      expect(capturedSignals.length).toBeGreaterThanOrEqual(2);
      expect(capturedSignals.some(sig => Boolean(sig?.aborted))).toBe(true);
      expect(report.totalPending).toBe(50);
      expect(report.screenedArticles.every(a => a.status === 'pending')).toBe(true);
    });

    it('OpenAI Structured Outputs + parseScreeningResponse + bisection automatique et isolation par sous-lot (allSettled)', async () => {
      const dirtyRaw =
        '```json\nPréface inutile\n[{"pmid":"70000001","status":"included","evidenceSnippet":"ECR\u0007 valide"},{"pmid":"","status":"included","evidenceSnippet":"Sans PMID"},{"pmid":"70000002","status":"invalid_status","evidenceSnippet":"Statut invalide"},{"pmid":"70000003","status":"excluded","exclusionCategory":"preclinical","evidenceSnippet":"Modèle murin"}]\n```';
      const cleaned = parseScreeningResponse(dirtyRaw);
      expect(cleaned).toHaveLength(2);
      expect(cleaned[0].pmid).toBe('70000001');
      expect(cleaned[1].pmid).toBe('70000003');
      expect(cleaned[1].exclusionCategory).toBe('preclinical');

      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-structured-screening',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const articles = makeSampleArticles(19, 71000001); // 2 sous-lots : 15 + 4
      let capturedBody: Record<string, unknown> | null = null;
      let secondBatchAttempts = 0;

      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const body = parseBodyJson(init);
        if (!capturedBody) {
          capturedBody = body;
        }

        const promptText = JSON.stringify(body);
        if (promptText.includes('Clinical study #1 ')) {
          return makeOpenAiOk({
            results: articles.slice(0, 15).map(a => ({
              pmid: a.pmid,
              status: 'included',
              exclusionCategory: null,
              evidenceSnippet: 'Lot 1 valide'
            }))
          });
        }

        const matchingInSub = articles
          .slice(15)
          .filter((_, idx) => promptText.includes(`Clinical study #${16 + idx} `));
        if (matchingInSub.length === 4) {
          secondBatchAttempts++;
          return makeOpenAiOk('[{"pmid":"71000016","status":"included","evidenceSnippet":"JSON cassé sans fin');
        }
        return makeOpenAiOk({
          results: matchingInSub.map(a => ({
            pmid: a.pmid,
            status: 'excluded',
            exclusionCategory: 'study_design',
            evidenceSnippet: 'Revue narrative après bisection'
          }))
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const streamedPmids: string[] = [];
      const report = await runAgentScreeningDeep(
        articles,
        { p: 'Adultes', i: 'PRP', c: '', o: 'Douleur' },
        undefined,
        batch => {
          streamedPmids.push(...batch.map(art => art.pmid));
        }
      );

      expect(capturedBody).not.toBeNull();
      assertStrictJsonSchemaPayload(capturedBody!);
      const screenBatchCfg = getRoleModelConfig('screen_batch');
      expect(capturedBody?.model).toBe(screenBatchCfg.primary);
      expect(capturedBody?.reasoning_effort).toBe(screenBatchCfg.reasoningEffort);
      expect(capturedBody).not.toHaveProperty('temperature');
      expect(secondBatchAttempts).toBe(2);
      expect(streamedPmids).toHaveLength(19);
      expect(report.totalIncluded).toBe(15);
      expect(report.totalExcluded).toBe(4);
      expect(report.failedPendingCount).toBeUndefined();
      expect(report.screenedArticles.every(a => a.evaluatedBy === 'openai')).toBe(true);
    });

    it('doit conserver les lots valides et remonter failedPendingCount si un sous-lot réduit échoue encore après bisection', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-partial-fail',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const articles = makeSampleArticles(17, 72000001); // 2 sous-lots : 15 + 2
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const bodyStr = typeof init?.body === 'string' ? init.body : '';
        if (bodyStr.includes('Clinical study #1 ')) {
          return makeOpenAiOk({
            results: articles.slice(0, 15).map(a => ({
              pmid: a.pmid,
              status: 'included',
              exclusionCategory: null,
              evidenceSnippet: 'Lot 1 acquis'
            }))
          });
        }
        return makeOpenAiOk('Réponse totalement invalide sans crochets');
      });
      vi.stubGlobal('fetch', fetchMock);

      const streamedPmids: string[] = [];
      const report = await runAgentScreeningDeep(
        articles,
        { p: 'Adultes', i: 'PRP', c: '', o: 'Douleur' },
        undefined,
        batch => {
          streamedPmids.push(...batch.map(art => art.pmid));
        }
      );

      expect(streamedPmids).toHaveLength(15);
      expect(report.totalIncluded).toBe(15);
      expect(report.totalPending).toBe(2);
      expect(report.failedPendingCount).toBe(2);
      expect(report.lastErrorMessage).toBeTruthy();
    });

    it('pré-filtre les notices sans résumé AVANT le découpage en lots (15 valides + 5 vides = 1 seul appel OpenAI)', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-prebatch-filter',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const validArticles = makeSampleArticles(15, 73000001);
      const emptyAbstractArticles: TestArticleInput[] = Array.from({ length: 5 }, (_, idx) => ({
        pmid: String(73000101 + idx),
        title: `No-abstract clinical letter #${idx + 1}`,
        authors: 'Bayen S',
        source: 'BMJ',
        pubDate: '2025',
        abstract: idx % 2 === 0 ? '' : '   ',
        meshHeadings: []
      }));
      const mixed = [
        ...emptyAbstractArticles.slice(0, 3),
        ...validArticles,
        ...emptyAbstractArticles.slice(3)
      ];

      let fetchCalls = 0;
      const fetchMock = vi.fn(async (): Promise<Response> => {
        fetchCalls++;
        return makeOpenAiOk({
          results: validArticles.map(a => ({
            pmid: a.pmid,
            status: 'included',
            exclusionCategory: null,
            evidenceSnippet: 'Conforme'
          }))
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const report = await runAgentScreeningDeep(mixed, {
        p: 'Adultes',
        i: 'Antipsychotiques',
        c: '',
        o: 'Parkinsonisme'
      });

      expect(fetchCalls).toBe(1);
      expect(report.totalScreened).toBe(20);
      expect(report.totalIncluded).toBe(15);
      expect(report.totalMaybe).toBe(5);
    });
  });

  // ===========================================================================
  // BLOC 6 : Relais Cloudflare Pages HeTOP
  // ===========================================================================
  describe('6. Relais Cloudflare Pages HeTOP (functions/api/hetop/[[path]].ts)', () => {
    it('doit relayer GET vers https://www.hetop.eu/CISMeFhetopservice/REST/... avec injection Basic Auth serveur, query params et CORS', async () => {
      const masterKeyB64 = bytesToBase64(new Uint8Array(32).map((_, i) => i + 1));
      const masterKey = await importVaultMasterKey({ VAULT_MASTER_KEY: masterKeyB64 });
      const encryptedHetop = await encryptSecret(masterKey, {
        userId: 'user-hetop-1',
        provider: 'hetop',
        plaintext: JSON.stringify({ username: 'user', password: 'pass' })
      });
      const mockDb = {
        prepare: () => ({
          bind: () => ({
            first: async () => ({
              user_id: 'user-hetop-1',
              provider: 'hetop',
              ciphertext_b64: encryptedHetop.ciphertextB64,
              iv_b64: encryptedHetop.ivB64,
              key_version: 1,
              updated_at: Date.now()
            })
          })
        })
      } as unknown as D1Database;
      const approvedUser: AuthenticatedUser = {
        id: 'user-hetop-1',
        email: 'doc@chu.fr',
        displayName: 'Doc',
        role: 'user',
        status: 'approved',
        statusNote: null,
        locale: 'fr',
        fastModel: null,
        reasoningModel: null
      };

      let capturedUrl = '';
      let capturedAuth = '';
      let capturedAccept = '';

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        capturedUrl = String(input);
        const hdrs = new Headers(init?.headers);
        capturedAuth = hdrs.get('Authorization') || '';
        capturedAccept = hdrs.get('Accept') || '';
        return new Response(JSON.stringify({ totalResults: 3, concepts: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const req = new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*?max=10', {
        method: 'GET',
        headers: {
          Accept: 'application/json'
        }
      });

      const res = await hetopPagesProxyOnRequest({
        request: req,
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] },
        env: { DB: mockDb, VAULT_MASTER_KEY: masterKeyB64 },
        data: { user: approvedUser }
      });

      expect(capturedUrl).toBe('https://www.hetop.eu/CISMeFhetopservice/REST/searchConcepts/asthme/fr/*?max=10');
      expect(capturedAuth).toBe('Basic dXNlcjpwYXNz');
      expect(capturedAccept).toBe('application/json');
      expect(res.status).toBe(200);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://meshcraft.pages.dev');
      expect(res.headers.get('Content-Type')).toBe('application/json; charset=UTF-8');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
      const json = (await res.json()) as { totalResults?: number };
      expect(json.totalResults).toBe(3);

      const optRes = await hetopPagesProxyOnRequest({
        request: new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*', {
          method: 'OPTIONS'
        }),
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] }
      });
      expect(optRes.status).toBe(204);
      expect(optRes.headers.get('Access-Control-Allow-Origin')).toBe('https://meshcraft.pages.dev');

      const traversalRes = await hetopPagesProxyOnRequest({
        request: new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/../admin/fr/*', {
          method: 'GET'
        }),
        params: { path: ['searchConcepts', '..', 'admin', 'fr', '*'] },
        env: { DB: mockDb, VAULT_MASTER_KEY: masterKeyB64 },
        data: { user: approvedUser }
      });
      expect(traversalRes.status).toBe(400);

      const unauthRes = await hetopPagesProxyOnRequest({
        request: new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*', {
          method: 'GET'
        }),
        params: { path: ['searchConcepts', 'asthme', 'fr', '*'] }
      });
      expect(unauthRes.status).toBe(401);
    });
  });

  // ===========================================================================
  // BLOC 7 : Patch Atomique LLM (aiProposeQueryPatch) & Strict JSON Schema
  // ===========================================================================
  describe('7. aiProposeQueryPatch · Strict JSON Schema OpenAI & parsing défensif', () => {
    it('envoie response_format.type === json_schema, strict: true, additionalProperties: false sur tous les objets et toutes les propriétés dans required, puis parse un patch valide', async () => {
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-patch-schema',
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });

      const assertAllObjectsStrict = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        const obj = node as Record<string, unknown>;
        if (obj.type === 'object' && obj.properties && typeof obj.properties === 'object') {
          expect(obj.additionalProperties).toBe(false);
          const propKeys = Object.keys(obj.properties as Record<string, unknown>);
          expect(Array.isArray(obj.required)).toBe(true);
          const reqSet = new Set(obj.required as string[]);
          for (const key of propKeys) {
            expect(reqSet.has(key)).toBe(true);
            assertAllObjectsStrict((obj.properties as Record<string, unknown>)[key]);
          }
        }
        if (obj.items) {
          assertAllObjectsStrict(obj.items);
        }
      };

      let capturedBody: Record<string, unknown> = {};
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        capturedBody = parseBodyJson(init);
        return makeOpenAiOk(
          {
            rationaleFr: 'Ajout de synonymes anglais manquants sur les inhibiteurs SGLT2.',
            operations: [
              {
                op: 'add_synonyms',
                axis: null,
                groupId: 'i-1',
                labelFr: null,
                conceptEn: null,
                broaderMeshRoot: null,
                kind: null,
                freeTermsEn: ['gliflozins', 'SGLT2i'],
                operator: null,
                reason: null
              }
            ]
          },
          { prompt_tokens: 210, completion_tokens: 65, total_tokens: 275 },
          'gpt-4.1'
        );
      });
      vi.stubGlobal('fetch', fetchMock);

      const proposal = await aiProposeQueryPatch(
        [
          {
            picoType: 'I',
            active: true,
            interGroupOperator: 'OR',
            groups: [
              {
                id: 'i-1',
                labelFr: 'inhibiteurs SGLT2',
                conceptEn: 'SGLT2 inhibitors',
                broaderMeshRoot: 'Sodium-Glucose Transporter 2 Inhibitors',
                kind: 'drug_class',
                meshDescriptors: ['"Sodium-Glucose Transporter 2 Inhibitors"[Mesh]'],
                scrTerms: [],
                freeTermsEn: ['sglt2 inhibitors'],
                resolutionState: 'mesh'
              }
            ]
          }
        ],
        {
          score: 82,
          status: 'needs_refinement',
          observations: [{ severity: 'warning', text: 'Ajouter les synonymes gliflozins et SGLT2i.' }],
          recommendations: ['Ajouter gliflozins et SGLT2i dans l axe I.']
        },
        { p: 'Diabète type 2', i: 'inhibiteurs SGLT2', c: '', o: 'Mortalité' },
        { p: true, i: true, c: false, o: true, not: false },
        {
          articleCount: 4120,
          pubmedQuery: '("Diabetes Mellitus, Type 2"[Mesh]) AND ("Sodium-Glucose Transporter 2 Inhibitors"[Mesh])'
        }
      );

      assertStrictJsonSchemaPayload(capturedBody);
      const patchRoleCfg = getRoleModelConfig('patch_ast');
      expect(capturedBody.model).toBe(patchRoleCfg.primary);
      expect(capturedBody.reasoning_effort).toBe(patchRoleCfg.reasoningEffort);
      expect(capturedBody.max_completion_tokens).toBe(patchRoleCfg.maxCompletionTokens);
      expect(capturedBody).not.toHaveProperty('temperature');
      const messages = capturedBody.messages as Array<{ role: string; content: string }>;
      const userPrompt = messages.find((m) => m.role === 'user')?.content || '';
      expect(userPrompt).toContain('VOLUMÉTRIE PUBMED ACTUELLE : 4120 notice(s)');
      expect(userPrompt).toContain('ÉQUATION PUBMED ACTUELLE');
      expect(userPrompt).toContain('Sodium-Glucose Transporter 2 Inhibitors');
      const rf = capturedBody.response_format as Record<string, unknown>;
      const js = rf.json_schema as Record<string, unknown>;
      expect(rf.type).toBe('json_schema');
      expect(js.strict).toBe(true);
      assertAllObjectsStrict(js.schema);

      expect(proposal.rationaleFr).toContain('synonymes anglais');
      expect(proposal.operations).toHaveLength(1);
      expect(proposal.operations[0]).toEqual({
        op: 'add_synonyms',
        groupId: 'i-1',
        freeTermsEn: ['gliflozins', 'SGLT2i']
      });
    });

    it('aiAuditAndCritiqueQuery envoie le rôle audit_press avec reasoning_effort, max_completion_tokens, sans temperature, et la règle unresolvedTerms', async () => {
      const auditRoleCfg = getRoleModelConfig('audit_press');
      saveAiConfig({
        provider: 'openai',
        apiKey: 'sk-test-audit-gpt5',
        fastModel: DEFAULT_FAST_MODEL,
        reasoningModel: DEFAULT_REASONING_MODEL
      });

      let capturedBody: Record<string, unknown> = {};
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          capturedBody = parseBodyJson(init);
          return makeOpenAiOk(
            {
              observations: [{ severity: 'ok', text: 'Stratégie conforme aux standards PRESS 2015.' }],
              recommendations: []
            },
            { prompt_tokens: 300, completion_tokens: 80, total_tokens: 380 },
            auditRoleCfg.primary
          );
        })
      );

      const audit = await aiAuditAndCritiqueQuery(
        { p: 'Fibrillation auriculaire', i: 'Apixaban', c: '', o: 'AVC' },
        '("Atrial Fibrillation"[Mesh]) AND ("apixaban"[nm])',
        ['Atrial Fibrillation'],
        240,
        []
      );

      assertStrictJsonSchemaPayload(capturedBody);
      expect(capturedBody.model).toBe(auditRoleCfg.primary);
      expect(capturedBody.reasoning_effort).toBe(auditRoleCfg.reasoningEffort);
      expect(capturedBody.max_completion_tokens).toBe(auditRoleCfg.maxCompletionTokens);
      expect(capturedBody).not.toHaveProperty('temperature');
      const messages = capturedBody.messages as Array<{ role: string; content: string }>;
      const sysPrompt = messages.find((m) => m.role === 'system')?.content || '';
      expect(sysPrompt).toContain('unresolvedTerms');
      expect(audit.observations).toHaveLength(1);
    });
  });
});
