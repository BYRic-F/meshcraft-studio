import React, { useState, useRef, useMemo } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  ShieldCheck,
  Table,
  FileText,
  GitBranch,
  Info
} from 'lucide-react';
import {
  type ScreenedArticle,
  initializeUnscreenedArticles,
  computeScreeningMetrics
} from '../services/agentScreener';
import type { MappedBlock, PipelineSettings } from '../services/multiAgentWorkflow';
import {
  type CorpusDeduplicationStats,
  type SourceImportBatch,
  getArticleKey
} from '../services/studyRecordTypes';
import {
  type Rob2ArticleEvaluation,
  selectUnassessedRobBatch,
  getAiConfig,
  getActiveProviderLabel
} from '../services/localAiService';
import {
  buildReadingMatrixRows,
  exportReadingMatrixMarkdown
} from '../services/rayyanAndMatrixService';
import { isPubMedGetUrlTooLong } from '../services/pharmaExpansionService';
import { useTranslation } from '../i18n';
import {
  PAGE_SIZE,
  type CorpusLoadProgressState,
  type FeedbackBannerState,
  type MaybeSubFilterValue,
  type PdfAnalysisProgressState,
  type PdfQueueEntry,
  type RobProgressState,
  type ScreeningProgressState,
  type SourceFilterValue,
  type StatusFilterValue,
  type Step4Tab,
  buildStep4MethodsReportText,
  computeExclusionReasonSummary,
  computeIncludedDesignCounts,
  computeMaybeSubFilterCounts,
  computePrismaDerivedMetrics,
  filterEligibleRobArticles,
  filterScreenedArticles,
  paginateItems
} from './prisma/prismaHelpers';
import { usePrismaWorkflowActions } from './prisma/usePrismaWorkflowActions';
import { Step3ScreeningView } from './prisma/Step3ScreeningView';
import { Step4Rob2Tab } from './prisma/Step4Rob2Tab';
import {
  Step4FlowchartTab,
  Step4MatrixTab,
  Step4ReportTab
} from './prisma/Step4SynthesisViews';

export interface PrismaFlowchartProps {
  readonly prismaData: {
    readonly identification?: {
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
    };
    readonly identifiedTotal?: number;
    readonly pubmedCount?: number;
    readonly embaseCount?: number;
    readonly duplicatesRemoved?: number;
  } | null;
  readonly pico: {
    readonly p: string;
    readonly i: string;
    readonly c: string;
    readonly o: string;
    readonly not?: string;
  };
  readonly pubmedQuery: string;
  readonly embaseQuery?: string;
  readonly cochraneQuery?: string;
  readonly realArticles: ReadonlyArray<{
    readonly pmid: string;
    readonly doi?: string | null;
    readonly title: string;
    readonly authors: string;
    readonly source: string;
    readonly pubDate: string;
    readonly abstract: string;
    readonly meshHeadings?: string[];
    readonly publicationTypes?: readonly string[];
    readonly url?: string;
  }>;
  readonly pubmedIdList?: readonly string[];
  readonly screenedArticles?: ScreenedArticle[];
  readonly onScreenedArticlesChange?: React.Dispatch<React.SetStateAction<ScreenedArticle[]>>;
  readonly robEvaluations?: Record<string, Rob2ArticleEvaluation>;
  readonly onRobEvaluationsChange?: React.Dispatch<React.SetStateAction<Record<string, Rob2ArticleEvaluation>>>;
  readonly importBatches?: readonly SourceImportBatch[];
  readonly onImportBatchesChange?: React.Dispatch<React.SetStateAction<SourceImportBatch[]>>;
  readonly deduplicationStats?: CorpusDeduplicationStats;
  readonly onDeduplicationStatsChange?: React.Dispatch<React.SetStateAction<CorpusDeduplicationStats | undefined>>;
  readonly hydratedForQuery?: string;
  readonly onCorpusLoadedForQuery?: (query: string) => void;
  readonly isActive?: boolean;
  readonly wizardMode?: 'step3' | 'step4' | 'hidden';
  readonly onBackToStep2?: () => void;
  readonly onGoToStep4?: () => void;
  readonly onBackToStep3?: () => void;
  readonly prosperoId?: string;
  readonly onProsperoIdChange?: (value: string) => void;
  readonly settings?: PipelineSettings;
  readonly mappedBlocks?: readonly MappedBlock[];
  readonly rawClinicalQuestion?: string;
  readonly reviewSessionId?: number;
  readonly onScreeningActiveChange?: (active: boolean) => void;
  readonly onRobActivityChange?: (active: boolean) => void;
}

const PrismaFlowchart = React.memo(function PrismaFlowchart({
  prismaData,
  pico,
  pubmedQuery,
  embaseQuery = '',
  cochraneQuery = '',
  realArticles,
  pubmedIdList,
  screenedArticles: controlledArticles,
  onScreenedArticlesChange,
  robEvaluations: controlledRobEvaluations,
  onRobEvaluationsChange,
  importBatches: controlledImportBatches,
  onImportBatchesChange,
  deduplicationStats: controlledDeduplicationStats,
  onDeduplicationStatsChange,
  hydratedForQuery = '',
  onCorpusLoadedForQuery,
  isActive = false,
  wizardMode = 'step3',
  onBackToStep2,
  onGoToStep4,
  onBackToStep3,
  prosperoId = '',
  onProsperoIdChange,
  settings,
  mappedBlocks,
  rawClinicalQuestion = '',
  reviewSessionId = 0,
  onScreeningActiveChange,
  onRobActivityChange
}: PrismaFlowchartProps) {
  const { locale, t } = useTranslation();

  const [localArticles, setLocalArticles] = useState<ScreenedArticle[]>(() =>
    initializeUnscreenedArticles(realArticles)
  );
  const articles = controlledArticles ?? localArticles;
  const setArticles: React.Dispatch<React.SetStateAction<ScreenedArticle[]>> =
    onScreenedArticlesChange ?? setLocalArticles;

  const [localImportBatches, setLocalImportBatches] = useState<SourceImportBatch[]>([]);
  const importBatches = controlledImportBatches ?? localImportBatches;
  const setImportBatches: React.Dispatch<React.SetStateAction<SourceImportBatch[]>> =
    onImportBatchesChange ?? setLocalImportBatches;

  const [localDedupStats, setLocalDedupStats] = useState<CorpusDeduplicationStats | undefined>(undefined);
  const deduplicationStats = controlledDeduplicationStats ?? localDedupStats;
  const setDeduplicationStats = onDeduplicationStatsChange ?? setLocalDedupStats;

  // État Étape 3 : Filtres, pagination client & Rayyan
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all');
  const [maybeSubFilter, setMaybeSubFilter] = useState<MaybeSubFilterValue>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilterValue>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [expandedAbstracts, setExpandedAbstracts] = useState<Record<string, boolean>>({});
  const [includeAiNotesInRayyan, setIncludeAiNotesInRayyan] = useState<boolean>(true);
  const [failedScreeningKeys, setFailedScreeningKeys] = useState<string[]>([]);

  // État du chargement exhaustif à la demande (jusqu'à 5 000 notices PubMed)
  const [isLoadingCorpus, setIsLoadingCorpus] = useState<boolean>(false);
  const [isImportingRis, setIsImportingRis] = useState<boolean>(false);
  const [loadProgress, setLoadProgress] = useState<CorpusLoadProgressState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadRetryToken, setLoadRetryToken] = useState<number>(0);
  const [prevSessionId, setPrevSessionId] = useState<number>(reviewSessionId);

  // État du pré-dépouillement IA par lots
  const [isScreening, setIsScreening] = useState<boolean>(false);
  const [confirmAllScreening, setConfirmAllScreening] = useState<boolean>(false);
  const [screeningProgress, setScreeningProgress] = useState<ScreeningProgressState | null>(null);
  const rayyanFileInputRef = useRef<HTMLInputElement>(null);
  const risImportInputRef = useRef<HTMLInputElement>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<FeedbackBannerState | null>(null);

  // État Étape 4 : Onglet de synthèse, périmètre, pagination, Risque de biais & Rapport
  const [step4Tab, setStep4Tab] = useState<Step4Tab>('flowchart');
  const [step4IncludeMaybe, setStep4IncludeMaybe] = useState<boolean>(false);
  const [step4Page, setStep4Page] = useState<number>(1);
  const [localRobEvaluations, setLocalRobEvaluations] = useState<Record<string, Rob2ArticleEvaluation>>({});
  const robEvaluations = controlledRobEvaluations ?? localRobEvaluations;
  const setRobEvaluations: React.Dispatch<React.SetStateAction<Record<string, Rob2ArticleEvaluation>>> =
    onRobEvaluationsChange ?? setLocalRobEvaluations;
  const [isEvaluatingRob, setIsEvaluatingRob] = useState<boolean>(false);
  const [confirmAllRob, setConfirmAllRob] = useState<boolean>(false);
  const [robProgress, setRobProgress] = useState<RobProgressState | null>(null);
  const [pdfQueue, setPdfQueue] = useState<PdfQueueEntry[]>([]);
  const [isExtractingPdfs, setIsExtractingPdfs] = useState<boolean>(false);
  const [isAnalyzingPdfs, setIsAnalyzingPdfs] = useState<boolean>(false);
  const [pdfAnalysisProgress, setPdfAnalysisProgress] = useState<PdfAnalysisProgressState | null>(null);
  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);

  if (reviewSessionId !== prevSessionId) {
    setPrevSessionId(reviewSessionId);
    setStatusFilter('all');
    setMaybeSubFilter('all');
    setSourceFilter('all');
    setSearchQuery('');
    setCurrentPage(1);
    setExpandedAbstracts({});
    setFailedScreeningKeys([]);
    setStep4Tab('flowchart');
    setStep4IncludeMaybe(false);
    setStep4Page(1);
    setIsScreening(false);
    setScreeningProgress(null);
    setIsEvaluatingRob(false);
    setRobProgress(null);
    setPdfQueue([]);
    setIsExtractingPdfs(false);
    setIsAnalyzingPdfs(false);
    setPdfAnalysisProgress(null);
    setIsImportingRis(false);
    setIsLoadingCorpus(false);
    setLoadProgress(null);
    setConfirmAllScreening(false);
    setConfirmAllRob(false);
    setLoadError(null);
    setFeedbackBanner(null);
  }

  const metrics = useMemo(() => computeScreeningMetrics(articles, locale), [articles, locale]);
  const derived = useMemo(
    () =>
      computePrismaDerivedMetrics({
        prismaData,
        articles,
        importBatches,
        deduplicationStats,
        metrics,
        dedupDuplicateSingular: t.step3.dedupDuplicateSingular,
        dedupDuplicatePlural: t.step3.dedupDuplicatePlural
      }),
    [
      prismaData,
      articles,
      importBatches,
      deduplicationStats,
      metrics,
      t.step3.dedupDuplicateSingular,
      t.step3.dedupDuplicatePlural
    ]
  );

  // Périmètre unifié Étape 4 (mémoïsé et activé uniquement en mode step4)
  const includedOnlyCount = metrics.totalIncluded;
  const includedAndMaybeCount = metrics.totalIncluded + metrics.totalMaybe;
  const step4ScopedArticles = useMemo(
    () =>
      wizardMode === 'step4'
        ? articles.filter(a =>
            step4IncludeMaybe ? (a.status === 'included' || a.status === 'maybe') : a.status === 'included'
          )
        : [],
    [wizardMode, articles, step4IncludeMaybe]
  );

  const eligibleRobArticles = useMemo(
    () => (wizardMode === 'step4' ? filterEligibleRobArticles(step4ScopedArticles, robEvaluations) : []),
    [wizardMode, step4ScopedArticles, robEvaluations]
  );
  const unassessedRobArticles = useMemo(
    () => (wizardMode === 'step4' ? selectUnassessedRobBatch(eligibleRobArticles, robEvaluations) : []),
    [wizardMode, eligibleRobArticles, robEvaluations]
  );
  const assessedEligibleRobCount = eligibleRobArticles.length - unassessedRobArticles.length;
  const nextRobBatchSize = Math.min(20, unassessedRobArticles.length);

  // Filtrage et pagination client (25 notices/page) pour l'étape 3 (mémoïsés)
  const hasMultiBaseOrRegistries = useMemo(
    () =>
      articles.some(a => (a.sources && a.sources.some(s => s !== 'pubmed')) || a.recordKind === 'trial_registry') ||
      importBatches.some(b => b.source !== 'pubmed'),
    [articles, importBatches]
  );

  const maybeSubFilterCounts = useMemo(
    () => (wizardMode === 'step3' ? computeMaybeSubFilterCounts(articles) : { all: 0, ai_uncertainty: 0, protocols_registries: 0, conference: 0, no_abstract: 0 }),
    [wizardMode, articles]
  );

  const activeFailedPendingCount = useMemo(() => {
    if (failedScreeningKeys.length === 0) return 0;
    const failedSet = new Set(failedScreeningKeys);
    let count = 0;
    for (const art of articles) {
      if (art.status === 'pending' && failedSet.has(getArticleKey(art))) {
        count += 1;
      }
    }
    return count;
  }, [articles, failedScreeningKeys]);

  const filteredArticles = useMemo(
    () =>
      wizardMode === 'step3'
        ? filterScreenedArticles(articles, statusFilter, sourceFilter, searchQuery, maybeSubFilter)
        : [],
    [wizardMode, articles, statusFilter, sourceFilter, searchQuery, maybeSubFilter]
  );

  const step3PageSlice = paginateItems(filteredArticles, currentPage, PAGE_SIZE);
  const allPageAbstractsExpanded =
    step3PageSlice.items.length > 0 &&
    step3PageSlice.items.every(a => Boolean(expandedAbstracts[getArticleKey(a)]));

  const actions = usePrismaWorkflowActions({
    t,
    pico,
    pubmedQuery,
    pubmedIdentified: derived.pubmedIdentified,
    pubmedIdList,
    realArticlesLength: realArticles.length,
    hydratedForQuery,
    onCorpusLoadedForQuery,
    isActive,
    reviewSessionId,
    onScreeningActiveChange,
    onRobActivityChange,
    settings,
    mappedBlocks,
    rawClinicalQuestion,
    articles,
    setArticles,
    failedScreeningKeys,
    setFailedScreeningKeys,
    importBatches,
    setImportBatches,
    setDeduplicationStats,
    setCurrentPage,
    setExpandedAbstracts,
    setConfirmAllScreening,
    isLoadingCorpus,
    setIsLoadingCorpus,
    setLoadProgress,
    setLoadError,
    loadRetryToken,
    setLoadRetryToken,
    isImportingRis,
    setIsImportingRis,
    isScreening,
    setIsScreening,
    setScreeningProgress,
    includeAiNotesInRayyan,
    setFeedbackBanner,
    step4ScopedArticles,
    robEvaluations,
    setRobEvaluations,
    isEvaluatingRob,
    setIsEvaluatingRob,
    setConfirmAllRob,
    setRobProgress,
    pdfQueue,
    setPdfQueue,
    isExtractingPdfs,
    setIsExtractingPdfs,
    isAnalyzingPdfs,
    setIsAnalyzingPdfs,
    setPdfAnalysisProgress,
    paginatedArticles: step3PageSlice.items,
    allPageAbstractsExpanded,
    setCopiedFlag
  });

  const aiConfig = getAiConfig();
  const activeEngineLabel = getActiveProviderLabel(aiConfig, 'batch');
  const nextBatchSize = Math.min(50, metrics.totalPending);
  const pubmedDirectUrlTooLong = isPubMedGetUrlTooLong(pubmedQuery);
  const pubmedDirectUrl = `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(pubmedQuery)}`;

  // Matrice de synthèse, pagination Étape 4 et Rapport PRISMA (mémoïsés & conditionnés à Étape 4)
  const readingMatrixRows = useMemo(
    () =>
      wizardMode === 'step4'
        ? buildReadingMatrixRows(articles, robEvaluations, {
            includeMaybe: step4IncludeMaybe,
            locale
          })
        : [],
    [wizardMode, articles, robEvaluations, step4IncludeMaybe, locale]
  );

  const robPageSlice = paginateItems(step4ScopedArticles, step4Page, PAGE_SIZE);
  const matrixPageSlice = paginateItems(readingMatrixRows, step4Page, PAGE_SIZE);
  const exclusionSummary = computeExclusionReasonSummary(metrics.exclusionBreakdown);

  const readingMatrixMarkdown = useMemo(
    () =>
      wizardMode === 'step4' && step4Tab === 'matrix'
        ? exportReadingMatrixMarkdown(readingMatrixRows, locale)
        : '',
    [wizardMode, step4Tab, readingMatrixRows, locale]
  );

  // Périmètre strictement `included` pour le Chapitre Méthodes PRISMA 2020 et sa matrice annexée
  // (évite toute désynchronisation quand `step4IncludeMaybe` est activé dans les onglets RoB/Matrice).
  const reportMatrixRows = useMemo(
    () =>
      wizardMode === 'step4' && step4Tab === 'report'
        ? buildReadingMatrixRows(articles, robEvaluations, {
            includeMaybe: false,
            locale
          })
        : [],
    [wizardMode, step4Tab, articles, robEvaluations, locale]
  );

  const reportIncludedDesignCounts = useMemo(
    () => computeIncludedDesignCounts(reportMatrixRows),
    [reportMatrixRows]
  );

  const reportMatrixMarkdown = useMemo(
    () =>
      wizardMode === 'step4' && step4Tab === 'report'
        ? exportReadingMatrixMarkdown(reportMatrixRows, locale)
        : '',
    [wizardMode, step4Tab, reportMatrixRows, locale]
  );

  const methodsReportText = useMemo(() => {
    if (wizardMode !== 'step4' || step4Tab !== 'report') return '';
    const includedRecordKeys = articles
      .filter((a) => a.status === 'included')
      .map((a) => getArticleKey(a));
    return buildStep4MethodsReportText({
      pubmedQuery,
      derived,
      metrics,
      pico,
      embaseQuery,
      cochraneQuery,
      locale,
      includedDesignCounts: reportIncludedDesignCounts,
      prosperoId,
      settings,
      mappedBlocks,
      robEvaluations,
      includedRecordKeys
    });
  }, [
    wizardMode,
    step4Tab,
    articles,
    pubmedQuery,
    derived,
    metrics,
    pico,
    embaseQuery,
    cochraneQuery,
    locale,
    reportIncludedDesignCounts,
    prosperoId,
    settings,
    mappedBlocks,
    robEvaluations
  ]);

  const fullReportText = useMemo(() => {
    if (wizardMode !== 'step4' || step4Tab !== 'report') return '';
    return (
      methodsReportText +
      `\n\n${t.step4.reportMatrixMarkdownHeading}\n\n` +
      reportMatrixMarkdown
    );
  }, [wizardMode, step4Tab, methodsReportText, reportMatrixMarkdown, t.step4.reportMatrixMarkdownHeading]);

  // ============================================================================
  // RENDU CONDITIONNEL (TOUS LES HOOKS SONT EXÉCUTÉS AU-DESSUS INCONDITIONNELLEMENT)
  // ============================================================================
  if (wizardMode === 'hidden') {
    return null;
  }

  if (wizardMode === 'step3') {
    return (
      <Step3ScreeningView
        articles={articles}
        importBatches={importBatches}
        deduplicationStats={deduplicationStats}
        metrics={metrics}
        derived={derived}
        pubmedQuery={pubmedQuery}
        prosperoId={prosperoId}
        onProsperoIdChange={onProsperoIdChange}
        activeEngineLabel={activeEngineLabel}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        maybeSubFilter={maybeSubFilter}
        setMaybeSubFilter={setMaybeSubFilter}
        maybeSubFilterCounts={maybeSubFilterCounts}
        activeFailedPendingCount={activeFailedPendingCount}
        sourceFilter={sourceFilter}
        setSourceFilter={setSourceFilter}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        setCurrentPage={setCurrentPage}
        expandedAbstracts={expandedAbstracts}
        setExpandedAbstracts={setExpandedAbstracts}
        includeAiNotesInRayyan={includeAiNotesInRayyan}
        setIncludeAiNotesInRayyan={setIncludeAiNotesInRayyan}
        isLoadingCorpus={isLoadingCorpus}
        isImportingRis={isImportingRis}
        loadProgress={loadProgress}
        loadError={loadError}
        setLoadRetryToken={setLoadRetryToken}
        isScreening={isScreening}
        confirmAllScreening={confirmAllScreening}
        setConfirmAllScreening={setConfirmAllScreening}
        screeningProgress={screeningProgress}
        rayyanFileInputRef={rayyanFileInputRef}
        risImportInputRef={risImportInputRef}
        feedbackBanner={feedbackBanner}
        setFeedbackBanner={setFeedbackBanner}
        copiedFlag={copiedFlag}
        hasMultiBaseOrRegistries={hasMultiBaseOrRegistries}
        paginatedArticles={step3PageSlice.items}
        totalPages={step3PageSlice.totalPages}
        safeCurrentPage={step3PageSlice.safePage}
        allPageAbstractsExpanded={allPageAbstractsExpanded}
        nextBatchSize={nextBatchSize}
        pubmedDirectUrlTooLong={pubmedDirectUrlTooLong}
        pubmedDirectUrl={pubmedDirectUrl}
        handleManualDecision={actions.handleManualDecision}
        handleImportRisFiles={actions.handleImportRisFiles}
        handleRunBatchScreening={actions.handleRunBatchScreening}
        handleRetryFailedScreening={actions.handleRetryFailedScreening}
        handleStopScreening={actions.handleStopScreening}
        handleDownloadRayyan={actions.handleDownloadRayyan}
        handleImportRayyanFile={actions.handleImportRayyanFile}
        handleTogglePageAbstracts={actions.handleTogglePageAbstracts}
        handleCopyText={actions.handleCopyText}
        onBackToStep2={onBackToStep2}
        onGoToStep4={onGoToStep4}
      />
    );
  }

  const handleSelectStep4Scope = (includeMaybe: boolean) => {
    setStep4IncludeMaybe(includeMaybe);
    setStep4Page(1);
    setConfirmAllRob(false);
  };

  return (
    <section className="space-y-6">
      {/* En-tête Étape 4 */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
        <div className="space-y-4">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
              {t.step4.badge}
            </span>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
              {t.step4.title}
            </h1>
            <p className="text-xs text-slate-500 max-w-2xl">
              {t.step4.subtitle}
            </p>
          </div>

          {/* Barre de sélection des 4 sous-vues de l'Étape 4 sur une seule ligne desktop */}
          <div className="overflow-x-auto">
            <div className="inline-flex flex-nowrap items-center rounded-xl bg-slate-100 p-1 gap-1 min-w-max">
              {(
                [
                  { id: 'flowchart', label: t.step4.tabFlowchart, icon: GitBranch },
                  { id: 'rob2', label: t.step4.tabRob2, icon: ShieldCheck },
                  { id: 'matrix', label: t.step4.tabMatrix, icon: Table },
                  { id: 'report', label: t.step4.tabReport, icon: FileText }
                ] as const
              ).map(tab => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setStep4Tab(tab.id);
                      setStep4Page(1);
                      setConfirmAllRob(false);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${step4Tab === tab.id
                      ? 'bg-white text-indigo-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {feedbackBanner && (
          <div
            className={`p-3 rounded-xl border flex items-center justify-between gap-2 ${feedbackBanner.kind === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : feedbackBanner.kind === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-indigo-50 border-indigo-200 text-indigo-900'
              }`}
          >
            <div className="flex items-center gap-2 text-xs font-medium">
              {feedbackBanner.kind === 'error' ? (
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              ) : feedbackBanner.kind === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <Info className="w-4 h-4 text-indigo-600 shrink-0" />
              )}
              <span>{feedbackBanner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedbackBanner(null)}
              className="text-xs opacity-70 hover:opacity-100 font-semibold px-2 cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>
        )}
      </div>

      {/* SOUS-VUE 1 : DIAGRAMME DE FLUX PRISMA 2020 */}
      {step4Tab === 'flowchart' && (
        <Step4FlowchartTab
          derived={derived}
          metrics={metrics}
          exclusionSummary={exclusionSummary}
        />
      )}

      {/* SOUS-VUE 2 : RISQUE DE BIAIS (PRÉ-REPÉRAGE SUR RÉSUMÉ) */}
      {step4Tab === 'rob2' && (
        <Step4Rob2Tab
          step4ScopedArticles={step4ScopedArticles}
          eligibleRobArticles={eligibleRobArticles}
          unassessedRobArticles={unassessedRobArticles}
          assessedEligibleRobCount={assessedEligibleRobCount}
          nextRobBatchSize={nextRobBatchSize}
          paginatedRobArticles={robPageSlice.items}
          safeRobPage={robPageSlice.safePage}
          robTotalPages={robPageSlice.totalPages}
          robEvaluations={robEvaluations}
          isEvaluatingRob={isEvaluatingRob}
          confirmAllRob={confirmAllRob}
          setConfirmAllRob={setConfirmAllRob}
          robProgress={robProgress}
          step4IncludeMaybe={step4IncludeMaybe}
          includedOnlyCount={includedOnlyCount}
          includedAndMaybeCount={includedAndMaybeCount}
          onSelectScope={handleSelectStep4Scope}
          onPageChange={setStep4Page}
          handleRunBatchRob2={actions.handleRunBatchRob2}
          handleStopRob={actions.handleStopRob}
          handleCycleRobDomain={actions.handleCycleRobDomain}
          pdfQueue={pdfQueue}
          isExtractingPdfs={isExtractingPdfs}
          isAnalyzingPdfs={isAnalyzingPdfs}
          pdfAnalysisProgress={pdfAnalysisProgress}
          onPdfFilesSelected={actions.handlePdfFilesSelected}
          onReassignPdfQueueEntry={actions.handleReassignPdfQueueEntry}
          onRemovePdfQueueEntry={actions.handleRemovePdfQueueEntry}
          onClearPdfQueue={actions.handleClearPdfQueue}
          onAnalyzeMatchedPdfs={actions.handleAnalyzeMatchedPdfs}
          onAnalyzePmcOpenAccess={actions.handleAnalyzePmcOpenAccess}
          onStopPdfAnalysis={actions.handleStopPdfAnalysis}
          onUpdateSignalingQuestion={actions.handleUpdateSignalingQuestion}
          onSetRobDomainOverride={actions.handleSetRobDomainOverride}
          onClearRobDomainOverride={actions.handleClearRobDomainOverride}
          onBackToStep3={onBackToStep3}
        />
      )}

      {/* SOUS-VUE 3 : MATRICE DE SYNTHÈSE DES ÉTUDES */}
      {step4Tab === 'matrix' && (
        <Step4MatrixTab
          readingMatrixRows={readingMatrixRows}
          paginatedMatrixRows={matrixPageSlice.items}
          safeMatrixPage={matrixPageSlice.safePage}
          matrixTotalPages={matrixPageSlice.totalPages}
          readingMatrixMarkdown={readingMatrixMarkdown}
          step4IncludeMaybe={step4IncludeMaybe}
          includedOnlyCount={includedOnlyCount}
          includedAndMaybeCount={includedAndMaybeCount}
          copiedFlag={copiedFlag}
          onSelectScope={handleSelectStep4Scope}
          onPageChange={setStep4Page}
          handleCopyText={actions.handleCopyText}
          onBackToStep3={onBackToStep3}
        />
      )}

      {/* SOUS-VUE 4 : CHAPITRE MÉTHODES & RAPPORT THÈSE */}
      {step4Tab === 'report' && (
        <Step4ReportTab
          methodsReportText={methodsReportText}
          fullReportText={fullReportText}
          readingMatrixRows={reportMatrixRows}
          copiedFlag={copiedFlag}
          handleCopyText={actions.handleCopyText}
          onOpenMatrixTab={tab => {
            setStep4Tab(tab);
            setStep4Page(1);
          }}
        />
      )}

      {/* Navigation bas de page Étape 4 */}
      {onBackToStep3 && (
        <div className="flex items-center justify-start pt-2">
          <button
            type="button"
            onClick={onBackToStep3}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t.step4.backToStep3}</span>
          </button>
        </div>
      )}
    </section>
  );
});

export default PrismaFlowchart;
