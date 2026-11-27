/**
 * Service d'Intelligence Artificielle Cloud (OpenAI) pour MeSHcraft Studio
 *
 * Modèles autorisés :
 * - Tier 'fast' / 'batch' : gpt-4.1-mini (défaut) ou gpt-4o-mini (structuration PICO, normalisation, dépouillement, RoB 2)
 * - Tier 'reasoning' : gpt-4.1 (défaut) ou gpt-4o (audit PRESS 2015, affinage PICO)
 * - Optimisations : Structured Outputs (json_schema strict), compression des résumés, cache d'idempotence et lots isolés
 */

import {
  AuditObservationEntry,
  AuditObservationItem,
  CritiqueReport,
  StratifiedTitleSample,
  extractInnLikeTokens,
  normalizeAuditObservations,
  stripLeadingObservationEmojis
} from './rustEngineService';
import {
  CompiledAxisInventory,
  ConceptKind,
  PatchApplicationResult,
  QueryPatchOp,
  QueryPatchProposal,
  StructuredAxis,
  isValidEnglishSearchTerm
} from '../types/structuredQuery';
import {
  BibliographicSource,
  StudyIdentifiers,
  StudyRecordKind,
  formatPrimaryIdentifierLabel,
  getArticleKey
} from './studyRecordTypes';
import { clearHetopCredentials, resetHetopCircuitBreaker } from './hetopService';
import { setNcbiApiKey } from './pubmedApi';
import {
  OPENAI_ALLOWED_MODELS,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL,
  OpenAiAuthError,
  OpenAiParseError,
  type OpenAiUsage,
  type OpenAiJsonSchemaSpec,
  type OpenAiStructuredCallParams,
  type OpenAiStructuredResult,
  cleanApiKey,
  validateOpenAiModel,
  redactSecretPatterns,
  computeBackoffDelayMs,
  callOpenAiChatRaw,
  callOpenAiStructured,
  testOpenAiConnection
} from './openAiClient';

export {
  OPENAI_ALLOWED_MODELS,
  DEFAULT_FAST_MODEL,
  DEFAULT_REASONING_MODEL,
  cleanApiKey,
  validateOpenAiModel,
  redactSecretPatterns,
  computeBackoffDelayMs,
  callOpenAiStructured,
  testOpenAiConnection
};
export type {
  OpenAiUsage,
  OpenAiJsonSchemaSpec,
  OpenAiStructuredCallParams,
  OpenAiStructuredResult
};

export type AiProvider = 'openai';
export type AiTaskTier = 'reasoning' | 'batch' | 'fast';

export interface AiConfig {
  provider: 'openai';
  apiKey: string;
  fastModel: string;
  reasoningModel: string;
}

const DEFAULT_CONFIG: AiConfig = {
  provider: 'openai',
  apiKey: '',
  fastModel: DEFAULT_FAST_MODEL,
  reasoningModel: DEFAULT_REASONING_MODEL
};

const CONFIG_STORAGE_KEY = 'meshcraft_ai_config';
const BATCH_SAFE_FALLBACK_MODELS: readonly string[] = ['gpt-4.1-mini', 'gpt-4o-mini'];
const REASONING_FALLBACK_MODELS: readonly string[] = [
  'gpt-4.1',
  'gpt-4o',
  'gpt-4.1-mini',
  'gpt-4o-mini'
];

function getFallbackModelsForTier(taskTier: AiTaskTier, primaryModel: string): readonly string[] {
  if (taskTier === 'batch' || taskTier === 'fast') {
    return BATCH_SAFE_FALLBACK_MODELS.filter((m) => m !== primaryModel);
  }
  return REASONING_FALLBACK_MODELS.filter((m) => m !== primaryModel);
}

/**
 * Sélectionne automatiquement le modèle OpenAI optimal selon la criticité de la tâche :
 * - 'reasoning' (Audit PRESS, affinage PICO) -> config.reasoningModel (défaut gpt-4.1)
 * - 'fast' / 'batch' (Structuration PICO, normalisation, dépouillement, RoB 2) -> config.fastModel (défaut gpt-4.1-mini)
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

/**
 * Traduit toute erreur technique (réseau, timeout, HTTP 503/429, JSON) en un message utilisateur clair et professionnel,
 * sans jamais exposer de stacktrace brute ni de secret à l'écran (Constitution § 4.4).
 */
export function mapErrorToUserMessage(err: unknown): string {
  if (!err) return "Une erreur inattendue est survenue. Veuillez réessayer.";
  const raw = redactSecretPatterns(err instanceof Error ? err.message : String(err));
  const lower = raw.toLowerCase();

  if (lower.includes('503') || lower.includes('529') || lower.includes('overloaded') || lower.includes('high demand') || lower.includes('unavailable')) {
    return "Le serveur OpenAI est momentanément très sollicité (forte demande). Le basculement automatique sur le modèle de secours a été effectué ; veuillez réessayer dans quelques secondes.";
  }
  if (lower.includes('429') || lower.includes('quota') || lower.includes('rate limit') || lower.includes('resource has been exhausted') || lower.includes('insufficient_quota')) {
    return "Limite de requêtes ou de crédit atteinte sur votre compte OpenAI. Vérifiez votre solde prépayé ou patientez quelques secondes.";
  }
  if (lower.includes('api key') || lower.includes('incorrect api key') || lower.includes('401') || lower.includes('403') || lower.includes('non configurée') || lower.includes('clé api')) {
    return "Clé API OpenAI manquante ou invalide. Ouvrez les Paramètres IA (en haut à droite) pour configurer votre clé OpenAI.";
  }
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('aborted')) {
    return "Le serveur OpenAI a mis trop de temps à répondre (délai dépassé). Veuillez réessayer.";
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed')) {
    return "Connexion réseau interrompue ou serveur OpenAI injoignable. Vérifiez votre connexion Internet.";
  }
  return raw.replace(/^Error:\s*/i, '');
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

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function isExternalAbortError(err: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return true;
  return err instanceof DOMException && err.name === 'AbortError' && Boolean(externalSignal?.aborted);
}

export interface AiQueryOptions {
  readonly maxOutputTokens?: number;
  readonly jsonSchema?: OpenAiJsonSchemaSpec;
}

export class ScreeningJsonParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScreeningJsonParseError';
  }
}

/**
 * Wrapper OpenAI unifié avec routage par tâche ('reasoning' vs 'fast'/'batch'),
 * json_schema strict si fourni (sinon json_object), backoff + jitter, fallback et AbortSignal.
 */
export async function queryAiModel(
  prompt: string,
  systemPrompt?: string,
  taskTier: AiTaskTier = 'reasoning',
  abortSignal?: AbortSignal,
  options?: AiQueryOptions
): Promise<string | null> {
  if (abortSignal?.aborted) {
    throw createAbortError();
  }

  const config = getAiConfig();
  const cleanKey = cleanApiKey(config.apiKey);
  if (!cleanKey) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const primaryModel = resolveActiveModelForTask(config, taskTier);
  const fallbackModels = getFallbackModelsForTier(taskTier, primaryModel);
  const timeoutMs = taskTier === 'batch' ? 60000 : 35000;
  const maxCompletionTokens = options?.maxOutputTokens ?? (taskTier === 'batch' ? 8192 : 4096);

  try {
    if (options?.jsonSchema) {
      const result = await callOpenAiStructured<unknown>(
        {
          apiKey: cleanKey,
          model: primaryModel,
          fallbackModels,
          systemPrompt,
          prompt,
          jsonSchema: options.jsonSchema,
          maxCompletionTokens,
          timeoutMs,
          abortSignal
        },
        (raw) => extractJsonFromLlmResponse(raw)
      );
      return result.rawText || null;
    }

    const rawResult = await callOpenAiChatRaw({
      apiKey: cleanKey,
      model: primaryModel,
      fallbackModels,
      systemPrompt,
      prompt,
      maxCompletionTokens,
      timeoutMs,
      abortSignal
    });
    return rawResult.rawText || null;
  } catch (err: unknown) {
    if (err instanceof OpenAiAuthError) {
      throw new Error(mapErrorToUserMessage(err));
    }
    if (isExternalAbortError(err, abortSignal)) {
      throw createAbortError();
    }
    if (err instanceof OpenAiParseError) {
      return err.rawText || null;
    }
    throw new Error(mapErrorToUserMessage(err));
  }
}

function recoverTruncatedJsonArray(text: string): unknown[] | null {
  const arrStart = text.indexOf('[');
  if (arrStart === -1) return null;

  const recovered: unknown[] = [];
  let inString = false;
  let escaped = false;
  let braceDepth = 0;
  let objStart = -1;

  for (let i = arrStart + 1; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (braceDepth === 0) {
        objStart = i;
      }
      braceDepth++;
      continue;
    }

    if (ch === '}' && braceDepth > 0) {
      braceDepth--;
      if (braceDepth === 0 && objStart !== -1) {
        const candidateObj = text.slice(objStart, i + 1);
        try {
          const parsedObj: unknown = JSON.parse(candidateObj);
          if (parsedObj && typeof parsedObj === 'object' && !Array.isArray(parsedObj)) {
            recovered.push(parsedObj);
          }
        } catch {
          // Ignorer un objet malformé sans jamais deviner ou fermer un objet incomplet
        }
        objStart = -1;
      }
    }
  }

  return recovered.length > 0 ? recovered : null;
}

/**
 * Extraction robuste de JSON depuis une réponse de LLM
 */
export function extractJsonFromLlmResponse<T = unknown>(rawText: string): T | null {
  if (!rawText || !rawText.trim()) return null;
  const trimmed = rawText.trim();

  // 1. Essai direct (si pur JSON)
  try {
    return JSON.parse(trimmed) as T;
  } catch {}

  // 2. Extraction prioritaire du contenu strict à l'intérieur des blocs ```json ... ``` ou ``` ... ```
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (const match of trimmed.matchAll(fenceRegex)) {
    const inner = (match[1] || '').trim();
    if (!inner) continue;
    try {
      return JSON.parse(inner) as T;
    } catch {}
    if (inner.includes('[')) {
      const recoveredInner = recoverTruncatedJsonArray(inner);
      if (recoveredInner) {
        return recoveredInner as unknown as T;
      }
    }
  }

  // 3. Extraction par délimiteurs de crochets [ ... ] ou d'accolades { ... }
  const startBracket = trimmed.indexOf('[');
  const endBracket = trimmed.lastIndexOf(']');
  const startBrace = trimmed.indexOf('{');
  const endBrace = trimmed.lastIndexOf('}');

  if (startBracket !== -1 && endBracket > startBracket && (startBrace === -1 || startBracket < startBrace)) {
    const candidate = trimmed.slice(startBracket, endBracket + 1);
    try {
      return JSON.parse(candidate) as T;
    } catch {}
  }

  if (startBrace !== -1 && endBrace > startBrace) {
    const candidate = trimmed.slice(startBrace, endBrace + 1);
    try {
      return JSON.parse(candidate) as T;
    } catch {}
  }

  if (startBracket !== -1 && endBracket > startBracket) {
    const candidate = trimmed.slice(startBracket, endBracket + 1);
    try {
      return JSON.parse(candidate) as T;
    } catch {}
  }

  // 4. Récupération sûre des objets complets d'un tableau JSON tronqué (max_tokens)
  if (startBracket !== -1) {
    const recovered = recoverTruncatedJsonArray(trimmed);
    if (recovered) {
      return recovered as unknown as T;
    }
  }

  return null;
}

/**
 * Rôles sémantiques universels d'un axe PICO/PECO pour le compilateur booléen PRISMA-S
 */
export type PicoAxisRole =
  | 'drug_inn_list'
  | 'iatrogenic_generic'
  | 'induced_syndrome'
  | 'clinical_condition'
  | 'passive_comparator'
  | 'demographic_unrestricted';

export interface NormalizedAtomicConcept {
  readonly conceptFr: string;
  readonly conceptEn: string;
  readonly broaderMeshRoot?: string;
  readonly kind?: ConceptKind;
  readonly lockedByUser?: boolean;
  readonly synonymsTiab: readonly string[];
}

export type NormalizedPicoConceptsMap = Partial<
  Record<'p' | 'i' | 'c' | 'o' | 'not', readonly NormalizedAtomicConcept[]>
>;

export interface AxisSemanticQualification {
  readonly axisRole: PicoAxisRole;
  readonly impliedSubheadings: readonly string[];
  readonly coreClinicalConcept: string;
  readonly englishCoreTerms: readonly string[];
  readonly atomicConcepts?: readonly NormalizedAtomicConcept[];
}

export interface PicoSemanticQualifications {
  readonly p?: AxisSemanticQualification;
  readonly i?: AxisSemanticQualification;
  readonly c?: AxisSemanticQualification;
  readonly o?: AxisSemanticQualification;
  readonly not?: AxisSemanticQualification;
  readonly recommendedActivePico?: {
    readonly p: boolean;
    readonly i: boolean;
    readonly c: boolean;
    readonly o: boolean;
    readonly not: boolean;
  };
}

export interface ClinicalPicoExtractionResult {
  approach?: 'pico' | 'peco';
  p: string;
  i: string;
  c: string;
  o: string;
  not: string;
  qualifications?: PicoSemanticQualifications;
  source?: 'openai' | 'rules';
  modelUsed?: string;
  confidence?: number;
  reasoning?: string;
}

const ALLOWED_NLM_SUBHEADINGS = new Set<string>([
  'chemically induced',
  'adverse effects',
  'poisoning',
  'toxicity',
  'drug therapy',
  'therapy',
  'diet therapy',
  'diagnosis',
  'diagnostic imaging',
  'prevention and control',
  'epidemiology',
  'mortality',
  'etiology',
  'complications',
  'surgery',
  'therapeutic use',
  'pharmacology',
  'administration and dosage'
]);

const VALID_CONCEPT_KINDS: readonly ConceptKind[] = [
  'condition',
  'demographic',
  'drug_class',
  'drug_inn',
  'procedure',
  'outcome'
];

function isValidEnglishConceptLabel(term: string): boolean {
  const clean = term.trim();
  if (isValidEnglishSearchTerm(clean)) return true;
  // Autorise les intitulés NLM inversés contenant une unique virgule (ex. "Diabetes Mellitus, Type 2")
  if (/^[^,[\]"*]+,\s*[^,[\]"*]+$/.test(clean)) {
    return isValidEnglishSearchTerm(clean.replace(/,/g, ' ').replace(/\s+/g, ' ').trim());
  }
  return false;
}

const ATOMIC_CONCEPT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    conceptFr: { type: 'string' },
    conceptEn: { type: 'string' },
    broaderMeshRoot: { type: ['string', 'null'] },
    kind: { type: 'string', enum: [...VALID_CONCEPT_KINDS] },
    synonymsTiab: { type: 'array', items: { type: 'string' } }
  },
  required: ['conceptFr', 'conceptEn', 'broaderMeshRoot', 'kind', 'synonymsTiab']
};

function buildAxisQualificationSchema(allowedRoles: readonly string[]): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      axisRole: { type: 'string', enum: [...allowedRoles] },
      impliedSubheadings: { type: 'array', items: { type: 'string' } },
      coreClinicalConcept: { type: 'string' },
      englishCoreTerms: { type: 'array', items: { type: 'string' } },
      atomicConcepts: { type: 'array', items: ATOMIC_CONCEPT_JSON_SCHEMA }
    },
    required: [
      'axisRole',
      'impliedSubheadings',
      'coreClinicalConcept',
      'englishCoreTerms',
      'atomicConcepts'
    ]
  };
}

const PICO_EXTRACTION_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'clinical_pico_extraction',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      approach: { type: 'string', enum: ['pico', 'peco'] },
      p: { type: 'string' },
      i: { type: 'string' },
      c: { type: 'string' },
      o: { type: 'string' },
      not: { type: 'string' },
      qualifications: {
        type: 'object',
        additionalProperties: false,
        properties: {
          p: buildAxisQualificationSchema(['clinical_condition', 'demographic_unrestricted']),
          i: buildAxisQualificationSchema(['drug_inn_list', 'iatrogenic_generic', 'clinical_condition']),
          c: buildAxisQualificationSchema(['passive_comparator', 'clinical_condition']),
          o: buildAxisQualificationSchema(['induced_syndrome', 'clinical_condition']),
          not: buildAxisQualificationSchema(['clinical_condition']),
          recommendedActivePico: {
            type: 'object',
            additionalProperties: false,
            properties: {
              p: { type: 'boolean' },
              i: { type: 'boolean' },
              c: { type: 'boolean' },
              o: { type: 'boolean' },
              not: { type: 'boolean' }
            },
            required: ['p', 'i', 'c', 'o', 'not']
          }
        },
        required: ['p', 'i', 'c', 'o', 'not', 'recommendedActivePico']
      },
      confidence: { type: 'number' },
      reasoning: { type: 'string' }
    },
    required: ['approach', 'p', 'i', 'c', 'o', 'not', 'qualifications', 'confidence', 'reasoning']
  }
};

const PICO_NORMALIZE_CONCEPTS_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'pico_normalized_concepts',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      p: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA },
      i: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA },
      c: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA },
      o: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA },
      not: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA }
    },
    required: ['p', 'i', 'c', 'o', 'not']
  }
};

const AUDIT_CRITIQUE_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'press_audit_critique',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      score: { type: ['number', 'null'] },
      observations: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            severity: { type: 'string', enum: ['ok', 'info', 'warning'] },
            text: { type: 'string' }
          },
          required: ['severity', 'text']
        }
      },
      recommendations: { type: 'array', items: { type: 'string' } }
    },
    required: ['score', 'observations', 'recommendations']
  }
};

export const QUERY_PATCH_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'query_patch_proposal',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      rationaleFr: { type: 'string' },
      operations: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            op: {
              type: 'string',
              enum: [
                'add_group',
                'add_synonyms',
                'update_broader_root',
                'set_axis_operator',
                'remove_group'
              ]
            },
            axis: {
              type: ['string', 'null'],
              enum: ['P', 'I', 'C', 'O', 'NOT', null]
            },
            groupId: { type: ['string', 'null'] },
            labelFr: { type: ['string', 'null'] },
            conceptEn: { type: ['string', 'null'] },
            broaderMeshRoot: { type: ['string', 'null'] },
            kind: {
              type: ['string', 'null'],
              enum: [
                'condition',
                'demographic',
                'drug_class',
                'drug_inn',
                'procedure',
                'outcome',
                null
              ]
            },
            freeTermsEn: {
              type: ['array', 'null'],
              items: { type: 'string' }
            },
            operator: {
              type: ['string', 'null'],
              enum: ['AND', 'OR', null]
            },
            reason: { type: ['string', 'null'] }
          },
          required: [
            'op',
            'axis',
            'groupId',
            'labelFr',
            'conceptEn',
            'broaderMeshRoot',
            'kind',
            'freeTermsEn',
            'operator',
            'reason'
          ]
        }
      }
    },
    required: ['rationaleFr', 'operations']
  }
};

const REFINE_PICO_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'pico_audit_refinement',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      refinedPico: {
        type: 'object',
        additionalProperties: false,
        properties: {
          p: { type: 'string' },
          i: { type: 'string' },
          c: { type: 'string' },
          o: { type: 'string' },
          not: { type: 'string' }
        },
        required: ['p', 'i', 'c', 'o', 'not']
      },
      activePico: {
        type: 'object',
        additionalProperties: false,
        properties: {
          p: { type: 'boolean' },
          i: { type: 'boolean' },
          c: { type: 'boolean' },
          o: { type: 'boolean' },
          not: { type: 'boolean' }
        },
        required: ['p', 'i', 'c', 'o', 'not']
      },
      atomicConcepts: {
        type: 'object',
        additionalProperties: false,
        properties: {
          p: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA },
          i: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA },
          c: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA },
          o: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA },
          not: { type: ['array', 'null'], items: ATOMIC_CONCEPT_JSON_SCHEMA }
        },
        required: ['p', 'i', 'c', 'o', 'not']
      },
      englishCoreTerms: {
        type: 'object',
        additionalProperties: false,
        properties: {
          p: { type: ['array', 'null'], items: { type: 'string' } },
          i: { type: ['array', 'null'], items: { type: 'string' } },
          c: { type: ['array', 'null'], items: { type: 'string' } },
          o: { type: ['array', 'null'], items: { type: 'string' } },
          not: { type: ['array', 'null'], items: { type: 'string' } }
        },
        required: ['p', 'i', 'c', 'o', 'not']
      },
      strategy: { type: 'string', enum: ['sensitive', 'balanced', 'specific'] },
      explanation: { type: 'string' }
    },
    required: [
      'refinedPico',
      'activePico',
      'atomicConcepts',
      'englishCoreTerms',
      'strategy',
      'explanation'
    ]
  }
};

/**
 * Purge stricte de tout terme d'iatrogénie / pharmacovigilance égaré dans l'Axe O (Outcome).
 * L'Axe O ne doit contenir QUE le phénotype ou la maladie clinique cible.
 */
export function stripIatrogenicTermsFromOutcome(rawOutcome: string): string {
  if (!rawOutcome) return '';
  const clauses = rawOutcome
    .split(/[,;]/)
    .map((c) => c.trim())
    .filter(
      (c) =>
        c.length > 0 &&
        !/^(?:pharmacovigilance|iatrog[ée]n(?:ie|ique)s?|effets?\s+ind[ée]sirables?(?:\s+m[ée]dicamenteux)?|drug[\s-]+related\s+side\s+effects?(?:\s+and\s+adverse\s+reactions?)?|adverse\s+drug\s+reactions?)$/i.test(
          c
        )
    );
  return clauses.join(', ').trim();
}

/**
 * Détecte de façon déterministe si un texte correspond à un comparateur passif non discriminant
 */
export function isPassiveComparatorConcept(rawText: string): boolean {
  const clean = (rawText || '').trim();
  if (!clean) return true;
  return /\b(?:absence\s+d['’]\s*(?:exposition|intervention|restriction|traitement)|sans\s+(?:exposition|intervention|traitement)|non[\s-]+expos[ée]s?|no\s+exposure|unexposed|alimentation\s+habituelle|r[ée]gime\s+habituel|soins?\s+(?:habituels?|courants?|standards?)|prise\s+en\s+charge\s+(?:habituelle|standard)|traitement\s+(?:habituel|standard)|apprentissage\s+traditionnel|traditional\s+learning|usual\s+care|standard\s+care|placebo|groupe\s+(?:t[ée]moin|contr[ôo]le)|control\s+group|aucun\s+traitement|no\s+treatment|abstention|watchful\s+waiting)\b/i.test(
    clean
  );
}

/**
 * Détecte de façon déterministe si un texte de Population correspond à une démographie générale
 * non restreinte à une pathologie spécifique
 */
export function isUnrestrictedDemographicConcept(rawText: string): boolean {
  const clean = (rawText || '').trim();
  if (!clean) return true;
  return /^(?:adultes?(?:\s+(?:de\s+)?(?:18\s+ans\s+(?:et|ou)\s+plus|[≥>=]+\s*18\s+ans))?(?:\s+en\s+soins?\s+primaires?|\s+en\s+m[ée]decine\s+g[ée]n[ée]rale|\s+ambulatoires?|\s+tout\s+pays)?|population\s+g[ée]n[ée]rale(?:\s+adulte)?|patients?(?:\s+adultes?)?(?:\s+en\s+soins?\s+primaires?|\s+en\s+m[ée]decine\s+g[ée]n[ée]rale|\s+expos[ée]s?|\s+trait[ée]s?)?|sujets?\s+adultes?|tout\s+[âa]ge|humains?)$/i.test(
    clean
  );
}

/**
 * Inférence morphosyntaxique déterministe de la qualification d'un axe PICO/PECO
 */
export function inferDeterministicAxisQualification(
  axisType: 'P' | 'I' | 'C' | 'O' | 'NOT',
  rawText: string
): AxisSemanticQualification {
  const baseText = axisType === 'O' ? stripIatrogenicTermsFromOutcome(rawText) : rawText;
  const clean = (baseText || '').trim();
  if (!clean) {
    return {
      axisRole: axisType === 'C' ? 'passive_comparator' : 'clinical_condition',
      impliedSubheadings: [],
      coreClinicalConcept: '',
      englishCoreTerms: []
    };
  }

  if (axisType === 'C' && isPassiveComparatorConcept(clean)) {
    return {
      axisRole: 'passive_comparator',
      impliedSubheadings: [],
      coreClinicalConcept: '',
      englishCoreTerms: []
    };
  }

  if (axisType === 'P' && isUnrestrictedDemographicConcept(clean)) {
    return {
      axisRole: 'demographic_unrestricted',
      impliedSubheadings: [],
      coreClinicalConcept: '',
      englishCoreTerms: []
    };
  }

  const isGenericIatrogenicAxis =
    axisType === 'I' &&
    (/\b(?:pharmacovigilance|iatrog[ée]n(?:ie|ique)s?|effets?\s+ind[ée]sirables?\s+m[ée]dicamenteux|exposition\s+m[ée]dicamenteuse|m[ée]dicaments?\s+(?:commercialis[ée]s?|[àa]\s+usage\s+th[ée]rapeutique|prescrits?(?:\s+en\s+soins?\s+primaires?)?)|drug[\s-]+related\s+side\s+effects?|adverse\s+drug\s+reactions?)\b/i.test(clean) ||
      /^(?:les?\s+|des?\s+|tous\s+les\s+)?m[ée]dicaments?$/i.test(clean)) &&
    clean.split(/[,;]/).length <= 4;

  if (isGenericIatrogenicAxis) {
    return {
      axisRole: 'iatrogenic_generic',
      impliedSubheadings: ['adverse effects'],
      coreClinicalConcept: 'Effets indésirables médicamenteux, Pharmacovigilance',
      englishCoreTerms: ['Drug-Related Side Effects and Adverse Reactions', 'Pharmacovigilance']
    };
  }

  const commaParts = clean
    .split(/[,;]|\s+(?:ou|or)\s+/i)
    .map(p => p.trim())
    .filter(Boolean);

  const looksLikeMoleculeToken = (token: string): boolean => {
    const t = token.replace(/^["']+|["']+$/g, '').trim();
    if (/^(?:acide\s+[a-zàâäéèêëîïôöùûü]{4,20}|[a-z]{4,20}\s+acid)$/i.test(t)) return true;
    return /^[a-zàâäéèêëîïôöùûü]{5,25}$/i.test(t) && !/\b(?:adultes?|patients?|syndrome|maladie|troubles?|poids|surpoids|ob[ée]sit[ée]|mortalit[ée]|survie)\b/i.test(t);
  };

  if (
    axisType === 'I' &&
    commaParts.length >= 2 &&
    commaParts.filter(looksLikeMoleculeToken).length >= Math.ceil(commaParts.length * 0.7)
  ) {
    return {
      axisRole: 'drug_inn_list',
      impliedSubheadings: [],
      coreClinicalConcept: clean,
      englishCoreTerms: commaParts
    };
  }

  const causalChemicallyInducedPattern =
    /\b(?:induits?\s+chimiquement|chimiquement\s+induits?|induits?\s+par\s+(?:les?\s+|des?\s+|un\s+)?m[ée]dicaments?|d['’]origine\s+m[ée]dicamenteuse|m[ée]dicamenteux|m[ée]dicamenteuses|iatrog[èe]nes?|secondaires?\s+(?:[àa]\s+la\s+prise\s+de\s+m[ée]dicaments?|aux\s+m[ée]dicaments?)|chemically\s+induced|drug[\s-]+induced|medication[\s-]+induced)\b/i;

  if (causalChemicallyInducedPattern.test(clean)) {
    const clauses = clean
      .split(/[,;]/)
      .map(c => c.trim())
      .filter(c => !/^(?:effets?\s+ind[ée]sirables?(?:\s+m[ée]dicamenteux)?|pharmacovigilance|iatrog[ée]nie)$/i.test(c));

    const strippedClauses = (clauses.length > 0 ? clauses : [clean])
      .map(c =>
        c
          .replace(/\b(?:induits?\s+chimiquement|chimiquement\s+induits?|induits?\s+par\s+(?:les?\s+|des?\s+|un\s+)?m[ée]dicaments?|d['’]origine\s+m[ée]dicamenteuse|m[ée]dicamenteux|m[ée]dicamenteuses|iatrog[èe]nes?|chemically\s+induced|drug[\s-]+induced|medication[\s-]+induced)\b/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .filter(Boolean);

    const coreConcept = strippedClauses.join(', ') || clean;

    return {
      axisRole: 'induced_syndrome',
      impliedSubheadings: ['chemically induced'],
      coreClinicalConcept: coreConcept,
      englishCoreTerms: []
    };
  }

  return {
    axisRole: 'clinical_condition',
    impliedSubheadings: [],
    coreClinicalConcept: clean,
    englishCoreTerms: []
  };
}

function sanitizeAxisQualification(
  rawQual: unknown,
  axisType: 'P' | 'I' | 'C' | 'O' | 'NOT',
  fallbackConceptText: string
): AxisSemanticQualification {
  const deterministic = inferDeterministicAxisQualification(axisType, fallbackConceptText);
  if (!rawQual || typeof rawQual !== 'object') {
    return deterministic;
  }

  const candidate = rawQual as Record<string, unknown>;
  const validRoles: readonly PicoAxisRole[] = [
    'drug_inn_list',
    'iatrogenic_generic',
    'induced_syndrome',
    'clinical_condition',
    'passive_comparator',
    'demographic_unrestricted'
  ];

  const rawRole = String(candidate.axisRole || '').trim() as PicoAxisRole;
  const axisRole: PicoAxisRole =
    deterministic.axisRole === 'passive_comparator' ||
    deterministic.axisRole === 'demographic_unrestricted'
      ? deterministic.axisRole
      : rawRole === 'passive_comparator'
        ? deterministic.axisRole
        : validRoles.includes(rawRole)
          ? rawRole
          : deterministic.axisRole;

  if (axisRole === 'passive_comparator' || axisRole === 'demographic_unrestricted') {
    return {
      axisRole,
      impliedSubheadings: [],
      coreClinicalConcept: '',
      englishCoreTerms: []
    };
  }

  const rawSubheadings = Array.isArray(candidate.impliedSubheadings)
    ? candidate.impliedSubheadings
        .map((s) =>
          String(s || '')
            .toLowerCase()
            .replace(/\s*&\s*/g, ' and ')
            .replace(/\s+/g, ' ')
            .trim()
        )
        .filter((s) => ALLOWED_NLM_SUBHEADINGS.has(s))
    : [];

  const impliedSubheadings = Array.from(
    new Set([...rawSubheadings, ...deterministic.impliedSubheadings])
  );

  const rawCore =
    typeof candidate.coreClinicalConcept === 'string' &&
    candidate.coreClinicalConcept.trim().length > 1
      ? sanitizePicoConcept(candidate.coreClinicalConcept.replace(/\([^)]*\)/g, ' ').trim())
      : deterministic.coreClinicalConcept;

  const coreClinicalConcept =
    axisType === 'O'
      ? stripIatrogenicTermsFromOutcome(rawCore)
      : axisRole === 'iatrogenic_generic' && /^(?:les?\s+|des?\s+|tous\s+les\s+)?m[ée]dicaments?$/i.test(rawCore)
        ? deterministic.coreClinicalConcept
        : rawCore;

  const rawAtomics = sanitizeAtomicConceptList(candidate.atomicConcepts);
  const atomicConcepts = rawAtomics.filter(
    (c) =>
      !(
        axisType === 'O' &&
        /\b(?:pharmacovigilance|iatrogen|adverse\s+drug\s+reactions?|side\s+effects?)\b/i.test(c.conceptEn)
      ) &&
      !(
        axisType === 'I' &&
        /^(?:pharmaceutical\s+preparations?|surgical\s+instruments?|drugs?)$/i.test(c.conceptEn)
      )
  );

  const filteredEnglishTerms = Array.isArray(candidate.englishCoreTerms)
    ? candidate.englishCoreTerms
        .map((t) => String(t || '').trim())
        .filter(
          (t) =>
            t.length > 1 &&
            isValidEnglishConceptLabel(t) &&
            !(
              axisType === 'O' &&
              /\b(?:pharmacovigilance|iatrogen|side\s+effects?|adverse\s+reactions?)\b/i.test(t)
            ) &&
            !(
              axisType === 'I' &&
              /^(?:pharmaceutical\s+preparations?|surgical\s+instruments?|drugs?)$/i.test(t)
            )
        )
    : [];

  const englishCoreTerms =
    filteredEnglishTerms.length > 0
      ? filteredEnglishTerms
      : atomicConcepts.length > 0
        ? atomicConcepts.map((c) => c.conceptEn)
        : deterministic.englishCoreTerms;

  return {
    axisRole,
    impliedSubheadings,
    coreClinicalConcept: coreClinicalConcept || fallbackConceptText,
    englishCoreTerms,
    ...(atomicConcepts.length > 0 ? { atomicConcepts } : {})
  };
}

/**
 * AGENT 1 : Extraction Clinique PICO/PECO & Qualification Morpho-Sémantique via OpenAI Structured Outputs
 */
export async function aiExtractClinicalPico(rawText: string): Promise<ClinicalPicoExtractionResult> {
  const config = getAiConfig();
  const activeKey = cleanApiKey(config.apiKey);
  if (!activeKey) {
    throw new Error(
      "Aucune clé API OpenAI n'est configurée. Veuillez renseigner votre clé OpenAI dans les Paramètres pour structurer votre question clinique."
    );
  }

  const primaryModel = resolveActiveModelForTask(config, 'fast');
  const system = `Tu es un médecin méthodologiste expert du thésaurus NLM MeSH et de PRISMA-S.
Extrais les axes PICO/PECO d'une question clinique en concepts atomiques concis dans la langue d'origine (sans balises [Mesh]/[tiab] ni traductions anglaises entre parenthèses, mais en préservant les noms de molécules/DCI cités entre parenthèses par l'utilisateur, avec sigles développés en toutes lettres).
Règles strictes :
- Détermine "approach": "peco" (exposition/étiologie/risque observationnel) ou "pico" (intervention thérapeutique/préventive/diagnostique).
- Sépare strictement l'intervention/exposition (I/E) du critère de jugement clinique (O) : O ne contient que les événements, pathologies ou critères cliniques évalués.
- Pour une pathologie ou un syndrome induit par une substance, mets axisRole "induced_syndrome" et impliedSubheadings ["chemically induced"] dans O, avec le noyau nosologique pur dans coreClinicalConcept.
- Axe d'exclusion (NOT) : laisse OBLIGATOIREMENT not: "" et recommendedActivePico.not: false si la question clinique ne formule aucune exclusion explicite (ex. "exclure...", "hors...", "sauf..."). N'invente jamais d'exclusion implicite.
- Mets recommendedActivePico.c=false uniquement pour un comparateur passif (placebo, soins courants, absence d'exposition) et c=true pour tout comparateur actif nommé. Mets p=false uniquement si la population est purement démographique sans pathologie.
- Pour chaque axe actif, fournis 2 à 5 "englishCoreTerms" exclusivement en anglais et les "atomicConcepts" normalisés ({ conceptFr court 1-4 mots pour HeTOP, conceptEn strictement en anglais canonique pour NCBI Entrez, broaderMeshRoot en anglais ou null, kind, synonymsTiab strictement en anglais sans français ni accents }).
- Renseigne OBLIGATOIREMENT "kind" sur chaque concept atomique :
  * "condition" : pathologie ou comorbidité distincte (un objet séparé par pathologie)
  * "demographic" : critère démographique ou d'âge explicite (ex. tranche d'âge -> conceptEn "Aged")
  * "drug_class" : classe pharmacologique ou thérapeutique
  * "drug_inn" : substance active / DCI individuelle nommée (conceptEn en anglais canonique)
  * "procedure" : acte, dispositif médical ou intervention non médicamenteuse
  * "outcome" : critère de jugement clinique distinct
Réponds EXCLUSIVEMENT en JSON conforme au schéma.`;

  const prompt = `Extrais la structure PICO/PECO de la question clinique suivante :
"""
${rawText}
"""`;

  let structuredResult: OpenAiStructuredResult<Record<string, unknown>>;
  try {
    structuredResult = await callOpenAiStructured<Record<string, unknown>>(
      {
        apiKey: activeKey,
        model: primaryModel,
        fallbackModels: getFallbackModelsForTier('fast', primaryModel),
        systemPrompt: system,
        prompt,
        jsonSchema: PICO_EXTRACTION_JSON_SCHEMA,
        maxCompletionTokens: 4096,
        timeoutMs: 35000
      },
      (raw) => extractJsonFromLlmResponse<Record<string, unknown>>(raw)
    );
  } catch (err: unknown) {
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Error("Le modèle IA a renvoyé une réponse vide lors de la structuration PICO/PECO.");
      }
      throw new Error(
        "La réponse du modèle IA n'a pas pu être interprétée comme une structure JSON PICO/PECO valide. Veuillez réessayer."
      );
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  const parsed = structuredResult.data;
  if (!parsed || (!parsed.p && !parsed.i && !parsed.o)) {
    throw new Error(
      "La réponse du modèle IA n'a pas pu être interprétée comme une structure JSON PICO/PECO valide. Veuillez réessayer."
    );
  }

  const stripParensFromExtractedPico = (val: string) =>
    sanitizePicoConcept((val || '').replace(/\s+/g, ' ').trim());

  const approach: 'pico' | 'peco' | undefined =
    typeof parsed.approach === 'string' && parsed.approach.toLowerCase() === 'peco'
      ? 'peco'
      : typeof parsed.approach === 'string' && parsed.approach.toLowerCase() === 'pico'
        ? 'pico'
        : undefined;

  const pClean = stripParensFromExtractedPico(String(parsed.p || ''));
  let iClean = stripParensFromExtractedPico(String(parsed.i || ''));
  const cClean = stripParensFromExtractedPico(String(parsed.c || ''));
  const rawOClean = stripParensFromExtractedPico(String(parsed.o || ''));
  const oClean = stripIatrogenicTermsFromOutcome(rawOClean);
  const notClean = stripParensFromExtractedPico(String(parsed.not || ''));

  if (!iClean && /\b(?:pharmacovigilance|iatrog[ée]n(?:ie|ique)|effets?\s+ind[ée]sirables?)\b/i.test(rawOClean)) {
    iClean = 'Effets indésirables médicamenteux, Pharmacovigilance';
  }

  const rawQuals =
    parsed.qualifications && typeof parsed.qualifications === 'object'
      ? (parsed.qualifications as Record<string, unknown>)
      : {};

  const pQual = sanitizeAxisQualification(rawQuals.p, 'P', pClean);
  const iQual = sanitizeAxisQualification(rawQuals.i, 'I', iClean);
  const cQual = sanitizeAxisQualification(rawQuals.c, 'C', cClean);
  const oQual = sanitizeAxisQualification(rawQuals.o, 'O', oClean);
  const notQual = sanitizeAxisQualification(rawQuals.not, 'NOT', notClean);

  const rawRecActive =
    rawQuals.recommendedActivePico && typeof rawQuals.recommendedActivePico === 'object'
      ? (rawQuals.recommendedActivePico as Record<string, unknown>)
      : null;

  const recommendedActivePico = {
    p:
      pQual.axisRole === 'demographic_unrestricted'
        ? false
        : rawRecActive && typeof rawRecActive.p === 'boolean'
          ? rawRecActive.p
          : Boolean(pClean),
    i: Boolean(iClean),
    c: Boolean(cClean) && !isPassiveComparatorConcept(cClean),
    o: Boolean(oClean),
    not: Boolean(notClean)
  };

  return {
    ...(approach ? { approach } : {}),
    p: pClean,
    i: iClean,
    c: cClean,
    o: oClean,
    not: notClean,
    qualifications: {
      p: pQual,
      i: iQual,
      c: cQual,
      o: oQual,
      not: notQual,
      recommendedActivePico
    },
    source: 'openai',
    modelUsed: structuredResult.modelUsed,
    confidence: typeof parsed.confidence === 'number' ? Math.min(100, Math.max(50, parsed.confidence)) : 95,
    reasoning:
      typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
        ? parsed.reasoning.trim()
        : 'Structuration PICO/PECO générée par IA'
  };
}

const AUDIT_AGENT_SYSTEM_PROMPT = `Tu es un méthodologiste senior en recherche documentaire biomédicale, expert des référentiels PRISMA 2020, PRISMA-S, de la grille PRESS 2015 et du Cochrane Handbook.
Tes évaluations et recommandations doivent respecter SANS EXCEPTION les critères méthodologiques suivants :

1. COMPARATEUR PASSIF & DÉMOGRAPHIE OUVERTE (Cochrane Handbook, Chap. 4) :
   - Il est FORMELLEMENT INTERDIT de reprocher à une équation l'absence de l'axe Comparateur (C) lorsqu'il s'agit d'un comparateur passif ("Absence d'exposition", "Placebo", "Soins courants", "Alimentation habituelle").
   - Il est FORMELLEMENT INTERDIT de reprocher l'absence de restriction démographique ou géographique ("Adult"[Mesh], contexte de soins, pays) : ces critères d'éligibilité se vérifient lors du dépouillement (screening) et jamais par un opérateur AND restrictif.

2. PRÉSERVATION DES NOTICES RÉCENTES & FILTRE ANIMAL NON DESTRUCTIF (Cochrane Handbook) :
   - Ne recommande JAMAIS d'ajouter 'AND "Humans"[Mesh]' ou 'AND "Adult"[Mesh]', car cela supprime les articles récents In-Process / Publisher non encore indexés par la NLM. Si une exclusion animale est nécessaire, seule la formule Cochrane 'NOT ("Animals"[Mesh] NOT "Humans"[Mesh])' ou le tri au dépouillement est autorisé.

3. SÉPARATION ONTOLOGIQUE PAR TREE NUMBER NLM (Axe I ≠ Axe O) :
   - L'Axe O (Outcome/Pathologie) ne doit contenir QUE des descripteurs de maladies, syndromes ou critères cliniques (Tree Numbers C, F03 ou N06/E01 selon le critère).
   - L'Axe I/E (Intervention/Exposition) ne doit contenir QUE des substances, classes thérapeutiques, dispositifs ou interventions/expositions (Tree Numbers D, E, N).
   - Signale immédiatement toute incohérence ontologique manifeste entre les descripteurs émis et le rôle de leur axe.

4. HIÉRARCHIE DES SOUS-DESCRIPTEURS & TRONCATURES DÉRIVATIONNELLES (PRESS 2015) :
   - Lorsqu'un descripteur qualifié est utilisé ("Descriptor/subheading"[Mesh]), le descripteur parent nu ("Descriptor"[Mesh]) NE DOIT PAS apparaître en OR dans le même bloc ($D \\lor D/q \\equiv D$).
   - Les troncatures doivent rester spécifiques au concept clinique (sans tronquer un radical trop large ou éponyme générateur de bruit).
   - Toute troncature < 5 caractères ou placée entre guillemets ("terme*"[tiab]) est invalide selon les recommandations PRESS 2015.

5. PRÉCAUTION SUR L'OPÉRATEUR D'EXCLUSION 'NOT' (Cochrane Handbook) :
   - Ne recommande JAMAIS d'exclure par 'NOT' des traitements alternatifs ou des formes cliniques voisines susceptibles d'apparaître dans des études comparatives mixtes pertinentes.

6. RÉDACTION SOBRE, ACADÉMIQUE ET CALIBRATION STRICTE DES SÉVÉRITÉS :
   - Rédige toutes tes observations et recommandations dans un style scientifique sobre, neutre et académique, en t'appuyant exclusivement sur les référentiels méthodologiques reconnus (Cochrane Handbook, grille PRESS 2015, PRISMA-S, PRISMA 2020).
   - Ne mentionne JAMAIS de nom d'application logicielle, de fichier interne, ni de règles ou numéros de lois internes.
   - N'insère JAMAIS d'emojis (✅, ⚠️, 🔴, ❌, 💡) dans le champ "text" des observations ni dans "recommendations" : exprime la criticité uniquement via "severity" ("ok" | "info" | "warning").
   - INTERDICTION D'HALLUCINER DES DÉFAUTS DÉJÀ GARANTIS PAR LE MOTEUR : Ne commente JAMAIS la longueur des troncatures (le moteur garantit >= 5 caractères), ni l'équilibre des parenthèses ou guillemets. L'association "[Mesh]" OR "[tiab]" est une exigence méthodologique PRESS 2015 / PRISMA-S pour capter les notices récentes non indexées : ne la qualifie JAMAIS de redondance.
   - Calibration stricte des 3 niveaux de sévérité :
     * "ok" : critère méthodologique validé.
     * "info" : toute remarque de dépouillement / vigilance au screening ou suggestion facultative.
     * "warning" : UNIQUEMENT un défaut objectif et corrigible dans l'équation (concept clinique majeur ou DCI explicite manquant, bruit massif sur une troncature ambiguë, opérateur NOT destructif sur études mixtes, formule chimique IUPAC brute en [tiab]).

7. INTERDICTION STRICTE D'HALLUCINER DES DESCRIPTEURS [Mesh] (Conformité NLM / HeTOP) :
   - Ne cite et ne recommande JAMAIS une chaîne '...'[Mesh] ou "..."[Mesh] comme descripteur NLM existant à ajouter si elle ne figure PAS dans la liste des descripteurs MeSH validés fournis dans le contexte, ou si le terme figure dans les échecs de résolution (0 résultat NLM).
   - Si un axe actif ne possède aucun descripteur MeSH validé, diagnostique une probable sur-spécification du concept et recommande d'élargir vers la racine conceptuelle parente à faire résoudre via NLM, sans jamais fabriquer de balise [Mesh] non vérifiée.
   - INTERDICTION ABSOLUE de répéter une recommandation portant sur un terme déjà signalé comme introuvable dans NLM (0 résultat NLM).

8. CONTRAT DE SORTIE :
   - Réponds EXCLUSIVEMENT en JSON valide conforme au schéma attendu.`;

export interface PreviousAuditContext {
  readonly iteration: number;
  readonly previousWarnings: readonly string[];
  readonly changesSummary?: string;
}

export interface AxisMeshResolutionSummary {
  readonly axis: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly validatedDescriptors: readonly string[];
  readonly unresolvedTerms: readonly string[];
}

const ADD_SUGGESTION_VERB_RE =
  /\b(ajouter|ajoutez|ajout\s+d['e]|inclure|incluez|inclusion\s+d['e]|manquant[es]?|absent[es]?|add|adding|consider\s+adding|include|including|missing)\b/i;

const ADD_GENERIC_STOPWORDS = new Set<string>([
  'terme',
  'termes',
  'synonyme',
  'synonymes',
  'descripteur',
  'descripteurs',
  'troncature',
  'troncatures',
  'balise',
  'balises',
  'requete',
  'equation',
  'pubmed',
  'mesh',
  'tiab',
  'pour',
  'dans',
  'avec',
  'sans',
  'comme',
  'autres',
  'autre',
  'aussi',
  'egalement',
  'plus',
  'term',
  'terms',
  'synonym',
  'synonyms',
  'descriptor',
  'descriptors',
  'truncation',
  'query',
  'axis',
  'axes',
  'from',
  'with',
  'into',
  'also',
  'such'
]);

function normalizeAuditTerm(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, '')
    .replace(/["'«»`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function extractAddCandidatesFromText(text: string): string[] {
  const rawCandidates: string[] = [];
  const patterns: RegExp[] = [
    /"([^"\n]{2,80})"/g,
    /`([^`\n]{2,80})`/g,
    /«([^»\n]{2,80})»/g,
    /(?:^|[\s(])'([^'\n]{3,80})'(?=[\s.,;:)!?]|$)/g,
    /([A-Za-z0-9_*-]{2,60})\s*\[(?:Mesh|mh|nm|TiAb|tiab|tw)(?::[^\]]+)?\]/gi,
    /\b([A-Za-z0-9-]{4,}\*)/g
  ];

  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const candidate = (match[1] ?? '').trim();
      if (candidate.length >= 2) {
        rawCandidates.push(candidate);
      }
    }
  }

  if (rawCandidates.length === 0) {
    const afterVerbMatch =
      /(?:ajouter|ajoutez|ajout\s+d['e]|inclure|incluez|inclusion\s+d['e]|manquant[es]?|absent[es]?|add|adding|consider\s+adding|include|including|missing)\s+([^.;!\n]+)/i.exec(
        text
      );
    if (afterVerbMatch) {
      const words = afterVerbMatch[1].match(/\b[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9-]{3,}\b/g) ?? [];
      for (const word of words) {
        const folded = word
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (!ADD_GENERIC_STOPWORDS.has(folded)) {
          rawCandidates.push(word);
        }
      }
    }
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const candidate of rawCandidates) {
    const norm = normalizeAuditTerm(candidate);
    if (norm.length >= 2 && !seen.has(norm)) {
      seen.add(norm);
      unique.push(norm);
    }
  }
  return unique;
}

/**
 * Réconcilie les observations et recommandations d'audit avec les termes réellement émis
 * dans l'équation PubMed et l'inventaire compilé, afin d'éliminer les suggestions d'ajout redondantes.
 */
export function reconcileAuditWithQuery(
  audit: { observations: AuditObservationEntry[]; recommendations: string[] },
  pubmedQuery: string,
  compiledInventory?: readonly CompiledAxisInventory[]
): { observations: AuditObservationEntry[]; recommendations: string[] } {
  const coveredTerms = new Set<string>();
  const coveredStems = new Set<string>();

  const registerCoveredTerm = (raw: string): void => {
    const norm = normalizeAuditTerm(raw);
    if (!norm) return;
    coveredTerms.add(norm);
    if (norm.includes('/')) {
      const rootPart = norm.split('/')[0]?.trim();
      if (rootPart) coveredTerms.add(rootPart);
    }
    if (norm.endsWith('*')) {
      const stem = norm.slice(0, -1).trim();
      if (stem.length >= 5) {
        coveredStems.add(stem);
      }
      if (stem) {
        coveredTerms.add(stem);
      }
    }
  };

  let quotedMatch: RegExpExecArray | null;
  const quotedRe = /"([^"]+)"/g;
  while ((quotedMatch = quotedRe.exec(pubmedQuery)) !== null) {
    registerCoveredTerm(quotedMatch[1]);
  }

  let taggedMatch: RegExpExecArray | null;
  const taggedRe = /([A-Za-z0-9_*/-]+)\s*\[[^\]]+\]/g;
  while ((taggedMatch = taggedRe.exec(pubmedQuery)) !== null) {
    registerCoveredTerm(taggedMatch[1]);
  }

  let truncMatch: RegExpExecArray | null;
  const truncRe = /\b([A-Za-z0-9-]{5,}\*)/g;
  while ((truncMatch = truncRe.exec(pubmedQuery)) !== null) {
    registerCoveredTerm(truncMatch[1]);
  }

  for (const token of pubmedQuery.split(/[\s()[\]"]+/)) {
    if (token.length >= 3 && !/^(?:AND|OR|NOT)$/i.test(token)) {
      registerCoveredTerm(token);
    }
  }

  for (const axisEntry of compiledInventory ?? []) {
    for (const term of axisEntry.meshTermsEmitted) registerCoveredTerm(term);
    for (const term of axisEntry.scrTermsEmitted) registerCoveredTerm(term);
    for (const term of axisEntry.twTermsEmitted) registerCoveredTerm(term);
    for (const term of axisEntry.tiabTermsEmitted) registerCoveredTerm(term);
    for (const term of axisEntry.truncationsEmitted) registerCoveredTerm(term);
  }

  const isCandidateCovered = (candidateNorm: string): boolean => {
    if (!candidateNorm) return false;
    if (candidateNorm.endsWith('*')) {
      const stem = candidateNorm.slice(0, -1).trim();
      if (coveredTerms.has(candidateNorm) || coveredTerms.has(stem) || coveredStems.has(stem)) {
        return true;
      }
      if (stem.length >= 5) {
        for (const existing of coveredTerms) {
          if (existing.startsWith(stem)) return true;
        }
      }
      return false;
    }

    if (coveredTerms.has(candidateNorm)) {
      return true;
    }
    for (const stem of coveredStems) {
      if (stem.length >= 5 && candidateNorm.startsWith(stem)) {
        return true;
      }
    }
    return false;
  };

  const STRUCTURAL_ADVICE_PROTECT_RE =
    /\b(?:filtre[sr]?|filters?|essais?|ecr|rct|randomi[sz]\w*|revues?\s+syst[ée]matiques?|systematic\s+reviews?|m[ée]ta[\s-]?analy\w*|meta[\s-]?analy\w*|publication\s+type|humans|animals|cohortes?|sensibilit[ée]|sp[ée]cificit[ée]|sensitivity|specificity|dates?|p[ée]riode|period|ann[ée]es?|years?|temporel\w*|last\s+\d+\s+years|op[ée]rateurs?|operators?|exclusions?|parenth[èe]ses?|parenthes\w*|sous[\s-]rubriques?|subheadings?|qualifiers?|noexp|explode)\b|\[(?:pt|dp)\]/i;
  const BOOLEAN_OPERATOR_PROTECT_RE = /\b(?:AND|OR|NOT)\b/;

  const shouldDropRedundantAddText = (text: string): boolean => {
    if (!ADD_SUGGESTION_VERB_RE.test(text)) {
      return false;
    }
    if (STRUCTURAL_ADVICE_PROTECT_RE.test(text) || BOOLEAN_OPERATOR_PROTECT_RE.test(text)) {
      return false;
    }
    const candidates = extractAddCandidatesFromText(text);
    if (candidates.length === 0) {
      return false;
    }
    return candidates.every(isCandidateCovered);
  };

  const filteredObservations = audit.observations.filter((obs) => {
    if (typeof obs === 'string') {
      return !shouldDropRedundantAddText(obs);
    }
    if (obs.severity === 'warning') {
      return !shouldDropRedundantAddText(obs.text);
    }
    return true;
  });

  const filteredRecommendations = audit.recommendations.filter(
    (rec) => !shouldDropRedundantAddText(rec)
  );

  return {
    observations: filteredObservations,
    recommendations: filteredRecommendations
  };
}

/**
 * AGENT D'AUDIT MÉTHODOLOGIQUE : Évaluation qualitative selon PRESS 2015, PRISMA-S et Cochrane Handbook
 */
export async function aiAuditAndCritiqueQuery(
  pico: { p: string; i: string; c: string; o: string; not?: string },
  pubmedQuery: string,
  mappedDescriptors: string[],
  articleCount: number,
  sampleArticleTitles: string[],
  previousAudit?: PreviousAuditContext,
  stratifiedTitles?: StratifiedTitleSample,
  meshResolutionByAxis?: readonly AxisMeshResolutionSummary[],
  compiledInventory?: readonly CompiledAxisInventory[],
  deterministicPressAlerts?: readonly string[]
): Promise<(CritiqueReport & { observations: AuditObservationItem[] }) | null> {
  const hasStratified =
    Boolean(stratifiedTitles) &&
    ((stratifiedTitles?.top.length ?? 0) > 0 ||
      (stratifiedTitles?.middle.length ?? 0) > 0 ||
      (stratifiedTitles?.tail.length ?? 0) > 0);

  const formattedSampleSection = hasStratified && stratifiedTitles
    ? [
        `ÉCHANTILLON STRATIFIÉ BEST MATCH (Tête / Milieu / Queue — 30 titres max) :`,
        `[Strate Tête — cœur le plus pertinent (${stratifiedTitles.top.length} titres)]`,
        ...stratifiedTitles.top.map((t, idx) => `  ${idx + 1}. ${t}`),
        ...(stratifiedTitles.middle.length > 0
          ? [
              `[Strate Milieu — milieu du classement (${stratifiedTitles.middle.length} titres)]`,
              ...stratifiedTitles.middle.map((t, idx) => `  ${idx + 1}. ${t}`)
            ]
          : []),
        ...(stratifiedTitles.tail.length > 0
          ? [
              `[Strate Queue — fin de classement (${stratifiedTitles.tail.length} titres)]`,
              ...stratifiedTitles.tail.map((t, idx) => `  ${idx + 1}. ${t}`)
            ]
          : []),
        `Règle d'interprétation des strates : une hétérogénéité résiduelle uniquement dans la strate Queue est normale pour une requête sensible (vigilance de screening) et relève impérativement de "info", jamais de "warning", dès lors que les strates Tête et Milieu sont cohérentes avec le PICO.`
      ].join('\n')
    : `ÉCHANTILLON DES TITRES REMONTÉS :\n${sampleArticleTitles.slice(0, 10).map((t, idx) => `${idx + 1}. ${t}`).join('\n')}`;

  const deltaSection =
    previousAudit && previousAudit.iteration >= 2
      ? `
MODE AUDIT DELTA (ITÉRATION ${previousAudit.iteration}) :
Un audit précédent (V1) a déjà été effectué.
${
  previousAudit.changesSummary
    ? `Modifications appliquées entre V1 et V2 :\n${previousAudit.changesSummary}\n`
    : ''
}${
  previousAudit.previousWarnings.length > 0
    ? `Warnings signalés en V1 :\n${previousAudit.previousWarnings.map((w, i) => `${i + 1}. ${w}`).join('\n')}\n`
    : 'Aucun warning critique signalé en V1.\n'
}RÈGLE STRICTE EN MODE DELTA :
- Vérifie en priorité si les warnings de V1 ont été corrigés.
- Ne signale en "warning" QUE d'éventuels warnings de V1 non résolus ou une régression réelle introduite par V2 (ex. perte d'un concept ou DCI présent en V1, chute brutale de sensibilité).
- INTERDICTION D'INVENTER DE NOUVEAUX WARNINGS COSMÉTIQUES sur des éléments déjà présents et valides en V1 (les remarques générales de dépouillement doivent impérativement être classées en "info").
`
      : '';

  const meshResolutionSection =
    meshResolutionByAxis && meshResolutionByAxis.length > 0
      ? [
          `ÉTAT DE LA RÉSOLUTION OFFICIELLE HeTOP / NCBI MeSH PAR AXE :`,
          ...meshResolutionByAxis.map((entry) => {
            const validList =
              entry.validatedDescriptors.length > 0
                ? entry.validatedDescriptors.map((d) => `"${d}"`).join(', ')
                : 'AUCUN (axe en texte libre uniquement)';
            const failedList =
              entry.unresolvedTerms.length > 0
                ? entry.unresolvedTerms.map((t) => `"${t}"`).join(', ')
                : 'aucun';
            return `- Axe ${entry.axis} : MeSH validés = [${validList}] | Termes introuvables dans NLM (0 résultat) = [${failedList}]`;
          }),
          `Règle anti-hallucination : ne recommande JAMAIS un descripteur [Mesh] absent des MeSH validés ci-dessus ni un terme listé en 0 résultat NLM.`
        ].join('\n')
      : '';

  const compiledInventorySection =
    compiledInventory && compiledInventory.length > 0
      ? [
          `INVENTAIRE COMPILÉ EXACT PAR AXE (TERMES DÉJÀ ÉMIS DANS L'ÉQUATION) :`,
          ...compiledInventory.map((entry) => {
            const unresolved =
              meshResolutionByAxis?.find((m) => m.axis === entry.axis)?.unresolvedTerms ?? [];
            return [
              `- Axe ${entry.axis} :`,
              `  * meshTermsEmitted: [${entry.meshTermsEmitted.join(', ')}]`,
              `  * scrTermsEmitted: [${entry.scrTermsEmitted.join(', ')}]`,
              `  * twTermsEmitted: [${entry.twTermsEmitted.join(', ')}]`,
              `  * truncationsEmitted: [${entry.truncationsEmitted.join(', ')}]`,
              `  * tiabTermsEmitted: [${entry.tiabTermsEmitted.join(', ')}]`,
              `  * unresolvedTerms: [${unresolved.join(', ')}]`
            ].join('\n');
          }),
          `INTERDICTION FORMELLE : Ne recommande JAMAIS d'ajouter un terme, descripteur [Mesh], [nm], [tw], [tiab] ou troncature déjà émis dans l'inventaire compilé ci-dessus.`
        ].join('\n')
      : '';

  const deterministicPressSection =
    deterministicPressAlerts && deterministicPressAlerts.length > 0
      ? [
          `ALERTES DÉTERMINISTES PRESS ACTIVES (POINTS PRIORITAIRES À TRAITER DANS L'AUDIT) :`,
          ...deterministicPressAlerts.map((alert) => `- ${alert}`)
        ].join('\n')
      : '';

  const prompt = `Audite la stratégie de recherche PubMed ci-dessous selon la grille PRESS 2015, les recommandations PRISMA-S et le Cochrane Handbook.

CADRAGE CLINIQUE PICO/PECO :
- Population (P) : "${pico.p}"
- Intervention / Exposition (I/E) : "${pico.i}"
- Comparateur (C) : "${pico.c}"
- Critère de jugement (O) : "${pico.o}"
- Exclusion (NOT) : "${pico.not || 'Aucun'}"

ÉQUATION PUBMED ÉVALUÉE :
"""
${pubmedQuery}
"""

DESCRIPTEURS MeSH ACTIFS : [${mappedDescriptors.join(', ')}]
${meshResolutionSection ? `${meshResolutionSection}\n` : ''}${compiledInventorySection ? `${compiledInventorySection}\n` : ''}${deterministicPressSection ? `${deterministicPressSection}\n` : ''}VOLUMÉTRIE PUBMED : ${articleCount} notices
${formattedSampleSection}
${deltaSection}
GRILLE D'AUDIT QUALITATIF (PRESS 2015 / PRISMA-S / Cochrane Handbook) :
1. Cohérence ontologique (Tree Numbers NLM C/F03 sur O ; D/E/N sur I ; absence d'intrus sémantiques).
2. Hiérarchie des sous-descripteurs (/chemically induced, /adverse effects) sans redondance avec le descripteur parent nu.
3. Couverture exacte des substances actives en texte libre ([tw]/[tiab]) et absence de formules chimiques IUPAC brutes.
4. Pertinence clinique des titres remontés au regard du volume (${articleCount} articles) et des axes ACTIFS uniquement (ne jamais reprocher l'absence d'un axe vide ou désactivé).
5. Vérification qu'aucun filtre restrictif ("Humans"[Mesh], "Adult"[Mesh], comparateur passif en AND, ou NOT excessif) n'entrave la sensibilité de la recherche.

Note : Les contrôles techniques déterministes (longueur >= 5 car. des troncatures, équilibre syntaxique) sont déjà garantis. Concentre-toi exclusivement sur l'analyse qualitative clinique et méthodologique.`;

  const config = getAiConfig();
  const cleanKey = cleanApiKey(config.apiKey);
  if (!cleanKey) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const primaryModel = resolveActiveModelForTask(config, 'reasoning');
  let structuredResult: OpenAiStructuredResult<{
    score?: number | null;
    observations?: unknown[];
    recommendations?: unknown[];
  }>;

  try {
    structuredResult = await callOpenAiStructured(
      {
        apiKey: cleanKey,
        model: primaryModel,
        fallbackModels: getFallbackModelsForTier('reasoning', primaryModel),
        systemPrompt: AUDIT_AGENT_SYSTEM_PROMPT,
        prompt,
        jsonSchema: AUDIT_CRITIQUE_JSON_SCHEMA,
        maxCompletionTokens: 4096,
        timeoutMs: 35000
      },
      (raw) =>
        extractJsonFromLlmResponse<{
          score?: number | null;
          observations?: unknown[];
          recommendations?: unknown[];
        }>(raw)
    );
  } catch (err: unknown) {
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Error("Le modèle IA a renvoyé une réponse vide lors de l'audit méthodologique.");
      }
      throw new Error("La réponse de l'audit IA n'a pas pu être interprétée comme un JSON valide.");
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  const parsed = structuredResult.data;
  if (!parsed || !Array.isArray(parsed.observations)) {
    throw new Error("La réponse de l'audit IA n'a pas pu être interprétée comme un JSON valide.");
  }

  const normalizedObservations = normalizeAuditObservations(parsed.observations);
  const cleanRecommendations = Array.isArray(parsed.recommendations)
    ? parsed.recommendations
        .map((r) => stripLeadingObservationEmojis(String(r || '')))
        .filter((r) => r.length > 0)
    : [];

  const reconciled = reconcileAuditWithQuery(
    {
      observations: normalizedObservations,
      recommendations: cleanRecommendations
    },
    pubmedQuery,
    compiledInventory
  );

  const reconciledObservations: AuditObservationItem[] = reconciled.observations.map((obs) =>
    typeof obs === 'string' ? { severity: 'info', text: obs } : obs
  );

  return {
    score: typeof parsed.score === 'number' ? Math.min(100, Math.max(0, parsed.score)) : 0,
    observations: reconciledObservations,
    recommendations: reconciled.recommendations,
    source: 'openai',
    evaluatorModel: structuredResult.modelUsed
  };
}

const VALID_PATCH_AXES = new Set<'P' | 'I' | 'C' | 'O' | 'NOT'>(['P', 'I', 'C', 'O', 'NOT']);
const VALID_PATCH_CONCEPT_KINDS = new Set<ConceptKind>([
  'condition',
  'demographic',
  'drug_class',
  'drug_inn',
  'procedure',
  'outcome'
]);

function parseQueryPatchOperations(rawOps: unknown): QueryPatchOp[] {
  if (!Array.isArray(rawOps)) return [];
  const ops: QueryPatchOp[] = [];

  for (const item of rawOps) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const op = raw.op;

    if (op === 'add_group') {
      const axis = raw.axis;
      const labelFr = typeof raw.labelFr === 'string' ? raw.labelFr.trim() : '';
      const conceptEn = typeof raw.conceptEn === 'string' ? raw.conceptEn.trim() : '';
      const kind = raw.kind;
      const broaderMeshRoot =
        typeof raw.broaderMeshRoot === 'string' && raw.broaderMeshRoot.trim().length > 0
          ? raw.broaderMeshRoot.trim()
          : null;
      const freeTermsEn = Array.isArray(raw.freeTermsEn)
        ? raw.freeTermsEn
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter((t) => t.length > 0 && isValidEnglishSearchTerm(t))
        : [];

      if (
        typeof axis === 'string' &&
        VALID_PATCH_AXES.has(axis as 'P' | 'I' | 'C' | 'O' | 'NOT') &&
        labelFr.length > 0 &&
        conceptEn.length > 0 &&
        isValidEnglishSearchTerm(conceptEn) &&
        typeof kind === 'string' &&
        VALID_PATCH_CONCEPT_KINDS.has(kind as ConceptKind)
      ) {
        ops.push({
          op: 'add_group',
          axis: axis as 'P' | 'I' | 'C' | 'O' | 'NOT',
          labelFr,
          conceptEn,
          broaderMeshRoot,
          kind: kind as ConceptKind,
          freeTermsEn
        });
      }
      continue;
    }

    if (op === 'add_synonyms') {
      const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : '';
      const freeTermsEn = Array.isArray(raw.freeTermsEn)
        ? raw.freeTermsEn
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim())
            .filter((t) => t.length > 0 && isValidEnglishSearchTerm(t))
        : [];
      if (groupId.length > 0 && freeTermsEn.length > 0) {
        ops.push({
          op: 'add_synonyms',
          groupId,
          freeTermsEn
        });
      }
      continue;
    }

    if (op === 'update_broader_root') {
      const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : '';
      const broaderMeshRoot =
        typeof raw.broaderMeshRoot === 'string' ? raw.broaderMeshRoot.trim() : '';
      if (groupId.length > 0 && broaderMeshRoot.length > 0) {
        ops.push({
          op: 'update_broader_root',
          groupId,
          broaderMeshRoot
        });
      }
      continue;
    }

    if (op === 'set_axis_operator') {
      const axis = raw.axis;
      const operator = raw.operator;
      if (
        typeof axis === 'string' &&
        VALID_PATCH_AXES.has(axis as 'P' | 'I' | 'C' | 'O' | 'NOT') &&
        (operator === 'AND' || operator === 'OR')
      ) {
        ops.push({
          op: 'set_axis_operator',
          axis: axis as 'P' | 'I' | 'C' | 'O' | 'NOT',
          operator
        });
      }
      continue;
    }

    if (op === 'remove_group') {
      const groupId = typeof raw.groupId === 'string' ? raw.groupId.trim() : '';
      const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
      if (groupId.length > 0 && reason.length > 0) {
        ops.push({
          op: 'remove_group',
          groupId,
          reason
        });
      }
    }
  }

  return ops;
}

/**
 * AGENT DE PATCH ATOMIQUE : Propose des opérations atomiques typées sur l'AST structuré (PICO/PECO)
 * à partir d'un rapport d'audit PRESS 2015, sans réécrire ni perdre les groupes existants.
 */
export async function aiProposeQueryPatch(
  structuredAxes: readonly StructuredAxis[],
  auditReport: CritiqueReport,
  picoContext: { p: string; i: string; c: string; o: string; not?: string },
  activePico?: { p?: boolean; i?: boolean; c?: boolean; o?: boolean; not?: boolean },
  queryContext?: {
    readonly articleCount?: number;
    readonly pubmedQuery?: string;
  }
): Promise<QueryPatchProposal> {
  const formattedObservations = normalizeAuditObservations(auditReport.observations)
    .map((o) => `- [${o.severity.toUpperCase()}] ${o.text}`)
    .join('\n');

  const serializedAxes = structuredAxes
    .map((axis) => {
      const groupsDesc =
        axis.groups.length > 0
          ? axis.groups
              .map(
                (g) =>
                  `    - id="${g.id}" | labelFr="${g.labelFr}" | conceptEn="${g.conceptEn}" | kind="${g.kind}" | lockedByUser=${Boolean(g.lockedByUser)} | broaderMeshRoot=${g.broaderMeshRoot ? `"${g.broaderMeshRoot}"` : 'null'} | meshDescriptors=[${g.meshDescriptors.join(', ')}] | scrDescriptors=[${g.scrTerms.join(', ')}] | freeTermsEn=[${g.freeTermsEn.join(', ')}]`
              )
              .join('\n')
          : '    (aucun groupe)';
      return `- Axe ${axis.picoType} (actif=${axis.active}, operator="${axis.interGroupOperator}") :\n${groupsDesc}`;
    })
    .join('\n');

  const activeSummary = activePico
    ? `P=${activePico.p !== false}, I=${activePico.i !== false}, C=${Boolean(activePico.c)}, O=${activePico.o !== false}, NOT=${Boolean(activePico.not)}`
    : 'Déterminé par les axes structurés';

  const deterministicPressAlerts = (auditReport.pressBreakdown || [])
    .filter((item) => item.status === 'warning' || item.status === 'penalty')
    .map((item) => `- [${item.status.toUpperCase()}] ${item.label} : ${item.detail}`);
  const deterministicAlertsSection =
    deterministicPressAlerts.length > 0
      ? `\nALERTES DÉTERMINISTES PRESS ACTIVES (À TRAITER PRIORITAIREMENT SI UNE OPÉRATION ATOMIQUE PEUT LES CORRIGER) :\n${deterministicPressAlerts.join('\n')}\n`
      : '';

  const queryContextLines: string[] = [];
  if (typeof queryContext?.articleCount === 'number' && Number.isFinite(queryContext.articleCount)) {
    queryContextLines.push(`VOLUMÉTRIE PUBMED ACTUELLE : ${queryContext.articleCount} notice(s)`);
  }
  if (queryContext?.pubmedQuery && queryContext.pubmedQuery.trim().length > 0) {
    queryContextLines.push(`ÉQUATION PUBMED ACTUELLE :\n"""\n${queryContext.pubmedQuery.trim()}\n"""`);
  }
  const queryContextSection =
    queryContextLines.length > 0 ? `\n${queryContextLines.join('\n')}\n` : '';

  const prompt = `Propose un patch atomique ciblé sur les axes structurés ci-dessous pour corriger les défauts identifiés par l'audit PRESS 2015.

CADRAGE CLINIQUE PICO/PECO :
- P : "${picoContext.p}"
- I : "${picoContext.i}"
- C : "${picoContext.c}"
- O : "${picoContext.o}"
- NOT : "${picoContext.not || ''}"
- Axes actifs : ${activeSummary}
${queryContextSection}
AXES STRUCTURÉS ACTUELS (avec IDs stables) :
${serializedAxes}
${deterministicAlertsSection}
OBSERVATIONS DE L'AUDIT (${auditReport.score}/100) :
${formattedObservations || '(aucune)'}

RECOMMANDATIONS DE L'AUDIT :
${auditReport.recommendations.map((r) => `- ${r}`).join('\n') || '(aucune)'}

RÈGLES IMPÉRATIVES POUR LES OPÉRATIONS ATOMIQUES :
1. N'émets QUE des opérations nécessaires et ciblées ; renvoie \`operations: []\` si aucune modification structurelle n'est requise.
2. INTERDICTION STRICTE de supprimer (\`remove_group\`) un groupe ayant \`lockedByUser=true\` ou un groupe du comparateur actif \`C\`. En revanche, \`remove_group\` sur les groupes de l'axe \`NOT\` est autorisé et recommandé pour désactiver une exclusion signalée comme injustifiée ou trop restrictive par l'audit.
3. \`conceptEn\` et \`freeTermsEn\` doivent être STRICTEMENT en anglais biomédical (sans accents français, sans balises [Mesh]/[TiAb] ni guillemets/astérisques).
4. Ne fabrique jamais de descripteur [Mesh] : utilise \`broaderMeshRoot\` (racine anglaise) ou \`freeTermsEn\`.
5. Pour les champs non applicables à une opération, passe \`null\`.
6. Tiens compte de la volumétrie PubMed : si le volume est très bas (< 15 notices), ne resserre pas davantage l'équation ; si le volume est élevé (> 2 500 notices) alors que les axes et DCI verrouillés sont déjà précis, rappelle que les filtres méthodologiques et bornes temporelles relèvent des réglages UI (hors schéma AST) et renvoie \`operations: []\` avec un \`rationaleFr\` explicite plutôt que de tenter une suppression bloquée.`;

  const systemPrompt = `Tu es un médecin méthodologiste expert PRISMA-S / Cochrane Handbook générant des patches atomiques typés sur un AST de requête médicale.
Réponds exclusivement en JSON valide conforme au schéma strict.`;

  const config = getAiConfig();
  const cleanKey = cleanApiKey(config.apiKey);
  if (!cleanKey) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const primaryModel = resolveActiveModelForTask(config, 'reasoning');
  let structuredResult: OpenAiStructuredResult<{
    rationaleFr?: unknown;
    operations?: unknown;
  }>;

  try {
    structuredResult = await callOpenAiStructured(
      {
        apiKey: cleanKey,
        model: primaryModel,
        fallbackModels: getFallbackModelsForTier('reasoning', primaryModel),
        systemPrompt,
        prompt,
        jsonSchema: QUERY_PATCH_JSON_SCHEMA,
        maxCompletionTokens: 2048,
        timeoutMs: 35000
      },
      (raw) =>
        extractJsonFromLlmResponse<{
          rationaleFr?: unknown;
          operations?: unknown;
        }>(raw)
    );
  } catch (err: unknown) {
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Error('Le modèle IA a renvoyé une réponse vide lors de la génération du patch.');
      }
      throw new Error("Le patch JSON renvoyé par l'IA n'a pas pu être interprété.");
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  const parsed = structuredResult.data;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error("Le patch JSON renvoyé par l'IA n'a pas pu être interprété.");
  }

  const rationaleFr =
    typeof parsed.rationaleFr === 'string' && parsed.rationaleFr.trim().length > 0
      ? parsed.rationaleFr.trim()
      : 'Ajustement structurel ciblé selon les observations PRESS.';

  return {
    rationaleFr,
    operations: parseQueryPatchOperations(parsed.operations)
  };
}

export type PrismaExclusionCategory =
  | 'population'
  | 'intervention'
  | 'comparator'
  | 'outcome'
  | 'study_design'
  | 'preclinical'
  | 'other';

export const PRISMA_EXCLUSION_CATEGORY_KEYS: readonly PrismaExclusionCategory[] = [
  'population',
  'intervention',
  'comparator',
  'outcome',
  'study_design',
  'preclinical',
  'other'
];

export const PRISMA_EXCLUSION_LABELS_FR: Readonly<Record<PrismaExclusionCategory, string>> = {
  population: 'Population hors périmètre',
  intervention: 'Intervention / Exposition non conforme',
  comparator: 'Comparateur non conforme',
  outcome: 'Critère de jugement absent ou hors périmètre',
  study_design: 'Plan d\'étude exclu (revue narrative, éditorial, protocole, cas isolé)',
  preclinical: 'Modèle préclinique (animal ou in vitro)',
  other: 'Autre motif d\'exclusion'
};

/**
 * Résout une clé ou un motif d'exclusion brut vers l'une des 7 catégories PRISMA standardisées.
 */
export function resolvePrismaExclusionCategory(
  rawCategory?: string,
  rawReason?: string
): PrismaExclusionCategory {
  const catNorm = (rawCategory || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (
    catNorm === 'population' ||
    catNorm === 'intervention' ||
    catNorm === 'comparator' ||
    catNorm === 'outcome' ||
    catNorm === 'study_design' ||
    catNorm === 'preclinical' ||
    catNorm === 'other'
  ) {
    return catNorm;
  }

  const combined = `${rawCategory || ''} ${rawReason || ''}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (/\b(?:animal|murin|rat|mouse|mice|in\s+vitro|preclin|cellul|ex\s+vivo|cadaver)\b/.test(combined)) {
    return 'preclinical';
  }
  if (/\b(?:editorial|lettre|letter|revue\s+narrative|narrative\s+review|protocole|protocol|cas\s+clinique|case\s+report|plan\s+d['’]etude|study\s+design|comment|hors\s+format|sans\s+donnees\s+originales|congres)\b/.test(combined)) {
    return 'study_design';
  }
  if (/\b(?:comparateur|comparator|temoin|controle|control\s+group)\b/.test(combined)) {
    return 'comparator';
  }
  if (/\b(?:critere\s+de\s+jugement|outcome|endpoint)\b/.test(combined)) {
    return 'outcome';
  }
  if (/\b(?:intervention|exposition|exposure|traitement|molecule|medicament|dispositif|non\s+conforme)\b/.test(combined)) {
    return 'intervention';
  }
  if (/\b(?:population|pediatri|enfant|age|pathologie\s+hors|hors\s+perimetre)\b/.test(combined)) {
    return 'population';
  }
  return 'other';
}

export function formatPrismaExclusionReason(rawCategory?: string, rawReason?: string): string {
  return PRISMA_EXCLUSION_LABELS_FR[resolvePrismaExclusionCategory(rawCategory, rawReason)];
}

const SCREENING_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'batch_screening_decisions',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            pmid: { type: 'string' },
            status: { type: 'string', enum: ['included', 'maybe', 'excluded'] },
            exclusionCategory: {
              type: ['string', 'null'],
              enum: [...PRISMA_EXCLUSION_CATEGORY_KEYS, null]
            },
            evidenceSnippet: { type: ['string', 'null'] }
          },
          required: ['pmid', 'status', 'exclusionCategory', 'evidenceSnippet']
        }
      }
    },
    required: ['results']
  }
};

const ROB2_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'batch_rob2_evaluations',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            pmid: { type: 'string' },
            studyDesign: { type: 'string', enum: ['rct', 'observational', 'review', 'other'] },
            d1: { type: 'string', enum: ['low', 'moderate', 'high'] },
            d2: { type: 'string', enum: ['low', 'moderate', 'high'] },
            d3: { type: 'string', enum: ['low', 'moderate', 'high'] },
            d4: { type: 'string', enum: ['low', 'moderate', 'high'] },
            d5: { type: 'string', enum: ['low', 'moderate', 'high'] },
            justification: { type: 'string' }
          },
          required: ['pmid', 'studyDesign', 'd1', 'd2', 'd3', 'd4', 'd5', 'justification']
        }
      }
    },
    required: ['results']
  }
};

/**
 * Parseur JSON défensif dédié au pré-dépouillement par lot :
 * - retire les éventuels blocs Markdown et caractères de contrôle non échappés ;
 * - accepte l'objet wrapper `{ results: [...] }` ou un tableau brut `[...]` (compatibilité tests) ;
 * - récupère les objets complets d'un tableau tronqué et valide chaque entrée.
 */
export function parseScreeningResponse(rawResponse: string): BatchScreenItemResult[] {
  if (!rawResponse || !rawResponse.trim()) {
    return [];
  }

  const withoutFences = rawResponse
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  let cleaned = '';
  for (let idx = 0; idx < withoutFences.length; idx++) {
    const code = withoutFences.charCodeAt(idx);
    const isUnsafeControl = (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
    cleaned += isUnsafeControl ? ' ' : withoutFences[idx];
  }
  cleaned = cleaned.trim();

  let parsed: unknown = null;

  // Essai direct sur JSON complet (objet {"results": [...]} ou tableau [...])
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    try {
      parsed = JSON.parse(cleaned.replace(/\r?\n/g, ' '));
    } catch {
      parsed = null;
    }
  }

  if (parsed === null) {
    const firstBracket = cleaned.indexOf('[');
    const lastBracket = cleaned.lastIndexOf(']');
    if (firstBracket !== -1 && lastBracket > firstBracket && !cleaned.startsWith('{')) {
      const arraySlice = cleaned.slice(firstBracket, lastBracket + 1);
      try {
        parsed = JSON.parse(arraySlice);
      } catch {
        try {
          parsed = JSON.parse(arraySlice.replace(/\r?\n/g, ' '));
        } catch {
          parsed = null;
        }
      }
    }
  }

  if (parsed === null) {
    cleaned = cleaned.replace(/\r?\n/g, ' ');
    parsed = extractJsonFromLlmResponse<unknown>(cleaned);
  }

  let rawItems: Array<Record<string, unknown>> = [];
  if (Array.isArray(parsed)) {
    rawItems = parsed as Array<Record<string, unknown>>;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const candidateArray =
      obj.results ?? obj.articles ?? obj.evaluations ?? obj.decisions ?? obj.items ?? obj.data;
    if (Array.isArray(candidateArray)) {
      rawItems = candidateArray as Array<Record<string, unknown>>;
    } else if ('pmid' in obj && 'status' in obj) {
      rawItems = [obj];
    }
  }

  const validItems: BatchScreenItemResult[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const rawPmid = String(item.pmid ?? '').trim();
    const normalizedPmid = rawPmid.replace(/\D+/g, '') || rawPmid;
    const normalizedStatus = String(item.status ?? '').toLowerCase().trim();
    if (
      !normalizedPmid ||
      (normalizedStatus !== 'included' && normalizedStatus !== 'maybe' && normalizedStatus !== 'excluded')
    ) {
      continue;
    }

    const rawCat = typeof item.exclusionCategory === 'string' ? item.exclusionCategory.trim() : undefined;
    const rawReason = typeof item.exclusionReason === 'string' ? item.exclusionReason.trim() : undefined;
    const exclusionCategory =
      normalizedStatus === 'excluded'
        ? resolvePrismaExclusionCategory(rawCat, rawReason)
        : undefined;
    const snippetClean =
      typeof item.evidenceSnippet === 'string'
        ? item.evidenceSnippet.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
        : undefined;

    validItems.push({
      pmid: normalizedPmid,
      status: normalizedStatus,
      exclusionCategory,
      exclusionReason:
        normalizedStatus === 'excluded' && exclusionCategory
          ? PRISMA_EXCLUSION_LABELS_FR[exclusionCategory]
          : undefined,
      evidenceSnippet: snippetClean || undefined
    });
  }

  return validItems;
}

export interface BatchScreenItemResult {
  recordId?: string;
  pmid: string;
  status: 'included' | 'maybe' | 'excluded';
  exclusionCategory?: PrismaExclusionCategory;
  exclusionReason?: string;
  evidenceSnippet?: string;
}

/**
 * Compression clinique des résumés PubMed / Cochrane / Embase avant envoi au LLM.
 */
export function compressAbstractForLlm(rawAbstract: string, maxChars = 1200): string {
  if (!rawAbstract) return 'Aucun résumé disponible.';
  let cleaned = rawAbstract
    .replace(/[\u2028\u2029]/g, ' ')
    .replace(/\r?\n/g, ' ')
    .replace(/^Abstract\s*-\s*/i, '')
    .trim();

  const plsMatch = /\bplain\s+language\s+summary\b/i.exec(cleaned);
  if (plsMatch && plsMatch.index >= 250) {
    cleaned = cleaned.slice(0, plsMatch.index).trim();
  }

  cleaned = cleaned
    .replace(/\b(?:conflict(?:s)?\s+of\s+interest|competing\s+interests?|funding\s+statement|disclosures?|acknowledg(?:e)?ments?|author\s+contributions?)\s*:[^.]*\./gi, ' ')
    .replace(/©\s*\d{4}[^.]*\./g, ' ')
    .replace(/\b(?:copyright|all\s+rights\s+reserved)\b[^.]*\./gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Aucun résumé disponible.';
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

/**
 * Empreinte déterministe du PICO et Cache d'Idempotence de Screening.
 */
export function computePicoFingerprint(pico: { p: string; i: string; c: string; o: string; not?: string }): string {
  return [
    (pico.p || '').trim().toLowerCase(),
    (pico.i || '').trim().toLowerCase(),
    (pico.c || '').trim().toLowerCase(),
    (pico.o || '').trim().toLowerCase(),
    (pico.not || '').trim().toLowerCase()
  ].join('|');
}

const screeningDecisionCache = new Map<string, BatchScreenItemResult>();

export function clearAiScreeningCache(): void {
  screeningDecisionCache.clear();
}

export interface BatchScreeningArticleInput {
  readonly id?: string;
  readonly pmid: string;
  readonly identifiers?: StudyIdentifiers;
  readonly sources?: readonly BibliographicSource[];
  readonly recordKind?: StudyRecordKind;
  readonly title: string;
  readonly abstract: string;
  readonly meshHeadings?: string[];
}

/**
 * AGENT DE SCREENING PAR LOTS (Routé strictement sur le tier 'batch' mini : gpt-4.1-mini -> gpt-4o-mini) :
 * Évaluation clinique simultanée des notices avec cache d'idempotence.
 */
export async function aiScreenBatchArticles(
  articles: Array<BatchScreeningArticleInput>,
  pico: { p: string; i: string; c: string; o: string; not?: string },
  abortSignal?: AbortSignal
): Promise<BatchScreenItemResult[]> {
  if (abortSignal?.aborted) {
    throw createAbortError();
  }
  if (!articles || articles.length === 0) return [];

  const picoFp = computePicoFingerprint(pico);
  const cachedResults: BatchScreenItemResult[] = [];
  const uncachedArticles: BatchScreeningArticleInput[] = [];

  for (const art of articles) {
    const key = `${getArticleKey(art)}::${picoFp}`;
    const hit = screeningDecisionCache.get(key);
    if (hit) {
      cachedResults.push(hit);
    } else {
      uncachedArticles.push(art);
    }
  }

  if (uncachedArticles.length === 0) {
    return cachedResults;
  }

  const config = getAiConfig();
  const cleanKey = cleanApiKey(config.apiKey);
  if (!cleanKey) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const primaryBatchModel = validateOpenAiModel(
    resolveActiveModelForTask(config, 'batch'),
    DEFAULT_FAST_MODEL
  );
  const safeBatchPrimary = BATCH_SAFE_FALLBACK_MODELS.includes(primaryBatchModel)
    ? primaryBatchModel
    : DEFAULT_FAST_MODEL;
  const safeBatchFallbacks = BATCH_SAFE_FALLBACK_MODELS.filter((m) => m !== safeBatchPrimary);

  const prompt = `Tu es un médecin méthodologiste senior expert en revues systématiques (directives PRISMA 2020 et Cochrane Handbook).
Évalue l'éligibilité clinique de cette série de ${uncachedArticles.length} notices bibliographiques pour notre revue systématique.

CRITÈRES D'ÉLIGIBILITÉ (PICO/PECO) :
- Population cible (P) : "${pico.p}"
- Intervention / Exposition cible (I/E) : "${pico.i}"
- Comparateur (C) : "${pico.c || 'Non spécifié'}"
- Critère de jugement (O) : "${pico.o || 'Non spécifié'}"
- Critères d'exclusion formels (NOT) : "${pico.not || 'Aucun'}"

DIRECTIVES MÉDICALES D'ÉVALUATION (3 STATUTS : included, maybe, excluded) :
1. "excluded" : Uniquement si une cause d'inéligibilité formelle est établie avec certitude dès le titre/résumé (modèle exclusivement animal/in vitro, hors sujet manifeste, critère NOT présent, éditorial ou protocole sans données originales).
2. "maybe" (À vérifier sur texte intégral) : Principe de précaution Cochrane — si le résumé est absent ou si l'information au stade titre/résumé est insuffisante pour trancher avec certitude.
3. "included" : Si la population, l'intervention/exposition et le critère concordent clairement avec le PICO.
4. "evidenceSnippet" est optionnel (null ou <= 10 mots si utile ; renseigne-le brièvement pour "excluded").
5. UNIQUEMENT si status === "excluded", renseigne "exclusionCategory" avec EXACTEMENT l'une de ces 7 clés PRISMA ("population", "intervention", "comparator", "outcome", "study_design", "preclinical", "other") ; mets null dans tous les autres cas.

NOTICES À ÉVALUER (recopie exactement l'index court ID_LOT "1".."${uncachedArticles.length}" dans le champ "pmid" du JSON) :
${uncachedArticles.map((a, idx) => {
  const kindTag =
    a.recordKind === 'trial_registry' ? '\nType: Registre d\'essai (protocole sans résultats)' : '';
  const meshList = (a.meshHeadings || []).slice(0, 8).join(', ');
  const meshLine = meshList ? `\nMeSH: ${meshList}` : '';
  return `
--- NOTICE [ID_LOT: "${idx + 1}" | ${idx + 1}/${uncachedArticles.length}] ---${kindTag}
Titre: ${a.title}
Résumé: ${compressAbstractForLlm(a.abstract, 850)}${meshLine}
`;
}).join('\n')}

Réponds STRICTEMENT au format JSON { "results": [ { "pmid": "1", "status": "included", "exclusionCategory": null, "evidenceSnippet": null } ] }.`;

  const system =
    "Tu es un évaluateur clinique strict pour une revue systématique médicale. Réponds exclusivement en JSON valide conforme au schéma { \"results\": [...] }. Rédige chaque evidenceSnippet en une seule ligne courte sans guillemets doubles internes.";

  let rawResponse = '';
  try {
    const result = await callOpenAiStructured<unknown>(
      {
        apiKey: cleanKey,
        model: safeBatchPrimary,
        fallbackModels: safeBatchFallbacks,
        systemPrompt: system,
        prompt,
        jsonSchema: SCREENING_JSON_SCHEMA,
        maxCompletionTokens: 8192,
        timeoutMs: 60000,
        abortSignal
      },
      (raw) => extractJsonFromLlmResponse(raw)
    );
    rawResponse = result.rawText;
  } catch (err: unknown) {
    if (isExternalAbortError(err, abortSignal)) {
      throw createAbortError();
    }
    if (err instanceof OpenAiAuthError) {
      throw new Error(mapErrorToUserMessage(err));
    }
    if (err instanceof OpenAiParseError) {
      if (abortSignal?.aborted) throw createAbortError();
      if (!err.rawText || !err.rawText.trim()) {
        throw new ScreeningJsonParseError("Le modèle IA a renvoyé une réponse vide lors du dépouillement.");
      }
      rawResponse = err.rawText;
    } else {
      throw new Error(mapErrorToUserMessage(err));
    }
  }

  if (abortSignal?.aborted) {
    throw createAbortError();
  }
  if (!rawResponse || !rawResponse.trim()) {
    throw new ScreeningJsonParseError("Le modèle IA a renvoyé une réponse vide lors du dépouillement.");
  }

  const validFresh = parseScreeningResponse(rawResponse);
  if (validFresh.length > 0) {
    const mappedResults: BatchScreenItemResult[] = [];
    const matchedKeys = new Set<string>();

    for (const cleanItem of validFresh) {
      const rawKey = String(cleanItem.pmid || '').trim();
      let matchedArticle = uncachedArticles.find(
        (a) =>
          getArticleKey(a) === rawKey ||
          (Boolean(a.id) && a.id === rawKey) ||
          (Boolean(a.pmid) && a.pmid.trim() === rawKey)
      );

      if (!matchedArticle && /^\d{1,3}$/.test(rawKey)) {
        const batchIdx = Number.parseInt(rawKey, 10) - 1;
        if (batchIdx >= 0 && batchIdx < uncachedArticles.length) {
          matchedArticle = uncachedArticles[batchIdx];
        }
      }

      if (!matchedArticle) continue;
      const canonicalKey = getArticleKey(matchedArticle);
      if (matchedKeys.has(canonicalKey)) continue;
      matchedKeys.add(canonicalKey);

      const finalItem: BatchScreenItemResult = {
        ...cleanItem,
        recordId: canonicalKey,
        pmid: matchedArticle.pmid?.trim() || canonicalKey
      };
      screeningDecisionCache.set(`${canonicalKey}::${picoFp}`, finalItem);
      mappedResults.push(finalItem);
    }

    if (mappedResults.length > 0) {
      return [...cachedResults, ...mappedResults];
    }
  }

  throw new ScreeningJsonParseError("La réponse du modèle IA n'a pas pu être interprétée comme un JSON de dépouillement valide.");
}

export interface AuditRefinementResult {
  refinedPico: { p: string; i: string; c: string; o: string; not?: string };
  activePico?: { p?: boolean; i?: boolean; c?: boolean; o?: boolean; not?: boolean };
  qualifications?: PicoSemanticQualifications;
  strategy?: 'sensitive' | 'balanced' | 'specific';
  explanation: string;
  readonly patchProposal?: QueryPatchProposal;
  readonly patchPreview?: PatchApplicationResult;
}

function sanitizeAtomicConceptList(raw: unknown): NormalizedAtomicConcept[] {
  if (!Array.isArray(raw)) return [];
  const results: NormalizedAtomicConcept[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const conceptEn = String(obj.conceptEn || '')
      .replace(/\[[^\]]+\]/g, '')
      .replace(/["“”«»]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const conceptFr = String(obj.conceptFr || '')
      .replace(/\[[^\]]+\]/g, '')
      .replace(/["“”«»]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const broaderMeshRoot = String(obj.broaderMeshRoot || '')
      .replace(/\[[^\]]+\]/g, '')
      .replace(/["“”«»*]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!conceptEn || conceptEn.length < 2 || !isValidEnglishConceptLabel(conceptEn)) continue;

    const dedupKey = conceptEn.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const rawKind = typeof obj.kind === 'string' ? obj.kind.trim() : '';
    const kind: ConceptKind | undefined = VALID_CONCEPT_KINDS.includes(rawKind as ConceptKind)
      ? (rawKind as ConceptKind)
      : undefined;
    const lockedByUser = kind === 'drug_inn' ? true : undefined;

    const rawSyns = Array.isArray(obj.synonymsTiab) ? obj.synonymsTiab : [];
    const synonymsTiab = Array.from(
      new Set(
        rawSyns
          .map((s) =>
            String(s || '')
              .replace(/\[[^\]]+\]/g, '')
              .replace(/["“”«»*]/g, '')
              .replace(/\s+/g, ' ')
              .trim()
          )
          .filter((s) => s.length >= 2 && isValidEnglishSearchTerm(s))
      )
    ).slice(0, 6);

    const hasDistinctBroaderRoot =
      broaderMeshRoot.length >= 2 &&
      isValidEnglishConceptLabel(broaderMeshRoot) &&
      broaderMeshRoot.toLowerCase() !== conceptEn.toLowerCase();

    results.push({
      conceptFr: conceptFr || conceptEn,
      conceptEn,
      ...(hasDistinctBroaderRoot ? { broaderMeshRoot } : {}),
      ...(kind ? { kind } : {}),
      ...(lockedByUser ? { lockedByUser } : {}),
      synonymsTiab
    });
  }

  return results;
}

/**
 * Normalise directement chaque axe PICO/PECO actif en concepts biomédicaux atomiques
 */
export async function aiNormalizePicoConcepts(
  axes: ReadonlyArray<{ readonly key: 'p' | 'i' | 'c' | 'o' | 'not'; readonly text: string }>
): Promise<NormalizedPicoConceptsMap> {
  const activeAxes = (axes || []).filter((a) => a.text && a.text.trim().length > 0);
  if (activeAxes.length === 0) return {};

  const config = getAiConfig();
  const cleanKey = cleanApiKey(config.apiKey);
  if (!cleanKey) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const primaryModel = resolveActiveModelForTask(config, 'fast');
  const axesBlock = activeAxes
    .map((a) => `- ${a.key.toUpperCase()} : "${a.text.trim()}"`)
    .join('\n');

  const system = `Tu es un médecin méthodologiste expert du thésaurus NLM MeSH, d'HeTOP/CISMeF et du Cochrane Handbook.
Décompose chaque axe PICO/PECO fourni en concepts biomédicaux atomiques prêts pour la validation officielle HeTOP (français court) et NCBI Entrez db=mesh (anglais).
Règles méthodologiques PRISMA / Cochrane impératives :
1. Pour chaque concept atomique, renvoie :
   - "conceptFr" : terme médical français court (1 à 4 mots maximum, sans phrase narrative ni posologie) adapté à HeTOP.
   - "conceptEn" : concept biomédical STRICTEMENT EN ANGLAIS canonique (sans balises [Mesh]/[tiab] ni opérateurs booléens, jamais de mot français ni d'accent) adapté à NCBI Entrez.
   - "broaderMeshRoot" : racine nosologique ou thérapeutique canonique anglaise si le concept comporte des qualificatifs, sinon null.
   - "kind" : OBLIGATOIRE parmi ['condition', 'demographic', 'drug_class', 'drug_inn', 'procedure', 'outcome'] :
     * 'condition' pour chaque pathologie/comorbidité distincte (ex. diabète de type 2, insuffisance rénale chronique, fibrillation auriculaire — 1 concept par pathologie)
     * 'demographic' pour tout critère d'âge ou démographique explicite (ex. ">= 65 ans" -> conceptEn "Aged")
     * 'drug_class' pour une classe médicamenteuse (ex. inhibiteurs du SGLT2, anticoagulants oraux directs, antivitamines K)
     * 'drug_inn' pour chaque DCI individuelle (ex. empagliflozine -> "empagliflozin", dapagliflozine -> "dapagliflozin", apixaban, rivaroxaban, warfarine -> "warfarin")
     * 'procedure' pour un acte, geste ou dispositif non médicamenteux
     * 'outcome' pour un critère de jugement clinique (ex. mortalité, hospitalisation, AVC ischémique, hémorragie majeure)
   - "synonymsTiab" : 1 à 5 synonymes ou abréviations STRICTEMENT EN ANGLAIS (sans français ni accents) utiles en texte libre [tiab].
2. Axe P : sépare chaque pathologie distincte en un concept 'condition' dédié. Si un critère démographique explicite (ex. >= 65 ans) est mentionné, classe-le en kind 'demographic' (conceptEn: "Aged"), sans émettre de check tag générique non demandé ("adultes", "humains").
3. Axes I et C : extrais séparément la classe thérapeutique ('drug_class') et chaque substance active / DCI nommée ('drug_inn'), ou la procédure/dispositif spécifique ('procedure').
4. Axe O : sépare chaque critère de jugement distinct en un concept atomique dédié ('outcome').
5. Pour tout axe non fourni dans la demande, renvoie null.
Réponds EXCLUSIVEMENT en JSON conforme au schéma.`;

  const prompt = `Normalise les axes PICO/PECO suivants :
${axesBlock}`;

  let structuredResult: OpenAiStructuredResult<Record<string, unknown>>;
  try {
    structuredResult = await callOpenAiStructured<Record<string, unknown>>(
      {
        apiKey: cleanKey,
        model: primaryModel,
        fallbackModels: getFallbackModelsForTier('fast', primaryModel),
        systemPrompt: system,
        prompt,
        jsonSchema: PICO_NORMALIZE_CONCEPTS_JSON_SCHEMA,
        maxCompletionTokens: 4096,
        timeoutMs: 35000
      },
      (raw) => extractJsonFromLlmResponse<Record<string, unknown>>(raw)
    );
  } catch (err: unknown) {
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Error("Le modèle IA a renvoyé une réponse vide lors de la normalisation des concepts MeSH.");
      }
      throw new Error("La réponse de normalisation des concepts par l'IA n'est pas un JSON valide.");
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  const parsed = structuredResult.data;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error("La réponse de normalisation des concepts par l'IA n'est pas un JSON valide.");
  }

  const output: Record<'p' | 'i' | 'c' | 'o' | 'not', NormalizedAtomicConcept[]> = {
    p: [],
    i: [],
    c: [],
    o: [],
    not: []
  };

  let totalNormalized = 0;
  for (const axis of activeAxes) {
    const rawList = parsed[axis.key] ?? parsed[axis.key.toUpperCase()];
    const cleanList = sanitizeAtomicConceptList(rawList);
    if (cleanList.length > 0) {
      output[axis.key] = cleanList;
      totalNormalized += cleanList.length;
    }
  }

  if (totalNormalized === 0) {
    throw new Error("Aucun concept biomédical exploitable n'a pu être extrait par le modèle IA.");
  }

  const result: Partial<Record<'p' | 'i' | 'c' | 'o' | 'not', readonly NormalizedAtomicConcept[]>> = {};
  for (const axis of activeAxes) {
    if (output[axis.key].length > 0) {
      result[axis.key] = output[axis.key];
    }
  }
  return result;
}

function splitTopLevelPicoChunks(text: string): string[] {
  const chunks: string[] = [];
  let current = '';
  let depth = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') {
      depth++;
      current += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (depth === 0 && (ch === ';' || ch === '\n' || ch === ',')) {
      const rest = text.slice(i + 1);
      if (ch === ',' && /^\s*Type\s+(?:\d+|[IVX]+)\b/i.test(rest)) {
        current += ch;
        continue;
      }
      if (current.trim()) chunks.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/**
 * Nettoie une chaîne destinée à un champ PICO pour s'assurer qu'elle reste
 * en langage médical naturel et ne contient AUCUNE balise de recherche [Mesh], [TiAb]
 */
export function sanitizePicoConcept(text: string): string {
  if (!text) return "";
  let s = text.trim();

  s = s.replace(/\[(?:mesh|tiab|ti|majr|mh|pt|pdat|dp|sh)(?::noexp)?\]/gi, '');
  s = s.replace(/\/(?:exp|de)\b/gi, '');
  s = s.replace(/:(?:ti,ab,kw|ti,ab)\b/gi, '');
  s = s.replace(/\b(?:OR|AND|NOT)\b/g, ',');
  s = s.replace(/["“”«»]/g, '');
  s = s.replace(/\(\s*\)/g, '');

  const openCount = (s.match(/\(/g) || []).length;
  const closeCount = (s.match(/\)/g) || []).length;
  if (openCount !== closeCount) {
    s = s.replace(/[()]/g, ' ');
  }

  const rawChunks = splitTopLevelPicoChunks(s);
  const cleanedChunks: string[] = [];
  const heavyNarrativePrefix = /^(?:(?:chez\s+(?:les|des)\s+)?(?:patients?|adultes?|sujets?)\s+)?(?:en\s+pr[ée]vention\s+(?:primaire|secondaire|tertiaire)\s+(?:apr[èe]s|post[\s-]*|suite\s+[àa]|d['’]|de\s+l['’]|du|de\s+la|des|pour)\s+(?:un[e]?\s+|des\s+|l['’])?)/i;

  for (const rawChunk of rawChunks) {
    const chunk = rawChunk.replace(heavyNarrativePrefix, '').trim();
    if (/\([^)]+\)\s+(?:ou|or)\s+/i.test(chunk)) {
      const subParts = chunk
        .split(/\s+(?:ou|or)\s+(?![^(]*\))/i)
        .map(p => p.replace(heavyNarrativePrefix, '').replace(/^(?:un[e]?\s+|des\s+)/i, '').trim())
        .filter(Boolean);
      for (const sp of subParts) {
        if (!cleanedChunks.some(c => c.toLowerCase() === sp.toLowerCase())) {
          cleanedChunks.push(sp);
        }
      }
    } else if (chunk && !cleanedChunks.some(c => c.toLowerCase() === chunk.toLowerCase())) {
      cleanedChunks.push(chunk);
    }
  }

  return cleanedChunks.join(', ');
}

/**
 * Optimisation itérative du cadrage PICO suite à un audit PRESS 2015
 */
export async function aiRefinePicoFromAudit(
  pico: { p: string; i: string; c: string; o: string; not?: string },
  activePico: { p?: boolean; i?: boolean; c?: boolean; o?: boolean; not?: boolean },
  critiqueReport: { score: number; observations: readonly AuditObservationEntry[]; recommendations: readonly string[] },
  currentQualifications?: PicoSemanticQualifications
): Promise<AuditRefinementResult | null> {
  const formattedObservations = normalizeAuditObservations(critiqueReport.observations)
    .map(o => `- [${o.severity.toUpperCase()}] ${o.text}`)
    .join('\n');
  const prompt = `Tu es un médecin méthodologiste expert en recherche clinique et revues systématiques.
Un audit critique vient d'évaluer la stratégie documentaire actuelle (Indice PRESS : ${critiqueReport.score}/100).

OBSERVATIONS DE L'AUDIT :
${formattedObservations}

RECOMMANDATIONS DE L'AUDIT :
${critiqueReport.recommendations.map(r => `- ${r}`).join('\n')}

PICO ACTUEL :
- P : "${pico.p}" (Actif: ${activePico.p !== false})
- I : "${pico.i}" (Actif: ${activePico.i !== false})
- C : "${pico.c}" (Actif: ${Boolean(activePico.c)})
- O : "${pico.o}" (Actif: ${activePico.o !== false})
- NOT : "${pico.not || ''}" (Actif: ${Boolean(activePico.not)})

MISSION D'OPTIMISATION DU CADRAGE CLINIQUE (PICO) :
Propose une version optimisée du PICO et de l'activation des axes pour répondre rigoureusement aux recommandations de l'audit, SANS dégrader le rappel ni ajouter de termes redondants si un axe est déjà bien ciblé.

RÈGLES STRICTES :
1. Rédige les champs 'refinedPico' UNIQUEMENT en langage médical naturel français (sigles développés, SANS balises [Mesh]/[TiAb]/[pt], SANS opérateurs AND/OR/NOT).
2. INTERDICTION STRICTE d'activer un axe C (comparateur passif) ou un axe NOT que l'utilisateur a laissé désactivé (Actif: false), SAUF en cas de bruit bibliographique manifeste explicitement signalé dans les recommandations d'audit.
3. Pour chaque axe actif modifié ou conservé, fournis dans "atomicConcepts" les concepts biomédicaux atomiques normalisés ({ conceptFr court 1-4 mots, conceptEn strictement en anglais, broaderMeshRoot en anglais ou null, kind parmi ['condition', 'demographic', 'drug_class', 'drug_inn', 'procedure', 'outcome'], synonymsTiab strictement en anglais }) et dans "englishCoreTerms" les concepts anglais correspondants. Ne fabrique jamais de balise [Mesh] non vérifiée.`;

  const refineSystemPrompt = `Tu es un médecin méthodologiste expert PRISMA-S / Cochrane Handbook chargé d'affiner un cadrage PICO/PECO après audit.
Règles impératives :
- Rédige refinedPico en français médical naturel sans balises [Mesh]/[TiAb] ni opérateurs booléens.
- N'active jamais un comparateur passif ni un axe NOT désactivé sauf bruit manifeste signalé.
- Fournis des atomicConcepts normalisés sans jamais fabriquer de balise [Mesh] non vérifiée.
- Réponds exclusivement en JSON valide conforme au schéma.`;

  const config = getAiConfig();
  const cleanKey = cleanApiKey(config.apiKey);
  if (!cleanKey) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const primaryModel = resolveActiveModelForTask(config, 'reasoning');
  let structuredResult: OpenAiStructuredResult<{
    refinedPico?: { p?: string; i?: string; c?: string; o?: string; not?: string };
    activePico?: { p?: boolean; i?: boolean; c?: boolean; o?: boolean; not?: boolean };
    atomicConcepts?: Record<string, unknown>;
    englishCoreTerms?: Record<string, unknown>;
    strategy?: 'sensitive' | 'balanced' | 'specific';
    explanation?: string;
  }>;

  try {
    structuredResult = await callOpenAiStructured(
      {
        apiKey: cleanKey,
        model: primaryModel,
        fallbackModels: getFallbackModelsForTier('reasoning', primaryModel),
        systemPrompt: refineSystemPrompt,
        prompt,
        jsonSchema: REFINE_PICO_JSON_SCHEMA,
        maxCompletionTokens: 4096,
        timeoutMs: 35000
      },
      (raw) => extractJsonFromLlmResponse(raw)
    );
  } catch (err: unknown) {
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Error("Le modèle IA a renvoyé une réponse vide lors de la suggestion d'affinage PICO.");
      }
      throw new Error("La suggestion d'affinage PICO renvoyée par l'IA n'est pas un JSON valide.");
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  const parsed = structuredResult.data;
  if (!parsed || !parsed.refinedPico) {
    throw new Error("La suggestion d'affinage PICO renvoyée par l'IA n'est pas un JSON valide.");
  }

  const pRefined = sanitizePicoConcept(parsed.refinedPico.p || pico.p);
  let iRefined = sanitizePicoConcept(parsed.refinedPico.i || pico.i);
  const cRefined = sanitizePicoConcept(parsed.refinedPico.c ?? pico.c);
  const oRefined = stripIatrogenicTermsFromOutcome(
    sanitizePicoConcept(parsed.refinedPico.o || pico.o)
  );
  const notRefined = sanitizePicoConcept(parsed.refinedPico.not ?? pico.not ?? '');

  if (iRefined && pico.i) {
    const originalInns = extractInnLikeTokens(pico.i);
    const normIRefined = iRefined
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const missingInns = originalInns.filter((inn) => {
      const normInn = inn
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      return !normIRefined.includes(normInn.slice(0, Math.min(6, normInn.length)));
    });
    if (missingInns.length > 0) {
      iRefined = iRefined.includes(')')
        ? iRefined.replace(/\)\s*$/, `, ${missingInns.join(', ')})`)
        : `${iRefined}, ${missingInns.join(', ')}`;
    }
  }

  const recsJoined = critiqueReport.recommendations.join(' ');
  const auditExplicitlyRequestsNot = /\b(?:bruit|exclu|exclusion|not\b|noise|exclude)\b/i.test(recsJoined);
  const auditExplicitlyRequestsC = /\b(?:comparateur\s+actif|comparaison\s+directe|active\s+comparator)\b/i.test(recsJoined);

  const rawActive = parsed.activePico || activePico;
  const cRequested = Boolean(rawActive?.c && cRefined);
  const notRequested = Boolean(rawActive?.not && notRefined);

  const safeActivePico = {
    p: isUnrestrictedDemographicConcept(pRefined)
      ? false
      : Boolean(rawActive?.p ?? activePico.p !== false),
    i: Boolean(iRefined),
    c: isPassiveComparatorConcept(cRefined)
      ? false
      : activePico.c
        ? cRequested
        : auditExplicitlyRequestsC && cRequested,
    o: Boolean(oRefined),
    not: activePico.not
      ? notRequested
      : auditExplicitlyRequestsNot && notRequested
  };

  const buildAxisQual = (
    axisKey: 'p' | 'i' | 'c' | 'o' | 'not',
    axisType: 'P' | 'I' | 'C' | 'O' | 'NOT',
    originalText: string,
    refinedText: string
  ): AxisSemanticQualification => {
    const deterministic = inferDeterministicAxisQualification(axisType, refinedText);
    const rawHintList = parsed.englishCoreTerms?.[axisKey];
    const parsedHints = Array.isArray(rawHintList)
      ? rawHintList
          .map((h) => String(h || '').replace(/[()[\]"]/g, '').trim())
          .filter((h) => h.length > 2 && !h.includes('*') && !h.includes('_') && isValidEnglishConceptLabel(h))
          .slice(0, 6)
      : [];

    const isUnchanged =
      originalText.trim().toLowerCase() === refinedText.trim().toLowerCase();
    const preservedHints = currentQualifications?.[axisKey]?.englishCoreTerms ?? [];
    const unionHints: string[] = [];
    const seenLower = new Set<string>();
    const pushUnique = (term: string) => {
      const low = term.trim().toLowerCase();
      if (low && !seenLower.has(low)) {
        seenLower.add(low);
        unionHints.push(term.trim());
      }
    };
    for (const h of parsedHints) pushUnique(h);
    for (const h of preservedHints) pushUnique(h);

    const parsedAtomics = sanitizeAtomicConceptList(parsed.atomicConcepts?.[axisKey]);
    const preservedAtomics = currentQualifications?.[axisKey]?.atomicConcepts;
    const atomicConcepts =
      parsedAtomics.length > 0
        ? parsedAtomics
        : isUnchanged && preservedAtomics && preservedAtomics.length > 0
          ? preservedAtomics
          : undefined;

    const englishCoreTerms =
      unionHints.length > 0
        ? unionHints.slice(0, 8)
        : atomicConcepts && atomicConcepts.length > 0
          ? atomicConcepts.map((c) => c.conceptEn)
          : deterministic.englishCoreTerms;

    return {
      axisRole: deterministic.axisRole,
      impliedSubheadings:
        currentQualifications?.[axisKey]?.impliedSubheadings && isUnchanged
          ? currentQualifications[axisKey]!.impliedSubheadings
          : deterministic.impliedSubheadings,
      coreClinicalConcept: deterministic.coreClinicalConcept,
      englishCoreTerms,
      ...(atomicConcepts ? { atomicConcepts } : {})
    };
  };

  const qualifications: PicoSemanticQualifications = {
    p: buildAxisQual('p', 'P', pico.p, pRefined),
    i: buildAxisQual('i', 'I', pico.i, iRefined),
    c: buildAxisQual('c', 'C', pico.c, cRefined),
    o: buildAxisQual('o', 'O', pico.o, oRefined),
    not: buildAxisQual('not', 'NOT', pico.not || '', notRefined),
    recommendedActivePico: {
      p: safeActivePico.p,
      i: safeActivePico.i,
      c: safeActivePico.c,
      o: safeActivePico.o,
      not: safeActivePico.not
    }
  };

  return {
    refinedPico: {
      p: pRefined,
      i: iRefined,
      c: cRefined,
      o: oRefined,
      not: notRefined
    },
    activePico: safeActivePico,
    qualifications,
    strategy: parsed.strategy || 'balanced',
    explanation:
      parsed.explanation || "Stratégie optimisée selon les recommandations de l'audit qualité."
  };
}

export type StudyDesignType = 'rct' | 'observational' | 'review' | 'other';

export interface Rob2ArticleEvaluation {
  recordId?: string;
  pmid: string;
  d1: 'low' | 'moderate' | 'high';
  d2: 'low' | 'moderate' | 'high';
  d3: 'low' | 'moderate' | 'high';
  d4: 'low' | 'moderate' | 'high';
  d5: 'low' | 'moderate' | 'high';
  overall: 'low' | 'moderate' | 'high';
  studyDesign?: StudyDesignType;
  justification?: string;
  evaluatedBy?: string;
}

/**
 * Infère le schéma d'étude (ECR, étude observationnelle, revue systématique ou autre)
 */
export function inferStudyDesignFromText(
  title: string,
  abstract: string = '',
  publicationTypes?: readonly string[],
  recordKind?: StudyRecordKind
): StudyDesignType {
  if (recordKind === 'trial_registry') {
    return 'other';
  }
  if (publicationTypes && publicationTypes.length > 0) {
    const normalizedTypes = new Set(
      publicationTypes.map(pt => pt.trim().toLowerCase()).filter(Boolean)
    );

    if (normalizedTypes.has('trial registry record')) {
      return 'other';
    }

    if (
      normalizedTypes.has('systematic review') ||
      normalizedTypes.has('meta-analysis') ||
      normalizedTypes.has('network meta-analysis')
    ) {
      return 'review';
    }

    if (
      normalizedTypes.has('randomized controlled trial') ||
      normalizedTypes.has('controlled clinical trial') ||
      normalizedTypes.has('pragmatic clinical trial')
    ) {
      return 'rct';
    }

    if (
      normalizedTypes.has('observational study') ||
      normalizedTypes.has('comparative study') ||
      normalizedTypes.has('multicenter study')
    ) {
      return 'observational';
    }

    if (
      normalizedTypes.has('practice guideline') ||
      normalizedTypes.has('guideline') ||
      normalizedTypes.has('consensus development conference') ||
      normalizedTypes.has('case reports') ||
      normalizedTypes.has('editorial') ||
      normalizedTypes.has('letter') ||
      normalizedTypes.has('comment') ||
      normalizedTypes.has('review')
    ) {
      return 'other';
    }
  }

  const combined = `${title} ${abstract}`.toLowerCase();
  if (/\b(?:systematic\s+review|meta-analysis|meta\s+analysis|umbrella\s+review|scoping\s+review|prospero)\b/.test(combined)) {
    return 'review';
  }
  if (/\b(?:randomi[sz]ed|double-blind|single-blind|placebo-controlled|crossover\s+trial|clinical\s+trial|rct)\b/.test(combined)) {
    return 'rct';
  }
  if (/\b(?:cohort|retrospective|case-control|cross-sectional|observational|registry|real-world)\b/.test(combined)) {
    return 'observational';
  }
  return 'other';
}

/**
 * Applique l'algorithme officiel Cochrane RoB 2 pour calculer le jugement global à partir des 5 domaines
 */
export function computeCochraneOverallRating(
  d1: 'low' | 'moderate' | 'high',
  d2: 'low' | 'moderate' | 'high',
  d3: 'low' | 'moderate' | 'high',
  d4: 'low' | 'moderate' | 'high',
  d5: 'low' | 'moderate' | 'high'
): 'low' | 'moderate' | 'high' {
  const domains = [d1, d2, d3, d4, d5];
  if (domains.includes('high')) return 'high';
  if (domains.includes('moderate')) return 'moderate';
  return 'low';
}

/**
 * Sélectionne strictement les études éligibles non encore évaluées pour le pré-repérage des biais
 */
export function selectUnassessedRobBatch<
  T extends {
    readonly id?: string;
    readonly pmid: string;
    readonly identifiers?: StudyIdentifiers;
    readonly recordKind?: StudyRecordKind;
    readonly title: string;
    readonly abstract: string;
    readonly publicationTypes?: readonly string[];
  }
>(
  articles: readonly T[],
  existingEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>,
  limit?: number
): T[] {
  const eligible = (articles || []).filter(art => {
    const key = getArticleKey(art);
    if (existingEvaluations[key] || (art.pmid && existingEvaluations[art.pmid])) return false;
    const design = inferStudyDesignFromText(
      art.title,
      art.abstract,
      art.publicationTypes,
      art.recordKind
    );
    return design !== 'other';
  });
  if (typeof limit === 'number' && limit > 0) {
    return eligible.slice(0, limit);
  }
  return eligible;
}

/**
 * Pré-évaluation par lots (Batch) du risque de biais Cochrane RoB 2 / ROBINS-I.
 * Routée strictement sur le tier 'batch' mini (aucune escalade vers gpt-4.1 ou gpt-4o).
 */
export async function aiEvaluateBatchRoB2(
  articles: ReadonlyArray<{
    readonly id?: string;
    readonly pmid: string;
    readonly identifiers?: StudyIdentifiers;
    readonly recordKind?: StudyRecordKind;
    readonly title: string;
    readonly abstract: string;
    readonly publicationTypes?: readonly string[];
  }>,
  abortSignal?: AbortSignal
): Promise<Map<string, Rob2ArticleEvaluation>> {
  if (abortSignal?.aborted) {
    throw createAbortError();
  }

  const resultMap = new Map<string, Rob2ArticleEvaluation>();
  if (!articles || articles.length === 0) return resultMap;

  const aiConfig = getAiConfig();
  const cleanKey = cleanApiKey(aiConfig.apiKey);
  if (!cleanKey) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const primaryBatchModel = validateOpenAiModel(
    resolveActiveModelForTask(aiConfig, 'batch'),
    DEFAULT_FAST_MODEL
  );
  const safeBatchPrimary = BATCH_SAFE_FALLBACK_MODELS.includes(primaryBatchModel)
    ? primaryBatchModel
    : DEFAULT_FAST_MODEL;
  const safeBatchFallbacks = BATCH_SAFE_FALLBACK_MODELS.filter((m) => m !== safeBatchPrimary);
  const evaluatedBy = `OpenAI · ${safeBatchPrimary}`;

  const articlesPayload = articles.map((art, idx) => {
    const abs = compressAbstractForLlm(art.abstract || '', 1200);
    const pubTypesLine = art.publicationTypes && art.publicationTypes.length > 0
      ? `\nTypes de publication : ${art.publicationTypes.join(', ')}`
      : '';
    return `[ÉTUDE #${idx + 1} | ID_LOT: "${idx + 1}" | Référence : ${formatPrimaryIdentifierLabel(art)}]
Titre : ${art.title}${pubTypesLine}
Résumé : ${abs}`;
  }).join('\n\n---\n\n');

  const prompt = `Tu es un médecin méthodologiste expert de la collaboration Cochrane (outils RoB 2 pour les essais randomisés, ROBINS-I pour les études observationnelles, AMSTAR 2 pour les revues).
Analyse le lot de ${articles.length} étude(s) ci-dessous à partir de leur titre et résumé pour pré-évaluer le risque de biais.

LOT D'ÉTUDES À ÉVALUER (recopie exactement l'index court ID_LOT "1".."${articles.length}" dans le champ "pmid") :
${articlesPayload}

RÈGLES MÉTHODOLOGIQUES STRICTES (PRUDENCE SUR RÉSUMÉ) :
1. INTERDICTION D'INVENTER UN FAIBLE RISQUE ("low") SANS PREUVE TEXTUELLE : Si un domaine n'est PAS explicitement documenté dans le résumé, tu DOIS impérativement le coter "moderate" et JAMAIS "low".
2. Critères de cotation par domaine :
   - D1 (Randomisation / Confusion) : "low" uniquement si randomisation explicite (et séquence/dissimulation mentionnée) ; "moderate" si randomisé sans détail ; "high" si non randomisé ou biais de sélection manifeste.
   - D2 (Déviations / Insu) : "low" si double-insu / double-blind explicite ; "moderate" si essai ouvert ou insu non précisé ; "high" si étude ouverte avec contamination/non-adhérence majeure.
   - D3 (Données manquantes / Attrition) : "low" si ITT ou faible attrition (< 10%) explicitement mentionnée ; "moderate" si non précisé ; "high" si forte attrition (> 20%) ou per-protocol exclusif biaisé.
   - D4 (Mesure du critère) : "low" si critère objectif ou évaluateur en aveugle ; "moderate" si déclaratif sans mention d'aveugle ; "high" si purement subjectif auto-déclaré en ouvert.
   - D5 (Sélection du résultat rapporté) : "low" uniquement si un numéro d'enregistrement (NCT..., ISRCTN..., PROSPERO, EudraCT) ou analyse pré-spécifiée est mentionné ; "moderate" sinon ; "high" si changement de critère primaire suspecté.
3. Identifie également "studyDesign" : "rct", "observational", "review" ou "other".
4. Rédige dans "justification" 1 phrase concise en français citant les éléments factuels du résumé.

Réponds STRICTEMENT au format JSON { "results": [ { "pmid": "1", "studyDesign": "rct", "d1": "moderate", "d2": "moderate", "d3": "moderate", "d4": "low", "d5": "moderate", "justification": "..." } ] }.`;

  const system = "Tu es un méthodologiste Cochrane strict. Tout domaine non documenté dans le résumé doit être coté 'moderate'. Réponds exclusivement en JSON valide conforme au schéma { \"results\": [...] }.";

  let parsed: unknown;
  let finalModelUsed = safeBatchPrimary;
  try {
    const structuredResult = await callOpenAiStructured<unknown>(
      {
        apiKey: cleanKey,
        model: safeBatchPrimary,
        fallbackModels: safeBatchFallbacks,
        systemPrompt: system,
        prompt,
        jsonSchema: ROB2_JSON_SCHEMA,
        maxCompletionTokens: 4096,
        timeoutMs: 60000,
        abortSignal
      },
      (raw) => extractJsonFromLlmResponse<unknown>(raw)
    );
    parsed = structuredResult.data;
    finalModelUsed = structuredResult.modelUsed;
  } catch (err: unknown) {
    if (isExternalAbortError(err, abortSignal)) {
      throw createAbortError();
    }
    if (err instanceof OpenAiAuthError) {
      throw new Error(mapErrorToUserMessage(err));
    }
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Error("Le modèle IA a renvoyé une réponse vide lors de l'évaluation du risque de biais.");
      }
      throw new Error("La réponse du modèle IA n'a pas pu être interprétée comme un JSON RoB 2 valide.");
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  if (abortSignal?.aborted) {
    throw createAbortError();
  }

  const resolvedEvaluatedBy = finalModelUsed ? `OpenAI · ${finalModelUsed}` : evaluatedBy;
  const validRatings = ['low', 'moderate', 'high'];
  const safeRating = (val: unknown): 'low' | 'moderate' | 'high' => {
    const normalized = String(val || '').toLowerCase().trim();
    return validRatings.includes(normalized) ? (normalized as 'low' | 'moderate' | 'high') : 'moderate';
  };
  const safeDesign = (val: unknown, fallback: StudyDesignType): StudyDesignType => {
    const normalized = String(val || '').toLowerCase().trim();
    return ['rct', 'observational', 'review', 'other'].includes(normalized)
      ? (normalized as StudyDesignType)
      : fallback;
  };

  let items: Array<Record<string, unknown>> = [];
  if (Array.isArray(parsed)) {
    items = parsed as Array<Record<string, unknown>>;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.results)) items = obj.results as Array<Record<string, unknown>>;
    else if (Array.isArray(obj.evaluations)) items = obj.evaluations as Array<Record<string, unknown>>;
    else if (Array.isArray(obj.studies)) items = obj.studies as Array<Record<string, unknown>>;
    else if ('d1' in obj) items = [obj];
  }

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const rawKey = String(item?.pmid ?? item?.recordId ?? '').trim();

    let matchedArticle = articles.find(
      (a) =>
        getArticleKey(a) === rawKey ||
        (Boolean(a.id) && a.id === rawKey) ||
        (Boolean(a.pmid) && a.pmid.trim() === rawKey)
    );

    if (!matchedArticle && /^\d{1,3}$/.test(rawKey)) {
      const batchIdx = Number.parseInt(rawKey, 10) - 1;
      if (batchIdx >= 0 && batchIdx < articles.length) {
        matchedArticle = articles[batchIdx];
      }
    }

    if (!matchedArticle) {
      matchedArticle =
        (items.length === articles.length ? articles[idx] : undefined) ||
        (articles.length === 1 ? articles[0] : undefined);
    }

    if (!matchedArticle) continue;
    const recordKey = getArticleKey(matchedArticle);
    const mapKey = matchedArticle.id?.trim() || matchedArticle.pmid?.trim() || recordKey;
    const pmid = matchedArticle.pmid?.trim() || mapKey;
    const fallbackDesign = inferStudyDesignFromText(
      matchedArticle.title || '',
      matchedArticle.abstract || '',
      matchedArticle.publicationTypes,
      matchedArticle.recordKind
    );

    const d1 = safeRating(item.d1);
    const d2 = safeRating(item.d2);
    const d3 = safeRating(item.d3);
    const d4 = safeRating(item.d4);
    const d5 = safeRating(item.d5);
    const overall = computeCochraneOverallRating(d1, d2, d3, d4, d5);

    resultMap.set(mapKey, {
      recordId: recordKey,
      pmid,
      d1,
      d2,
      d3,
      d4,
      d5,
      overall,
      studyDesign: safeDesign(item.studyDesign, fallbackDesign),
      justification: typeof item.justification === 'string' && item.justification.trim().length > 0
        ? item.justification.trim()
        : "Pré-évaluation sur résumé (domaines non documentés cotés 'Modéré' à vérifier sur texte intégral)",
      evaluatedBy: resolvedEvaluatedBy
    });
  }

  if (resultMap.size === 0) {
    throw new Error("La réponse du modèle IA n'a pas pu être interprétée comme un JSON RoB 2 valide.");
  }

  return resultMap;
}
