import { useState, useRef } from 'react';
import {
  X,
  FolderOpen,
  Save,
  Upload,
  Download,
  Trash2,
  Plus,
  Play,
  RotateCcw,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react';
import {
  SavedReviewSnapshot,
  isQuotaExceededError,
  serializeReviewToJson,
  validateImportFileSize
} from '../services/reviewStorageService';
import { useTranslation } from '../i18n';

export interface HistoryDrawerProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly reviews: readonly SavedReviewSnapshot[];
  readonly activeReviewId: string | null;
  readonly hasUnsavedChangesInNamedReview?: boolean;
  readonly defaultTitle: string;
  readonly canSaveCurrent: boolean;
  readonly hasActiveSession: boolean;
  readonly onSaveCurrent: (customTitle: string) => Promise<void>;
  readonly onResumeReview: (snapshot: SavedReviewSnapshot) => void | Promise<void>;
  readonly onDeleteReview: (id: string) => Promise<void>;
  readonly onImportReviewJson: (
    rawJson: string
  ) => Promise<{ ok: boolean; error?: string; renamedOnCollision?: boolean }>;
  readonly onNewReview: () => Promise<void>;
  readonly onExportCurrentJson?: () => void;
  readonly onExportReviewJson?: (snapshot: SavedReviewSnapshot) => void | Promise<void>;
}

export default function HistoryDrawer({
  isOpen,
  onClose,
  reviews,
  activeReviewId,
  hasUnsavedChangesInNamedReview = false,
  defaultTitle,
  canSaveCurrent,
  hasActiveSession,
  onSaveCurrent,
  onResumeReview,
  onDeleteReview,
  onImportReviewJson,
  onNewReview,
  onExportCurrentJson,
  onExportReviewJson
}: HistoryDrawerProps) {
  const { locale, t } = useTranslation();
  const [titleInput, setTitleInput] = useState<string>(defaultTitle);
  const [prevIsOpen, setPrevIsOpen] = useState<boolean>(isOpen);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isResetting, setIsResetting] = useState<boolean>(false);
  const [resumingId, setResumingId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmNew, setConfirmNew] = useState<boolean>(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmResumeId, setConfirmResumeId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
    showExportAction?: boolean;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resumeEpochRef = useRef<number>(0);

  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setTitleInput(defaultTitle);
      setIsResetting(false);
      setResumingId(null);
      setExportingId(null);
      setDeletingId(null);
      setConfirmNew(false);
      setConfirmDeleteId(null);
      setConfirmResumeId(null);
      setFeedback(null);
    }
  }

  if (!isOpen) return null;

  const hasUnsavedInActiveNamedReview = Boolean(
    activeReviewId !== null && hasUnsavedChangesInNamedReview
  );

  const formatDateTime = (ts: number): string => {
    try {
      return new Date(ts).toLocaleString(locale === 'fr' ? 'fr-FR' : 'en-US', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '';
    }
  };

  const handleSaveClick = async (): Promise<boolean> => {
    if (!canSaveCurrent || isSaving) return false;
    setIsSaving(true);
    setFeedback(null);
    try {
      await onSaveCurrent(titleInput.trim() || defaultTitle);
      setConfirmResumeId(null);
      setFeedback({ kind: 'success', text: t.reviewsDrawer.savedFeedback });
      return true;
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) {
        setFeedback({
          kind: 'error',
          text: t.reviewsDrawer.quotaExceededError,
          showExportAction: Boolean(onExportCurrentJson)
        });
      } else {
        setFeedback({
          kind: 'error',
          text: t.reviewsDrawer.saveErrorFeedback,
          showExportAction: Boolean(onExportCurrentJson)
        });
      }
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const handleResumeClick = async (snapshot: SavedReviewSnapshot, bypassUnsavedGuard = false) => {
    if (resumingId !== null || isSaving) return;
    if (!bypassUnsavedGuard && hasUnsavedInActiveNamedReview) {
      setConfirmDeleteId(null);
      setConfirmResumeId(snapshot.id);
      return;
    }
    const epoch = ++resumeEpochRef.current;
    setConfirmResumeId(null);
    setResumingId(snapshot.id);
    setFeedback(null);
    try {
      await Promise.resolve(onResumeReview(snapshot));
      if (epoch === resumeEpochRef.current) {
        onClose();
      }
    } catch (err: unknown) {
      if (epoch === resumeEpochRef.current) {
        setFeedback({
          kind: 'error',
          text:
            err instanceof Error && err.message
              ? err.message
              : t.reviewsDrawer.loadReviewErrorFeedback
        });
      }
    } finally {
      if (epoch === resumeEpochRef.current) {
        setResumingId(null);
      }
    }
  };

  const handleSaveThenResumeClick = async (snapshot: SavedReviewSnapshot, isActiveCard: boolean) => {
    const savedOk = await handleSaveClick();
    if (!savedOk) return;
    if (!isActiveCard) {
      await handleResumeClick(snapshot, true);
    }
  };

  const handleExportJson = async (snapshot: SavedReviewSnapshot) => {
    if (exportingId !== null) return;
    setExportingId(snapshot.id);
    setFeedback(null);
    try {
      if (onExportReviewJson) {
        await onExportReviewJson(snapshot);
        return;
      }
      const json = serializeReviewToJson(snapshot);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const safeSlug = snapshot.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/gi, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48) || 'revue_meshcraft';
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeSlug}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text:
          err instanceof Error && err.message
            ? err.message
            : t.reviewsDrawer.exportReviewErrorFeedback
      });
    } finally {
      setExportingId(null);
    }
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFeedback(null);
    const sizeCheck = validateImportFileSize(file);
    if (!sizeCheck.ok) {
      setFeedback({
        kind: 'error',
        text: t.reviewsDrawer.importFileTooLargeError
          .replace('{file}', sizeCheck.fileName)
          .replace('{size}', sizeCheck.actualSizeMb)
          .replace('{max}', String(sizeCheck.maxSizeMb))
      });
      e.target.value = '';
      return;
    }
    try {
      const rawText = await file.text();
      const res = await onImportReviewJson(rawText);
      if (res.ok) {
        setFeedback({
          kind: 'success',
          text: res.renamedOnCollision
            ? t.reviewsDrawer.importRenamedFeedback
            : t.reviewsDrawer.importSuccessFeedback
        });
        setTimeout(() => onClose(), res.renamedOnCollision ? 1400 : 600);
      } else {
        setFeedback({
          kind: 'error',
          text: res.error || t.reviewsDrawer.importInvalidErrorFeedback
        });
      }
    } catch (err: unknown) {
      if (isQuotaExceededError(err)) {
        setFeedback({
          kind: 'error',
          text: t.reviewsDrawer.quotaExceededError,
          showExportAction: Boolean(onExportCurrentJson)
        });
      } else {
        setFeedback({ kind: 'error', text: t.reviewsDrawer.importReadErrorFeedback });
      }
    } finally {
      e.target.value = '';
    }
  };

  const handleNewReviewClick = async () => {
    if (isResetting) return;
    if (hasActiveSession && !confirmNew) {
      setConfirmNew(true);
      return;
    }
    setIsResetting(true);
    setConfirmNew(false);
    setFeedback(null);
    try {
      await onNewReview();
      onClose();
    } catch {
      setFeedback({ kind: 'error', text: t.reviewsDrawer.newReviewErrorFeedback });
    } finally {
      setIsResetting(false);
    }
  };

  const handleDeleteReviewConfirm = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    setConfirmDeleteId(null);
    setFeedback(null);
    try {
      await onDeleteReview(id);
    } catch {
      setFeedback({ kind: 'error', text: t.reviewsDrawer.deleteErrorFeedback });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-xs">
      <div className="bg-white border-l border-slate-200 w-full max-w-md h-full flex flex-col shadow-xl">
        {/* En-tête tiroir */}
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/70 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-600 shrink-0 mt-0.5">
              <FolderOpen className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 leading-tight">
                {t.reviewsDrawer.title}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 leading-snug">
                {t.reviewsDrawer.subtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Zone d'actions en haut du tiroir */}
        <div className="p-5 border-b border-slate-200 space-y-3 bg-slate-50/40">
          {hasUnsavedInActiveNamedReview && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-semibold leading-snug">{t.reviewsDrawer.unsavedDraftBannerTitle}</p>
                <p className="text-[11px] text-amber-900 leading-snug">
                  {t.reviewsDrawer.unsavedDraftBannerDesc}
                </p>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              {t.reviewsDrawer.reviewTitleLabel}
            </label>
            <input
              type="text"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder={t.reviewsDrawer.reviewTitlePlaceholder}
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-slate-900 text-xs focus:outline-none focus:border-indigo-600"
            />
          </div>

          <button
            type="button"
            disabled={!canSaveCurrent || isSaving}
            onClick={() => void handleSaveClick()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>
              {activeReviewId ? t.reviewsDrawer.updateCurrentBtn : t.reviewsDrawer.saveCurrentBtn}
            </span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleImportFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-slate-500" />
              <span>{t.reviewsDrawer.importJsonBtn}</span>
            </button>

            <button
              type="button"
              disabled={isResetting}
              onClick={() => void handleNewReviewClick()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-slate-500" />
              <span>{t.reviewsDrawer.newReviewBtn}</span>
            </button>
          </div>

          {confirmNew && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2 text-xs text-amber-950">
              <p className="font-medium">{t.reviewsDrawer.confirmNewReviewText}</p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isResetting}
                  onClick={() => void handleNewReviewClick()}
                  className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  {t.reviewsDrawer.confirmNewReviewApply}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmNew(false)}
                  className="px-3 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer"
                >
                  {t.reviewsDrawer.confirmNewReviewCancel}
                </button>
              </div>
            </div>
          )}

          {feedback && (
            <div
              className={`p-2.5 rounded-xl border text-xs space-y-2 ${
                feedback.kind === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              <div className="flex items-start gap-2">
                {feedback.kind === 'success' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                )}
                <span className="font-medium leading-snug">{feedback.text}</span>
              </div>
              {feedback.showExportAction && onExportCurrentJson && (
                <button
                  type="button"
                  onClick={onExportCurrentJson}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-rose-300 bg-white hover:bg-rose-100 text-rose-900 text-[11px] font-semibold cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>{t.reviewsDrawer.exportCurrentJsonBtn}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Liste des revues sauvegardées */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
            {t.reviewsDrawer.savedListTitle} ({reviews.length})
          </div>

          {reviews.length === 0 ? (
            <div className="py-12 px-4 text-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 space-y-1.5">
              <FolderOpen className="w-7 h-7 text-slate-300 mx-auto" />
              <p className="text-xs font-semibold text-slate-700">{t.reviewsDrawer.emptyTitle}</p>
              <p className="text-[11px] text-slate-500 max-w-xs mx-auto leading-relaxed">
                {t.reviewsDrawer.emptyDesc}
              </p>
            </div>
          ) : (
            reviews.map((item) => {
              const isActive = item.id === activeReviewId;
              const isConfirmingDelete = confirmDeleteId === item.id;
              const isConfirmingResume = confirmResumeId === item.id;
              const statsLine = t.reviewsDrawer.statsSummary
                .replace('{hits}', item.summary.pubmedHits.toLocaleString(locale === 'fr' ? 'fr-FR' : 'en-US'))
                .replace('{screened}', String(item.summary.screenedCount))
                .replace('{rob}', String(item.summary.robAssessedCount));

              return (
                <div
                  key={item.id}
                  className={`p-3.5 rounded-xl border space-y-2.5 transition-colors ${
                    isActive
                      ? 'bg-indigo-50/40 border-indigo-200'
                      : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3 className="text-xs font-bold text-slate-900 break-words leading-snug">
                          {item.title}
                        </h3>
                        {isActive && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[10px] font-semibold">
                            {t.reviewsDrawer.activeBadge}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {formatDateTime(item.updatedAt)}
                      </div>
                    </div>

                    <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-semibold whitespace-nowrap shrink-0">
                      {t.reviewsDrawer.stepBadge.replace('{step}', String(item.wizardStep))}
                    </span>
                  </div>

                  <div className="text-[11px] font-mono text-slate-600 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-100">
                    {statsLine}
                  </div>

                  {isConfirmingDelete ? (
                    <div className="flex items-center justify-end gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={Boolean(deletingId)}
                        onClick={() => void handleDeleteReviewConfirm(item.id)}
                        className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
                      >
                        {t.reviewsDrawer.confirmDeleteBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                      >
                        {t.reviewsDrawer.cancelDeleteBtn}
                      </button>
                    </div>
                  ) : isConfirmingResume ? (
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 space-y-2 text-[11px] text-amber-950">
                      <p className="font-medium leading-snug">
                        {isActive
                          ? t.reviewsDrawer.confirmReloadActiveText
                          : t.reviewsDrawer.confirmSwitchReviewText}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isSaving || Boolean(resumingId)}
                          onClick={() => { void handleSaveThenResumeClick(item, isActive); }}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-semibold cursor-pointer"
                        >
                          {t.reviewsDrawer.confirmSaveFirstBtn}
                        </button>
                        <button
                          type="button"
                          disabled={isSaving || Boolean(resumingId)}
                          onClick={() => { void handleResumeClick(item, true); }}
                          className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-semibold cursor-pointer"
                        >
                          {isActive
                            ? t.reviewsDrawer.confirmReloadAnywayBtn
                            : t.reviewsDrawer.confirmOpenWithoutSavingBtn}
                        </button>
                        <button
                          type="button"
                          disabled={isSaving || Boolean(resumingId)}
                          onClick={() => setConfirmResumeId(null)}
                          className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-semibold cursor-pointer"
                        >
                          {t.reviewsDrawer.cancelDeleteBtn}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 pt-0.5 flex-wrap">
                      {isActive && hasUnsavedInActiveNamedReview ? (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            disabled={!canSaveCurrent || isSaving || Boolean(resumingId) || Boolean(deletingId)}
                            onClick={() => { void handleSaveClick(); }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed transition-colors"
                          >
                            <Save className="w-3 h-3" />
                            <span>{t.reviewsDrawer.updateCardBtn}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isSaving || Boolean(resumingId) || Boolean(deletingId)}
                            onClick={() => {
                              setConfirmDeleteId(null);
                              setConfirmResumeId(item.id);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-50 text-amber-900 text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed transition-colors"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>{t.reviewsDrawer.reloadSavedBtn}</span>
                          </button>
                        </div>
                      ) : isActive ? (
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold">
                          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                          <span>{t.reviewsDrawer.openUpToDateBadge}</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(resumingId) || Boolean(deletingId) || isSaving}
                          onClick={() => { void handleResumeClick(item); }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed transition-colors"
                        >
                          <Play className="w-3 h-3" />
                          <span>
                            {resumingId === item.id ? t.reviewsDrawer.resumingBtn : t.reviewsDrawer.resumeBtn}
                          </span>
                        </button>
                      )}

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(exportingId) || Boolean(resumingId)}
                          onClick={() => { void handleExportJson(item); }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-[11px] font-semibold cursor-pointer disabled:cursor-not-allowed transition-colors"
                        >
                          <Download className="w-3 h-3 text-slate-500" />
                          <span>{t.reviewsDrawer.exportJsonBtn}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setConfirmResumeId(null);
                            setConfirmDeleteId(item.id);
                          }}
                          className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 text-slate-500 hover:text-rose-700 cursor-pointer transition-colors"
                          title={t.reviewsDrawer.deleteBtn}
                          aria-label={t.reviewsDrawer.deleteBtn}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
