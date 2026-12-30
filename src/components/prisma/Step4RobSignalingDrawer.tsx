import React, { useMemo, useState } from 'react';
import { AlertTriangle, FileText, RotateCcw } from 'lucide-react';
import type {
  Rob2ArticleEvaluation,
  RobToolKind,
  SignalingAnswer
} from '../../services/localAiService';
import {
  ROB2_DOMAINS,
  ROB2_ITT_SIGNALING_QUESTIONS,
  ROBINS_I_DOMAINS,
  ROBINS_I_SIGNALING_QUESTIONS,
  evaluateRob2FromSignalingQuestions,
  evaluateRobinsIFromSignalingQuestions
} from '../../services/robDecisionEngine';
import { useTranslation } from '../../i18n';

export interface Step4RobSignalingDrawerProps {
  readonly recordKey: string;
  readonly evaluation: Rob2ArticleEvaluation;
  readonly onUpdateSignalingQuestion: (
    recordKey: string,
    questionId: string,
    nextAnswer: SignalingAnswer
  ) => void;
  readonly onSetDomainOverride: (
    recordKey: string,
    domainKey: string,
    judgment: string,
    reason?: string
  ) => void;
  readonly onClearDomainOverride: (recordKey: string, domainKey: string) => void;
}

const SQ_ANSWER_OPTIONS: readonly SignalingAnswer[] = ['Y', 'PY', 'PN', 'N', 'NI'];

export function Step4RobSignalingDrawer({
  recordKey,
  evaluation,
  onUpdateSignalingQuestion,
  onSetDomainOverride,
  onClearDomainOverride
}: Step4RobSignalingDrawerProps) {
  const { locale, t } = useTranslation();
  const [overrideReasons, setOverrideReasons] = useState<Record<string, string>>({});

  const tool: RobToolKind =
    evaluation.tool ?? (evaluation.studyDesign === 'observational' ? 'robins_i' : 'rob2');
  const domains = tool === 'robins_i' ? ROBINS_I_DOMAINS : ROB2_DOMAINS;
  const sqDefs = tool === 'robins_i' ? ROBINS_I_SIGNALING_QUESTIONS : ROB2_ITT_SIGNALING_QUESTIONS;

  const sqById = useMemo(() => {
    const map = new Map<
      string,
      {
        answer: SignalingAnswer;
        quote?: string;
        page?: number | null;
        locationLabel?: string;
        manualOverride?: boolean;
      }
    >();
    for (const sq of evaluation.signalingQuestions || []) {
      map.set(sq.id, sq);
    }
    return map;
  }, [evaluation.signalingQuestions]);

  const rob2Computed = useMemo(
    () =>
      tool === 'rob2'
        ? evaluateRob2FromSignalingQuestions(evaluation.signalingQuestions || [], evaluation.domainOverrides)
        : null,
    [tool, evaluation.signalingQuestions, evaluation.domainOverrides]
  );

  const robinsIComputed = useMemo(
    () =>
      tool === 'robins_i'
        ? evaluateRobinsIFromSignalingQuestions(evaluation.signalingQuestions || [], evaluation.domainOverrides)
        : null,
    [tool, evaluation.signalingQuestions, evaluation.domainOverrides]
  );

  const overrideOptions =
    tool === 'robins_i'
      ? [
          { value: 'low', label: t.step4.robinsILevelLow },
          { value: 'moderate', label: t.step4.robinsILevelModerate },
          { value: 'serious', label: t.step4.robinsILevelSerious },
          { value: 'critical', label: t.step4.robinsILevelCritical },
          { value: 'ni', label: t.step4.robinsILevelNi }
        ]
      : [
          { value: 'low', label: t.step4.robLevelLow },
          { value: 'moderate', label: t.step4.robLevelModerate },
          { value: 'high', label: t.step4.robLevelHigh }
        ];

  const formatJudgmentLabel = (val: string): string => {
    const found = overrideOptions.find((o) => o.value === val);
    return found ? found.label : val;
  };

  const sqTitleByAnswer: Readonly<Record<SignalingAnswer, string>> = {
    Y: t.step4.robSqLabelY,
    PY: t.step4.robSqLabelPY,
    PN: t.step4.robSqLabelPN,
    N: t.step4.robSqLabelN,
    NI: t.step4.robSqLabelNI
  };

  return (
    <div className="p-4 bg-slate-50/90 border-t border-slate-200 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 font-semibold">
            {tool === 'robins_i' ? t.step4.robDrawerToolRobinsILabel : t.step4.robDrawerToolRob2Label}
          </span>
          {evaluation.pdfMeta && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-mono text-[10px]">
              <FileText className="w-3 h-3 text-indigo-600" />
              {evaluation.sourceType === 'fulltext_pmc' ? (
                <>
                  <span>{evaluation.pdfMeta.pmcid || evaluation.pdfMeta.fileName}</span>
                  <span>· {t.step4.pmcDrawerBadge}</span>
                </>
              ) : (
                <>
                  <span>{evaluation.pdfMeta.fileName}</span>
                  <span>· {evaluation.pdfMeta.pageCount} {t.step4.robDrawerPagesUnit}</span>
                </>
              )}
            </span>
          )}
          {evaluation.pdfMeta?.truncated && (
            <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
              {t.step4.robDrawerTruncatedBadge}
            </span>
          )}
        </div>
        <div className="text-[10px] font-mono text-slate-600 bg-white border border-slate-200 rounded-md px-2 py-1">
          {t.step4.robDrawerSqLegend}
        </div>
      </div>

      {evaluation.pdfMeta?.imageOnlyTableCount && evaluation.pdfMeta.imageOnlyTableCount > 0 && (
        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            {t.step4.pmcDrawerImageTableWarn.replace(
              '{n}',
              String(evaluation.pdfMeta.imageOnlyTableCount)
            )}
          </span>
        </div>
      )}

      {evaluation.justification && (
        <div className="p-2.5 rounded-lg bg-white border border-slate-200 text-xs text-slate-700 leading-relaxed">
          <span className="font-semibold text-slate-900 mr-1.5">
            {t.step4.robDrawerJustificationTitle}
          </span>
          <span>{evaluation.justification}</span>
        </div>
      )}

      {rob2Computed?.multipleSomeConcernsWarning && (
        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>{t.step4.robDrawerMultiConcernsWarn}</span>
        </div>
      )}

      <div className="space-y-3">
        {domains.map((dom) => {
          const domQuestions = sqDefs.filter((sq) => sq.domain === dom.id);
          const override = evaluation.domainOverrides?.[dom.id];
          const computedVal =
            tool === 'robins_i'
              ? robinsIComputed?.computedDomains[dom.id as keyof typeof robinsIComputed.computedDomains] ?? 'ni'
              : rob2Computed?.computedDomains[dom.id as keyof typeof rob2Computed.computedDomains] ?? 'moderate';
          const effectiveVal = override ? override.judgment : computedVal;

          return (
            <div key={dom.id} className="rounded-lg bg-white border border-slate-200 p-3 space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-100">
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-slate-900">
                    {locale === 'en' ? dom.fullLabelEn : dom.fullLabelFr}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                    <span>
                      {t.step4.robDrawerComputedLabel}{' '}
                      <strong className="text-slate-900">{formatJudgmentLabel(computedVal)}</strong>
                    </span>
                    {override && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                        {t.step4.robDrawerOverriddenBadge} ({formatJudgmentLabel(override.judgment)})
                        {override.reason ? ` — ${override.reason}` : ''}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-slate-500 font-medium">{t.step4.robDrawerOverrideLabel}</span>
                  <select
                    value={effectiveVal}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      if (nextVal === computedVal && override) {
                        onClearDomainOverride(recordKey, dom.id);
                      } else if (nextVal !== computedVal || override) {
                        onSetDomainOverride(
                          recordKey,
                          dom.id,
                          nextVal,
                          overrideReasons[dom.id] || override?.reason
                        );
                      }
                    }}
                    className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-800"
                  >
                    {overrideOptions.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={overrideReasons[dom.id] ?? override?.reason ?? ''}
                    onChange={(e) => {
                      const nextReason = e.target.value;
                      setOverrideReasons((prev) => ({ ...prev, [dom.id]: nextReason }));
                      if (override) {
                        onSetDomainOverride(recordKey, dom.id, override.judgment, nextReason);
                      }
                    }}
                    onBlur={() => {
                      if (override) {
                        onSetDomainOverride(
                          recordKey,
                          dom.id,
                          override.judgment,
                          overrideReasons[dom.id]
                        );
                      }
                    }}
                    placeholder={t.step4.robDrawerOverrideReasonPlaceholder}
                    className="w-36 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700"
                  />
                  {override && (
                    <button
                      type="button"
                      onClick={() => onClearDomainOverride(recordKey, dom.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-semibold cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{t.step4.robDrawerResetOverrideBtn}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                {domQuestions.map((sq) => {
                  const ansRecord = sqById.get(sq.id);
                  const currentAns: SignalingAnswer = ansRecord?.answer ?? 'NI';
                  return (
                    <div
                      key={sq.id}
                      className="flex flex-col md:flex-row md:items-start justify-between gap-2 p-2 rounded-md bg-slate-50/70 border border-slate-100"
                    >
                      <div className="space-y-1 flex-1">
                        <div className="text-[11px] text-slate-800">
                          <span className="font-mono font-bold text-indigo-700 mr-1.5">{sq.id}</span>
                          <span>{locale === 'en' ? sq.labelEn : sq.labelFr}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          {ansRecord?.quote ? (
                            <span className="italic text-slate-600">« {ansRecord.quote} »</span>
                          ) : (
                            <span className="text-slate-400 italic">{t.step4.robDrawerNoQuote}</span>
                          )}
                          {typeof ansRecord?.page === 'number' && ansRecord.page > 0 ? (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono text-[10px] font-semibold">
                              {t.step4.robDrawerPageBadge.replace('{p}', String(ansRecord.page))}
                            </span>
                          ) : ansRecord?.locationLabel ? (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono text-[10px] font-semibold">
                              {ansRecord.locationLabel}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="inline-flex items-center gap-1 shrink-0">
                        {SQ_ANSWER_OPTIONS.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            title={sqTitleByAnswer[opt]}
                            aria-pressed={currentAns === opt}
                            onClick={() => onUpdateSignalingQuestion(recordKey, sq.id, opt)}
                            className={`px-2 py-1 rounded text-[10px] font-mono font-bold border cursor-pointer transition-all ${
                              currentAns === opt
                                ? 'bg-indigo-600 text-white border-indigo-700 ring-2 ring-indigo-300 shadow-2xs'
                                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
