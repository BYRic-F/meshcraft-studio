import { useEffect, useRef } from 'react';
import type React from 'react';
import {
  type ScreenedArticle,
  normalizePubMedToCanonical,
  runAgentScreeningDeep,
  selectPendingArticlesBatch,
  mergeScreenedArticlesBatch
} from '../../services/agentScreener';
import {
  fetchExtendedPubMedArticles,
  MAX_PUBMED_IMPORT_LIMIT,
  resolveMissingPmcIds
} from '../../services/pubmedApi';
import {
  isMappedBlockActive,
  resolveEffectiveDateBounds,
  resolveSessionLoadedQueryReset,
  type MappedBlock,
  type PipelineSettings
} from '../../services/multiAgentWorkflow';
import { parseRisContent } from '../../services/risParserService';
import {
  deduplicateAndMergeCorpus,
  ensureBaselinePubMedBatch,
  mergeImportBatchIdempotent
} from '../../services/deduplicationService';
import {
  hydrateLegacyScreenedArticle,
  validateImportFileSize
} from '../../services/reviewStorageService';
import {
  type BibliographicSource,
  type CorpusDeduplicationStats,
  type SourceImportBatch,
  computeContentFingerprint,
  getArticleKey,
  isTrialRegistryOrProtocolRecord
} from '../../services/studyRecordTypes';
import {
  type FullTextPdfBatchItem,
  type Rob2ArticleEvaluation,
  type ScreeningContext,
  type SignalingAnswer,
  mergeRobEvaluationWithPrecedence,
  normalizeScreeningDateRange,
  runFullTextPdfAnalysisBatch,
  runRoB2BatchEvaluationIsolated,
  selectUnassessedRobBatch,
  computeCochraneOverallRating,
  mapErrorToUserMessage
} from '../../services/localAiService';
import {
  extractPdfDocumentFromFile,
  matchPdfToIncludedArticle
} from '../../services/pdfTextExtractor';
import {
  PMC_DOWNLOAD_CONCURRENCY,
  fetchAndExtractPmcXml
} from '../../services/pmcXmlExtractor';
import {
  exportToRayyanRis,
  exportToRayyanCsv,
  parseRayyanImport,
  applyRayyanDecisions
} from '../../services/rayyanAndMatrixService';
import type { TranslationDictionary } from '../../i18n';
import {
  type CorpusLoadProgressState,
  type FeedbackBannerState,
  type PdfAnalysisProgressState,
  type PdfQueueEntry,
  type PrismaPicoInput,
  type RobProgressState,
  type ScreeningProgressState,
  applyRobDomainOverride,
  applySignalingQuestionUpdate,
  buildPmcAnalysisOutcomeBanner,
  buildStep2QualificationsList,
  buildStep2ScopeSummary,
  clearRobDomainOverride,
  getSourceDisplayBadge,
  mergePdfQueueEntries,
  resolveEffectiveRobDesign,
  resolveRobEvaluationByRecordKey
} from './prismaHelpers';

export interface UsePrismaWorkflowActionsParams {
  readonly t: TranslationDictionary;
  readonly pico: PrismaPicoInput;
  readonly pubmedQuery: string;
  readonly pubmedIdentified: number;
  readonly pubmedIdList?: readonly string[];
  readonly realArticlesLength: number;
  readonly hydratedForQuery: string;
  readonly onCorpusLoadedForQuery?: (query: string) => void;
  readonly isActive: boolean;
  readonly reviewSessionId: number;
  readonly onScreeningActiveChange?: (active: boolean) => void;
  readonly onRobActivityChange?: (active: boolean) => void;
  readonly settings?: PipelineSettings;
  readonly mappedBlocks?: readonly MappedBlock[];
  readonly rawClinicalQuestion: string;
  readonly articles: ScreenedArticle[];
  readonly setArticles: React.Dispatch<React.SetStateAction<ScreenedArticle[]>>;
  readonly failedScreeningKeys: readonly string[];
  readonly setFailedScreeningKeys: React.Dispatch<React.SetStateAction<string[]>>;
  readonly importBatches: readonly SourceImportBatch[];
  readonly setImportBatches: React.Dispatch<React.SetStateAction<SourceImportBatch[]>>;
  readonly setDeduplicationStats: (next: CorpusDeduplicationStats | undefined) => void;
  readonly setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  readonly setExpandedAbstracts: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  readonly setConfirmAllScreening: React.Dispatch<React.SetStateAction<boolean>>;
  readonly isLoadingCorpus: boolean;
  readonly setIsLoadingCorpus: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setLoadProgress: React.Dispatch<React.SetStateAction<CorpusLoadProgressState | null>>;
  readonly setLoadError: React.Dispatch<React.SetStateAction<string | null>>;
  readonly loadRetryToken: number;
  readonly setLoadRetryToken: React.Dispatch<React.SetStateAction<number>>;
  readonly isImportingRis: boolean;
  readonly setIsImportingRis: React.Dispatch<React.SetStateAction<boolean>>;
  readonly isScreening: boolean;
  readonly setIsScreening: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setScreeningProgress: React.Dispatch<React.SetStateAction<ScreeningProgressState | null>>;
  readonly includeAiNotesInRayyan: boolean;
  readonly setFeedbackBanner: React.Dispatch<React.SetStateAction<FeedbackBannerState | null>>;
  readonly step4ScopedArticles: readonly ScreenedArticle[];
  readonly robEvaluations: Record<string, Rob2ArticleEvaluation>;
  readonly setRobEvaluations: React.Dispatch<React.SetStateAction<Record<string, Rob2ArticleEvaluation>>>;
  readonly isEvaluatingRob: boolean;
  readonly setIsEvaluatingRob: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConfirmAllRob: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setRobProgress: React.Dispatch<React.SetStateAction<RobProgressState | null>>;
  readonly pdfQueue: readonly PdfQueueEntry[];
  readonly setPdfQueue: React.Dispatch<React.SetStateAction<PdfQueueEntry[]>>;
  readonly isExtractingPdfs: boolean;
  readonly setIsExtractingPdfs: React.Dispatch<React.SetStateAction<boolean>>;
  readonly isAnalyzingPdfs: boolean;
  readonly setIsAnalyzingPdfs: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setPdfAnalysisProgress: React.Dispatch<React.SetStateAction<PdfAnalysisProgressState | null>>;
  readonly paginatedArticles: readonly ScreenedArticle[];
  readonly allPageAbstractsExpanded: boolean;
  readonly setCopiedFlag: React.Dispatch<React.SetStateAction<string | null>>;
}

export interface PrismaWorkflowActions {
  readonly handleManualDecision: (
    articleKey: string,
    newStatus: 'included' | 'maybe' | 'excluded',
    customReason?: string
  ) => void;
  readonly handleImportRisFiles: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  readonly handleRunBatchScreening: (limit?: number) => Promise<void>;
  readonly handleRetryFailedScreening: () => Promise<void>;
  readonly handleStopScreening: () => void;
  readonly handleDownloadRayyan: (format: 'ris' | 'csv') => void;
  readonly handleImportRayyanFile: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  readonly handleRunBatchRob2: (limit?: number) => Promise<void>;
  readonly handleStopRob: () => void;
  readonly handleCycleRobDomain: (
    art: ScreenedArticle,
    domainKey: 'd1' | 'd2' | 'd3' | 'd4' | 'd5'
  ) => void;
  readonly handlePdfFilesSelected: (
    files: FileList | readonly File[],
    targetRecordId?: string
  ) => Promise<void>;
  readonly handleReassignPdfQueueEntry: (queueId: string, recordId: string | null) => void;
  readonly handleRemovePdfQueueEntry: (queueId: string) => void;
  readonly handleClearPdfQueue: () => void;
  readonly handleAnalyzeMatchedPdfs: (options?: { readonly forceReanalyze?: boolean }) => Promise<void>;
  readonly handleAnalyzePmcOpenAccess: (options?: { readonly forceReanalyze?: boolean }) => Promise<void>;
  readonly handleStopPdfAnalysis: () => void;
  readonly handleUpdateSignalingQuestion: (
    recordKey: string,
    questionId: string,
    nextAnswer: SignalingAnswer
  ) => void;
  readonly handleSetRobDomainOverride: (
    recordKey: string,
    domainKey: string,
    judgment: string,
    reason?: string
  ) => void;
  readonly handleClearRobDomainOverride: (recordKey: string, domainKey: string) => void;
  readonly handleTogglePageAbstracts: () => void;
  readonly handleCopyText: (text: string, key: string) => void;
}

export function usePrismaWorkflowActions(
  params: UsePrismaWorkflowActionsParams
): PrismaWorkflowActions {
  const {
    t,
    pico,
    pubmedQuery,
    pubmedIdentified,
    pubmedIdList,
    realArticlesLength,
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
    paginatedArticles,
    allPageAbstractsExpanded,
    setCopiedFlag
  } = params;

  const importBatchesRef = useRef<readonly SourceImportBatch[]>(importBatches);
  const articlesRef = useRef<ScreenedArticle[]>(articles);
  const loadedQueryRef = useRef<string>('');
  const activeLoadIdRef = useRef<number>(0);
  const sessionIdRef = useRef<number>(reviewSessionId);
  const cancelScreeningRef = useRef<boolean>(false);
  const screeningAbortRef = useRef<AbortController | null>(null);
  const cancelRobRef = useRef<boolean>(false);
  const robAbortRef = useRef<AbortController | null>(null);
  const pdfAbortRef = useRef<AbortController | null>(null);
  const screeningBusyRef = useRef<boolean>(false);
  const robOrPdfBusyRef = useRef<boolean>(false);
  const onScreeningActiveChangeRef = useRef(onScreeningActiveChange);
  const onRobActivityChangeRef = useRef(onRobActivityChange);
  const hydratedForQueryRef = useRef<string>(hydratedForQuery || '');

  useEffect(() => {
    onScreeningActiveChangeRef.current = onScreeningActiveChange;
  }, [onScreeningActiveChange]);
  useEffect(() => {
    onRobActivityChangeRef.current = onRobActivityChange;
  }, [onRobActivityChange]);

  useEffect(() => {
    importBatchesRef.current = importBatches;
  }, [importBatches]);
  useEffect(() => {
    articlesRef.current = articles;
  }, [articles]);
  useEffect(() => {
    hydratedForQueryRef.current = hydratedForQuery || '';
  }, [hydratedForQuery]);

  // Annulation propre des tâches asynchrones (screening / RoB 2 / chargement corpus) lors d'un changement de revue
  useEffect(() => {
    sessionIdRef.current = reviewSessionId;
    cancelScreeningRef.current = true;
    screeningAbortRef.current?.abort();
    screeningAbortRef.current = null;
    cancelRobRef.current = true;
    robAbortRef.current?.abort();
    robAbortRef.current = null;
    pdfAbortRef.current?.abort();
    pdfAbortRef.current = null;
    activeLoadIdRef.current += 1;
    loadedQueryRef.current = resolveSessionLoadedQueryReset(
      hydratedForQueryRef.current,
      articlesRef.current.length
    );
  }, [reviewSessionId]);

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      screeningBusyRef.current = false;
      robOrPdfBusyRef.current = false;
      cancelScreeningRef.current = true;
      screeningAbortRef.current?.abort();
      cancelRobRef.current = true;
      robAbortRef.current?.abort();
      pdfAbortRef.current?.abort();
      onScreeningActiveChangeRef.current?.(false);
      onRobActivityChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    onScreeningActiveChange?.(isScreening);
  }, [isScreening, onScreeningActiveChange]);

  useEffect(() => {
    onRobActivityChange?.(isEvaluatingRob || isAnalyzingPdfs);
  }, [isEvaluatingRob, isAnalyzingPdfs, onRobActivityChange]);

  useEffect(() => {
    if (!hydratedForQuery) {
      loadedQueryRef.current = '';
    }
  }, [hydratedForQuery]);

  // Chargement exhaustif à la demande (efetch XML par lots de 500, plafond 5 000) déclenché uniquement
  // lors de l'activation de l'Étape 3 pour une nouvelle pubmedQuery non encore chargée.
  // Garde-fou critique : si la revue a été restaurée (F5, « Reprendre » ou import .json)
  // avec des articles déjà peuplés pour cette requête, on synchronise loadedQueryRef sans ré-interroger PubMed.
  useEffect(() => {
    const trimmedQuery = (pubmedQuery || '').trim();
    if (!trimmedQuery) return;

    if (
      hydratedForQuery &&
      hydratedForQuery.trim() === trimmedQuery &&
      articlesRef.current.length > 0 &&
      loadRetryToken === 0
    ) {
      loadedQueryRef.current = trimmedQuery;
      return;
    }

    if (!isActive) return;
    if (loadedQueryRef.current === trimmedQuery && loadRetryToken === 0) return;

    const targetToLoad = Math.min(
      MAX_PUBMED_IMPORT_LIMIT,
      pubmedIdentified || (pubmedIdList?.length ?? realArticlesLength)
    );

    if (targetToLoad === 0) {
      loadedQueryRef.current = trimmedQuery;
      onCorpusLoadedForQuery?.(trimmedQuery);
      return;
    }

    const controller = new AbortController();
    const loadId = ++activeLoadIdRef.current;
    const activeSession = sessionIdRef.current;
    let cancelled = false;

    const isStillCurrentLoad = (): boolean =>
      !cancelled && activeLoadIdRef.current === loadId && sessionIdRef.current === activeSession;

    const loadFullCorpus = async () => {
      setIsLoadingCorpus(true);
      setLoadError(null);
      setLoadProgress({ current: 0, total: targetToLoad });

      try {
        const loadedArticles = await fetchExtendedPubMedArticles(
          trimmedQuery,
          targetToLoad,
          [],
          (current, total) => {
            if (isStillCurrentLoad()) {
              setLoadProgress({ current, total });
            }
          },
          pubmedIdList,
          controller.signal
        );

        if (isStillCurrentLoad()) {
          loadedQueryRef.current = trimmedQuery;
          setLoadRetryToken(0);

          const pubmedCanonical = loadedArticles.map(art => normalizePubMedToCanonical(art));
          const pubmedRegistryCount = pubmedCanonical.filter(rec =>
            isTrialRegistryOrProtocolRecord(rec)
          ).length;
          const pubmedBatch: SourceImportBatch = {
            batchId: `pubmed:${trimmedQuery.slice(0, 64)}`,
            source: 'pubmed',
            importedAt: Date.now(),
            rawRecordCount: pubmedCanonical.length,
            registryRecordCount: pubmedRegistryCount,
            rawBySource: { pubmed: pubmedCanonical.length }
          };
          const { batches: nextBatches } = mergeImportBatchIdempotent(
            importBatchesRef.current,
            pubmedBatch
          );
          const existingCanonical = (articlesRef.current || []).map(item =>
            hydrateLegacyScreenedArticle(item)
          );
          const merged = deduplicateAndMergeCorpus(
            existingCanonical,
            pubmedCanonical,
            nextBatches
          );

          importBatchesRef.current = nextBatches;
          setImportBatches(nextBatches);
          setDeduplicationStats(merged.stats);
          setArticles(merged.records);
          onCorpusLoadedForQuery?.(trimmedQuery);
          setCurrentPage(1);
          setExpandedAbstracts({});
          setConfirmAllScreening(false);
        }
      } catch (err: unknown) {
        if (isStillCurrentLoad() && !(err instanceof DOMException && err.name === 'AbortError')) {
          setLoadError(mapErrorToUserMessage(err));
        }
      } finally {
        if (activeLoadIdRef.current === loadId) {
          setIsLoadingCorpus(false);
          setLoadProgress(null);
        }
      }
    };

    void loadFullCorpus();

    return () => {
      cancelled = true;
      controller.abort();
      if (activeLoadIdRef.current === loadId) {
        setIsLoadingCorpus(false);
        setLoadProgress(null);
      }
    };
  }, [
    isActive,
    pubmedQuery,
    pubmedIdentified,
    pubmedIdList,
    loadRetryToken,
    realArticlesLength,
    hydratedForQuery,
    reviewSessionId,
    onCorpusLoadedForQuery,
    setArticles,
    setImportBatches,
    setDeduplicationStats,
    setIsLoadingCorpus,
    setLoadError,
    setLoadProgress,
    setLoadRetryToken,
    setCurrentPage,
    setExpandedAbstracts,
    setConfirmAllScreening
  ]);

  // Actions de décision humaine sur une carte d'article (par clé canonique `art.id`)
  const handleManualDecision = (
    articleKey: string,
    newStatus: 'included' | 'maybe' | 'excluded',
    customReason?: string
  ) => {
    const defaultReason = t.step3.exclusionReasons[0];
    setArticles(prev =>
      prev.map(art => {
        if (getArticleKey(art) !== articleKey) return art;
        return {
          ...art,
          status: newStatus,
          exclusionReason:
            newStatus === 'excluded' ? (customReason || art.exclusionReason || defaultReason) : undefined,
          evidenceSnippet:
            newStatus === 'included'
              ? t.step3.manualNoteIncluded
              : newStatus === 'maybe'
                ? t.step3.manualNoteMaybe
                : t.step3.manualNoteExcluded,
          evaluatedBy: 'manual'
        };
      })
    );
  };

  // Import multi-fichiers RIS (Cochrane Reviews, CENTRAL, Embase) avec fusion idempotente
  const handleImportRisFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0 || isImportingRis || isLoadingCorpus || isScreening) {
      e.target.value = '';
      return;
    }

    const activeSession = sessionIdRef.current;
    setIsImportingRis(true);
    setFeedbackBanner(null);

    try {
      const files = Array.from(fileList);
      const parsedPayloads: Array<{
        readonly fileName: string;
        readonly contentHash: string;
        readonly parsed: ReturnType<typeof parseRisContent>;
      }> = [];

      for (const file of files) {
        const sizeCheck = validateImportFileSize(file);
        if (!sizeCheck.ok) {
          setFeedbackBanner({
            kind: 'error',
            text: t.step3.importFileTooLargeError
              .replace('{file}', sizeCheck.fileName)
              .replace('{size}', sizeCheck.actualSizeMb)
              .replace('{max}', String(sizeCheck.maxSizeMb))
          });
          continue;
        }
        const text = await file.text();
        if (sessionIdRef.current !== activeSession) return;
        const parsed = parseRisContent(text, { fileName: file.name });
        if (parsed.records.length === 0) {
          setFeedbackBanner({
            kind: 'error',
            text: t.step3.multiBaseImportEmpty.replace('{file}', file.name)
          });
          continue;
        }
        parsedPayloads.push({
          fileName: file.name,
          contentHash: computeContentFingerprint(text),
          parsed
        });
      }

      if (sessionIdRef.current !== activeSession) return;

      let workingRecords = (articlesRef.current || []).map(art => hydrateLegacyScreenedArticle(art));
      let currentBatches = ensureBaselinePubMedBatch(workingRecords, importBatchesRef.current);
      const acceptedBatches: SourceImportBatch[] = [];
      const newRisRecords: ReturnType<typeof hydrateLegacyScreenedArticle>[] = [];
      let skippedDuplicateFiles = 0;
      const detectedSourceLabels = new Set<string>();

      for (const item of parsedPayloads) {
        const batch: SourceImportBatch = {
          batchId: `ris:${item.parsed.detectedSource}:${item.contentHash}`,
          source: item.parsed.detectedSource,
          fileName: item.fileName,
          contentHash: item.contentHash,
          importedAt: Date.now(),
          rawRecordCount: item.parsed.rawRecordCount,
          registryRecordCount: item.parsed.registryRecordCount,
          rawBySource: item.parsed.rawBySource
        };
        const initialBatchMerge = mergeImportBatchIdempotent(currentBatches, batch);
        if (initialBatchMerge.wasDuplicateBatch) {
          skippedDuplicateFiles += 1;
          continue;
        }
        const itemPreview = deduplicateAndMergeCorpus(
          workingRecords,
          item.parsed.records,
          currentBatches
        );
        const batchMerge = mergeImportBatchIdempotent(currentBatches, batch, {
          isFullyOverlappingReimport: itemPreview.isFullyOverlappingReimport
        });
        if (batchMerge.wasDuplicateBatch) {
          skippedDuplicateFiles += 1;
          continue;
        }
        currentBatches = batchMerge.batches;
        workingRecords = itemPreview.records;
        acceptedBatches.push(batch);
        newRisRecords.push(...item.parsed.records);
        const activeBatchSources = (
          Object.entries(item.parsed.rawBySource) as Array<[BibliographicSource, number | undefined]>
        ).filter(([, count]) => typeof count === 'number' && count > 0);
        if (activeBatchSources.length > 0) {
          for (const [src] of activeBatchSources) {
            detectedSourceLabels.add(getSourceDisplayBadge(src, t.step3));
          }
        } else {
          detectedSourceLabels.add(getSourceDisplayBadge(item.parsed.detectedSource, t.step3));
        }
      }

      if (acceptedBatches.length > 0 && newRisRecords.length > 0) {
        const latestExisting = (articlesRef.current || []).map(art => hydrateLegacyScreenedArticle(art));
        const previewMerge = deduplicateAndMergeCorpus(latestExisting, newRisRecords, currentBatches);

        importBatchesRef.current = currentBatches;
        setImportBatches(currentBatches);
        setDeduplicationStats(previewMerge.stats);
        setArticles(prev => {
          const prevCanonical = (prev || []).map(art => hydrateLegacyScreenedArticle(art));
          return deduplicateAndMergeCorpus(prevCanonical, newRisRecords, currentBatches).records;
        });
        setCurrentPage(1);
        setFeedbackBanner({
          kind: 'success',
          text: t.step3.multiBaseImportSuccess
            .replace('{added}', String(previewMerge.addedRecordsCount))
            .replace('{merged}', String(previewMerge.mergedDuplicatesCount))
            .replace('{source}', Array.from(detectedSourceLabels).join(', '))
        });
      } else if (skippedDuplicateFiles > 0) {
        setFeedbackBanner({
          kind: 'info',
          text: t.step3.multiBaseImportDuplicate
        });
      }
    } catch (err: unknown) {
      if (sessionIdRef.current === activeSession) {
        setFeedbackBanner({ kind: 'error', text: mapErrorToUserMessage(err) });
      }
    } finally {
      setIsImportingRis(false);
      e.target.value = '';
    }
  };

  const runScreeningOnTargetSlice = async (targetSlice: readonly ScreenedArticle[]) => {
    if (
      screeningBusyRef.current ||
      isScreening ||
      isLoadingCorpus ||
      isImportingRis ||
      targetSlice.length === 0
    ) {
      return;
    }

    screeningBusyRef.current = true;
    const activeSession = sessionIdRef.current;
    setConfirmAllScreening(false);
    setIsScreening(true);
    setFeedbackBanner(null);
    cancelScreeningRef.current = false;

    const controller = new AbortController();
    screeningAbortRef.current = controller;

    const effectiveBounds = resolveEffectiveDateBounds(settings?.dateRange, settings?.filters);
    const rawExplicitDateRange = settings?.dateRange?.enabled
      ? [
          settings.dateRange.startDate || (settings.dateRange.startYear ? String(settings.dateRange.startYear) : ''),
          settings.dateRange.endDate || (settings.dateRange.endYear ? String(settings.dateRange.endYear) : '')
        ]
          .filter(Boolean)
          .join(' – ')
      : effectiveBounds.enabled
        ? `${effectiveBounds.pubmedStart} – ${effectiveBounds.pubmedEnd}`
        : '';
    const formattedDateRange = normalizeScreeningDateRange(rawExplicitDateRange) || undefined;
    const step2ScopeSummary = buildStep2ScopeSummary(mappedBlocks);
    const qualifications = buildStep2QualificationsList(settings, mappedBlocks);
    const activeNotAxis = mappedBlocks
      ? mappedBlocks.some(block => block.picoType === 'NOT' && isMappedBlockActive(block))
      : settings?.activePico?.not;

    const screeningContext: ScreeningContext = {
      ...(settings?.approach ? { approach: settings.approach } : {}),
      ...(rawClinicalQuestion.trim() ? { rawClinicalQuestion: rawClinicalQuestion.trim() } : {}),
      ...(settings?.filters && settings.filters.length > 0 ? { activeFilters: settings.filters } : {}),
      ...(formattedDateRange ? { dateRange: formattedDateRange } : {}),
      ...(settings?.activePico
        ? {
            activePico: {
              p: settings.activePico.p,
              i: settings.activePico.i,
              c: settings.activePico.c,
              o: settings.activePico.o
            }
          }
        : {}),
      ...(step2ScopeSummary.length > 0 ? { step2ScopeSummary } : {}),
      ...(qualifications.length > 0 ? { qualifications } : {}),
      ...(activeNotAxis !== undefined ? { activeNotAxis } : {})
    };

    try {
      const report = await runAgentScreeningDeep(
        targetSlice,
        pico,
        (current, total, message) => {
          if (sessionIdRef.current === activeSession && !controller.signal.aborted) {
            setScreeningProgress({ current, total, message });
          }
        },
        screenedBatch => {
          if (sessionIdRef.current !== activeSession || controller.signal.aborted) return;
          setArticles(prev => mergeScreenedArticlesBatch(prev, screenedBatch));
        },
        () => cancelScreeningRef.current || sessionIdRef.current !== activeSession,
        controller.signal,
        screeningContext
      );
      if (sessionIdRef.current === activeSession) {
        if (report.failedPendingCount && report.failedPendingCount > 0) {
          setFailedScreeningKeys(
            report.failedRecordKeys && report.failedRecordKeys.length > 0
              ? [...report.failedRecordKeys]
              : []
          );
          setFeedbackBanner({
            kind: 'error',
            text: `${report.lastErrorMessage || t.step3.screeningBatchErrorFallback} (${t.step3.screeningBatchPartialPending.replace('{n}', String(report.failedPendingCount))})`
          });
        } else {
          setFailedScreeningKeys([]);
        }
      }
    } catch (err: unknown) {
      if (sessionIdRef.current === activeSession && !(err instanceof DOMException && err.name === 'AbortError')) {
        const attemptedKeys = targetSlice
          .map(art => getArticleKey(art))
          .filter(Boolean);
        setFailedScreeningKeys(attemptedKeys);
        setFeedbackBanner({ kind: 'error', text: mapErrorToUserMessage(err) });
      }
    } finally {
      screeningBusyRef.current = false;
      if (screeningAbortRef.current === controller) {
        screeningAbortRef.current = null;
      }
      if (sessionIdRef.current === activeSession) {
        setIsScreening(false);
        setScreeningProgress(null);
      }
    }
  };

  // Lancement du pré-dépouillement IA par lots (tranche de 50 en attente ou totalité après confirmation)
  const handleRunBatchScreening = async (limit?: number) => {
    if (isScreening || isLoadingCorpus || isImportingRis || articles.length === 0) return;
    const pendingSlice = selectPendingArticlesBatch(articles, limit);
    if (pendingSlice.length === 0) return;
    await runScreeningOnTargetSlice(pendingSlice);
  };

  // Relance ciblée uniquement sur les notices ayant échoué lors du dernier lot
  const handleRetryFailedScreening = async () => {
    if (isScreening || isLoadingCorpus || isImportingRis || failedScreeningKeys.length === 0) return;
    const failedSet = new Set(failedScreeningKeys);
    const retrySlice = articles.filter(
      art => art.status === 'pending' && failedSet.has(getArticleKey(art))
    );
    if (retrySlice.length === 0) {
      setFailedScreeningKeys([]);
      return;
    }
    await runScreeningOnTargetSlice(retrySlice);
  };

  const handleStopScreening = () => {
    cancelScreeningRef.current = true;
    screeningAbortRef.current?.abort();
  };

  // Export Rayyan (.ris ou .csv)
  const handleDownloadRayyan = (format: 'ris' | 'csv') => {
    const content = format === 'ris'
      ? exportToRayyanRis(articles, includeAiNotesInRayyan)
      : exportToRayyanCsv(articles, includeAiNotesInRayyan);
    const mime = format === 'ris' ? 'application/x-research-info-systems;charset=utf-8' : 'text/csv;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meshcraft_rayyan_export.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Import décisions Rayyan (.ris ou .csv)
  const handleImportRayyanFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || isImportingRis || isLoadingCorpus) {
      e.target.value = '';
      return;
    }
    const sizeCheck = validateImportFileSize(file);
    if (!sizeCheck.ok) {
      setFeedbackBanner({
        kind: 'error',
        text: t.step3.importFileTooLargeError
          .replace('{file}', sizeCheck.fileName)
          .replace('{size}', sizeCheck.actualSizeMb)
          .replace('{max}', String(sizeCheck.maxSizeMb))
      });
      e.target.value = '';
      return;
    }
    const activeSession = sessionIdRef.current;
    try {
      const text = await file.text();
      if (sessionIdRef.current !== activeSession) return;
      const decisions = parseRayyanImport(text);
      if (decisions.size === 0) {
        setFeedbackBanner({ kind: 'error', text: t.step3.rayyanImportEmpty });
      } else {
        setArticles(prev => applyRayyanDecisions(prev, decisions));
        setFeedbackBanner({
          kind: 'success',
          text: t.step3.rayyanImportSuccess.replace('{n}', String(decisions.size))
        });
      }
    } catch (err: unknown) {
      if (sessionIdRef.current === activeSession) {
        setFeedbackBanner({ kind: 'error', text: mapErrorToUserMessage(err) });
      }
    } finally {
      e.target.value = '';
    }
  };

  const handleRunBatchRob2 = async (limit?: number) => {
    if (robOrPdfBusyRef.current || isEvaluatingRob || isAnalyzingPdfs) return;
    const toEvaluate = selectUnassessedRobBatch(step4ScopedArticles, robEvaluations, limit);
    if (toEvaluate.length === 0) return;

    robOrPdfBusyRef.current = true;
    const activeSession = sessionIdRef.current;
    setConfirmAllRob(false);
    setIsEvaluatingRob(true);
    setFeedbackBanner(null);
    cancelRobRef.current = false;

    const controller = new AbortController();
    robAbortRef.current = controller;

    let totalEvaluated = 0;

    try {
      setRobProgress({ current: 0, total: toEvaluate.length });
      const outcome = await runRoB2BatchEvaluationIsolated(toEvaluate, {
        batchSize: 20,
        concurrency: 2,
        abortSignal: controller.signal,
        robContext: {
          ...(settings?.approach ? { approach: settings.approach } : {}),
          pico: {
            p: pico.p,
            i: pico.i,
            c: pico.c,
            o: pico.o
          }
        },
        onBatchComplete: (results) => {
          if (sessionIdRef.current !== activeSession || controller.signal.aborted) {
            return;
          }
          totalEvaluated += results.size;
          setRobEvaluations(prev => {
            const next = { ...prev };
            for (const [entryKey, r] of results.entries()) {
              const targetKey = r.recordId || entryKey;
              const existing = next[targetKey] ?? (r.pmid ? next[r.pmid] : undefined);
              next[targetKey] = mergeRobEvaluationWithPrecedence(existing, r);
            }
            return next;
          });
        },
        onProgress: (current, total) => {
          if (sessionIdRef.current === activeSession && !controller.signal.aborted) {
            setRobProgress({ current, total });
          }
        }
      });

      if (sessionIdRef.current !== activeSession) return;
      if (outcome.aborted || cancelRobRef.current || controller.signal.aborted) {
        setFeedbackBanner({
          kind: 'info',
          text: t.step4.robStoppedFeedback.replace('{n}', String(totalEvaluated))
        });
      } else if (outcome.failedBatches > 0 && totalEvaluated > 0) {
        setFeedbackBanner({
          kind: 'info',
          text: t.step4.robPartialFeedback
            .replace('{n}', String(totalEvaluated))
            .replace('{failed}', String(outcome.failedBatches))
        });
      } else if (totalEvaluated > 0) {
        setFeedbackBanner({
          kind: 'success',
          text: t.step4.robDoneFeedback.replace('{n}', String(totalEvaluated))
        });
      } else if (outcome.failedBatches > 0) {
        setFeedbackBanner({
          kind: 'error',
          text: t.step4.robFailedFeedback
        });
      }
    } catch (err: unknown) {
      if (sessionIdRef.current !== activeSession) return;
      if (err instanceof DOMException && err.name === 'AbortError') {
        setFeedbackBanner({
          kind: 'info',
          text: t.step4.robStoppedFeedback.replace('{n}', String(totalEvaluated))
        });
      } else {
        setFeedbackBanner({ kind: 'error', text: mapErrorToUserMessage(err) });
      }
    } finally {
      robOrPdfBusyRef.current = false;
      if (robAbortRef.current === controller) {
        robAbortRef.current = null;
      }
      if (sessionIdRef.current === activeSession) {
        setIsEvaluatingRob(false);
        setRobProgress(null);
      }
    }
  };

  const handleStopRob = () => {
    cancelRobRef.current = true;
    robAbortRef.current?.abort();
  };

  const handleCycleRobDomain = (art: ScreenedArticle, domainKey: 'd1' | 'd2' | 'd3' | 'd4' | 'd5') => {
    const effectiveDesign = resolveEffectiveRobDesign(art, robEvaluations);
    if (
      effectiveDesign === 'other' ||
      effectiveDesign === 'trial_registry' ||
      effectiveDesign === 'review'
    ) {
      return;
    }

    const artKey = getArticleKey(art);
    const existing = robEvaluations[artKey] || (art.pmid ? robEvaluations[art.pmid] : undefined) || {
      recordId: artKey,
      pmid: art.pmid?.trim() || '',
      d1: 'moderate' as const,
      d2: 'moderate' as const,
      d3: 'moderate' as const,
      d4: 'moderate' as const,
      d5: 'moderate' as const,
      overall: 'moderate' as const,
      studyDesign: effectiveDesign,
      justification: t.step4.robManualJustification,
      evaluatedBy: t.step4.robManualEvaluator
    };

    const order: ReadonlyArray<'low' | 'moderate' | 'high'> = ['low', 'moderate', 'high'];
    const currentVal = existing[domainKey];
    const currentIdx = currentVal === 'na' ? -1 : order.indexOf(currentVal);
    const nextVal = order[(currentIdx + 1) % order.length];
    const preservedSourceType =
      existing.sourceType === 'fulltext_pdf' || existing.sourceType === 'fulltext_pmc'
        ? existing.sourceType
        : 'manual';
    const updated: Rob2ArticleEvaluation = {
      ...existing,
      recordId: artKey,
      sourceType: preservedSourceType,
      [domainKey]: nextVal,
      evaluatedBy: t.step4.robManualEvaluator
    };
    updated.overall = computeCochraneOverallRating(updated.d1, updated.d2, updated.d3, updated.d4, updated.d5);

    setRobEvaluations(prev => ({
      ...prev,
      [artKey]: updated
    }));
  };

  // Ingestion locale de 1 ou plusieurs fichiers PDF (0 token, jamais persisté sur serveur)
  const handlePdfFilesSelected = async (
    files: FileList | readonly File[],
    targetRecordId?: string
  ) => {
    const fileArr = Array.from(files || []);
    if (fileArr.length === 0 || isExtractingPdfs || isAnalyzingPdfs) return;

    const activeSession = sessionIdRef.current;
    setIsExtractingPdfs(true);
    setFeedbackBanner(null);

    try {
      const nextEntries: PdfQueueEntry[] = [];
      for (let idx = 0; idx < fileArr.length; idx++) {
        const file = fileArr[idx];
        const queueId = `pdf:${Date.now()}:${idx}:${file.name}`;
        try {
          const extracted = await extractPdfDocumentFromFile(file);
          if (sessionIdRef.current !== activeSession) return;

          if (targetRecordId) {
            nextEntries.push({
              queueId,
              fileName: file.name,
              status: 'matched',
              matchMethod: 'manual',
              confidence: 1,
              matchedRecordId: targetRecordId,
              preparedText: extracted.preparedText,
              pdfMeta: extracted.pdfMeta
            });
          } else {
            const match = matchPdfToIncludedArticle(
              extracted.pages,
              file.name,
              step4ScopedArticles
            );
            nextEntries.push({
              queueId,
              fileName: file.name,
              status: match.matchedRecordId ? 'matched' : 'unmatched',
              matchMethod: match.matchMethod,
              confidence: match.confidence,
              matchedRecordId: match.matchedRecordId,
              preparedText: extracted.preparedText,
              pdfMeta: extracted.pdfMeta,
              ...(match.detectedDoi ? { detectedDoi: match.detectedDoi } : {}),
              ...(match.detectedPmid ? { detectedPmid: match.detectedPmid } : {})
            });
          }
        } catch (err: unknown) {
          if (sessionIdRef.current !== activeSession) return;
          nextEntries.push({
            queueId,
            fileName: file.name,
            status: 'rejected',
            matchedRecordId: null,
            errorMessage: err instanceof Error ? err.message : mapErrorToUserMessage(err)
          });
        }
      }

      if (sessionIdRef.current === activeSession && nextEntries.length > 0) {
        setPdfQueue(prev => mergePdfQueueEntries(prev, nextEntries));
      }
    } finally {
      if (sessionIdRef.current === activeSession) {
        setIsExtractingPdfs(false);
      }
    }
  };

  const handleReassignPdfQueueEntry = (queueId: string, recordId: string | null) => {
    setPdfQueue(prev =>
      prev.map(entry => {
        if (entry.queueId !== queueId || entry.status === 'rejected') return entry;
        return {
          ...entry,
          status: recordId ? 'matched' : 'unmatched',
          matchMethod: recordId ? 'manual' : 'unmatched',
          confidence: recordId ? 1 : 0,
          matchedRecordId: recordId
        };
      })
    );
  };

  const handleRemovePdfQueueEntry = (queueId: string) => {
    setPdfQueue(prev => prev.filter(entry => entry.queueId !== queueId));
  };

  const handleClearPdfQueue = () => {
    setPdfQueue([]);
  };

  const handleAnalyzeMatchedPdfs = async (options?: { readonly forceReanalyze?: boolean }) => {
    if (robOrPdfBusyRef.current || isAnalyzingPdfs || isExtractingPdfs || isEvaluatingRob) return;
    const articleById = new Map<string, ScreenedArticle>();
    for (const art of step4ScopedArticles) {
      articleById.set(getArticleKey(art), art);
    }

    const batchItems = pdfQueue
      .filter(
        entry =>
          entry.status === 'matched' &&
          entry.matchedRecordId &&
          entry.preparedText &&
          entry.pdfMeta &&
          articleById.has(entry.matchedRecordId)
      )
      .map(entry => {
        const recordId = entry.matchedRecordId as string;
        const article = articleById.get(recordId)!;
        const existingEvaluation =
          robEvaluations[recordId] ?? (article.pmid ? robEvaluations[article.pmid] : undefined);
        return {
          queueId: entry.queueId,
          item: {
            article,
            preparedPdfText: entry.preparedText!,
            pdfMeta: entry.pdfMeta!,
            existingEvaluation
          }
        };
      });

    if (batchItems.length === 0) return;

    robOrPdfBusyRef.current = true;
    const activeSession = sessionIdRef.current;
    setIsAnalyzingPdfs(true);
    setFeedbackBanner(null);
    const controller = new AbortController();
    pdfAbortRef.current = controller;
    setPdfAnalysisProgress({
      current: 0,
      total: batchItems.length,
      currentTitle: batchItems[0].item.article.title
    });

    const completedRecordIds = new Set<string>();
    try {
      const result = await runFullTextPdfAnalysisBatch(
        batchItems.map(b => b.item),
        {
          concurrency: 2,
          abortSignal: controller.signal,
          forceReanalyze: Boolean(options?.forceReanalyze),
          robContext: {
            ...(settings?.approach ? { approach: settings.approach } : {}),
            pico: {
              p: pico.p,
              i: pico.i,
              c: pico.c,
              o: pico.o
            }
          },
          onStudyComplete: (outcome) => {
            if (sessionIdRef.current !== activeSession || controller.signal.aborted) return;
            if (outcome.evaluation && !outcome.robError && !outcome.matrixError) {
              completedRecordIds.add(outcome.recordId);
            }
            if (outcome.evaluation) {
              const nextEval = outcome.evaluation;
              setRobEvaluations(prev => {
                const existing = prev[outcome.recordId];
                return {
                  ...prev,
                  [outcome.recordId]: mergeRobEvaluationWithPrecedence(existing, nextEval)
                };
              });
            }
          },
          onProgress: (current, total, currentTitle) => {
            if (sessionIdRef.current === activeSession && !controller.signal.aborted) {
              setPdfAnalysisProgress({ current, total, currentTitle });
            }
          }
        }
      );

      if (sessionIdRef.current !== activeSession) return;
      if (completedRecordIds.size > 0) {
        setPdfQueue(prev =>
          prev.filter(
            entry => !(entry.matchedRecordId && completedRecordIds.has(entry.matchedRecordId))
          )
        );
      }

      if (result.fatalError) {
        setFeedbackBanner({
          kind: 'error',
          text: result.fatalError
        });
      } else if (result.aborted || controller.signal.aborted) {
        setFeedbackBanner({
          kind: 'info',
          text: t.step4.pdfAnalysisStoppedFeedback.replace('{n}', String(completedRecordIds.size))
        });
      } else if (result.failedRobCount > 0 || result.failedMatrixCount > 0) {
        setFeedbackBanner({
          kind: 'info',
          text: t.step4.pdfAnalysisPartialFeedback
            .replace('{n}', String(result.completedCount))
            .replace('{robErr}', String(result.failedRobCount))
            .replace('{matErr}', String(result.failedMatrixCount))
        });
      } else {
        setFeedbackBanner({
          kind: 'success',
          text: t.step4.pdfAnalysisDoneFeedback.replace('{n}', String(result.completedCount))
        });
      }
    } catch (err: unknown) {
      if (sessionIdRef.current === activeSession && !(err instanceof DOMException && err.name === 'AbortError')) {
        setFeedbackBanner({ kind: 'error', text: mapErrorToUserMessage(err) });
      }
    } finally {
      robOrPdfBusyRef.current = false;
      if (pdfAbortRef.current === controller) {
        pdfAbortRef.current = null;
      }
      if (sessionIdRef.current === activeSession) {
        setIsAnalyzingPdfs(false);
        setPdfAnalysisProgress(null);
      }
    }
  };

  const handleAnalyzePmcOpenAccess = async (options?: { readonly forceReanalyze?: boolean }) => {
    if (
      robOrPdfBusyRef.current ||
      isAnalyzingPdfs ||
      isExtractingPdfs ||
      isEvaluatingRob ||
      step4ScopedArticles.length === 0
    ) {
      return;
    }

    robOrPdfBusyRef.current = true;
    const activeSession = sessionIdRef.current;
    const forceReanalyze = Boolean(options?.forceReanalyze);
    setIsAnalyzingPdfs(true);
    setFeedbackBanner(null);
    const controller = new AbortController();
    pdfAbortRef.current = controller;

    try {
      // 1. Enrichissement automatique des PMCIDs manquants (revues v4.0.0) via esummary.fcgi
      const pmidsMissingPmc = step4ScopedArticles
        .filter((art) => !art.identifiers?.pmcid && Boolean(art.pmid?.trim()))
        .map((art) => art.pmid.trim());

      let resolvedMap: Record<string, string> = {};
      if (pmidsMissingPmc.length > 0) {
        setPdfAnalysisProgress({
          current: 0,
          total: pmidsMissingPmc.length,
          currentTitle: t.step4.pmcResolvingIdsLabel
        });
        resolvedMap = await resolveMissingPmcIds(pmidsMissingPmc, controller.signal);
        if (sessionIdRef.current !== activeSession || controller.signal.aborted) return;

        if (Object.keys(resolvedMap).length > 0) {
          setArticles((prev) =>
            prev.map((art) => {
              const pmid = art.pmid?.trim();
              const foundPmc = pmid ? resolvedMap[pmid] : undefined;
              if (!foundPmc || art.identifiers?.pmcid) return art;
              return {
                ...art,
                identifiers: {
                  ...(art.identifiers ?? {}),
                  pmcid: foundPmc
                }
              };
            })
          );
        }
      }

      // 2. Sélection des études disposant d'un PMCID (skip si déjà fulltext_pdf sauf forceReanalyze)
      const pmcCandidates: Array<{ readonly article: ScreenedArticle; readonly pmcid: string }> = [];
      let skippedAlreadyPdfCount = 0;

      for (const art of step4ScopedArticles) {
        const pmid = art.pmid?.trim();
        const pmcid = art.identifiers?.pmcid ?? (pmid ? resolvedMap[pmid] : undefined);
        if (!pmcid) continue;
        const recordId = getArticleKey(art);
        const existingEval = robEvaluations[recordId] ?? (pmid ? robEvaluations[pmid] : undefined);
        if (!forceReanalyze && existingEval?.sourceType === 'fulltext_pdf') {
          skippedAlreadyPdfCount += 1;
          continue;
        }
        pmcCandidates.push({ article: art, pmcid });
      }

      if (pmcCandidates.length === 0) {
        setFeedbackBanner({
          kind: 'info',
          text:
            skippedAlreadyPdfCount > 0
              ? t.step4.pmcAllAlreadyPdfFeedback.replace('{n}', String(skippedAlreadyPdfCount))
              : t.step4.pmcNoneFoundFeedback
        });
        return;
      }

      // 3. Téléchargement & parsing JATS XML borné (concurrence max 2, cadencé 250 ms via enqueueNcbiSlot)
      const readyItems: FullTextPdfBatchItem[] = [];
      let unavailableCount = 0;
      let networkErrorCount = 0;
      let downloadedCount = 0;
      let nextDlIdx = 0;
      let fatalPmcReason: string | null = null;

      setPdfAnalysisProgress({
        current: 0,
        total: pmcCandidates.length,
        currentTitle: t.step4.pmcDownloadingLabel.replace('{pmcid}', pmcCandidates[0].pmcid)
      });

      const downloadWorker = async () => {
        while (nextDlIdx < pmcCandidates.length) {
          if (
            controller.signal.aborted ||
            sessionIdRef.current !== activeSession ||
            fatalPmcReason !== null
          ) {
            return;
          }
          const current = pmcCandidates[nextDlIdx++];
          const res = await fetchAndExtractPmcXml(current.pmcid, controller.signal);
          if (
            controller.signal.aborted ||
            sessionIdRef.current !== activeSession ||
            fatalPmcReason !== null
          ) {
            return;
          }

          if (res.status === 'fatal_auth' || res.status === 'missing_key') {
            fatalPmcReason = res.reason;
            controller.abort();
            return;
          }

          downloadedCount += 1;
          setPdfAnalysisProgress({
            current: downloadedCount,
            total: pmcCandidates.length,
            currentTitle: t.step4.pmcDownloadingLabel.replace('{pmcid}', current.pmcid)
          });

          if (res.status === 'ok') {
            const recordId = getArticleKey(current.article);
            const pmid = current.article.pmid?.trim();
            const existingEvaluation =
              robEvaluations[recordId] ?? (pmid ? robEvaluations[pmid] : undefined);
            readyItems.push({
              article: current.article,
              preparedPdfText: res.preparedText,
              pdfMeta: res.pdfMeta,
              existingEvaluation,
              sourceType: 'fulltext_pmc',
              sectionMap: res.sectionMap
            });
          } else if (res.status === 'pmc_unavailable') {
            unavailableCount += 1;
          } else {
            networkErrorCount += 1;
          }
        }
      };

      const dlWorkerCount = Math.min(PMC_DOWNLOAD_CONCURRENCY, pmcCandidates.length);
      await Promise.all(Array.from({ length: dlWorkerCount }, () => downloadWorker()));

      if (sessionIdRef.current !== activeSession) return;
      if (fatalPmcReason !== null) {
        setFeedbackBanner({
          kind: 'error',
          text: fatalPmcReason
        });
        return;
      }
      if (controller.signal.aborted) return;

      if (readyItems.length === 0) {
        setFeedbackBanner(
          buildPmcAnalysisOutcomeBanner({
            readyCount: 0,
            completedCount: 0,
            unavailableCount,
            networkErrorCount,
            labels: t.step4
          })
        );
        return;
      }

      // 4. Exécution IA (warm-up lot 0, sha256 dedup, reprise granulaire)
      setPdfAnalysisProgress({
        current: 0,
        total: readyItems.length,
        currentTitle: readyItems[0].article.title
      });

      const result = await runFullTextPdfAnalysisBatch(readyItems, {
        concurrency: 2,
        abortSignal: controller.signal,
        forceReanalyze,
        robContext: {
          ...(settings?.approach ? { approach: settings.approach } : {}),
          pico: {
            p: pico.p,
            i: pico.i,
            c: pico.c,
            o: pico.o
          }
        },
        onStudyComplete: (outcome) => {
          if (sessionIdRef.current !== activeSession || controller.signal.aborted) return;
          if (outcome.evaluation) {
            const nextEval = outcome.evaluation;
            setRobEvaluations((prev) => {
              const existing = prev[outcome.recordId];
              return {
                ...prev,
                [outcome.recordId]: mergeRobEvaluationWithPrecedence(existing, nextEval)
              };
            });
          }
        },
        onProgress: (current, total, currentTitle) => {
          if (sessionIdRef.current === activeSession && !controller.signal.aborted) {
            setPdfAnalysisProgress({ current, total, currentTitle });
          }
        }
      });

      if (sessionIdRef.current !== activeSession) return;
      if (result.fatalError) {
        setFeedbackBanner({
          kind: 'error',
          text: result.fatalError
        });
      } else {
        setFeedbackBanner(
          buildPmcAnalysisOutcomeBanner({
            readyCount: readyItems.length,
            completedCount: result.completedCount,
            unavailableCount,
            networkErrorCount,
            failedRobCount: result.failedRobCount,
            failedMatrixCount: result.failedMatrixCount,
            aborted: result.aborted || controller.signal.aborted,
            labels: t.step4
          })
        );
      }
    } catch (err: unknown) {
      if (sessionIdRef.current === activeSession && !(err instanceof DOMException && err.name === 'AbortError')) {
        setFeedbackBanner({ kind: 'error', text: mapErrorToUserMessage(err) });
      }
    } finally {
      robOrPdfBusyRef.current = false;
      if (pdfAbortRef.current === controller) {
        pdfAbortRef.current = null;
      }
      if (sessionIdRef.current === activeSession) {
        setIsAnalyzingPdfs(false);
        setPdfAnalysisProgress(null);
      }
    }
  };

  const handleStopPdfAnalysis = () => {
    pdfAbortRef.current?.abort();
  };

  const handleUpdateSignalingQuestion = (
    recordKey: string,
    questionId: string,
    nextAnswer: SignalingAnswer
  ) => {
    setRobEvaluations(prev => {
      const existing = resolveRobEvaluationByRecordKey(prev, recordKey);
      if (!existing) return prev;
      return {
        ...prev,
        [recordKey]: applySignalingQuestionUpdate(existing, questionId, nextAnswer)
      };
    });
  };

  const handleSetRobDomainOverride = (
    recordKey: string,
    domainKey: string,
    judgment: string,
    reason?: string
  ) => {
    setRobEvaluations(prev => {
      const existing = resolveRobEvaluationByRecordKey(prev, recordKey);
      if (!existing) return prev;
      return {
        ...prev,
        [recordKey]: applyRobDomainOverride(existing, domainKey, judgment, reason)
      };
    });
  };

  const handleClearRobDomainOverride = (recordKey: string, domainKey: string) => {
    setRobEvaluations(prev => {
      const existing = resolveRobEvaluationByRecordKey(prev, recordKey);
      if (!existing) return prev;
      return {
        ...prev,
        [recordKey]: clearRobDomainOverride(existing, domainKey)
      };
    });
  };

  const handleTogglePageAbstracts = () => {
    setExpandedAbstracts(prev => {
      const next = { ...prev };
      const targetState = !allPageAbstractsExpanded;
      for (const art of paginatedArticles) {
        next[getArticleKey(art)] = targetState;
      }
      return next;
    });
  };

  const handleCopyText = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedFlag(key);
    setTimeout(() => setCopiedFlag(null), 2000);
  };

  return {
    handleManualDecision,
    handleImportRisFiles,
    handleRunBatchScreening,
    handleRetryFailedScreening,
    handleStopScreening,
    handleDownloadRayyan,
    handleImportRayyanFile,
    handleRunBatchRob2,
    handleStopRob,
    handleCycleRobDomain,
    handlePdfFilesSelected,
    handleReassignPdfQueueEntry,
    handleRemovePdfQueueEntry,
    handleClearPdfQueue,
    handleAnalyzeMatchedPdfs,
    handleAnalyzePmcOpenAccess,
    handleStopPdfAnalysis,
    handleUpdateSignalingQuestion,
    handleSetRobDomainOverride,
    handleClearRobDomainOverride,
    handleTogglePageAbstracts,
    handleCopyText
  };
}
