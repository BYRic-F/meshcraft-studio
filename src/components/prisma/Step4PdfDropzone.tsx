import React, { useRef, useState } from 'react';
import {
  FileText,
  Upload,
  Sparkles,
  Square,
  AlertTriangle,
  CheckCircle2,
  X,
  RefreshCw,
  BookOpen
} from 'lucide-react';
import type { ScreenedArticle } from '../../services/agentScreener';
import { getArticleKey } from '../../services/studyRecordTypes';
import { useTranslation } from '../../i18n';
import type { PdfAnalysisProgressState, PdfQueueEntry } from './prismaHelpers';

export interface Step4PdfDropzoneProps {
  readonly scopedArticles: readonly ScreenedArticle[];
  readonly pdfQueue: readonly PdfQueueEntry[];
  readonly isExtractingPdfs: boolean;
  readonly isAnalyzingPdfs: boolean;
  readonly pdfAnalysisProgress: PdfAnalysisProgressState | null;
  readonly onFilesSelected: (files: FileList | readonly File[], targetRecordId?: string) => Promise<void>;
  readonly onReassignQueueEntry: (queueId: string, recordId: string | null) => void;
  readonly onRemoveQueueEntry: (queueId: string) => void;
  readonly onClearQueue: () => void;
  readonly onAnalyzeMatchedPdfs: (options?: { readonly forceReanalyze?: boolean }) => Promise<void>;
  readonly onAnalyzePmcOpenAccess?: (options?: { readonly forceReanalyze?: boolean }) => Promise<void>;
  readonly onStopPdfAnalysis: () => void;
}

export function Step4PdfDropzone({
  scopedArticles,
  pdfQueue,
  isExtractingPdfs,
  isAnalyzingPdfs,
  pdfAnalysisProgress,
  onFilesSelected,
  onReassignQueueEntry,
  onRemoveQueueEntry,
  onClearQueue,
  onAnalyzeMatchedPdfs,
  onAnalyzePmcOpenAccess,
  onStopPdfAnalysis
}: Step4PdfDropzoneProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [confirmManyPdfs, setConfirmManyPdfs] = useState(false);
  const [forceReanalyze, setForceReanalyze] = useState(false);

  const matchedEntries = pdfQueue.filter((e) => e.status === 'matched' && e.matchedRecordId);
  const unmatchedEntries = pdfQueue.filter((e) => e.status === 'unmatched');
  const rejectedEntries = pdfQueue.filter((e) => e.status === 'rejected');
  const pmcKnownCount = scopedArticles.filter((art) => Boolean(art.identifiers?.pmcid)).length;
  const pmcResolvableCount = scopedArticles.filter(
    (art) => !art.identifiers?.pmcid && Boolean(art.pmid?.trim())
  ).length;
  const canRunPmcOpenAccess = Boolean(onAnalyzePmcOpenAccess) && (pmcKnownCount > 0 || pmcResolvableCount > 0);

  const articleTitleById = new Map<string, string>();
  for (const art of scopedArticles) {
    const firstAuthor = (art.authors || '').split(',')[0].trim();
    const label = firstAuthor ? `${firstAuthor} — ${art.title}` : art.title;
    articleTitleById.set(getArticleKey(art), label);
  }

  const formatMatchBadge = (method?: PdfQueueEntry['matchMethod']): string => {
    if (method === 'doi') return t.step4.pdfMatchMethodDoi;
    if (method === 'pmid') return t.step4.pdfMatchMethodPmid;
    if (method === 'title_year') return t.step4.pdfMatchMethodTitle;
    return t.step4.pdfMatchMethodManual;
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (isExtractingPdfs || isAnalyzingPdfs) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void onFilesSelected(e.dataTransfer.files);
    }
  };

  const handleTriggerAnalyze = () => {
    if (matchedEntries.length > 10 && !confirmManyPdfs) {
      setConfirmManyPdfs(true);
      return;
    }
    setConfirmManyPdfs(false);
    void onAnalyzeMatchedPdfs({ forceReanalyze });
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      className={`rounded-xl border-2 border-dashed p-4 transition-colors space-y-3 ${
        isDragging
          ? 'border-indigo-500 bg-indigo-50/70'
          : 'border-indigo-200/80 bg-indigo-50/30'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
            <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
            <span>{t.step4.pdfDropzoneTitle}</span>
          </div>
          <p className="text-[11px] text-slate-600 leading-relaxed">{t.step4.pdfDropzonePrivacyNote}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canRunPmcOpenAccess && (
            <button
              type="button"
              disabled={isExtractingPdfs || isAnalyzingPdfs || scopedArticles.length === 0}
              onClick={() => void onAnalyzePmcOpenAccess?.({ forceReanalyze })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100/80 disabled:opacity-50 text-emerald-800 text-xs font-semibold cursor-pointer transition-colors"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>
                {pmcKnownCount > 0
                  ? t.step4.pmcAnalyzeBtn.replace('{n}', String(pmcKnownCount))
                  : t.step4.pmcCheckAndAnalyzeBtn}
              </span>
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void onFilesSelected(e.target.files);
              }
              e.target.value = '';
            }}
            className="hidden"
          />
          <button
            type="button"
            disabled={isExtractingPdfs || isAnalyzingPdfs || scopedArticles.length === 0}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-300 bg-white hover:bg-indigo-50 disabled:opacity-50 text-indigo-700 text-xs font-semibold cursor-pointer transition-colors"
          >
            {isExtractingPdfs ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            <span>
              {isExtractingPdfs ? t.step4.pdfDropzoneExtractingLabel : t.step4.pdfDropzoneBtn}
            </span>
          </button>
        </div>
      </div>

      {isAnalyzingPdfs && pdfAnalysisProgress && (
        <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-semibold text-indigo-900">
            <span className="truncate">
              {t.step4.pdfQueueProgressLabel
                .replace('{current}', String(pdfAnalysisProgress.current))
                .replace('{total}', String(pdfAnalysisProgress.total))
                .replace('{title}', pdfAnalysisProgress.currentTitle)}
            </span>
            <button
              type="button"
              onClick={onStopPdfAnalysis}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer shrink-0"
            >
              <Square className="w-3 h-3" />
              <span>{t.step4.pdfQueueStopBtn}</span>
            </button>
          </div>
          <div className="w-full h-1.5 rounded-full bg-indigo-100 overflow-hidden">
            <div
              className="h-full bg-indigo-600 transition-all duration-300"
              style={{
                width: `${Math.min(
                  100,
                  Math.round(
                    (pdfAnalysisProgress.current / Math.max(1, pdfAnalysisProgress.total)) * 100
                  )
                )}%`
              }}
            />
          </div>
        </div>
      )}

      {pdfQueue.length > 0 && (
        <div className="rounded-lg bg-white border border-slate-200 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                {t.step4.pdfQueueMatchedLabel} ({matchedEntries.length})
              </span>
              {unmatchedEntries.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                  {t.step4.pdfQueueUnmatchedLabel} ({unmatchedEntries.length})
                </span>
              )}
              {rejectedEntries.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200">
                  {t.step4.pdfQueueRejectedLabel} ({rejectedEntries.length})
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!isAnalyzingPdfs && matchedEntries.length > 0 && (
                <label
                  title={t.step4.pdfQueueForceReanalyzeHint}
                  className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 select-none cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={forceReanalyze}
                    onChange={(e) => setForceReanalyze(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                  />
                  <span>{t.step4.pdfQueueForceReanalyzeLabel}</span>
                </label>
              )}
              {!isAnalyzingPdfs && matchedEntries.length > 0 && (
                <button
                  type="button"
                  onClick={handleTriggerAnalyze}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {t.step4.pdfQueueAnalyzeBtn.replace('{n}', String(matchedEntries.length))}
                  </span>
                </button>
              )}
              {!isAnalyzingPdfs && (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmManyPdfs(false);
                    onClearQueue();
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-semibold cursor-pointer"
                >
                  {t.step4.pdfQueueClearAllBtn}
                </button>
              )}
            </div>
          </div>

          {confirmManyPdfs && !isAnalyzingPdfs && matchedEntries.length > 10 && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
              <span className="font-medium">
                {t.step4.pdfQueueConfirmManyTitle.replace('{n}', String(matchedEntries.length))}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmManyPdfs(false);
                    void onAnalyzeMatchedPdfs({ forceReanalyze });
                  }}
                  className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
                >
                  {t.step4.pdfQueueConfirmManyApply.replace('{n}', String(matchedEntries.length))}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmManyPdfs(false)}
                  className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer"
                >
                  {t.step4.robConfirmCancelBtn}
                </button>
              </div>
            </div>
          )}

          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
            {matchedEntries.map((entry) => (
              <div
                key={entry.queueId}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 rounded-lg bg-emerald-50/40 border border-emerald-200/70 text-[11px]"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className="font-mono font-semibold text-slate-800 truncate" title={entry.fileName}>
                    {entry.fileName}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-emerald-700 text-[10px] font-semibold shrink-0">
                    {formatMatchBadge(entry.matchMethod)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <select
                    value={entry.matchedRecordId || ''}
                    disabled={isAnalyzingPdfs}
                    onChange={(e) => onReassignQueueEntry(entry.queueId, e.target.value || null)}
                    className="max-w-[260px] rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700"
                  >
                    <option value="">{t.step4.pdfQueueSelectStudyPlaceholder}</option>
                    {scopedArticles.map((art) => {
                      const k = getArticleKey(art);
                      return (
                        <option key={k} value={k}>
                          {(articleTitleById.get(k) || art.title).slice(0, 75)}
                        </option>
                      );
                    })}
                  </select>
                  {!isAnalyzingPdfs && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueueEntry(entry.queueId)}
                      title={t.step4.pdfQueueRemoveBtn}
                      className="p-1 rounded text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}

            {unmatchedEntries.map((entry) => (
              <div
                key={entry.queueId}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 rounded-lg bg-amber-50/50 border border-amber-200 text-[11px]"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span className="font-mono font-semibold text-slate-800 truncate" title={entry.fileName}>
                    {entry.fileName}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <select
                    value=""
                    disabled={isAnalyzingPdfs}
                    onChange={(e) => onReassignQueueEntry(entry.queueId, e.target.value || null)}
                    className="max-w-[260px] rounded border border-amber-300 bg-white px-2 py-1 text-[11px] text-slate-800"
                  >
                    <option value="">{t.step4.pdfQueueSelectStudyPlaceholder}</option>
                    {scopedArticles.map((art) => {
                      const k = getArticleKey(art);
                      return (
                        <option key={k} value={k}>
                          {(articleTitleById.get(k) || art.title).slice(0, 75)}
                        </option>
                      );
                    })}
                  </select>
                  {!isAnalyzingPdfs && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueueEntry(entry.queueId)}
                      title={t.step4.pdfQueueRemoveBtn}
                      className="p-1 rounded text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}

            {rejectedEntries.map((entry) => (
              <div
                key={entry.queueId}
                className="flex items-center justify-between gap-2 p-2 rounded-lg bg-rose-50/60 border border-rose-200 text-[11px] text-rose-800"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                  <span className="font-mono font-semibold truncate">{entry.fileName}</span>
                  <span className="text-rose-700 truncate">— {entry.errorMessage}</span>
                </div>
                {!isAnalyzingPdfs && (
                  <button
                    type="button"
                    onClick={() => onRemoveQueueEntry(entry.queueId)}
                    title={t.step4.pdfQueueRemoveBtn}
                    className="p-1 rounded text-rose-400 hover:text-rose-700 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
