import {
  type AuditObservationEntry,
  type MappedBlock,
  type PicoInputs,
  type PipelineSettings,
  type PressCriterionScore,
  type PressStatusLevel,
  normalizeAuditObservation
} from '../../services/multiAgentWorkflow';
import type { CompiledAxisInventory, StructuredAxis } from '../../types/structuredQuery';
import { isPassiveComparatorConcept } from '../../services/localAiService';
import type {
  PartitionedAuditObservations,
  StructuredAuditRecommendation,
  SuggestedDeactivatableAxis,
  SuggestedRemovableConcept
} from '../../services/rustEngineService';

export type DbTab = 'pubmed' | 'embase' | 'cochrane';

export interface StatusBannerState {
  readonly kind: 'success' | 'info';
  readonly text: string;
}

export interface EquationCritiqueReportInput {
  readonly score: number;
  readonly pressStatus?: PressStatusLevel;
  readonly pressAlertCount?: number;
  readonly observations: readonly AuditObservationEntry[];
  readonly recommendations: readonly string[];
  readonly structuredRecommendations?: readonly StructuredAuditRecommendation[];
  readonly suggestedPharmaClassHints?: readonly string[];
  readonly suggestedRemovableConcepts?: readonly SuggestedRemovableConcept[];
  readonly suggestedAxesToTest?: readonly SuggestedDeactivatableAxis[];
  readonly pressBreakdown?: readonly PressCriterionScore[];
  readonly evaluatorModel?: string;
}

export interface EquationResultDataInput {
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly lastCountedPubMedQuery?: string;
  readonly mappedBlocks: MappedBlock[];
  readonly structuredAxes?: StructuredAxis[];
  readonly compiledInventory?: CompiledAxisInventory[];
  readonly usedFallback?: boolean;
  readonly droppedComparatorReason?: 'passive_comparator' | 'unresolved_mesh';
  readonly liveResult?: {
    readonly count: number;
    readonly idList?: readonly string[];
    readonly error?: string | null;
    readonly articles: ReadonlyArray<{ readonly pmid: string; readonly title: string }>;
  };
  readonly critiqueReport?: EquationCritiqueReportInput;
}

export interface EquationAuditMetrics {
  readonly score: number;
  readonly hitCount: number;
  readonly pubmedError: string | null;
  readonly rawObservations: readonly AuditObservationEntry[];
  readonly rawBreakdown: readonly PressCriterionScore[];
  readonly qualitativeAlertCount: number;
  readonly technicalWarningCount: number;
  readonly technicalErrorCount: number;
  readonly computedPressStatus: PressStatusLevel;
  readonly computedAlertCount: number;
}

export interface EditorialDecisionBreakdown {
  readonly editorialRecommendations: readonly string[];
  readonly editorialObservationTexts: readonly string[];
  readonly editorialDecisionItems: readonly string[];
}

export interface EquationQueryFlags {
  readonly hasHumansCochraneFilter: boolean;
  readonly hasDateRangeFilter: boolean;
  readonly hasComparatorDroppedNotice: boolean;
  readonly isPassiveDropped: boolean;
}

export const PRIORITY_MESH_QUALIFIERS: readonly string[] = [
  'chemically induced',
  'adverse effects',
  'drug therapy',
  'therapeutic use',
  'etiology',
  'toxicity',
  'prevention and control',
  'therapy',
  'diagnosis',
  'epidemiology',
  'mortality',
  'pharmacology'
];

export function sortSubheadingsClinically(subheadings: readonly string[]): string[] {
  const unique = Array.from(
    new Set(subheadings.map((s) => s.trim().toLowerCase()).filter(Boolean))
  );
  const priorityMap = new Map<string, number>();
  PRIORITY_MESH_QUALIFIERS.forEach((sh, idx) => priorityMap.set(sh, idx));
  return unique.sort((a, b) => {
    const pa = priorityMap.get(a);
    const pb = priorityMap.get(b);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return a.localeCompare(b);
  });
}

export function computeEquationAuditMetrics(
  resultData: EquationResultDataInput
): EquationAuditMetrics {
  const score = resultData?.critiqueReport?.score ?? 85;
  const hitCount = resultData?.liveResult?.count ?? 0;
  const pubmedError = resultData?.liveResult?.error || null;
  const rawObservations = resultData?.critiqueReport?.observations || [];
  const rawBreakdown = resultData?.critiqueReport?.pressBreakdown || [];
  const qualitativeAlertCount = rawObservations.filter(
    (obs) => normalizeAuditObservation(obs)?.severity === 'warning'
  ).length;
  const technicalWarningCount = rawBreakdown.filter((item) => item.status === 'warning').length;
  const technicalErrorCount = rawBreakdown.filter((item) => item.status === 'penalty').length;
  const basePressStatus: PressStatusLevel =
    resultData?.critiqueReport?.pressStatus ??
    (hitCount === 0 || score === 0 || technicalErrorCount > 0
      ? 'revision_required'
      : hitCount > 2500 || technicalWarningCount > 0 || qualitativeAlertCount > 0
        ? 'needs_refinement'
        : 'compliant');
  const computedPressStatus: PressStatusLevel = pubmedError ? 'revision_required' : basePressStatus;
  const computedAlertCount =
    resultData?.critiqueReport?.pressAlertCount ??
    (technicalErrorCount + technicalWarningCount + qualitativeAlertCount);

  return {
    score,
    hitCount,
    pubmedError,
    rawObservations,
    rawBreakdown,
    qualitativeAlertCount,
    technicalWarningCount,
    technicalErrorCount,
    computedPressStatus,
    computedAlertCount
  };
}

export function buildEditorialDecisionItems(
  partitionedObservations: PartitionedAuditObservations,
  structuredRecommendations: readonly StructuredAuditRecommendation[] | undefined
): EditorialDecisionBreakdown {
  const seenRecs = new Set<string>();
  const editorialRecommendations: string[] = [];
  for (const rec of structuredRecommendations ?? []) {
    if (rec.resolutionOwner === 'user_editorial_decision' && rec.text.trim()) {
      const key = rec.text.trim().toLowerCase();
      if (!seenRecs.has(key)) {
        seenRecs.add(key);
        editorialRecommendations.push(rec.text.trim());
      }
    }
  }

  const recKeys = new Set(editorialRecommendations.map((r) => r.trim().toLowerCase()));
  const seenObs = new Set<string>();
  const editorialObservationTexts: string[] = [];
  for (const obs of partitionedObservations.editorialDecisions) {
    const clean = obs.text.trim();
    const key = clean.toLowerCase();
    if (clean && !recKeys.has(key) && !seenObs.has(key)) {
      seenObs.add(key);
      editorialObservationTexts.push(clean);
    }
  }

  return {
    editorialRecommendations,
    editorialObservationTexts,
    editorialDecisionItems: [...editorialRecommendations, ...editorialObservationTexts]
  };
}

export function computeEquationQueryFlags(params: {
  readonly settings?: PipelineSettings;
  readonly picoInputs?: PicoInputs;
  readonly editableBlocks: readonly MappedBlock[];
  readonly droppedComparatorReason?: 'passive_comparator' | 'unresolved_mesh';
}): EquationQueryFlags {
  const { settings, picoInputs, editableBlocks, droppedComparatorReason } = params;

  const hasHumansCochraneFilter = Boolean(settings?.filters?.includes('humans_cochrane'));
  const hasDateRangeFilter = Boolean(
    settings?.dateRange?.enabled ||
      (settings?.dateRange?.startDate && settings?.dateRange?.endDate)
  );
  const hasComparatorDroppedNotice =
    Boolean(settings?.activePico?.c && picoInputs?.c?.trim()) &&
    !editableBlocks.some((b) => b.picoType === 'C');
  const isPassiveDropped =
    droppedComparatorReason === 'passive_comparator' ||
    (Boolean(picoInputs?.c) && isPassiveComparatorConcept(picoInputs?.c || ''));

  return {
    hasHumansCochraneFilter,
    hasDateRangeFilter,
    hasComparatorDroppedNotice,
    isPassiveDropped
  };
}
