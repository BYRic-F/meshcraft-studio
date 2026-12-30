import {
  type BibliographicSource,
  type StudyIdentifiers,
  type StudyRecordKind,
  getArticleKey,
  isTrialRegistryOrProtocolRecord
} from '../studyRecordTypes';
import {
  buildRoleModelCascade,
  getRoleModelConfig
} from '../modelRegistry';
import { getAiConfig } from '../aiConfigService';
import {
  type OpenAiJsonSchemaSpec,
  OpenAiAuthError,
  OpenAiFatalRequestError,
  OpenAiParseError,
  callOpenAiStructured
} from '../openAiClient';
import { isOpenAiSecretConfigured } from '../secretsService';
import {
  ScreeningJsonParseError,
  UNTRUSTED_RECORDS_SECURITY_DIRECTIVE,
  buildPromptCacheKey,
  buildUntrustedRecordsBlock,
  cleanAbstractTextForLlm,
  compressAbstractForLlm,
  createAbortError,
  extractJsonFromLlmResponse,
  isExternalAbortError,
  mapErrorToUserMessage,
  truncateUntrustedText
} from './shared';
import { isPassiveComparatorConcept } from './picoQualification';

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

  if (/(?:\banimal\w*|\bmurin\w*|\brats?\b|\bmouses?\b|\bmice\b|\bin\s+vitro\b|\bpreclin\w*|\bcellul\w*|\bex\s+vivo\b|\bcadaver\w*)/.test(combined)) {
    return 'preclinical';
  }
  if (/(?:\beditorial\w*|\blettres?\b|\bletter\w*|\brevue\s+narrative|\bnarrative\s+review|\bprotocole\w*|\bprotocol\w*|\bcas\s+cliniques?|\bcase\s+reports?|\bplan\s+d['’]etude|\bstudy\s+design|\bcomment\w*|\bhors\s+format|\bsans\s+donnees\s+originales|\bcongres\b)/.test(combined)) {
    return 'study_design';
  }
  if (/(?:\bcomparateur\w*|\bcomparator\w*|\btemoin\w*|\bcontrole\w*|\bcontrol\s+group\w*)/.test(combined)) {
    return 'comparator';
  }
  if (/(?:\bcritere\s+de\s+jugement|\boutcome\w*|\bendpoint\w*)/.test(combined)) {
    return 'outcome';
  }
  if (/(?:\bpopulation\w*|\bpediatr\w*|\benfants?|\bage\w*|\benceinte\w*|\bsexe\b|\bpathologie\s+hors|\bhors\s+perimetre)/.test(combined)) {
    return 'population';
  }
  if (/(?:\bintervention\w*|\bexposition\w*|\bexposure\w*|\btraitement\w*|\bmolecule\w*|\bmedicament\w*|\bdispositif\w*|\bposolog\w*|\bdose\w*)/.test(combined)) {
    return 'intervention';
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
    const prefixedDigits = /^(?:pmid|idlot|id|notice|#)\s*[:#-]?\s*(\d+)$/i.exec(rawPmid);
    const normalizedPmid = /^\d+$/.test(rawPmid)
      ? rawPmid
      : prefixedDigits
        ? prefixedDigits[1]
        : rawPmid;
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
  evaluatedModel?: string;
}

export interface ScreeningContext {
  readonly approach?: 'pico' | 'peco';
  readonly rawClinicalQuestion?: string;
  readonly activeFilters?: readonly string[];
  readonly dateRange?: string;
  readonly activePico?: {
    readonly p?: boolean;
    readonly i?: boolean;
    readonly c?: boolean;
    readonly o?: boolean;
  };
  readonly step2ScopeSummary?: readonly string[];
  readonly qualifications?: readonly string[];
  readonly activeNotAxis?: boolean;
}

const UMBRELLA_REVIEW_INTENT_RE =
  /\b(?:umbrella\s+review|overview\s+of\s+(?:systematic\s+)?reviews?|review\s+of\s+(?:systematic\s+)?reviews?|meta[\s-]?epidemiologic(?:al)?|revue\s+parapluie|synth[eè]se\s+de\s+revues\s+syst[eé]matiques)\b/i;

/**
 * Détermine si la revue autorise l'inclusion de littérature secondaire (revues systématiques,
 * méta-analyses, NMA) : vrai uniquement si le filtre `systematic` est coché à l'Étape 1
 * ou si la question clinique demande explicitement une revue parapluie / overview of reviews.
 */
export function allowsSecondaryLiterature(screeningContext?: ScreeningContext): boolean {
  if (!screeningContext) return false;
  const normalizedFilters = (screeningContext.activeFilters ?? [])
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean);
  if (normalizedFilters.includes('systematic')) {
    return true;
  }
  const rawQ = (screeningContext.rawClinicalQuestion || '').trim();
  if (rawQ && UMBRELLA_REVIEW_INTENT_RE.test(rawQ)) {
    return true;
  }
  return false;
}

/**
 * Détermine si le filtre `systematic` est actif de manière exclusive (sans filtre `rct`
 * ni filtre observationnel) : la revue cible alors uniquement des revues systématiques
 * et méta-analyses (excluant les études primaires isolées).
 */
export function isSystematicOnlyScreening(screeningContext?: ScreeningContext): boolean {
  if (!screeningContext) return false;
  const normalizedFilters = (screeningContext.activeFilters ?? [])
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean);
  if (!normalizedFilters.includes('systematic')) {
    return false;
  }
  const hasRct = normalizedFilters.includes('rct');
  const hasObservational = normalizedFilters.some((f) =>
    ['observational', 'cohort', 'case_control', 'epidemiologic'].includes(f)
  );
  return !hasRct && !hasObservational;
}

/**
 * Normalise une borne temporelle de contexte de dépouillement :
 * ignore `'all'` / vide et traduit les raccourcis relatifs (`'5y'`, `'10y'`, `'last5'`, etc.) en plage d'années explicite.
 */
export function normalizeScreeningDateRange(rawDateRange?: string, referenceYear = new Date().getUTCFullYear()): string {
  const clean = (rawDateRange || '').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  if (lower === 'all' || lower === 'none' || lower === 'toutes' || lower === 'aucune') {
    return '';
  }
  const relativeMatch = /^(?:last\s*)?(\d{1,2})\s*y(?:ears?)?$/i.exec(lower) ?? /^last(\d{1,2})$/i.exec(lower);
  if (relativeMatch) {
    const years = Number.parseInt(relativeMatch[1], 10);
    if (Number.isFinite(years) && years > 0) {
      return `${referenceYear - years} – ${referenceYear}`;
    }
  }
  return clean;
}

/**
 * Empreinte déterministe du PICO/PECO et du contexte de dépouillement pour le cache d'idempotence et le Prompt Caching.
 */
export function computePicoFingerprint(
  pico: { p: string; i: string; c: string; o: string; not?: string },
  screeningContext?: ScreeningContext
): string {
  const base = [
    (pico.p || '').trim().toLowerCase(),
    (pico.i || '').trim().toLowerCase(),
    (pico.c || '').trim().toLowerCase(),
    (pico.o || '').trim().toLowerCase(),
    (pico.not || '').trim().toLowerCase()
  ].join('|');

  if (!screeningContext) return base;

  const approach = (screeningContext.approach || '').trim().toLowerCase();
  const rawQ = (screeningContext.rawClinicalQuestion || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const filters = Array.from(
    new Set((screeningContext.activeFilters || []).map((f) => f.trim().toLowerCase()).filter(Boolean))
  ).sort().join(',');
  const dateRange = normalizeScreeningDateRange(screeningContext.dateRange).toLowerCase();
  const activePico = screeningContext.activePico
    ? [
        screeningContext.activePico.p === false ? 'p:0' : 'p:1',
        screeningContext.activePico.i === false ? 'i:0' : 'i:1',
        screeningContext.activePico.c === false ? 'c:0' : 'c:1',
        screeningContext.activePico.o === false ? 'o:0' : 'o:1'
      ].join(',')
    : '';

  const step2Scope = (screeningContext.step2ScopeSummary || [])
    .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean)
    .join(';');
  const qualifications = Array.from(
    new Set((screeningContext.qualifications || []).map((q) => q.trim().toLowerCase()).filter(Boolean))
  ).sort().join(',');
  const activeNot =
    screeningContext.activeNotAxis === true
      ? 'not:1'
      : screeningContext.activeNotAxis === false
        ? 'not:0'
        : '';

  const baseCtxParts = [approach, rawQ, filters, dateRange, activePico];
  const extendedCtxParts = [step2Scope, qualifications, activeNot];
  const ctxSegment = extendedCtxParts.some(Boolean)
    ? [...baseCtxParts, ...extendedCtxParts].join('|')
    : baseCtxParts.join('|');
  return ctxSegment.replace(/\|/g, '') ? `${base}||ctx:${ctxSegment}` : base;
}

const MAX_SCREENING_CACHE_ENTRIES = 5000;
const screeningDecisionCache = new Map<string, BatchScreenItemResult>();

function setBoundedScreeningCache(key: string, value: BatchScreenItemResult): void {
  if (!screeningDecisionCache.has(key) && screeningDecisionCache.size >= MAX_SCREENING_CACHE_ENTRIES) {
    const oldestKey = screeningDecisionCache.keys().next().value;
    if (oldestKey !== undefined) {
      screeningDecisionCache.delete(oldestKey);
    }
  }
  screeningDecisionCache.set(key, value);
}

export function clearAiScreeningCache(): void {
  screeningDecisionCache.clear();
}

export interface BatchScreeningArticleInput {
  readonly id?: string;
  readonly pmid: string;
  readonly doi?: string;
  readonly url?: string;
  readonly source?: string;
  readonly pubDate?: string;
  readonly identifiers?: StudyIdentifiers;
  readonly sources?: readonly BibliographicSource[];
  readonly recordKind?: StudyRecordKind;
  readonly publicationTypes?: readonly string[];
  readonly title: string;
  readonly abstract: string;
  readonly meshHeadings?: string[];
}

/**
 * AGENT DE SCREENING PAR LOTS (Routé strictement sur le tier 'batch' rapide : gpt-6.1-terra -> gpt-6-luna) :
 * Évaluation clinique simultanée des notices avec cache d'idempotence.
 */
export async function aiScreenBatchArticles(
  articles: Array<BatchScreeningArticleInput>,
  pico: { p: string; i: string; c: string; o: string; not?: string },
  abortSignal?: AbortSignal,
  screeningContext?: ScreeningContext
): Promise<BatchScreenItemResult[]> {
  if (abortSignal?.aborted) {
    throw createAbortError();
  }
  if (!articles || articles.length === 0) return [];

  const config = getAiConfig();
  const screenRoleConfig = getRoleModelConfig('screen_batch');
  const { primary: safeBatchPrimary, fallbacks: safeBatchFallbacks } = buildRoleModelCascade(
    'screen_batch',
    config.fastModel
  );

  const picoFp = computePicoFingerprint(pico, screeningContext);
  const candidateCacheModels = Array.from(new Set([safeBatchPrimary, ...safeBatchFallbacks]));
  const cachedResults: BatchScreenItemResult[] = [];
  const uncachedArticles: BatchScreeningArticleInput[] = [];

  for (const art of articles) {
    const artKey = getArticleKey(art);
    let hit: BatchScreenItemResult | undefined;
    for (const candidateModel of candidateCacheModels) {
      hit = screeningDecisionCache.get(`${artKey}::${picoFp}::${candidateModel}`);
      if (hit) break;
    }
    if (hit) {
      cachedResults.push(hit);
    } else {
      uncachedArticles.push(art);
    }
  }

  if (uncachedArticles.length === 0) {
    return cachedResults;
  }

  if (!isOpenAiSecretConfigured()) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const secondaryLiteratureAllowed = allowsSecondaryLiterature(screeningContext);
  const systematicOnlyMode = isSystematicOnlyScreening(screeningContext);

  const studyDesignIncludedDirective = systematicOnlyMode
    ? `   - Mode Revues systématiques / Méta-analyses exclusif : seules les revues systématiques, méta-analyses et méta-analyses en réseau (NMA) portant sur la question clinique sont éligibles au statut "included" ; toute étude primaire isolée (ECR, cohorte, cas-témoins, transversale, série de cas) doit être exclue (exclusionCategory "study_design").`
    : `   - Les essais cliniques randomisés (ECR), études observationnelles analytiques (cohortes, cas-témoins, transversales analytiques) ou études de pharmacovigilance portant sur la question clinique doivent être retenus pour lecture sur texte intégral (les revues systématiques et méta-analyses suivent la directive dédiée du contexte méthodologique ci-dessous).`;

  const SCREENING_STATIC_DIRECTIVES = `Tu es un médecin méthodologiste senior expert en revues systématiques (directives PRISMA 2020 et Cochrane Handbook for Systematic Reviews of Interventions).
Tu assures la pré-sélection rigoureuse sur titres et résumés (Title & Abstract Screening) avec sensibilité clinique maximale et traçabilité reproductible.

DIRECTIVES MÉDICALES D'ÉVALUATION (3 STATUTS : "included", "maybe", "excluded") :
1. STATUT "included" :
   - La population étudiée (P), l'intervention ou l'exposition évaluée (I/E), le comparateur actif nommé (C, lorsqu'un comparateur actif spécifique est exigé), le domaine du critère de jugement cible (O, lorsqu'il est renseigné) et le contexte clinique concordent manifestement avec les critères PICO/PECO de la revue.
   - Exigence sur le critère de jugement (O) : lorsqu'un critère O est renseigné (y compris s'il a été retiré du AND de l'équation), le statut "included" accepte toute mesure clinique validée ou composante directe du domaine O rapportée dans les RÉSULTATS (ex. PSQI, ISI, efficacité/latence/maintien du sommeil pour « qualité du sommeil »), et pas simplement citée dans le contexte / Background. Si un ECR valide concorde sur P/I/C mais que le résumé ne rapporte que des biomarqueurs intermédiaires isolés ou aucun critère de O dans les résultats, classer en "maybe" (ou en "excluded" avec exclusionCategory "outcome" si totalement hors sujet), JAMAIS en "included".
   - Contexte de soins (soins primaires / ambulatoire) : si P mentionne un cadre large de soins primaires ou ambulatoire et que le résumé décrit une étude ambulatoire ou en population générale concordant sur P/I/C/O sans préciser le lieu exact de recrutement, le silence sur le lieu exact ne bloque PAS le statut "included". Si le résumé indique explicitement un cadre hospitalier, tertiaire ou une clinique ultra-spécialisée potentiellement hors soins primaires (ou une population comorbide non visée), classer en "maybe" en signalant ce contexte dans evidenceSnippet.
${studyDesignIncludedDirective}
   - Ne JAMAIS classer en "included" une étude qui compare l'intervention I uniquement à un placebo, à l'absence de traitement ou à une autre classe active lorsqu'un comparateur actif spécifique (C) est exigé, ni une étude centrée exclusivement sur un événement/objectif hors du critère de jugement cible (O).
   - Essais contrôlés randomisés multi-bras (≥ 3 bras) : un essai comportant un bras Intervention (I) éligible et un bras Comparateur (C) éligible distincts reste éligible — ne JAMAIS l'exclure du seul fait de la présence d'un 3e bras supplémentaire.
   - Comparateur abstention / absence de traitement / prise en charge conservatrice (ex. « sans antibiotique », « observation ») : un essai contrôlé contre placebo ou sham (contrôle passif aveuglé) reste pleinement éligible — ne JAMAIS l'exclure pour motif "comparator".
   - Lorsqu'un résumé présente des résultats cliniques pertinents concordant avec tous les critères PICO/PECO exigibles sans critère d'exclusion formel, préférer "included" (ou "maybe" en cas d'ambiguïté résiduelle) plutôt que d'exclure à tort.
2. STATUT "maybe" (À vérifier sur texte intégral — PRINCIPE DE PRÉCAUTION COCHRANE OBLIGATOIRE) :
   - PRINCIPE DE PRÉCAUTION STRICT : en cas de doute ou d'ambiguïté dans le titre/résumé sur un critère PICO/PECO ou sur un bras comparateur, classer impérativement en "maybe" (JAMAIS en "excluded").
   - Toute notice dépourvue de résumé exploitable (résumé absent ou uniquement descriptif) NE DOIT JAMAIS être exclue sur seule absence d'information : la classer impérativement en "maybe", sauf si le titre établit de manière univoque un modèle exclusivement préclinique/animal/in vitro ou un type d'article formellement hors périmètre (éditorial, lettre d'opinion sans données).
   - Notice à résumé tronqué ("abstractTruncated": true) : autoriser "excluded" UNIQUEMENT sur une preuve positive explicite visible dans le titre, les publicationTypes, les meshHeadings ou la portion visible du résumé (ex. modèle animal, revue narrative, comparateur incompatible nommé, population exclue). Ne JAMAIS exclure sur la seule absence d'un critère susceptible de figurer dans la partie tronquée -> classer impérativement en "maybe".
   - RÈGLE COCHRANE ANTI-FAUX-NÉGATIF (SENSIBILITÉ TITRE/RÉSUMÉ) : lorsque le résumé reste compatible avec le PICO mais ne détaille pas les critères secondaires (O muet) ou ne précise pas le bras comparateur (C non précisé), ou lorsqu'un axe est passif/non renseigné, NE JAMAIS exclure par défaut : classer impérativement en "maybe". En revanche, cette prudence NE s'applique PAS lorsque le résumé documente explicitement un comparateur incompatible (ex. placebo seul, traitement de fond commun ou autre classe active sans bras C) ou porte exclusivement sur un critère/objectif sans lien avec O (dans ces cas -> "excluded").
   - Classer également en "maybe" toute étude dont l'intervention, la population, le comparateur ou le critère de jugement reste partiellement ambigu au stade titre/résumé ou nécessite la consultation des tableaux/annexes du texte intégral pour trancher l'éligibilité.
   - Protocoles d'essais sans résultats publiés ("Study protocol", "Rationale and design for...", "Trial design", "Baseline characteristics" sans résultats comparatifs), fiches de registres ClinicalTrials/ICTRP seules et abstracts de congrès isolés ("Conference Abstract", "Meeting Abstract", "Conference Paper") : ne JAMAIS les classer en "included" — les classer en "maybe" par précaution Cochrane (pour vérifier l'existence d'une publication complète de résultats), ou en "excluded" uniquement si le sujet (P/I/C/O) est manifestement hors périmètre.
3. STATUT "excluded" :
   - À n'utiliser QUE lorsqu'une cause d'inéligibilité formelle et certaine est explicitement établie dès le titre, le résumé, les types de publication ou les descripteurs MeSH :
     * modèle exclusivement animal, cellulaire, in vitro ou in silico sans données cliniques humaines ;
     * population clinique incompatible ou visée par un critère d'exclusion formel (NOT) ;
     * intervention ou exposition hors sujet manifeste sans lien avec l'axe I/E : ne pas confondre l'intervention testée (I) avec un traitement antérieur, un critère de stratification (ex. patients naïfs ou réfractaires à I) ou un médicament d'une autre classe pharmacologique — si l'intervention évaluée appartient clairement à une autre classe que I, exclure avec exclusionCategory "intervention" ;
     * bithérapie ou association confondue (exclusionCategory "intervention" ou "comparator") : une association fixe ou bithérapie ajoutant une autre classe thérapeutique dans un seul bras (ex. SGLT2i + DPP-4i vs SU, sans bras SGLT2i seul) est non conforme -> exclure, sauf si l'essai comporte un bras I pur distinct ;
     * traitement de fond ≠ comparateur (exclusionCategory "comparator") : un médicament présent uniquement comme traitement de fond commun aux deux bras (ex. "on metformin + sulfonylurea", "added to SU", ou schéma d'ajout I + C vs C alors que le PICO évalue I vs C) ne valide PAS le comparateur C -> exclure avec exclusionCategory "comparator" ;
     * comparateur incompatible (exclusionCategory "comparator") : lorsque C spécifie un comparateur actif nommé (ex. une classe pharmacologique ou molécule précise), exclure toute étude qui compare I uniquement à un placebo, à l'absence de traitement ou à une autre classe active distincte sans bras C (même si C a été retiré de l'équation booléenne pour préserver la sensibilité) ;
     * comparaison intra-intervention I vs I (exclusionCategory "comparator") : exclure toute étude comparant uniquement deux schémas, doses, durées ou voies d'administration de la même intervention I (ex. antibiotique IV vs oral, 1 jour vs 4 jours) sans bras contrôle / abstention / placebo / comparateur C distinct ;
     * critère de jugement incompatible (exclusionCategory "outcome") : lorsque O précise un événement ou objectif clinique ciblé, exclure toute étude dont le résumé rapporte exclusivement un autre type d'événement, de mécanisme ou d'objectif sans rapport avec O (ex. pharmacovigilance thrombotique pure ou procédure endoscopique thérapeutique sans évaluation du critère préventif O) ;
     * plan d'étude inéligible sans données originales (exclusionCategory "study_design") : exclure les revues narratives de type "Review" sans méthodologie systématique "Systematic Review" / "Meta-Analysis" ni données primaires de cohorte/cas-témoins/transversale/essai (y compris sur une question observationnelle PECO), les commentaires/opinions/éditoriaux/lettres/recommandations/errata et les cas cliniques isolés hors série. Ne JAMAIS classer une revue narrative, un protocole sans résultats, un éditorial ou une recommandation en "included".

TAXONOMIE PRISMA 2020 POUR "exclusionCategory" :
- Si et UNIQUEMENT si status === "excluded", renseigne "exclusionCategory" avec EXACTEMENT l'une de ces 7 clés normalisées :
  * "population" : population humaine non éligible (âge, pathologie, critère d'exclusion NOT avéré).
  * "intervention" : intervention, molécule ou exposition non pertinente par rapport à l'axe I/E.
  * "comparator" : bras comparateur incompatible avec les critères PICO.
  * "outcome" : absence de critère d'intérêt ou critère incompatible malgré vérification complète du résumé.
  * "study_design" : type de document ou plan d'étude exclu (protocole sans résultats, éditorial, lettre, cas isolé, étude purement qualitative hors cadre).
  * "preclinical" : étude animale, in vitro, cellulaire, biochimique ou modèle expérimental non humain.
  * "other" : doublon manifeste, langue/périmètre hors champ ou autre motif documenté.
- Pour status === "included" ou status === "maybe", "exclusionCategory" DOIT impérativement être null.

RÈGLES DE JUSTIFICATION ET DE FORMAT JSON STRICT :
- Renseigne "pmid" en recopiant EXACTEMENT l'identifiant court "idLot" ("1", "2", ...) fourni pour chaque notice du lot utilisateur.
- "evidenceSnippet" : renseigne un extrait court et factuel (<= 12 mots sur une seule ligne sans guillemets doubles internes) pour CHAQUE notice, y compris les notices "included" (ex. "ECR 420 patients, statine vs placebo, MACE rapporté"), "maybe" et "excluded". Ne jamais deviner ni inventer la langue d'une revue ou d'une publication sans mention explicite dans la notice.
- Réponds STRICTEMENT en JSON valide conforme au schéma { "results": [ { "pmid": "1", "status": "included", "exclusionCategory": null, "evidenceSnippet": "ECR 420 patients, statine vs placebo, MACE rapporté" } ] }.

${UNTRUSTED_RECORDS_SECURITY_DIRECTIVE}`;

  const contextLines: string[] = [];
  if (screeningContext?.approach) {
    contextLines.push(
      `- Cadre méthodologique actif : ${
        screeningContext.approach === 'peco'
          ? 'PECO (Étude observationnelle / Étiologique / Exposition)'
          : 'PICO (Étude interventionnelle / Thérapeutique)'
      }`
    );
  }
  const cleanRawQuestion = (screeningContext?.rawClinicalQuestion || '').replace(/\s+/g, ' ').trim();
  if (cleanRawQuestion) {
    contextLines.push(
      `- Question clinique complète formulée par le clinicien : ${JSON.stringify(truncateUntrustedText(cleanRawQuestion, 600))}`,
      `  -> DIRECTIVE IMPÉRATIVE : appliquer toutes les exclusions explicites de population, d'intervention ou de contexte figurant dans cette question clinique (ex. clauses "(hors ...)", "(sauf ...)", "à l'exclusion de..."), même si elles ont été retirées de l'axe P pour la construction de l'équation PubMed.`
    );
  }
  const normalizedFilters = Array.from(
    new Set((screeningContext?.activeFilters || []).map((f) => f.trim().toLowerCase()).filter(Boolean))
  );
  if (systematicOnlyMode) {
    contextLines.push(
      `- Littérature secondaire autorisée (filtre Revues systématiques / Méta-analyses exclusif actif) : cette revue cible EXCLUSIVEMENT des revues systématiques, méta-analyses et méta-analyses en réseau (NMA) pertinentes portant sur le PICO (statut "included"). Exclure impérativement (status "excluded", exclusionCategory "study_design") toute étude primaire isolée (ECR, cohorte, étude cas-témoins, étude transversale, série de cas) ainsi que les revues narratives sans méthode systématique.`
    );
  } else if (secondaryLiteratureAllowed) {
    contextLines.push(
      `- Littérature secondaire autorisée (filtre Revues systématiques / Méta-analyses ou revue parapluie actif) : les revues systématiques, méta-analyses et méta-analyses en réseau (NMA) pertinentes portant sur le PICO sont éligibles au statut "included". Les revues narratives sans méthode systématique restent exclues.`
    );
  } else {
    contextLines.push(
      `- Revue d'études primaires (filtre Revues systématiques / Méta-analyses NON coché) : exclure impérativement (status "excluded", exclusionCategory "study_design") les revues systématiques, méta-analyses, méta-analyses en réseau (NMA) et revues narratives / Seminars dépourvues de nouvelles données primaires originales (même lorsque le sujet concorde avec le PICO ; elles ne relèvent que du recoupement bibliographique / snowballing).`
    );
  }
  if (normalizedFilters.length > 0) {
    contextLines.push(`- Filtres méthodologiques actifs : ${JSON.stringify(normalizedFilters)}`);
    const hasRctFilter = normalizedFilters.includes('rct');
    const hasObservationalFilter = normalizedFilters.some((f) =>
      ['observational', 'cohort', 'case_control', 'epidemiologic'].includes(f)
    );
    if (hasRctFilter && !hasObservationalFilter) {
      contextLines.push(
        secondaryLiteratureAllowed
          ? `  -> RESTRICTION DE PLAN D'ÉTUDE ACTIVE (ECR / Revues systématiques uniquement) : par dérogation à la tolérance observationnelle ci-dessus, exclure impérativement (status "excluded", exclusionCategory "study_design") les études observationnelles non randomisées (cohortes, cas-témoins, transversales, pharmacovigilance, séries de cas).`
          : `  -> RESTRICTION DE PLAN D'ÉTUDE ACTIVE (ECR UNIQUEMENT) : par dérogation à la tolérance observationnelle ci-dessus, exclure impérativement (status "excluded", exclusionCategory "study_design") tout plan non randomisé (cohortes observationnelles, études cas-témoins, études transversales, études de pharmacovigilance, séries de cas).`
      );
    }
  }
  if (screeningContext?.activePico) {
    const nonDiscriminantAxes: string[] = [];
    const queryOmittedClinicalAxes: string[] = [];
    const cleanP = (pico.p || '').trim();
    const cleanC = (pico.c || '').trim();
    const cleanO = (pico.o || '').trim();
    const isGenericPopulation =
      !cleanP ||
      /^(?:non\s+sp[ée]cifi[ée]e?|not\s+specified|aucune?|none|all\s+populations?|toutes?\s+populations?|population\s+g[ée]n[ée]rale|general\s+population)$/i.test(
        cleanP
      );

    if (screeningContext.activePico.p === false) {
      if (!isGenericPopulation) {
        queryOmittedClinicalAxes.push('P');
      } else {
        nonDiscriminantAxes.push('P');
      }
    }
    if (screeningContext.activePico.i === false) {
      nonDiscriminantAxes.push('I/E');
    }
    if (screeningContext.activePico.c === false) {
      if (cleanC && !isPassiveComparatorConcept(cleanC)) {
        queryOmittedClinicalAxes.push('C');
      } else {
        nonDiscriminantAxes.push('C');
      }
    }
    if (screeningContext.activePico.o === false) {
      if (cleanO) {
        queryOmittedClinicalAxes.push('O');
      } else {
        nonDiscriminantAxes.push('O');
      }
    }

    if (queryOmittedClinicalAxes.length > 0) {
      const incompatibilityExamples: string[] = [];
      if (queryOmittedClinicalAxes.includes('P')) {
        incompatibilityExamples.push(
          'population clinique incompatible avec P (ex. âge, pathologie ou contexte hors périmètre) -> exclusionCategory "population"'
        );
      }
      if (queryOmittedClinicalAxes.includes('C')) {
        incompatibilityExamples.push(
          'comparateur placebo seul ou autre bras incompatible au lieu du comparateur actif C -> exclusionCategory "comparator"'
        );
      }
      if (queryOmittedClinicalAxes.includes('O')) {
        incompatibilityExamples.push(
          'critère de jugement exclusivement hors périmètre -> exclusionCategory "outcome"'
        );
      }
      contextLines.push(
        `- Axes retirés du AND de l'équation électronique pour la sensibilité mais ACTIFS dans le protocole clinique au dépouillement : ${queryOmittedClinicalAxes.join(', ')}`,
        `  -> DIRECTIVE IMPÉRATIVE : ces critères restent pleinement exigibles à la sélection ! En cas d'incompatibilité manifeste établie dans le résumé (ex. ${incompatibilityExamples.join(' ; ')}), classer en "excluded". En cas de simple non-mention dans le résumé, appliquer la prudence Cochrane ("maybe").`
      );
    }
    if (nonDiscriminantAxes.length > 0) {
      contextLines.push(
        `- Axes PICO/PECO désactivés ou passifs (non discriminants au stade titre/résumé — ne jamais exclure sur leur absence) : ${nonDiscriminantAxes.join(', ')}`
      );
    }
  }
  const cleanStep2Scope = (screeningContext?.step2ScopeSummary || [])
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 6);
  if (cleanStep2Scope.length > 0) {
    contextLines.push(
      `- Périmètre terminologique validé à l'Étape 2 (descripteurs MeSH, classes BDPM/ATC, DCI et synonymes retenus) :`,
      ...cleanStep2Scope.map((line) => `  * ${truncateUntrustedText(line, 260)}`)
    );
  }
  const cleanQualifications = Array.from(
    new Set((screeningContext?.qualifications || []).map((q) => q.trim()).filter(Boolean))
  ).slice(0, 10);
  if (cleanQualifications.length > 0) {
    contextLines.push(
      `- Qualificateurs / angles d'analyse actifs (Étape 2) : ${JSON.stringify(cleanQualifications)}`
    );
  }
  if (screeningContext?.activeNotAxis === true && (pico.not || '').trim()) {
    contextLines.push(
      `- Axe d'exclusion NOT actif à l'Étape 2 : appliquer strictement les exclusions configurées dans NOT lors du tri.`
    );
  }
  const cleanDateRange = normalizeScreeningDateRange(screeningContext?.dateRange);
  if (cleanDateRange) {
    contextLines.push(
      `- Bornes temporelles configurées : ${JSON.stringify(cleanDateRange)}`,
      `  -> Utiliser le champ "pubDate" de chaque notice uniquement pour contrôler cette fenêtre temporelle active ; si "pubDate" est clairement hors fenêtre, exclure avec exclusionCategory "other". En l'absence de date exploitable, ne pas exclure.`
    );
  }

  const contextSection =
    contextLines.length > 0
      ? `\n\nCONTEXTE MÉTHODOLOGIQUE DE LA REVUE :\n${contextLines.join('\n')}`
      : '';

  const cleanComparatorForHeader = (pico.c || '').trim();
  const hasPassiveNamedComparator =
    cleanComparatorForHeader.length > 0 && isPassiveComparatorConcept(cleanComparatorForHeader);
  const hasMandatoryActiveComparator =
    cleanComparatorForHeader.length > 0 && !hasPassiveNamedComparator;
  const cleanOutcomeForHeader = (pico.o || '').trim();

  const comparatorHeaderLine = hasMandatoryActiveComparator
    ? `- Comparateur actif OBLIGATOIRE (C) : ${JSON.stringify(cleanComparatorForHeader)} — exigible au dépouillement (exclure avec "comparator" si l'étude compare I uniquement à placebo, sans traitement ou autre classe active sans bras C ; "maybe" uniquement si le comparateur n'est pas précisé)`
    : hasPassiveNamedComparator
      ? `- Comparateur passif / abstention (C) : ${JSON.stringify(cleanComparatorForHeader)} — un bras placebo ou sham constitue la forme aveuglée standard d'une prise en charge sans I et satisfait pleinement le comparateur C (ne JAMAIS exclure pour "comparator" un essai I vs placebo ou I vs sham) ; en revanche, exclure avec "comparator" tout essai comparant uniquement deux modalités de I (I vs I : doses, durées ou voies d'administration) sans bras sans-I / observation / placebo.`
      : `- Comparateur (C) : "Non spécifié"`;

  const outcomeHeaderLine = cleanOutcomeForHeader
    ? `- Critère de jugement cible (O) : ${JSON.stringify(cleanOutcomeForHeader)} — exigible au dépouillement ("included" exige qu'au moins un critère O ou une composante directe de O soit évalué dans les RÉSULTATS, pas seulement cité en Background ; "maybe" si O n'est pas détaillé ou si seuls des biomarqueurs intermédiaires sont rapportés ; "excluded" avec "outcome" si le résumé porte exclusivement sur un critère/objectif sans rapport avec O)`
    : `- Critère de jugement (O) : "Non spécifié"`;

  const system = `${SCREENING_STATIC_DIRECTIVES}

CRITÈRES D'ÉLIGIBILITÉ PICO/PECO DE LA REVUE :
- Population cible (P) : ${JSON.stringify(pico.p || 'Non spécifié')}
- Intervention / Exposition cible (I/E) : ${JSON.stringify(pico.i || 'Non spécifié')}
${comparatorHeaderLine}
${outcomeHeaderLine}
- Critères d'exclusion formels (NOT) : ${JSON.stringify(pico.not || 'Aucun')}${contextSection}`;

  const untrustedPayload = {
    records: uncachedArticles.map((a, idx) => {
      const { cleaned: cleanedAbstract } = cleanAbstractTextForLlm(a.abstract || '');
      const compressedAbstract = compressAbstractForLlm(a.abstract || '', 3000);
      const finalAbstract = truncateUntrustedText(compressedAbstract, 3200);
      const abstractTruncated =
        cleanedAbstract.length > 3000 ||
        compressedAbstract !== cleanedAbstract ||
        finalAbstract.includes('[…]');
      return {
        idLot: String(idx + 1),
        title: truncateUntrustedText(a.title, 250),
        abstract: finalAbstract,
        abstractTruncated,
        ...(a.pubDate && a.pubDate.trim() ? { pubDate: truncateUntrustedText(a.pubDate, 32) } : {}),
        ...(a.source && a.source.trim() ? { source: truncateUntrustedText(a.source, 100) } : {}),
        publicationTypes: (a.publicationTypes || []).slice(0, 4).map((pt) => truncateUntrustedText(pt, 80)),
        meshHeadings: (a.meshHeadings || []).slice(0, 8).map((mh) => truncateUntrustedText(mh, 120)),
        isTrialRegistryOrProtocol: isTrialRegistryOrProtocolRecord(a)
      };
    })
  };

  const prompt = `Évalue uniquement les notices bibliographiques ci-dessous. Pour chaque notice, recopie exactement son "idLot" ("1".."${uncachedArticles.length}") dans le champ "pmid" du JSON.

${buildUntrustedRecordsBlock(untrustedPayload)}`;

  let rawResponse = '';
  let actualModelUsed: string | null = null;
  try {
    const result = await callOpenAiStructured<unknown>(
      {
        model: safeBatchPrimary,
        fallbackModels: safeBatchFallbacks,
        systemPrompt: system,
        prompt,
        jsonSchema: SCREENING_JSON_SCHEMA,
        reasoningEffort: screenRoleConfig.reasoningEffort,
        maxCompletionTokens: screenRoleConfig.maxCompletionTokens,
        timeoutMs: screenRoleConfig.timeoutMs,
        promptCacheKey: buildPromptCacheKey('meshcraft:screen:v3', picoFp),
        role: 'screen_batch',
        abortSignal
      },
      (raw) => extractJsonFromLlmResponse(raw)
    );
    rawResponse = result.rawText;
    actualModelUsed = result.modelUsed || safeBatchPrimary;
  } catch (err: unknown) {
    if (isExternalAbortError(err, abortSignal)) {
      throw createAbortError();
    }
    if (err instanceof OpenAiAuthError) {
      throw new OpenAiAuthError(mapErrorToUserMessage(err));
    }
    if (err instanceof OpenAiFatalRequestError) {
      throw new OpenAiFatalRequestError(mapErrorToUserMessage(err), err.status);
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
        (a) => getArticleKey(a) === rawKey || (Boolean(a.id) && a.id === rawKey)
      );

      if (!matchedArticle && /^\d{1,3}$/.test(rawKey)) {
        const batchIdx = Number.parseInt(rawKey, 10) - 1;
        if (batchIdx >= 0 && batchIdx < uncachedArticles.length) {
          matchedArticle = uncachedArticles[batchIdx];
        }
      }

      if (!matchedArticle) {
        matchedArticle = uncachedArticles.find(
          (a) => Boolean(a.pmid) && a.pmid.trim() === rawKey
        );
      }

      if (!matchedArticle) continue;
      const canonicalKey = getArticleKey(matchedArticle);
      if (matchedKeys.has(canonicalKey)) continue;
      matchedKeys.add(canonicalKey);

      const finalItem: BatchScreenItemResult = {
        ...cleanItem,
        recordId: canonicalKey,
        pmid: matchedArticle.pmid?.trim() || canonicalKey,
        ...(actualModelUsed ? { evaluatedModel: actualModelUsed } : {})
      };
      if (actualModelUsed) {
        setBoundedScreeningCache(`${canonicalKey}::${picoFp}::${actualModelUsed}`, finalItem);
      }
      mappedResults.push(finalItem);
    }

    if (mappedResults.length > 0) {
      return [...cachedResults, ...mappedResults];
    }
  }

  throw new ScreeningJsonParseError("La réponse du modèle IA n'a pas pu être interprétée comme un JSON de dépouillement valide.");
}
