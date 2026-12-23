import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Sparkles,
  ExternalLink,
  Square,
  Info
} from 'lucide-react';
import type { ScreenedArticle } from '../../services/agentScreener';
import {
  formatPrimaryIdentifierLabel,
  getArticleKey,
  sanitizeExternalUrl
} from '../../services/studyRecordTypes';
import type {
  Rob2ArticleEvaluation,
  RobToolKind,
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
  type RobProgressState,
  buildRobVisualItemsForTool,
  resolveEffectiveRobDesign
} from './prismaHelpers';
import {
  RobLevelBadge,
  Step4EmptyScopeState,
  Step4Pagination,
  Step4ScopeSelector
} from './Step4SynthesisViews';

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
  readonly onBackToStep3?: () => void;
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
  onBackToStep3
}: Step4Rob2TabProps) {
  const { locale, t } = useTranslation();
  const [selectedExportTool, setSelectedExportTool] = useState<RobToolKind>('rob2');

  const rob2VisualItems = useMemo(
    () => buildRobVisualItemsForTool(step4ScopedArticles, robEvaluations, 'rob2'),
    [step4ScopedArticles, robEvaluations]
  );
  const robinsIVisualItems = useMemo(
    () => buildRobVisualItemsForTool(step4ScopedArticles, robEvaluations, 'robins_i'),
    [step4ScopedArticles, robEvaluations]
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

  const handleDownloadRobvisCsv = () => {
    const csv = exportRobvisCsv(step4ScopedArticles, robEvaluations, activeExportTool);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeExportTool === 'robins_i' ? 'robvis_robins_i.csv' : 'robvis_rob2.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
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
          {/* Barre de contrôle du pré-repérage IA borné par lots de 20 + Exports RoB */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {!isEvaluatingRob ? (
                unassessedRobArticles.length > 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleRunBatchRob2(20)}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>
                        {t.step4.robRunNext20Btn.replace('{n}', String(nextRobBatchSize))}
                      </span>
                    </button>

                    {unassessedRobArticles.length > 20 && (
                      <button
                        type="button"
                        onClick={() => setConfirmAllRob(prev => !prev)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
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
                {paginatedRobArticles.map(art => {
                  const artKey = getArticleKey(art);
                  const rob = robEvaluations[artKey] ?? (art.pmid ? robEvaluations[art.pmid] : undefined);
                  const design: StudyDesignType = resolveEffectiveRobDesign(art, robEvaluations);
                  const isRegistry = design === 'trial_registry';
                  const isReview = design === 'review';
                  const isOtherFormat =
                    design === 'other' || isRegistry || isReview || rob?.overall === 'na';
                  const designTag = design === 'trial_registry'
                    ? t.step4.designRegistryTag
                    : design === 'rct'
                      ? t.step4.designRctTag
                      : design === 'review'
                        ? t.step4.designReviewTag
                        : design === 'observational'
                          ? t.step4.designObsTag
                          : t.step4.designOtherTag;
                  const idLabel = formatPrimaryIdentifierLabel(art);

                  const renderCell = (dKey: 'd1' | 'd2' | 'd3' | 'd4' | 'd5') => {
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
                    <tr key={artKey} className="hover:bg-slate-50/70">
                      <td className="p-3 max-w-xs">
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
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${art.status === 'included'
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
                                  : rob.sourceType === 'manual'
                                    ? 'bg-slate-100 text-slate-700 border-slate-200'
                                    : 'bg-amber-50/80 text-amber-800 border-amber-200/80'
                              }`}
                            >
                              {rob.sourceType === 'fulltext_pdf'
                                ? t.step4.robSourceFulltextPdfBadge
                                : rob.sourceType === 'manual'
                                  ? t.step4.robSourceManualBadge
                                  : t.step4.robSourceAbstractBadge}
                            </span>
                          )}
                        </div>
                        {rob?.justification && !isOtherFormat && (
                          <div className="mt-1 text-[11px] text-slate-500 italic">{rob.justification}</div>
                        )}
                      </td>

                      {isOtherFormat ? (
                        <td colSpan={5} className="p-3 text-center text-[11px] text-slate-500 italic bg-slate-50/50">
                          {isRegistry
                            ? t.step4.robRegistryNaNote
                            : isReview
                              ? t.step4.robReviewNaNote
                              : t.step4.robNaNote}
                        </td>
                      ) : (
                        <>
                          <td className="p-3 text-center">{renderCell('d1')}</td>
                          <td className="p-3 text-center">{renderCell('d2')}</td>
                          <td className="p-3 text-center">{renderCell('d3')}</td>
                          <td className="p-3 text-center">{renderCell('d4')}</td>
                          <td className="p-3 text-center">{renderCell('d5')}</td>
                        </>
                      )}

                      <td className="p-3 text-center">
                        <RobLevelBadge
                          level={isOtherFormat ? 'na' : (rob ? rob.overall : 'unassessed')}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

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
