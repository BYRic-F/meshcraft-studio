import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Info,
  RefreshCw,
  Sparkles
} from 'lucide-react';
import type { MappedBlock, PicoInputs, PipelineSettings } from '../services/multiAgentWorkflow';
import {
  PROSPERO_WORD_LIMITS,
  ProsperoDraftRecord,
  ProsperoReviewProgress,
  ProsperoWordLimit,
  buildDeterministicProsperoData,
  countWords,
  generateProsperoEnglishDraft,
  isWithinProsperoWordLimit,
  resolveEffectiveProsperoComparatorMode
} from '../services/prosperoService';
import { downloadProsperoSearchStrategyPdf } from '../services/prosperoPdfExport';
import { downloadProsperoGuideDocx } from '../services/docxExportService';
import { isOpenAiSecretConfigured } from '../services/secretsService';
import { mapErrorToUserMessage } from '../services/localAiService';
import { useAuth } from '../contexts/AuthContext';
import { useTranslation } from '../i18n';

export interface ProsperoPrepPanelProps {
  readonly picoInputs: PicoInputs;
  readonly rawClinicalQuestion?: string;
  readonly settings?: PipelineSettings;
  readonly mappedBlocks: readonly MappedBlock[];
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly reviewProgress: ProsperoReviewProgress;
  readonly prosperoDraft?: ProsperoDraftRecord | null;
  readonly onProsperoDraftChange?: (draft: ProsperoDraftRecord | null) => void;
}

export default function ProsperoPrepPanel({
  picoInputs,
  rawClinicalQuestion,
  settings,
  mappedBlocks,
  pubmedQuery,
  embaseQuery,
  cochraneQuery,
  reviewProgress,
  prosperoDraft,
  onProsperoDraftChange
}: ProsperoPrepPanelProps) {
  const { t } = useTranslation();
  const { secretsStatus } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [isGeneratingDraft, setIsGeneratingDraft] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isExportingDocx, setIsExportingDocx] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const deterministic = useMemo(
    () =>
      buildDeterministicProsperoData({
        picoInputs,
        rawClinicalQuestion,
        settings,
        mappedBlocks,
        pubmedQuery,
        embaseQuery,
        cochraneQuery,
        reviewProgress
      }),
    [picoInputs, rawClinicalQuestion, settings, mappedBlocks, pubmedQuery, embaseQuery, cochraneQuery, reviewProgress]
  );

  const draftAbortRef = useRef<AbortController | null>(null);
  const latestFingerprintRef = useRef<string>(deterministic.sourceFingerprint);

  useEffect(() => {
    latestFingerprintRef.current = deterministic.sourceFingerprint;
    if (draftAbortRef.current) {
      draftAbortRef.current.abort();
      draftAbortRef.current = null;
      setIsGeneratingDraft(false);
    }
  }, [deterministic.sourceFingerprint]);

  useEffect(() => {
    return () => {
      draftAbortRef.current?.abort();
      draftAbortRef.current = null;
    };
  }, []);

  const isDraftStale = Boolean(
    prosperoDraft && prosperoDraft.sourceFingerprint !== deterministic.sourceFingerprint
  );
  const hasApiKey = Boolean(secretsStatus?.openai.configured || isOpenAiSecretConfigured());

  const handleCopy = (value: string, id: string) => {
    if (!value) return;
    navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
  };

  const handleDownloadPdf = async () => {
    if (isExportingPdf) return;
    setIsExportingPdf(true);
    setPanelError(null);
    try {
      await downloadProsperoSearchStrategyPdf({
        deterministic,
        aiDraft: prosperoDraft,
        picoInputs,
        settings
      });
    } catch (err: unknown) {
      setPanelError(mapErrorToUserMessage(err));
    } finally {
      setIsExportingPdf(false);
    }
  };

  const handleGenerateAiDraft = async () => {
    if (isGeneratingDraft) return;
    if (!hasApiKey) {
      setPanelError(t.prospero.missingApiKeyWarning);
      return;
    }
    draftAbortRef.current?.abort();
    const controller = new AbortController();
    draftAbortRef.current = controller;
    const expectedFingerprint = deterministic.sourceFingerprint;

    setIsGeneratingDraft(true);
    setPanelError(null);
    try {
      const nextDraft = await generateProsperoEnglishDraft(
        {
          picoInputs,
          rawClinicalQuestion,
          settings,
          mappedBlocks,
          pubmedQuery,
          embaseQuery,
          cochraneQuery,
          reviewProgress
        },
        controller.signal
      );
      if (controller.signal.aborted || latestFingerprintRef.current !== expectedFingerprint) {
        return;
      }
      onProsperoDraftChange?.(nextDraft);
    } catch (err: unknown) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setPanelError(mapErrorToUserMessage(err));
      }
    } finally {
      if (draftAbortRef.current === controller) {
        draftAbortRef.current = null;
        setIsGeneratingDraft(false);
      }
    }
  };

  const handleExportDocx = async () => {
    if (isExportingDocx) return;
    setIsExportingDocx(true);
    try {
      await downloadProsperoGuideDocx(deterministic, prosperoDraft);
    } finally {
      setIsExportingDocx(false);
    }
  };

  const renderWordBadge = (text: string, limit: ProsperoWordLimit) => {
    const words = countWords(text);
    const ok = isWithinProsperoWordLimit(text, limit);
    const cls =
      words === 0 && limit.min > 0
        ? 'bg-slate-100 text-slate-600 border-slate-200'
        : ok
          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
          : words > limit.max
            ? 'bg-rose-50 text-rose-700 border-rose-200'
            : 'bg-amber-50 text-amber-800 border-amber-200';
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${cls}`}>
        {words} {t.prospero.wordsUnit} ({limit.min}–{limit.max})
      </span>
    );
  };

  const renderTextField = (
    fieldId: string,
    label: string,
    value: string,
    limit?: ProsperoWordLimit,
    helperBelow?: string
  ) => {
    const hasValue = value.trim().length > 0;
    const isOptionalField = limit ? limit.min === 0 : false;
    const emptyText =
      prosperoDraft && isOptionalField
        ? t.prospero.optionalEmptyAfterAi
        : t.prospero.aiPendingPlaceholder;

    return (
      <div className="p-3 rounded-xl bg-slate-50/80 border border-slate-200/80 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-bold text-slate-800">{label}</span>
          <div className="flex items-center gap-1.5">
            {limit && renderWordBadge(value, limit)}
            <button
              type="button"
              disabled={!hasValue}
              onClick={() => handleCopy(value, fieldId)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-[10px] font-semibold text-slate-700 cursor-pointer"
            >
              {copiedId === fieldId ? (
                <>
                  <Check className="w-3 h-3 text-emerald-600" />
                  <span className="text-emerald-700">{t.prospero.copiedBtn}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3 text-slate-500" />
                  <span>{t.prospero.copyBtn}</span>
                </>
              )}
            </button>
          </div>
        </div>
        {hasValue ? (
          <p className="text-xs text-slate-800 leading-relaxed whitespace-pre-wrap">{value}</p>
        ) : (
          <p className="text-xs text-slate-400 italic">{emptyText}</p>
        )}
        {helperBelow && (
          <p className="text-[11px] text-slate-500 leading-snug pt-0.5">{helperBelow}</p>
        )}
      </div>
    );
  };

  const renderTagsField = (fieldId: string, label: string, tags: readonly string[]) => {
    const joined = tags.join('; ');
    return (
      <div className="p-3 rounded-xl bg-slate-50/80 border border-slate-200/80 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-bold text-slate-800">
            {label} ({tags.length})
          </span>
          <button
            type="button"
            disabled={tags.length === 0}
            onClick={() => handleCopy(joined, fieldId)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-[10px] font-semibold text-slate-700 cursor-pointer"
          >
            {copiedId === fieldId ? (
              <>
                <Check className="w-3 h-3 text-emerald-600" />
                <span className="text-emerald-700">{t.prospero.copiedBtn}</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3 text-slate-500" />
                <span>{t.prospero.copyListBtn}</span>
              </>
            )}
          </button>
        </div>
        {tags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-medium text-slate-800"
              >
                {tag}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-400 italic">-</p>
        )}
      </div>
    );
  };

  const f = prosperoDraft?.fields;
  const conditionTags =
    f && f.conditionTags.length > 0 ? f.conditionTags : deterministic.section1.defaultConditionTags;
  const interventionTags =
    f && f.interventionTags.length > 0
      ? f.interventionTags
      : deterministic.section2.defaultInterventionTags;
  const comparatorTags =
    f && f.comparatorTags.length > 0
      ? f.comparatorTags
      : deterministic.section2.defaultComparatorTags;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-xs">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full px-5 py-3.5 bg-slate-50/70 hover:bg-slate-100/70 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-800 cursor-pointer"
      >
        <div className="flex flex-wrap items-center gap-2">
          <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
          <span>{t.prospero.accordionTitle}</span>
          {prosperoDraft ? (
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                isDraftStale
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              }`}
            >
              {isDraftStale ? t.prospero.badgeStale : t.prospero.badgeReady}
            </span>
          ) : (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
              {t.prospero.badgeDeterministicOnly}
            </span>
          )}
        </div>
        {isOpen ? (
          <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
        ) : (
          <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
        )}
      </button>

      {isOpen && (
        <div className="p-5 border-t border-slate-200 space-y-5">
          {deterministic.section10.hasProspectiveWarning && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-950">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-bold">{t.prospero.prospectiveWarningTitle}</div>
                <p className="leading-relaxed">{t.prospero.prospectiveWarningBody}</p>
              </div>
            </div>
          )}

          {isDraftStale && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 flex items-start gap-2 text-xs text-amber-900">
              <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{t.prospero.staleDraftNotice}</span>
            </div>
          )}

          {!hasApiKey && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex items-start gap-2 text-xs text-slate-700">
              <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
              <span>{t.prospero.missingApiKeyWarning}</span>
            </div>
          )}

          {panelError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-800">
              {panelError}
            </div>
          )}

          {/* 2. Barre d'actions allégée (3 actions principales) */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isExportingPdf}
              onClick={() => void handleDownloadPdf()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100/70 disabled:opacity-50 text-indigo-800 text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isExportingPdf ? t.prospero.downloadingPdfBtn : t.prospero.downloadPdfBtn}</span>
            </button>

            <button
              type="button"
              disabled={isGeneratingDraft || !hasApiKey}
              onClick={() => void handleGenerateAiDraft()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold shadow-2xs cursor-pointer"
            >
              {isGeneratingDraft ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>
                {isGeneratingDraft
                  ? t.prospero.generatingAiBtn
                  : prosperoDraft
                    ? t.prospero.regenerateAiBtn
                    : t.prospero.generateAiBtn}
              </span>
            </button>

            <button
              type="button"
              disabled={isExportingDocx}
              onClick={() => void handleExportDocx()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-500" />
              <span>{isExportingDocx ? t.prospero.exportingDocxBtn : t.prospero.exportDocxBtn}</span>
            </button>
          </div>

          {/* 3. Les 12 sections PROSPERO dans l'ordre officiel */}
          <div className="space-y-4">
            {/* Section 1 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3">
              <h3 className="text-xs font-bold text-slate-900">{t.prospero.sec1Title}</h3>
              {renderTextField('s1-title', 'Review title (EN)', f?.reviewTitle || '', PROSPERO_WORD_LIMITS.reviewTitle)}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Review type</span>
                  <span className="text-slate-800">{deterministic.section1.reviewType}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Country</span>
                  <span className="text-slate-800">{deterministic.section1.country}</span>
                </div>
              </div>
              {renderTagsField('s1-cond-tags', 'Condition or domain tags (HeTOP/NCBI)', conditionTags)}
              {renderTextField('s1-cond-clar', 'Condition clarification', f?.conditionClarification || '', PROSPERO_WORD_LIMITS.conditionClarification)}
              {renderTextField('s1-rationale', 'Rationale (template)', f?.rationaleTemplate || '', PROSPERO_WORD_LIMITS.rationaleTemplate)}
              {renderTextField('s1-objectives', 'Review objectives', f?.reviewObjectives || '', PROSPERO_WORD_LIMITS.reviewObjectives)}
              {renderTagsField('s1-topic-tags', 'Keywords (PROSPERO indexing terms)', f?.topicTags || [])}
            </div>

            {/* Section 2 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3">
              <h3 className="text-xs font-bold text-slate-900">{t.prospero.sec2Title}</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {renderTextField('s2-pop-inc', 'Population - Inclusion', f?.populationInclusion || '', PROSPERO_WORD_LIMITS.populationInclusion)}
                {renderTextField('s2-pop-exc', 'Population - Exclusion', f?.populationExclusion || '', PROSPERO_WORD_LIMITS.populationExclusion)}
              </div>
              {renderTagsField('s2-int-tags', 'Intervention / Exposure tags', interventionTags)}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {renderTextField('s2-int-inc', 'Intervention / Exposure - Inclusion', f?.interventionInclusion || '', PROSPERO_WORD_LIMITS.interventionInclusion)}
                {renderTextField('s2-int-exc', 'Intervention / Exposure - Exclusion', f?.interventionExclusion || '', PROSPERO_WORD_LIMITS.interventionExclusion)}
              </div>
              {(() => {
                const effectiveComparator = resolveEffectiveProsperoComparatorMode(deterministic, prosperoDraft);
                return (
                  <>
                    <div className="p-2.5 rounded-lg bg-indigo-50/50 border border-indigo-200 text-xs">
                      <span className="font-semibold text-indigo-950 block">Comparator radio</span>
                      <span className="text-indigo-900">{effectiveComparator.comparatorMode}</span>
                    </div>
                    {effectiveComparator.hasComparator && (
                      <>
                        {renderTagsField('s2-comp-tags', 'Comparator tags', comparatorTags)}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {renderTextField('s2-comp-inc', 'Comparator - Inclusion', f?.comparatorInclusion || '', PROSPERO_WORD_LIMITS.comparatorInclusion)}
                          {renderTextField('s2-comp-exc', 'Comparator - Exclusion', f?.comparatorExclusion || '', PROSPERO_WORD_LIMITS.comparatorExclusion)}
                        </div>
                      </>
                    )}
                  </>
                );
              })()}
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                <span className="font-semibold text-slate-700 block">Study design checkboxes</span>
                <div className="flex flex-wrap gap-1.5">
                  {deterministic.section2.studyDesignCheckboxes.map((cb) => (
                    <span key={cb} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      {cb}
                    </span>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {renderTextField('s2-sd-inc', 'Study designs included', f?.studyDesignIncluded || '', PROSPERO_WORD_LIMITS.studyDesignIncluded)}
                {renderTextField('s2-sd-exc', 'Study designs excluded', f?.studyDesignExcluded || '', PROSPERO_WORD_LIMITS.studyDesignExcluded)}
              </div>
              {renderTextField(
                's2-context',
                'Context',
                f?.context || '',
                PROSPERO_WORD_LIMITS.context,
                t.prospero.contextAdjustmentHint
              )}
            </div>

            {/* Section 3 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-2.5 text-xs">
              <h3 className="font-bold text-slate-900">{t.prospero.sec3Title}</h3>
              <p className="text-slate-700">
                <span className="font-semibold">{t.prospero.sec3RecommendationLabel} </span>
                <span className="text-emerald-700 font-semibold">{deterministic.section3.similarRecordsRecommendation}</span>
                {' '}- {t.prospero.sec3NeverRefuseNote}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                <span className="font-mono text-[11px] text-slate-700 break-words">
                  {deterministic.section3.antecedentQueryTerms || '-'}
                </span>
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={!deterministic.section3.antecedentQueryTerms}
                    onClick={() => handleCopy(deterministic.section3.antecedentQueryTerms, 'antecedent')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-700 text-[11px] font-semibold cursor-pointer"
                  >
                    {copiedId === 'antecedent' ? (
                      <Check className="w-3 h-3 text-emerald-600" />
                    ) : (
                      <Copy className="w-3 h-3 text-slate-500" />
                    )}
                    <span>
                      {copiedId === 'antecedent' ? t.prospero.copiedBtn : t.prospero.copyAntecedentBtn}
                    </span>
                  </button>
                  <a
                    href={deterministic.section3.prosperoPortalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-700 text-[11px] font-semibold"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>{t.prospero.openProsperoBtn}</span>
                  </a>
                </div>
              </div>
            </div>

            {/* Sections 4 & 5 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-slate-200 p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-bold text-slate-900">{t.prospero.sec4Title}</h3>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600">
                    {t.prospero.teamInputLabel}
                  </span>
                </div>
                <p className="text-slate-600 leading-relaxed">{t.prospero.sec4Body}</p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-bold text-slate-900">{t.prospero.sec5Title}</h3>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600">
                    {t.prospero.teamInputLabel}
                  </span>
                </div>
                <p className="text-slate-600 leading-relaxed">{t.prospero.sec5Body}</p>
              </div>
            </div>

            {/* Section 6 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3 text-xs">
              <h3 className="font-bold text-slate-900">{t.prospero.sec6Title}</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                  <span className="font-semibold text-slate-700 block">Published / unpublished</span>
                  <span className="text-slate-800 block">{deterministic.section6.unpublishedStudies.join(' ; ')}</span>
                  <span className="text-[11px] text-slate-500 block leading-snug">
                    {deterministic.section6.unpublishedOptionalNote}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Main sources</span>
                  <span className="text-slate-800">{deterministic.section6.mainSources.join(', ') || '-'}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Language restrictions</span>
                  <span className="text-slate-800">{deterministic.section6.languageRestrictions}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Date restrictions</span>
                  <span className="text-slate-800">{deterministic.section6.dateRestrictions}</span>
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-indigo-50/50 border border-indigo-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-indigo-950 block">Link to search strategy</span>
                  <span className="text-indigo-900">{deterministic.section6.linkToSearchStrategy}</span>
                </div>
                <button
                  type="button"
                  disabled={isExportingPdf}
                  onClick={() => void handleDownloadPdf()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-indigo-300 text-indigo-800 text-[11px] font-semibold hover:bg-indigo-50 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>{t.prospero.downloadPdfBtn}</span>
                </button>
              </div>
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                <span className="font-semibold text-slate-700 block">Selection process (radio)</span>
                <span className="text-slate-800">{deterministic.section6.selectionProcess}</span>
              </div>
              {renderTextField(
                's6-selection-note',
                'Selection process - optional details (EN)',
                deterministic.section6.selectionProcessNote,
                PROSPERO_WORD_LIMITS.selectionProcessNote
              )}
            </div>

            {/* Section 7 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3 text-xs">
              <h3 className="font-bold text-slate-900">{t.prospero.sec7Title}</h3>
              <p className="text-slate-600">{t.prospero.sec7ExtractionNote}</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Risk of bias tools</span>
                  <span className="text-slate-800">{deterministic.section7.tools.join(' + ')}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Assessors</span>
                  <span className="text-slate-800">{deterministic.section7.assessors}</span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {renderTextField(
                  's7-reporting-bias',
                  'Reporting bias assessment (optional EN)',
                  deterministic.section7.reportingBiasNote,
                  PROSPERO_WORD_LIMITS.reportingBiasNote
                )}
                {renderTextField(
                  's7-grade',
                  'Certainty assessment / GRADE (optional EN)',
                  deterministic.section7.certaintyAssessmentNote,
                  PROSPERO_WORD_LIMITS.certaintyAssessmentNote
                )}
              </div>
            </div>

            {/* Section 8 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3">
              <h3 className="text-xs font-bold text-slate-900">{t.prospero.sec8Title}</h3>
              {renderTextField('s8-main', 'Main outcomes', f?.mainOutcomes || '', PROSPERO_WORD_LIMITS.mainOutcomes)}
              {renderTextField('s8-add', 'Additional outcomes (optional)', f?.additionalOutcomes || '', PROSPERO_WORD_LIMITS.additionalOutcomes)}
            </div>

            {/* Section 9 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3 text-xs">
              <h3 className="font-bold text-slate-900">{t.prospero.sec9Title}</h3>
              <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <span className="font-semibold text-slate-700 block">Recommended option</span>
                <span className="text-emerald-700 font-semibold block">
                  {deterministic.section9.recommendedSynthesisOption}
                </span>
                <span className="text-[11px] text-slate-500 block leading-snug">
                  {t.prospero.sec9RecommendationHint}
                </span>
              </div>
              {renderTextField(
                's9-synthesis',
                'Planned data synthesis template (Cochrane + SWiM, EN)',
                deterministic.section9.plannedSynthesisNote,
                PROSPERO_WORD_LIMITS.plannedSynthesisNote
              )}
            </div>

            {/* Section 10 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3 text-xs">
              <h3 className="font-bold text-slate-900">{t.prospero.sec10Title}</h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {(
                  [
                    ['Pilot work', deterministic.section10.stages.pilotWork],
                    ['Formal searching', deterministic.section10.stages.formalSearching],
                    ['Screening', deterministic.section10.stages.screening],
                    ['Data extraction', deterministic.section10.stages.dataExtraction],
                    ['Risk of bias', deterministic.section10.stages.riskOfBias],
                    ['Data synthesis', deterministic.section10.stages.dataSynthesis]
                  ] as const
                ).map(([stageLabel, stageVal]) => (
                  <div key={stageLabel} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                    <span className="text-[10px] font-semibold text-slate-500 block">{stageLabel}</span>
                    <span
                      className={`font-semibold ${
                        stageVal === 'Completed'
                          ? 'text-emerald-700'
                          : stageVal === 'Started'
                            ? 'text-amber-700'
                            : 'text-slate-700'
                      }`}
                    >
                      {stageVal}
                    </span>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Review status</span>
                  <span className="text-slate-800">{deterministic.section10.status}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="font-semibold text-slate-700 block">Publication intent</span>
                  <span className="text-slate-800">
                    {deterministic.section10.publicationIntent} ({deterministic.section10.suggestedLanguages.join(', ')})
                  </span>
                </div>
              </div>
            </div>

            {/* Section 11 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-slate-900">{t.prospero.sec11Title}</h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600">
                  {t.prospero.teamInputLabel}
                </span>
              </div>
              <p className="text-slate-600 leading-relaxed">{t.prospero.sec11Body}</p>
            </div>

            {/* Section 12 */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3 text-xs">
              <h3 className="font-bold text-slate-900">{t.prospero.sec12Title}</h3>
              {renderTextField(
                's12-orig-lang',
                'Original language note (French working title)',
                deterministic.section12.originalLanguageNote,
                PROSPERO_WORD_LIMITS.originalLanguageNote
              )}
              <p className="text-slate-600">{t.prospero.sec12CoiNote}</p>
              {renderTagsField(
                's12-mesh',
                'Validated MeSH Headings (Section 12.3 · excluding NOT)',
                deterministic.section12.meshHeadings
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
