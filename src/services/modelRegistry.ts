/**
 * Registre centralisé des modèles OpenAI — Source unique de vérité (`src/config/models.json`).
 *
 * Exporte des accesseurs purs typés pour les capacités par modèle, la migration des alias dépréciés
 * et le routage par rôle métier avec garde-fou FinOps strict (`batchSafe`) sur les rôles batch.
 */

import rawModelsConfig from '../config/models.json';

export type OpenAiReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
export type OpenAiModelTier = 'fast' | 'batch' | 'reasoning';
export type OpenAiModelRole =
  | 'extract_pico'
  | 'normalize_pico'
  | 'audit_press'
  | 'patch_ast'
  | 'screen_batch'
  | 'rob_batch'
  | 'rob_fulltext'
  | 'extract_study_data'
  | 'prospero_draft';

export type OpenAiAllowedModel = keyof typeof rawModelsConfig.models;

export interface OpenAiModelCapabilities {
  readonly supportsTemperature: boolean;
  readonly supportedEfforts: readonly OpenAiReasoningEffort[];
  readonly minimalEffortToken: 'minimal' | 'none';
  readonly isReasoningFamily: boolean;
  readonly batchSafe: boolean;
}

export interface OpenAiLegacyAliasPrefixRule {
  readonly prefix: string;
  readonly target: OpenAiAllowedModel;
}

export interface OpenAiRoleModelConfig {
  readonly tier: OpenAiModelTier;
  readonly primary: OpenAiAllowedModel;
  readonly fallbacks: readonly OpenAiAllowedModel[];
  readonly reasoningEffort: OpenAiReasoningEffort;
  readonly maxCompletionTokens: number;
  readonly timeoutMs: number;
}

export interface OpenAiModelsRegistrySchema {
  readonly schemaVersion: number;
  readonly defaults: {
    readonly fast: OpenAiAllowedModel;
    readonly reasoning: OpenAiAllowedModel;
  };
  readonly models: Readonly<Record<OpenAiAllowedModel, OpenAiModelCapabilities>>;
  readonly legacyAliases: {
    readonly exact: Readonly<Record<string, OpenAiAllowedModel>>;
    readonly prefixes: readonly OpenAiLegacyAliasPrefixRule[];
  };
  readonly roles: Readonly<Record<OpenAiModelRole, OpenAiRoleModelConfig>>;
}

export interface RoleModelCascadeResolution {
  readonly primary: OpenAiAllowedModel;
  readonly fallbacks: readonly OpenAiAllowedModel[];
  readonly cascade: readonly OpenAiAllowedModel[];
}

const REGISTRY: OpenAiModelsRegistrySchema = rawModelsConfig as unknown as OpenAiModelsRegistrySchema;

const ALLOWED_MODELS: readonly OpenAiAllowedModel[] = Object.keys(
  REGISTRY.models
) as OpenAiAllowedModel[];

const ALLOWED_MODEL_SET = new Set<string>(ALLOWED_MODELS);

const DEFAULT_GPT6_REASONING_CAPABILITIES: OpenAiModelCapabilities = {
  supportsTemperature: false,
  supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
  minimalEffortToken: 'none',
  isReasoningFamily: true,
  batchSafe: false
};

const REASONING_FAMILY_FALLBACK_REGEX = /^(?:gpt-[56](?:$|[.-])|o[134](?:$|-))/;

export function getModelsRegistrySnapshot(): OpenAiModelsRegistrySchema {
  return REGISTRY;
}

export function getAllowedModels(): readonly OpenAiAllowedModel[] {
  return ALLOWED_MODELS;
}

export function getDefaultFastModel(): OpenAiAllowedModel {
  return REGISTRY.defaults.fast;
}

export function getDefaultReasoningModel(): OpenAiAllowedModel {
  return REGISTRY.defaults.reasoning;
}

export function getLegacyModelAliases(): Readonly<Record<string, OpenAiAllowedModel>> {
  return REGISTRY.legacyAliases.exact;
}

export function getModelCapabilitiesMap(): Readonly<Record<OpenAiAllowedModel, OpenAiModelCapabilities>> {
  return REGISTRY.models;
}

export function isAllowedOpenAiModel(model: string | undefined): model is OpenAiAllowedModel {
  if (!model) return false;
  return ALLOWED_MODEL_SET.has(model.trim());
}

export function isReasoningFamilyModel(model: string): boolean {
  const trimmed = (model || '').trim();
  if (!trimmed) return false;
  if (ALLOWED_MODEL_SET.has(trimmed)) {
    return REGISTRY.models[trimmed as OpenAiAllowedModel].isReasoningFamily;
  }
  return REASONING_FAMILY_FALLBACK_REGEX.test(trimmed.toLowerCase());
}

export function getModelCapabilities(model: string): OpenAiModelCapabilities | undefined {
  const trimmed = (model || '').trim();
  if (!trimmed) return undefined;
  if (ALLOWED_MODEL_SET.has(trimmed)) {
    return REGISTRY.models[trimmed as OpenAiAllowedModel];
  }
  if (isReasoningFamilyModel(trimmed)) {
    return DEFAULT_GPT6_REASONING_CAPABILITIES;
  }
  return undefined;
}

export function isBatchSafeModel(model: string | undefined): boolean {
  const trimmed = (model || '').trim();
  if (!trimmed || !ALLOWED_MODEL_SET.has(trimmed)) {
    return false;
  }
  return REGISTRY.models[trimmed as OpenAiAllowedModel].batchSafe === true;
}

export function getBatchSafeModels(): readonly OpenAiAllowedModel[] {
  return ALLOWED_MODELS.filter((m) => REGISTRY.models[m].batchSafe);
}

export function resolveModelAlias(model: string | undefined): OpenAiAllowedModel | null {
  const cleaned = (model || '').trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned in REGISTRY.legacyAliases.exact) {
    return REGISTRY.legacyAliases.exact[cleaned];
  }
  for (const rule of REGISTRY.legacyAliases.prefixes) {
    if (cleaned.startsWith(rule.prefix.toLowerCase())) {
      return rule.target;
    }
  }
  return null;
}

export function getRoleModelConfig(role: OpenAiModelRole): OpenAiRoleModelConfig {
  return REGISTRY.roles[role];
}

/**
 * Construit la cascade `{ primary, fallbacks, cascade }` pour un rôle métier donné.
 *
 * Règle de surcharge utilisateur :
 * - Si `userOverrideModel` est renseigné et résout vers un modèle autorisé (direct ou via alias),
 *   il passe en `primary` devant les `fallbacks` du rôle.
 * - Garde-fou FinOps strict : sur tout rôle de tier `'batch'` (`screen_batch`, `rob_batch`),
 *   un override dont `batchSafe !== true` est rejeté au profit du `primary` du rôle, et les
 *   `fallbacks` sont filtrés sur `batchSafe === true`.
 */
export function buildRoleModelCascade(
  role: OpenAiModelRole,
  userOverrideModel?: string
): RoleModelCascadeResolution {
  const roleConfig = REGISTRY.roles[role];
  const isBatchRole = roleConfig.tier === 'batch';

  const trimmedOverride = (userOverrideModel || '').trim();
  const resolvedOverride: OpenAiAllowedModel | null = trimmedOverride
    ? ALLOWED_MODEL_SET.has(trimmedOverride)
      ? (trimmedOverride as OpenAiAllowedModel)
      : resolveModelAlias(trimmedOverride)
    : null;

  const canUseOverride =
    resolvedOverride !== null && (!isBatchRole || isBatchSafeModel(resolvedOverride));

  const primary: OpenAiAllowedModel = canUseOverride ? resolvedOverride : roleConfig.primary;

  const rawCandidates: readonly OpenAiAllowedModel[] = [
    roleConfig.primary,
    ...roleConfig.fallbacks
  ];

  const fallbacks: OpenAiAllowedModel[] = [];
  for (const candidate of rawCandidates) {
    if (candidate === primary) continue;
    if (isBatchRole && !isBatchSafeModel(candidate)) continue;
    if (!fallbacks.includes(candidate)) {
      fallbacks.push(candidate);
    }
  }

  return {
    primary,
    fallbacks,
    cascade: [primary, ...fallbacks]
  };
}
