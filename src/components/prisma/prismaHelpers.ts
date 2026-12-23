import { MAX_PUBMED_IMPORT_LIMIT } from '../../services/pubmedApi';
import type { MappedBlock, PipelineSettings } from '../../services/multiAgentWorkflow';
import type { ScreenedArticle, computeScreeningMetrics } from '../../services/agentScreener';
import type { ReadingMatrixRow } from '../../services/rayyanAndMatrixService';
import {
  type BibliographicSource,
  type CorpusDeduplicationStats,
  type SourceImportBatch,
  getArticleKey,
  isTrialRegistryOrProtocolRecord
} from '../../services/studyRecordTypes';
import {
  type Rob2ArticleEvaluation,
  type StudyDesignType,
  inferStudyDesignFromText
} from '../../services/localAiService';
import { generatePrismaReportText } from '../../services/prismaReport';

export type ScreeningMetrics = ReturnType<typeof computeScreeningMetrics>;

export const PAGE_SIZE = 25;

export interface PrismaIdentificationInput {
  readonly pubmedHits?: number;
  readonly embaseEstimatedHits?: number;
  readonly cochraneEstimatedHits?: number;
  readonly cochraneReviewsHits?: number;
  readonly cochraneCentralHits?: number;
  readonly otherRisHits?: number;
  readonly registersHits?: number;
  readonly databasesTotal?: number;
  readonly uniqueRecordsAfterDedup?: number;
  readonly totalIdentified?: number;
  readonly duplicatesRemoved?: number;
}

export interface PrismaDataInput {
  readonly identification?: PrismaIdentificationInput;
  readonly identifiedTotal?: number;
  readonly pubmedCount?: number;
  readonly embaseCount?: number;
  readonly duplicatesRemoved?: number;
}

export interface PrismaPicoInput {
  readonly p: string;
  readonly i: string;
  readonly c: string;
  readonly o: string;
  readonly not?: string;
}

export interface FeedbackBannerState {
  readonly kind: 'success' | 'error' | 'info';
  readonly text: string;
}

export interface ScreeningProgressState {
  readonly current: number;
  readonly total: number;
  readonly message: string;
}

export interface RobProgressState {
  readonly current: number;
  readonly total: number;
}

export interface CorpusLoadProgressState {
  readonly current: number;
  readonly total: number;
}

export type Step4Tab = 'flowchart' | 'rob2' | 'matrix' | 'report';
export type StatusFilterValue = 'all' | 'included' | 'maybe' | 'excluded' | 'pending';
export type SourceFilterValue = 'all' | BibliographicSource | 'trial_registry';

export interface SourceDisplayLabels {
  readonly sourcePubmedLabel: string;
  readonly sourceEmbaseLabel: string;
  readonly sourceCochraneReviewsLabel: string;
  readonly sourceCochraneCentralLabel: string;
  readonly sourceOtherRisLabel: string;
}

export interface PrismaDerivedMetrics {
  readonly totalCohort: number;
  readonly pubmedIdentified: number;
  readonly embaseIdentified: number;
  readonly cochraneReviewsIdentified: number;
  readonly cochraneCentralIdentified: number;
  readonly cochraneIdentified: number;
  readonly otherRisIdentified: number;
  readonly registersIdentified: number;
  readonly loadedPubmedCount: number;
  readonly effectivePubmedIdentified: number;
  readonly identifiedTotal: number;
  readonly duplicatesRemoved: number;
  readonly isPartialPreview: boolean;
  readonly isPubmedPartial: boolean;
  readonly pubmedUnloadedCount: number;
  readonly loadedRawTotal: number;
  readonly formattedDuplicatesRemovedLabel: string;
  readonly screenedCount: number;
  readonly fullTextAssessed: number;
  readonly includedFinal: number;
}

export interface ExclusionReasonSummary {
  readonly top5ExclusionReasons: ReadonlyArray<{ readonly reason: string; readonly count: number }>;
  readonly remainingExclusionReasons: ReadonlyArray<{ readonly reason: string; readonly count: number }>;
  readonly remainingExclusionRecords: number;
}

export interface PaginatedSlice<T> {
  readonly totalPages: number;
  readonly safePage: number;
  readonly items: readonly T[];
}

export function getSourceDisplayBadge(
  src: BibliographicSource,
  labels: SourceDisplayLabels
): string {
  if (src === 'pubmed') return labels.sourcePubmedLabel;
  if (src === 'embase') return labels.sourceEmbaseLabel;
  if (src === 'cochrane_reviews') return labels.sourceCochraneReviewsLabel;
  if (src === 'cochrane_central') return labels.sourceCochraneCentralLabel;
  return labels.sourceOtherRisLabel;
}

export function computePrismaDerivedMetrics(params: {
  readonly prismaData: PrismaDataInput | null;
  readonly articles: readonly ScreenedArticle[];
  readonly importBatches: readonly SourceImportBatch[];
  readonly deduplicationStats: CorpusDeduplicationStats | undefined;
  readonly metrics: ScreeningMetrics;
  readonly dedupDuplicateSingular: string;
  readonly dedupDuplicatePlural: string;
}): PrismaDerivedMetrics {
  const {
    prismaData,
    articles,
    importBatches,
    deduplicationStats,
    metrics,
    dedupDuplicateSingular,
    dedupDuplicatePlural
  } = params;

  const totalCohort = articles.length;
  const pubmedIdentified = prismaData?.identification?.pubmedHits ?? prismaData?.pubmedCount ?? totalCohort;
  const embaseIdentified =
    deduplicationStats?.rawBySource.embase ??
    prismaData?.identification?.embaseEstimatedHits ??
    prismaData?.embaseCount ??
    0;
  const cochraneReviewsIdentified =
    deduplicationStats?.rawBySource.cochrane_reviews ??
    prismaData?.identification?.cochraneReviewsHits ??
    0;
  const cochraneCentralIdentified =
    deduplicationStats?.rawBySource.cochrane_central ??
    prismaData?.identification?.cochraneCentralHits ??
    0;
  const cochraneIdentified = deduplicationStats
    ? cochraneReviewsIdentified + cochraneCentralIdentified
    : cochraneReviewsIdentified + cochraneCentralIdentified ||
      (prismaData?.identification?.cochraneEstimatedHits ?? 0);
  const otherRisIdentified =
    deduplicationStats?.rawBySource.other_ris ??
    prismaData?.identification?.otherRisHits ??
    0;
  const registersIdentified =
    deduplicationStats?.totalIdentifiedRegisters ??
    prismaData?.identification?.registersHits ??
    articles.filter(a => a.recordKind === 'trial_registry').length;
  const pubmedBatchRawCount = importBatches
    .filter(b => b.source === 'pubmed')
    .reduce((sum, b) => sum + b.rawRecordCount, 0);
  const loadedPubmedCount =
    deduplicationStats?.rawBySource.pubmed ??
    (pubmedBatchRawCount > 0
      ? pubmedBatchRawCount
      : articles.filter(a => !a.sources || a.sources.length === 0 || a.sources.includes('pubmed')).length);
  const effectivePubmedIdentified = Math.max(pubmedIdentified, loadedPubmedCount);
  const identifiedTotal =
    effectivePubmedIdentified + embaseIdentified + cochraneIdentified + otherRisIdentified;
  const duplicatesRemoved =
    deduplicationStats?.duplicatesRemoved ??
    prismaData?.identification?.duplicatesRemoved ??
    prismaData?.duplicatesRemoved ??
    0;
  const isPartialPreview = effectivePubmedIdentified > MAX_PUBMED_IMPORT_LIMIT;
  const isPubmedPartial = loadedPubmedCount > 0 && loadedPubmedCount < effectivePubmedIdentified;
  const pubmedUnloadedCount = isPubmedPartial
    ? Math.max(0, effectivePubmedIdentified - loadedPubmedCount)
    : 0;
  const loadedRawTotal =
    deduplicationStats?.totalIdentified ??
    (loadedPubmedCount + embaseIdentified + cochraneIdentified + otherRisIdentified);
  const formattedDuplicatesRemovedLabel = `${duplicatesRemoved.toLocaleString('fr-FR')} ${
    duplicatesRemoved <= 1 ? dedupDuplicateSingular : dedupDuplicatePlural
  }`;
  const screenedCount = metrics.totalScreened;
  const fullTextAssessed = metrics.totalIncluded + metrics.totalMaybe;
  const includedFinal = metrics.totalIncluded;

  return {
    totalCohort,
    pubmedIdentified,
    embaseIdentified,
    cochraneReviewsIdentified,
    cochraneCentralIdentified,
    cochraneIdentified,
    otherRisIdentified,
    registersIdentified,
    loadedPubmedCount,
    effectivePubmedIdentified,
    identifiedTotal,
    duplicatesRemoved,
    isPartialPreview,
    isPubmedPartial,
    pubmedUnloadedCount,
    loadedRawTotal,
    formattedDuplicatesRemovedLabel,
    screenedCount,
    fullTextAssessed,
    includedFinal
  };
}

export function resolveEffectiveRobDesign(
  art: ScreenedArticle,
  robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
): StudyDesignType {
  if (isTrialRegistryOrProtocolRecord(art)) {
    return 'trial_registry';
  }
  const artKey = getArticleKey(art);
  const rob = robEvaluations[artKey] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
  if (rob?.studyDesign) {
    return rob.studyDesign;
  }
  return inferStudyDesignFromText(art.title, art.abstract, art.publicationTypes, art.recordKind, art);
}

export function filterEligibleRobArticles(
  step4ScopedArticles: readonly ScreenedArticle[],
  robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
): ScreenedArticle[] {
  return step4ScopedArticles.filter(a => {
    if (isTrialRegistryOrProtocolRecord(a)) return false;
    const artKey = getArticleKey(a);
    const rob = robEvaluations[artKey] ?? (a.pmid ? robEvaluations[a.pmid] : undefined);
    const design =
      rob?.studyDesign ||
      inferStudyDesignFromText(a.title, a.abstract, a.publicationTypes, a.recordKind, a);
    return design !== 'other' && design !== 'trial_registry' && design !== 'review';
  });
}

export function filterScreenedArticles(
  articles: readonly ScreenedArticle[],
  statusFilter: StatusFilterValue,
  sourceFilter: SourceFilterValue,
  searchQuery: string
): ScreenedArticle[] {
  const q = searchQuery.trim().toLowerCase();
  return articles.filter(art => {
    if (statusFilter !== 'all' && art.status !== statusFilter) return false;
    if (sourceFilter === 'trial_registry') {
      if (art.recordKind !== 'trial_registry') return false;
    } else if (sourceFilter !== 'all') {
      const srcs = art.sources && art.sources.length > 0 ? art.sources : ['pubmed'];
      if (!srcs.includes(sourceFilter)) return false;
    }
    if (q) {
      return (
        art.title.toLowerCase().includes(q) ||
        art.authors.toLowerCase().includes(q) ||
        art.pmid.toLowerCase().includes(q) ||
        (art.doi || '').toLowerCase().includes(q) ||
        (art.identifiers?.cochraneId || '').toLowerCase().includes(q) ||
        (art.identifiers?.embasePui || '').toLowerCase().includes(q) ||
        (art.identifiers?.registryIds || []).some(r => r.toLowerCase().includes(q))
      );
    }
    return true;
  });
}

export function paginateItems<T>(
  items: readonly T[],
  page: number,
  pageSize: number = PAGE_SIZE
): PaginatedSlice<T> {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const safePage = Math.min(page, totalPages);
  return {
    totalPages,
    safePage,
    items: items.slice((safePage - 1) * pageSize, safePage * pageSize)
  };
}

export function computeIncludedDesignCounts(
  readingMatrixRows: readonly ReadingMatrixRow[]
): Partial<Record<StudyDesignType, number>> {
  const counts: Partial<Record<StudyDesignType, number>> = {};
  for (const row of readingMatrixRows) {
    counts[row.studyDesign] = (counts[row.studyDesign] ?? 0) + 1;
  }
  return counts;
}

export function computeExclusionReasonSummary(
  exclusionBreakdown: ReadonlyArray<{ readonly reason: string; readonly count: number }>
): ExclusionReasonSummary {
  const top5ExclusionReasons = exclusionBreakdown.slice(0, 5);
  const remainingExclusionReasons = exclusionBreakdown.slice(5);
  const remainingExclusionRecords = remainingExclusionReasons.reduce((sum, item) => sum + item.count, 0);
  return {
    top5ExclusionReasons,
    remainingExclusionReasons,
    remainingExclusionRecords
  };
}

export function buildStep4MethodsReportText(params: {
  readonly pubmedQuery: string;
  readonly derived: PrismaDerivedMetrics;
  readonly metrics: ScreeningMetrics;
  readonly pico: PrismaPicoInput;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly locale: 'fr' | 'en';
  readonly includedDesignCounts: Partial<Record<StudyDesignType, number>>;
  readonly prosperoId: string;
  readonly settings?: PipelineSettings;
  readonly mappedBlocks?: readonly MappedBlock[];
}): string {
  const {
    pubmedQuery,
    derived,
    metrics,
    pico,
    embaseQuery,
    cochraneQuery,
    locale,
    includedDesignCounts,
    prosperoId,
    settings,
    mappedBlocks
  } = params;

  return generatePrismaReportText(
    pubmedQuery,
    {
      identifiedTotal: derived.identifiedTotal,
      pubmedCount: derived.pubmedIdentified,
      pubmedLoadedCount: derived.loadedPubmedCount,
      embaseCount: derived.embaseIdentified,
      cochraneCount: derived.cochraneIdentified,
      cochraneReviewsCount: derived.cochraneReviewsIdentified,
      cochraneCentralCount: derived.cochraneCentralIdentified,
      otherRisCount: derived.otherRisIdentified,
      registersCount: derived.registersIdentified,
      duplicatesRemoved: derived.duplicatesRemoved,
      screened: derived.screenedCount,
      pendingScreening: metrics.totalPending,
      excludedScreening: metrics.totalExcluded,
      fullTextAssessed: derived.fullTextAssessed,
      pendingFullText: metrics.totalMaybe,
      excludedFullText: 0,
      includedFinal: derived.includedFinal,
      exclusionBreakdown: metrics.exclusionBreakdown
    },
    {
      pico,
      embaseQuery,
      cochraneQuery,
      locale,
      includedDesignCounts,
      prosperoId: prosperoId.trim() || undefined,
      settings,
      mappedBlocks
    }
  );
}
