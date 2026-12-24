import React from 'react';
import {
  Download,
  Copy,
  Check,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  Table
} from 'lucide-react';
import { sanitizeExternalUrl } from '../../services/studyRecordTypes';
import {
  type ReadingMatrixRow,
  exportExtendedReadingMatrixCsv,
  exportReadingMatrixCsv
} from '../../services/rayyanAndMatrixService';
import {
  buildPrisma2020FlowSvg,
  downloadSvgAsPng,
  downloadSvgFile
} from '../../services/step4VisualExports';
import { useTranslation } from '../../i18n';
import type {
  ExclusionReasonSummary,
  PrismaDerivedMetrics,
  ScreeningMetrics,
  Step4Tab
} from './prismaHelpers';

export interface RobLevelBadgeProps {
  readonly level: 'low' | 'moderate' | 'high' | 'unassessed' | 'na';
}

export function RobLevelBadge({ level }: RobLevelBadgeProps) {
  const { t } = useTranslation();
  if (level === 'low') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold text-[11px]">
        <span className="w-2 h-2 rounded-full bg-emerald-500" />
        <span>{t.step4.robLevelLow}</span>
      </span>
    );
  }
  if (level === 'moderate') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200 font-semibold text-[11px]">
        <span className="w-2 h-2 rounded-full bg-amber-500" />
        <span>{t.step4.robLevelModerate}</span>
      </span>
    );
  }
  if (level === 'high') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200 font-semibold text-[11px]">
        <span className="w-2 h-2 rounded-full bg-rose-500" />
        <span>{t.step4.robLevelHigh}</span>
      </span>
    );
  }
  if (level === 'na') {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-medium text-[11px]">
        <span className="w-2 h-2 rounded-full bg-slate-400" />
        <span>{t.step4.robLevelNa}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-50 text-slate-500 border border-slate-200 font-medium text-[11px]">
      <span className="w-2 h-2 rounded-full bg-slate-300" />
      <span>{t.step4.robLevelUnassessed}</span>
    </span>
  );
}

function MatrixRobBadge({ row }: { readonly row: ReadingMatrixRow }) {
  const { t } = useTranslation();

  if (row.riskOfBiasOverall === 'na' || row.riskOfBiasOverall === 'unassessed') {
    return <RobLevelBadge level={row.riskOfBiasOverall} />;
  }

  const isFullTextOrManual =
    row.robSourceType === 'fulltext_pdf' ||
    row.robSourceType === 'fulltext_pmc' ||
    row.robSourceType === 'manual';

  if (!isFullTextOrManual) {
    const preLevelLabel = row.robinsI?.overall
      ? row.robinsI.overall === 'low'
        ? t.step4.robinsILevelLow
        : row.robinsI.overall === 'moderate'
          ? t.step4.robinsILevelModerate
          : row.robinsI.overall === 'serious'
            ? t.step4.robinsILevelSerious
            : row.robinsI.overall === 'critical'
              ? t.step4.robinsILevelCritical
              : t.step4.robinsILevelNi
      : row.riskOfBiasOverall === 'low'
        ? t.step4.robLevelLow
        : row.riskOfBiasOverall === 'moderate'
          ? t.step4.robLevelModerate
          : t.step4.robLevelHigh;

    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-50 text-slate-600 border border-slate-200 font-medium text-[11px] whitespace-nowrap">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
        <span>{t.step4.matrixRobAbstractPendingBadge.replace('{level}', preLevelLabel)}</span>
      </span>
    );
  }

  if (row.robinsI?.overall) {
    const level = row.robinsI.overall;
    if (level === 'low') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold text-[11px]">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          <span>{t.step4.robinsILevelLow}</span>
        </span>
      );
    }
    if (level === 'moderate') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200 font-semibold text-[11px]">
          <span className="w-2 h-2 rounded-full bg-amber-500" />
          <span>{t.step4.robinsILevelModerate}</span>
        </span>
      );
    }
    if (level === 'serious') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200 font-semibold text-[11px]">
          <span className="w-2 h-2 rounded-full bg-rose-500" />
          <span>{t.step4.robinsILevelSerious}</span>
        </span>
      );
    }
    if (level === 'critical') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-950 text-white border border-rose-900 font-semibold text-[11px]">
          <span className="w-2 h-2 rounded-full bg-rose-300" />
          <span>{t.step4.robinsILevelCritical}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-medium text-[11px]">
        <span className="w-2 h-2 rounded-full bg-slate-400" />
        <span>{t.step4.robinsILevelNi}</span>
      </span>
    );
  }

  return <RobLevelBadge level={row.riskOfBiasOverall} />;
}

export interface Step4ScopeSelectorProps {
  readonly step4IncludeMaybe: boolean;
  readonly includedOnlyCount: number;
  readonly includedAndMaybeCount: number;
  readonly onSelectScope: (includeMaybe: boolean) => void;
}

export function Step4ScopeSelector({
  step4IncludeMaybe,
  includedOnlyCount,
  includedAndMaybeCount,
  onSelectScope
}: Step4ScopeSelectorProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="font-semibold text-slate-500">{t.step4.scopeLabel}</span>
      <div className="inline-flex rounded-lg bg-slate-100 p-0.5 gap-0.5">
        <button
          type="button"
          onClick={() => onSelectScope(false)}
          className={`px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer ${!step4IncludeMaybe
            ? 'bg-white text-slate-900 shadow-2xs'
            : 'text-slate-600 hover:text-slate-900'
            }`}
        >
          {t.step4.scopeIncludedOnly} ({includedOnlyCount})
        </button>
        <button
          type="button"
          onClick={() => onSelectScope(true)}
          className={`px-3 py-1.5 rounded-md font-semibold transition-colors cursor-pointer ${step4IncludeMaybe
            ? 'bg-white text-slate-900 shadow-2xs'
            : 'text-slate-600 hover:text-slate-900'
            }`}
        >
          {t.step4.scopeIncludedAndMaybe} ({includedAndMaybeCount})
        </button>
      </div>
    </div>
  );
}

export interface Step4EmptyScopeStateProps {
  readonly onBackToStep3?: () => void;
}

export function Step4EmptyScopeState({ onBackToStep3 }: Step4EmptyScopeStateProps) {
  const { t } = useTranslation();
  return (
    <div className="p-8 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 text-center space-y-3">
      <p className="text-sm font-semibold text-slate-800">{t.step4.emptyScopeTitle}</p>
      <p className="text-xs text-slate-500 max-w-md mx-auto">{t.step4.emptyScopeDesc}</p>
      {onBackToStep3 && (
        <button
          type="button"
          onClick={onBackToStep3}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{t.step4.emptyScopeGoStep3Btn}</span>
        </button>
      )}
    </div>
  );
}

export interface Step4PaginationProps {
  readonly page: number;
  readonly totalPages: number;
  readonly onPageChange: React.Dispatch<React.SetStateAction<number>>;
}

export function Step4Pagination({ page, totalPages, onPageChange }: Step4PaginationProps) {
  const { t } = useTranslation();
  if (totalPages <= 1) return null;
  return (
    <div className="flex items-center justify-between pt-2 text-xs">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPageChange(p => Math.max(1, p - 1))}
        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-semibold cursor-pointer"
      >
        <ChevronLeft className="w-3.5 h-3.5" />
        <span>{t.step3.paginationPrev}</span>
      </button>
      <span className="font-mono font-semibold text-slate-700">
        {t.step3.paginationPageLabel} {page} {t.step3.paginationOfLabel} {totalPages}
      </span>
      <button
        type="button"
        disabled={page >= totalPages}
        onClick={() => onPageChange(p => Math.min(totalPages, p + 1))}
        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 font-semibold cursor-pointer"
      >
        <span>{t.step3.paginationNext}</span>
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export interface Step4FlowchartTabProps {
  readonly derived: PrismaDerivedMetrics;
  readonly metrics: ScreeningMetrics;
  readonly exclusionSummary: ExclusionReasonSummary;
}

export function Step4FlowchartTab({
  derived,
  metrics,
  exclusionSummary
}: Step4FlowchartTabProps) {
  const { locale, t } = useTranslation();
  const {
    totalCohort,
    pubmedIdentified,
    embaseIdentified,
    cochraneReviewsIdentified,
    cochraneCentralIdentified,
    cochraneIdentified,
    otherRisIdentified,
    registersIdentified,
    loadedPubmedCount,
    identifiedTotal,
    duplicatesRemoved,
    isPubmedPartial,
    pubmedUnloadedCount,
    loadedRawTotal,
    formattedDuplicatesRemovedLabel,
    screenedCount,
    fullTextAssessed,
    includedFinal
  } = derived;
  const { top5ExclusionReasons, remainingExclusionReasons, remainingExclusionRecords } = exclusionSummary;

  const buildFlowSvg = (): string =>
    buildPrisma2020FlowSvg(
      {
        pubmedIdentified,
        embaseIdentified,
        cochraneReviewsIdentified,
        cochraneCentralIdentified,
        cochraneIdentified,
        otherRisIdentified,
        registersIdentified,
        identifiedTotal,
        duplicatesRemoved,
        totalCohort,
        screenedCount,
        pendingCount: metrics.totalPending,
        excludedCount: metrics.totalExcluded,
        exclusionBreakdown: metrics.exclusionBreakdown,
        fullTextAssessed,
        maybeCount: metrics.totalMaybe,
        includedFinal,
        isPubmedPartial,
        loadedPubmedCount
      },
      locale
    );

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-6">
      <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => downloadSvgFile(buildFlowSvg(), 'prisma_2020_flowchart.svg')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
        >
          <Download className="w-3.5 h-3.5 text-indigo-600" />
          <span>{t.step4.downloadSvgBtn}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            void downloadSvgAsPng(buildFlowSvg(), 'prisma_2020_flowchart_hd.png', 3);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{t.step4.downloadPngHdBtn}</span>
        </button>
      </div>

      <div className="max-w-3xl mx-auto space-y-4">
        {/* Phase 1 : Identification */}
        <div className="p-4 rounded-xl bg-indigo-50/50 border border-indigo-200 flex items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
              {t.step4.phase1Tag}
            </div>
            <div className="text-sm font-bold text-slate-900">
              {t.step4.phase1Title}
            </div>
            <div className="text-xs text-slate-600 flex flex-wrap gap-x-2 gap-y-0.5">
              <span>
                {t.step4.phase1PubmedLabel} (n = {pubmedIdentified.toLocaleString('fr-FR')}
                {isPubmedPartial
                  ? ` ; ${t.step4.phase1PubmedPartialDetail.replace('{loaded}', loadedPubmedCount.toLocaleString('fr-FR'))}`
                  : ''}
                )
              </span>
              <span>• {t.step4.phase1EmbaseLabel} (n = {embaseIdentified.toLocaleString('fr-FR')})</span>
              {cochraneReviewsIdentified > 0 && (
                <span>• {t.step4.phase1CochraneReviewsLabel} (n = {cochraneReviewsIdentified.toLocaleString('fr-FR')})</span>
              )}
              {cochraneCentralIdentified > 0 && (
                <span>• {t.step4.phase1CochraneCentralLabel} (n = {cochraneCentralIdentified.toLocaleString('fr-FR')})</span>
              )}
              {cochraneReviewsIdentified === 0 && cochraneCentralIdentified === 0 && cochraneIdentified > 0 && (
                <span>• {t.step4.phase1OtherLabel} (n = {cochraneIdentified.toLocaleString('fr-FR')})</span>
              )}
              {otherRisIdentified > 0 && (
                <span>• {t.step3.sourceOtherRisLabel} (n = {otherRisIdentified.toLocaleString('fr-FR')})</span>
              )}
            </div>
            {isPubmedPartial && (
              <div className="text-[11px] font-medium text-amber-800">
                {t.step4.phase1UnloadedNote.replace('{unloaded}', pubmedUnloadedCount.toLocaleString('fr-FR'))}
              </div>
            )}
            {registersIdentified > 0 && (
              <div className="text-[11px] font-medium text-amber-800">
                {t.step4.phase1RegistersLabel} : n = {registersIdentified.toLocaleString('fr-FR')}
              </div>
            )}
          </div>
          <div className="text-xl font-bold font-mono text-indigo-700 shrink-0">
            n = {identifiedTotal.toLocaleString('fr-FR')}
          </div>
        </div>

        {(duplicatesRemoved > 0 || embaseIdentified > 0 || cochraneIdentified > 0 || otherRisIdentified > 0 || isPubmedPartial) && (
          <>
            <div className="flex justify-center text-slate-300">↓</div>
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-4">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  {t.step4.phase1DedupTag}
                </div>
                <div className="text-xs font-bold text-slate-800">
                  {t.step4.phase1DedupTitle}
                </div>
                <div className="text-[11px] text-slate-500">
                  {isPubmedPartial
                    ? t.step4.phase1DedupPartialNote
                        .replace('{loaded}', loadedRawTotal.toLocaleString('fr-FR'))
                        .replace('{total}', identifiedTotal.toLocaleString('fr-FR'))
                        .replace('{dups}', formattedDuplicatesRemovedLabel)
                        .replace('{unique}', totalCohort.toLocaleString('fr-FR'))
                        .replace('{unloaded}', pubmedUnloadedCount.toLocaleString('fr-FR'))
                    : t.step4.phase1DedupUniqueNote.replace('{n}', totalCohort.toLocaleString('fr-FR'))}
                </div>
              </div>
              <div className="text-base font-bold font-mono text-slate-700 shrink-0">
                − {duplicatesRemoved.toLocaleString('fr-FR')}
              </div>
            </div>
          </>
        )}

        <div className="flex justify-center text-slate-300">↓</div>

        {/* Phase 2 : Dépouillement titre / résumé */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-1">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              {t.step4.phase2Tag}
            </div>
            <div className="text-sm font-bold text-slate-900">{t.step4.phase2Title}</div>
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-lg font-bold font-mono text-slate-900">
                n = {screenedCount.toLocaleString('fr-FR')}
              </span>
              {metrics.totalPending > 0 && (
                <span className="text-xs font-mono font-medium text-slate-500">
                  ({t.step4.phase2PendingNote.replace('{n}', metrics.totalPending.toLocaleString('fr-FR'))})
                </span>
              )}
            </div>
            {isPubmedPartial && (
              <div className="text-[11px] text-amber-800">
                {t.step4.phase2CappedNote
                  .replace('{loaded}', loadedPubmedCount.toLocaleString('fr-FR'))
                  .replace('{total}', pubmedIdentified.toLocaleString('fr-FR'))
                  .replace('{unloaded}', pubmedUnloadedCount.toLocaleString('fr-FR'))}
              </div>
            )}
          </div>

          <div className="p-4 rounded-xl bg-rose-50/50 border border-rose-200 space-y-1">
            <div className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
              {t.step4.phase2ExcludedTag}
            </div>
            <div className="text-sm font-bold text-rose-900">{t.step4.phase2ExcludedTitle}</div>
            <div className="text-lg font-bold font-mono text-rose-700">n = {metrics.totalExcluded}</div>
            {top5ExclusionReasons.map(b => (
              <div key={b.reason} className="text-[11px] text-rose-800 truncate" title={b.reason}>
                • {b.reason} ({b.count})
              </div>
            ))}
            {remainingExclusionReasons.length > 0 && (
              <div className="text-[11px] font-semibold text-rose-900 pt-0.5">
                {t.step4.phase2OtherReasons
                  .replace('{count}', String(remainingExclusionReasons.length))
                  .replace('{records}', String(remainingExclusionRecords))}
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-center text-slate-300">↓</div>

        {/* Phase 3 : Éligibilité texte intégral */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl bg-amber-50/50 border border-amber-200 space-y-1">
            <div className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
              {t.step4.phase3Tag}
            </div>
            <div className="text-sm font-bold text-slate-900">{t.step4.phase3Title}</div>
            <div className="text-xs text-slate-500">
              {t.step4.phase3Breakdown
                .replace('{included}', String(metrics.totalIncluded))
                .replace('{maybe}', String(metrics.totalMaybe))}
            </div>
            <div className="text-lg font-bold font-mono text-amber-800">n = {fullTextAssessed}</div>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              {t.step4.phase3PendingTag}
            </div>
            <div className="text-sm font-bold text-slate-800">{t.step4.phase3PendingTitle}</div>
            <div className="text-lg font-bold font-mono text-slate-700">n = {metrics.totalMaybe}</div>
          </div>
        </div>

        <div className="flex justify-center text-slate-300">↓</div>

        {/* Phase 4 : Retenues après tri titre/résumé */}
        <div className="p-5 rounded-xl bg-emerald-50/70 border-2 border-emerald-500 flex items-center justify-between gap-4">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
              {t.step4.phase4Tag}
            </div>
            <div className="text-base font-bold text-emerald-950">
              {t.step4.phase4Title}
            </div>
          </div>
          <div className="text-2xl font-bold font-mono text-emerald-700 shrink-0">
            n = {includedFinal}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface Step4MatrixTabProps {
  readonly readingMatrixRows: readonly ReadingMatrixRow[];
  readonly paginatedMatrixRows: readonly ReadingMatrixRow[];
  readonly safeMatrixPage: number;
  readonly matrixTotalPages: number;
  readonly readingMatrixMarkdown: string;
  readonly step4IncludeMaybe: boolean;
  readonly includedOnlyCount: number;
  readonly includedAndMaybeCount: number;
  readonly copiedFlag: string | null;
  readonly onSelectScope: (includeMaybe: boolean) => void;
  readonly onPageChange: React.Dispatch<React.SetStateAction<number>>;
  readonly handleCopyText: (text: string, key: string) => void;
  readonly onBackToStep3?: () => void;
}

export function Step4MatrixTab({
  readingMatrixRows,
  paginatedMatrixRows,
  safeMatrixPage,
  matrixTotalPages,
  readingMatrixMarkdown,
  step4IncludeMaybe,
  includedOnlyCount,
  includedAndMaybeCount,
  copiedFlag,
  onSelectScope,
  onPageChange,
  handleCopyText,
  onBackToStep3
}: Step4MatrixTabProps) {
  const { locale, t } = useTranslation();
  const hasAnyExtractedData = readingMatrixRows.some((r) => Boolean(r.extractedData));

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">
            {t.step4.matrixTitle} ({readingMatrixRows.length})
          </h2>
          <p className="text-xs text-slate-500">
            {t.step4.matrixSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Step4ScopeSelector
            step4IncludeMaybe={step4IncludeMaybe}
            includedOnlyCount={includedOnlyCount}
            includedAndMaybeCount={includedAndMaybeCount}
            onSelectScope={onSelectScope}
          />

          <div className="flex flex-wrap items-center gap-2">
            {hasAnyExtractedData && (
              <button
                type="button"
                onClick={() => {
                  const csv = exportExtendedReadingMatrixCsv(readingMatrixRows, locale);
                  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download =
                    locale === 'en'
                      ? 'reading_matrix_extended_extracted.csv'
                      : 'matrice_complete_donnees_extraites.csv';
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-2xs cursor-pointer transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t.step4.matrixExportExtendedCsvBtn}</span>
              </button>
            )}

            <button
              type="button"
              disabled={readingMatrixRows.length === 0}
              onClick={() => {
                const csv = exportReadingMatrixCsv(readingMatrixRows, locale);
                const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download =
                  locale === 'en'
                    ? 'reading_matrix_summary.csv'
                    : 'matrice_de_synthese_these.csv';
                a.click();
                URL.revokeObjectURL(url);
              }}
              className={
                hasAnyExtractedData
                  ? 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer transition-colors'
                  : 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold shadow-2xs cursor-pointer transition-colors'
              }
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t.step4.exportCsvBtn}</span>
            </button>

            <button
              type="button"
              disabled={readingMatrixRows.length === 0}
              onClick={() => handleCopyText(readingMatrixMarkdown, 'matrix-md')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer transition-colors"
            >
              {copiedFlag === 'matrix-md' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{t.step4.exportMdBtn}</span>
            </button>
          </div>
        </div>
      </div>

      {readingMatrixRows.length === 0 ? (
        <Step4EmptyScopeState onBackToStep3={onBackToStep3} />
      ) : (
        <>
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
                  <th className="p-3">{t.step4.matrixColStudy}</th>
                  <th className="p-3">{t.step4.matrixColDesignStatus}</th>
                  <th className="p-3">{t.step4.matrixColSummary}</th>
                  <th className="p-3">{t.step4.matrixColExtracted}</th>
                  <th className="p-3">{t.step4.matrixColRob}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {paginatedMatrixRows.map(row => {
                  const ext = row.extractedData;
                  const extractedItems = ext
                    ? [
                        { key: 'sampleSize', label: t.step4.matrixFieldSampleSize, value: ext.sampleSize },
                        { key: 'populationSetting', label: t.step4.matrixFieldPopulation, value: ext.populationSetting },
                        { key: 'interventionRegimen', label: t.step4.matrixFieldIntervention, value: ext.interventionRegimen },
                        { key: 'comparatorRegimen', label: t.step4.matrixFieldComparator, value: ext.comparatorRegimen },
                        { key: 'followUpDuration', label: t.step4.matrixFieldFollowUp, value: ext.followUpDuration },
                        { key: 'primaryOutcomeResult', label: t.step4.matrixFieldPrimaryOutcome, value: ext.primaryOutcomeResult },
                        { key: 'keyAdverseEvents', label: t.step4.matrixFieldAdverseEvents, value: ext.keyAdverseEvents },
                        { key: 'fundingAndCoi', label: t.step4.matrixFieldFunding, value: ext.fundingAndCoi }
                      ].filter((f) => Boolean(f.value && f.value.trim()))
                    : [];

                  return (
                    <tr key={row.recordId} className="hover:bg-slate-50/80">
                      <td className="p-3 align-top max-w-xs">
                        <div className="font-bold text-slate-900">{row.firstAuthorYear}</div>
                        <div className="text-[11px] text-slate-600 line-clamp-2 mt-0.5">{row.title}</div>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                          <span className="text-[11px] text-slate-500">{row.journal}</span>
                          {sanitizeExternalUrl(row.url) ? (
                            <a
                              href={sanitizeExternalUrl(row.url)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 font-mono text-[10px] text-indigo-600 hover:underline"
                            >
                              <span>{row.identifierLabel}</span>
                              <ExternalLink className="w-2.5 h-2.5" />
                            </a>
                          ) : (
                            <span className="font-mono text-[10px] text-slate-600">{row.identifierLabel}</span>
                          )}
                        </div>
                      </td>
                      <td className="p-3 align-top space-y-1.5">
                        <div>
                          <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-medium text-[11px]">
                            {row.studyDesignLabel}
                          </span>
                        </div>
                        <div>
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold ${row.screeningStatus === 'included'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                              }`}
                          >
                            {row.screeningStatus === 'included'
                              ? t.step4.statusIncludedShort
                              : t.step4.statusMaybeShort}
                          </span>
                        </div>
                      </td>
                      <td className="p-3 align-top text-slate-700 max-w-sm leading-relaxed">
                        {row.abstractSummary}
                      </td>
                      <td className="p-3 align-top max-w-md">
                        {extractedItems.length > 0 ? (
                          <div className="space-y-1 text-[11px]">
                            {extractedItems.map((field) => {
                              const pg = ext?.pages?.[field.key];
                              const secLabel = ext?.sectionLabels?.[field.key];
                              return (
                                <div key={field.key} className="leading-snug text-slate-700">
                                  <span className="font-semibold text-slate-900">{field.label}:</span>{' '}
                                  <span>{field.value}</span>
                                  {typeof pg === 'number' && pg > 0 ? (
                                    <span className="ml-1 px-1 py-0.5 rounded bg-indigo-50 text-indigo-700 font-mono text-[9px] font-semibold">
                                      {t.step4.robDrawerPageBadge.replace('{p}', String(pg))}
                                    </span>
                                  ) : secLabel ? (
                                    <span className="ml-1 px-1 py-0.5 rounded bg-emerald-50 text-emerald-700 font-mono text-[9px] font-semibold">
                                      {secLabel}
                                    </span>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400 italic">
                            {t.step4.matrixImportPdfHint}
                          </span>
                        )}
                      </td>
                      <td className="p-3 align-top">
                        <MatrixRobBadge row={row} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <Step4Pagination
            page={safeMatrixPage}
            totalPages={matrixTotalPages}
            onPageChange={onPageChange}
          />
        </>
      )}
    </div>
  );
}

export interface Step4ReportTabProps {
  readonly methodsReportText: string;
  readonly fullReportText: string;
  readonly readingMatrixRows: readonly ReadingMatrixRow[];
  readonly copiedFlag: string | null;
  readonly handleCopyText: (text: string, key: string) => void;
  readonly onOpenMatrixTab: (tab: Step4Tab) => void;
}

export function Step4ReportTab({
  methodsReportText,
  fullReportText,
  readingMatrixRows,
  copiedFlag,
  handleCopyText,
  onOpenMatrixTab
}: Step4ReportTabProps) {
  const { t } = useTranslation();

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-slate-900">
          {t.step4.reportTitle}
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleCopyText(fullReportText, 'report')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            {copiedFlag === 'report' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{t.step4.copyReportBtn}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const blob = new Blob([fullReportText], { type: 'text/markdown;charset=utf-8' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'chapitre_methodes_prisma2020.md';
              a.click();
              URL.revokeObjectURL(url);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t.step4.downloadReportBtn}</span>
          </button>
        </div>
      </div>

      <pre className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono text-slate-800 whitespace-pre-wrap leading-relaxed max-h-[460px] overflow-y-auto">
        {methodsReportText}
      </pre>

      {/* Aperçu lisible de la matrice de synthèse (sans Markdown brut) */}
      <div className="pt-2 border-t border-slate-100 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold text-slate-900">
              {t.step4.reportMatrixSectionTitle} ({readingMatrixRows.length})
            </h3>
            <p className="text-[11px] text-slate-500">
              {t.step4.reportMatrixExportNote}
            </p>
          </div>
          {readingMatrixRows.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenMatrixTab('matrix')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-indigo-700 cursor-pointer"
            >
              <Table className="w-3 h-3" />
              <span>{t.step4.reportMatrixOpenTabBtn}</span>
            </button>
          )}
        </div>

        {readingMatrixRows.length === 0 ? (
          <p className="text-xs text-slate-500 italic">
            {t.step4.reportMatrixEmptyNote}
          </p>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
                  <th className="p-2.5">{t.step4.matrixColStudy}</th>
                  <th className="p-2.5">{t.step4.matrixColDesignStatus}</th>
                  <th className="p-2.5">{t.step4.matrixColSummary}</th>
                  <th className="p-2.5">{t.step4.matrixColRob}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {readingMatrixRows.slice(0, 5).map(row => (
                  <tr key={row.recordId} className="hover:bg-slate-50/70">
                    <td className="p-2.5 align-top max-w-[200px]">
                      <div className="font-semibold text-slate-900">{row.firstAuthorYear}</div>
                      <div className="text-[11px] text-slate-500 truncate">{row.journal}</div>
                      {sanitizeExternalUrl(row.url) ? (
                        <a
                          href={sanitizeExternalUrl(row.url)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 font-mono text-[10px] text-indigo-600 hover:underline mt-0.5"
                        >
                          <span>{row.identifierLabel}</span>
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      ) : (
                        <span className="font-mono text-[10px] text-slate-600 mt-0.5 inline-block">
                          {row.identifierLabel}
                        </span>
                      )}
                    </td>
                    <td className="p-2.5 align-top">
                      <div className="text-[11px] font-medium text-slate-800">{row.studyDesignLabel}</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {row.screeningStatus === 'included'
                          ? t.step4.statusIncludedShort
                          : t.step4.statusMaybeShort}
                      </div>
                    </td>
                    <td className="p-2.5 align-top text-slate-700 max-w-md line-clamp-2">
                      {row.abstractSummary}
                    </td>
                    <td className="p-2.5 align-top">
                      <RobLevelBadge level={row.riskOfBiasOverall} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {readingMatrixRows.length > 5 && (
              <div className="px-3 py-2 bg-slate-50 border-t border-slate-200 text-[11px] font-medium text-slate-600">
                {t.step4.reportMatrixMoreRows.replace('{n}', String(readingMatrixRows.length - 5))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
