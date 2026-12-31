import { MAX_PUBMED_IMPORT_LIMIT } from '../../services/pubmedApi';
import {
  isMappedBlockActive,
  type MappedBlock,
  type PipelineSettings
} from '../../services/multiAgentWorkflow';
import type { ScreenedArticle, computeScreeningMetrics } from '../../services/agentScreener';
import type {
  OverallRobVisualTone,
  ReadingMatrixRow
} from '../../services/rayyanAndMatrixService';
import {
  CANONICAL_SOURCE_ORDER,
  type BibliographicSource,
  type CorpusDeduplicationStats,
  type SourceImportBatch,
  getArticleKey,
  isConferenceAbstractRecord,
  isTrialRegistryOrProtocolRecord
} from '../../services/studyRecordTypes';
import {
  type Rob2ArticleEvaluation,
  type RobDomainOverride,
  type RobToolKind,
  type RobinsIJudgment,
  type SignalingAnswer,
  type SignalingQuestionResponse,
  type StudyDesignType,
  type StudyPdfMetadata,
  cleanAbstractTextForLlm,
  inferStudyDesignFromText
} from '../../services/localAiService';
import {
  ROB2_ITT_SIGNALING_QUESTIONS,
  ROBINS_I_SIGNALING_QUESTIONS,
  evaluateRob2FromSignalingQuestions,
  evaluateRobinsIFromSignalingQuestions,
  mapRobinsIToLegacyOverall
} from '../../services/robDecisionEngine';
import type { RobVisualItem } from '../../services/step4VisualExports';
import { getNormalizedInnExpansionsByClass } from '../../types/structuredQuery';
import {
  buildPrismaReportDocument,
  type PrismaReportDocument
} from '../../services/prismaReport';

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

export interface PdfAnalysisProgressState {
  readonly current: number;
  readonly total: number;
  readonly currentTitle: string;
}

export interface PdfQueueEntry {
  readonly queueId: string;
  readonly fileName: string;
  readonly status: 'matched' | 'unmatched' | 'rejected';
  readonly matchMethod?: 'doi' | 'pmid' | 'title_year' | 'manual' | 'unmatched';
  readonly confidence?: number;
  readonly matchedRecordId: string | null;
  readonly preparedText?: string;
  readonly pdfMeta?: StudyPdfMetadata;
  readonly errorMessage?: string;
  readonly detectedDoi?: string;
  readonly detectedPmid?: string;
}

export interface CorpusLoadProgressState {
  readonly current: number;
  readonly total: number;
}

export type Step4Tab = 'flowchart' | 'rob2' | 'matrix' | 'report';
export type StatusFilterValue = 'all' | 'included' | 'maybe' | 'excluded' | 'pending';
export type MaybeSubFilterValue =
  | 'all'
  | 'ai_uncertainty'
  | 'protocols_registries'
  | 'conference'
  | 'no_abstract';
export type AbstractStatusKind = 'missing' | 'short' | 'truncated' | null;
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

export interface AggregatedImportSourceBadge {
  readonly source: BibliographicSource;
  readonly count: number;
  readonly fileCount: number;
}

/**
 * Agrège les lots `.ris` non-PubMed par base bibliographique pour l'affichage compact Étape 3,
 * en exploitant `batch.rawBySource` (gère aussi les fichiers mixtes Cochrane Reviews + CENTRAL)
 * tout en conservant `importBatches` intact pour l'idempotence anti-réimport.
 */
export function aggregateNonPubMedImportSourceBadges(
  importBatches: readonly SourceImportBatch[],
  deduplicationStats?: CorpusDeduplicationStats
): AggregatedImportSourceBadge[] {
  const countsBySource = new Map<BibliographicSource, number>();
  const fileCountBySource = new Map<BibliographicSource, number>();

  for (const batch of importBatches) {
    if (batch.source === 'pubmed') continue;
    const rawEntries = batch.rawBySource
      ? (Object.entries(batch.rawBySource) as Array<[BibliographicSource, number | undefined]>).filter(
          ([src, count]) => src !== 'pubmed' && typeof count === 'number' && count > 0
        )
      : [];

    if (rawEntries.length > 0) {
      for (const [src, count] of rawEntries) {
        countsBySource.set(src, (countsBySource.get(src) ?? 0) + (count ?? 0));
        fileCountBySource.set(src, (fileCountBySource.get(src) ?? 0) + 1);
      }
    } else if (batch.rawRecordCount > 0) {
      countsBySource.set(
        batch.source,
        (countsBySource.get(batch.source) ?? 0) + batch.rawRecordCount
      );
      fileCountBySource.set(batch.source, (fileCountBySource.get(batch.source) ?? 0) + 1);
    }
  }

  if (countsBySource.size === 0 && deduplicationStats?.rawBySource) {
    for (const [src, count] of Object.entries(deduplicationStats.rawBySource) as Array<
      [BibliographicSource, number | undefined]
    >) {
      if (src !== 'pubmed' && typeof count === 'number' && count > 0) {
        countsBySource.set(src, count);
      }
    }
  }

  return CANONICAL_SOURCE_ORDER.filter((src) => src !== 'pubmed' && (countsBySource.get(src) ?? 0) > 0).map(
    (src) => ({
      source: src,
      count: countsBySource.get(src) ?? 0,
      fileCount: fileCountBySource.get(src) ?? 0
    })
  );
}

export interface OverallRobBadgeStyle {
  readonly pillClass: string;
  readonly dotClass: string | null;
}

/**
 * Palette Tailwind unifiée pour les badges de risque de biais (RoB 2 & ROBINS-I)
 * partagée entre l'onglet Risque de biais, la Matrice de synthèse et l'aperçu Chapitre Méthodes.
 */
export function getOverallRobBadgeStyle(tone: OverallRobVisualTone): OverallRobBadgeStyle {
  switch (tone) {
    case 'low':
      return {
        pillClass: 'bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold',
        dotClass: 'bg-emerald-500'
      };
    case 'moderate':
      return {
        pillClass: 'bg-amber-50 text-amber-900 border border-amber-200 font-semibold',
        dotClass: 'bg-amber-500'
      };
    case 'high_or_serious':
      return {
        pillClass: 'bg-rose-50 text-rose-800 border border-rose-200 font-semibold',
        dotClass: 'bg-rose-500'
      };
    case 'critical':
      return {
        pillClass: 'bg-rose-950 text-white border border-rose-900 font-semibold',
        dotClass: 'bg-rose-300'
      };
    case 'ni':
      return {
        pillClass: 'bg-slate-100 text-slate-600 border border-slate-200 font-medium',
        dotClass: 'bg-slate-400'
      };
    case 'pending_abstract':
      return {
        pillClass: 'bg-slate-50 text-slate-600 border border-slate-200 font-medium whitespace-nowrap',
        dotClass: 'bg-amber-400 shrink-0'
      };
    case 'na':
      return {
        pillClass: 'bg-slate-100 text-slate-600 border border-slate-200 font-medium',
        dotClass: 'bg-slate-400'
      };
    case 'unassessed':
    default:
      return {
        pillClass: 'bg-slate-50 text-slate-500 border border-slate-200 font-medium',
        dotClass: 'bg-slate-300'
      };
  }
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

const NO_ABSTRACT_PLACEHOLDER_RE = /aucun r[ée]sum[ée] disponible|no abstract available/i;

/**
 * Classifie la complétude du résumé d'une notice pour l'affichage de pastilles discrètes
 * (cohérent avec le budget de 3 000 caractères de `compressAbstractForLlm` et le garde-fou < 25 car.).
 */
export function getAbstractStatusKind(abstractText?: string): AbstractStatusKind {
  const { cleaned } = cleanAbstractTextForLlm(abstractText || '');
  if (!cleaned || cleaned.length < 25 || NO_ABSTRACT_PLACEHOLDER_RE.test(cleaned)) {
    return 'missing';
  }
  if (cleaned.length <= 150) {
    return 'short';
  }
  if (cleaned.length > 3000) {
    return 'truncated';
  }
  return null;
}

const DISCRIMINANT_PUBTYPE_RULES: ReadonlyArray<{
  readonly priority: number;
  readonly match: (ptLower: string) => boolean;
  readonly label: string;
}> = [
  { priority: 1, match: (s) => s === 'retracted publication' || s === 'retraction of publication', label: 'Retracted' },
  { priority: 2, match: (s) => s === 'randomized controlled trial', label: 'RCT' },
  { priority: 3, match: (s) => s === 'network meta-analysis', label: 'NMA' },
  { priority: 4, match: (s) => s === 'meta-analysis', label: 'Meta-Analysis' },
  { priority: 5, match: (s) => s === 'systematic review', label: 'Systematic Review' },
  {
    priority: 6,
    match: (s) =>
      s === 'pragmatic clinical trial' ||
      s === 'controlled clinical trial' ||
      s === 'clinical trial' ||
      s.startsWith('clinical trial,') ||
      s === 'equivalence trial',
    label: 'Clinical Trial'
  },
  { priority: 7, match: (s) => s === 'observational study' || s === 'cohort studies', label: 'Observational' },
  { priority: 8, match: (s) => s === 'clinical trial protocol' || s === 'study protocol', label: 'Protocol' },
  { priority: 9, match: (s) => s === 'practice guideline' || s === 'guideline', label: 'Guideline' },
  { priority: 10, match: (s) => s === 'multicenter study', label: 'Multicenter' },
  { priority: 11, match: (s) => s === 'comparative study', label: 'Comparative' },
  { priority: 12, match: (s) => s === 'case reports', label: 'Case Report' },
  { priority: 13, match: (s) => s === 'review', label: 'Review' },
  {
    priority: 14,
    match: (s) => s === 'conference abstract' || s === 'meeting abstract' || s === 'conference paper',
    label: 'Conference'
  },
  { priority: 15, match: (s) => s === 'editorial', label: 'Editorial' },
  { priority: 16, match: (s) => s === 'comment', label: 'Comment' },
  { priority: 17, match: (s) => s === 'letter', label: 'Letter' },
  {
    priority: 18,
    match: (s) => s === 'published erratum' || s === 'corrected and republished article',
    label: 'Erratum'
  }
];

/**
 * Filtre le bruit PubMed (`Journal Article`, `Research Support*`, `English Abstract`, etc.)
 * et retourne au plus `maxCount` (défaut 2) pastilles de types de publication discriminants.
 */
export function extractDiscriminantPubTypePills(
  publicationTypes?: readonly string[],
  maxCount = 2
): string[] {
  if (!publicationTypes || publicationTypes.length === 0 || maxCount <= 0) return [];
  const matched = new Map<string, number>();

  for (const rawPt of publicationTypes) {
    const ptLower = (rawPt || '').trim().toLowerCase();
    if (!ptLower) continue;
    for (const rule of DISCRIMINANT_PUBTYPE_RULES) {
      if (rule.match(ptLower)) {
        const prev = matched.get(rule.label);
        if (prev === undefined || rule.priority < prev) {
          matched.set(rule.label, rule.priority);
        }
        break;
      }
    }
  }

  return Array.from(matched.entries())
    .sort((a, b) => a[1] - b[1])
    .slice(0, maxCount)
    .map(([label]) => label);
}

/**
 * Classifie une notice « À vérifier (maybe) » dans un sous-filtre opérationnel unique.
 */
export function classifyMaybeArticleSubFilter(
  art: ScreenedArticle
): Exclude<MaybeSubFilterValue, 'all'> {
  if (isTrialRegistryOrProtocolRecord(art)) {
    return 'protocols_registries';
  }
  if (isConferenceAbstractRecord(art)) {
    return 'conference';
  }
  if (getAbstractStatusKind(art.abstract) === 'missing') {
    return 'no_abstract';
  }
  return 'ai_uncertainty';
}

export function computeMaybeSubFilterCounts(
  articles: readonly ScreenedArticle[]
): Readonly<Record<MaybeSubFilterValue, number>> {
  const counts: Record<MaybeSubFilterValue, number> = {
    all: 0,
    ai_uncertainty: 0,
    protocols_registries: 0,
    conference: 0,
    no_abstract: 0
  };
  for (const art of articles) {
    if (art.status !== 'maybe') continue;
    counts.all += 1;
    counts[classifyMaybeArticleSubFilter(art)] += 1;
  }
  return counts;
}

/**
 * Construit un résumé compact et borné du périmètre terminologique validé à l'Étape 2
 * (uniquement les axes actifs : MeSH, DCI BDPM/ATC sélectionnées, synonymes clés).
 */
export function buildStep2ScopeSummary(mappedBlocks?: readonly MappedBlock[]): string[] {
  if (!mappedBlocks || mappedBlocks.length === 0) return [];
  const lines: string[] = [];

  for (const block of mappedBlocks) {
    if (!isMappedBlockActive(block)) continue;

    const descriptors = Array.from(
      new Set(
        [
          ...(block.descriptors || []).map((d) => (d.descriptor || '').trim()),
          (block.descriptor || '').trim()
        ].filter(Boolean)
      )
    ).slice(0, 4);

    const innByClass = getNormalizedInnExpansionsByClass(block);
    const innTerms = Array.from(
      new Set(
        Object.values(innByClass)
          .flatMap((entry) => entry.terms)
          .map((t) => t.trim())
          .filter(Boolean)
      )
    ).slice(0, 12);

    const seenLower = new Set<string>(
      [...descriptors, ...innTerms].map((t) => t.toLowerCase())
    );
    const synonyms = Array.from(
      new Set(
        (block.entryTerms || [])
          .map((t) => t.trim())
          .filter((t) => Boolean(t) && !seenLower.has(t.toLowerCase()))
      )
    ).slice(0, 6);

    const parts: string[] = [];
    if (descriptors.length > 0) parts.push(`MeSH: ${descriptors.join(', ')}`);
    if (innTerms.length > 0) parts.push(`DCI/ATC: ${innTerms.join(', ')}`);
    if (synonyms.length > 0) parts.push(`Synonymes: ${synonyms.join(', ')}`);
    if (parts.length === 0) continue;

    lines.push(`${block.picoType}: ${parts.join(' | ')}`);
  }

  return lines.slice(0, 6);
}

/**
 * Extrait la liste dédupliquée des qualificateurs / angles d'analyse actifs à l'Étape 2.
 */
export function buildStep2QualificationsList(
  settings?: PipelineSettings,
  mappedBlocks?: readonly MappedBlock[]
): string[] {
  const quals = new Set<string>();
  for (const q of settings?.qualifiers || []) {
    const clean = q.trim();
    if (clean) quals.add(clean);
  }
  for (const block of mappedBlocks || []) {
    if (!isMappedBlockActive(block)) continue;
    for (const q of block.selectedQualifiers || []) {
      const clean = q.trim();
      if (clean) quals.add(clean);
    }
    for (const q of block.impliedSubheadings || []) {
      const clean = q.trim();
      if (clean) quals.add(clean);
    }
  }
  const semanticQuals = settings?.qualifications;
  if (semanticQuals) {
    for (const axisKey of ['p', 'i', 'c', 'o', 'not'] as const) {
      const axisQual = semanticQuals[axisKey];
      if (!axisQual) continue;
      for (const sh of axisQual.impliedSubheadings || []) {
        const clean = sh.trim();
        if (clean) quals.add(clean);
      }
    }
  }
  return Array.from(quals).slice(0, 10);
}

export function filterScreenedArticles(
  articles: readonly ScreenedArticle[],
  statusFilter: StatusFilterValue,
  sourceFilter: SourceFilterValue,
  searchQuery: string,
  maybeSubFilter: MaybeSubFilterValue = 'all'
): ScreenedArticle[] {
  const q = searchQuery.trim().toLowerCase();
  return articles.filter(art => {
    if (statusFilter !== 'all' && art.status !== statusFilter) return false;
    if (
      statusFilter === 'maybe' &&
      maybeSubFilter !== 'all' &&
      classifyMaybeArticleSubFilter(art) !== maybeSubFilter
    ) {
      return false;
    }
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

export interface BuildStep4MethodsReportParams {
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
  readonly robEvaluations?: Readonly<Record<string, Rob2ArticleEvaluation>>;
  readonly includedRecordKeys?: readonly string[];
}

export function buildStep4MethodsReportDocument(
  params: BuildStep4MethodsReportParams
): PrismaReportDocument {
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
    mappedBlocks,
    robEvaluations,
    includedRecordKeys
  } = params;

  return buildPrismaReportDocument(
    pubmedQuery,
    {
      identifiedTotal: derived.identifiedTotal,
      pubmedCount: derived.effectivePubmedIdentified,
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
      mappedBlocks,
      robEvaluations,
      includedRecordKeys
    }
  );
}

export function buildStep4MethodsReportText(params: BuildStep4MethodsReportParams): string {
  return buildStep4MethodsReportDocument(params).rawText;
}

function recomputeEvaluationWithEngine(
  base: Rob2ArticleEvaluation,
  nextSignalingQuestions: readonly SignalingQuestionResponse[],
  nextOverrides: Readonly<Partial<Record<string, RobDomainOverride>>> | undefined
): Rob2ArticleEvaluation {
  const tool: RobToolKind =
    base.tool ?? (base.studyDesign === 'observational' ? 'robins_i' : 'rob2');
  const cleanOverrides =
    nextOverrides && Object.keys(nextOverrides).length > 0 ? { ...nextOverrides } : undefined;

  if (tool === 'robins_i') {
    const computed = evaluateRobinsIFromSignalingQuestions(nextSignalingQuestions, cleanOverrides);
    return {
      ...base,
      tool: 'robins_i',
      d1: mapRobinsIToLegacyOverall(computed.d1),
      d2: mapRobinsIToLegacyOverall(computed.d2),
      d3: mapRobinsIToLegacyOverall(computed.d3),
      d4: mapRobinsIToLegacyOverall(computed.d4),
      d5: mapRobinsIToLegacyOverall(computed.d5),
      overall: computed.legacyOverall,
      signalingQuestions: [...nextSignalingQuestions],
      robinsI: {
        d1: computed.d1,
        d2: computed.d2,
        d3: computed.d3,
        d4: computed.d4,
        d5: computed.d5,
        d6: computed.d6,
        d7: computed.d7,
        overall: computed.overall
      },
      ...(cleanOverrides ? { domainOverrides: cleanOverrides } : { domainOverrides: undefined })
    };
  }

  const computed = evaluateRob2FromSignalingQuestions(nextSignalingQuestions, cleanOverrides);
  return {
    ...base,
    tool: 'rob2',
    rob2Variant: 'assignment_itt',
    d1: computed.d1,
    d2: computed.d2,
    d3: computed.d3,
    d4: computed.d4,
    d5: computed.d5,
    overall: computed.overall,
    signalingQuestions: [...nextSignalingQuestions],
    ...(cleanOverrides ? { domainOverrides: cleanOverrides } : { domainOverrides: undefined })
  };
}

function ensureCompleteSignalingQuestions(
  existing: readonly SignalingQuestionResponse[] | undefined,
  tool: RobToolKind
): SignalingQuestionResponse[] {
  const defs = tool === 'robins_i' ? ROBINS_I_SIGNALING_QUESTIONS : ROB2_ITT_SIGNALING_QUESTIONS;
  const byId = new Map<string, SignalingQuestionResponse>();
  for (const sq of existing || []) {
    byId.set(sq.id, sq);
  }
  return defs.map(
    (def) =>
      byId.get(def.id) ?? {
        id: def.id,
        answer: 'NI' as const,
        page: null
      }
  );
}

/**
 * Met à jour une question de signalisation (avec `manualOverride: true`) et recalcule
 * immédiatement les domaines et le risque global de façon déterministe.
 */
export function applySignalingQuestionUpdate(
  existing: Rob2ArticleEvaluation,
  questionId: string,
  nextAnswer: SignalingAnswer
): Rob2ArticleEvaluation {
  const tool: RobToolKind =
    existing.tool ?? (existing.studyDesign === 'observational' ? 'robins_i' : 'rob2');
  const fullSqs = ensureCompleteSignalingQuestions(existing.signalingQuestions, tool);
  const updatedSqs = fullSqs.map((sq) =>
    sq.id === questionId
      ? { ...sq, answer: nextAnswer, manualOverride: true }
      : sq
  );
  return recomputeEvaluationWithEngine(existing, updatedSqs, existing.domainOverrides);
}

/**
 * Applique un override manuel tracé sur un domaine (ou `overall`) sans écraser les SQ.
 */
export function applyRobDomainOverride(
  existing: Rob2ArticleEvaluation,
  domainKey: string,
  judgment: string,
  reason?: string
): Rob2ArticleEvaluation {
  const tool: RobToolKind =
    existing.tool ?? (existing.studyDesign === 'observational' ? 'robins_i' : 'rob2');
  const fullSqs = ensureCompleteSignalingQuestions(existing.signalingQuestions, tool);
  const nextOverrides: Partial<Record<string, RobDomainOverride>> = {
    ...(existing.domainOverrides || {}),
    [domainKey]: {
      judgment,
      ...(reason && reason.trim() ? { reason: reason.trim() } : {}),
      updatedAt: new Date().toISOString()
    }
  };
  return recomputeEvaluationWithEngine(existing, fullSqs, nextOverrides);
}

/**
 * Retire un override manuel sur un domaine pour revenir immédiatement au jugement calculé par l'algorithme.
 */
export function clearRobDomainOverride(
  existing: Rob2ArticleEvaluation,
  domainKey: string
): Rob2ArticleEvaluation {
  const tool: RobToolKind =
    existing.tool ?? (existing.studyDesign === 'observational' ? 'robins_i' : 'rob2');
  const fullSqs = ensureCompleteSignalingQuestions(existing.signalingQuestions, tool);
  const nextOverrides: Partial<Record<string, RobDomainOverride>> = {
    ...(existing.domainOverrides || {})
  };
  delete nextOverrides[domainKey];
  return recomputeEvaluationWithEngine(
    existing,
    fullSqs,
    Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined
  );
}

function mapLegacyJudgmentToRobinsI(val: Rob2ArticleEvaluation['d1']): RobinsIJudgment {
  if (val === 'low') return 'low';
  if (val === 'moderate') return 'moderate';
  if (val === 'high') return 'serious';
  return 'ni';
}

/**
 * Résout le jugement ROBINS-I par domaine :
 * - Si `rob.robinsI` existe (Mode 2 PDF ou SQ éditées), utilise les 7 domaines exacts.
 * - En Mode 1 résumé (5 domaines harmonisés `d1..d5` sans `rob.robinsI`), applique le mapping
 *   sémantique strict : `d1 -> D1 (Confusion)`, `D2 (Sélection) -> ni`, `D3 (Classification) -> ni`,
 *   `d2 -> D4 (Déviations)`, `d3 -> D5 (Données manquantes)`, `d4 -> D6 (Mesure du critère)`,
 *   `d5 -> D7 (Résultat rapporté)`.
 */
export function resolveEffectiveRobinsIJudgment(
  rob: Rob2ArticleEvaluation | undefined,
  domainKey: 'd1' | 'd2' | 'd3' | 'd4' | 'd5' | 'd6' | 'd7' | 'overall'
): RobinsIJudgment | 'unassessed' {
  if (!rob) return 'unassessed';
  if (rob.robinsI) return rob.robinsI[domainKey];
  if (domainKey === 'd1') return mapLegacyJudgmentToRobinsI(rob.d1);
  if (domainKey === 'd2' || domainKey === 'd3') return 'ni';
  if (domainKey === 'd4') return mapLegacyJudgmentToRobinsI(rob.d2);
  if (domainKey === 'd5') return mapLegacyJudgmentToRobinsI(rob.d3);
  if (domainKey === 'd6') return mapLegacyJudgmentToRobinsI(rob.d4);
  if (domainKey === 'd7') return mapLegacyJudgmentToRobinsI(rob.d5);
  return mapLegacyJudgmentToRobinsI(rob.overall);
}

/**
 * Construit la liste des études évaluées prêtes pour les graphiques Traffic-light & Summary
 * filtrée par grille (`rob2` ou `robins_i`).
 */
export function buildRobVisualItemsForTool(
  articles: readonly ScreenedArticle[],
  robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>,
  tool: RobToolKind,
  options?: { readonly fullTextOnly?: boolean }
): RobVisualItem[] {
  const items: RobVisualItem[] = [];
  const fullTextOnly = Boolean(options?.fullTextOnly);
  for (const art of articles) {
    const key = getArticleKey(art);
    const rob = robEvaluations[key] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
    if (!rob || rob.overall === 'na') continue;
    const effectiveSourceType = rob.sourceType ?? 'abstract';
    if (
      fullTextOnly &&
      effectiveSourceType !== 'fulltext_pdf' &&
      effectiveSourceType !== 'fulltext_pmc' &&
      effectiveSourceType !== 'manual'
    ) {
      continue;
    }
    const design = resolveEffectiveRobDesign(art, robEvaluations);
    const resolvedTool: RobToolKind | null =
      rob.tool ?? (design === 'rct' ? 'rob2' : design === 'observational' ? 'robins_i' : null);
    if (resolvedTool !== tool) continue;
    const firstAuthor = (art.authors || 'Unknown').split(',')[0].trim() || 'Unknown';
    const yearMatch = /\b(19\d{2}|20\d{2})\b/.exec(art.pubDate || '');
    const year = yearMatch ? yearMatch[1] : art.pubDate || 'N/A';
    const semanticRobinsI =
      tool === 'robins_i'
        ? rob.robinsI ?? {
            d1: mapLegacyJudgmentToRobinsI(rob.d1),
            d2: 'ni' as const,
            d3: 'ni' as const,
            d4: mapLegacyJudgmentToRobinsI(rob.d2),
            d5: mapLegacyJudgmentToRobinsI(rob.d3),
            d6: mapLegacyJudgmentToRobinsI(rob.d4),
            d7: mapLegacyJudgmentToRobinsI(rob.d5),
            overall: mapLegacyJudgmentToRobinsI(rob.overall)
          }
        : undefined;
    items.push({
      label: `${firstAuthor} (${year})`,
      d1: rob.d1,
      d2: rob.d2,
      d3: rob.d3,
      d4: rob.d4,
      d5: rob.d5,
      overall: rob.overall,
      sourceType: effectiveSourceType,
      ...(semanticRobinsI ? { robinsI: semanticRobinsI } : {})
    });
  }
  return items;
}

/**
 * Fusionne un nouveau lot de fichiers PDF dans la file d'attente en empêchant deux PDF
 * du même lot (ou un nouveau lot vs existant) de cibler silencieusement le même `recordId`.
 * Si deux entrées d'un même lot matchent le même `recordId`, seule la meilleure correspondance
 * (confiance maximale, ou la première en cas d'égalité) reste `matched` ; les doublons sont
 * déclassés en `unmatched` pour confirmation humaine explicite.
 */
export function mergePdfQueueEntries(
  prev: readonly PdfQueueEntry[],
  nextEntries: readonly PdfQueueEntry[]
): PdfQueueEntry[] {
  const bestIdxByRecordId = new Map<string, number>();
  nextEntries.forEach((entry, idx) => {
    if (entry.status !== 'matched' || !entry.matchedRecordId) return;
    const prevIdx = bestIdxByRecordId.get(entry.matchedRecordId);
    if (prevIdx === undefined) {
      bestIdxByRecordId.set(entry.matchedRecordId, idx);
    } else {
      const prevConf = nextEntries[prevIdx].confidence ?? 0;
      const curConf = entry.confidence ?? 0;
      if (curConf > prevConf) {
        bestIdxByRecordId.set(entry.matchedRecordId, idx);
      }
    }
  });

  const deduplicatedNext: PdfQueueEntry[] = nextEntries.map((entry, idx) => {
    if (entry.status !== 'matched' || !entry.matchedRecordId) return entry;
    if (bestIdxByRecordId.get(entry.matchedRecordId) === idx) return entry;
    return {
      ...entry,
      status: 'unmatched',
      matchMethod: 'unmatched',
      confidence: 0,
      matchedRecordId: null
    };
  });

  const claimedIds = new Set(bestIdxByRecordId.keys());
  const kept = prev.filter(
    (existing) => !(existing.matchedRecordId && claimedIds.has(existing.matchedRecordId))
  );
  return [...kept, ...deduplicatedNext];
}

/**
 * Résout une évaluation RoB depuis `robEvaluations` en supportant à la fois
 * la clé canonique (`pmid:12345678`) et l'ancienne clé PMID nu (`12345678`).
 */
export function resolveRobEvaluationByRecordKey(
  robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>,
  recordKey: string
): Rob2ArticleEvaluation | undefined {
  if (robEvaluations[recordKey]) return robEvaluations[recordKey];
  const barePmid = recordKey.startsWith('pmid:') ? recordKey.slice(5).trim() : '';
  return barePmid ? robEvaluations[barePmid] : undefined;
}

/**
 * Construit le bandeau de retour PMC Open Access en distinguant explicitement les erreurs réseau
 * (`networkErrorCount`) des embargos XML éditeur (`unavailableCount`), afin qu'un `429`/timeout
 * ne soit jamais classé à tort en embargo ni masqué sous un bandeau vert de succès.
 */
export function buildPmcAnalysisOutcomeBanner(params: {
  readonly readyCount: number;
  readonly completedCount: number;
  readonly unavailableCount: number;
  readonly networkErrorCount: number;
  readonly failedRobCount?: number;
  readonly failedMatrixCount?: number;
  readonly aborted?: boolean;
  readonly labels: {
    readonly pdfAnalysisStoppedFeedback: string;
    readonly pmcAllNetworkErrorFeedback: string;
    readonly pmcAllUnavailableFeedback: string;
    readonly pmcAnalysisWithNetworkErrorsFeedback: string;
    readonly pmcAnalysisWithUnavailableFeedback: string;
    readonly pmcUnavailableSuffix: string;
    readonly pdfAnalysisPartialFeedback: string;
    readonly pmcAnalysisDoneFeedback: string;
  };
}): FeedbackBannerState {
  const {
    readyCount,
    completedCount,
    unavailableCount,
    networkErrorCount,
    failedRobCount = 0,
    failedMatrixCount = 0,
    aborted = false,
    labels
  } = params;

  const unavailSuffix =
    unavailableCount > 0
      ? labels.pmcUnavailableSuffix.replace('{unavail}', String(unavailableCount))
      : '';

  if (readyCount === 0) {
    if (networkErrorCount > 0) {
      return {
        kind: 'error',
        text: labels.pmcAllNetworkErrorFeedback
          .replace('{netErr}', String(networkErrorCount))
          .replace('{unavailSuffix}', unavailSuffix)
      };
    }
    return {
      kind: 'info',
      text: labels.pmcAllUnavailableFeedback.replace('{n}', String(unavailableCount))
    };
  }

  if (aborted) {
    return {
      kind: 'info',
      text: labels.pdfAnalysisStoppedFeedback.replace('{n}', String(completedCount))
    };
  }

  if (networkErrorCount > 0) {
    return {
      kind: 'info',
      text: labels.pmcAnalysisWithNetworkErrorsFeedback
        .replace('{n}', String(completedCount))
        .replace('{netErr}', String(networkErrorCount))
        .replace('{unavailSuffix}', unavailSuffix)
    };
  }

  if (unavailableCount > 0) {
    return {
      kind: 'info',
      text: labels.pmcAnalysisWithUnavailableFeedback
        .replace('{n}', String(completedCount))
        .replace('{unavail}', String(unavailableCount))
    };
  }

  if (failedRobCount > 0 || failedMatrixCount > 0) {
    return {
      kind: 'info',
      text: labels.pdfAnalysisPartialFeedback
        .replace('{n}', String(completedCount))
        .replace('{robErr}', String(failedRobCount))
        .replace('{matErr}', String(failedMatrixCount))
    };
  }

  return {
    kind: 'success',
    text: labels.pmcAnalysisDoneFeedback.replace('{n}', String(completedCount))
  };
}
