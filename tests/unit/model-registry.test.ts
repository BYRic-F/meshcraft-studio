import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRoleModelCascade,
  getAllowedModels,
  getBatchSafeModels,
  getDefaultFastModel,
  getDefaultReasoningModel,
  getModelCapabilities,
  getModelsRegistrySnapshot,
  getRoleModelConfig,
  isBatchSafeModel,
  isReasoningFamilyModel,
  resolveModelAlias,
  type OpenAiModelRole
} from '../../src/services/modelRegistry';
import {
  OpenAiAuthError,
  OpenAiFatalRequestError,
  callOpenAiStructured,
  isModelUnavailableOrDeprecatedError,
  isQuotaExhaustedError,
  type OpenAiJsonSchemaSpec
} from '../../src/services/openAiClient';

const PROBE_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'registry_probe',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { ok: { type: 'boolean' } },
    required: ['ok']
  }
};

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('Registre centralisé src/config/models.json & politique stricte d erreurs OpenAI', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('1. Invariants structurels de src/config/models.json', () => {
    it('valide que defaults, roles (primary/fallbacks) et cibles legacyAliases existent tous dans models', () => {
      const registry = getModelsRegistrySnapshot();
      const allowedSet = new Set<string>(getAllowedModels());

      expect(allowedSet.size).toBeGreaterThanOrEqual(2);
      expect(allowedSet.has(registry.defaults.fast)).toBe(true);
      expect(allowedSet.has(registry.defaults.reasoning)).toBe(true);
      expect(getDefaultFastModel()).toBe(registry.defaults.fast);
      expect(getDefaultReasoningModel()).toBe(registry.defaults.reasoning);
      expect(isBatchSafeModel(registry.defaults.fast)).toBe(true);

      for (const [alias, target] of Object.entries(registry.legacyAliases.exact)) {
        expect(alias.trim().length).toBeGreaterThan(0);
        expect(allowedSet.has(target)).toBe(true);
      }
      for (const rule of registry.legacyAliases.prefixes) {
        expect(rule.prefix.trim().length).toBeGreaterThan(0);
        expect(allowedSet.has(rule.target)).toBe(true);
      }

      const expectedRoles: readonly OpenAiModelRole[] = [
        'extract_pico',
        'normalize_pico',
        'audit_press',
        'patch_ast',
        'screen_batch',
        'rob_batch',
        'rob_fulltext',
        'extract_study_data',
        'prospero_draft'
      ];
      for (const role of expectedRoles) {
        const cfg = getRoleModelConfig(role);
        expect(allowedSet.has(cfg.primary)).toBe(true);
        expect(cfg.maxCompletionTokens).toBeGreaterThan(0);
        expect(cfg.timeoutMs).toBeGreaterThanOrEqual(5000);
        for (const fb of cfg.fallbacks) {
          expect(allowedSet.has(fb)).toBe(true);
          expect(fb).not.toBe(cfg.primary);
        }
      }
    });

    it('garantit que tous les modèles des rôles batch (screen_batch, rob_batch) ont batchSafe === true', () => {
      for (const batchRole of ['screen_batch', 'rob_batch'] as const) {
        const cfg = getRoleModelConfig(batchRole);
        expect(cfg.tier).toBe('batch');
        expect(isBatchSafeModel(cfg.primary)).toBe(true);
        for (const fb of cfg.fallbacks) {
          expect(isBatchSafeModel(fb)).toBe(true);
        }
      }
      expect(getBatchSafeModels().every((m) => isBatchSafeModel(m))).toBe(true);
      expect(isBatchSafeModel(getDefaultReasoningModel())).toBe(false);
    });

    it('résout correctement les capacités et alias depuis le registre', () => {
      const allowedSet = new Set<string>(getAllowedModels());
      const fastModel = getDefaultFastModel();
      const reasoningModel = getDefaultReasoningModel();
      expect(getModelCapabilities(fastModel)?.supportsTemperature).toBe(false);
      expect(getModelCapabilities(reasoningModel)?.supportedEfforts).toContain('none');
      expect(isReasoningFamilyModel(fastModel)).toBe(true);
      expect(isReasoningFamilyModel('gpt-6.9-future')).toBe(true);

      const miniTarget = resolveModelAlias('gpt-5-mini-2025-08-07');
      const nanoTarget = resolveModelAlias('gpt-5-nano-2025-08-07');
      const o3Target = resolveModelAlias('o3-pro');
      expect(miniTarget).toBe(fastModel);
      expect(isBatchSafeModel(miniTarget ?? undefined)).toBe(true);
      expect(nanoTarget).not.toBeNull();
      expect(allowedSet.has(nanoTarget!)).toBe(true);
      expect(isBatchSafeModel(nanoTarget ?? undefined)).toBe(true);
      expect(o3Target).not.toBeNull();
      expect(allowedSet.has(o3Target!)).toBe(true);
      expect(resolveModelAlias(reasoningModel)).toBeNull();
    });
  });

  describe('2. Résolution des rôles & garde-fou FinOps sur surcharge utilisateur', () => {
    it('place la surcharge utilisateur valide en primary devant les fallbacks sur les rôles reasoning et fast', () => {
      const auditCfg = getRoleModelConfig('audit_press');
      const defaultAudit = buildRoleModelCascade('audit_press');
      expect(defaultAudit.primary).toBe(auditCfg.primary);
      expect(defaultAudit.fallbacks).toEqual(auditCfg.fallbacks);

      const altAuditModel = auditCfg.fallbacks[auditCfg.fallbacks.length - 1];
      const customAudit = buildRoleModelCascade('audit_press', altAuditModel);
      expect(customAudit.primary).toBe(altAuditModel);
      expect(customAudit.fallbacks).toEqual(
        [auditCfg.primary, ...auditCfg.fallbacks].filter((m) => m !== altAuditModel)
      );

      // Alias hérité résolu automatiquement en surcharge
      const prosperoCfg = getRoleModelConfig('prospero_draft');
      const resolvedLegacyNano = resolveModelAlias('gpt-5-nano');
      expect(resolvedLegacyNano).not.toBeNull();
      const aliasedProspero = buildRoleModelCascade('prospero_draft', 'gpt-5-nano');
      expect(aliasedProspero.primary).toBe(resolvedLegacyNano);
      expect(aliasedProspero.fallbacks).toEqual(
        [prosperoCfg.primary, ...prosperoCfg.fallbacks].filter((m) => m !== resolvedLegacyNano)
      );
    });

    it('bloque strictement toute escalade FinOps vers un modèle non batchSafe sur screen_batch et rob_batch', () => {
      const nonBatchModels = getAllowedModels().filter((m) => !isBatchSafeModel(m));
      const batchSafeModels = getBatchSafeModels();
      expect(nonBatchModels.length).toBeGreaterThanOrEqual(1);
      expect(batchSafeModels.length).toBeGreaterThanOrEqual(2);

      for (const batchRole of ['screen_batch', 'rob_batch'] as const) {
        const cfg = getRoleModelConfig(batchRole);

        // Toute surcharge coûteuse (non batchSafe) est rejetée -> reste sur primary batchSafe
        for (const expensiveModel of nonBatchModels) {
          const blocked = buildRoleModelCascade(batchRole, expensiveModel);
          expect(blocked.primary).toBe(cfg.primary);
          expect(blocked.fallbacks).toEqual(cfg.fallbacks);
          expect(blocked.cascade).not.toContain(expensiveModel);
          expect(blocked.cascade.every((m) => isBatchSafeModel(m))).toBe(true);
        }

        // Surcharge batchSafe alternative autorisée -> placée en primary devant le primary par défaut
        const altBatchSafe = batchSafeModels.find((m) => m !== cfg.primary)!;
        const allowedBatchOverride = buildRoleModelCascade(batchRole, altBatchSafe);
        expect(allowedBatchOverride.primary).toBe(altBatchSafe);
        expect(allowedBatchOverride.fallbacks).toEqual(
          [cfg.primary, ...cfg.fallbacks].filter((m) => m !== altBatchSafe)
        );
      }
    });
  });

  describe('3. Politique stricte de classification des erreurs OpenAI (openAiClient.ts)', () => {
    it('classifie précisément isModelUnavailableOrDeprecatedError et isQuotaExhaustedError', () => {
      expect(isModelUnavailableOrDeprecatedError(404, '', 'Not Found')).toBe(true);
      expect(
        isModelUnavailableOrDeprecatedError(400, 'model_not_found', 'The model does not exist')
      ).toBe(true);
      expect(
        isModelUnavailableOrDeprecatedError(400, 'invalid_request_error', 'This model has been deprecated')
      ).toBe(true);
      expect(
        isModelUnavailableOrDeprecatedError(400, 'invalid_request_error', 'Invalid JSON schema property')
      ).toBe(false);
      expect(isModelUnavailableOrDeprecatedError(401, 'invalid_api_key', 'Incorrect API key')).toBe(false);

      expect(isQuotaExhaustedError(429, 'insufficient_quota', 'You exceeded your current quota')).toBe(true);
      expect(isQuotaExhaustedError(429, 'rate_limit_exceeded', 'Rate limit reached for RPM')).toBe(false);
    });

    it('échoue immédiatement (fail-fast, 0 retry, 0 bascule) sur HTTP 400 non lié au modèle', async () => {
      const primaryModel = getDefaultReasoningModel();
      const fallbacks = getBatchSafeModels();
      const requestedModels: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
          requestedModels.push(String(body.model || ''));
          return makeJsonResponse(400, {
            error: {
              code: 'context_length_exceeded',
              message: 'Maximum context length exceeded for this request.'
            }
          });
        })
      );

      await expect(
        callOpenAiStructured({
          apiKey: 'sk-test-400-failfast',
          model: primaryModel,
          fallbackModels: fallbacks,
          prompt: 'Oversized prompt',
          jsonSchema: PROBE_SCHEMA
        })
      ).rejects.toBeInstanceOf(OpenAiFatalRequestError);

      expect(requestedModels).toEqual([primaryModel]);
    });

    it('échoue immédiatement (fail-fast, 0 retry, 0 bascule) sur HTTP 429 insufficient_quota', async () => {
      const batchCfg = getRoleModelConfig('screen_batch');
      const requestedModels: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
          requestedModels.push(String(body.model || ''));
          return makeJsonResponse(429, {
            error: {
              code: 'insufficient_quota',
              message: 'You exceeded your current quota, please check your plan and billing details.'
            }
          });
        })
      );

      await expect(
        callOpenAiStructured({
          apiKey: 'sk-test-quota-failfast',
          model: batchCfg.primary,
          fallbackModels: batchCfg.fallbacks,
          prompt: 'Ping',
          jsonSchema: PROBE_SCHEMA
        })
      ).rejects.toThrow(/insufficient_quota/i);

      expect(requestedModels).toEqual([batchCfg.primary]);
    });

    it('échoue immédiatement (OpenAiAuthError, 0 bascule) sur HTTP 401 et 403', async () => {
      const primaryModel = getDefaultReasoningModel();
      const fallbackModel = getDefaultFastModel();
      for (const status of [401, 403]) {
        const requestedModels: string[] = [];
        vi.stubGlobal(
          'fetch',
          vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
            requestedModels.push(String(body.model || ''));
            return makeJsonResponse(status, {
              error: { code: 'invalid_api_key', message: `Auth error ${status}` }
            });
          })
        );

        await expect(
          callOpenAiStructured({
            apiKey: 'sk-test-auth-failfast',
            model: primaryModel,
            fallbackModels: [fallbackModel],
            prompt: 'Ping',
            jsonSchema: PROBE_SCHEMA
          })
        ).rejects.toBeInstanceOf(OpenAiAuthError);

        expect(requestedModels).toEqual([primaryModel]);
      }
    });

    it('maintient la bascule cascade sur HTTP 429 rate-limit temporaire (hors quota épuisé)', async () => {
      const primaryModel = getDefaultReasoningModel();
      const fallbackModel = getDefaultFastModel();
      const requestedModels: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
          const model = String(body.model || '');
          requestedModels.push(model);
          if (model === primaryModel) {
            return makeJsonResponse(429, {
              error: { code: 'rate_limit_exceeded', message: 'Rate limit reached for requests per min.' }
            });
          }
          return makeJsonResponse(200, {
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
            usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }
          });
        })
      );

      const res = await callOpenAiStructured<{ ok: boolean }>({
        apiKey: 'sk-test-429-ratelimit',
        model: primaryModel,
        fallbackModels: [fallbackModel],
        prompt: 'Ping',
        jsonSchema: PROBE_SCHEMA
      });

      expect(res.data).toEqual({ ok: true });
      expect(res.modelUsed).toBe(fallbackModel);
      expect(requestedModels).toEqual([primaryModel, fallbackModel]);
    });

    it('bascule sur 404 model_not_found et sur 400 modèle déprécié en recalculant les paramètres propres au modèle de secours', async () => {
      const primaryModel = getDefaultReasoningModel();
      const firstFallback = getDefaultFastModel();
      const secondFallback = getBatchSafeModels().find((m) => m !== firstFallback) ?? firstFallback;
      const capturedCalls: Array<{ model: string; effort?: unknown; hasTemp: boolean }> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
          const model = String(body.model || '');
          capturedCalls.push({
            model,
            effort: body.reasoning_effort,
            hasTemp: Object.prototype.hasOwnProperty.call(body, 'temperature')
          });

          if (model === primaryModel) {
            return makeJsonResponse(404, {
              error: { code: 'model_not_found', message: `The model \`${primaryModel}\` does not exist.` }
            });
          }
          if (model === firstFallback) {
            return makeJsonResponse(400, {
              error: { code: 'invalid_request_error', message: `The model \`${firstFallback}\` has been deprecated.` }
            });
          }
          return makeJsonResponse(200, {
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
            usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 }
          });
        })
      );

      const res = await callOpenAiStructured<{ ok: boolean }>({
        apiKey: 'sk-test-404-fallback',
        model: primaryModel,
        fallbackModels: [firstFallback, secondFallback],
        reasoningEffort: 'minimal',
        prompt: 'Ping fallback',
        jsonSchema: PROBE_SCHEMA
      });

      expect(res.data).toEqual({ ok: true });
      expect(res.modelUsed).toBe(secondFallback);
      expect(capturedCalls).toEqual([
        { model: primaryModel, effort: getModelCapabilities(primaryModel)?.minimalEffortToken ?? 'none', hasTemp: false },
        { model: firstFallback, effort: getModelCapabilities(firstFallback)?.minimalEffortToken ?? 'none', hasTemp: false },
        { model: secondFallback, effort: getModelCapabilities(secondFallback)?.minimalEffortToken ?? 'none', hasTemp: false }
      ]);
    });
  });
});
