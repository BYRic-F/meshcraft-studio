import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileUp,
  Info,
  Sparkles,
  Square
} from 'lucide-react';
import type { ScreenedArticle } from '../../services/agentScreener';
import {
  formatPrimaryIdentifierLabel,
  getArticleKey,
  normalizeDoi,
  normalizePmid,
  sanitizeExternalUrl
} from '../../services/studyRecordTypes';
import type {
  Rob2ArticleEvaluation,
  RobToolKind,
  RobinsIJudgment,
  SignalingAnswer,
  StudyDesignType
} from '../../services/localAiService';
import { exportRobvisCsv } from '../../services/rayyanAndMatrixService';
import {
  buildRobSummaryBarSvg,
  buildRobTrafficLightSvg,
  downloadSvgAsPng,
  downloadSvgFile
} from '../../services/step4VisualExports';
import { useTranslation } from '../../i18n';
import {
  type PdfAnalysisProgressState,
  type PdfQueueEntry,
  type RobProgressState,
  buildRobVisualItemsForTool,
  getOverallRobBadgeStyle,
  resolveEffectiveRobDesign,
  resolveEffectiveRobinsIJudgment
} from './prismaHelpers';
import {
  RobLevelBadge,
  Step4EmptyScopeState,
  Step4Pagination,
  Step4ScopeSelector
} from './Step4SynthesisViews';
import { Step4PdfDropzone } from './Step4PdfDropzone';
import { Step4RobSignalingDrawer } from './Step4RobSignalingDrawer';

export interface Step4Rob2TabProps {
  readonly step4ScopedArticles: readonly ScreenedArticle[];
  readonly eligibleRobArticles: readonly ScreenedArticle[];
  readonly unassessedRobArticles: readonly ScreenedArticle[];
  readonly assessedEligibleRobCount: number;
  readonly nextRobBatchSize: number;
  readonly paginatedRobArticles: readonly ScreenedArticle[];
  readonly safeRobPage: number;
  readonly robTotalPages: number;
  readonly robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>;
  readonly isEvaluatingRob: boolean;
  readonly confirmAllRob: boolean;
  readonly setConfirmAllRob: React.Dispatch<React.SetStateAction<boolean>>;
  readonly robProgress: RobProgressState | null;
  readonly step4IncludeMaybe: boolean;
  readonly includedOnlyCount: number;
  readonly includedAndMaybeCount: number;
  readonly onSelectScope: (includeMaybe: boolean) => void;
  readonly onPageChange: React.Dispatch<React.SetStateAction<number>>;
  readonly handleRunBatchRob2: (limit?: number) => Promise<void>;
  readonly handleStopRob: () => void;
  readonly handleCycleRobDomain: (
    art: ScreenedArticle,
    domainKey: 'd1' | 'd2' | 'd3' | 'd4' | 'd5'
  ) => void;
  readonly pdfQueue: readonly PdfQueueEntry[];
  readonly isExtractingPdfs: boolean;
  readonly isAnalyzingPdfs: boolean;
  readonly pdfAnalysisProgress: PdfAnalysisProgressState | null;
  readonly onPdfFilesSelected: (
    files: FileList | readonly File[],
    targetRecordId?: string
  ) => Promise<void>;
  readonly onReassignPdfQueueEntry: (queueId: string, recordId: string | null) => void;
  readonly onRemovePdfQueueEntry: (queueId: string) => void;
  readonly onClearPdfQueue: () => void;
  readonly onAnalyzeMatchedPdfs: (options?: { readonly forceReanalyze?: boolean }) => Promise<void>;
  readonly onAnalyzePmcOpenAccess?: (options?: { readonly forceReanalyze?: boolean }) => Promise<void>;
  readonly onStopPdfAnalysis: () => void;
  readonly onUpdateSignalingQuestion: (
    recordKey: string,
    questionId: string,
    nextAnswer: SignalingAnswer
  ) => void;
  readonly onSetRobDomainOverride: (
    recordKey: string,
    domainKey: string,
    judgment: string,
    reason?: string
  ) => void;
  readonly onClearRobDomainOverride: (recordKey: string, domainKey: string) => void;
  readonly onBackToStep3?: () => void;
}

function SvgBlobPreviewImage({ svg, alt }: { readonly svg: string; readonly alt: string }) {
  const blobUrl = useMemo(() => {
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    return URL.createObjectURL(blob);
  }, [svg]);

  useEffect(() => {
    return () => {
      URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  return (
    <img
      src={blobUrl}
      alt={alt}
      className="w-full h-auto rounded-lg border border-slate-200 bg-white"
    />
  );
}

function RobinsIBadge({ level }: { readonly level: RobinsIJudgment | 'unassessed' }) {
  const { t } = useTranslation();
  if (level === 'unassessed') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-50 text-slate-400 border border-slate-200 text-[11px] font-medium">
        <span>{t.step4.robLevelUnassessed}</span>
      </span>
    );
  }
  const tone =
    level === 'low'
      ? 'low'
      : level === 'moderate'
        ? 'moderate'
        : level === 'serious'
          ? 'high_or_serious'
          : level === 'critical'
            ? 'critical'
            : 'ni';
  const label =
    level === 'low'
      ? t.step4.robinsILevelLow
      : level === 'moderate'
        ? t.step4.robinsILevelModerate
        : level === 'serious'
          ? t.step4.robinsILevelSerious
          : level === 'critical'
            ? t.step4.robinsILevelCritical
            : t.step4.robinsILevelNi;
  const style = getOverallRobBadgeStyle(tone);

  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] ${style.pillClass}`}>
      {style.dotClass && <span className={`w-1.5 h-1.5 rounded-full ${style.dotClass}`} />}
      <span>{label}</span>
    </span>
  );
}

export function Step4Rob2Tab({
  step4ScopedArticles,
  eligibleRobArticles,
  unassessedRobArticles,
  assessedEligibleRobCount,
  nextRobBatchSize,
  paginatedRobArticles,
  safeRobPage,
  robTotalPages,
  robEvaluations,
  isEvaluatingRob,
  confirmAllRob,
  setConfirmAllRob,
  robProgress,
  step4IncludeMaybe,
  includedOnlyCount,
  includedAndMaybeCount,
  onSelectScope,
  onPageChange,
  handleRunBatchRob2,
  handleStopRob,
  handleCycleRobDomain,
  pdfQueue,
  isExtractingPdfs,
  isAnalyzingPdfs,
  pdfAnalysisProgress,
  onPdfFilesSelected,
  onReassignPdfQueueEntry,
  onRemovePdfQueueEntry,
  onClearPdfQueue,
  onAnalyzeMatchedPdfs,
  onAnalyzePmcOpenAccess,
  onStopPdfAnalysis,
  onUpdateSignalingQuestion,
  onSetRobDomainOverride,
  onClearRobDomainOverride,
  onBackToStep3
}: Step4Rob2TabProps) {
  const { locale, t } = useTranslation();
  const [selectedExportTool, setSelectedExportTool] = useState<RobToolKind>('rob2');
  const [fullTextOnlyExports, setFullTextOnlyExports] = useState<boolean>(false);
  const [showChartPreview, setShowChartPreview] = useState<boolean>(false);
  const [expandedDrawers, setExpandedDrawers] = useState<Record<string, boolean>>({});
  const rowPdfInputRef = useRef<HTMLInputElement>(null);
  const rowPdfTargetKeyRef = useRef<string | null>(null);

  const rob2VisualItems = useMemo(
    () =>
      buildRobVisualItemsForTool(step4ScopedArticles, robEvaluations, 'rob2', {
        fullTextOnly: fullTextOnlyExports
      }),
    [step4ScopedArticles, robEvaluations, fullTextOnlyExports]
  );
  const robinsIVisualItems = useMemo(
    () =>
      buildRobVisualItemsForTool(step4ScopedArticles, robEvaluations, 'robins_i', {
        fullTextOnly: fullTextOnlyExports
      }),
    [step4ScopedArticles, robEvaluations, fullTextOnlyExports]
  );
  const activeExportTool: RobToolKind =
    selectedExportTool === 'rob2'
      ? rob2VisualItems.length > 0
        ? 'rob2'
        : robinsIVisualItems.length > 0
          ? 'robins_i'
          : 'rob2'
      : robinsIVisualItems.length > 0
        ? 'robins_i'
        : rob2VisualItems.length > 0
          ? 'rob2'
          : 'robins_i';
  const activeVisualItems =
    activeExportTool === 'robins_i' ? robinsIVisualItems : rob2VisualItems;
  const hasAnyAssessedVisual = activeVisualItems.length > 0;
  const hasBothToolsAssessed = rob2VisualItems.length > 0 && robinsIVisualItems.length > 0;

  const trafficLightPreviewSvg = useMemo(
    () =>
      showChartPreview && hasAnyAssessedVisual
        ? buildRobTrafficLightSvg(activeVisualItems, activeExportTool, locale)
        : '',
    [showChartPreview, hasAnyAssessedVisual, activeVisualItems, activeExportTool, locale]
  );

  const summaryPreviewSvg = useMemo(
    () =>
      showChartPreview && hasAnyAssessedVisual
        ? buildRobSummaryBarSvg(activeVisualItems, activeExportTool, locale)
        : '',
    [showChartPreview, hasAnyAssessedVisual, activeVisualItems, activeExportTool, locale]
  );

  const { rctArticles, obsArticles, otherArticles } = useMemo(() => {
    const rcts: ScreenedArticle[] = [];
    const obs: ScreenedArticle[] = [];
    const others: ScreenedArticle[] = [];
    for (const art of paginatedRobArticles) {
      const design: StudyDesignType = resolveEffectiveRobDesign(art, robEvaluations);
      const artKey = getArticleKey(art);
      const rob = robEvaluations[artKey] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
      if (design === 'other' || design === 'trial_registry' || design === 'review' || rob?.overall === 'na') {
        others.push(art);
      } else if (rob?.tool === 'robins_i' || (rob?.tool !== 'rob2' && design === 'observational')) {
        obs.push(art);
      } else {
        rcts.push(art);
      }
    }
    return { rctArticles: rcts, obsArticles: obs, otherArticles: others };
  }, [paginatedRobArticles, robEvaluations]);

  const handleDownloadRobvisCsv = () => {
    const csv = exportRobvisCsv(step4ScopedArticles, robEvaluations, activeExportTool, {
      fullTextOnly: fullTextOnlyExports
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeExportTool === 'robins_i' ? 'robvis_robins_i.csv' : 'robvis_rob2.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const triggerRowPdfImport = (recordKey: string) => {
    rowPdfTargetKeyRef.current = recordKey;
    rowPdfInputRef.current?.click();
  };

  const renderStudyInfoCell = (
    art: ScreenedArticle,
    rob: Rob2ArticleEvaluation | undefined,
    designTag: string,
    isOtherFormat: boolean
  ) => {
    const artKey = getArticleKey(art);
    const idLabel = formatPrimaryIdentifierLabel(art);
    const doi = normalizeDoi(art.identifiers?.doi ?? art.doi);
    const pmid = normalizePmid(art.identifiers?.pmid ?? art.pmid);
    const doiUrl = doi ? sanitizeExternalUrl(`https://doi.org/${doi}`) : '';
    const pubmedUrl = pmid ? sanitizeExternalUrl(`https://pubmed.ncbi.nlm.nih.gov/${pmid}/`) : '';
    const isDrawerOpen = Boolean(expandedDrawers[artKey]);

    return (
      <td className="p-3 min-w-[260px] max-w-sm align-top">
        <div className="font-bold text-slate-900 line-clamp-2">{art.title}</div>
        <div className="flex flex-wrap items-center gap-1.5 mt-1">
          {sanitizeExternalUrl(art.url) ? (
            <a
              href={sanitizeExternalUrl(art.url)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 font-mono text-[10px] text-indigo-600 hover:underline"
            >
              <span>{idLabel}</span>
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          ) : (
            <span className="font-mono text-[10px] text-slate-600">{idLabel}</span>
          )}
          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">
            {designTag}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
              art.status === 'included'
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-800'
            }`}
          >
            {art.status === 'included' ? t.step4.statusIncludedShort : t.step4.statusMaybeShort}
          </span>
          {rob && !isOtherFormat && (
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                rob.sourceType === 'fulltext_pdf'
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                  : rob.sourceType === 'fulltext_pmc'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : rob.sourceType === 'manual'
                      ? 'bg-slate-100 text-slate-700 border-slate-200'
                      : 'bg-amber-50/80 text-amber-800 border-amber-200/80'
              }`}
            >
              {rob.sourceType === 'fulltext_pdf'
                ? t.step4.robSourceFulltextPdfBadge
                : rob.sourceType === 'fulltext_pmc'
                  ? t.step4.robSourceFulltextPmcBadge
                  : rob.sourceType === 'manual'
                    ? t.step4.robSourceManualBadge
                    : t.step4.robSourceAbstractBadge}
            </span>
          )}
          {rob?.pdfMeta?.imageOnlyTableCount && rob.pdfMeta.imageOnlyTableCount > 0 && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium border bg-amber-50 text-amber-800 border-amber-200">
              {t.step4.robImageTableWarnBadge.replace('{n}', String(rob.pdfMeta.imageOnlyTableCount))}
            </span>
          )}
        </div>

        {/* Actions compactes par ligne : liens texte libre (DOI/PubMed), import PDF unitaire & tiroir SQ */}
        <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
          {!isOtherFormat && (
            <button
              type="button"
              disabled={isExtractingPdfs || isAnalyzingPdfs}
              onClick={() => triggerRowPdfImport(artKey)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-indigo-200 bg-indigo-50/60 hover:bg-indigo-100/70 disabled:opacity-50 text-indigo-700 text-[10px] font-semibold cursor-pointer"
            >
              <FileUp className="w-2.5 h-2.5" />
              <span>{t.step4.robRowImportPdfBtn}</span>
            </button>
          )}
          {doiUrl && (
            <a
              href={doiUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-medium"
            >
              <span>{t.step4.robRowDoiLink}</span>
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          )}
          {pubmedUrl && (
            <a
              href={pubmedUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-medium"
            >
              <span>{t.step4.robRowPubMedLink}</span>
              <ExternalLink className="w-2.5 h-2.5" />
            </a>
          )}
          {rob && !isOtherFormat && (
            <button
              type="button"
              onClick={() =>
                setExpandedDrawers((prev) => ({ ...prev, [artKey]: !prev[artKey] }))
              }
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer"
            >
              {isDrawerOpen ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
              <span>{isDrawerOpen ? t.step4.robRowHideDetailsBtn : t.step4.robRowDetailsBtn}</span>
            </button>
          )}
        </div>

        {rob?.justification && !isOtherFormat && !isDrawerOpen && (
          <div className="mt-1 text-[11px] text-slate-500 italic">{rob.justification}</div>
        )}
      </td>
    );
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-5">
      <input
        ref={rowPdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        onChange={(e) => {
          const targetId = rowPdfTargetKeyRef.current;
          if (e.target.files && e.target.files.length > 0 && targetId) {
            void onPdfFilesSelected(e.target.files, targetId);
          }
          e.target.value = '';
          rowPdfTargetKeyRef.current = null;
        }}
        className="hidden"
      />

      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-sm font-bold text-slate-900">
            {t.step4.robTitle} ({step4ScopedArticles.length})
          </h2>
          <p className="text-xs text-slate-500 max-w-2xl">
            {t.step4.robSubtitle}
          </p>
        </div>

        <div className="flex flex-col sm:items-end gap-2">
          <Step4ScopeSelector
            step4IncludeMaybe={step4IncludeMaybe}
            includedOnlyCount={includedOnlyCount}
            includedAndMaybeCount={includedAndMaybeCount}
            onSelectScope={onSelectScope}
          />
          {eligibleRobArticles.length > 0 && (
            <span className="text-[11px] font-mono text-slate-500">
              {t.step4.robAssessedProgress
                .replace('{assessed}', String(assessedEligibleRobCount))
                .replace('{eligible}', String(eligibleRobArticles.length))}
            </span>
          )}
        </div>
      </div>

      {/* Bandeau méthodologique discret */}
      <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-start gap-2">
        <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
        <span>{t.step4.robDisclaimer}</span>
      </div>

      {step4ScopedArticles.length === 0 ? (
        <Step4EmptyScopeState onBackToStep3={onBackToStep3} />
      ) : (
        <>
          {/* Zone de dépôt multi-PDF locale (Mode 2 texte intégral) */}
          <Step4PdfDropzone
            scopedArticles={step4ScopedArticles}
            pdfQueue={pdfQueue}
            isExtractingPdfs={isExtractingPdfs}
            isAnalyzingPdfs={isAnalyzingPdfs}
            pdfAnalysisProgress={pdfAnalysisProgress}
            onFilesSelected={onPdfFilesSelected}
            onReassignQueueEntry={onReassignPdfQueueEntry}
            onRemoveQueueEntry={onRemovePdfQueueEntry}
            onClearQueue={onClearPdfQueue}
            onAnalyzeMatchedPdfs={onAnalyzeMatchedPdfs}
            onAnalyzePmcOpenAccess={onAnalyzePmcOpenAccess}
            onStopPdfAnalysis={onStopPdfAnalysis}
          />

          {/* Barre Mode 1 pré-repérage sur résumés + Exports RoB + Aperçu graphiques */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {!isEvaluatingRob ? (
                unassessedRobArticles.length > 0 ? (
                  <>
                    <button
                      type="button"
                      disabled={isAnalyzingPdfs}
                      onClick={() => void handleRunBatchRob2(20)}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>
                        {t.step4.robRunNext20Btn.replace('{n}', String(nextRobBatchSize))}
                      </span>
                    </button>

                    {unassessedRobArticles.length > 20 && (
                      <button
                        type="button"
                        disabled={isAnalyzingPdfs}
                        onClick={() => setConfirmAllRob((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
                      >
                        <span>
                          {t.step4.robRunAllBtn.replace('{n}', String(unassessedRobArticles.length))}
                        </span>
                      </button>
                    )}
                  </>
                ) : eligibleRobArticles.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>{t.step4.robAllAssessedBadge}</span>
                  </span>
                ) : null
              ) : (
                <button
                  type="button"
                  onClick={handleStopRob}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>{t.step4.robStopBtn}</span>
                </button>
              )}
            </div>

            {eligibleRobArticles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-slate-500 mr-0.5">
                  {t.step4.robExportSectionLabel}
                </span>
                {hasBothToolsAssessed && (
                  <div className="inline-flex rounded-lg bg-slate-100 p-0.5 gap-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSelectedExportTool('rob2')}
                      className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                        activeExportTool === 'rob2'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      RoB 2 ({rob2VisualItems.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedExportTool('robins_i')}
                      className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                        activeExportTool === 'robins_i'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      ROBINS-I ({robinsIVisualItems.length})
                    </button>
                  </div>
                )}

                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={fullTextOnlyExports}
                    onChange={(e) => setFullTextOnlyExports(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>{t.step4.robExportFullTextOnlyToggle}</span>
                </label>

                <button
                  type="button"
                  disabled={!hasAnyAssessedVisual}
                  onClick={() => setShowChartPreview((prev) => !prev)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-700 text-[11px] font-semibold cursor-pointer"
                >
                  {showChartPreview ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  <span>
                    {showChartPreview ? t.step4.robPreviewToggleHide : t.step4.robPreviewToggleShow}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!hasAnyAssessedVisual}
                  onClick={handleDownloadRobvisCsv}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-700 text-[11px] font-semibold cursor-pointer"
                >
                  <Download className="w-3 h-3 text-indigo-600" />
                  <span>{t.step4.robExportRobvisCsvBtn}</span>
                </button>

                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden text-[11px]">
                  <span className="px-2 py-1.5 bg-slate-50 text-slate-600 font-semibold border-r border-slate-200">
                    {t.step4.robExportTrafficLightLabel}
                  </span>
                  <button
                    type="button"
                    disabled={!hasAnyAssessedVisual}
                    onClick={() =>
                      downloadSvgFile(
                        buildRobTrafficLightSvg(activeVisualItems, activeExportTool, locale),
                        `rob_traffic_light_${activeExportTool}.svg`
                      )
                    }
                    className="px-2 py-1.5 hover:bg-slate-50 disabled:opacity-45 text-slate-700 font-semibold cursor-pointer border-r border-slate-200"
                  >
                    SVG
                  </button>
                  <button
                    type="button"
                    disabled={!hasAnyAssessedVisual}
                    onClick={() => {
                      void downloadSvgAsPng(
                        buildRobTrafficLightSvg(activeVisualItems, activeExportTool, locale),
                        `rob_traffic_light_${activeExportTool}_hd.png`,
                        3
                      );
                    }}
                    className="px-2 py-1.5 hover:bg-slate-50 disabled:opacity-45 text-indigo-700 font-semibold cursor-pointer"
                  >
                    PNG
                  </button>
                </div>

                <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white overflow-hidden text-[11px]">
                  <span className="px-2 py-1.5 bg-slate-50 text-slate-600 font-semibold border-r border-slate-200">
                    {t.step4.robExportSummaryLabel}
                  </span>
                  <button
                    type="button"
                    disabled={!hasAnyAssessedVisual}
                    onClick={() =>
                      downloadSvgFile(
                        buildRobSummaryBarSvg(activeVisualItems, activeExportTool, locale),
                        `rob_summary_${activeExportTool}.svg`
                      )
                    }
                    className="px-2 py-1.5 hover:bg-slate-50 disabled:opacity-45 text-slate-700 font-semibold cursor-pointer border-r border-slate-200"
                  >
                    SVG
                  </button>
                  <button
                    type="button"
                    disabled={!hasAnyAssessedVisual}
                    onClick={() => {
                      void downloadSvgAsPng(
                        buildRobSummaryBarSvg(activeVisualItems, activeExportTool, locale),
                        `rob_summary_${activeExportTool}_hd.png`,
                        3
                      );
                    }}
                    className="px-2 py-1.5 hover:bg-slate-50 disabled:opacity-45 text-indigo-700 font-semibold cursor-pointer"
                  >
                    PNG
                  </button>
                </div>
              </div>
            )}
          </div>

          {confirmAllRob && !isEvaluatingRob && unassessedRobArticles.length > 20 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
              <span className="font-medium">
                {t.step4.robConfirmAllTitle.replace('{n}', String(unassessedRobArticles.length))}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleRunBatchRob2()}
                  className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
                >
                  {t.step4.robConfirmApplyBtn.replace('{n}', String(unassessedRobArticles.length))}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAllRob(false)}
                  className="px-3 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer"
                >
                  {t.step4.robConfirmCancelBtn}
                </button>
              </div>
            </div>
          )}

          {isEvaluatingRob && robProgress && (
            <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-indigo-900">
                <span>
                  {t.step4.robProgressLabel
                    .replace('{current}', String(robProgress.current))
                    .replace('{total}', String(robProgress.total))}
                </span>
                <span className="font-mono">{robProgress.current} / {robProgress.total}</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-indigo-100 overflow-hidden">
                <div
                  className="h-full bg-indigo-600 transition-all duration-300"
                  style={{
                    width: `${Math.min(100, Math.round((robProgress.current / Math.max(1, robProgress.total)) * 100))}%`
                  }}
                />
              </div>
            </div>
          )}

          {/* Prévisualisation pliable des graphiques Traffic-Light & Summary Bar (via Blob URL sûr CSP) */}
          {showChartPreview && hasAnyAssessedVisual && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
              {trafficLightPreviewSvg && (
                <SvgBlobPreviewImage
                  svg={trafficLightPreviewSvg}
                  alt={t.step4.robExportTrafficLightLabel}
                />
              )}
              {summaryPreviewSvg && (
                <SvgBlobPreviewImage
                  svg={summaryPreviewSvg}
                  alt={t.step4.robExportSummaryLabel}
                />
              )}
            </div>
          )}

          {/* TABLEAU 1 : RoB 2 (Essais contrôlés randomisés — D1..D5 + Global) */}
          {rctArticles.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                {t.step4.robSectionRctTitle} ({rctArticles.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
                      <th className="p-3">{t.step4.robColStudy}</th>
                      <th className="p-3 text-center">{t.step4.robColD1}</th>
                      <th className="p-3 text-center">{t.step4.robColD2}</th>
                      <th className="p-3 text-center">{t.step4.robColD3}</th>
                      <th className="p-3 text-center">{t.step4.robColD4}</th>
                      <th className="p-3 text-center">{t.step4.robColD5}</th>
                      <th className="p-3 text-center">{t.step4.robColOverall}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {rctArticles.map((art) => {
                      const artKey = getArticleKey(art);
                      const rob = robEvaluations[artKey] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
                      const isDrawerOpen = Boolean(expandedDrawers[artKey] && rob);

                      const renderRob2Cell = (dKey: 'd1' | 'd2' | 'd3' | 'd4' | 'd5') => {
                        const val = rob?.[dKey];
                        const cls =
                          val === 'low'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : val === 'moderate'
                              ? 'bg-amber-50 text-amber-900 border-amber-200'
                              : val === 'high'
                                ? 'bg-rose-50 text-rose-800 border-rose-200'
                                : 'bg-slate-50 text-slate-500 border-slate-200';
                        const dotCls =
                          val === 'low'
                            ? 'bg-emerald-500'
                            : val === 'moderate'
                              ? 'bg-amber-500'
                              : val === 'high'
                                ? 'bg-rose-500'
                                : 'bg-slate-300';
                        const label =
                          val === 'low'
                            ? t.step4.robLevelLow
                            : val === 'moderate'
                              ? t.step4.robLevelModerate
                              : val === 'high'
                                ? t.step4.robLevelHigh
                                : t.step4.robLevelUnassessed;
                        return (
                          <button
                            type="button"
                            onClick={() => handleCycleRobDomain(art, dKey)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-semibold cursor-pointer ${cls}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${dotCls}`} />
                            <span>{label}</span>
                          </button>
                        );
                      };

                      return (
                        <React.Fragment key={artKey}>
                          <tr className="hover:bg-slate-50/70">
                            {renderStudyInfoCell(art, rob, t.step4.designRctTag, false)}
                            <td className="p-3 text-center">{renderRob2Cell('d1')}</td>
                            <td className="p-3 text-center">{renderRob2Cell('d2')}</td>
                            <td className="p-3 text-center">{renderRob2Cell('d3')}</td>
                            <td className="p-3 text-center">{renderRob2Cell('d4')}</td>
                            <td className="p-3 text-center">{renderRob2Cell('d5')}</td>
                            <td className="p-3 text-center">
                              <RobLevelBadge level={rob ? rob.overall : 'unassessed'} />
                            </td>
                          </tr>
                          {isDrawerOpen && rob && (
                            <tr>
                              <td colSpan={7} className="p-0">
                                <Step4RobSignalingDrawer
                                  recordKey={artKey}
                                  evaluation={rob}
                                  onUpdateSignalingQuestion={onUpdateSignalingQuestion}
                                  onSetDomainOverride={onSetRobDomainOverride}
                                  onClearDomainOverride={onClearRobDomainOverride}
                                />
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TABLEAU 2 : ROBINS-I (Études observationnelles / PECO — 7 domaines + Global) */}
          {obsArticles.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                {t.step4.robSectionObsTitle} ({obsArticles.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
                      <th className="p-3">{t.step4.robColStudy}</th>
                      <th className="p-2 text-center">{t.step4.robinsIColD1}</th>
                      <th className="p-2 text-center">{t.step4.robinsIColD2}</th>
                      <th className="p-2 text-center">{t.step4.robinsIColD3}</th>
                      <th className="p-2 text-center">{t.step4.robinsIColD4}</th>
                      <th className="p-2 text-center">{t.step4.robinsIColD5}</th>
                      <th className="p-2 text-center">{t.step4.robinsIColD6}</th>
                      <th className="p-2 text-center">{t.step4.robinsIColD7}</th>
                      <th className="p-2 text-center">{t.step4.robColOverall}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {obsArticles.map((art) => {
                      const artKey = getArticleKey(art);
                      const rob = robEvaluations[artKey] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
                      const isDrawerOpen = Boolean(expandedDrawers[artKey] && rob);

                      return (
                        <React.Fragment key={artKey}>
                          <tr className="hover:bg-slate-50/70">
                            {renderStudyInfoCell(art, rob, t.step4.designObsTag, false)}
                            {(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'overall'] as const).map((dKey) => (
                              <td key={dKey} className="p-2 text-center">
                                <RobinsIBadge level={resolveEffectiveRobinsIJudgment(rob, dKey)} />
                              </td>
                            ))}
                          </tr>
                          {isDrawerOpen && rob && (
                            <tr>
                              <td colSpan={9} className="p-0">
                                <Step4RobSignalingDrawer
                                  recordKey={artKey}
                                  evaluation={rob}
                                  onUpdateSignalingQuestion={onUpdateSignalingQuestion}
                                  onSetDomainOverride={onSetRobDomainOverride}
                                  onClearDomainOverride={onClearRobDomainOverride}
                                />
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TABLEAU 3 : Hors grille RoB (AMSTAR 2 / Registres / Autres · N/A) */}
          {otherArticles.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                {t.step4.robSectionOtherTitle} ({otherArticles.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <tbody className="divide-y divide-slate-200">
                    {otherArticles.map((art) => {
                      const artKey = getArticleKey(art);
                      const rob = robEvaluations[artKey] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
                      const design = resolveEffectiveRobDesign(art, robEvaluations);
                      const designTag =
                        design === 'trial_registry'
                          ? t.step4.designRegistryTag
                          : design === 'review'
                            ? t.step4.designReviewTag
                            : t.step4.designOtherTag;
                      const note =
                        design === 'trial_registry'
                          ? t.step4.robRegistryNaNote
                          : design === 'review'
                            ? t.step4.robReviewNaNote
                            : t.step4.robNaNote;

                      return (
                        <tr key={artKey} className="hover:bg-slate-50/70">
                          {renderStudyInfoCell(art, rob, designTag, true)}
                          <td className="p-3 text-[11px] text-slate-500 italic bg-slate-50/50">
                            {note}
                          </td>
                          <td className="p-3 text-center">
                            <RobLevelBadge level="na" />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <Step4Pagination
            page={safeRobPage}
            totalPages={robTotalPages}
            onPageChange={onPageChange}
          />
        </>
      )}
    </div>
  );
}
