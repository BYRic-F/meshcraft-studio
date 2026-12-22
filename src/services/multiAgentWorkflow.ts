import {
  queryPubMedRust as queryPubMedLive,
  evaluatePressIndexDeterministic,
  finalizePressStatus,
  compileAxisBlockRust,
  compileStructuredAxisRust,
  resolveEffectiveDescriptorQualifiers,
  quoteEmbaseLiteralRust,
  sanitizeEmbaseLiteralRust,
  CompiledAxisOutputRust,
  CritiqueReport,
  AuditObservationEntry,
  AuditObservationItem,
  SuggestedDeactivatableAxis,
  SuggestedRemovableConcept,
  normalizeAuditObservation,
  PressCriterionScore,
  PressStatusLevel,
  MeshDescriptorItem,
  AxisCompilationInputRust,
  MeshDescriptorNodeRust,
  PicoAxisRoleRust
} from './rustEngineService';
import { resolveStructuredAxisMesh } from './meshDatabase';
import { MAX_PUBMED_IMPORT_LIMIT } from './pubmedApi';
import {
  StructuredAxis,
  CompiledAxisInventory,
  ConceptGroup,
  InnClassExpansionEntry,
  InnExpansionMeta,
  QueryPatchProposal,
  PatchApplicationResult,
  getNormalizedInnExpansionsByClass,
  isValidEnglishSearchTerm,
  summarizeInnExpansionsByClass
} from '../types/structuredQuery';
import {
  applyQueryPatchTransaction,
  reconcileGroupFreeTermsWithPharmaClasses,
  resolveDirtyGroupsIncrementalWithMetadata
} from './queryPatchEngine';
import {
  lookupPharmaClassesForBlock,
  lookupPharmaClassesForDescriptors,
  registerAttachedPharmaClassKey,
  shouldOfferPharmaExpansionForClass,
  type PharmaClassLookupResult
} from './pharmaExpansionService';
import { isOpenAiSecretConfigured } from './secretsService';
import {
  aiExtractClinicalPico,
  aiNormalizePicoConcepts,
  aiAuditAndCritiqueQuery,
  AxisMeshResolutionSummary,
  DEFAULT_REASONING_MODEL,
  PreviousAuditContext,
  PostCommitAuditSummary,
  AuditIterationHistoryEntry,
  appendCumulativeAuditHistory,
  ClinicalPicoExtractionResult,
  PicoSemanticQualifications,
  NormalizedPicoConceptsMap,
  getAiConfig,
  getActiveProviderLabel,
  mapErrorToUserMessage,
  sanitizePicoConcept,
  stripInlineExclusionClauses,
  inferDeterministicAxisQualification,
  isComparatorDeactivationRecommendationText,
  isOutcomeDeactivationRecommendationText,
  stripIatrogenicTermsFromOutcome
} from './localAiService';

export type {
  ClinicalPicoExtractionResult,
  PicoSemanticQualifications,
  CritiqueReport,
  AuditObservationEntry,
  AuditObservationItem,
  PressCriterionScore,
  PressStatusLevel
};
export { normalizeAuditObservation };

export interface PicoInputs {
  p: string;
  i: string;
  c: string;
  o: string;
  not?: string;
}

export interface PipelineSettings {
  approach?: 'pico' | 'peco';
  strategy?: 'sensitive' | 'balanced' | 'specific';
  useTruncation?: boolean;
  noExplode?: boolean;
  filters?: string[];
  qualifiers?: string[];
  screeningMode?: 'sample' | 'all';
  activePico?: {
    p: boolean;
    i: boolean;
    c: boolean;
    o: boolean;
    not: boolean;
  };
  qualifications?: PicoSemanticQualifications;
  previousAudit?: PreviousAuditContext;
  dateRange?: {
    enabled?: boolean;
    startYear?: number | string;
    endYear?: number | string;
    startDate?: string;
    endDate?: string;
  };
}

export interface MappedBlock {
  picoType: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly active?: boolean;
  originalText: string;
  descriptor: string;
  meshId: string;
  descriptors: MeshDescriptorItem[];
  entryTerms: string[];
  readonly expandedInnTerms?: readonly string[];
  readonly innExpansionMeta?: InnExpansionMeta;
  readonly innExpansionsByClass?: Readonly<Record<string, InnClassExpansionEntry>>;
  readonly attachedPharmaClassKeys?: readonly string[];
  truncationTerms?: string[];
  selectedQualifiers?: string[];
  allowedSubheadings?: string[];
  axisRole?: PicoAxisRoleRust;
  impliedSubheadings?: string[];
  isPharmacologicalSubstance?: boolean;
  unresolvedMeshTerms?: readonly string[];
  readonly structuredAxis?: StructuredAxis;
  readonly descriptorMetadata?: Readonly<Record<string, MeshDescriptorItem>> | ReadonlyMap<string, MeshDescriptorItem>;
}

export async function parseClinicalAbstractNLP(rawText: string): Promise<ClinicalPicoExtractionResult> {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error("Veuillez saisir une question clinique ou un résumé avant de lancer l'extraction IA.");
  }

  if (!isOpenAiSecretConfigured()) {
    throw new Error(
      "Une clé API OpenAI est requise pour la structuration automatique. Ouvrez les Paramètres pour configurer votre clé."
    );
  }

  return await aiExtractClinicalPico(trimmed);
}

const VALID_RUST_AXIS_ROLES = new Set<PicoAxisRoleRust>([
  'pathology_outcome',
  'drug_inn_list',
  'therapeutic_class',
  'generic_intervention',
  'population',
  'comparator',
  'exclusion'
]);

function normalizeToRustAxisRole(
  picoType: 'P' | 'I' | 'C' | 'O' | 'NOT',
  rawRole?: string
): PicoAxisRoleRust {
  if (rawRole && VALID_RUST_AXIS_ROLES.has(rawRole as PicoAxisRoleRust)) {
    return rawRole as PicoAxisRoleRust;
  }
  switch (picoType) {
    case 'O':
      return 'pathology_outcome';
    case 'P':
      return 'population';
    case 'C':
      return 'comparator';
    case 'NOT':
      return 'exclusion';
    default:
      return 'generic_intervention';
  }
}

/**
 * Prépare et normalise le payload `AxisCompilationInputRust` destiné au moteur algébrique déterministe.
 */
export function buildAxisCompilationPayload(
  block: MappedBlock,
  settings: PipelineSettings
): AxisCompilationInputRust {
  const inferred = inferDeterministicAxisQualification(block.picoType, block.originalText || block.descriptor);
  const isNotBlock = block.picoType === 'NOT';
  const isSpecific = settings.strategy === 'specific' && !isNotBlock;

  const isRealMesh = Boolean(
    block.meshId && !block.meshId.startsWith('Concept-') && block.meshId !== 'Custom'
  );

  const rawDescriptors: MeshDescriptorItem[] =
    block.descriptors && block.descriptors.length > 0
      ? block.descriptors.filter((d) =>
          Boolean(d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom')
        )
      : isRealMesh
        ? [
            {
              descriptor: block.descriptor,
              meshId: block.meshId,
              noExp: false,
              isMajor: false,
              allowedSubheadings: block.allowedSubheadings,
              isPharmacologicalSubstance: block.isPharmacologicalSubstance
            }
          ]
        : [];

  const descriptorNodes: MeshDescriptorNodeRust[] = rawDescriptors.map((d) => ({
    descriptor: d.descriptor,
    meshId: d.meshId,
    allowedSubheadings: d.allowedSubheadings ?? block.allowedSubheadings,
    selectedSubheadings: isNotBlock
      ? []
      : [...(d.qualifiers ?? []), ...(block.selectedQualifiers ?? [])],
    ...(d.excludedQualifiers && d.excludedQualifiers.length > 0
      ? { excludedQualifiers: [...d.excludedQualifiers] }
      : {}),
    treeNumbers: d.treeNumbers ?? [],
    isPharmacologicalSubstance: Boolean(d.isPharmacologicalSubstance ?? block.isPharmacologicalSubstance),
    noExp: Boolean(d.noExp || settings.noExplode),
    isMajor: Boolean(d.isMajor || isSpecific)
  }));

  const hasPharmaClass = descriptorNodes.some(
    (d) =>
      (d.treeNumbers ?? []).some((tn) => tn.trim().toUpperCase().startsWith('D27')) ||
      /\b(?:agents|drugs|inhibitors|antagonists|agonists|blockers|stimulants|depressants|therapeutics|preparations|compounds|derivatives|hormones|antibiotics|analgesics|anesthetics|vaccines|receptors|enzymes|analogues|analogs)\b/i.test(
        d.descriptor
      ) ||
      (!d.isPharmacologicalSubstance && descriptorNodes.some((other) => other.isPharmacologicalSubstance))
  );

  const allDescriptorsArePharma =
    !hasPharmaClass &&
    descriptorNodes.length > 1 &&
    descriptorNodes.every((d) => d.isPharmacologicalSubstance);

  const baseRole = normalizeToRustAxisRole(
    block.picoType,
    block.axisRole ?? (allDescriptorsArePharma ? 'drug_inn_list' : inferred.axisRole)
  );
  const resolvedAxisRole: PicoAxisRoleRust =
    hasPharmaClass && baseRole === 'drug_inn_list' ? 'therapeutic_class' : baseRole;

  const impliedSubheadings = isNotBlock
    ? []
    : Array.from(
        new Set([
          ...(block.impliedSubheadings ?? []),
          ...inferred.impliedSubheadings
        ])
      );

  const rawClinicalTokens = (block.originalText || '')
    .split(/[,;]|\s+(?:ou|or|et|and)\s+/i)
    .map((t) => t.replace(/[()]/g, '').trim())
    .filter((t) => t.length >= 4);

  return {
    axisRole: resolvedAxisRole,
    impliedSubheadings,
    descriptors: descriptorNodes,
    entryTerms: block.entryTerms || [],
    ...(block.expandedInnTerms && block.expandedInnTerms.length > 0
      ? { expandedInnTerms: [...block.expandedInnTerms] }
      : {}),
    rawClinicalTokens,
    customTruncations: settings.useTruncation !== false ? (block.truncationTerms || []) : [],
    disableTruncation: settings.useTruncation === false
  };
}

export interface PipelineExecutionResult {
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly lastCountedPubMedQuery?: string;
  readonly picoFingerprint?: string;
  readonly mappedBlocks: MappedBlock[];
  readonly structuredAxes: StructuredAxis[];
  readonly compiledInventory: CompiledAxisInventory[];
  readonly droppedComparatorReason?: 'passive_comparator' | 'unresolved_mesh';
  readonly liveResult: Awaited<ReturnType<typeof queryPubMedLive>>;
  readonly usedFallback: boolean;
  readonly critiqueReport: CritiqueReport;
}

export interface LocalQuerySyncPayload {
  readonly mappedBlocks: MappedBlock[];
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly compiledInventory?: CompiledAxisInventory[];
}

/**
 * Construit une copie complète et normalisée des paramètres de compilation pipeline
 * en préservant explicitement `approach` et toutes les options actives.
 */
export function buildEffectivePipelineSettings(settings?: PipelineSettings): PipelineSettings {
  return {
    ...(settings?.approach ? { approach: settings.approach } : {}),
    strategy: settings?.strategy ?? 'balanced',
    useTruncation: settings?.useTruncation ?? true,
    ...(settings?.noExplode !== undefined ? { noExplode: settings.noExplode } : {}),
    ...(settings?.filters ? { filters: [...settings.filters] } : {}),
    ...(settings?.qualifiers ? { qualifiers: [...settings.qualifiers] } : {}),
    ...(settings?.dateRange ? { dateRange: { ...settings.dateRange } } : {}),
    ...(settings?.activePico ? { activePico: { ...settings.activePico } } : {}),
    ...(settings?.qualifications ? { qualifications: { ...settings.qualifications } } : {}),
    ...(settings?.screeningMode ? { screeningMode: settings.screeningMode } : {})
  };
}

/**
 * Calcule une empreinte déterministe du cadrage PICO/PECO et des paramètres de recherche
 * utilisés lors de la génération, afin de détecter toute désynchronisation Étape 1 → Étapes 2–4.
 */
export function computePicoGenerationFingerprint(
  picoInputs: PicoInputs,
  settings?: PipelineSettings
): string {
  const active = settings?.activePico;
  const normalizedActive = active
    ? {
        p: Boolean(active.p),
        i: Boolean(active.i),
        c: Boolean(active.c),
        o: Boolean(active.o),
        not: Boolean(active.not)
      }
    : { p: true, i: true, c: false, o: true, not: false };

  const normalizedFilters = Array.from(new Set((settings?.filters ?? []).map((f) => f.trim()))).sort();
  const normalizedQualifiers = Array.from(
    new Set((settings?.qualifiers ?? []).map((q) => q.trim()))
  ).sort();

  const dr = settings?.dateRange;
  const normalizedDateRange = {
    enabled: Boolean(dr?.enabled),
    startYear: String(dr?.startYear ?? '').trim(),
    endYear: String(dr?.endYear ?? '').trim(),
    startDate: (dr?.startDate || '').trim(),
    endDate: (dr?.endDate || '').trim()
  };

  return JSON.stringify({
    p: (picoInputs.p || '').trim(),
    i: (picoInputs.i || '').trim(),
    c: (picoInputs.c || '').trim(),
    o: (picoInputs.o || '').trim(),
    not: (picoInputs.not || '').trim(),
    activePico: normalizedActive,
    approach: settings?.approach ?? 'pico',
    strategy: settings?.strategy ?? 'balanced',
    useTruncation: settings?.useTruncation !== false,
    noExplode: Boolean(settings?.noExplode),
    filters: normalizedFilters,
    qualifiers: normalizedQualifiers,
    dateRange: normalizedDateRange
  });
}

/**
 * Source de vérité unique pour savoir si le volume PubMed affiché est périmé par rapport
 * à l'équation PubMed actuellement active.
 */
export function isPubMedCountStaleForResult(
  resultData: Pick<PipelineExecutionResult, 'pubmedQuery' | 'lastCountedPubMedQuery'> | null | undefined
): boolean {
  const currentQuery = (resultData?.pubmedQuery || '').trim();
  if (!currentQuery) return false;
  const countedQuery = (resultData?.lastCountedPubMedQuery || '').trim();
  return currentQuery !== countedQuery;
}

export interface WizardStepAccessState {
  readonly hasResults: boolean;
  readonly isGenerating: boolean;
  readonly isPicoStale: boolean;
  readonly isPubMedCountStale: boolean;
  readonly isUpdatingQuery: boolean;
  readonly isRefiningAudit?: boolean;
  readonly currentStep?: 1 | 2 | 3 | 4;
}

/**
 * Règle canonique d'accessibilité des 4 étapes du parcours :
 * - Étape 1 : toujours accessible hors génération / affinage en cours.
 * - Étape 2 : accessible dès que des résultats existent et que le PICO n'est pas périmé.
 * - Étapes 3 et 4 : verrouillées tant que le volume PubMed est périmé (`isPubMedCountStale`)
 *   ou qu'un recomptage est en cours (`isUpdatingQuery`), sans jamais déclencher de recomptage silencieux.
 */
export function canAccessWizardStep(
  targetStep: 1 | 2 | 3 | 4,
  state: WizardStepAccessState
): boolean {
  if (state.isGenerating) {
    return targetStep === 1 && state.currentStep === 1;
  }
  if (state.isRefiningAudit) {
    return false;
  }
  if (targetStep === 1) {
    return true;
  }
  if (!state.hasResults || state.isPicoStale) {
    return false;
  }
  if (targetStep === 2) {
    return true;
  }
  return !state.isPubMedCountStale && !state.isUpdatingQuery;
}

/**
 * Recompile localement et de manière purement synchrone (zéro appel réseau) les équations multi-bases
 * après une édition de bloc (ajout/retrait de synonyme, bascule :NoExp / [Majr], tiroir DCI).
 */
export function recompileBlockMutation(
  blocks: readonly MappedBlock[],
  settings?: PipelineSettings
): {
  readonly mappedBlocks: MappedBlock[];
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly compiledInventory: CompiledAxisInventory[];
} {
  const mutableBlocks = [...blocks];
  const effectiveSettings = buildEffectivePipelineSettings(settings);
  const rebuilt = buildQuerySyntax(mutableBlocks, effectiveSettings);
  return {
    mappedBlocks: mutableBlocks,
    pubmedQuery: rebuilt.pubmedQuery,
    embaseQuery: rebuilt.embaseQuery,
    cochraneQuery: rebuilt.cochraneQuery,
    compiledInventory: rebuilt.compiledInventory
  };
}

/**
 * Applique une mutation locale d'équation/blocs sur `resultData` :
 * - met à jour `pubmedQuery` et les requêtes secondaires immédiatement,
 * - ne touche jamais `lastCountedPubMedQuery` (seul `queryPubMedLive` réussi la met à jour),
 * - invalide immédiatement les PMID/articles périmés (`liveResult.idList = []`, `articles = []`)
 *   dès que `pubmedQuery` diverge de la dernière requête comptée.
 */
export function applyLocalQueryUpdateToResult(
  prev: PipelineExecutionResult,
  payload: LocalQuerySyncPayload
): { readonly nextResult: PipelineExecutionResult; readonly pubmedChanged: boolean } {
  const prevPubmed = (prev.pubmedQuery || '').trim();
  const nextPubmed = payload.pubmedQuery.trim();
  const pubmedChanged = prevPubmed !== nextPubmed;
  const isStaleVsCounted = nextPubmed !== (prev.lastCountedPubMedQuery || '').trim();

  const nextStructuredAxes = payload.mappedBlocks
    .map((b) => b.structuredAxis)
    .filter((axis): axis is StructuredAxis => Boolean(axis));

  const nextLiveResult =
    prev.liveResult && (pubmedChanged || isStaleVsCounted)
      ? {
          ...prev.liveResult,
          idList: [],
          articles: [],
          stratifiedSample: undefined
        }
      : prev.liveResult;

  const nextResult: PipelineExecutionResult = {
    ...prev,
    mappedBlocks: payload.mappedBlocks,
    structuredAxes: nextStructuredAxes.length > 0 ? nextStructuredAxes : prev.structuredAxes,
    compiledInventory: payload.compiledInventory ?? prev.compiledInventory,
    pubmedQuery: payload.pubmedQuery,
    embaseQuery: payload.embaseQuery,
    cochraneQuery: payload.cochraneQuery,
    liveResult: nextLiveResult
  };

  return { nextResult, pubmedChanged };
}

/**
 * Source de vérité unique pour savoir si un `MappedBlock` est actif dans l'équation compilée.
 * L'absence de `active` vaut `true` (rétrocompatibilité D1/IndexedDB et tests existants).
 */
export function isMappedBlockActive(
  block: Pick<MappedBlock, 'active' | 'structuredAxis'>
): boolean {
  return block.active !== false && block.structuredAxis?.active !== false;
}

export interface ToggleBlockActiveStateResult {
  readonly blocks: MappedBlock[];
  readonly changed: boolean;
  readonly blockedReason?: 'last_positive_axis';
}

/**
 * Active ou désactive de façon réversible un axe (`P`, `I`, `C`, `O`, `NOT`) en préservant
 * intégralement ses descripteurs MeSH, synonymes, métadonnées et expansions BDPM.
 * Interdit de désactiver le dernier axe positif actif (hors `NOT`).
 */
export function toggleBlockActiveState(
  blocks: readonly MappedBlock[],
  picoType: MappedBlock['picoType'],
  nextActive: boolean
): ToggleBlockActiveStateResult {
  const targetIdx = blocks.findIndex((b) => b.picoType === picoType);
  if (targetIdx < 0) {
    return { blocks: [...blocks], changed: false };
  }

  const targetBlock = blocks[targetIdx];
  const currentActive = isMappedBlockActive(targetBlock);
  if (currentActive === nextActive) {
    return { blocks: [...blocks], changed: false };
  }

  if (!nextActive && picoType !== 'NOT') {
    const activePositiveCount = blocks.filter(
      (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
    ).length;
    if (activePositiveCount <= 1) {
      return {
        blocks: [...blocks],
        changed: false,
        blockedReason: 'last_positive_axis'
      };
    }
  }

  const nextBlocks = blocks.map((block, idx) => {
    if (idx !== targetIdx) return block;
    return {
      ...block,
      active: nextActive,
      ...(block.structuredAxis
        ? {
            structuredAxis: {
              ...block.structuredAxis,
              active: nextActive
            }
          }
        : {})
    };
  });

  return {
    blocks: nextBlocks,
    changed: true
  };
}

/**
 * Applique un toggle d'axe en Étape 2 sur `resultData` et `settings` en synchronisant
 * `settings.activePico` ET `resultData.picoFingerprint` dans le même cycle d'état afin
 * d'éviter tout faux déclenchement de `isPicoStale` / retour forcé à l'Étape 1.
 */
export function applyAxisToggleToReviewState(params: {
  readonly currentResult: PipelineExecutionResult;
  readonly picoInputs: PicoInputs;
  readonly currentSettings: PipelineSettings;
  readonly picoType: MappedBlock['picoType'];
  readonly nextActive: boolean;
}): {
  readonly changed: boolean;
  readonly blockedReason?: 'last_positive_axis';
  readonly nextSettings: PipelineSettings;
  readonly nextResult: PipelineExecutionResult;
} {
  const toggled = toggleBlockActiveState(
    params.currentResult.mappedBlocks,
    params.picoType,
    params.nextActive
  );
  if (!toggled.changed) {
    return {
      changed: false,
      ...(toggled.blockedReason ? { blockedReason: toggled.blockedReason } : {}),
      nextSettings: params.currentSettings,
      nextResult: params.currentResult
    };
  }

  const baseActivePico = params.currentSettings.activePico ?? {
    p: true,
    i: true,
    c: false,
    o: true,
    not: false
  };
  const axisKey = params.picoType.toLowerCase() as 'p' | 'i' | 'c' | 'o' | 'not';
  const nextActivePico = {
    ...baseActivePico,
    [axisKey]: params.nextActive
  };

  const nextSettings: PipelineSettings = {
    ...params.currentSettings,
    activePico: nextActivePico,
    previousAudit: undefined
  };

  const rebuilt = recompileBlockMutation(toggled.blocks, nextSettings);
  const { nextResult: updatedLocal } = applyLocalQueryUpdateToResult(params.currentResult, rebuilt);
  const nextResult: PipelineExecutionResult = {
    ...updatedLocal,
    picoFingerprint: computePicoGenerationFingerprint(params.picoInputs, nextSettings)
  };

  return {
    changed: true,
    nextSettings,
    nextResult
  };
}

/**
 * Détermine de façon déterministe si le raccourci « Désactiver l'axe O pour tester »
 * doit être affiché dans l'encart ambre « Décision méthodologique requise ».
 */
export function canShowDeactivateOutcomeEditorialShortcut(params: {
  readonly blocks: readonly MappedBlock[];
  readonly editorialDecisionTexts: readonly string[];
  readonly suggestedAxesToTest?: readonly SuggestedDeactivatableAxis[];
}): boolean {
  const oBlock = params.blocks.find((b) => b.picoType === 'O');
  if (!oBlock || !isMappedBlockActive(oBlock)) {
    return false;
  }
  const activePositiveCount = params.blocks.filter(
    (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
  ).length;
  if (activePositiveCount <= 1) {
    return false;
  }
  if (params.suggestedAxesToTest !== undefined) {
    return params.suggestedAxesToTest.includes('O');
  }
  return params.editorialDecisionTexts.some((txt) => isOutcomeDeactivationRecommendationText(txt));
}

/**
 * Détermine de façon déterministe si le raccourci « Désactiver l'axe C pour tester »
 * doit être affiché dans l'encart ambre « Décision méthodologique requise ».
 */
export function canShowDeactivateComparatorEditorialShortcut(params: {
  readonly blocks: readonly MappedBlock[];
  readonly editorialDecisionTexts: readonly string[];
  readonly suggestedAxesToTest?: readonly SuggestedDeactivatableAxis[];
}): boolean {
  const cBlock = params.blocks.find((b) => b.picoType === 'C');
  if (!cBlock || !isMappedBlockActive(cBlock)) {
    return false;
  }
  const activePositiveCount = params.blocks.filter(
    (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
  ).length;
  if (activePositiveCount <= 1) {
    return false;
  }
  if (params.suggestedAxesToTest !== undefined) {
    return params.suggestedAxesToTest.includes('C');
  }
  return params.editorialDecisionTexts.some((txt) =>
    isComparatorDeactivationRecommendationText(txt)
  );
}

/**
 * Calcule la valeur de `loadedQueryRef` lors d'un changement de session de revue (`reviewSessionId`).
 * Réinitialise systématiquement à `''` lorsqu'aucun corpus hydraté n'est présent pour la nouvelle
 * session, afin qu'une nouvelle revue partageant la même `pubmedQuery` ne reste jamais bloquée
 * sur un corpus vide.
 */
export function resolveSessionLoadedQueryReset(
  hydratedForQuery?: string,
  loadedArticleCount = 0
): string {
  const trimmedHydrated = (hydratedForQuery || '').trim();
  if (trimmedHydrated && loadedArticleCount > 0) {
    return trimmedHydrated;
  }
  return '';
}

/**
 * Détermine si une génération lancée depuis l'Étape 1 correspond à une nouvelle revue
 * (`!isRefinementFallback`) et nettoie alors `previousAudit` pour éviter toute contamination
 * d'état d'une revue précédente.
 */
export function resolveFreshReviewSettings(
  settings: PipelineSettings,
  isRefinementFallback: boolean
): { readonly nextSettings: PipelineSettings; readonly shouldResetReviewIdentity: boolean } {
  if (isRefinementFallback) {
    return {
      nextSettings: settings,
      shouldResetReviewIdentity: false
    };
  }
  return {
    nextSettings: settings.previousAudit
      ? { ...settings, previousAudit: undefined }
      : settings,
    shouldResetReviewIdentity: true
  };
}

/**
 * Applique le rapport d'audit IA manuel (`handleRunManualAiAudit`) sur `resultData`
 * en préservant strictement les blocs MeSH, les équations 3 bases et le comptage PubMed actifs.
 */
export function applyManualAiAuditReportToResult(
  prev: PipelineExecutionResult,
  critiqueReport: CritiqueReport
): PipelineExecutionResult {
  return {
    ...prev,
    critiqueReport
  };
}

export async function runMultiAgentPipeline(
  picoInputs: PicoInputs,
  settings: PipelineSettings,
  onStepProgress?: (stepId: number, status: string, message: string) => void
): Promise<PipelineExecutionResult> {
  onStepProgress?.(1, 'running', "Structuration des axes PICO & critères d'exclusion...");
  await new Promise((r) => setTimeout(r, 80));

  const activeBlocks = settings.activePico || { p: true, i: true, c: true, o: true, not: true };
  const activeConcepts: Array<{ type: 'P' | 'I' | 'C' | 'O' | 'NOT'; label: string; text: string }> = [];

  if (activeBlocks.p && picoInputs.p?.trim()) {
    activeConcepts.push({
      type: 'P',
      label: 'Population',
      text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.p))
    });
  }
  if (activeBlocks.i && picoInputs.i?.trim()) {
    activeConcepts.push({
      type: 'I',
      label: 'Intervention',
      text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.i))
    });
  }
  if (activeBlocks.c && picoInputs.c?.trim()) {
    activeConcepts.push({
      type: 'C',
      label: 'Comparaison',
      text: stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.c))
    });
  }
  if (activeBlocks.o && picoInputs.o?.trim()) {
    const cleanOutcome = stripIatrogenicTermsFromOutcome(
      stripInlineExclusionClauses(sanitizePicoConcept(picoInputs.o))
    );
    if (cleanOutcome) {
      activeConcepts.push({ type: 'O', label: 'Outcome', text: cleanOutcome });
    }
  }
  if (activeBlocks.not && picoInputs.not?.trim()) {
    activeConcepts.push({ type: 'NOT', label: 'Exclusion', text: sanitizePicoConcept(picoInputs.not) });
  }

  // COURT-CIRCUIT STRICT (Hard Drop) :
  // 1. Tout axe qualifié en `passive_comparator` ("Absence d'exposition", "Placebo", "Soins courants") est éliminé avant tout appel NLM/HeTOP.
  // 2. Tout axe qualifié en `demographic_unrestricted` ("Adultes en soins primaires", "Population générale") est éliminé dès lors qu'au moins un axe clinique (I ou O) est présent.
  let droppedComparatorReason: 'passive_comparator' | 'unresolved_mesh' | undefined;
  const hasSpecificClinicalAxis = activeConcepts.some((c) => c.type === 'I' || c.type === 'O');
  const filteredConcepts = activeConcepts.filter((item) => {
    const qual = inferDeterministicAxisQualification(item.type, item.text);
    if (qual.axisRole === 'passive_comparator') {
      if (item.type === 'C') {
        droppedComparatorReason = 'passive_comparator';
      }
      return false;
    }
    if (qual.axisRole === 'demographic_unrestricted' && hasSpecificClinicalAxis) {
      return false;
    }
    return true;
  });

  const coreConcepts = filteredConcepts.filter((c) => c.type !== 'NOT');
  if (coreConcepts.length === 0) {
    onStepProgress?.(1, 'error', "0 axe PICO actif. Renseignez au moins la Population (P) ou l'Intervention (I).");
      const critiqueReport: CritiqueReport = {
        score: 0,
        pressStatus: 'revision_required',
        pressAlertCount: 1,
        observations: ["🔴 Aucun axe PICO n'est actif. L'audit nécessite au moins un axe Population ou Intervention renseigné."],
        recommendations: ['Renseignez vos termes cliniques (Population ou Intervention) et vérifiez que leurs cases sont cochées.']
      };
      return {
        pubmedQuery: '',
        embaseQuery: '',
        cochraneQuery: '',
        mappedBlocks: [],
        structuredAxes: [],
        compiledInventory: [],
        liveResult: { count: 0, queryTranslation: '', articles: [], error: 'Aucun concept clinique PICO actif sélectionné.' },
        usedFallback: false,
        critiqueReport
      };
  }

  onStepProgress?.(
    1,
    'completed',
    `${filteredConcepts.length} axe(s) structuré(s) (dont ${filteredConcepts.filter((c) => c.type === 'NOT').length} exclusion).`
  );

  onStepProgress?.(2, 'running', 'Normalisation des concepts biomédicaux & vérification officielle HeTOP / NCBI MeSH...');

  // Normalisation LLM en concepts atomiques { conceptFr, conceptEn, synonymsTiab } pour tout axe sans concepts déjà normalisés
  const axesNeedingNormalization: Array<{ readonly key: 'p' | 'i' | 'c' | 'o' | 'not'; readonly text: string }> = [];
  for (const item of filteredConcepts) {
    const qualification = inferDeterministicAxisQualification(item.type, item.text);
    if (
      qualification.axisRole === 'passive_comparator' ||
      (qualification.axisRole === 'demographic_unrestricted' && hasSpecificClinicalAxis)
    ) {
      continue;
    }
    const axisKey = item.type.toLowerCase() as 'p' | 'i' | 'c' | 'o' | 'not';
    const existingAtomics = settings.qualifications?.[axisKey]?.atomicConcepts;
    if (!existingAtomics || existingAtomics.length === 0) {
      const queryTarget =
        item.type === 'O' && qualification.coreClinicalConcept
          ? qualification.coreClinicalConcept
          : item.text;
      axesNeedingNormalization.push({ key: axisKey, text: queryTarget });
    }
  }

  let normalizedConceptsMap: NormalizedPicoConceptsMap = {};
  if (axesNeedingNormalization.length > 0) {
    normalizedConceptsMap = await aiNormalizePicoConcepts(axesNeedingNormalization);
  }

  const mappedBlocks: MappedBlock[] = [];
  for (const item of filteredConcepts) {
    const qualification = inferDeterministicAxisQualification(item.type, item.text);
    if (
      qualification.axisRole === 'passive_comparator' ||
      (qualification.axisRole === 'demographic_unrestricted' && hasSpecificClinicalAxis)
    ) {
      continue;
    }

    const queryTarget =
      item.type === 'O' && qualification.coreClinicalConcept
        ? qualification.coreClinicalConcept
        : item.text;

    const axisKey = item.type.toLowerCase() as 'p' | 'i' | 'c' | 'o' | 'not';
    const englishHints = settings.qualifications?.[axisKey]?.englishCoreTerms;
    const atomicConcepts =
      settings.qualifications?.[axisKey]?.atomicConcepts ?? normalizedConceptsMap[axisKey];

    const { structuredAxis, meshDetails, descriptorMetadata } = await resolveStructuredAxisMesh(
      queryTarget,
      item.type,
      englishHints,
      atomicConcepts
    );

    if (!meshDetails && item.type === 'C' && !droppedComparatorReason) {
      droppedComparatorReason = 'unresolved_mesh';
    }

    if (meshDetails) {
      const descriptorsList =
        meshDetails.descriptors && meshDetails.descriptors.length > 0
          ? meshDetails.descriptors
          : meshDetails.meshId === 'Concept-SCR'
            ? []
            : [
                {
                  descriptor: meshDetails.descriptor,
                  meshId: meshDetails.meshId,
                  noExp: false,
                  isMajor: false,
                  allowedSubheadings: meshDetails.allowedSubheadings,
                  treeNumbers: meshDetails.treeNumbers,
                  isPharmacologicalSubstance: meshDetails.isPharmacologicalSubstance
                }
              ];

      const hasPharmaClassDescriptor = descriptorsList.some(
        (d) =>
          (d.treeNumbers ?? []).some((tn) => tn.trim().toUpperCase().startsWith('D27')) ||
          /\b(?:agents|drugs|inhibitors|antagonists|agonists|blockers|stimulants|depressants|therapeutics|preparations|compounds|derivatives|hormones|antibiotics|analgesics|anesthetics|vaccines|receptors|enzymes|analogues|analogs)\b/i.test(
            d.descriptor
          ) ||
          !d.isPharmacologicalSubstance
      );

      const isPharmaAxis =
        !hasPharmaClassDescriptor &&
        (qualification.axisRole === 'drug_inn_list' ||
          (descriptorsList.length > 1 && descriptorsList.every((d) => Boolean(d.isPharmacologicalSubstance))));

      const resolvedRole: PicoAxisRoleRust = isPharmaAxis
        ? 'drug_inn_list'
        : hasPharmaClassDescriptor && qualification.axisRole === 'drug_inn_list'
          ? 'therapeutic_class'
          : normalizeToRustAxisRole(item.type, qualification.axisRole);

      const explicitQualifiers =
        item.type !== 'NOT' && item.type !== 'C' ? [...(settings.qualifiers || [])] : [];
      const mergedQualifiers = Array.from(
        new Set([...explicitQualifiers, ...qualification.impliedSubheadings])
      );

      mappedBlocks.push({
        picoType: item.type,
        originalText: item.text,
        descriptor: meshDetails.descriptor,
        meshId: meshDetails.meshId || 'D-MeSH',
        descriptors: descriptorsList,
        entryTerms: meshDetails.entryTerms || [meshDetails.descriptor.toLowerCase()],
        truncationTerms: meshDetails.truncationTerms || [],
        selectedQualifiers: mergedQualifiers,
        allowedSubheadings: meshDetails.allowedSubheadings || [],
        axisRole: resolvedRole,
        impliedSubheadings: [...qualification.impliedSubheadings],
        isPharmacologicalSubstance: isPharmaAxis,
        structuredAxis,
        descriptorMetadata: Object.fromEntries(descriptorMetadata.entries()),
        ...(meshDetails.unresolvedMeshTerms && meshDetails.unresolvedMeshTerms.length > 0
          ? { unresolvedMeshTerms: meshDetails.unresolvedMeshTerms }
          : {})
      });
    }
  }

  const deduplicatedBlocks = deduplicatePopulationOutcomeMeshOverlap(
    deduplicateInterventionComparatorCollisions(mappedBlocks)
  );

  const totalDescriptors = deduplicatedBlocks.reduce((acc, b) => acc + b.descriptors.length, 0);
  const totalSynonyms = deduplicatedBlocks.reduce((acc, b) => acc + b.entryTerms.length, 0);
  onStepProgress?.(
    2,
    'completed',
    `${totalDescriptors} descripteur(s) MeSH et ${totalSynonyms} termes d'entrée identifiés.`
  );

  onStepProgress?.(3, 'running', 'Compilation algébrique déterministe (Filtre [tw], Dominance dérivationnelle, Subsomption)...');
  await new Promise((r) => setTimeout(r, 80));

  const { pubmedQuery, embaseQuery, cochraneQuery, compiledInventory } = buildQuerySyntax(deduplicatedBlocks, settings);

  onStepProgress?.(3, 'completed', 'Équations booléennes multi-bases construites.');

  onStepProgress?.(4, 'running', "Interrogation de l'API PubMed en direct (Best Match, échantillon stratifié)...");

  const liveResult = await queryPubMedLive(pubmedQuery, { maxResults: MAX_PUBMED_IMPORT_LIMIT, sort: 'relevance' });

  const sampleNote =
    liveResult.articles.length > 0
      ? ` (échantillon stratifié de ${liveResult.articles.length} titres prêt pour l'audit)`
      : '';
  onStepProgress?.(
    4,
    'completed',
    `${liveResult.count.toLocaleString('fr-FR')} article(s) trouvé(s) sur PubMed${sampleNote}.`
  );

  const critiqueReport = await evaluateQueryPressAndAudit({
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    mappedBlocks: deduplicatedBlocks,
    compiledInventory,
    activeCoreAxesCount: coreConcepts.length,
    liveResult,
    totalSynonyms,
    picoInputs,
    activeBlocks,
    settings,
    activeUserAxes: filteredConcepts.map((c) => ({ picoType: c.type, text: c.text })),
    onStepProgress
  });

  const structuredAxes = deduplicatedBlocks
    .map((b) => b.structuredAxis)
    .filter((axis): axis is StructuredAxis => Boolean(axis));

  return {
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    lastCountedPubMedQuery: liveResult.error ? undefined : pubmedQuery,
    picoFingerprint: computePicoGenerationFingerprint(picoInputs, settings),
    mappedBlocks: deduplicatedBlocks,
    structuredAxes,
    compiledInventory,
    droppedComparatorReason,
    liveResult,
    usedFallback: false,
    critiqueReport
  };
}

export type PipelineResultData = Awaited<ReturnType<typeof runMultiAgentPipeline>>;

export interface ApplyIncrementalPatchPipelineInput {
  readonly currentResult: PipelineResultData;
  readonly picoInputs: PicoInputs;
  readonly settings: PipelineSettings;
  readonly proposal: QueryPatchProposal;
  readonly onStepProgress?: (stepId: number, status: string, message: string) => void;
  readonly resolverOverride?: (group: ConceptGroup) => Promise<ConceptGroup>;
}

export interface ApplyIncrementalPatchPipelineOutput {
  readonly result: PipelineResultData;
  readonly patchResult: PatchApplicationResult;
  readonly rolledBackGroupIds: string[];
  readonly postCommitSummary?: PostCommitAuditSummary;
  readonly auditHistory?: readonly AuditIterationHistoryEntry[];
  readonly lastAuditedFingerprint?: string;
}

async function evaluateQueryPressAndAudit(params: {
  pubmedQuery: string;
  embaseQuery: string;
  cochraneQuery: string;
  mappedBlocks: MappedBlock[];
  compiledInventory: readonly CompiledAxisInventory[];
  activeCoreAxesCount: number;
  liveResult: Awaited<ReturnType<typeof queryPubMedLive>>;
  totalSynonyms: number;
  picoInputs: PicoInputs;
  activeBlocks: { p: boolean; i: boolean; c: boolean; o: boolean; not: boolean };
  settings: PipelineSettings;
  activeUserAxes: Array<{ picoType: 'P' | 'I' | 'C' | 'O' | 'NOT'; text: string }>;
  onStepProgress?: (stepId: number, status: string, message: string) => void;
}): Promise<CritiqueReport> {
  const {
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    mappedBlocks,
    compiledInventory,
    activeCoreAxesCount,
    liveResult,
    totalSynonyms,
    picoInputs,
    activeBlocks,
    settings,
    activeUserAxes,
    onStepProgress
  } = params;

  onStepProgress?.(5, 'running', "Calcul de l'indice PRESS déterministe & revue qualitative...");
  await new Promise((r) => setTimeout(r, 100));

  const sampleTitles = (liveResult.articles || []).map((a) => a.title).filter(Boolean);
  const descriptorNames = mappedBlocks.map((b) => b.descriptor);

  const effectiveAuditPico: PicoInputs = {
    p: activeBlocks.p ? picoInputs.p : '',
    i: activeBlocks.i ? picoInputs.i : '',
    c: activeBlocks.c ? picoInputs.c : '',
    o: activeBlocks.o ? picoInputs.o : '',
    not: activeBlocks.not ? (picoInputs.not || '') : ''
  };

  const pressReport = evaluatePressIndexDeterministic({
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    blocks: mappedBlocks,
    activeCoreAxesCount,
    articleCount: liveResult.count,
    totalSynonyms,
    hasActiveComparator: Boolean(activeBlocks.c && picoInputs.c?.trim()),
    hasActiveNot: Boolean(activeBlocks.not && picoInputs.not?.trim()),
    hasStrictHumansFilter: Boolean(settings.filters?.includes('humans')),
    compiledInventory,
    activeUserAxes
  });

  const deterministicPressAlerts: string[] = (pressReport.pressBreakdown || [])
    .filter((item) => item.status === 'warning' || item.status === 'penalty')
    .map((item) => `${item.label} : ${item.detail}`);

  const aiConfig = getAiConfig();
  const providerLabel = getActiveProviderLabel(aiConfig, 'reasoning');

  onStepProgress?.(
    5,
    'running',
    `Audit clinique & méthodologique (${providerLabel})...`
  );

  let critiqueReport: CritiqueReport = pressReport;

  if (!effectiveAuditPico.p && !effectiveAuditPico.i && !effectiveAuditPico.c && !effectiveAuditPico.o) {
    critiqueReport = {
      score: 0,
      pressStatus: 'revision_required',
      pressAlertCount: 1,
      observations: ["Aucun axe PICO n'a été renseigné pour cette recherche."],
      recommendations: ["Renseignez au minimum l'axe Population (P) et Intervention (I)."],
      pressBreakdown: pressReport.pressBreakdown
    };
  } else {
    try {
      const meshResolutionByAxis: AxisMeshResolutionSummary[] = mappedBlocks.map((b) => ({
        axis: b.picoType,
        validatedDescriptors: [
          ...b.descriptors
            .filter(
              (d) =>
                Boolean(
                  d.meshId &&
                    (/^[DC]\d+$/i.test(d.meshId.trim()) ||
                      (!d.meshId.startsWith('Concept-') && d.meshId !== 'Custom'))
                )
            )
            .map((d) => d.descriptor),
          ...(b.structuredAxis?.groups
            .filter((g) => !g.excludedByCochraneDefault && g.scrTerms.length > 0)
            .flatMap((g) => g.scrTerms.map((scr) => `${scr} [SCR NLM]`)) ?? [])
        ],
        unresolvedTerms: b.unresolvedMeshTerms ?? []
      }));

      const aiCritique = await aiAuditAndCritiqueQuery(
        effectiveAuditPico,
        pubmedQuery,
        descriptorNames,
        liveResult.count,
        sampleTitles,
        settings.previousAudit,
        liveResult.stratifiedSample,
        meshResolutionByAxis,
        compiledInventory,
        deterministicPressAlerts
      );
      if (aiCritique) {
        const finalized = finalizePressStatus(
          pressReport,
          aiCritique.observations,
          liveResult.count,
          false
        );
        critiqueReport = {
          score: pressReport.score,
          pressBreakdown: pressReport.pressBreakdown,
          pressStatus: finalized.pressStatus,
          pressAlertCount: finalized.pressAlertCount,
          observations: aiCritique.observations,
          recommendations: aiCritique.recommendations,
          ...(aiCritique.structuredRecommendations
            ? { structuredRecommendations: aiCritique.structuredRecommendations }
            : {}),
          ...(aiCritique.suggestedPharmaClassHints && aiCritique.suggestedPharmaClassHints.length > 0
            ? { suggestedPharmaClassHints: aiCritique.suggestedPharmaClassHints }
            : {}),
          ...(aiCritique.suggestedRemovableConcepts && aiCritique.suggestedRemovableConcepts.length > 0
            ? { suggestedRemovableConcepts: aiCritique.suggestedRemovableConcepts }
            : {}),
          ...(aiCritique.suggestedAxesToTest !== undefined
            ? { suggestedAxesToTest: aiCritique.suggestedAxesToTest }
            : {}),
          source: aiCritique.source,
          evaluatorModel: aiCritique.evaluatorModel
        };
      }
    } catch (err: unknown) {
      const auditErr = mapErrorToUserMessage(err);
      const degradedObservations: AuditObservationEntry[] = [
        ...pressReport.observations,
        { severity: 'warning', text: `Audit qualitatif IA indisponible : ${auditErr}` }
      ];
      const finalized = finalizePressStatus(
        pressReport,
        degradedObservations,
        liveResult.count,
        false
      );
      critiqueReport = {
        ...pressReport,
        observations: degradedObservations,
        recommendations: [
          ...pressReport.recommendations,
          `Vérifiez votre configuration IA dans les Paramètres : ${auditErr}`
        ],
        pressStatus: finalized.pressStatus,
        pressAlertCount: finalized.pressAlertCount,
        evaluatorModel: 'Contrôles PRESS (Audit IA indisponible)',
        auditError: auditErr
      };
    }
  }

  const sourceLabel =
    critiqueReport?.source === 'openai'
      ? `OpenAI (${critiqueReport.evaluatorModel || DEFAULT_REASONING_MODEL})`
      : 'Contrôles PRESS';

  const statusText =
    critiqueReport.pressStatus === 'revision_required'
      ? 'Révision requise'
      : critiqueReport.pressStatus === 'needs_refinement'
        ? `À affiner (${critiqueReport.pressAlertCount || 1})`
        : 'Stratégie conforme';

  onStepProgress?.(5, 'completed', `Analyse terminée (${sourceLabel}). Statut PRESS : ${statusText}.`);
  return critiqueReport;
}

function buildUpdatedMappedBlocksFromAxes(
  resolvedAxes: readonly StructuredAxis[],
  previousBlocks: readonly MappedBlock[],
  descriptorMetadataByAxis: ReadonlyMap<'P' | 'I' | 'C' | 'O' | 'NOT', ReadonlyMap<string, MeshDescriptorItem>>,
  settings: PipelineSettings
): MappedBlock[] {
  const updatedBlocks: MappedBlock[] = [];

  for (const axis of resolvedAxes) {
    if (!axis.active || axis.groups.length === 0) {
      continue;
    }

    const existingBlock = previousBlocks.find((b) => b.picoType === axis.picoType);
    const mergedMetaMap = new Map<string, MeshDescriptorItem>();

    if (existingBlock?.descriptorMetadata) {
      const rawEntries: Iterable<readonly [string, MeshDescriptorItem]> =
        existingBlock.descriptorMetadata instanceof Map
          ? existingBlock.descriptorMetadata.entries()
          : Object.entries(existingBlock.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
      for (const [key, item] of rawEntries) {
        if (item && typeof item === 'object') {
          mergedMetaMap.set(key, item);
        }
      }
    }

    for (const item of existingBlock?.descriptors || []) {
      if (item.descriptor && !mergedMetaMap.has(item.descriptor)) {
        mergedMetaMap.set(item.descriptor, item);
      }
    }

    const newlyResolvedMeta = descriptorMetadataByAxis.get(axis.picoType);
    if (newlyResolvedMeta) {
      for (const [key, item] of newlyResolvedMeta.entries()) {
        mergedMetaMap.set(key, item);
      }
    }

    const activeGroups = axis.groups.filter((g) => !g.excludedByCochraneDefault);
    const groupsForSummary = activeGroups.length > 0 ? activeGroups : axis.groups;

    const findInMergedMetaMap = (rawName: string): MeshDescriptorItem | undefined => {
      const direct = mergedMetaMap.get(rawName);
      if (direct) return direct;
      const clean = rawName
        .replace(/\[[^\]]+\]/g, '')
        .replace(/"/g, '')
        .split('/')[0]
        .trim()
        .toLowerCase();
      if (!clean) return undefined;
      for (const [key, item] of mergedMetaMap.entries()) {
        const cleanKey = key
          .replace(/\[[^\]]+\]/g, '')
          .replace(/"/g, '')
          .split('/')[0]
          .trim()
          .toLowerCase();
        if (cleanKey === clean || item.descriptor.trim().toLowerCase() === clean) {
          return item;
        }
      }
      return undefined;
    };

    const descriptors: MeshDescriptorItem[] = [];
    const seenDesc = new Set<string>();
    for (const group of groupsForSummary) {
      for (const descName of group.meshDescriptors) {
        if (seenDesc.has(descName)) continue;
        seenDesc.add(descName);
        const meta = findInMergedMetaMap(descName);
        if (meta) {
          descriptors.push(meta);
        } else {
          descriptors.push({
            descriptor: descName,
            meshId: 'D-MeSH',
            allowedSubheadings: [],
            noExp: false,
            isMajor: false
          });
        }
      }
    }

    const entryTerms = Array.from(
      new Set(groupsForSummary.flatMap((g) => [...g.freeTermsEn, ...g.scrTerms]))
    );
    const originalText = groupsForSummary
      .map((g) => (g.labelFr || g.conceptEn).trim())
      .filter(Boolean)
      .join(', ');

    const inferred = inferDeterministicAxisQualification(axis.picoType, originalText);
    const isNotAxis = axis.picoType === 'NOT';
    const explicitQualifiers =
      !isNotAxis && axis.picoType !== 'C' ? [...(settings.qualifiers || [])] : [];
    const mergedQualifiers = existingBlock?.selectedQualifiers
      ? [...existingBlock.selectedQualifiers]
      : explicitQualifiers;

    const primaryDescriptor =
      descriptors[0]?.descriptor ||
      groupsForSummary[0]?.conceptEn ||
      existingBlock?.descriptor ||
      originalText;
    const primaryMeshId =
      descriptors[0]?.meshId ||
      (groupsForSummary.some((g) => g.scrTerms.length > 0) ? 'Concept-SCR' : 'Concept-Libre');

    const mergedByClass: Record<string, InnClassExpansionEntry> = {};
    for (const g of groupsForSummary) {
      const groupEntries = getNormalizedInnExpansionsByClass(g);
      for (const [ui, entry] of Object.entries(groupEntries)) {
        mergedByClass[ui] = entry;
      }
    }
    const groupExpansionSummary = summarizeInnExpansionsByClass(mergedByClass);
    const existingExpansionSummary =
      !groupExpansionSummary.expandedInnTerms && existingBlock
        ? summarizeInnExpansionsByClass(getNormalizedInnExpansionsByClass(existingBlock))
        : {};
    const effectiveExpansionSummary = groupExpansionSummary.expandedInnTerms
      ? groupExpansionSummary
      : existingExpansionSummary;

    updatedBlocks.push({
      picoType: axis.picoType,
      originalText: originalText || existingBlock?.originalText || primaryDescriptor,
      descriptor: primaryDescriptor,
      meshId: primaryMeshId,
      descriptors,
      entryTerms,
      ...(effectiveExpansionSummary.expandedInnTerms
        ? { expandedInnTerms: effectiveExpansionSummary.expandedInnTerms }
        : {}),
      ...(effectiveExpansionSummary.innExpansionMeta
        ? { innExpansionMeta: effectiveExpansionSummary.innExpansionMeta }
        : {}),
      ...(effectiveExpansionSummary.innExpansionsByClass
        ? { innExpansionsByClass: effectiveExpansionSummary.innExpansionsByClass }
        : {}),
      truncationTerms: existingBlock?.truncationTerms || [],
      selectedQualifiers: mergedQualifiers,
      allowedSubheadings: existingBlock?.allowedSubheadings || [],
      axisRole: existingBlock?.axisRole ?? normalizeToRustAxisRole(axis.picoType, inferred.axisRole),
      impliedSubheadings: existingBlock?.impliedSubheadings
        ? [...existingBlock.impliedSubheadings]
        : [...inferred.impliedSubheadings],
      isPharmacologicalSubstance:
        existingBlock?.isPharmacologicalSubstance ??
        groupsForSummary.every((g) => g.kind === 'drug_inn'),
      structuredAxis: axis,
      descriptorMetadata: Object.fromEntries(mergedMetaMap.entries())
    });
  }

  return updatedBlocks;
}

/**
 * Applique un patch atomique sur les axes existants, résout uniquement les groupes dirty
 * (avec cliquet anti-régression MeSH), recompile les équations et relance PubMed + PRESS + Audit.
 */
export async function applyIncrementalPatchPipeline(
  input: ApplyIncrementalPatchPipelineInput
): Promise<ApplyIncrementalPatchPipelineOutput> {
  const { currentResult, picoInputs, settings, proposal, onStepProgress, resolverOverride } = input;

  const previousAxes: StructuredAxis[] =
    currentResult.structuredAxes && currentResult.structuredAxes.length > 0
      ? currentResult.structuredAxes
      : currentResult.mappedBlocks
          .map((b) => b.structuredAxis)
          .filter((axis): axis is StructuredAxis => Boolean(axis));

  onStepProgress?.(2, 'running', 'Application du patch atomique & résolution incrémentale NLM...');

  const pharmaClassesByGroupId = await resolveAllPharmaClassesByGroupIdFromBlocks(
    currentResult.mappedBlocks,
    settings.approach
  );

  const patchResult = applyQueryPatchTransaction(previousAxes, proposal, {
    initialComparatorActive: Boolean(settings.activePico?.c && picoInputs.c?.trim()),
    articleCount: currentResult.liveResult?.count,
    disableTruncation: settings.useTruncation === false,
    ...(pharmaClassesByGroupId.size > 0 ? { pharmaClassesByGroupId } : {})
  });

  const {
    resolvedAxes,
    rolledBackGroupIds,
    resolvedCount,
    mergedGroupLabels,
    descriptorMetadataByAxis
  } = await resolveDirtyGroupsIncrementalWithMetadata(previousAxes, patchResult, resolverOverride);

  const updatedBlocks = buildUpdatedMappedBlocksFromAxes(
    resolvedAxes,
    currentResult.mappedBlocks,
    descriptorMetadataByAxis,
    settings
  );
  const deduplicatedBlocks = await reconcileMappedBlocksWithPharmaIndex(
    deduplicatePopulationOutcomeMeshOverlap(
      deduplicateInterventionComparatorCollisions(updatedBlocks)
    ),
    settings.approach
  );
  const finalStructuredAxes = deduplicatedBlocks
    .map((b) => b.structuredAxis)
    .filter((axis): axis is StructuredAxis => Boolean(axis));

  const totalDescriptors = deduplicatedBlocks.reduce((acc, b) => acc + b.descriptors.length, 0);
  const totalSynonyms = deduplicatedBlocks.reduce((acc, b) => acc + b.entryTerms.length, 0);
  onStepProgress?.(
    2,
    'completed',
    `${resolvedCount} groupe(s) résolu(s) de manière incrémentale (${totalDescriptors} descripteur(s) MeSH, ${totalSynonyms} termes).`
  );

  onStepProgress?.(3, 'running', 'Recompilation algébrique déterministe...');
  const { pubmedQuery, embaseQuery, cochraneQuery, compiledInventory } = buildQuerySyntax(
    deduplicatedBlocks,
    settings
  );
  onStepProgress?.(3, 'completed', 'Équations booléennes multi-bases recompilées.');

  onStepProgress?.(4, 'running', "Interrogation de l'API PubMed en direct (Best Match)...");
  const liveResult = await queryPubMedLive(pubmedQuery, { maxResults: MAX_PUBMED_IMPORT_LIMIT, sort: 'relevance' });
  onStepProgress?.(
    4,
    'completed',
    `${liveResult.count.toLocaleString('fr-FR')} article(s) trouvé(s) sur PubMed.`
  );

  const activeBlocks = settings.activePico || { p: true, i: true, c: true, o: true, not: true };
  const activeCoreAxesCount = deduplicatedBlocks.filter(
    (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
  ).length;

  const normalizeQueryForComparison = (raw: string): string => raw.trim().replace(/\s+/g, ' ');
  const queryChanged =
    normalizeQueryForComparison(pubmedQuery) !==
    normalizeQueryForComparison(currentResult.pubmedQuery || '');

  const groupAxisLookup = new Map<string, 'P' | 'I' | 'C' | 'O' | 'NOT'>();
  for (const ax of [...previousAxes, ...patchResult.nextAxes]) {
    for (const g of ax.groups) {
      groupAxisLookup.set(g.id, ax.picoType);
    }
  }
  const touchedAxes = new Set<'P' | 'I' | 'C' | 'O' | 'NOT'>();
  for (const op of patchResult.appliedOps) {
    if ('axis' in op && op.axis) {
      touchedAxes.add(op.axis);
    } else if ('groupId' in op && op.groupId) {
      const axisForGroup = groupAxisLookup.get(op.groupId);
      if (axisForGroup) touchedAxes.add(axisForGroup);
    }
  }
  const subsumedTerms = Array.from(
    new Set(
      compiledInventory
        .filter((inv) =>
          touchedAxes.size > 0 ? touchedAxes.has(inv.axis) : inv.axis !== 'NOT'
        )
        .flatMap((inv) => inv.prunedBySubsumption ?? [])
    )
  );

  const droppedMalformedOps =
    proposal.droppedMalformedOps && proposal.droppedMalformedOps.length > 0
      ? [...proposal.droppedMalformedOps]
      : undefined;

  const postCommitSummary: PostCommitAuditSummary = {
    queryChanged,
    ...(mergedGroupLabels && mergedGroupLabels.length > 0
      ? { mergedGroupLabels: [...mergedGroupLabels] }
      : {}),
    ...(subsumedTerms.length > 0 ? { subsumedTerms } : {}),
    ...(droppedMalformedOps ? { droppedMalformedOps } : {})
  };

  const currentIterationNumber = settings.previousAudit?.iteration ?? 2;
  const auditHistory = appendCumulativeAuditHistory(settings.previousAudit?.history, {
    iteration: currentIterationNumber,
    queryChanged,
    appliedOps: patchResult.appliedOps,
    rejectedOps: patchResult.rejectedOps,
    rolledBackGroupIds,
    ...(droppedMalformedOps ? { droppedMalformedOps } : {})
  });
  const lastAuditedFingerprint = computeRefinementStateFingerprint(pubmedQuery, settings);

  const enrichedPreviousAudit: PreviousAuditContext | undefined = settings.previousAudit
    ? {
        ...settings.previousAudit,
        appliedOps: patchResult.appliedOps,
        rejectedOps: patchResult.rejectedOps,
        rolledBackGroupIds,
        postCommitSummary,
        lastAuditedFingerprint,
        history: auditHistory
      }
    : undefined;
  const auditSettings: PipelineSettings = enrichedPreviousAudit
    ? { ...settings, previousAudit: enrichedPreviousAudit }
    : settings;

  const critiqueReport = await evaluateQueryPressAndAudit({
    pubmedQuery,
    embaseQuery,
    cochraneQuery,
    mappedBlocks: deduplicatedBlocks,
    compiledInventory,
    activeCoreAxesCount,
    liveResult,
    totalSynonyms,
    picoInputs,
    activeBlocks,
    settings: auditSettings,
    activeUserAxes: deduplicatedBlocks.map((b) => ({ picoType: b.picoType, text: b.originalText })),
    onStepProgress
  });

  return {
    result: {
      pubmedQuery,
      embaseQuery,
      cochraneQuery,
      lastCountedPubMedQuery: liveResult.error ? undefined : pubmedQuery,
      picoFingerprint: computePicoGenerationFingerprint(picoInputs, settings),
      mappedBlocks: deduplicatedBlocks,
      structuredAxes: finalStructuredAxes,
      compiledInventory,
      droppedComparatorReason: currentResult.droppedComparatorReason,
      liveResult,
      usedFallback: false,
      critiqueReport
    },
    patchResult,
    rolledBackGroupIds,
    postCommitSummary,
    auditHistory,
    lastAuditedFingerprint
  };
}

function buildDescriptorNodeMetadataMap(
  block: MappedBlock
): ReadonlyMap<string, MeshDescriptorNodeRust> {
  const map = new Map<string, MeshDescriptorNodeRust>();
  const toNode = (item: MeshDescriptorItem): MeshDescriptorNodeRust => ({
    descriptor: item.descriptor,
    meshId: item.meshId,
    allowedSubheadings: item.allowedSubheadings,
    selectedSubheadings: item.qualifiers,
    ...(item.excludedQualifiers && item.excludedQualifiers.length > 0
      ? { excludedQualifiers: [...item.excludedQualifiers] }
      : {}),
    treeNumbers: item.treeNumbers,
    isPharmacologicalSubstance: item.isPharmacologicalSubstance,
    noExp: item.noExp,
    isMajor: item.isMajor
  });

  if (block.descriptorMetadata) {
    const rawEntries: Iterable<readonly [string, MeshDescriptorItem]> =
      block.descriptorMetadata instanceof Map
        ? block.descriptorMetadata.entries()
        : Object.entries(block.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
    for (const [key, item] of rawEntries) {
      if (item && typeof item === 'object') {
        map.set(key, toNode(item));
      }
    }
  }

  for (const item of block.descriptors || []) {
    if (!item.meshId || item.meshId.startsWith('Concept-') || item.meshId === 'Custom') {
      continue;
    }
    const existing = map.get(item.descriptor);
    map.set(item.descriptor, {
      ...(existing ?? toNode(item)),
      noExp: Boolean(item.noExp),
      isMajor: Boolean(item.isMajor),
      selectedSubheadings: item.qualifiers ?? existing?.selectedSubheadings,
      ...(item.excludedQualifiers !== undefined
        ? { excludedQualifiers: [...item.excludedQualifiers] }
        : existing?.excludedQualifiers
          ? { excludedQualifiers: [...existing.excludedQualifiers] }
          : {})
    });
  }

  return map;
}

/**
 * Calcule une empreinte déterministe de l'équation PubMed courante et des paramètres
 * d'axes/filtres afin d'éviter de relancer en boucle `aiProposeQueryPatch` après un patch nul.
 */
export function computeRefinementStateFingerprint(
  pubmedQuery: string,
  settings: PipelineSettings
): string {
  const normalizedQuery = (pubmedQuery || '').trim().replace(/\s+/g, ' ');
  const activePico = settings.activePico || { p: true, i: true, c: false, o: true, not: false };
  const dateRange = settings.dateRange;
  return JSON.stringify({
    pubmedQuery: normalizedQuery,
    strategy: settings.strategy || 'balanced',
    useTruncation: settings.useTruncation !== false,
    noExplode: Boolean(settings.noExplode),
    filters: [...(settings.filters || [])].sort(),
    qualifiers: [...(settings.qualifiers || [])].sort(),
    activePico: {
      p: Boolean(activePico.p),
      i: Boolean(activePico.i),
      c: Boolean(activePico.c),
      o: Boolean(activePico.o),
      not: Boolean(activePico.not)
    },
    dateRange: dateRange?.enabled
      ? {
          enabled: true,
          startYear: String(dateRange.startYear ?? ''),
          endYear: String(dateRange.endYear ?? ''),
          startDate: dateRange.startDate || '',
          endDate: dateRange.endDate || ''
        }
      : { enabled: false }
  });
}

/**
 * Calcule la nouvelle valeur de `lastNoOpPatchFingerprint` après un commit d'affinage :
 * - si `queryChanged === false` (commit no-op après résolution NLM / fusion / compilation),
 *   verrouille immédiatement l'empreinte de l'état courant (« Stratégie stabilisée ») ;
 * - si `queryChanged === true`, réinitialise le verrou (`null`).
 */
export function resolvePostCommitNoOpFingerprint(params: {
  readonly queryChanged: boolean;
  readonly nextPubmedQuery: string;
  readonly nextSettings: PipelineSettings;
}): string | null {
  if (!params.queryChanged) {
    return computeRefinementStateFingerprint(params.nextPubmedQuery, params.nextSettings);
  }
  return null;
}

/**
 * Détermine si une relance manuelle de l'audit IA doit préserver la mémoire cumulative
 * (`previousAudit`) ou repartir d'un audit neuf (équation / filtre modifié manuellement).
 */
export function resolveManualAuditContext(params: {
  readonly isAiAuditStale: boolean;
  readonly currentFingerprint: string;
  readonly previousAudit?: PreviousAuditContext;
}): {
  readonly previousAuditToUse: PreviousAuditContext | undefined;
  readonly shouldResetPreviousAudit: boolean;
  readonly shouldResetNoOpFingerprint: boolean;
} {
  const canPreserve =
    !params.isAiAuditStale &&
    Boolean(params.previousAudit) &&
    Boolean(params.previousAudit?.lastAuditedFingerprint) &&
    params.currentFingerprint === params.previousAudit?.lastAuditedFingerprint;

  if (canPreserve) {
    return {
      previousAuditToUse: params.previousAudit,
      shouldResetPreviousAudit: false,
      shouldResetNoOpFingerprint: false
    };
  }

  return {
    previousAuditToUse: undefined,
    shouldResetPreviousAudit: Boolean(params.previousAudit),
    shouldResetNoOpFingerprint: true
  };
}

function lastDayOfMonthUtc(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseFlexiblePubmedDateParts(
  rawDate: string,
  bound: 'start' | 'end'
): { readonly year: number; readonly month: number; readonly day: number } | null {
  const trimmed = rawDate.trim();
  if (!trimmed) return null;

  if (/^\d{4}$/.test(trimmed)) {
    const year = Number.parseInt(trimmed, 10);
    return bound === 'end' ? { year, month: 12, day: 31 } : { year, month: 1, day: 1 };
  }

  const ymMatch = /^(\d{4})[/-](\d{1,2})$/.exec(trimmed);
  if (ymMatch) {
    const year = Number.parseInt(ymMatch[1], 10);
    const month = Number.parseInt(ymMatch[2], 10);
    if (month < 1 || month > 12) return null;
    const day = bound === 'end' ? lastDayOfMonthUtc(year, month) : 1;
    return { year, month, day };
  }

  const ymdMatch = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(trimmed);
  if (ymdMatch) {
    const year = Number.parseInt(ymdMatch[1], 10);
    const month = Number.parseInt(ymdMatch[2], 10);
    const day = Number.parseInt(ymdMatch[3], 10);
    if (month < 1 || month > 12) return null;
    const maxDay = lastDayOfMonthUtc(year, month);
    if (day < 1 || day > maxDay) return null;
    return { year, month, day };
  }

  const dmyMatch = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(trimmed);
  if (dmyMatch) {
    const day = Number.parseInt(dmyMatch[1], 10);
    const month = Number.parseInt(dmyMatch[2], 10);
    const year = Number.parseInt(dmyMatch[3], 10);
    if (month < 1 || month > 12) return null;
    const maxDay = lastDayOfMonthUtc(year, month);
    if (day < 1 || day > maxDay) return null;
    return { year, month, day };
  }

  return null;
}

export function toEmbaseDate(isoOrSlashDate: string, bound: 'start' | 'end' = 'start'): string {
  const parsed = parseFlexiblePubmedDateParts(isoOrSlashDate, bound);
  if (!parsed) {
    return '';
  }
  const dd = String(parsed.day).padStart(2, '0');
  const mm = String(parsed.month).padStart(2, '0');
  const yyyy = String(parsed.year).padStart(4, '0');
  return `${dd}-${mm}-${yyyy}`;
}

function formatYmdSlash(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

function normalizeStartBoundForSearch(rawStart: string): string {
  const parsed = parseFlexiblePubmedDateParts(rawStart, 'start');
  if (parsed) {
    return `${String(parsed.year).padStart(4, '0')}/${String(parsed.month).padStart(2, '0')}/${String(parsed.day).padStart(2, '0')}`;
  }
  const clean = rawStart.trim().replace(/-/g, '/');
  if (/^\d{4}$/.test(clean)) return `${clean}/01/01`;
  return clean;
}

function normalizeEndBoundForSearch(rawEnd: string): string {
  const parsed = parseFlexiblePubmedDateParts(rawEnd, 'end');
  if (parsed) {
    return `${String(parsed.year).padStart(4, '0')}/${String(parsed.month).padStart(2, '0')}/${String(parsed.day).padStart(2, '0')}`;
  }
  const clean = rawEnd.trim().replace(/-/g, '/');
  if (/^\d{4}$/.test(clean)) return `${clean}/12/31`;
  return clean;
}

export interface EffectiveDateBounds {
  readonly enabled: boolean;
  readonly isLast5Years: boolean;
  readonly pubmedStart: string | null;
  readonly pubmedEnd: string | null;
  readonly embaseStart: string | null;
  readonly embaseEnd: string | null;
  readonly prosperoStartLabel: string | null;
  readonly prosperoEndLabel: string | null;
  readonly prosperoSummary: string;
}

/**
 * Calcule de façon déterministe et partagée les bornes de dates effectives pour PubMed,
 * Embase.com et PROSPERO (sans aucune date codée en dur).
 */
export function resolveEffectiveDateBounds(
  dateRange?: PipelineSettings['dateRange'],
  filters?: readonly string[],
  referenceDate: Date = new Date()
): EffectiveDateBounds {
  const todayYmd = formatYmdSlash(referenceDate);

  if (dateRange?.enabled === true) {
    const rawStartDate = (dateRange.startDate || '').trim();
    const rawStartYear =
      dateRange.startYear !== undefined && String(dateRange.startYear).trim()
        ? String(dateRange.startYear).trim()
        : '';
    const rawEndDate = (dateRange.endDate || '').trim();
    const rawEndYear =
      dateRange.endYear !== undefined && String(dateRange.endYear).trim()
        ? String(dateRange.endYear).trim()
        : '';

    const searchStartInput = rawStartDate || rawStartYear;
    const searchEndInput = rawEndDate || rawEndYear;

    if (searchStartInput || searchEndInput) {
      const pubmedStart = searchStartInput
        ? normalizeStartBoundForSearch(searchStartInput)
        : '1800/01/01';
      const pubmedEnd = searchEndInput
        ? normalizeEndBoundForSearch(searchEndInput)
        : '3000/12/31';
      const embaseStart = toEmbaseDate(pubmedStart, 'start');
      const embaseEnd = searchEndInput
        ? toEmbaseDate(pubmedEnd, 'end')
        : toEmbaseDate(todayYmd, 'end');
      const prosperoStartLabel = searchStartInput || 'from inception';
      const prosperoEndLabel = searchEndInput || 'up to date of searching';

      return {
        enabled: true,
        isLast5Years: false,
        pubmedStart,
        pubmedEnd,
        embaseStart,
        embaseEnd,
        prosperoStartLabel,
        prosperoEndLabel,
        prosperoSummary: `Date restrictions applied: start = ${prosperoStartLabel}; end = ${prosperoEndLabel}`
      };
    }
  }

  if (filters?.includes('last5')) {
    const fiveYearsAgo = new Date(referenceDate.getTime());
    fiveYearsAgo.setUTCFullYear(fiveYearsAgo.getUTCFullYear() - 5);
    const fiveYearsAgoYmd = formatYmdSlash(fiveYearsAgo);

    return {
      enabled: true,
      isLast5Years: true,
      pubmedStart: fiveYearsAgoYmd,
      pubmedEnd: todayYmd,
      embaseStart: toEmbaseDate(fiveYearsAgoYmd),
      embaseEnd: toEmbaseDate(todayYmd),
      prosperoStartLabel: 'last 5 years',
      prosperoEndLabel: 'up to date of searching',
      prosperoSummary: 'Date restrictions applied: last 5 years'
    };
  }

  return {
    enabled: false,
    isLast5Years: false,
    pubmedStart: null,
    pubmedEnd: null,
    embaseStart: null,
    embaseEnd: null,
    prosperoStartLabel: null,
    prosperoEndLabel: null,
    prosperoSummary: 'There are no search date restrictions'
  };
}

function extractGenericCollisionStem(descriptorNorm: string): string {
  const words = descriptorNorm.split(/\s+/).filter(Boolean);
  if (words.length !== 1) return '';
  const word = words[0];
  if (word.length < 6) return '';
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

function isBareGenericTermOfDescriptor(term: string, sharedNorm: string, sharedStem: string): boolean {
  const clean = term.trim().toLowerCase();
  if (!clean) return false;
  if (clean === sharedNorm) return true;
  if (sharedStem && !clean.includes(' ')) {
    if (clean === sharedStem || clean === `${sharedStem}s` || clean.startsWith(sharedStem)) {
      return true;
    }
  }
  return false;
}

function axisHasSpecificTermsBeyondDescriptor(
  block: MappedBlock,
  sharedNorm: string,
  sharedStem: string
): boolean {
  if (block.structuredAxis) {
    const activeGroups = block.structuredAxis.groups.filter((g) => !g.excludedByCochraneDefault);
    for (const g of activeGroups) {
      if (g.kind === 'drug_inn') return true;
      if (g.scrTerms.length > 0) return true;
      if (g.meshDescriptors.some((d) => d.trim().toLowerCase() !== sharedNorm)) return true;
      if (g.freeTermsEn.some((t) => !isBareGenericTermOfDescriptor(t, sharedNorm, sharedStem))) return true;
    }
    return false;
  }

  if (block.descriptors.some((d) => d.descriptor.trim().toLowerCase() !== sharedNorm)) return true;
  if (block.entryTerms.some((t) => !isBareGenericTermOfDescriptor(t, sharedNorm, sharedStem))) return true;
  return false;
}

function axisUsesDescriptorAsGenericFallback(block: MappedBlock, sharedNorm: string): boolean {
  if (!block.structuredAxis) return true;
  return block.structuredAxis.groups.some((g) => {
    if (g.excludedByCochraneDefault) return false;
    const hasDesc = g.meshDescriptors.some((d) => d.trim().toLowerCase() === sharedNorm);
    if (!hasDesc) return false;
    const broaderMatches = (g.broaderMeshRoot || '').trim().toLowerCase() === sharedNorm;
    const conceptDiffers = g.conceptEn.trim().toLowerCase() !== sharedNorm;
    return broaderMatches || conceptDiffers;
  });
}

function stripCollidingDescriptorsFromBlock(
  block: MappedBlock,
  collidingNorms: ReadonlyMap<string, string>
): MappedBlock {
  if (collidingNorms.size === 0) return block;

  const isBareColliding = (term: string): boolean => {
    for (const [sharedNorm, sharedStem] of collidingNorms.entries()) {
      if (isBareGenericTermOfDescriptor(term, sharedNorm, sharedStem)) return true;
    }
    return false;
  };

  const nextDescriptors = block.descriptors.filter(
    (d) => !collidingNorms.has(d.descriptor.trim().toLowerCase())
  );
  const nextEntryTerms = block.entryTerms.filter((t) => !isBareColliding(t));

  if (!block.structuredAxis) {
    return {
      ...block,
      descriptors: nextDescriptors,
      entryTerms: nextEntryTerms
    };
  }

  const nextGroups = block.structuredAxis.groups.map((g) => {
    const filteredMesh = g.meshDescriptors.filter(
      (d) => !collidingNorms.has(d.trim().toLowerCase())
    );
    const meshRemoved = filteredMesh.length !== g.meshDescriptors.length;
    const filteredFree = g.freeTermsEn.filter((t) => !isBareColliding(t));
    const broaderNorm = (g.broaderMeshRoot || '').trim().toLowerCase();
    const broaderCollides = Boolean(broaderNorm && collidingNorms.has(broaderNorm));
    if (!meshRemoved && filteredFree.length === g.freeTermsEn.length && !broaderCollides) {
      return g;
    }
    const nextState: 'mesh' | 'supplementary_concept' | 'free_text' =
      filteredMesh.length > 0
        ? 'mesh'
        : g.scrTerms.length > 0
          ? 'supplementary_concept'
          : 'free_text';
    const updatedGroup: ConceptGroup = {
      ...g,
      meshDescriptors: filteredMesh,
      freeTermsEn: filteredFree,
      resolutionState: nextState,
      ...(broaderCollides ? { broaderMeshRoot: undefined } : {})
    };
    if (broaderCollides) {
      delete (updatedGroup as { broaderMeshRoot?: string }).broaderMeshRoot;
    }
    return updatedGroup;
  });

  return {
    ...block,
    descriptors: nextDescriptors,
    entryTerms: nextEntryTerms,
    structuredAxis: {
      ...block.structuredAxis,
      groups: nextGroups
    }
  };
}

/**
 * Résout de manière déterministe les collisions booléennes I ∩ C :
 * lorsqu'un axe I et un axe C actifs partagent le même descripteur MeSH générique
 * issu d'un fallback broaderMeshRoot alors que chaque axe possède ses propres DCI/termes spécifiques,
 * ce descripteur dupliqué (et son radical générique nu) est retiré des deux axes en conflit.
 */
export function deduplicateInterventionComparatorCollisions(
  mappedBlocks: readonly MappedBlock[]
): MappedBlock[] {
  const iBlock = mappedBlocks.find((b) => b.picoType === 'I');
  const cBlock = mappedBlocks.find((b) => b.picoType === 'C');
  if (!iBlock || !cBlock) return [...mappedBlocks];

  const cInferred = inferDeterministicAxisQualification(
    cBlock.picoType,
    cBlock.originalText || cBlock.descriptor
  );
  const cRole = cBlock.axisRole ?? (cInferred.axisRole as PicoAxisRoleRust);
  if (cRole === ('passive_comparator' as PicoAxisRoleRust)) {
    return [...mappedBlocks];
  }

  const collectMeshNorms = (block: MappedBlock): Set<string> => {
    const norms = new Set<string>();
    if (block.structuredAxis) {
      for (const g of block.structuredAxis.groups) {
        if (g.excludedByCochraneDefault) continue;
        for (const d of g.meshDescriptors) {
          const norm = d.trim().toLowerCase();
          if (norm) norms.add(norm);
        }
      }
    } else {
      for (const d of block.descriptors) {
        if (d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom') {
          const norm = d.descriptor.trim().toLowerCase();
          if (norm) norms.add(norm);
        }
      }
    }
    return norms;
  };

  const iMeshes = collectMeshNorms(iBlock);
  const cMeshes = collectMeshNorms(cBlock);

  const collidingToStrip = new Map<string, string>();
  for (const sharedNorm of iMeshes) {
    if (!cMeshes.has(sharedNorm)) continue;
    const sharedStem = extractGenericCollisionStem(sharedNorm);
    const isGenericFallback =
      axisUsesDescriptorAsGenericFallback(iBlock, sharedNorm) ||
      axisUsesDescriptorAsGenericFallback(cBlock, sharedNorm);
    const bothHaveSpecificTerms =
      axisHasSpecificTermsBeyondDescriptor(iBlock, sharedNorm, sharedStem) &&
      axisHasSpecificTermsBeyondDescriptor(cBlock, sharedNorm, sharedStem);
    if (isGenericFallback && bothHaveSpecificTerms) {
      collidingToStrip.set(sharedNorm, sharedStem);
    }
  }

  if (collidingToStrip.size === 0) {
    return [...mappedBlocks];
  }

  return mappedBlocks.map((block) =>
    block.picoType === 'I' || block.picoType === 'C'
      ? stripCollidingDescriptorsFromBlock(block, collidingToStrip)
      : block
  );
}

/**
 * Déduplication déterministe des descripteurs `[Mesh]` partagés entre `P` et `O` :
 * si un groupe de l'axe `O` résout sur un descripteur `[Mesh]` déjà présent dans `P`
 * (ex. `"Migraine Disorders"[Mesh]` pour « fréquence des crises de migraine »)
 * ET possède des variantes textuelles propres (`[tiab]`), on retire ce `[Mesh]` redondant
 * de `O` tout en conservant les `[tiab]` spécifiques d'`O`.
 */
export function deduplicatePopulationOutcomeMeshOverlap(
  mappedBlocks: readonly MappedBlock[]
): MappedBlock[] {
  const pBlock = mappedBlocks.find((b) => b.picoType === 'P');
  const oBlock = mappedBlocks.find((b) => b.picoType === 'O');
  if (!pBlock || !oBlock) return [...mappedBlocks];

  const pMeshNorms = new Set<string>();
  if (pBlock.structuredAxis) {
    for (const g of pBlock.structuredAxis.groups) {
      if (g.excludedByCochraneDefault) continue;
      for (const d of g.meshDescriptors) {
        const norm = d.trim().toLowerCase();
        if (norm) pMeshNorms.add(norm);
      }
    }
  } else {
    for (const d of pBlock.descriptors) {
      if (d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom') {
        const norm = d.descriptor.trim().toLowerCase();
        if (norm) pMeshNorms.add(norm);
      }
    }
  }
  if (pMeshNorms.size === 0) return [...mappedBlocks];

  const strippedFromO = new Set<string>();

  if (oBlock.structuredAxis) {
    const nextGroups = oBlock.structuredAxis.groups.map((g) => {
      const overlapping = g.meshDescriptors.filter((d) => pMeshNorms.has(d.trim().toLowerCase()));
      if (overlapping.length === 0) return g;

      const overlappingSet = new Set(overlapping.map((d) => d.trim().toLowerCase()));
      const specificFreeTerms = g.freeTermsEn.filter(
        (t) => !overlappingSet.has(t.trim().toLowerCase())
      );
      const hasSpecificTerms = specificFreeTerms.length > 0 || g.scrTerms.length > 0;
      if (!hasSpecificTerms) return g;

      for (const norm of overlappingSet) strippedFromO.add(norm);
      const nextMesh = g.meshDescriptors.filter((d) => !overlappingSet.has(d.trim().toLowerCase()));
      const nextState: 'mesh' | 'supplementary_concept' | 'free_text' =
        nextMesh.length > 0
          ? 'mesh'
          : g.scrTerms.length > 0
            ? 'supplementary_concept'
            : 'free_text';

      return {
        ...g,
        meshDescriptors: nextMesh,
        freeTermsEn: specificFreeTerms,
        resolutionState: nextState
      };
    });

    if (strippedFromO.size === 0) return [...mappedBlocks];

    const retainedOMeshNorms = new Set<string>();
    for (const g of nextGroups) {
      for (const d of g.meshDescriptors) retainedOMeshNorms.add(d.trim().toLowerCase());
    }
    const nextDescriptors = oBlock.descriptors.filter((d) => {
      const norm = d.descriptor.trim().toLowerCase();
      return !strippedFromO.has(norm) || retainedOMeshNorms.has(norm);
    });
    const nextEntryTerms = oBlock.entryTerms.filter(
      (t) => !strippedFromO.has(t.trim().toLowerCase()) || retainedOMeshNorms.has(t.trim().toLowerCase())
    );

    return mappedBlocks.map((block) =>
      block.picoType === 'O'
        ? {
            ...block,
            descriptors: nextDescriptors,
            entryTerms: nextEntryTerms,
            structuredAxis: {
              ...block.structuredAxis!,
              groups: nextGroups
            }
          }
        : block
    );
  }

  // Fallback legacy sans structuredAxis
  const overlappingLegacy = oBlock.descriptors.filter(
    (d) =>
      d.meshId &&
      !d.meshId.startsWith('Concept-') &&
      d.meshId !== 'Custom' &&
      pMeshNorms.has(d.descriptor.trim().toLowerCase())
  );
  if (overlappingLegacy.length === 0) return [...mappedBlocks];

  const overlappingSet = new Set(overlappingLegacy.map((d) => d.descriptor.trim().toLowerCase()));
  const specificEntries = oBlock.entryTerms.filter(
    (t) => !overlappingSet.has(t.trim().toLowerCase())
  );
  if (specificEntries.length === 0) return [...mappedBlocks];

  const nextDescriptors = oBlock.descriptors.filter(
    (d) => !overlappingSet.has(d.descriptor.trim().toLowerCase())
  );

  return mappedBlocks.map((block) =>
    block.picoType === 'O'
      ? {
          ...block,
          descriptors: nextDescriptors,
          entryTerms: specificEntries
        }
      : block
  );
}

/**
 * Ajoute un terme libre (entry term) à un MappedBlock et le synchronise
 * dans `structuredAxis.groups` pour que `compileStructuredAxisRust` le compile.
 */
export function addEntryTermToBlock(block: MappedBlock, rawTerm: string): MappedBlock {
  const clean = rawTerm.trim().toLowerCase();
  if (!clean) return block;

  const alreadyInEntryTerms = block.entryTerms.some((t) => t.trim().toLowerCase() === clean);
  if (alreadyInEntryTerms) return block;

  const nextEntryTerms = [...block.entryTerms, clean];

  if (!block.structuredAxis || block.structuredAxis.groups.length === 0) {
    return {
      ...block,
      entryTerms: nextEntryTerms
    };
  }

  const activeGroupIndex = block.structuredAxis.groups.findIndex((g) => !g.excludedByCochraneDefault);
  const targetIndex = activeGroupIndex >= 0 ? activeGroupIndex : 0;

  const nextGroups = block.structuredAxis.groups.map((group, idx) => {
    if (idx !== targetIndex) return group;
    const alreadyInFreeTerms = group.freeTermsEn.some((t) => t.trim().toLowerCase() === clean);
    if (alreadyInFreeTerms) return group;
    return {
      ...group,
      freeTermsEn: [...group.freeTermsEn, clean]
    };
  });

  return {
    ...block,
    entryTerms: nextEntryTerms,
    structuredAxis: {
      ...block.structuredAxis,
      groups: nextGroups
    }
  };
}

/**
 * Retire un terme libre (insensible à la casse) d'un MappedBlock
 * et de tous les groupes (`freeTermsEn` et `scrTerms`) de son `structuredAxis`.
 */
export function removeEntryTermFromBlock(block: MappedBlock, termToRemove: string): MappedBlock {
  const targetNorm = termToRemove.trim().toLowerCase();
  if (!targetNorm) return block;

  const nextEntryTerms = block.entryTerms.filter((t) => t.trim().toLowerCase() !== targetNorm);

  if (!block.structuredAxis) {
    return {
      ...block,
      entryTerms: nextEntryTerms
    };
  }

  const nextGroups = block.structuredAxis.groups.map((group) => ({
    ...group,
    freeTermsEn: group.freeTermsEn.filter((t) => t.trim().toLowerCase() !== targetNorm),
    scrTerms: group.scrTerms.filter((t) => t.trim().toLowerCase() !== targetNorm)
  }));

  return {
    ...block,
    entryTerms: nextEntryTerms,
    structuredAxis: {
      ...block.structuredAxis,
      groups: nextGroups
    }
  };
}

/**
 * Inverse `noExp` ou `isMajor` sur un descripteur MeSH d'un MappedBlock
 * et synchronise `descriptorMetadata` (sérialisé en Record via Object.fromEntries).
 */
export function toggleDescriptorOptionOnBlock(
  block: MappedBlock,
  descIdx: number,
  field: 'noExp' | 'isMajor'
): MappedBlock {
  if (descIdx < 0 || descIdx >= block.descriptors.length) {
    return block;
  }

  const targetDesc = block.descriptors[descIdx];
  const updatedDesc: MeshDescriptorItem = {
    ...targetDesc,
    [field]: !targetDesc[field]
  };
  const nextDescriptors = block.descriptors.map((d, idx) => (idx === descIdx ? updatedDesc : d));

  const nextMetaMap = new Map<string, MeshDescriptorItem>();
  if (block.descriptorMetadata) {
    const rawEntries: Iterable<readonly [string, MeshDescriptorItem]> =
      block.descriptorMetadata instanceof Map
        ? block.descriptorMetadata.entries()
        : Object.entries(block.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
    for (const [key, item] of rawEntries) {
      if (item && typeof item === 'object') {
        nextMetaMap.set(key, item);
      }
    }
  }

  const existingMeta = nextMetaMap.get(targetDesc.descriptor);
  nextMetaMap.set(targetDesc.descriptor, {
    ...(existingMeta ?? targetDesc),
    [field]: updatedDesc[field]
  });

  return {
    ...block,
    descriptors: nextDescriptors,
    descriptorMetadata: Object.fromEntries(nextMetaMap.entries())
  };
}

export const GENERIC_PLACEHOLDER_MESH_IDS = new Set<string>([
  'D004364', // Pharmaceutical Preparations
  'D011307', // Prescription Drugs
  'D009585' // Nonprescription Drugs
]);

/**
 * Retourne les identifiants MeSH des descripteurs génériques de remplissage présents sur un bloc
 * (ex. `D004364` *Pharmaceutical Preparations*, `D011307` *Prescription Drugs*, `D009585` *Nonprescription Drugs*)
 * éligibles au remplacement lors de l'ajout d'une classe BDPM/ATC.
 */
export function getGenericPlaceholderDescriptorIds(block: MappedBlock): string[] {
  const out: string[] = [];
  for (const desc of block.descriptors || []) {
    const normId = (desc.meshId || '').trim().toUpperCase();
    if (GENERIC_PLACEHOLDER_MESH_IDS.has(normId) && !out.includes(normId)) {
      out.push(normId);
    }
  }
  return out;
}

const LIKELY_PHARMA_AXIS_TEXT_RE =
  /\b(?:m[ée]dicaments?|pharmacoth[ée]rap\w*|pharmacolog\w*|chimioth[ée]rap\w*|antibioth[ée]rap\w*|antihypertens\w*|antipsychot\w*|antid[ée]press\w*|anticoagul\w*|antiagr[ée]g\w*|antalg\w*|analg[ée]s\w*|statin\w*|cortico[ïi]d\w*|inhibiteurs?|antagonistes?|agonistes?|bloqueurs?|drugs?|medications?|pharmaceuticals?|pharmacotherapy|chemotherapy|antibiotics?)\b/i;

const EDITORIAL_PHARMA_MENTION_RE =
  /\b(?:classes?\s+th[ée]rapeutiques?|classes?\s+m[ée]dicamenteuses?|dci|substances?\s+actives?|mol[ée]cules?|m[ée]dicaments?|drug\s+class(?:es)?|therapeutic\s+class(?:es)?|inn|pharmacolog\w*)\b/i;

/**
 * Détermine si un bloc (généralement l'axe `I`) porte un signal pharmacologique réel
 * (Tree Number NLM `D*`, rôle/kind médicamenteux ou signal lexical pharmacologique explicite),
 * afin de ne pas traiter une chirurgie, psychothérapie, rééducation ou imagerie comme un axe médicament.
 */
export function isLikelyPharmaAxisBlock(block: MappedBlock | undefined): boolean {
  if (!block) return false;
  if (getGenericPlaceholderDescriptorIds(block).length > 0) {
    return true;
  }

  // Priorité absolue aux Tree Numbers officiels NLM : si tous les descripteurs MeSH résolus
  // du bloc possèdent des Tree Numbers non vides et qu'AUCUN n'appartient à la branche D
  // (Chemicals and Drugs), le bloc est non pharmacologique (ex. E01 Ultrasonography, E04 chirurgie,
  // F04 psychothérapie), indépendamment du `kind` LLM ou de la regex textuelle.
  const resolvedMeshDescriptors = (block.descriptors || []).filter(
    (d) => Boolean(d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom')
  );
  if (
    resolvedMeshDescriptors.length > 0 &&
    resolvedMeshDescriptors.every((d) => (d.treeNumbers?.length ?? 0) > 0)
  ) {
    const hasBranchD = resolvedMeshDescriptors.some((d) =>
      (d.treeNumbers ?? []).some((tn) => /^D\d/i.test(tn.trim()))
    );
    return hasBranchD;
  }

  if (block.isPharmacologicalSubstance) return true;
  if (block.axisRole === 'therapeutic_class' || block.axisRole === 'drug_inn_list') {
    return true;
  }
  if (
    (block.descriptors || []).some((d) =>
      (d.treeNumbers ?? []).some((tn) => /^D\d/i.test(tn.trim()))
    )
  ) {
    return true;
  }
  if (
    block.structuredAxis?.groups.some(
      (g) => !g.excludedByCochraneDefault && (g.kind === 'drug_class' || g.kind === 'drug_inn')
    )
  ) {
    return true;
  }
  const textSample = `${block.originalText || ''} ${block.descriptor || ''}`.trim();
  return textSample.length > 0 && LIKELY_PHARMA_AXIS_TEXT_RE.test(textSample);
}

/**
 * Détermine si le raccourci `+ Ajouter une classe thérapeutique (BDPM/ATC)` doit être affiché
 * dans l'encart ambre « Décision méthodologique requise ».
 * Ne se déclenche JAMAIS uniquement parce que `pharmaMatches.length === 0` (évite tout faux positif
 * sur les questions chirurgicales, psychothérapeutiques, rééducatives ou diagnostiques).
 */
export function shouldShowAddPharmaClassShortcut(params: {
  readonly activeIBlock?: MappedBlock;
  readonly verifiedPharmaHintsCount?: number;
  readonly excludedSuperclassesCount?: number;
  readonly pharmaMatchesCount?: number;
  readonly editorialDecisionTexts?: readonly string[];
}): boolean {
  const { activeIBlock } = params;
  if (!activeIBlock || !isMappedBlockActive(activeIBlock)) {
    return false;
  }
  if ((params.verifiedPharmaHintsCount ?? 0) > 0) {
    return true;
  }
  if ((params.excludedSuperclassesCount ?? 0) > 0) {
    return true;
  }
  if (getGenericPlaceholderDescriptorIds(activeIBlock).length > 0) {
    return true;
  }
  if (
    (params.pharmaMatchesCount ?? 0) > 0 &&
    (params.editorialDecisionTexts ?? []).some((txt) => EDITORIAL_PHARMA_MENTION_RE.test(txt))
  ) {
    return true;
  }
  return isLikelyPharmaAxisBlock(activeIBlock);
}

function cloneBlockDescriptorMetadataMap(block: MappedBlock): Map<string, MeshDescriptorItem> {
  const map = new Map<string, MeshDescriptorItem>();
  if (block.descriptorMetadata) {
    const rawEntries: Iterable<readonly [string, MeshDescriptorItem]> =
      block.descriptorMetadata instanceof Map
        ? block.descriptorMetadata.entries()
        : Object.entries(block.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
    for (const [key, item] of rawEntries) {
      if (item && typeof item === 'object') {
        map.set(key, { ...item });
      }
    }
  }
  for (const desc of block.descriptors || []) {
    if (desc.descriptor && !map.has(desc.descriptor)) {
      map.set(desc.descriptor, { ...desc });
    }
  }
  return map;
}

function normalizeQualifierComparisonKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s+/g, ' ');
}

function generateNextBlockGroupId(
  picoType: MappedBlock['picoType'],
  groups: readonly ConceptGroup[]
): string {
  const prefix = picoType.toLowerCase();
  const re = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  let maxNum = 0;
  const existing = new Set<string>();
  for (const g of groups) {
    existing.add(g.id.toLowerCase());
    const m = re.exec(g.id);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  let next = maxNum + 1;
  while (existing.has(`${prefix}-${next}`)) next += 1;
  return `${prefix}-${next}`;
}

/**
 * Ajoute une classe thérapeutique issue de l'index BDPM/ATC (`Dxxxxxx` ou `ATC4:XXXXX`)
 * sur un bloc `I` ou `C`, enregistre sa clé pour ouvrir immédiatement son tiroir BDPM,
 * et remplace optionnellement les descripteurs génériques spécifiés (ex. `D004364`).
 */
export function addPharmaClassToBlock(
  block: MappedBlock,
  cls: PharmaClassLookupResult,
  options?: { readonly replaceGenericDescriptorIds?: readonly string[] }
): MappedBlock {
  const replaceIds = new Set(
    (options?.replaceGenericDescriptorIds ?? []).map((id) => id.trim().toUpperCase()).filter(Boolean)
  );
  const replacedDescLabels = new Set<string>();
  for (const desc of block.descriptors || []) {
    if (replaceIds.has((desc.meshId || '').trim().toUpperCase())) {
      replacedDescLabels.add(desc.descriptor.trim().toLowerCase());
    }
  }

  let nextDescriptors = (block.descriptors || []).filter(
    (d) => !replaceIds.has((d.meshId || '').trim().toUpperCase())
  );
  const nextMetaMap = cloneBlockDescriptorMetadataMap(block);
  for (const [key, item] of Array.from(nextMetaMap.entries())) {
    if (
      replaceIds.has((item.meshId || '').trim().toUpperCase()) ||
      replacedDescLabels.has(key.trim().toLowerCase())
    ) {
      nextMetaMap.delete(key);
    }
  }

  const isValidMeshUi = /^D\d{6,}$/i.test((cls.meshUi || '').trim());
  const normalizedUi = cls.meshUi.trim().toUpperCase();
  const cleanLabelEn = (cls.meshLabel || '').trim();
  const cleanLabelLower = cleanLabelEn.toLowerCase();

  if (isValidMeshUi && cleanLabelEn) {
    const alreadyPresent = nextDescriptors.some(
      (d) =>
        d.meshId.trim().toUpperCase() === normalizedUi ||
        d.descriptor.trim().toLowerCase() === cleanLabelLower
    );
    if (!alreadyPresent) {
      const newDesc: MeshDescriptorItem = {
        descriptor: cleanLabelEn,
        meshId: normalizedUi,
        noExp: false,
        isMajor: false,
        qualifiers: [],
        isPharmacologicalSubstance: false
      };
      nextDescriptors = [...nextDescriptors, newDesc];
      nextMetaMap.set(cleanLabelEn, newDesc);
    }
  }

  const candidateFreeTerms = isValidEnglishSearchTerm(cleanLabelLower)
    ? [cleanLabelLower]
    : cls.molecules.slice(0, 3).map((m) => m.inn).filter((t) => isValidEnglishSearchTerm(t));

  let nextStructuredAxis: StructuredAxis | undefined = block.structuredAxis;
  if (block.structuredAxis) {
    const filteredGroups = block.structuredAxis.groups
      .map((g) => {
        if (replacedDescLabels.size === 0) return g;
        const remainingMesh = g.meshDescriptors.filter(
          (md) => !replacedDescLabels.has(md.trim().toLowerCase())
        );
        const hadReplacedMesh = remainingMesh.length !== g.meshDescriptors.length;
        if (!hadReplacedMesh) return g;
        const remainingFree = g.freeTermsEn.filter(
          (ft) => !replacedDescLabels.has(ft.trim().toLowerCase())
        );
        const stillHasOwnContent =
          remainingMesh.length > 0 ||
          (g.scrTerms?.length ?? 0) > 0 ||
          (g.expandedInnTerms?.length ?? 0) > 0;
        if (!stillHasOwnContent) {
          return null;
        }
        return {
          ...g,
          meshDescriptors: remainingMesh,
          freeTermsEn: remainingFree,
          resolutionState:
            remainingMesh.length > 0
              ? ('mesh' as const)
              : g.scrTerms.length > 0
                ? ('supplementary_concept' as const)
                : ('free_text' as const)
        };
      })
      .filter((g): g is ConceptGroup => g !== null);

    const alreadyHasGroup = filteredGroups.some(
      (g) =>
        (isValidMeshUi &&
          g.meshDescriptors.some((md) => md.trim().toLowerCase() === cleanLabelLower)) ||
        (g.conceptEn || '').trim().toLowerCase() === cleanLabelLower
    );

    const nextGroups = alreadyHasGroup
      ? filteredGroups
      : [
          ...filteredGroups,
          {
            id: generateNextBlockGroupId(block.picoType, filteredGroups),
            labelFr: (cls.labelFr || cleanLabelEn || normalizedUi).trim(),
            conceptEn: cleanLabelEn || normalizedUi,
            kind: 'drug_class' as const,
            meshDescriptors: isValidMeshUi && cleanLabelEn ? [cleanLabelEn] : [],
            scrTerms: [],
            freeTermsEn: candidateFreeTerms,
            resolutionState: isValidMeshUi && cleanLabelEn ? ('mesh' as const) : ('free_text' as const)
          }
        ];

    nextStructuredAxis = {
      ...block.structuredAxis,
      active: block.structuredAxis.active,
      groups: nextGroups
    };
  }

  const nextEntryTerms = nextStructuredAxis
    ? Array.from(
        new Set(
          nextStructuredAxis.groups
            .filter((g) => !g.excludedByCochraneDefault)
            .flatMap((g) => [...g.freeTermsEn, ...g.scrTerms])
        )
      )
    : Array.from(
        new Set([
          ...(block.entryTerms || []).filter(
            (t) => !replacedDescLabels.has(t.trim().toLowerCase())
          ),
          ...candidateFreeTerms
        ])
      );

  const nextAttachedKeys = registerAttachedPharmaClassKey(block.attachedPharmaClassKeys, cls);
  const primaryDesc = nextDescriptors[0];

  return {
    ...block,
    descriptor: primaryDesc?.descriptor || cleanLabelEn || block.descriptor,
    meshId: primaryDesc?.meshId || (isValidMeshUi ? normalizedUi : block.meshId),
    descriptors: nextDescriptors,
    entryTerms: nextEntryTerms,
    attachedPharmaClassKeys: nextAttachedKeys,
    ...(nextStructuredAxis ? { structuredAxis: nextStructuredAxis } : {}),
    descriptorMetadata: Object.fromEntries(nextMetaMap.entries())
  };
}

export interface RemoveDescriptorOrGroupResult {
  readonly block: MappedBlock;
  readonly removed: boolean;
  readonly blockedReason?: 'last_emittable_term';
}

/**
 * Retire un descripteur MeSH (et son groupe associé s'il devient vide) d'un bloc,
 * en bloquant proprement (`blockedReason: 'last_emittable_term'`) si cela viderait
 * totalement l'axe de tout terme émettable.
 */
export function removeDescriptorOrGroupFromBlock(
  block: MappedBlock,
  descriptorIdOrMeshLabel: string
): RemoveDescriptorOrGroupResult {
  const needle = (descriptorIdOrMeshLabel || '').trim().toLowerCase();
  if (!needle) {
    return { block, removed: false };
  }

  const targetDesc = (block.descriptors || []).find(
    (d) =>
      d.meshId.trim().toLowerCase() === needle || d.descriptor.trim().toLowerCase() === needle
  );
  if (!targetDesc) {
    return { block, removed: false };
  }

  const targetMeshIdLower = targetDesc.meshId.trim().toLowerCase();
  const targetLabelLower = targetDesc.descriptor.trim().toLowerCase();

  const nextDescriptors = (block.descriptors || []).filter(
    (d) =>
      !(
        d.meshId.trim().toLowerCase() === targetMeshIdLower &&
        d.descriptor.trim().toLowerCase() === targetLabelLower
      )
  );

  const nextMetaMap = cloneBlockDescriptorMetadataMap(block);
  for (const [key, item] of Array.from(nextMetaMap.entries())) {
    if (
      key.trim().toLowerCase() === targetLabelLower ||
      (item.meshId.trim().toLowerCase() === targetMeshIdLower &&
        item.descriptor.trim().toLowerCase() === targetLabelLower)
    ) {
      nextMetaMap.delete(key);
    }
  }

  let nextStructuredAxis: StructuredAxis | undefined = block.structuredAxis;
  let nextEntryTerms = [...(block.entryTerms || [])];

  if (block.structuredAxis) {
    const nextGroups = block.structuredAxis.groups
      .map((g) => {
        const remainingMesh = g.meshDescriptors.filter(
          (md) => md.trim().toLowerCase() !== targetLabelLower
        );
        if (remainingMesh.length === g.meshDescriptors.length) {
          return g;
        }
        const remainingFree = g.freeTermsEn.filter(
          (ft) => ft.trim().toLowerCase() !== targetLabelLower
        );
        const stillEmittableGroup =
          remainingMesh.length > 0 ||
          (g.scrTerms?.length ?? 0) > 0 ||
          (g.expandedInnTerms?.length ?? 0) > 0 ||
          (remainingFree.length > 0 && nextDescriptors.length > 0);
        if (!stillEmittableGroup) {
          return null;
        }
        return {
          ...g,
          meshDescriptors: remainingMesh,
          freeTermsEn: remainingFree,
          resolutionState:
            remainingMesh.length > 0
              ? ('mesh' as const)
              : g.scrTerms.length > 0
                ? ('supplementary_concept' as const)
                : ('free_text' as const)
        };
      })
      .filter((g): g is ConceptGroup => g !== null);

    const hasEmittableInAxis = nextGroups.some(
      (g) =>
        !g.excludedByCochraneDefault &&
        (g.meshDescriptors.length > 0 ||
          g.scrTerms.length > 0 ||
          g.freeTermsEn.length > 0 ||
          (g.expandedInnTerms?.length ?? 0) > 0)
    );

    if (!hasEmittableInAxis) {
      return {
        block,
        removed: false,
        blockedReason: 'last_emittable_term'
      };
    }

    nextStructuredAxis = {
      ...block.structuredAxis,
      groups: nextGroups
    };
    nextEntryTerms = Array.from(
      new Set(
        nextGroups
          .filter((g) => !g.excludedByCochraneDefault)
          .flatMap((g) => [...g.freeTermsEn, ...g.scrTerms])
      )
    );
  } else {
    nextEntryTerms = nextEntryTerms.filter((t) => t.trim().toLowerCase() !== targetLabelLower);
    const hasEmittableLegacy =
      nextDescriptors.length > 0 ||
      nextEntryTerms.length > 0 ||
      (block.expandedInnTerms?.length ?? 0) > 0;
    if (!hasEmittableLegacy) {
      return {
        block,
        removed: false,
        blockedReason: 'last_emittable_term'
      };
    }
  }

  const nextAttachedKeys = (block.attachedPharmaClassKeys ?? []).filter(
    (k) => k.trim().toLowerCase() !== targetMeshIdLower
  );
  const nextPrimary = nextDescriptors[0];

  return {
    removed: true,
    block: {
      ...block,
      descriptor: nextPrimary?.descriptor || nextEntryTerms[0] || block.descriptor,
      meshId: nextPrimary?.meshId || 'Concept-Libre',
      descriptors: nextDescriptors,
      entryTerms: nextEntryTerms,
      ...(block.attachedPharmaClassKeys ? { attachedPharmaClassKeys: nextAttachedKeys } : {}),
      ...(nextStructuredAxis ? { structuredAxis: nextStructuredAxis } : {}),
      descriptorMetadata: Object.fromEntries(nextMetaMap.entries())
    }
  };
}

export interface VerifiedRemovableConceptSuggestion {
  readonly axis: MappedBlock['picoType'];
  readonly blockIdx: number;
  readonly descriptor: string;
  readonly meshId: string;
  readonly descriptorItem: MeshDescriptorItem;
}

function foldRemovableConceptLabel(raw: string): string {
  return (raw || '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/["'«»`]/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Vérifie de manière strictement déterministe les suggestions de concepts retirables
 * (`suggestedRemovableConcepts`) contre les `editableBlocks` actifs :
 * - vérifie que l'axe cible existe et est actif ;
 * - matche un descripteur ou groupe réellement présent sur cet axe (par `descriptor`, `meshId` ou libellé de groupe FR/EN) ;
 * - applique le garde-fou F2 (`removeDescriptorOrGroupFromBlock(...).removed === true`, protégeant `last_emittable_term`).
 */
export function resolveVerifiedRemovableConcepts(
  blocks: readonly MappedBlock[],
  suggestions: readonly SuggestedRemovableConcept[] | undefined,
  maxResults = 3
): VerifiedRemovableConceptSuggestion[] {
  if (!suggestions || suggestions.length === 0 || maxResults <= 0) {
    return [];
  }

  const verified: VerifiedRemovableConceptSuggestion[] = [];
  const seenKeys = new Set<string>();

  for (const suggestion of suggestions) {
    if (verified.length >= maxResults) break;
    const normTarget = foldRemovableConceptLabel(suggestion.targetLabel);
    if (normTarget.length < 2) continue;

    const blockIdx = blocks.findIndex(
      (b) => b.picoType === suggestion.axis && isMappedBlockActive(b)
    );
    if (blockIdx < 0) continue;

    const block = blocks[blockIdx];
    let matchedDesc: MeshDescriptorItem | undefined = (block.descriptors || []).find(
      (d) =>
        foldRemovableConceptLabel(d.descriptor) === normTarget ||
        foldRemovableConceptLabel(d.meshId) === normTarget
    );

    if (!matchedDesc && block.structuredAxis) {
      const matchedGroup = block.structuredAxis.groups.find(
        (g) =>
          !g.excludedByCochraneDefault &&
          (foldRemovableConceptLabel(g.conceptEn) === normTarget ||
            foldRemovableConceptLabel(g.labelFr || '') === normTarget ||
            g.meshDescriptors.some((md) => foldRemovableConceptLabel(md) === normTarget))
      );
      if (matchedGroup) {
        const candidateNames = [
          ...matchedGroup.meshDescriptors,
          matchedGroup.conceptEn
        ].map(foldRemovableConceptLabel);
        matchedDesc = (block.descriptors || []).find((d) =>
          candidateNames.includes(foldRemovableConceptLabel(d.descriptor))
        );
      }
    }

    if (!matchedDesc) continue;

    const removalCheck = removeDescriptorOrGroupFromBlock(
      block,
      matchedDesc.meshId || matchedDesc.descriptor
    );
    if (!removalCheck.removed) {
      continue;
    }

    const dedupKey = `${suggestion.axis}:${(matchedDesc.meshId || matchedDesc.descriptor).toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    verified.push({
      axis: suggestion.axis,
      blockIdx,
      descriptor: matchedDesc.descriptor,
      meshId: matchedDesc.meshId,
      descriptorItem: matchedDesc
    });
  }

  return verified;
}

/**
 * Active ou désactive un sous-descripteur MeSH (`qualifier`, ex. `chemically induced`, `adverse effects`)
 * sur un descripteur donné d'un `MappedBlock`.
 * Si le qualificateur retiré provenait de `impliedSubheadings` ou de l'inférence déterministe,
 * il est explicitement enregistré dans `excludedQualifiers` afin que `resolveActiveSubheadingsRust`
 * respecte le choix du chercheur après recompilation PubMed / Embase.com / Cochrane CENTRAL.
 */
export function toggleDescriptorQualifierOnBlock(
  block: MappedBlock,
  descriptorIdOrLabel: string,
  rawQualifier: string
): MappedBlock {
  const qualKey = normalizeQualifierComparisonKey(rawQualifier);
  const needle = (descriptorIdOrLabel || '').trim().toLowerCase();
  if (!qualKey || !needle) {
    return block;
  }

  const targetIdx = (block.descriptors || []).findIndex(
    (d) =>
      d.meshId.trim().toLowerCase() === needle || d.descriptor.trim().toLowerCase() === needle
  );
  if (targetIdx < 0) {
    return block;
  }

  const targetDesc = block.descriptors[targetIdx];
  const inferred = inferDeterministicAxisQualification(
    block.picoType,
    block.originalText || block.descriptor
  );
  const effectiveImplied = Array.from(
    new Set([...(block.impliedSubheadings ?? []), ...inferred.impliedSubheadings])
  );
  const currentlyActive = resolveEffectiveDescriptorQualifiers(
    targetDesc,
    block.selectedQualifiers ?? [],
    effectiveImplied
  );
  const isCurrentlyActive = currentlyActive.includes(qualKey);

  const prevQuals = (targetDesc.qualifiers ?? []).map(normalizeQualifierComparisonKey).filter(Boolean);
  const prevExcluded = (targetDesc.excludedQualifiers ?? [])
    .map(normalizeQualifierComparisonKey)
    .filter(Boolean);

  let nextQuals: string[];
  let nextExcluded: string[];

  if (isCurrentlyActive) {
    nextQuals = prevQuals.filter((q) => q !== qualKey);
    nextExcluded = Array.from(new Set([...prevExcluded, qualKey]));
  } else {
    nextQuals = Array.from(new Set([...prevQuals, qualKey]));
    nextExcluded = prevExcluded.filter((q) => q !== qualKey);
  }

  const updatedDesc: MeshDescriptorItem = {
    ...targetDesc,
    qualifiers: nextQuals,
    ...(nextExcluded.length > 0 ? { excludedQualifiers: nextExcluded } : {})
  };
  if (nextExcluded.length === 0 && 'excludedQualifiers' in updatedDesc) {
    delete (updatedDesc as { excludedQualifiers?: string[] }).excludedQualifiers;
  }

  const nextDescriptors = block.descriptors.map((d, idx) => (idx === targetIdx ? updatedDesc : d));
  const nextMetaMap = cloneBlockDescriptorMetadataMap(block);
  const existingMeta = nextMetaMap.get(targetDesc.descriptor);
  const mergedMeta: MeshDescriptorItem = {
    ...(existingMeta ?? targetDesc),
    qualifiers: nextQuals,
    ...(nextExcluded.length > 0 ? { excludedQualifiers: nextExcluded } : {})
  };
  if (nextExcluded.length === 0 && 'excludedQualifiers' in mergedMeta) {
    delete (mergedMeta as { excludedQualifiers?: string[] }).excludedQualifiers;
  }
  nextMetaMap.set(targetDesc.descriptor, mergedMeta);

  return {
    ...block,
    descriptors: nextDescriptors,
    descriptorMetadata: Object.fromEntries(nextMetaMap.entries())
  };
}

/**
 * Met à jour de façon pure les DCI d'expansion pharmacologique (ANSM/BDPM + ajouts manuels)
 * sur un `MappedBlock` et sur le `ConceptGroup` correspondant de son `structuredAxis`.
 */
export function updateBlockPharmaExpansion(
  block: MappedBlock,
  meshUi: string,
  expandedInnTerms: readonly string[],
  meta: InnExpansionMeta | undefined
): MappedBlock {
  const normalizedUi = meshUi.trim().toUpperCase();
  const cleanTerms = Array.from(
    new Set(
      expandedInnTerms
        .map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))
        .filter((t) => t.length >= 2 && !t.includes(',') && !t.includes('*'))
    )
  );
  const cleanInternational = meta?.internationalTerms
    ? Array.from(
        new Set(
          meta.internationalTerms
            .map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))
            .filter((t) => t.length >= 2 && !t.includes(',') && !t.includes('*'))
        )
      )
    : [];
  const cleanCustom = meta?.customTerms
    ? Array.from(
        new Set(
          meta.customTerms
            .map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))
            .filter((t) => t.length >= 2 && !t.includes(',') && !t.includes('*'))
        )
      )
    : [];

  const resolvedScope =
    meta?.scope === 'INTL_ATC_MESH' || cleanInternational.length > 0 || cleanCustom.length > 0
      ? 'INTL_ATC_MESH'
      : 'FR_BDPM';

  const nextMeta: InnExpansionMeta | undefined =
    cleanTerms.length > 0 && meta
      ? {
          meshUi: normalizedUi,
          scope: resolvedScope,
          generatedAt: meta.generatedAt,
          ...(cleanInternational.length > 0 ? { internationalTerms: cleanInternational } : {}),
          ...(cleanCustom.length > 0 ? { customTerms: cleanCustom } : {})
        }
      : undefined;

  if (!block.structuredAxis || block.structuredAxis.groups.length === 0) {
    const byClass = getNormalizedInnExpansionsByClass(block);
    if (cleanTerms.length > 0 && nextMeta) {
      byClass[normalizedUi] = { terms: cleanTerms, meta: nextMeta };
    } else {
      delete byClass[normalizedUi];
    }
    const summary = summarizeInnExpansionsByClass(byClass);
    const nextBlock: MappedBlock = {
      ...block,
      expandedInnTerms: summary.expandedInnTerms,
      innExpansionMeta: summary.innExpansionMeta,
      innExpansionsByClass: summary.innExpansionsByClass
    };
    return nextBlock;
  }

  // Résoudre le nom de descripteur correspondant au meshUi dans ce bloc
  const matchingDescriptorNames = new Set<string>();
  for (const desc of block.descriptors || []) {
    if (desc.meshId.trim().toUpperCase() === normalizedUi) {
      matchingDescriptorNames.add(desc.descriptor.trim().toLowerCase());
    }
  }
  if (block.descriptorMetadata) {
    const entries: Iterable<readonly [string, MeshDescriptorItem]> =
      block.descriptorMetadata instanceof Map
        ? block.descriptorMetadata.entries()
        : Object.entries(block.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
    for (const [key, item] of entries) {
      if (item && item.meshId.trim().toUpperCase() === normalizedUi) {
        matchingDescriptorNames.add(key.trim().toLowerCase());
        if (item.descriptor) matchingDescriptorNames.add(item.descriptor.trim().toLowerCase());
      }
    }
  }

  let targetIdx = block.structuredAxis.groups.findIndex(
    (g) =>
      Boolean(getNormalizedInnExpansionsByClass(g)[normalizedUi]) ||
      g.meshDescriptors.some((d) => matchingDescriptorNames.has(d.trim().toLowerCase()))
  );
  if (targetIdx < 0) {
    targetIdx = block.structuredAxis.groups.findIndex(
      (g) => !g.excludedByCochraneDefault && g.kind === 'drug_class'
    );
  }
  if (targetIdx < 0) {
    targetIdx = block.structuredAxis.groups.findIndex((g) => !g.excludedByCochraneDefault);
  }
  if (targetIdx < 0) {
    targetIdx = 0;
  }

  const nextGroups = block.structuredAxis.groups.map((group, idx) => {
    if (idx !== targetIdx) return group;
    const byClass = getNormalizedInnExpansionsByClass(group);
    if (cleanTerms.length > 0 && nextMeta) {
      byClass[normalizedUi] = { terms: cleanTerms, meta: nextMeta };
    } else {
      delete byClass[normalizedUi];
    }
    const summary = summarizeInnExpansionsByClass(byClass);
    const updatedGroup: ConceptGroup = {
      ...group,
      expandedInnTerms: summary.expandedInnTerms,
      innExpansionMeta: summary.innExpansionMeta,
      innExpansionsByClass: summary.innExpansionsByClass
    };
    return updatedGroup;
  });

  const blockByClass: Record<string, InnClassExpansionEntry> = {};
  for (const g of nextGroups) {
    for (const [ui, entry] of Object.entries(getNormalizedInnExpansionsByClass(g))) {
      blockByClass[ui] = entry;
    }
  }
  const blockSummary = summarizeInnExpansionsByClass(blockByClass);

  return {
    ...block,
    expandedInnTerms: blockSummary.expandedInnTerms,
    innExpansionMeta: blockSummary.innExpansionMeta,
    innExpansionsByClass: blockSummary.innExpansionsByClass,
    structuredAxis: {
      ...block.structuredAxis,
      groups: nextGroups
    }
  };
}

/**
 * Lit de façon pure les DCI d'expansion pharmacologique actives pour une classe MeSH ou ATC4 donnée
 * sur un `MappedBlock` (compatible blocs multi-tiroirs, blocs structurés et revues sauvegardées pré-Lot 6).
 */
export function getActivePharmaExpansionForClass(
  block: MappedBlock,
  meshUi: string
): {
  readonly terms: readonly string[];
  readonly internationalTerms: readonly string[];
  readonly customTerms: readonly string[];
  readonly scope: 'FR_BDPM' | 'INTL_ATC_MESH';
} {
  const normUi = meshUi.trim().toUpperCase();
  if (block.structuredAxis && block.structuredAxis.groups.length > 0) {
    for (const group of block.structuredAxis.groups) {
      const entry = getNormalizedInnExpansionsByClass(group)[normUi];
      if (entry) {
        return {
          terms: entry.terms,
          internationalTerms: entry.meta.internationalTerms ?? [],
          customTerms: entry.meta.customTerms ?? [],
          scope: entry.meta.scope
        };
      }
    }
    const matchingDescNames = new Set(
      (block.descriptors || [])
        .filter((d) => d.meshId.trim().toUpperCase() === normUi)
        .map((d) => d.descriptor.trim().toLowerCase())
    );
    const legacyUntaggedGroup = block.structuredAxis.groups.find(
      (g) =>
        !g.innExpansionsByClass &&
        !g.innExpansionMeta &&
        (g.expandedInnTerms?.length ?? 0) > 0 &&
        g.meshDescriptors.some((d) => matchingDescNames.has(d.trim().toLowerCase()))
    );
    if (legacyUntaggedGroup) {
      return {
        terms: legacyUntaggedGroup.expandedInnTerms ?? [],
        internationalTerms: [],
        customTerms: [],
        scope: 'FR_BDPM'
      };
    }
  }
  const blockEntry = getNormalizedInnExpansionsByClass(block)[normUi];
  if (blockEntry) {
    return {
      terms: blockEntry.terms,
      internationalTerms: blockEntry.meta.internationalTerms ?? [],
      customTerms: blockEntry.meta.customTerms ?? [],
      scope: blockEntry.meta.scope
    };
  }
  return { terms: [], internationalTerms: [], customTerms: [], scope: 'FR_BDPM' };
}

/**
 * Retourne l'ensemble (en minuscules) des DCI/termes déjà couverts par un groupe frère actif
 * sur le même axe `OR` (ex. groupe `drug_inn` `empagliflozin`/`dapagliflozin` à côté d'une classe iSGLT2).
 * Retourne un ensemble vide sur un axe `AND` ou sans `structuredAxis` multi-groupes.
 */
export function getSiblingCoveredInnTermsForClass(
  block: MappedBlock,
  meshUi: string
): ReadonlySet<string> {
  const axis = block.structuredAxis;
  if (!axis || axis.interGroupOperator !== 'OR' || axis.groups.length < 2) {
    return new Set<string>();
  }

  const normUi = meshUi.trim().toUpperCase();
  const matchingDescNames = new Set(
    (block.descriptors || [])
      .filter((d) => d.meshId.trim().toUpperCase() === normUi)
      .map((d) => d.descriptor.trim().toLowerCase())
  );
  const ownerIdx = axis.groups.findIndex(
    (g) =>
      Boolean(getNormalizedInnExpansionsByClass(g)[normUi]) ||
      g.meshDescriptors.some((d) => matchingDescNames.has(d.trim().toLowerCase()))
  );

  const covered = new Set<string>();
  const addTerm = (raw: string | undefined) => {
    const clean = (raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (clean) covered.add(clean);
  };

  for (let i = 0; i < axis.groups.length; i += 1) {
    if (i === ownerIdx) continue;
    const sibling = axis.groups[i];
    if (sibling.excludedByCochraneDefault) continue;
    for (const term of sibling.scrTerms) addTerm(term);
    for (const term of sibling.freeTermsEn) addTerm(term);
    for (const term of sibling.expandedInnTerms ?? []) addTerm(term);
    if (sibling.kind === 'drug_inn') {
      addTerm(sibling.conceptEn);
      for (const desc of sibling.meshDescriptors) addTerm(desc);
    }
  }

  return covered;
}

/**
 * Construit la table multi-classes `groupId -> readonly PharmaClassLookupResult[]` pour les groupes
 * `drug_class` des axes `I`/`C` (permet à un même groupe `AOD` de porter `ATC4:B01AE` ET `ATC4:B01AF`).
 */
export async function resolveAllPharmaClassesByGroupIdFromBlocks(
  blocks: readonly MappedBlock[],
  approach?: 'pico' | 'peco'
): Promise<ReadonlyMap<string, readonly PharmaClassLookupResult[]>> {
  const map = new Map<string, PharmaClassLookupResult[]>();
  const appendClass = (groupId: string, cls: PharmaClassLookupResult) => {
    const normUi = cls.meshUi.trim().toUpperCase();
    const list = map.get(groupId) ?? [];
    if (!list.some((item) => item.meshUi.trim().toUpperCase() === normUi)) {
      list.push(cls);
      map.set(groupId, list);
    }
  };

  for (const block of blocks) {
    if (!isMappedBlockActive(block)) continue;
    if (block.picoType !== 'I' && block.picoType !== 'C') continue;
    const axis = block.structuredAxis;
    if (!axis || axis.groups.length === 0) continue;
    const activeDrugClassGroups = axis.groups.filter(
      (g) => !g.excludedByCochraneDefault && g.kind === 'drug_class'
    );
    if (activeDrugClassGroups.length === 0 && !axis.groups.some((g) => g.kind === 'drug_class')) {
      continue;
    }

    // Résout à la fois les descripteurs MeSH Dxxxxxx et les clés secondaires ATC4 (ex. B01AA / B01AE / B01AF
    // après retrait de D000925 par collision I ∩ C)
    const rawMatches = await lookupPharmaClassesForBlock(block, {
      approach,
      axisText: block.originalText || block.descriptor
    });
    if (rawMatches.length === 0) {
      // Filet de sécurité : tenter un lookup direct sur les descripteurs si présent
      const descMatches = await lookupPharmaClassesForDescriptors(block.descriptors || []);
      if (descMatches.length === 0) continue;
    }

    for (const cls of rawMatches) {
      const normUi = cls.meshUi.trim().toUpperCase();
      const matchingDesc = (block.descriptors || []).find(
        (d) => d.meshId.trim().toUpperCase() === normUi
      );
      const qualifiers = [
        ...(matchingDesc?.qualifiers ?? []),
        ...(block.selectedQualifiers ?? [])
      ];
      if (
        !shouldOfferPharmaExpansionForClass(cls, {
          approach,
          axisText: block.originalText || block.descriptor,
          descriptorQualifiers: qualifiers
        })
      ) {
        continue;
      }

      const matchingDescNames = new Set(
        (block.descriptors || [])
          .filter((d) => d.meshId.trim().toUpperCase() === normUi)
          .map((d) => d.descriptor.trim().toLowerCase())
      );
      let targetGroup = axis.groups.find(
        (g) =>
          g.kind === 'drug_class' &&
          (Boolean(getNormalizedInnExpansionsByClass(g)[normUi]) ||
            g.meshDescriptors.some((d) => matchingDescNames.has(d.trim().toLowerCase())))
      );
      // Pour les classes secondaires ATC4 (ex. B01AE + B01AF sur un seul groupe `i-aod`),
      // associer au groupe `drug_class` correspondant (ou à l'unique groupe `drug_class` actif)
      if (!targetGroup && cls.classType === 'atc4_secondary') {
        if (activeDrugClassGroups.length === 1) {
          targetGroup = activeDrugClassGroups[0];
        } else {
          targetGroup =
            activeDrugClassGroups.find((g) => !map.has(g.id)) ?? activeDrugClassGroups[0];
        }
      }
      if (targetGroup) {
        appendClass(targetGroup.id, cls);
      }
    }
  }
  return map;
}

/**
 * Construit la table `groupId -> PharmaClassLookupResult` (1re classe par groupe, compatibilité ascendante).
 * Utiliser `resolveAllPharmaClassesByGroupIdFromBlocks` pour la réconciliation multi-tiroirs (ex. AOD B01AE + B01AF).
 */
export async function resolvePharmaClassesByGroupIdFromBlocks(
  blocks: readonly MappedBlock[],
  approach?: 'pico' | 'peco'
): Promise<ReadonlyMap<string, PharmaClassLookupResult>> {
  const allByGroup = await resolveAllPharmaClassesByGroupIdFromBlocks(blocks, approach);
  const singleMap = new Map<string, PharmaClassLookupResult>();
  for (const [groupId, list] of allByGroup.entries()) {
    if (list.length > 0) {
      singleMap.set(groupId, list[0]);
    }
  }
  return singleMap;
}

/**
 * Réconcilie les `MappedBlock` après un patch IA : tout terme libre ajouté sur un groupe `drug_class`
 * correspondant à une DCI (ou un alias) de l'une de ses classes dans `bdpm-mesh-inn-index.json` est routé
 * automatiquement vers `innExpansionsByClass` / `expandedInnTerms` et retiré de `freeTermsEn` / `entryTerms`.
 */
export async function reconcileMappedBlocksWithPharmaIndex(
  blocks: readonly MappedBlock[],
  approach?: 'pico' | 'peco'
): Promise<MappedBlock[]> {
  const pharmaByGroupId = await resolveAllPharmaClassesByGroupIdFromBlocks(blocks, approach);
  if (pharmaByGroupId.size === 0) {
    return [...blocks];
  }

  return blocks.map((block) => {
    const axis = block.structuredAxis;
    if (!axis || (block.picoType !== 'I' && block.picoType !== 'C')) {
      return block;
    }

    let axisChanged = false;
    const nextGroups = axis.groups.map((group) => {
      const classes = pharmaByGroupId.get(group.id);
      if (!classes || classes.length === 0) return group;
      const reconciled = reconcileGroupFreeTermsWithPharmaClasses(group, classes);
      if (reconciled !== group) {
        axisChanged = true;
      }
      return reconciled;
    });

    if (!axisChanged) {
      return block;
    }

    const activeGroups = nextGroups.filter((g) => !g.excludedByCochraneDefault);
    const groupsForSummary = activeGroups.length > 0 ? activeGroups : nextGroups;
    const nextEntryTerms = Array.from(
      new Set(groupsForSummary.flatMap((g) => [...g.freeTermsEn, ...g.scrTerms]))
    );
    const blockByClass: Record<string, InnClassExpansionEntry> = {};
    for (const g of nextGroups) {
      for (const [ui, entry] of Object.entries(getNormalizedInnExpansionsByClass(g))) {
        blockByClass[ui] = entry;
      }
    }
    const blockSummary = summarizeInnExpansionsByClass(blockByClass);

    return {
      ...block,
      entryTerms: nextEntryTerms,
      expandedInnTerms: blockSummary.expandedInnTerms,
      innExpansionMeta: blockSummary.innExpansionMeta,
      innExpansionsByClass: blockSummary.innExpansionsByClass,
      structuredAxis: {
        ...axis,
        groups: nextGroups
      }
    };
  });
}

/**
 * GÉNÉRATEUR D'ÉQUATIONS BOOLÉENNES MÉDICALES DE HAUT NIVEAU (PRISMA-S / PRESS)
 * Délègue la compilation algébrique de chaque axe PICO au moteur pur `compileAxisBlockRust` :
 * - Filtre d'arité lexicale `[tw]` sur les listes de substances pharmacologiques (`drug_inn_list`)
 * - Loi d'absorption des sous-descripteurs (`"Descriptor/subheading"[Mesh]`)
 * - Dominance dérivationnelle des troncatures (`parkinsonis*`, `parkinsonian*` $\succ$ `parkinson*`)
 * - Subsomption préfixielle booléenne ($A \lor (A \land B) \equiv A$)
 */
export function buildQuerySyntax(mappedBlocks: MappedBlock[], settings: PipelineSettings) {
  const mode = settings.strategy || 'balanced';
  const useTrunc = settings.useTruncation !== false;
  const activeBlocksOnly = mappedBlocks.filter((b) => isMappedBlockActive(b));
  const sanitizedBlocks = deduplicatePopulationOutcomeMeshOverlap(
    deduplicateInterventionComparatorCollisions(activeBlocksOnly)
  );

  const pubmedPositiveParts: string[] = [];
  const corePositiveParts: string[] = [];
  const pubmedNotParts: string[] = [];

  const embasePositiveParts: string[] = [];
  const embaseNotParts: string[] = [];

  const cochranePositiveParts: string[] = [];
  const cochraneNotParts: string[] = [];
  const compiledInventory: CompiledAxisInventory[] = [];

  sanitizedBlocks.forEach((block) => {
    const inferred = inferDeterministicAxisQualification(
      block.picoType,
      block.originalText || block.descriptor
    );
    const effectiveRole = block.axisRole ?? (inferred.axisRole as PicoAxisRoleRust);
    if (
      effectiveRole === ('passive_comparator' as PicoAxisRoleRust) ||
      effectiveRole === ('demographic_unrestricted' as PicoAxisRoleRust)
    ) {
      return;
    }

    const isNotBlock = block.picoType === 'NOT';
    let compiled: CompiledAxisOutputRust;

    if (block.structuredAxis) {
      const impliedSubheadings = isNotBlock
        ? []
        : Array.from(new Set([...(block.impliedSubheadings ?? []), ...inferred.impliedSubheadings]));
      const selectedQualifiers = isNotBlock ? [] : [...(block.selectedQualifiers ?? [])];
      compiled = compileStructuredAxisRust(block.structuredAxis, {
        strategy: mode,
        useTruncation: useTrunc,
        noExplode: settings.noExplode,
        descriptorMetadata: buildDescriptorNodeMetadataMap(block),
        impliedSubheadings,
        selectedQualifiers
      });

      if (!compiled.pubmedClause) {
        return;
      }
    } else {
      const payload = buildAxisCompilationPayload(block, settings);
      compiled = compileAxisBlockRust(payload);
    }

    compiledInventory.push({
      axis: block.picoType,
      meshTermsEmitted: compiled.meshTermsEmitted,
      scrTermsEmitted: compiled.scrTermsEmitted,
      twTermsEmitted: compiled.twTermsEmitted,
      truncationsEmitted: compiled.truncationsEmitted,
      tiabTermsEmitted: compiled.tiabTermsEmitted,
      ...(compiled.prunedBySubsumption.length > 0
        ? { prunedBySubsumption: compiled.prunedBySubsumption }
        : {})
    });

    let pubmedBlock = compiled.pubmedClause;
    let embaseBlock = compiled.embaseClause;
    let cochraneBlock = compiled.centralClause;

    // Fallback si Concept-Libre (aucun descripteur NLM Dxxxxxx valide et non-médicament)
    if (!pubmedBlock && !block.structuredAxis) {
      const textTag = mode === 'specific' && !isNotBlock ? '[Ti]' : '[TiAb]';
      const rawTerms = block.entryTerms && block.entryTerms.length > 0 ? block.entryTerms : [block.descriptor];
      const validTerms = Array.from(new Set([block.descriptor.toLowerCase(), ...rawTerms.map((t) => t.toLowerCase())]))
        .map((t) => t.replace(/["“”«»]/g, '').replace(/\[[^\]]+\]/g, '').trim())
        .filter((t) => Boolean(t) && !t.includes(','));
      const termStrings = validTerms.slice(0, 60).map((term) => `"${term}"${textTag}`);
      const cleanTruncs = useTrunc
        ? (block.truncationTerms || [])
            .slice(0, 4)
            .map((t) => t.replace(/["“”«»]/g, '').trim())
            .filter(Boolean)
        : [];
      const truncStrings = cleanTruncs.map((t) => (t.endsWith('*') ? `${t}${textTag}` : `${t}*${textTag}`));

      const combined = [...termStrings, ...truncStrings];
      pubmedBlock = combined.length > 1 ? `(${combined.join(' OR ')})` : combined[0] || `"${block.descriptor}"[TiAb]`;

      const embaseValidTerms = Array.from(
        new Set(validTerms.slice(0, 60).map((t) => sanitizeEmbaseLiteralRust(t)).filter(Boolean))
      );
      const embaseLexParts = [
        ...embaseValidTerms.map((t) => `${quoteEmbaseLiteralRust(t)}:ti,ab,kw`),
        ...cleanTruncs.map((t) => (t.endsWith('*') ? `${t}:ti,ab,kw` : `${t}*:ti,ab,kw`))
      ];
      embaseBlock =
        embaseLexParts.length > 1
          ? `(${embaseLexParts.join(' OR ')})`
          : embaseLexParts[0] || `${quoteEmbaseLiteralRust(sanitizeEmbaseLiteralRust(block.descriptor))}:ti,ab,kw`;

      const cochraneLex = [...validTerms.slice(0, 60).map((t) => `"${t}"`), ...cleanTruncs];
      cochraneBlock =
        cochraneLex.length > 1 ? `(${cochraneLex.join(' OR ')}):ti,ab,kw` : `${cochraneLex[0] || `"${block.descriptor}"`}:ti,ab,kw`;
    }

    if (isNotBlock) {
      pubmedNotParts.push(pubmedBlock);
      embaseNotParts.push(embaseBlock);
      cochraneNotParts.push(cochraneBlock);
    } else {
      pubmedPositiveParts.push(pubmedBlock);
      if (block.picoType !== 'C') {
        corePositiveParts.push(pubmedBlock);
      }
      embasePositiveParts.push(embaseBlock);
      cochranePositiveParts.push(cochraneBlock);
    }
  });

  const pubmedFilterElements: string[] = [];
  const embaseFilterElements: string[] = [];
  const cochraneFilterElements: string[] = [];
  let pubmedAnimalExclusion = '';
  let embaseAnimalExclusion = '';
  let cochraneAnimalExclusion = '';

  const dateBounds = resolveEffectiveDateBounds(settings.dateRange, settings.filters);

  if (settings.filters && settings.filters.length > 0) {
    const pubmedStudyTypes: string[] = [];
    const embaseStudyTypes: string[] = [];

    settings.filters.forEach((f) => {
      if (f === 'rct') {
        pubmedStudyTypes.push(`"Randomized Controlled Trial"[pt]`);
        embaseStudyTypes.push(`'randomized controlled trial'/exp`);
      } else if (f === 'systematic') {
        pubmedStudyTypes.push(`("Systematic Review"[pt] OR "Meta-Analysis"[pt])`);
        embaseStudyTypes.push(`('systematic review'/exp OR 'meta analysis'/exp)`);
      } else if (f === 'humans') {
        pubmedFilterElements.push(`"Humans"[mh]`);
        embaseFilterElements.push(`'human'/exp`);
        // P0-7 (Cochrane Handbook) : ne jamais imposer AND [mh "Humans"] sur CENTRAL
        // afin de ne pas exclure les essais ClinicalTrials.gov / ICTRP / Embase / In-Process non indexés MeSH.
        cochraneAnimalExclusion = `NOT ([mh "Animals"] NOT [mh "Humans"])`;
      } else if (f === 'humans_cochrane') {
        pubmedAnimalExclusion = `NOT ("Animals"[Mesh] NOT "Humans"[Mesh])`;
        embaseAnimalExclusion = `NOT (('animal'/exp OR 'nonhuman'/exp) NOT 'human'/exp)`;
        cochraneAnimalExclusion = `NOT ([mh "Animals"] NOT [mh "Humans"])`;
      } else if (f === 'last5') {
        if (!dateBounds.enabled || dateBounds.isLast5Years) {
          pubmedFilterElements.push(`"last 5 years"[dp]`);
          if (dateBounds.embaseStart && dateBounds.embaseEnd) {
            embaseFilterElements.push(`[${dateBounds.embaseStart} to ${dateBounds.embaseEnd}]/pd`);
          }
        }
      }
    });

    if (pubmedStudyTypes.length > 0) {
      pubmedFilterElements.push(
        pubmedStudyTypes.length > 1 ? `(${pubmedStudyTypes.join(' OR ')})` : pubmedStudyTypes[0]
      );
    }
    if (embaseStudyTypes.length > 0) {
      embaseFilterElements.push(
        embaseStudyTypes.length > 1 ? `(${embaseStudyTypes.join(' OR ')})` : embaseStudyTypes[0]
      );
    }
  }

  if (dateBounds.enabled && !dateBounds.isLast5Years && dateBounds.pubmedStart && dateBounds.pubmedEnd) {
    pubmedFilterElements.push(`("${dateBounds.pubmedStart}"[dp] : "${dateBounds.pubmedEnd}"[dp])`);
    if (dateBounds.embaseStart && dateBounds.embaseEnd) {
      embaseFilterElements.push(`[${dateBounds.embaseStart} to ${dateBounds.embaseEnd}]/pd`);
    }
  }

  const pubmedFilterBlock =
    pubmedFilterElements.length > 1
      ? `(${pubmedFilterElements.join(' AND ')})`
      : pubmedFilterElements[0] || '';

  const assembleBooleanQuery = (
    positiveParts: readonly string[],
    filterTail: readonly string[],
    notParts: readonly string[],
    animalExclusion: string,
    singleLine = false
  ): string => {
    if (positiveParts.length === 0) {
      return '';
    }
    const andSep = singleLine ? ' AND ' : '\nAND\n';
    const notSep = singleLine ? ' NOT ' : '\nNOT\n';
    const tailSep = singleLine ? ' ' : '\n';
    const positives = [...positiveParts, ...filterTail];
    const hasAnyNot = notParts.length > 0 || Boolean(animalExclusion);
    let assembled =
      positives.length > 1 && hasAnyNot
        ? `(${positives.join(andSep)})`
        : positives.join(andSep);

    if (notParts.length > 0 && assembled.trim().length > 0) {
      const notClause =
        notParts.length > 1 ? `${notSep}(${notParts.join(' OR ')})` : `${notSep}${notParts[0]}`;
      assembled += notClause;
    }
    if (animalExclusion && assembled.trim().length > 0) {
      if (notParts.length > 0) {
        assembled = `(${assembled})`;
      }
      assembled += `${tailSep}${animalExclusion}`;
    }
    return singleLine
      ? assembled.replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
      : assembled;
  };

  const fullPubMed = assembleBooleanQuery(
    pubmedPositiveParts,
    pubmedFilterBlock ? [pubmedFilterBlock] : [],
    pubmedNotParts,
    pubmedAnimalExclusion
  );
  const corePubMedBase = corePositiveParts.length > 0 ? corePositiveParts : pubmedPositiveParts;
  const corePubMed = assembleBooleanQuery(
    corePubMedBase,
    pubmedFilterBlock ? [pubmedFilterBlock] : [],
    pubmedNotParts,
    pubmedAnimalExclusion
  );

  // Assemblage Embase.com : regrouper les blocs positifs (AND) entre parenthèses avant tout NOT final
  const fullEmbase = assembleBooleanQuery(
    embasePositiveParts,
    embaseFilterElements,
    embaseNotParts,
    embaseAnimalExclusion
  );

  // Assemblage Cochrane CENTRAL : mono-ligne stricte (zéro '\n') requise par Cochrane Search Manager avec ':ti,ab,kw'
  const fullCochrane = assembleBooleanQuery(
    cochranePositiveParts,
    cochraneFilterElements,
    cochraneNotParts,
    cochraneAnimalExclusion,
    true
  );

  return {
    pubmedQuery: fullPubMed,
    corePubMedQuery: corePubMed,
    embaseQuery: fullEmbase,
    cochraneQuery: fullCochrane,
    compiledInventory
  };
}
