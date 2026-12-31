/**
 * Service métier de préparation d'enregistrement PROSPERO 2025/2026 (Lot B).
 *
 * Séparation stricte :
 * 1. `buildDeterministicProsperoData` : 100 % déterministe (0 appel LLM), alimenté par PICO,
 *    paramètres de recherche, descripteurs MeSH validés (HeTOP/NCBI, hors axe NOT),
 *    équations effectives et avancement réel du screening/RoB.
 * 2. `generateProsperoEnglishDraft` : appel LLM structuré unique (`callOpenAiStructured`,
 *    JSON Schema strict: true) pour la traduction/structuration anglaise des champs narratifs.
 *
 * RÈGLE CRITIQUE DE PERSISTANCE (`reviewStorageService.ts` `SENSITIVE_KEY_PATTERN`) :
 * Aucune propriété de `ProsperoDraftRecord` ni de ses sous-objets ne contient `key`, `token`,
 * `secret`, `password` ou `credentials` dans son nom (utilisation de `topicTags`, jamais `keywords`).
 */

import {
  isMappedBlockActive,
  resolveEffectiveDateBounds,
  type MappedBlock,
  type PicoInputs,
  type PipelineSettings
} from './multiAgentWorkflow';
import { isOpenAiSecretConfigured } from './secretsService';
import {
  OpenAiAuthError,
  OpenAiJsonSchemaSpec,
  OpenAiParseError,
  callOpenAiStructured
} from './openAiClient';
import { buildRoleModelCascade, getRoleModelConfig } from './modelRegistry';
import {
  extractJsonFromLlmResponse,
  mapErrorToUserMessage
} from './localAiService';

export interface ProsperoReviewProgress {
  readonly corpusLoadedCount: number;
  readonly totalScreened: number;
  readonly robEvaluatedCount: number;
}

export interface ProsperoAiFields {
  readonly reviewTitle: string;
  readonly conditionTags: readonly string[];
  readonly conditionClarification: string;
  readonly rationaleTemplate: string;
  readonly reviewObjectives: string;
  readonly topicTags: readonly string[];
  readonly populationInclusion: string;
  readonly populationExclusion: string;
  readonly interventionTags: readonly string[];
  readonly interventionInclusion: string;
  readonly interventionExclusion: string;
  readonly comparatorTags: readonly string[];
  readonly comparatorInclusion: string;
  readonly comparatorExclusion: string;
  readonly studyDesignIncluded: string;
  readonly studyDesignExcluded: string;
  readonly context: string;
  readonly mainOutcomes: string;
  readonly additionalOutcomes: string;
}

export interface ProsperoDraftRecord {
  readonly generatedAt: string;
  readonly sourceFingerprint: string;
  readonly modelUsed: string;
  readonly fields: ProsperoAiFields;
}

export interface ProsperoWordLimit {
  readonly min: number;
  readonly max: number;
}

export const PROSPERO_WORD_LIMITS = {
  reviewTitle: { min: 5, max: 30 },
  conditionClarification: { min: 0, max: 200 },
  rationaleTemplate: { min: 5, max: 250 },
  reviewObjectives: { min: 10, max: 200 },
  populationInclusion: { min: 5, max: 200 },
  populationExclusion: { min: 0, max: 200 },
  interventionInclusion: { min: 0, max: 200 },
  interventionExclusion: { min: 0, max: 200 },
  comparatorInclusion: { min: 0, max: 200 },
  comparatorExclusion: { min: 0, max: 200 },
  studyDesignIncluded: { min: 0, max: 250 },
  studyDesignExcluded: { min: 0, max: 150 },
  context: { min: 5, max: 250 },
  mainOutcomes: { min: 5, max: 250 },
  additionalOutcomes: { min: 0, max: 300 },
  selectionProcessNote: { min: 0, max: 250 },
  reportingBiasNote: { min: 0, max: 50 },
  certaintyAssessmentNote: { min: 5, max: 250 },
  plannedSynthesisNote: { min: 30, max: 500 },
  originalLanguageNote: { min: 0, max: 250 }
} as const satisfies Record<string, ProsperoWordLimit>;

export type ProsperoStageStatus = 'Not started' | 'Started' | 'Completed';

export interface DeterministicProsperoData {
  readonly sourceFingerprint: string;
  readonly section1: {
    readonly reviewType: string;
    readonly country: string;
    readonly defaultConditionTags: readonly string[];
  };
  readonly section2: {
    readonly defaultInterventionTags: readonly string[];
    readonly defaultComparatorTags: readonly string[];
    readonly hasComparator: boolean;
    readonly comparatorMode: string;
    readonly studyDesignCheckboxes: readonly string[];
  };
  readonly section3: {
    readonly prosperoPortalUrl: string;
    readonly antecedentQueryTerms: string;
    readonly similarRecordsRecommendation: string;
  };
  readonly section6: {
    readonly unpublishedStudies: readonly string[];
    readonly unpublishedOptionalNote: string;
    readonly includeUnpublishedRecommended: boolean;
    readonly mainSources: readonly string[];
    readonly searchStrategyCaveats: readonly string[];
    readonly hasLanguageRestriction: boolean;
    readonly languageRestrictions: string;
    readonly hasDateRestriction: boolean;
    readonly dateStartBound: string | null;
    readonly dateEndBound: string | null;
    readonly dateRestrictions: string;
    readonly linkToSearchStrategy: string;
    readonly selectionProcess: string;
    readonly selectionProcessNote: string;
  };
  readonly section7: {
    readonly assessed: boolean;
    readonly tools: readonly string[];
    readonly assessors: string;
    readonly reportingBiasNote: string;
    readonly certaintyAssessmentNote: string;
  };
  readonly section9: {
    readonly recommendedSynthesisOption: string;
    readonly plannedSynthesisNote: string;
  };
  readonly section10: {
    readonly stages: {
      readonly pilotWork: ProsperoStageStatus;
      readonly formalSearching: ProsperoStageStatus;
      readonly screening: ProsperoStageStatus;
      readonly dataExtraction: ProsperoStageStatus;
      readonly riskOfBias: ProsperoStageStatus;
      readonly dataSynthesis: ProsperoStageStatus;
    };
    readonly hasProspectiveWarning: boolean;
    readonly status: string;
    readonly publicationIntent: string;
    readonly suggestedLanguages: readonly string[];
  };
  readonly section12: {
    readonly originalLanguageNote: string;
    readonly meshHeadings: readonly string[];
  };
  readonly effectiveQueries: {
    readonly pubmedQuery: string;
    readonly embaseQuery: string;
    readonly cochraneQuery: string;
  };
}

export interface BuildProsperoDataParams {
  readonly picoInputs: PicoInputs;
  readonly rawClinicalQuestion?: string;
  readonly settings?: PipelineSettings;
  readonly mappedBlocks: readonly MappedBlock[];
  readonly pubmedQuery: string;
  readonly embaseQuery?: string;
  readonly cochraneQuery?: string;
  readonly selectedDatabases?: readonly ('pubmed' | 'embase' | 'cochrane')[];
  readonly importedSources?: readonly ('pubmed' | 'embase' | 'cochrane_reviews' | 'cochrane_central' | 'other_ris')[];
  readonly reviewProgress: ProsperoReviewProgress;
}

const PROSPERO_PORTAL_URL = 'https://www.crd.york.ac.uk/prospero/';

export function countWords(text: string): number {
  const trimmed = (text || '').trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function isWithinProsperoWordLimit(text: string, limit: ProsperoWordLimit): boolean {
  const count = countWords(text);
  return count >= limit.min && count <= limit.max;
}

function hashFnv1a64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (code + (i & 0xff)) & 0xffff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function computeProsperoSourceFingerprint(params: {
  readonly picoInputs: PicoInputs;
  readonly rawClinicalQuestion?: string;
  readonly settings?: PipelineSettings;
  readonly pubmedQuery: string;
  readonly embaseQuery?: string;
  readonly cochraneQuery?: string;
}): string {
  const payload = JSON.stringify({
    p: (params.picoInputs.p || '').trim(),
    i: (params.picoInputs.i || '').trim(),
    c: (params.picoInputs.c || '').trim(),
    o: (params.picoInputs.o || '').trim(),
    not: (params.picoInputs.not || '').trim(),
    rawClinicalQuestion: (params.rawClinicalQuestion || '').trim(),
    approach: params.settings?.approach ?? 'pico',
    activePico: params.settings?.activePico ?? null,
    pubmedQuery: (params.pubmedQuery || '').trim(),
    embaseQuery: (params.embaseQuery || '').trim(),
    cochraneQuery: (params.cochraneQuery || '').trim(),
    filters: [...(params.settings?.filters ?? [])].sort(),
    dateRange: params.settings?.dateRange?.enabled
      ? {
          startDate: params.settings.dateRange.startDate ?? '',
          endDate: params.settings.dateRange.endDate ?? '',
          startYear: params.settings.dateRange.startYear ?? '',
          endYear: params.settings.dateRange.endYear ?? ''
        }
      : null
  });
  return hashFnv1a64Hex(payload);
}

export function isPecoExposureReview(settings?: PipelineSettings): boolean {
  if (settings?.approach === 'peco') return true;
  if (settings?.approach === 'pico') return false;
  const quals = settings?.qualifications;
  if (!quals) return false;
  const iRole = quals.i?.axisRole;
  const oRole = quals.o?.axisRole;
  if (iRole === 'iatrogenic_generic' || oRole === 'induced_syndrome') {
    return true;
  }
  const subheadings = [
    ...(quals.i?.impliedSubheadings ?? []),
    ...(quals.o?.impliedSubheadings ?? []),
    ...(quals.p?.impliedSubheadings ?? [])
  ].map((s) => s.trim().toLowerCase());
  return subheadings.some((s) =>
    ['chemically induced', 'adverse effects', 'toxicity', 'poisoning', 'etiology'].includes(s)
  );
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isDescriptorPresentInPubMedQuery(descriptor: string, pubmedQuery: string): boolean {
  const cleanDesc = descriptor.trim();
  const cleanQuery = pubmedQuery.trim();
  if (!cleanDesc || !cleanQuery) return true;
  const escaped = escapeRegExpLiteral(cleanDesc);
  const meshPattern = new RegExp(`"${escaped}"(?:\\s*\\[(?:mesh|majr)(?::noexp)?\\]|\\/)`, 'i');
  return meshPattern.test(cleanQuery);
}

const EXPLICIT_NO_COMPARATOR_RE =
  /^(?:aucun(?:\s+comparateur|\s+contr[ôo]le)?|pas\s+de\s+(?:comparateur|contr[ôo]le)|sans\s+(?:comparateur|contr[ôo]le)|no\s+(?:comparator|control)s?|none(?:\s+specified)?|n\/a|non\s+applicable|sans\s+objet)$/i;

export function isExplicitNoComparatorText(rawText?: string): boolean {
  const clean = (rawText || '').trim();
  if (!clean) return true;
  return EXPLICIT_NO_COMPARATOR_RE.test(clean);
}

function dedupeOrderedStrings(items: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const clean = (item || '').trim();
    if (!clean || /^concept-libre$/i.test(clean)) continue;
    const norm = clean.toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(clean);
    }
  }
  return out;
}

function getCochraneExcludedOnlyDescriptors(block: MappedBlock): Set<string> {
  const excludedOnly = new Set<string>();
  const groups = block.structuredAxis?.groups;
  if (!groups || groups.length === 0) return excludedOnly;

  const activeDescs = new Set<string>();
  const excludedDescs = new Set<string>();
  for (const g of groups) {
    for (const d of g.meshDescriptors || []) {
      const norm = d.trim().toLowerCase();
      if (!norm) continue;
      if (g.excludedByCochraneDefault) {
        excludedDescs.add(norm);
      } else {
        activeDescs.add(norm);
      }
    }
  }
  for (const norm of excludedDescs) {
    if (!activeDescs.has(norm)) {
      excludedOnly.add(norm);
    }
  }
  return excludedOnly;
}

interface ExtractDescriptorsOptions {
  readonly activePico?: PipelineSettings['activePico'];
  readonly pubmedQuery?: string;
  readonly requireActiveAndInQuery?: boolean;
}

export function extractValidatedDescriptorsFromBlocks(
  blocks: readonly MappedBlock[],
  targetAxis?: 'P' | 'I' | 'C' | 'O',
  options?: ExtractDescriptorsOptions
): string[] {
  const isOfficialMeshId = (id?: string): boolean =>
    Boolean(id && /^D\d+$/i.test(id.trim()));
  const isPlaceholderMeshId = (id?: string): boolean =>
    !id || /^(?:concept-|custom$)/i.test(id.trim());
  const requireParity = Boolean(options?.requireActiveAndInQuery);
  const pubmedQuery = (options?.pubmedQuery || '').trim();

  const collected: string[] = [];
  for (const block of blocks) {
    const axisUpper = String(block.picoType || '').toUpperCase();
    // Règle d'exclusion stricte : ne jamais inclure les blocs NOT
    if (axisUpper === 'NOT') continue;
    if (targetAxis && axisUpper !== targetAxis) continue;
    if (!isMappedBlockActive(block)) continue;

    if (requireParity && options?.activePico) {
      const axisKey = axisUpper.toLowerCase() as 'p' | 'i' | 'c' | 'o';
      if (options.activePico[axisKey] === false) continue;
    }

    const excludedOnly = getCochraneExcludedOnlyDescriptors(block);

    if (Array.isArray(block.descriptors) && block.descriptors.length > 0) {
      for (const desc of block.descriptors) {
        const label = (desc?.descriptor || '').trim();
        if (!label || /^concept-libre$/i.test(label)) continue;
        if (excludedOnly.has(label.toLowerCase())) continue;
        const meshId = (desc?.meshId || '').trim();
        if (!targetAxis) {
          // Section 12.3 & PDF : exiger strictement un descripteur officiel NLM Dxxxxxx
          if (!isOfficialMeshId(meshId)) continue;
        } else if (isPlaceholderMeshId(meshId)) {
          continue;
        }
        if (requireParity && pubmedQuery && !isDescriptorPresentInPubMedQuery(label, pubmedQuery)) {
          continue;
        }
        collected.push(label);
      }
    } else if (block.descriptor && !/^concept-libre$/i.test(block.descriptor.trim())) {
      const label = block.descriptor.trim();
      if (excludedOnly.has(label.toLowerCase())) continue;
      const blockMeshId = (block.meshId || '').trim();
      if (!targetAxis) {
        if (!isOfficialMeshId(blockMeshId)) continue;
      } else if (isPlaceholderMeshId(blockMeshId)) {
        continue;
      }
      if (requireParity && pubmedQuery && !isDescriptorPresentInPubMedQuery(label, pubmedQuery)) {
        continue;
      }
      collected.push(label);
    }
  }
  return dedupeOrderedStrings(collected);
}

function resolveActivePicoInputs(
  pico: PicoInputs,
  activePico?: PipelineSettings['activePico']
): {
  readonly p: string;
  readonly queryP: string;
  readonly i: string;
  readonly c: string;
  readonly queryC: string;
  readonly o: string;
  readonly queryO: string;
  readonly not: string;
  readonly queryNot: string;
  readonly isPActive: boolean;
  readonly isCActive: boolean;
  readonly isOActive: boolean;
  readonly isNotActive: boolean;
} {
  const isPActive = activePico ? Boolean(activePico.p) : true;
  const isIActive = activePico ? Boolean(activePico.i) : true;
  const isCActive = activePico ? Boolean(activePico.c) : true;
  const isOActive = activePico ? Boolean(activePico.o) : true;
  const isNotActive = activePico ? Boolean(activePico.not) : true;
  const cleanP = (pico.p || '').trim();
  const cleanC = (pico.c || '').trim();
  const cleanO = (pico.o || '').trim();
  const cleanNot = (pico.not || '').trim();
  return {
    // Conformément à Cochrane / PRESS : tous les critères cliniques renseignés (P, C, O, NOT) restent
    // présents dans le protocole clinique PROSPERO même lorsqu'ils sont retirés de l'équation booléenne
    // (`isPActive === false`, `isCActive === false`, `isOActive === false`, `isNotActive === false`).
    p: cleanP,
    queryP: isPActive ? cleanP : '',
    i: isIActive ? (pico.i || '').trim() : '',
    c: cleanC,
    queryC: isCActive ? cleanC : '',
    o: cleanO,
    queryO: isOActive ? cleanO : '',
    not: cleanNot,
    queryNot: isNotActive ? cleanNot : '',
    isPActive,
    isCActive,
    isOActive,
    isNotActive
  };
}

function buildOriginalLanguageNote(
  pico: PicoInputs,
  activePico?: PipelineSettings['activePico']
): string {
  const active = resolveActivePicoInputs(pico, activePico);
  const parts: string[] = [];
  if (active.p) parts.push(`Population : ${active.p}`);
  if (active.i) parts.push(`Intervention/Exposition : ${active.i}`);
  if (active.c) parts.push(`Comparateur : ${active.c}`);
  if (active.o) parts.push(`Critères de jugement : ${active.o}`);
  if (active.not) parts.push(`Exclusions (NOT) : ${active.not}`);
  const summary = parts.length > 0 ? parts.join(' ; ') : 'Non renseigné';
  return `Original language review topic (French): ${summary}.`;
}

/**
 * Constructeur 100 % déterministe (0 appel LLM) du dossier PROSPERO 2025/2026.
 */
export function buildDeterministicProsperoData(
  params: BuildProsperoDataParams
): DeterministicProsperoData {
  const pubmedQuery = (params.pubmedQuery || '').trim();
  const embaseQuery = (params.embaseQuery || '').trim();
  const cochraneQuery = (params.cochraneQuery || '').trim();
  const blocks = params.mappedBlocks || [];
  const settings = params.settings;
  const pico = params.picoInputs;
  const activePicoResolved = resolveActivePicoInputs(pico, settings?.activePico);
  const progress = params.reviewProgress;

  const sourceFingerprint = computeProsperoSourceFingerprint({
    picoInputs: pico,
    rawClinicalQuestion: params.rawClinicalQuestion,
    settings,
    pubmedQuery,
    embaseQuery,
    cochraneQuery
  });

  const hasComparator =
    Boolean(activePicoResolved.c) && !isExplicitNoComparatorText(activePicoResolved.c);
  const defaultConditionTags = extractValidatedDescriptorsFromBlocks(blocks, 'P');
  const defaultInterventionTags = extractValidatedDescriptorsFromBlocks(blocks, 'I');
  const defaultComparatorTags = hasComparator
    ? extractValidatedDescriptorsFromBlocks(blocks, 'C')
    : [];
  const parityOpts: ExtractDescriptorsOptions = {
    activePico: settings?.activePico,
    pubmedQuery,
    requireActiveAndInQuery: true
  };
  const meshHeadings = extractValidatedDescriptorsFromBlocks(blocks, undefined, parityOpts);

  const comparatorMode = hasComparator
    ? 'This review compares intervention(s) with a control or other intervention(s)'
    : 'This review does not have any comparator(s) or control(s)';

  const filters = settings?.filters ?? [];
  const isPeco = isPecoExposureReview(settings);
  const isSystematicOnly = filters.includes('systematic') && !filters.includes('rct');
  const isUmbrellaReview = isSystematicOnly && !isPeco;
  const studyDesignCheckboxes: string[] = isUmbrellaReview
    ? ['Systematic reviews and meta-analyses']
    : filters.includes('rct') && filters.includes('systematic')
      ? ['Randomised studies', 'Systematic reviews and meta-analyses']
      : filters.includes('rct')
        ? ['Randomised studies']
        : isPeco
          ? ['Non-randomised studies']
          : ['Randomised studies', 'Non-randomised studies'];

  const activeQueryConditionTags = extractValidatedDescriptorsFromBlocks(blocks, 'P', parityOpts);
  const activeQueryInterventionTags = extractValidatedDescriptorsFromBlocks(blocks, 'I', parityOpts);
  const antecedentTermsList = dedupeOrderedStrings([
    ...activeQueryConditionTags.slice(0, 3),
    ...activeQueryInterventionTags.slice(0, 3)
  ]);
  const antecedentQueryTerms =
    antecedentTermsList.length > 0
      ? antecedentTermsList.join(' AND ')
      : [activePicoResolved.p, activePicoResolved.i].filter(Boolean).join(' AND ');

  const selectedDbSet =
    params.selectedDatabases && params.selectedDatabases.length > 0
      ? new Set(params.selectedDatabases)
      : null;
  const importedSourceSet = new Set(params.importedSources ?? []);
  const embaseImported = importedSourceSet.has('embase');
  const cochraneImported =
    importedSourceSet.has('cochrane_central') || importedSourceSet.has('cochrane_reviews');

  const mainSources: string[] = [];
  const cleanSourceNames: string[] = [];
  if (pubmedQuery && (!selectedDbSet || selectedDbSet.has('pubmed'))) {
    mainSources.push('PubMed');
    cleanSourceNames.push('PubMed');
  }
  if (embaseQuery && (!selectedDbSet || selectedDbSet.has('embase'))) {
    mainSources.push(
      embaseImported || selectedDbSet?.has('embase')
        ? 'Embase'
        : 'Embase [translated strategy ready - Emtree check & execution to be confirmed by the review team]'
    );
    cleanSourceNames.push('Embase');
  }
  if (cochraneQuery && (!selectedDbSet || selectedDbSet.has('cochrane'))) {
    mainSources.push(
      cochraneImported || selectedDbSet?.has('cochrane')
        ? 'CENTRAL - Cochrane Central Register of Controlled Trials'
        : 'CENTRAL - Cochrane Central Register of Controlled Trials [translated strategy ready - date filters & execution to be confirmed by the review team]'
    );
    cleanSourceNames.push('Cochrane CENTRAL');
  }

  const searchStrategyCaveats: string[] = [];
  if (!activePicoResolved.isPActive && Boolean(activePicoResolved.p)) {
    searchStrategyCaveats.push(
      'Population axis (P) omitted from the electronic search query (not intersected with AND) to preserve recall per Cochrane Handbook / PRESS recommendations; population eligibility is evaluated during title/abstract and full-text screening.'
    );
  }
  if (!activePicoResolved.isCActive && hasComparator) {
    searchStrategyCaveats.push(
      'Comparator axis (C) omitted from the electronic search query (not intersected with AND) to preserve recall per Cochrane Handbook / PRESS recommendations; comparator eligibility is evaluated during title/abstract and full-text screening.'
    );
  }
  if (!activePicoResolved.isOActive && Boolean(activePicoResolved.o)) {
    searchStrategyCaveats.push(
      'Outcome axis (O) omitted from the electronic search query (not intersected with AND) to preserve recall per Cochrane Handbook / PRESS recommendations; outcomes are evaluated during title/abstract and full-text screening.'
    );
  }
  if (!activePicoResolved.isNotActive && Boolean(activePicoResolved.not)) {
    searchStrategyCaveats.push(
      'Exclusion criteria axis (NOT) omitted from the electronic search query (not excluded with NOT) to avoid inadvertently removing comparative studies per Cochrane Handbook / PRESS recommendations; exclusions are applied during title/abstract and full-text screening.'
    );
  }
  if (embaseQuery && (!selectedDbSet || selectedDbSet.has('embase'))) {
    searchStrategyCaveats.push(
      'Embase.com: /exp descriptors translated from MeSH must be verified against the official Emtree thesaurus on Embase.com prior to execution.'
    );
  }
  if (cochraneQuery && (!selectedDbSet || selectedDbSet.has('cochrane'))) {
    searchStrategyCaveats.push(
      'Cochrane CENTRAL: exported search syntax does not embed publication date bounds natively; apply date limits directly in the Cochrane Library interface filters.'
    );
  }
  if ((filters.includes('humans') || filters.includes('humans_cochrane')) && cochraneQuery) {
    searchStrategyCaveats.push(
      'Cochrane CENTRAL human filter: uses non-destructive animal exclusion NOT ([mh "Animals"] NOT [mh "Humans"]) instead of AND [mh "Humans"] to preserve unindexed ClinicalTrials.gov, WHO ICTRP, Embase, and In-Process records.'
    );
  }

  const includeUnpublishedRecommended = Boolean(cochraneQuery);
  const unpublishedStudies: string[] = ['We will search for published studies'];
  const unpublishedOptionalNote =
    'Optional: tick "We will search for unpublished studies" only if trial registries or grey literature are included';

  const hasLanguageRestriction = /\[(?:la|lang|language)\]/i.test(pubmedQuery);
  const languageRestrictions = hasLanguageRestriction
    ? 'Language restrictions detected in the PubMed query ([la]/[lang]) - specify exact eligible languages in PROSPERO'
    : 'No search language restrictions';

  const dateBounds = resolveEffectiveDateBounds(settings?.dateRange, settings?.filters);
  const dateRangeEnabled = dateBounds.enabled;
  const dateStartBound = dateBounds.prosperoStartLabel;
  const dateEndBound = dateBounds.prosperoEndLabel;
  const dateRestrictions = dateBounds.prosperoSummary;

  const sourcesNarrative =
    cleanSourceNames.length === 0
      ? 'PubMed, Embase, and Cochrane CENTRAL'
      : cleanSourceNames.length === 1
        ? cleanSourceNames[0]
        : cleanSourceNames.length === 2
          ? `${cleanSourceNames[0]} and ${cleanSourceNames[1]}`
          : `${cleanSourceNames.slice(0, -1).join(', ')}, and ${cleanSourceNames[cleanSourceNames.length - 1]}`;
  const selectionProcessNote =
    `Records retrieved from ${sourcesNarrative} will be imported and deduplicated deterministically (by DOI, PMID, database identifiers, and normalized title). Title and abstract screening will be supported by an AI-assisted pre-screening tool (MeSHcraft Studio) paired with independent human review; full-text eligibility assessment and final inclusion decisions will be made independently by at least two human reviewers, with disagreements resolved by discussion or a third reviewer [to be confirmed by the review team].`;

  const robTools: string[] = [];
  if (isUmbrellaReview) {
    robTools.push('AMSTAR-2');
  } else {
    if (isPeco) {
      if (filters.includes('rct')) {
        robTools.push('Cochrane RoB-2');
      }
      robTools.push('ROBINS-E / ROBINS-I');
    } else if (filters.includes('rct')) {
      robTools.push('Cochrane RoB-2');
    } else {
      robTools.push('Cochrane RoB-2', 'ROBINS-I');
    }
    if (filters.includes('systematic')) {
      robTools.push('AMSTAR-2');
    }
  }

  const reportingBiasNote =
    'If at least 10 studies are pooled per outcome, publication bias will be explored via funnel plots and Egger test; selective reporting will be checked against trial registries [to be confirmed by the review team].';
  const certaintyAssessmentNote =
    'The certainty of evidence for main outcomes will be assessed using the GRADE approach across five domains (risk of bias, inconsistency, indirectness, imprecision, and publication bias) and summarized in a Summary of Findings table [to be confirmed by the review team].';

  const plannedSynthesisNote =
    'A structured narrative synthesis will be conducted in accordance with Cochrane Handbook and Synthesis Without Meta-analysis (SWiM) reporting guidelines, grouping studies by population, intervention/exposure, study design, and outcome domain [to be confirmed by the review team]. Where two or more sufficiently homogeneous studies report comparable outcomes, a random-effects meta-analysis will be considered using appropriate effect measures (risk ratio, odds ratio, mean difference, or standardized mean difference with 95% confidence intervals) and heterogeneity assessed via the I-squared statistic [to be confirmed by the review team]. Planned subgroup or sensitivity analyses (e.g., by risk of bias level or study design) will be specified prior to data extraction [to be confirmed by the review team].';

  const pilotWork: ProsperoStageStatus = pubmedQuery ? 'Completed' : 'Not started';
  const formalSearching: ProsperoStageStatus =
    progress.corpusLoadedCount > 0 ? 'Started' : 'Not started';
  const screening: ProsperoStageStatus = progress.totalScreened > 0 ? 'Started' : 'Not started';
  const riskOfBias: ProsperoStageStatus =
    progress.robEvaluatedCount > 0 ? 'Started' : 'Not started';
  const hasProspectiveWarning = progress.totalScreened > 0 || progress.robEvaluatedCount > 0;

  return {
    sourceFingerprint,
    section1: {
      reviewType: isUmbrellaReview
        ? 'Overview of reviews (umbrella review, human participants)'
        : isPeco
          ? 'Observational / Exposure (aetiology) systematic review (human participants)'
          : 'Intervention review (standard systematic review, human participants)',
      country: 'France [To be completed if co-authors are based in other countries]',
      defaultConditionTags
    },
    section2: {
      defaultInterventionTags,
      defaultComparatorTags,
      hasComparator,
      comparatorMode,
      studyDesignCheckboxes
    },
    section3: {
      prosperoPortalUrl: PROSPERO_PORTAL_URL,
      antecedentQueryTerms,
      similarRecordsRecommendation: 'Show similar records'
    },
    section6: {
      unpublishedStudies,
      unpublishedOptionalNote,
      includeUnpublishedRecommended,
      mainSources,
      searchStrategyCaveats,
      hasLanguageRestriction,
      languageRestrictions,
      hasDateRestriction: dateRangeEnabled,
      dateStartBound,
      dateEndBound,
      dateRestrictions,
      linkToSearchStrategy: 'Upload your search strategy to PROSPERO in PDF format',
      selectionProcess:
        'Studies screened independently by at least 2 people (or person/machine combination) with a process to resolve differences',
      selectionProcessNote
    },
    section7: {
      assessed: true,
      tools: robTools,
      assessors:
        'Studies will be assessed independently by at least two people (or person/machine combination) with a process to resolve differences',
      reportingBiasNote,
      certaintyAssessmentNote
    },
    section9: {
      recommendedSynthesisOption: 'Formal synthesis is planned',
      plannedSynthesisNote
    },
    section10: {
      stages: {
        pilotWork,
        formalSearching,
        screening,
        dataExtraction: 'Not started',
        riskOfBias,
        dataSynthesis: 'Not started'
      },
      hasProspectiveWarning,
      status: 'The review is planned or ongoing',
      publicationIntent: 'We plan to publish the results of this review',
      suggestedLanguages: ['English', 'French']
    },
    section12: {
      originalLanguageNote: buildOriginalLanguageNote(pico, settings?.activePico),
      meshHeadings
    },
    effectiveQueries: {
      pubmedQuery,
      embaseQuery,
      cochraneQuery
    }
  };
}

const PROSPERO_AI_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'prospero_english_protocol_draft',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      reviewTitle: { type: 'string' },
      conditionTags: { type: 'array', items: { type: 'string' } },
      conditionClarification: { type: 'string' },
      rationaleTemplate: { type: 'string' },
      reviewObjectives: { type: 'string' },
      topicTags: { type: 'array', items: { type: 'string' } },
      populationInclusion: { type: 'string' },
      populationExclusion: { type: 'string' },
      interventionTags: { type: 'array', items: { type: 'string' } },
      interventionInclusion: { type: 'string' },
      interventionExclusion: { type: 'string' },
      comparatorTags: { type: 'array', items: { type: 'string' } },
      comparatorInclusion: { type: 'string' },
      comparatorExclusion: { type: 'string' },
      studyDesignIncluded: { type: 'string' },
      studyDesignExcluded: { type: 'string' },
      context: { type: 'string' },
      mainOutcomes: { type: 'string' },
      additionalOutcomes: { type: 'string' }
    },
    required: [
      'reviewTitle',
      'conditionTags',
      'conditionClarification',
      'rationaleTemplate',
      'reviewObjectives',
      'topicTags',
      'populationInclusion',
      'populationExclusion',
      'interventionTags',
      'interventionInclusion',
      'interventionExclusion',
      'comparatorTags',
      'comparatorInclusion',
      'comparatorExclusion',
      'studyDesignIncluded',
      'studyDesignExcluded',
      'context',
      'mainOutcomes',
      'additionalOutcomes'
    ]
  }
};

function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return dedupeOrderedStrings(raw.map((v) => (typeof v === 'string' ? v : '')));
}

function sanitizeString(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\u2014/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/([^\s([/])\[/g, '$1 [')
    .trim();
}

function sanitizeContextString(raw: unknown): string {
  const cleaned = sanitizeString(raw)
    .replace(/^\[Default(?::[^\]]*)?\]\s*/i, '')
    .trim();
  return cleaned || 'Studies conducted in any country, healthcare setting, or care level will be eligible.';
}

export async function generateProsperoEnglishDraft(
  params: BuildProsperoDataParams,
  abortSignal?: AbortSignal
): Promise<ProsperoDraftRecord> {
  if (!isOpenAiSecretConfigured()) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const deterministic = buildDeterministicProsperoData(params);
  const { picoInputs, settings } = params;
  const activeResolved = resolveActivePicoInputs(picoInputs, settings?.activePico);

  const outcomeInputForPrompt =
    activeResolved.o ||
    '[Not explicitly specified in PICO - generate a clean English template >= 5 words with [To be specified by the review team: ...] placeholders]';

  const systemPrompt = `You are a senior Cochrane/PRISMA-P clinical methodologist preparing an English PROSPERO 2025/2026 systematic review registration draft.
STRICT FIDELITY & ANTI-HALLUCINATION RULES:
1. Write strictly in concise, neutral, publication-ready academic English.
2. ZERO clinical over-interpretation or invention:
   - Remain strictly faithful to ONLY the elements explicitly present in picoInputs, settings.filters, and mappedBlocks.
   - NEVER invent clinical subtypes (e.g., "episodic and chronic"), unstated diagnostic exclusions (e.g., "medication overuse headache", "intracranial pathology"), crossover trial rules (e.g., "first period only"), extra objectives (e.g., "safety", "subgroup effects"), statistics, prevalence numbers, references, measurement scales, or follow-up durations absent from the PICO.
   - Omit any methodological addition not present in the PICO, or explicitly wrap team decisions in square brackets "[to be confirmed]".
3. Typography: ALWAYS leave a space before an opening square bracket (e.g., "recorded. [To be specified...]", NEVER "recorded.["). NEVER use em-dashes; always use standard ASCII hyphens ("-").
4. Field-by-field rules & PROSPERO word limits with safety margins:
   - reviewTitle: target 12 to 24 words (hard PROSPERO limit 5-30 words). Expand all acronyms/abbreviations in full. Whenever Comparator (C) is specified (not "None specified"), explicitly include the comparison (e.g., "versus [C]") in reviewTitle, even if C is omitted from the electronic search query for recall.
   - conditionClarification (0-180 words): stick strictly to the PICO condition without inventing subtypes or secondary diagnoses; return "" if no clarification is needed beyond the tags.
   - rationaleTemplate (target 15-120 words; PROSPERO limit 5-250): BAN generic LLM filler ("poses unique clinical considerations", "pivotal", "crucial", "paramount", etc.). Write 1 neutral factual sentence summarizing the review focus followed by: "[To be completed by the review team: clinical background, evidence gap, and rationale for this review.]". Whenever Comparator (C) is specified (not "None specified"), explicitly mention the comparison (e.g., "versus [C]") in rationaleTemplate, even if C is omitted from the electronic search query for recall. When Comparator (C) is empty ("None specified"), NEVER write "versus no specified comparator", "compared with no specified comparator", or "compared to no comparator" - phrase directly around the effect or association between the intervention/exposure and the outcome (e.g., "This systematic review evaluates the association between [E] and [O] in [P].").
   - reviewObjectives (10-160 words): strictly state the objective corresponding to the PICO/PECO focus and stated outcome only; do NOT add unstated safety or subgroup objectives. Whenever Comparator (C) is specified (not "None specified"), explicitly include the comparison (e.g., "versus [C]") in reviewObjectives, even if C is omitted from the electronic search query for recall. When Comparator (C) is empty ("None specified"), NEVER write "versus no specified comparator" or "compared with no specified comparator" - formulate directly as "To evaluate the association between [E] and [O] in [P]" (for observational/exposure PECO reviews) or "To evaluate the effect of [I] on [O] in [P]".
   - topicTags: at least 3 specific English indexing terms, NO acronyms, do NOT repeat the provided MeSH headings or PICO tags verbatim.
   - populationInclusion (5-180 words) and populationExclusion (0-180 words): MANDATORY PRIORITY RULE - faithfully translate P into populationInclusion, and ALWAYS extract, translate into English, and place in populationExclusion (or interventionExclusion if it excludes a therapy/exposure) EVERY explicit exclusion clause expressed in Population (P) via negation markers ("hors", "sauf", "excluant", "à l'exclusion de", "sans", "excluding", "except", "without", including parenthetical exclusions such as "(hors insuffisance rénale sévère)") OR present in Formal Exclusions (NOT). NEVER drop an exclusion from P or NOT, and NEVER invent extra exclusions absent from P or NOT.
   - interventionInclusion / interventionExclusion / comparatorInclusion / comparatorExclusion (0-180 words each): faithful to I and C only. Whenever Comparator (C) specifies any comparator, control, placebo, usual care, or reference/unexposed group (including in PECO reviews), translate it faithfully into English in comparatorInclusion. Return "" in comparatorInclusion ONLY if Comparator (C) is empty ("None specified") or explicitly states that there is no comparator. Return "" in Exclusion fields when no specific exclusion is stated.
   - studyDesignIncluded (0-220 words): strictly consistent with the provided "Study designs planned" field in the user input without inventing crossover or period rules.
   - studyDesignExcluded (<= 110 words; hard limit 0-150): aligned with PRISMA Section B (exclude preclinical animal/in vitro models, editorials, isolated conference abstracts without full report, protocols without results).
   - context (5-200 words; limit 5-250): return ONLY a single clean copyable English sentence (e.g., "Studies conducted in any country, healthcare setting, or care level will be eligible."), WITHOUT any "[Default: ...]" meta-prefix or bracketed instruction.
   - mainOutcomes (5-220 words; limit 5-250): translate the primary outcome (or co-primary outcomes) explicitly entered in picoInputs.o (even if axis O was unchecked in the search equation) + neutral placeholders "[Measurement instrument(s): to be specified]", "[Time point(s): to be specified]", "[Effect measure: e.g., RR, OR, MD, SMD - to be confirmed]". STRICT PROHIBITION on inventing any unstated secondary outcomes absent from picoInputs.o.
   - additionalOutcomes (0-300 words): when picoInputs.o lists multiple distinct outcomes (e.g., separated by commas, semicolons, or "et"/"and"), you MUST translate and list ALL remaining explicit outcomes from picoInputs.o here so ZERO stated outcomes are dropped. NEVER invent outcomes absent from picoInputs.o. Return "" ONLY if picoInputs.o specifies a single outcome.
5. Respond ONLY with valid JSON matching the strict schema.`;

  const populationQueryNote =
    !activeResolved.isPActive && Boolean(activeResolved.p)
      ? 'ACTIVE clinical protocol criterion — omitted from boolean AND query for recall'
      : `active in search query: ${activeResolved.isPActive}`;
  const comparatorQueryNote =
    !activeResolved.isCActive && deterministic.section2.hasComparator
      ? 'ACTIVE clinical protocol criterion — omitted from boolean AND query for recall'
      : `active in search query: ${activeResolved.isCActive}`;
  const outcomeQueryNote =
    !activeResolved.isOActive && Boolean(activeResolved.o)
      ? 'ACTIVE clinical protocol criterion — omitted from boolean AND query for recall'
      : `active in search query: ${activeResolved.isOActive}`;
  const notQueryNote =
    !activeResolved.isNotActive && Boolean(activeResolved.not)
      ? 'ACTIVE clinical protocol exclusion criterion — omitted from boolean NOT query for recall'
      : `active in search query: ${activeResolved.isNotActive}`;

  const prompt = `INPUT PROTOCOL DATA (from MeSHcraft Studio):
- Review type / framework: "${deterministic.section1.reviewType}"
- Population (P): "${activeResolved.p || 'Not specified'}" (${populationQueryNote})
- Intervention / Exposure (I/E): "${activeResolved.i || 'Not specified'}"
- Comparator (C): "${activeResolved.c || 'None specified'}" (${comparatorQueryNote})
- Outcome (O): "${outcomeInputForPrompt}" (${outcomeQueryNote})
- Formal Exclusions (NOT): "${activeResolved.not || 'None specified'}" (${notQueryNote})
${params.rawClinicalQuestion?.trim() ? `- Original free-text clinical question (preserve every explicit population or clinical exclusion clause found here in populationExclusion / interventionExclusion): ${JSON.stringify(params.rawClinicalQuestion.trim())}\n` : ''}- Validated HeTOP/NCBI Condition tags (P): ${JSON.stringify(deterministic.section1.defaultConditionTags)}
- Validated HeTOP/NCBI Intervention tags (I): ${JSON.stringify(deterministic.section2.defaultInterventionTags)}
- Validated HeTOP/NCBI Comparator tags (C): ${JSON.stringify(deterministic.section2.defaultComparatorTags)}
- Validated MeSH Headings (Section 12.3, do not repeat in topicTags): ${JSON.stringify(deterministic.section12.meshHeadings)}
- Study designs planned: ${JSON.stringify(deterministic.section2.studyDesignCheckboxes)}
- Date restriction: ${deterministic.section6.dateRestrictions}

Generate the complete English PROSPERO registration draft JSON.`;

  const prosperoRoleConfig = getRoleModelConfig('prospero_draft');
  const { primary: primaryFastModel, fallbacks: fastFallbackModels } = buildRoleModelCascade(
    'prospero_draft'
  );

  let rawResult: Awaited<ReturnType<typeof callOpenAiStructured<ProsperoAiFields>>>;
  try {
    rawResult = await callOpenAiStructured<ProsperoAiFields>(
      {
        model: primaryFastModel,
        fallbackModels: fastFallbackModels,
        systemPrompt,
        prompt,
        jsonSchema: PROSPERO_AI_JSON_SCHEMA,
        reasoningEffort: prosperoRoleConfig.reasoningEffort,
        maxCompletionTokens: prosperoRoleConfig.maxCompletionTokens,
        timeoutMs: prosperoRoleConfig.timeoutMs,
        promptCacheKey: 'meshcraft:prospero:v1',
        role: 'prospero_draft',
        abortSignal
      },
      (raw) => extractJsonFromLlmResponse<ProsperoAiFields>(raw)
    );
  } catch (err: unknown) {
    if (err instanceof OpenAiAuthError || err instanceof OpenAiParseError) {
      throw new Error(mapErrorToUserMessage(err));
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  const rawFields = rawResult.data;
  const aiConditionTags = sanitizeStringArray(rawFields.conditionTags);
  const aiInterventionTags = sanitizeStringArray(rawFields.interventionTags);
  const aiComparatorTags = sanitizeStringArray(rawFields.comparatorTags);
  const aiTopicTags = sanitizeStringArray(rawFields.topicTags);

  const mainOutcomesRaw = sanitizeString(rawFields.mainOutcomes);
  const safeMainOutcomes =
    countWords(mainOutcomesRaw) >= 5
      ? mainOutcomesRaw
      : 'Primary clinical outcomes [To be specified by the review team: primary endpoint]. [Measurement instrument(s): to be specified]. [Time point(s): to be specified]. [Effect measure: e.g., RR, OR, MD, SMD - to be confirmed].';

  const normalizedFields: ProsperoAiFields = {
    reviewTitle:
      sanitizeString(rawFields.reviewTitle) ||
      'Systematic review of clinical intervention outcomes [To be specified by the review team]',
    conditionTags:
      deterministic.section1.defaultConditionTags.length > 0
        ? [...deterministic.section1.defaultConditionTags]
        : aiConditionTags,
    conditionClarification: sanitizeString(rawFields.conditionClarification),
    rationaleTemplate: sanitizeString(rawFields.rationaleTemplate),
    reviewObjectives: sanitizeString(rawFields.reviewObjectives),
    topicTags: aiTopicTags,
    populationInclusion: sanitizeString(rawFields.populationInclusion),
    populationExclusion: sanitizeString(rawFields.populationExclusion),
    interventionTags:
      deterministic.section2.defaultInterventionTags.length > 0
        ? [...deterministic.section2.defaultInterventionTags]
        : aiInterventionTags,
    interventionInclusion: sanitizeString(rawFields.interventionInclusion),
    interventionExclusion: sanitizeString(rawFields.interventionExclusion),
    comparatorTags: deterministic.section2.hasComparator
      ? deterministic.section2.defaultComparatorTags.length > 0
        ? [...deterministic.section2.defaultComparatorTags]
        : aiComparatorTags
      : [],
    comparatorInclusion: deterministic.section2.hasComparator
      ? sanitizeString(rawFields.comparatorInclusion)
      : '',
    comparatorExclusion: deterministic.section2.hasComparator
      ? sanitizeString(rawFields.comparatorExclusion)
      : '',
    studyDesignIncluded: sanitizeString(rawFields.studyDesignIncluded),
    studyDesignExcluded: sanitizeString(rawFields.studyDesignExcluded),
    context: sanitizeContextString(rawFields.context),
    mainOutcomes: safeMainOutcomes,
    additionalOutcomes: sanitizeString(rawFields.additionalOutcomes)
  };

  return {
    generatedAt: new Date().toISOString(),
    sourceFingerprint: deterministic.sourceFingerprint,
    modelUsed: rawResult.modelUsed,
    fields: normalizedFields
  };
}

/**
 * Résout le statut effectif du radio Comparator en garantissant la cohérence avec `comparatorInclusion`
 * (bascule automatiquement sur "does not have any comparator(s)" si le brouillon IA laisse le champ vide).
 */
export function resolveEffectiveProsperoComparatorMode(
  deterministic: DeterministicProsperoData,
  aiDraft?: ProsperoDraftRecord | null
): { readonly hasComparator: boolean; readonly comparatorMode: string } {
  const effectiveHasComparator =
    deterministic.section2.hasComparator &&
    (!aiDraft || aiDraft.fields.comparatorInclusion.trim().length > 0);
  return {
    hasComparator: effectiveHasComparator,
    comparatorMode: effectiveHasComparator
      ? 'This review compares intervention(s) with a control or other intervention(s)'
      : 'This review does not have any comparator(s) or control(s)'
  };
}

export interface ProsperoDocumentItem {
  readonly label?: string;
  readonly value: string;
}

export interface ProsperoDocumentSection {
  readonly heading: string;
  readonly items: readonly ProsperoDocumentItem[];
}

export interface ProsperoDocumentStructure {
  readonly title: string;
  readonly subtitle: string;
  readonly generatedDate: string;
  readonly sections: readonly ProsperoDocumentSection[];
}

/**
 * Construit la représentation structurée canonique du guide PROSPERO 2025/2026 (Sections 1 à 12),
 * partagée entre l'export Word (.docx) et l'export Markdown rétrocompatible (zéro duplication).
 */
export function buildProsperoDocumentSections(
  deterministic: DeterministicProsperoData,
  aiDraft?: ProsperoDraftRecord | null
): ProsperoDocumentStructure {
  const f = aiDraft?.fields;
  const effectiveComparator = resolveEffectiveProsperoComparatorMode(deterministic, aiDraft);
  const conditionTags =
    f && f.conditionTags.length > 0
      ? f.conditionTags
      : deterministic.section1.defaultConditionTags;
  const interventionTags =
    f && f.interventionTags.length > 0
      ? f.interventionTags
      : deterministic.section2.defaultInterventionTags;
  const comparatorTags =
    f && f.comparatorTags.length > 0
      ? f.comparatorTags
      : deterministic.section2.defaultComparatorTags;
  const generatedDate = new Date().toISOString().slice(0, 10);

  const sections: ProsperoDocumentSection[] = [
    {
      heading: 'Section 1 - Review title and basic details',
      items: [
        { label: 'Review title', value: f?.reviewTitle || '[Generate AI English draft or complete manually (5-30 words)]' },
        { label: 'Review type', value: deterministic.section1.reviewType },
        { label: 'Condition or domain being studied (tags)', value: conditionTags.length > 0 ? conditionTags.join(', ') : '[None]' },
        { label: 'Condition clarification', value: f?.conditionClarification || '[Optional]' },
        { label: 'Rationale', value: f?.rationaleTemplate || '[To be completed by the review team]' },
        { label: 'Review objectives', value: f?.reviewObjectives || '[To be completed by the review team]' },
        { label: 'Keywords (topic tags)', value: f && f.topicTags.length > 0 ? f.topicTags.join(', ') : '[Generate AI English draft (>= 3 terms)]' },
        { label: 'Country', value: deterministic.section1.country }
      ]
    },
    {
      heading: 'Section 2 - Eligibility criteria',
      items: [
        { label: 'Population (Inclusion)', value: f?.populationInclusion || '[To be completed]' },
        { label: 'Population (Exclusion)', value: f?.populationExclusion || '[None / To be completed]' },
        { label: 'Intervention / Exposure (tags)', value: interventionTags.length > 0 ? interventionTags.join(', ') : '[None]' },
        { label: 'Intervention / Exposure (Inclusion)', value: f?.interventionInclusion || '[To be completed]' },
        { label: 'Intervention / Exposure (Exclusion)', value: f?.interventionExclusion || '[None / To be completed]' },
        { label: 'Comparator mode', value: effectiveComparator.comparatorMode },
        ...(effectiveComparator.hasComparator
          ? [
              { label: 'Comparator (tags)', value: comparatorTags.length > 0 ? comparatorTags.join(', ') : '[None]' },
              { label: 'Comparator (Inclusion)', value: f?.comparatorInclusion || '[To be completed]' },
              { label: 'Comparator (Exclusion)', value: f?.comparatorExclusion || '[None / To be completed]' }
            ]
          : []),
        { label: 'Study designs', value: deterministic.section2.studyDesignCheckboxes.join(', ') },
        { label: 'Study designs included', value: f?.studyDesignIncluded || '[To be completed]' },
        { label: 'Study designs excluded', value: f?.studyDesignExcluded || '[To be completed]' },
        { label: 'Context', value: f?.context || '[To be completed]' }
      ]
    },
    {
      heading: 'Section 3 - Similar reviews',
      items: [
        { label: 'Portal', value: deterministic.section3.prosperoPortalUrl },
        { label: 'Antecedent check terms (P + I)', value: deterministic.section3.antecedentQueryTerms || '[None]' },
        { label: 'Recommendation', value: deterministic.section3.similarRecordsRecommendation }
      ]
    },
    {
      heading: 'Section 4 - Timeline of the review',
      items: [
        { value: '[To be entered by the review team: start date and anticipated completion date]' }
      ]
    },
    {
      heading: 'Section 5 - Availability of full protocol',
      items: [
        { value: '[Team decision - 4 PROSPERO options: No protocol written / Published protocol (DOI) / Upload protocol PDF / Protocol written but not available (5-50 word justification)]' }
      ]
    },
    {
      heading: 'Section 6 - Searching and screening',
      items: [
        { label: 'Published studies', value: `${deterministic.section6.unpublishedStudies.join(' ; ')} (${deterministic.section6.unpublishedOptionalNote})` },
        { label: 'Main sources', value: deterministic.section6.mainSources.join(', ') || '[None]' },
        ...(deterministic.section6.searchStrategyCaveats.length > 0
          ? [{ label: 'Database translation notes', value: deterministic.section6.searchStrategyCaveats.join(' | ') }]
          : []),
        { label: 'Language restrictions', value: deterministic.section6.languageRestrictions },
        { label: 'Date restrictions', value: deterministic.section6.dateRestrictions },
        { label: 'Link to search strategy', value: deterministic.section6.linkToSearchStrategy },
        { label: 'Selection process', value: deterministic.section6.selectionProcess },
        { label: 'Selection process note', value: deterministic.section6.selectionProcessNote }
      ]
    },
    {
      heading: 'Section 7 - Data collection process (Risk of Bias)',
      items: [
        { label: 'Risk of bias assessed', value: deterministic.section7.assessed ? 'Yes' : 'No' },
        { label: 'Tools', value: deterministic.section7.tools.join(', ') },
        { label: 'Assessors', value: deterministic.section7.assessors },
        { label: 'Reporting bias (optional)', value: deterministic.section7.reportingBiasNote },
        { label: 'Certainty assessment / GRADE (optional)', value: deterministic.section7.certaintyAssessmentNote }
      ]
    },
    {
      heading: 'Section 8 - Outcomes to be analysed',
      items: [
        { label: 'Main outcomes', value: f?.mainOutcomes || '[Generate AI English draft or specify outcomes]' },
        { label: 'Additional outcomes', value: f?.additionalOutcomes || '[Optional]' }
      ]
    },
    {
      heading: 'Section 9 - Planned data synthesis',
      items: [
        {
          label: 'Recommended PROSPERO option',
          value: `${deterministic.section9.recommendedSynthesisOption} (recommended for any systematic review; selecting "No formal data synthesis" triggers a scoping review warning)`
        },
        { label: 'Synthesis template (Cochrane + SWiM)', value: deterministic.section9.plannedSynthesisNote }
      ]
    },
    {
      heading: 'Section 10 - Current review stage & Publication',
      items: [
        { label: 'Pilot work', value: deterministic.section10.stages.pilotWork },
        { label: 'Formal searching', value: deterministic.section10.stages.formalSearching },
        { label: 'Screening', value: deterministic.section10.stages.screening },
        { label: 'Data extraction', value: deterministic.section10.stages.dataExtraction },
        { label: 'Risk of bias assessment', value: deterministic.section10.stages.riskOfBias },
        { label: 'Data synthesis', value: deterministic.section10.stages.dataSynthesis },
        { label: 'Status', value: deterministic.section10.status },
        {
          label: 'Publication intent',
          value: `${deterministic.section10.publicationIntent} (${deterministic.section10.suggestedLanguages.join(', ')})`
        }
      ]
    },
    {
      heading: 'Section 11 - Review affiliation, funding and peer review',
      items: [
        { value: '[To be entered by the review team: ORCID, Guarantor, affiliation, funding sources, peer review]' }
      ]
    },
    {
      heading: 'Section 12 - Additional information & MeSH Headings',
      items: [
        { label: 'Original language note', value: deterministic.section12.originalLanguageNote },
        {
          label: 'Validated MeSH Headings (excluding NOT)',
          value: deterministic.section12.meshHeadings.length > 0 ? deterministic.section12.meshHeadings.join(' ; ') : '[None]'
        }
      ]
    }
  ];

  return {
    title: 'PROSPERO 2025/2026 Registration Guide - MeSHcraft Studio',
    subtitle: `Generated: ${generatedDate}${aiDraft ? ` | AI model: ${aiDraft.modelUsed}` : ' | Deterministic draft (AI English text not yet generated)'}`,
    generatedDate,
    sections
  };
}

/**
 * Exporte le guide complet d'enregistrement PROSPERO 2025/2026 au format Markdown (Sections 1 à 12).
 */
export function exportProsperoMarkdown(
  deterministic: DeterministicProsperoData,
  aiDraft?: ProsperoDraftRecord | null
): string {
  const doc = buildProsperoDocumentSections(deterministic, aiDraft);
  const lines: string[] = [`# ${doc.title}`, '', doc.subtitle, ''];

  for (const section of doc.sections) {
    lines.push(`## ${section.heading}`);
    for (const item of section.items) {
      if (item.label) {
        lines.push(`- **${item.label}**: ${item.value}`);
      } else {
        lines.push(`- ${item.value}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}
