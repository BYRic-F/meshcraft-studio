import { Check, Info } from 'lucide-react';
import type { PicoInputs, PipelineSettings } from '../../services/multiAgentWorkflow';
import type { StructuredAxis } from '../../types/structuredQuery';
import { buildAxisPatchDiffPreview } from '../../services/queryPatchEngine';
import type { AuditRefinementResult } from '../../services/localAiService';
import { useTranslation } from '../../i18n';
import type { EquationResultDataInput } from './equationHelpers';

export interface RefinementPreviewPanelProps {
  readonly pendingRefinement: AuditRefinementResult;
  readonly resultData: EquationResultDataInput;
  readonly picoInputs?: PicoInputs;
  readonly settings?: PipelineSettings;
  readonly isRefiningAudit?: boolean;
  readonly isBusy?: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => Promise<void>;
}

export function RefinementPreviewPanel({
  pendingRefinement,
  resultData,
  picoInputs,
  settings,
  isRefiningAudit,
  isBusy = false,
  onCancel,
  onConfirm
}: RefinementPreviewPanelProps) {
  const { t } = useTranslation();

  return (
    <div className="p-4 rounded-xl bg-indigo-50/50 border border-indigo-200 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-xs font-bold text-indigo-950">{t.step2.refinePreviewTitle}</h4>
          <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
            {pendingRefinement.explanation}
          </p>
        </div>
      </div>

      {(() => {
        const isZeroAppliedPatch = Boolean(
          pendingRefinement.patchPreview &&
            pendingRefinement.patchPreview.appliedOps.length === 0
        );
        if (isZeroAppliedPatch) {
          return null;
        }

        const structuredAxisDiffs = pendingRefinement.patchPreview
          ? pendingRefinement.axisDiffs ??
            buildAxisPatchDiffPreview(
              resultData.structuredAxes ||
                resultData.mappedBlocks
                  .map((b) => b.structuredAxis)
                  .filter((ax): ax is StructuredAxis => Boolean(ax)),
              pendingRefinement.patchPreview
            )
          : null;

        if (structuredAxisDiffs !== null) {
          if (structuredAxisDiffs.length === 0) {
            return null;
          }
          return (
            <div className="space-y-2">
              {structuredAxisDiffs.map((diff) => {
                const beforeVal = diff.beforeSummary || '—';
                const afterVal = diff.afterSummary || '—';
                const activationChanged = diff.beforeActive !== diff.afterActive;
                return (
                  <div
                    key={diff.key}
                    className="p-2.5 rounded-lg bg-white border border-indigo-100 text-xs space-y-1"
                  >
                    <div className="flex items-center gap-2">
                      <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 font-mono font-bold text-[10px]">
                        {diff.badge}
                      </span>
                      {activationChanged && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            diff.afterActive
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                          }`}
                        >
                          {diff.afterActive
                            ? t.step2.refineActivatedBadge
                            : t.step2.refineDeactivatedBadge}
                        </span>
                      )}
                    </div>
                    {beforeVal !== afterVal && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
                        <div className="text-slate-500">
                          <span className="font-semibold mr-1">
                            {t.step2.refineBeforeLabel} :
                          </span>
                          <span className="line-through">{beforeVal}</span>
                        </div>
                        <div className="text-slate-900 font-medium">
                          <span className="font-semibold text-indigo-700 mr-1">
                            {t.step2.refineAfterLabel} :
                          </span>
                          <span>{afterVal}</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        }

        const axesList: ReadonlyArray<{
          readonly key: 'p' | 'i' | 'c' | 'o' | 'not';
          readonly badge: string;
        }> = [
          { key: 'p', badge: 'P' },
          { key: 'i', badge: 'I/E' },
          { key: 'c', badge: 'C' },
          { key: 'o', badge: 'O' },
          { key: 'not', badge: 'NOT' }
        ];
        const changedAxes = axesList.filter(({ key }) => {
          const beforeVal = (picoInputs?.[key] || '').trim();
          const afterVal = (pendingRefinement.refinedPico[key] || '').trim();
          const beforeAct = Boolean(settings?.activePico?.[key] ?? (key !== 'c' && key !== 'not'));
          const afterAct = Boolean(pendingRefinement.activePico?.[key] ?? beforeAct);
          return beforeVal !== afterVal || beforeAct !== afterAct;
        });

        if (changedAxes.length === 0) {
          return (
            <div className="text-xs text-slate-600 italic">{t.step2.refineNoChangesNotice}</div>
          );
        }

        return (
          <div className="space-y-2">
            {changedAxes.map(({ key, badge }) => {
              const beforeVal = (picoInputs?.[key] || '').trim() || '—';
              const afterVal = (pendingRefinement.refinedPico[key] || '').trim() || '—';
              const beforeAct = Boolean(settings?.activePico?.[key] ?? (key !== 'c' && key !== 'not'));
              const afterAct = Boolean(pendingRefinement.activePico?.[key] ?? beforeAct);
              const activationChanged = beforeAct !== afterAct;

              return (
                <div
                  key={key}
                  className="p-2.5 rounded-lg bg-white border border-indigo-100 text-xs space-y-1"
                >
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 font-mono font-bold text-[10px]">
                      {badge}
                    </span>
                    {activationChanged && (
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          afterAct
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-amber-50 text-amber-800 border border-amber-200'
                        }`}
                      >
                        {afterAct
                          ? t.step2.refineActivatedBadge
                          : t.step2.refineDeactivatedBadge}
                      </span>
                    )}
                  </div>
                  {beforeVal !== afterVal && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
                      <div className="text-slate-500">
                        <span className="font-semibold mr-1">{t.step2.refineBeforeLabel} :</span>
                        <span className="line-through">{beforeVal}</span>
                      </div>
                      <div className="text-slate-900 font-medium">
                        <span className="font-semibold text-indigo-700 mr-1">
                          {t.step2.refineAfterLabel} :
                        </span>
                        <span>{afterVal}</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })()}

      {pendingRefinement.patchPreview && (() => {
        const preview = pendingRefinement.patchPreview;
        const formatAxisBadge = (axis: 'P' | 'I' | 'C' | 'O' | 'NOT'): string =>
          axis === 'I' ? 'I/E' : axis;
        const findGroupMeta = (
          groupId: string
        ): { axis?: 'P' | 'I' | 'C' | 'O' | 'NOT'; label?: string } => {
          const candidateSources: ReadonlyArray<readonly StructuredAxis[]> = [
            preview.nextAxes,
            resultData.structuredAxes || []
          ];
          for (const axesSource of candidateSources) {
            for (const ax of axesSource) {
              const found = ax.groups.find((g) => g.id === groupId);
              if (found) {
                return { axis: ax.picoType, label: found.conceptEn || found.labelFr };
              }
            }
          }
          return {};
        };
        const getOpLabel = (opType: (typeof preview.appliedOps)[number]['op']): string => {
          switch (opType) {
            case 'add_group':
              return t.step2.patchOpAddGroup;
            case 'add_synonyms':
              return t.step2.patchOpAddSynonyms;
            case 'remove_synonyms':
              return t.step2.patchOpRemoveSynonyms;
            case 'update_broader_root':
              return t.step2.patchOpUpdateBroaderRoot;
            case 'set_axis_operator':
              return t.step2.patchOpSetOperator;
            case 'remove_group':
              return t.step2.patchOpRemoveGroup;
            case 'deactivate_axis':
              return t.step2.patchOpDeactivateAxis;
          }
        };
        const describeOp = (
          opItem: (typeof preview.appliedOps)[number]
        ): { axisBadge?: string; detail: string } => {
          switch (opItem.op) {
            case 'add_group': {
              const syns =
                opItem.freeTermsEn.length > 0 ? ` (${opItem.freeTermsEn.join(', ')})` : '';
              return {
                axisBadge: formatAxisBadge(opItem.axis),
                detail: `${opItem.conceptEn}${syns}`
              };
            }
            case 'add_synonyms': {
              const meta = findGroupMeta(opItem.groupId);
              return {
                axisBadge: meta.axis ? formatAxisBadge(meta.axis) : undefined,
                detail: `${meta.label ? `${meta.label}: ` : ''}${opItem.freeTermsEn.join(', ')}`
              };
            }
            case 'remove_synonyms': {
              const meta = findGroupMeta(opItem.groupId);
              return {
                axisBadge: meta.axis ? formatAxisBadge(meta.axis) : undefined,
                detail: `${meta.label ? `${meta.label}: ` : ''}-${opItem.freeTermsEn.join(', -')}`
              };
            }
            case 'update_broader_root': {
              const meta = findGroupMeta(opItem.groupId);
              return {
                axisBadge: meta.axis ? formatAxisBadge(meta.axis) : undefined,
                detail: `${meta.label ? `${meta.label} -> ` : ''}${opItem.broaderMeshRoot}`
              };
            }
            case 'set_axis_operator':
              return {
                axisBadge: formatAxisBadge(opItem.axis),
                detail: opItem.operator
              };
            case 'remove_group': {
              const meta = findGroupMeta(opItem.groupId);
              return {
                axisBadge: meta.axis ? formatAxisBadge(meta.axis) : undefined,
                detail: meta.label || opItem.groupId
              };
            }
            case 'deactivate_axis':
              return {
                axisBadge: formatAxisBadge(opItem.axis),
                detail: opItem.reason
              };
          }
        };

        return (
          <div className="space-y-2">
            <div className="p-2.5 rounded-lg bg-white border border-indigo-100 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-700">
                  {t.step2.patchOpsTitle}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                    {preview.appliedOps.length} {t.step2.patchAppliedCountLabel}
                  </span>
                  {preview.rejectedOps.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                      {preview.rejectedOps.length} {t.step2.patchRejectedCountLabel}
                    </span>
                  )}
                </div>
              </div>

              {preview.appliedOps.length === 0 ? (
                <div className="flex items-center gap-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">
                  <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  <span>
                    {preview.rejectedOps.length > 0 ||
                    (pendingRefinement.droppedMalformedOps?.length ?? 0) > 0
                      ? t.step2.patchNoAppliedOpsNotice
                      : t.step2.patchNoChangesCompliantNotice}
                  </span>
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {preview.appliedOps.map((opItem, idx) => {
                    const { axisBadge, detail } = describeOp(opItem);
                    const opMeta = preview.opPreviewMeta?.[idx];
                    return (
                      <li key={`${opItem.op}-${idx}`} className="space-y-1 text-xs text-slate-800">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {axisBadge && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 font-mono font-bold text-[10px]">
                              {axisBadge}
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium text-[10px]">
                            {getOpLabel(opItem.op)}
                          </span>
                          {opMeta?.pendingNlmResolution && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 font-medium text-[10px]">
                              {t.step2.patchPendingNlmBadge}
                            </span>
                          )}
                          <span className="font-mono text-[11px] text-slate-700 break-all">
                            {detail}
                          </span>
                        </div>
                        {opMeta?.freeTermsSubsumedInAxis && (
                          <div className="text-[11px] text-amber-800 pl-1">
                            {t.step2.patchSubsumedByAxisNote}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {preview.rejectedOps.length > 0 && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 space-y-1.5">
                <div className="text-[11px] font-bold text-amber-900">
                  {t.step2.patchGuardrailTitle}
                </div>
                <ul className="space-y-1">
                  {preview.rejectedOps.map((rej, idx) => {
                    const { axisBadge, detail } = describeOp(rej.op);
                    return (
                      <li
                        key={`rej-${rej.op.op}-${idx}`}
                        className="text-xs text-amber-900 space-y-0.5"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          {axisBadge && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-mono font-bold text-[10px]">
                              {axisBadge}
                            </span>
                          )}
                          <span className="font-semibold text-[11px]">{getOpLabel(rej.op.op)}</span>
                          <span className="font-mono text-[11px] break-all">{detail}</span>
                        </div>
                        <div className="text-[11px] text-amber-800 pl-1">{rej.reason}</div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {pendingRefinement.droppedMalformedOps &&
              pendingRefinement.droppedMalformedOps.length > 0 && (
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="text-[11px] font-bold text-slate-700">
                    {t.step2.patchMalformedOpsTitle}
                  </div>
                  <ul className="space-y-1">
                    {pendingRefinement.droppedMalformedOps.map((reason, idx) => (
                      <li
                        key={`malformed-${idx}`}
                        className="text-[11px] text-slate-600 leading-snug"
                      >
                        {reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
          </div>
        );
      })()}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {pendingRefinement.patchPreview &&
        pendingRefinement.patchPreview.appliedOps.length === 0 ? (
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
          >
            {t.step2.refineCloseBtn}
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
            >
              {t.step2.refineCancelBtn}
            </button>
            <button
              type="button"
              disabled={Boolean(isRefiningAudit || isBusy)}
              onClick={() => void onConfirm()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{t.step2.refineApplyBtn}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
