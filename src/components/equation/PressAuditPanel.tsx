import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Info,
  Pill,
  RefreshCw,
  X,
  XCircle
} from 'lucide-react';
import type {
  MappedBlock,
  VerifiedRemovableConceptSuggestion
} from '../../services/multiAgentWorkflow';
import type { PharmaClassLookupResult } from '../../services/pharmaExpansionService';
import type {
  MeshDescriptorItem,
  PartitionedAuditObservations,
  RefinementCtaStateResult
} from '../../services/rustEngineService';
import { useTranslation } from '../../i18n';
import type { EquationCritiqueReportInput } from './equationHelpers';

export interface PressAuditPanelProps {
  readonly critiqueReport: EquationCritiqueReportInput;
  readonly isAiAuditStale: boolean;
  readonly isRunningAiAudit: boolean;
  readonly isUpdatingQuery?: boolean;
  readonly isRefiningAudit?: boolean;
  readonly refinementCta: RefinementCtaStateResult;
  readonly partitionedObservations: PartitionedAuditObservations;
  readonly editorialRecommendations: readonly string[];
  readonly editorialObservationTexts: readonly string[];
  readonly editorialDecisionItems: readonly string[];
  readonly activeIBlockIdx: number;
  readonly effectiveVerifiedPharmaSuggestions: readonly PharmaClassLookupResult[];
  readonly verifiedRemovableConcepts: readonly VerifiedRemovableConceptSuggestion[];
  readonly showAddPharmaClassShortcut: boolean;
  readonly showDisableOutcomeShortcut: boolean;
  readonly showDisableComparatorShortcut: boolean;
  readonly onRunAiAudit?: () => void | Promise<void>;
  readonly onBackToStep1?: () => void;
  readonly handleSelectPharmaClassToAdd: (blockIdx: number, cls: PharmaClassLookupResult) => void;
  readonly handleRemoveDescriptor: (blockIdx: number, desc: MeshDescriptorItem) => void;
  readonly handleOpenPharmaClassPickerFromEditorial: () => void;
  readonly handleToggleAxisActive: (picoType: MappedBlock['picoType'], nextActive: boolean) => void;
}

export function PressAuditPanel({
  critiqueReport,
  isAiAuditStale,
  isRunningAiAudit,
  isUpdatingQuery,
  isRefiningAudit,
  refinementCta,
  partitionedObservations,
  editorialRecommendations,
  editorialObservationTexts,
  editorialDecisionItems,
  activeIBlockIdx,
  effectiveVerifiedPharmaSuggestions,
  verifiedRemovableConcepts,
  showAddPharmaClassShortcut,
  showDisableOutcomeShortcut,
  showDisableComparatorShortcut,
  onRunAiAudit,
  onBackToStep1,
  handleSelectPharmaClassToAdd,
  handleRemoveDescriptor,
  handleOpenPharmaClassPickerFromEditorial,
  handleToggleAxisActive
}: PressAuditPanelProps) {
  const { t } = useTranslation();

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
      <p className="text-[11px] text-slate-500 leading-relaxed flex items-start gap-1.5 pb-2.5 border-b border-slate-100">
        <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
        <span>{t.step2.auditMotherStrategyScopeHint}</span>
      </p>
      {critiqueReport.pressBreakdown && critiqueReport.pressBreakdown.length > 0 && (
        <div className="space-y-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
            {t.step2.pressBreakdownTitle}
          </h3>
          <div className="flex flex-wrap gap-2">
            {critiqueReport.pressBreakdown.map((item) => (
              <span
                key={item.id}
                title={item.detail}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold ${
                  item.status === 'ok'
                    ? 'bg-emerald-50/70 text-emerald-800 border-emerald-200'
                    : item.status === 'warning'
                      ? 'bg-amber-50/80 text-amber-900 border-amber-200'
                      : 'bg-rose-50/80 text-rose-800 border-rose-200'
                }`}
              >
                {item.status === 'ok' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                ) : item.status === 'warning' ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                ) : (
                  <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                )}
                <span>{item.label}</span>
              </span>
            ))}
          </div>
          {critiqueReport.pressBreakdown.some((item) => item.status !== 'ok') && (
            <div className="space-y-1.5 pt-0.5">
              {critiqueReport.pressBreakdown
                .filter((item) => item.status !== 'ok')
                .map((item) => (
                  <div
                    key={`${item.id}-detail`}
                    className={`px-3 py-1.5 rounded-lg border text-[11px] leading-snug ${
                      item.status === 'warning'
                        ? 'bg-amber-50/60 border-amber-200 text-amber-900'
                        : 'bg-rose-50/60 border-rose-200 text-rose-900'
                    }`}
                  >
                    <span className="font-semibold">{item.label} :</span> {item.detail}
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              {t.step2.auditObservationsTitle}
            </h3>
            {isAiAuditStale && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium">
                <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                <span>{t.step2.aiAuditStaleHint}</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            {critiqueReport.evaluatorModel && (
              <span className="text-[11px] font-medium text-slate-500">
                {critiqueReport.evaluatorModel}
              </span>
            )}
            {onRunAiAudit &&
              refinementCta.state !== 'refresh_pubmed_and_audit' &&
              refinementCta.state !== 're_audit' && (
                <button
                  type="button"
                  disabled={Boolean(isRunningAiAudit || isUpdatingQuery || isRefiningAudit)}
                  onClick={() => void onRunAiAudit()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100/80 disabled:opacity-60 text-indigo-700 text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${isRunningAiAudit ? 'animate-spin' : ''}`} />
                  <span>
                    {isRunningAiAudit ? t.step2.rerunningAiAuditBtn : t.step2.rerunAiAuditBtn}
                  </span>
                </button>
              )}
          </div>
        </div>

        {isAiAuditStale && (
          <div className="px-3 py-2 rounded-lg bg-amber-50/80 border border-amber-200 text-[11px] text-amber-900 flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>{t.step2.staleAuditPreservedBanner}</span>
          </div>
        )}

        <div className={`space-y-3 transition-opacity ${isAiAuditStale ? 'opacity-75' : ''}`}>
          {/* Zone 1 : Encart ambre « Décision méthodologique requise » (0 doublon dans la liste principale) */}
          {(editorialDecisionItems.length > 0 ||
            effectiveVerifiedPharmaSuggestions.length > 0 ||
            verifiedRemovableConcepts.length > 0) && (
            <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200 space-y-2.5">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-950">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>{t.step2.editorialDecisionPanelTitle}</span>
                </div>
                <p className="text-[11px] text-amber-900/90 leading-relaxed">
                  {t.step2.editorialDecisionPanelHint}
                </p>
                {refinementCta.state === 'editorial_decision_required' && (
                  <p className="text-[11px] text-amber-950 font-medium leading-relaxed">
                    {t.step2.editorialDecisionReadyHint}
                  </p>
                )}
              </div>

              {/* Actions concrètes vérifiées en tête d'encart */}
              {(effectiveVerifiedPharmaSuggestions.length > 0 ||
                verifiedRemovableConcepts.length > 0 ||
                showAddPharmaClassShortcut ||
                showDisableOutcomeShortcut ||
                showDisableComparatorShortcut ||
                onBackToStep1) && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {activeIBlockIdx >= 0 &&
                    effectiveVerifiedPharmaSuggestions.map((cls) => (
                      <button
                        key={`suggested-pharma-${cls.meshUi}`}
                        type="button"
                        disabled={Boolean(isUpdatingQuery || isRefiningAudit || isRunningAiAudit)}
                        onClick={() => handleSelectPharmaClassToAdd(activeIBlockIdx, cls)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-[11px] font-semibold transition-colors cursor-pointer shadow-2xs"
                      >
                        <Pill className="w-3 h-3 shrink-0" />
                        <span>
                          {t.step2.editorialSuggestedPharmaChip
                            .replace('{label}', cls.labelFr || cls.meshLabel)
                            .replace('{count}', String(cls.molecules.length))}
                        </span>
                      </button>
                    ))}

                  {verifiedRemovableConcepts.map((item) => (
                    <button
                      key={`removable-${item.axis}-${item.meshId || item.descriptor}`}
                      type="button"
                      disabled={Boolean(isUpdatingQuery || isRefiningAudit || isRunningAiAudit)}
                      onClick={() => handleRemoveDescriptor(item.blockIdx, item.descriptorItem)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 disabled:opacity-60 border border-rose-300 text-rose-900 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      <X className="w-3 h-3 shrink-0" />
                      <span>
                        {t.step2.editorialShortcutRemoveDescriptorBtn
                          .replace('{label}', item.descriptor)
                          .replace('{axis}', item.axis)}
                      </span>
                    </button>
                  ))}

                  {showAddPharmaClassShortcut && (
                    <button
                      type="button"
                      disabled={Boolean(isUpdatingQuery || isRefiningAudit)}
                      onClick={handleOpenPharmaClassPickerFromEditorial}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg disabled:opacity-60 text-[11px] font-semibold transition-colors cursor-pointer ${
                        effectiveVerifiedPharmaSuggestions.length > 0
                          ? 'bg-white hover:bg-indigo-50 border border-indigo-300 text-indigo-800'
                          : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                      }`}
                    >
                      <Pill className="w-3 h-3" />
                      <span>{t.step2.editorialShortcutAddPharmaClassBtn}</span>
                    </button>
                  )}

                  {showDisableOutcomeShortcut && (
                    <button
                      type="button"
                      disabled={Boolean(isUpdatingQuery || isRefiningAudit)}
                      onClick={() => handleToggleAxisActive('O', false)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200/80 disabled:opacity-60 border border-amber-300 text-amber-950 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      <span>{t.step2.editorialShortcutDisableOutcomeBtn}</span>
                    </button>
                  )}

                  {showDisableComparatorShortcut && (
                    <button
                      type="button"
                      disabled={Boolean(isUpdatingQuery || isRefiningAudit)}
                      onClick={() => handleToggleAxisActive('C', false)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200/80 disabled:opacity-60 border border-amber-300 text-amber-950 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      <span>{t.step2.editorialShortcutDisableComparatorBtn}</span>
                    </button>
                  )}

                  {onBackToStep1 && (
                    <button
                      type="button"
                      disabled={Boolean(isUpdatingQuery || isRefiningAudit)}
                      onClick={onBackToStep1}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-amber-50 disabled:opacity-60 border border-amber-300/80 text-amber-950 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      <ArrowLeft className="w-3 h-3" />
                      <span>{t.step2.editorialShortcutEditPicoBtn}</span>
                    </button>
                  )}
                </div>
              )}

              {/* Pistes d'arbitrage (recommandations éditoriales) */}
              {editorialRecommendations.length > 0 && (
                <ul className="space-y-1 pt-1 border-t border-amber-200/70">
                  {editorialRecommendations.map((itemText, idx) => (
                    <li
                      key={`editorial-rec-${idx}`}
                      className="text-xs text-amber-950 leading-relaxed pl-2 border-l-2 border-amber-400 font-medium"
                    >
                      {itemText}
                    </li>
                  ))}
                </ul>
              )}

              {/* Constats détaillés : repliés si des recommandations éditoriales sont déjà présentes */}
              {editorialObservationTexts.length > 0 &&
                (editorialRecommendations.length > 0 ? (
                  <details className="pt-1 border-t border-amber-200/60">
                    <summary className="text-[11px] font-semibold text-amber-900 hover:text-amber-950 cursor-pointer select-none">
                      {t.step2.editorialDetailsToggleLabel.replace(
                        '{count}',
                        String(editorialObservationTexts.length)
                      )}
                    </summary>
                    <ul className="space-y-1 pt-1.5">
                      {editorialObservationTexts.map((itemText, idx) => (
                        <li
                          key={`editorial-obs-${idx}`}
                          className="text-xs text-amber-950/90 leading-relaxed pl-2 border-l-2 border-amber-300"
                        >
                          {itemText}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <ul className="space-y-1 pt-1 border-t border-amber-200/70">
                    {editorialObservationTexts.map((itemText, idx) => (
                      <li
                        key={`editorial-obs-${idx}`}
                        className="text-xs text-amber-950 leading-relaxed pl-2 border-l-2 border-amber-300"
                      >
                        {itemText}
                      </li>
                    ))}
                  </ul>
                ))}
            </div>
          )}

          {/* Zone 2a : Ajustements techniques suggérés (alignement 1:1 avec autoPatchableWarningCount) */}
          {partitionedObservations.autoPatchableWarnings.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-amber-700">
                {t.step2.attentionAutoPatchSectionLabel}
              </div>
              <ul className="space-y-2 text-xs text-slate-700 leading-relaxed">
                {partitionedObservations.autoPatchableWarnings.map((item, idx) => (
                  <li key={`auto-warn-${idx}`} className="flex items-start gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span className="whitespace-normal break-words text-amber-900 font-medium">
                      {item.text}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Zone 2b : Points de vigilance au dépouillement (screening_stage) */}
          {partitionedObservations.screeningNotes.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {t.step2.attentionScreeningSectionLabel}
              </div>
              <ul className="space-y-1.5 text-xs text-slate-600 leading-relaxed">
                {partitionedObservations.screeningNotes.map((item, idx) => (
                  <li key={`screen-att-${idx}`} className="flex items-start gap-2">
                    <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <div className="flex flex-wrap items-baseline gap-1.5 min-w-0">
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-semibold shrink-0">
                        {t.step2.ownerTagScreening}
                      </span>
                      <span className="whitespace-normal break-words">{item.text}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Zone 2c : Notes méthodologiques & traçabilité (info hors screening/éditorial) */}
          {partitionedObservations.informativeNotes.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {t.step2.attentionInformativeSectionLabel}
              </div>
              <ul className="space-y-1.5 text-xs text-slate-600 leading-relaxed">
                {partitionedObservations.informativeNotes.map((item, idx) => (
                  <li key={`info-note-${idx}`} className="flex items-start gap-2">
                    <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                    <span className="whitespace-normal break-words">{item.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Recommandations non-éditoriales */}
          {(() => {
            const structuredRecs = critiqueReport.structuredRecommendations;
            const visibleRecs: Array<{
              text: string;
              owner?: 'auto_patchable' | 'user_editorial_decision' | 'screening_stage' | 'none';
            }> =
              structuredRecs && structuredRecs.length > 0
                ? structuredRecs
                    .filter((r) => r.resolutionOwner !== 'user_editorial_decision')
                    .map((r) => ({ text: r.text, owner: r.resolutionOwner }))
                : (critiqueReport.recommendations || []).map((text) => ({ text }));

            if (visibleRecs.length === 0) return null;
            return (
              <div className="pt-2.5 border-t border-slate-100 space-y-2">
                {visibleRecs.map((rec, idx) => {
                  const isActionRec = rec.owner === 'auto_patchable' || rec.owner === undefined;
                  return (
                    <div
                      key={idx}
                      className={`flex items-start gap-2 text-xs rounded-lg px-3 py-2 leading-relaxed border ${
                        isActionRec
                          ? 'text-amber-900 bg-amber-50/70 border-amber-200/80'
                          : 'text-slate-700 bg-slate-50 border-slate-200'
                      }`}
                    >
                      {isActionRec ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                      ) : (
                        <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
                      )}
                      <div className="flex flex-wrap items-baseline gap-1.5 min-w-0">
                        {rec.owner === 'screening_stage' && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-semibold shrink-0">
                            {t.step2.ownerTagScreening}
                          </span>
                        )}
                        <span className="whitespace-normal break-words">{rec.text}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {/* Zone 3 : Constats positifs (ok) compacts et repliés par défaut */}
          {partitionedObservations.okItems.length > 0 && (
            <details className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 px-3 py-2">
              <summary className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800 cursor-pointer select-none">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>
                  {partitionedObservations.okItems.length === 1
                    ? t.step2.compliantChecksSummarySingle
                    : t.step2.compliantChecksSummaryPlural.replace(
                        '{count}',
                        String(partitionedObservations.okItems.length)
                      )}
                </span>
              </summary>
              <ul className="mt-2 pt-2 border-t border-emerald-200/60 space-y-1.5 text-xs text-slate-700 leading-relaxed">
                {partitionedObservations.okItems.map((item, idx) => (
                  <li key={`ok-item-${idx}`} className="flex items-start gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <span className="whitespace-normal break-words">{item.text}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
