import React from 'react';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  HelpCircle,
  Search,
  Sparkles,
  Download,
  Upload,
  Copy,
  Check,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  Square,
  RefreshCw,
  Info
} from 'lucide-react';
import type { ScreenedArticle } from '../../services/agentScreener';
import { MAX_PUBMED_IMPORT_LIMIT } from '../../services/pubmedApi';
import {
  type CorpusDeduplicationStats,
  type SourceImportBatch,
  formatPrimaryIdentifierLabel,
  getArticleKey,
  sanitizeExternalUrl
} from '../../services/studyRecordTypes';
import {
  PRISMA_EXCLUSION_CATEGORY_KEYS,
  PRISMA_EXCLUSION_LABELS_FR,
  resolvePrismaExclusionCategory,
  type PrismaExclusionCategory
} from '../../services/localAiService';
import { useTranslation } from '../../i18n';
import {
  type CorpusLoadProgressState,
  type FeedbackBannerState,
  type MaybeSubFilterValue,
  type PrismaDerivedMetrics,
  type ScreeningMetrics,
  type ScreeningProgressState,
  type SourceFilterValue,
  type StatusFilterValue,
  aggregateNonPubMedImportSourceBadges,
  extractDiscriminantPubTypePills,
  getAbstractStatusKind,
  getSourceDisplayBadge
} from './prismaHelpers';

export interface Step3ScreeningViewProps {
  readonly articles: readonly ScreenedArticle[];
  readonly importBatches: readonly SourceImportBatch[];
  readonly deduplicationStats: CorpusDeduplicationStats | undefined;
  readonly metrics: ScreeningMetrics;
  readonly derived: PrismaDerivedMetrics;
  readonly pubmedQuery: string;
  readonly prosperoId: string;
  readonly onProsperoIdChange?: (value: string) => void;
  readonly activeEngineLabel: string;
  readonly statusFilter: StatusFilterValue;
  readonly setStatusFilter: React.Dispatch<React.SetStateAction<StatusFilterValue>>;
  readonly maybeSubFilter: MaybeSubFilterValue;
  readonly setMaybeSubFilter: React.Dispatch<React.SetStateAction<MaybeSubFilterValue>>;
  readonly maybeSubFilterCounts: Readonly<Record<MaybeSubFilterValue, number>>;
  readonly activeFailedPendingCount: number;
  readonly sourceFilter: SourceFilterValue;
  readonly setSourceFilter: React.Dispatch<React.SetStateAction<SourceFilterValue>>;
  readonly searchQuery: string;
  readonly setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  readonly setCurrentPage: React.Dispatch<React.SetStateAction<number>>;
  readonly expandedAbstracts: Readonly<Record<string, boolean>>;
  readonly setExpandedAbstracts: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  readonly includeAiNotesInRayyan: boolean;
  readonly setIncludeAiNotesInRayyan: React.Dispatch<React.SetStateAction<boolean>>;
  readonly isLoadingCorpus: boolean;
  readonly isImportingRis: boolean;
  readonly loadProgress: CorpusLoadProgressState | null;
  readonly loadError: string | null;
  readonly setLoadRetryToken: React.Dispatch<React.SetStateAction<number>>;
  readonly isScreening: boolean;
  readonly confirmAllScreening: boolean;
  readonly setConfirmAllScreening: React.Dispatch<React.SetStateAction<boolean>>;
  readonly screeningProgress: ScreeningProgressState | null;
  readonly rayyanFileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly risImportInputRef: React.RefObject<HTMLInputElement | null>;
  readonly feedbackBanner: FeedbackBannerState | null;
  readonly setFeedbackBanner: React.Dispatch<React.SetStateAction<FeedbackBannerState | null>>;
  readonly copiedFlag: string | null;
  readonly hasMultiBaseOrRegistries: boolean;
  readonly paginatedArticles: readonly ScreenedArticle[];
  readonly totalPages: number;
  readonly safeCurrentPage: number;
  readonly allPageAbstractsExpanded: boolean;
  readonly nextBatchSize: number;
  readonly pubmedDirectUrlTooLong: boolean;
  readonly pubmedDirectUrl: string;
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
  readonly handleTogglePageAbstracts: () => void;
  readonly handleCopyText: (text: string, key: string) => void;
  readonly onBackToStep2?: () => void;
  readonly onGoToStep4?: () => void;
}

export function Step3ScreeningView({
  articles,
  importBatches,
  deduplicationStats,
  metrics,
  derived,
  pubmedQuery,
  prosperoId,
  onProsperoIdChange,
  activeEngineLabel,
  statusFilter,
  setStatusFilter,
  maybeSubFilter,
  setMaybeSubFilter,
  maybeSubFilterCounts,
  activeFailedPendingCount,
  sourceFilter,
  setSourceFilter,
  searchQuery,
  setSearchQuery,
  setCurrentPage,
  expandedAbstracts,
  setExpandedAbstracts,
  includeAiNotesInRayyan,
  setIncludeAiNotesInRayyan,
  isLoadingCorpus,
  isImportingRis,
  loadProgress,
  loadError,
  setLoadRetryToken,
  isScreening,
  confirmAllScreening,
  setConfirmAllScreening,
  screeningProgress,
  rayyanFileInputRef,
  risImportInputRef,
  feedbackBanner,
  setFeedbackBanner,
  copiedFlag,
  hasMultiBaseOrRegistries,
  paginatedArticles,
  totalPages,
  safeCurrentPage,
  allPageAbstractsExpanded,
  nextBatchSize,
  pubmedDirectUrlTooLong,
  pubmedDirectUrl,
  handleManualDecision,
  handleImportRisFiles,
  handleRunBatchScreening,
  handleRetryFailedScreening,
  handleStopScreening,
  handleDownloadRayyan,
  handleImportRayyanFile,
  handleTogglePageAbstracts,
  handleCopyText,
  onBackToStep2,
  onGoToStep4
}: Step3ScreeningViewProps) {
  const { locale, t } = useTranslation();
  const {
    totalCohort,
    pubmedIdentified,
    loadedPubmedCount,
    identifiedTotal,
    isPartialPreview,
    isPubmedPartial,
    loadedRawTotal,
    formattedDuplicatesRemovedLabel
  } = derived;

  const numLocale = locale === 'en' ? 'en-US' : 'fr-FR';
  const partialBannerText = t.step3.partialPreviewBanner
    .replace('{loaded}', (loadedPubmedCount || MAX_PUBMED_IMPORT_LIMIT).toLocaleString(numLocale))
    .replace('{total}', pubmedIdentified.toLocaleString(numLocale));
  const next50Label = t.step3.runAiNext50Btn.replace('{n}', String(nextBatchSize || 50));
  const allPendingLabel = t.step3.runAiAllPendingBtn.replace('{n}', String(metrics.totalPending));
  const confirmAllLabel = t.step3.confirmAllTitle.replace('{n}', String(metrics.totalPending));
  const risLabel = isPartialPreview
    ? `${t.step3.exportRayyanRisBtn} ${t.step3.partialSuffix}`
    : t.step3.exportRayyanRisBtn;
  const csvLabel = isPartialPreview
    ? `${t.step3.exportRayyanCsvBtn} ${t.step3.partialSuffix}`
    : t.step3.exportRayyanCsvBtn;

  return (
    <section className="space-y-5">
      {/* En-tête Étape 3 */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-1">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
              {t.step3.badge}
            </span>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
              {t.step3.title}
            </h1>
            <p className="text-xs text-slate-500 max-w-2xl">
              {t.step3.subtitle}
            </p>
          </div>

          {onProsperoIdChange && (
            <div className="w-full lg:w-72 shrink-0 p-3 rounded-xl bg-slate-50/80 border border-slate-200/80 space-y-1">
              <label className="text-[11px] font-semibold text-slate-700 block">
                {t.prospero.step3CrdLabel}
              </label>
              <input
                type="text"
                value={prosperoId}
                onChange={e => onProsperoIdChange(e.target.value)}
                placeholder={t.prospero.step3CrdPlaceholder}
                spellCheck={false}
                autoComplete="off"
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-indigo-600 focus:outline-none"
              />
              {prosperoId.trim().length > 0 && !/^CRD/i.test(prosperoId.trim()) && (
                <p className="text-[10px] text-amber-700 leading-snug">
                  {t.prospero.step3CrdFormatHint}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Barre d'actions scindée en 2 zones : Pré-dépouillement IA à gauche / Rayyan-Zotero à droite */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-1">
          {/* Zone Gauche : Pré-dépouillement IA maîtrisé + avancement X / Y triées */}
          <div className="lg:col-span-7 p-3.5 rounded-xl bg-slate-50/80 border border-slate-200/80 flex flex-col justify-between gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {t.step3.runAiScreeningBtn}
              </span>
              <span className="text-xs font-mono font-semibold text-slate-700">
                {metrics.totalScreened} / {articles.length} {t.step3.screenedProgressUnit}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!isScreening ? (
                <>
                  {metrics.totalPending === 0 && articles.length > 0 && !isLoadingCorpus && !isImportingRis ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>{t.step3.allScreenedBadge}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={isLoadingCorpus || isImportingRis || metrics.totalPending === 0}
                      onClick={() => void handleRunBatchScreening(50)}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold shadow-2xs cursor-pointer transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{next50Label}</span>
                    </button>
                  )}

                  {metrics.totalPending > 50 && (
                    <button
                      type="button"
                      disabled={isLoadingCorpus || isImportingRis}
                      onClick={() => setConfirmAllScreening(prev => !prev)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
                    >
                      <span>{allPendingLabel}</span>
                    </button>
                  )}

                  {activeFailedPendingCount > 0 && (
                    <button
                      type="button"
                      disabled={isLoadingCorpus || isImportingRis}
                      onClick={() => void handleRetryFailedScreening()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-800 text-xs font-semibold cursor-pointer transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>
                        {t.step3.retryFailedScreeningBtn.replace('{n}', String(activeFailedPendingCount))}
                      </span>
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleStopScreening}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>{t.step3.stopScreeningBtn}</span>
                </button>
              )}
            </div>

            {confirmAllScreening && !isScreening && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                <span className="font-medium">{confirmAllLabel}</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleRunBatchScreening()}
                    className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
                  >
                    {t.step3.confirmAllApplyBtn}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAllScreening(false)}
                    className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer"
                  >
                    {t.step3.confirmAllCancelBtn}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Zone Droite : Interopérabilité Rayyan / Zotero */}
          <div className="lg:col-span-5 p-3.5 rounded-xl bg-slate-50/80 border border-slate-200/80 flex flex-col justify-between gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {t.step3.rayyanGroupTitle}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isLoadingCorpus || articles.length === 0}
                onClick={() => handleDownloadRayyan('ris')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-indigo-600" />
                <span>{risLabel}</span>
              </button>

              <button
                type="button"
                disabled={isLoadingCorpus || articles.length === 0}
                onClick={() => handleDownloadRayyan('csv')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span>{csvLabel}</span>
              </button>

              <input
                ref={rayyanFileInputRef}
                type="file"
                accept=".ris,.csv,.txt"
                onChange={handleImportRayyanFile}
                className="hidden"
              />
              <button
                type="button"
                disabled={isLoadingCorpus || isImportingRis}
                onClick={() => rayyanFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 text-emerald-800 text-xs font-semibold cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-emerald-700" />
                <span>{t.step3.importRayyanBtn}</span>
              </button>
            </div>

            <label className="inline-flex items-center gap-2 cursor-pointer text-xs text-slate-600 font-medium">
              <input
                type="checkbox"
                checked={includeAiNotesInRayyan}
                onChange={e => setIncludeAiNotesInRayyan(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              <span>{t.step3.includeAiNotesLabel}</span>
            </label>
          </div>
        </div>

        {/* Barre d'import multi-bases (.ris Cochrane Reviews / CENTRAL / Embase) */}
        <div className="p-3.5 rounded-xl bg-indigo-50/40 border border-indigo-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-bold text-slate-900">
              {t.step3.multiBaseImportTitle}
            </div>
            <div className="text-[11px] text-slate-600">
              {t.step3.multiBaseImportHint}
            </div>
            {(deduplicationStats || importBatches.some(b => b.source !== 'pubmed')) && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="px-2 py-0.5 rounded bg-white border border-indigo-200 text-[11px] font-mono text-indigo-900">
                  {(isPubmedPartial ? t.step3.dedupSummaryPartialBanner : t.step3.dedupSummaryBanner)
                    .replace('{loaded}', loadedRawTotal.toLocaleString('fr-FR'))
                    .replace('{total}', identifiedTotal.toLocaleString('fr-FR'))
                    .replace('{dups}', formattedDuplicatesRemovedLabel)
                    .replace('{unique}', totalCohort.toLocaleString('fr-FR'))}
                </span>
                {aggregateNonPubMedImportSourceBadges(importBatches, deduplicationStats).map(item => (
                  <span
                    key={item.source}
                    title={
                      item.fileCount > 0
                        ? (item.fileCount === 1
                            ? t.step3.importedFilesSingular
                            : t.step3.importedFilesPlural
                          ).replace('{n}', String(item.fileCount))
                        : undefined
                    }
                    className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] text-slate-700"
                  >
                    {getSourceDisplayBadge(item.source, t.step3)} ({item.count})
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="shrink-0">
            <input
              ref={risImportInputRef}
              type="file"
              accept=".ris,.txt"
              multiple
              onChange={handleImportRisFiles}
              className="hidden"
            />
            <button
              type="button"
              disabled={isLoadingCorpus || isImportingRis || isScreening}
              onClick={() => risImportInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-300 bg-white hover:bg-indigo-50 disabled:opacity-50 text-indigo-700 text-xs font-semibold cursor-pointer transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{t.step3.multiBaseImportBtn}</span>
            </button>
          </div>
        </div>

        <p className="text-[11px] text-slate-500 pt-1 border-t border-slate-100">
          {t.step3.cochranePrecautionNote}
        </p>

        {/* Barre de chargement PubMed à la demande */}
        {isLoadingCorpus && loadProgress && (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
              <span className="inline-flex items-center gap-2">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                <span>
                  {t.step3.loadingCorpusLabel
                    .replace('{current}', loadProgress.current.toLocaleString(numLocale))
                    .replace('{total}', loadProgress.total.toLocaleString(numLocale))}
                </span>
              </span>
              <span className="font-mono">
                {Math.min(100, Math.round((loadProgress.current / Math.max(1, loadProgress.total)) * 100))}%
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all duration-300"
                style={{ width: `${Math.min(100, Math.round((loadProgress.current / Math.max(1, loadProgress.total)) * 100))}%` }}
              />
            </div>
          </div>
        )}

        {loadError && !isLoadingCorpus && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2">
            <span>{loadError}</span>
            <button
              type="button"
              onClick={() => setLoadRetryToken(prev => prev + 1)}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{t.step3.retryLoadBtn}</span>
            </button>
          </div>
        )}

        {/* Bandeau d'import partiel lorsque pubmedHits > 5 000 */}
        {(isPartialPreview || isPubmedPartial) && !isLoadingCorpus && (
          <div className="p-3.5 rounded-xl bg-amber-50/80 border border-amber-200 text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{partialBannerText}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!pubmedDirectUrlTooLong ? (
                <a
                  href={pubmedDirectUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold transition-colors"
                >
                  <span>{t.step3.openOnPubMedBtn}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              ) : (
                <span
                  title={t.step2.pubmedUrlTooLongWarning}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-100 border border-amber-300 text-amber-900 font-semibold"
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                  <span>{t.step2.pubmedUrlTooLongWarning}</span>
                </span>
              )}
              <button
                type="button"
                onClick={() => handleCopyText(pubmedQuery, 'partial-query')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer transition-colors"
              >
                {copiedFlag === 'partial-query' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedFlag === 'partial-query' ? t.step3.copiedLabel : t.step3.copyQueryBtn}</span>
              </button>
            </div>
          </div>
        )}

        {/* Barre de progression en direct pendant le dépouillement IA */}
        {screeningProgress && (
          <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-indigo-900">
              <span>{screeningProgress.message}</span>
              <span className="font-mono">{screeningProgress.current} / {screeningProgress.total}</span>
            </div>
            <div className="w-full h-2 rounded-full bg-indigo-100 overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all duration-300"
                style={{ width: `${Math.min(100, Math.round((screeningProgress.current / Math.max(1, screeningProgress.total)) * 100))}%` }}
              />
            </div>
          </div>
        )}

        {feedbackBanner && (
          <div
            className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${feedbackBanner.kind === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : feedbackBanner.kind === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-slate-100 border-slate-200 text-slate-800'
              }`}
          >
            <div className="flex items-center gap-2">
              {feedbackBanner.kind === 'error' ? (
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              ) : feedbackBanner.kind === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <Info className="w-4 h-4 text-slate-600 shrink-0" />
              )}
              <span>{feedbackBanner.text}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {feedbackBanner.kind === 'error' && activeFailedPendingCount > 0 && !isScreening && (
                <button
                  type="button"
                  onClick={() => void handleRetryFailedScreening()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>
                    {t.step3.retryFailedScreeningBtn.replace('{n}', String(activeFailedPendingCount))}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setFeedbackBanner(null)}
                className="font-bold opacity-70 hover:opacity-100 cursor-pointer shrink-0"
              >
                ✕
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Barre de filtres sémantiques (pastilles sobres) & Recherche & Déplier/Replier page */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `${t.step3.filterAll} (${articles.length})`, dotClass: null },
                { id: 'included', label: `${t.step3.filterIncluded} (${metrics.totalIncluded})`, dotClass: 'bg-emerald-500' },
                { id: 'maybe', label: `${t.step3.filterMaybe} (${metrics.totalMaybe})`, dotClass: 'bg-amber-500' },
                { id: 'excluded', label: `${t.step3.filterExcluded} (${metrics.totalExcluded})`, dotClass: 'bg-rose-500' },
                { id: 'pending', label: `${t.step3.filterPending} (${metrics.totalPending})`, dotClass: 'bg-slate-400' }
              ] as const
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setStatusFilter(tab.id);
                  if (tab.id !== 'maybe') {
                    setMaybeSubFilter('all');
                  }
                  setCurrentPage(1);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${statusFilter === tab.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
              >
                {tab.dotClass && <span className={`w-2 h-2 rounded-full ${tab.dotClass}`} />}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {paginatedArticles.length > 0 && (
              <button
                type="button"
                onClick={handleTogglePageAbstracts}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer shrink-0"
              >
                {allPageAbstractsExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                <span>
                  {allPageAbstractsExpanded
                    ? t.step3.collapsePageAbstractsBtn
                    : t.step3.expandPageAbstractsBtn}
                </span>
              </button>
            )}

            <div className="relative w-full sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder={t.step3.searchPlaceholder}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs text-slate-800 focus:bg-white focus:border-indigo-600 focus:outline-none"
              />
            </div>
          </div>
        </div>

        {statusFilter === 'maybe' && metrics.totalMaybe > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
            {(
              [
                { id: 'all', label: t.step3.maybeSubAll, count: maybeSubFilterCounts.all },
                { id: 'ai_uncertainty', label: t.step3.maybeSubAiUncertainty, count: maybeSubFilterCounts.ai_uncertainty },
                { id: 'protocols_registries', label: t.step3.maybeSubProtocolsRegistries, count: maybeSubFilterCounts.protocols_registries },
                { id: 'conference', label: t.step3.maybeSubConference, count: maybeSubFilterCounts.conference },
                { id: 'no_abstract', label: t.step3.maybeSubNoAbstract, count: maybeSubFilterCounts.no_abstract }
              ] as const
            ).map(sub => (
              <button
                key={sub.id}
                type="button"
                onClick={() => {
                  setMaybeSubFilter(sub.id);
                  setCurrentPage(1);
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border cursor-pointer transition-colors ${maybeSubFilter === sub.id
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-amber-50/60 text-amber-900 border-amber-200 hover:bg-amber-100/70'
                  }`}
              >
                {sub.label} ({sub.count})
              </button>
            ))}
          </div>
        )}

        {hasMultiBaseOrRegistries && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
            {(
              [
                { id: 'all', label: t.step3.sourceAllLabel },
                { id: 'pubmed', label: t.step3.sourcePubmedLabel },
                { id: 'embase', label: t.step3.sourceEmbaseLabel },
                { id: 'cochrane_reviews', label: t.step3.sourceCochraneReviewsLabel },
                { id: 'cochrane_central', label: t.step3.sourceCochraneCentralLabel },
                { id: 'trial_registry', label: t.step3.trialRegistryFilterLabel }
              ] as const
            ).map(sf => (
              <button
                key={sf.id}
                type="button"
                onClick={() => {
                  setSourceFilter(sf.id);
                  setCurrentPage(1);
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border cursor-pointer transition-colors ${sourceFilter === sf.id
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
              >
                {sf.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Liste paginée des cartes d'articles (25/page) */}
      <div className="space-y-3">
        {paginatedArticles.map(art => {
          const artKey = getArticleKey(art);
          const isExpanded = Boolean(expandedAbstracts[artKey]);
          const artSources = art.sources && art.sources.length > 0 ? art.sources : ['pubmed' as const];
          const idLabel = formatPrimaryIdentifierLabel(art);
          const abstractStatusKind = getAbstractStatusKind(art.abstract);
          const pubTypePills = extractDiscriminantPubTypePills(art.publicationTypes, 2);
          const evaluatorBadge =
            art.evaluatedBy === 'rayyan'
              ? t.step3.evaluatorRayyan
              : art.evaluatedBy === 'manual'
                ? t.step3.evaluatorManual
                : art.evaluatedBy === 'local_guardrail'
                  ? t.step3.evaluatorLocalGuardrail
                  : art.evaluatedBy === 'gemini'
                    ? 'Google Gemini'
                    : art.evaluatedBy === 'openai'
                      ? (art.evaluatedModel || 'OpenAI GPT')
                      : art.evaluatedBy === 'anthropic'
                        ? 'Anthropic Claude'
                        : activeEngineLabel;

          return (
            <div
              key={artKey}
              className={`bg-white rounded-xl border p-4 shadow-2xs transition-all space-y-3 ${art.status === 'included'
                ? 'border-l-4 border-l-emerald-500 border-slate-200'
                : art.status === 'maybe'
                  ? 'border-l-4 border-l-amber-500 border-slate-200'
                  : art.status === 'excluded'
                    ? 'border-l-4 border-l-rose-500 border-slate-200 opacity-85'
                    : 'border-slate-200'
                }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="space-y-1 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {art.status === 'included' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3" /> {t.step3.statusIncludedBadge}
                      </span>
                    )}
                    {art.status === 'maybe' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                        <HelpCircle className="w-3 h-3" /> {t.step3.statusMaybeBadge}
                      </span>
                    )}
                    {art.status === 'excluded' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                        <XCircle className="w-3 h-3" /> {t.step3.statusExcludedBadge}
                      </span>
                    )}
                    {art.status !== 'pending' && (
                      <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600">
                        {evaluatorBadge}
                      </span>
                    )}
                    {artSources.map(src => (
                      <span
                        key={src}
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200"
                      >
                        {getSourceDisplayBadge(src, t.step3)}
                      </span>
                    ))}
                    {art.recordKind === 'trial_registry' && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                        {t.step3.trialRegistryBadge}
                      </span>
                    )}
                    {pubTypePills.map(pill => (
                      <span
                        key={pill}
                        className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200"
                      >
                        {pill}
                      </span>
                    ))}
                    {abstractStatusKind === 'missing' && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 text-amber-800 border border-amber-200">
                        {t.step3.abstractMissingBadge}
                      </span>
                    )}
                    {abstractStatusKind === 'short' && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                        {t.step3.abstractShortBadge}
                      </span>
                    )}
                    {abstractStatusKind === 'truncated' && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200">
                        {t.step3.abstractTruncatedBadge}
                      </span>
                    )}
                    {sanitizeExternalUrl(art.url) ? (
                      <a
                        href={sanitizeExternalUrl(art.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-mono font-semibold text-indigo-600 hover:underline"
                      >
                        <span>{idLabel}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span className="text-xs font-mono font-semibold text-slate-600">
                        {idLabel}
                      </span>
                    )}
                    <span className="text-xs text-slate-500">
                      • {art.source} ({art.pubDate})
                    </span>
                  </div>

                  <h3 className="text-sm font-bold text-slate-900 leading-snug">
                    {art.title}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {art.authors || (art.recordKind === 'trial_registry' ? t.step3.trialRegistryAuthorsFallback : '')}
                  </p>
                </div>

                {/* 3 Boutons de décision rapide (Inclure / À vérifier / Exclure) */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleManualDecision(artKey, 'included')}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${art.status === 'included'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-white hover:bg-emerald-50 text-emerald-700 border-slate-200'
                      }`}
                  >
                    {t.step3.btnInclude}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleManualDecision(artKey, 'maybe')}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${art.status === 'maybe'
                      ? 'bg-amber-500 text-white border-amber-500'
                      : 'bg-white hover:bg-amber-50 text-amber-800 border-slate-200'
                      }`}
                  >
                    {t.step3.btnMaybe}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleManualDecision(artKey, 'excluded')}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${art.status === 'excluded'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-white hover:bg-rose-50 text-rose-700 border-slate-200'
                      }`}
                  >
                    {t.step3.btnExclude}
                  </button>
                </div>
              </div>

              {/* Justification clinique ou sélecteur de motif d'exclusion */}
              {art.status !== 'pending' && (() => {
                let excludedDisplaySnippet = '';
                if (art.status === 'excluded') {
                  let raw = (art.evidenceSnippet || '').trim();
                  const reason = (art.exclusionReason || '').trim();
                  const manualPrefix = t.step3.manualNoteExcludedPrefix.trim();
                  if (manualPrefix && raw.startsWith(manualPrefix)) {
                    const remainder = raw.slice(manualPrefix.length).trim();
                    if (!remainder || remainder === reason) {
                      raw = '';
                    }
                  }
                  if (reason && raw) {
                    if (raw.toLowerCase() === reason.toLowerCase()) {
                      raw = '';
                    } else {
                      for (const sep of [' — ', ' - ', ': ', ' : ']) {
                        if (raw.toLowerCase().startsWith(`${reason.toLowerCase()}${sep}`)) {
                          raw = raw.slice(reason.length + sep.length).trim();
                          break;
                        }
                      }
                    }
                  }
                  excludedDisplaySnippet = raw;
                }

                return (
                  <div
                    className={`p-2.5 rounded-lg text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                      art.status === 'included'
                        ? 'bg-emerald-50/70 text-emerald-900'
                        : art.status === 'maybe'
                          ? 'bg-amber-50/70 text-amber-900'
                          : 'bg-rose-50/70 text-rose-900'
                    }`}
                  >
                    <div>
                      <strong>
                        {art.status === 'excluded'
                          ? t.step3.exclusionReasonPrefix
                          : t.step3.clinicalNotePrefix}
                      </strong>
                      {art.status === 'excluded' ? (
                        excludedDisplaySnippet ? <span>{excludedDisplaySnippet}</span> : null
                      ) : (
                        <span>{art.evidenceSnippet}</span>
                      )}
                    </div>

                    {art.status === 'excluded' && (
                      <select
                        value={resolvePrismaExclusionCategory(undefined, art.exclusionReason)}
                        onChange={e => {
                          const cat = e.target.value as PrismaExclusionCategory;
                          handleManualDecision(artKey, 'excluded', PRISMA_EXCLUSION_LABELS_FR[cat]);
                        }}
                        className="rounded border border-rose-200 bg-white px-2 py-1 text-[11px] text-slate-800 shrink-0"
                      >
                        {PRISMA_EXCLUSION_CATEGORY_KEYS.map((catKey, idx) => (
                          <option key={catKey} value={catKey}>
                            {t.step3.exclusionReasons[idx] || PRISMA_EXCLUSION_LABELS_FR[catKey]}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              })()}

              {/* Résumé déroulable en texte pur structuré (whitespace-pre-line) */}
              <div>
                <button
                  type="button"
                  onClick={() => setExpandedAbstracts(prev => ({ ...prev, [artKey]: !prev[artKey] }))}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-indigo-600 cursor-pointer"
                >
                  {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  <span>{isExpanded ? t.step3.hideAbstract : t.step3.showAbstract}</span>
                </button>

                {isExpanded && (
                  <div className="mt-2 p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                    {art.abstract || t.step3.noAbstractFallback}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Pagination client (25 notices/page) */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between bg-white border border-slate-200 rounded-xl px-4 py-3 text-xs">
          <button
            type="button"
            disabled={safeCurrentPage <= 1}
            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-semibold cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>{t.step3.paginationPrev}</span>
          </button>

          <span className="font-mono font-semibold text-slate-700">
            {t.step3.paginationPageLabel} {safeCurrentPage} {t.step3.paginationOfLabel} {totalPages}
          </span>

          <button
            type="button"
            disabled={safeCurrentPage >= totalPages}
            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-semibold cursor-pointer"
          >
            <span>{t.step3.paginationNext}</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Navigation bas de page Étape 3 */}
      <div className="flex items-center justify-between pt-2">
        {onBackToStep2 ? (
          <button
            type="button"
            onClick={onBackToStep2}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t.step3.backToStep2}</span>
          </button>
        ) : <div />}

        {onGoToStep4 && (
          <button
            type="button"
            onClick={onGoToStep4}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-xs cursor-pointer"
          >
            <span>{t.step3.goToStep4}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        )}
      </div>
    </section>
  );
}
