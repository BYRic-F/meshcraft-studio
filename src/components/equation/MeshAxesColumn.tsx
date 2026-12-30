import type React from 'react';
import {
  AlertTriangle,
  Info,
  Pill,
  Plus,
  Search,
  X
} from 'lucide-react';
import {
  getGenericPlaceholderDescriptorIds,
  isLikelyPharmaAxisBlock,
  isMappedBlockActive,
  removeDescriptorOrGroupFromBlock,
  type MappedBlock
} from '../../services/multiAgentWorkflow';
import type {
  ExcludedPharmaSuperclassInfo,
  PharmaClassLookupResult
} from '../../services/pharmaExpansionService';
import { inferDeterministicAxisQualification } from '../../services/localAiService';
import {
  resolveEffectiveDescriptorQualifiers,
  type MeshDescriptorItem
} from '../../services/rustEngineService';
import { useTranslation } from '../../i18n';
import { sortSubheadingsClinically } from './equationHelpers';
import { PharmaExpansionDrawer } from './PharmaExpansionDrawer';

export interface MeshAxesColumnProps {
  readonly editableBlocks: readonly MappedBlock[];
  readonly activePositiveBlockCount: number;
  readonly isGenerating?: boolean;
  readonly isUpdatingQuery?: boolean;
  readonly isRefiningAudit?: boolean;
  readonly isRunningAiAudit?: boolean;
  readonly blockRefs: React.MutableRefObject<Record<string, HTMLDivElement | null>>;
  readonly pharmaSearchInputRefs: React.MutableRefObject<Record<number, HTMLInputElement | null>>;
  readonly openQualifierPickerKey: string | null;
  readonly setOpenQualifierPickerKey: React.Dispatch<React.SetStateAction<string | null>>;
  readonly effectiveExcludedSuperclassesByBlock: Readonly<
    Record<number, readonly ExcludedPharmaSuperclassInfo[]>
  >;
  readonly effectivePharmaMatchesByBlock: Readonly<
    Record<number, readonly PharmaClassLookupResult[]>
  >;
  readonly openPharmaDrawers: Readonly<Record<string, boolean>>;
  readonly setOpenPharmaDrawers: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  readonly showInternationalByDrawer: Readonly<Record<string, boolean>>;
  readonly setShowInternationalByDrawer: React.Dispatch<
    React.SetStateAction<Record<string, boolean>>
  >;
  readonly customInnInputs: Readonly<Record<string, string>>;
  readonly setCustomInnInputs: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  readonly openPharmaClassPickerByBlock: Readonly<Record<number, boolean>>;
  readonly setOpenPharmaClassPickerByBlock: React.Dispatch<
    React.SetStateAction<Record<number, boolean>>
  >;
  readonly pharmaClassQueryByBlock: Readonly<Record<number, string>>;
  readonly pharmaClassResultsByBlock: Readonly<
    Record<number, readonly PharmaClassLookupResult[]>
  >;
  readonly replaceGenericByBlock: Readonly<Record<number, boolean>>;
  readonly setReplaceGenericByBlock: React.Dispatch<React.SetStateAction<Record<number, boolean>>>;
  readonly expandedSynonymsByBlock: Readonly<Record<number, boolean>>;
  readonly setExpandedSynonymsByBlock: React.Dispatch<
    React.SetStateAction<Record<number, boolean>>
  >;
  readonly newTermInputs: Readonly<Record<number, string>>;
  readonly setNewTermInputs: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  readonly hasComparatorDroppedNotice: boolean;
  readonly isPassiveDropped: boolean;
  readonly handleToggleAxisActive: (picoType: MappedBlock['picoType'], nextActive: boolean) => void;
  readonly toggleDescriptorOption: (
    blockIdx: number,
    descIdx: number,
    field: 'noExp' | 'isMajor'
  ) => void;
  readonly handleRemoveDescriptor: (blockIdx: number, desc: MeshDescriptorItem) => void;
  readonly handleToggleQualifier: (
    blockIdx: number,
    desc: MeshDescriptorItem,
    qualifier: string
  ) => void;
  readonly handleTogglePharmaClassPicker: (blockIdx: number) => void;
  readonly handlePharmaClassSearchChange: (blockIdx: number, query: string) => void;
  readonly handleSelectPharmaClassToAdd: (blockIdx: number, cls: PharmaClassLookupResult) => void;
  readonly handleRemoveEntryTerm: (blockIdx: number, termToRemove: string) => void;
  readonly handleAddEntryTerm: (blockIdx: number) => void;
  readonly getActiveExpansionForClass: (
    block: MappedBlock,
    meshUi: string
  ) => {
    readonly terms: readonly string[];
    readonly internationalTerms: readonly string[];
    readonly customTerms: readonly string[];
    readonly scope: 'FR_BDPM' | 'INTL_ATC_MESH';
  };
  readonly handleTogglePharmaMolecule: (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    molIdx: number
  ) => void;
  readonly handleToggleInternationalPharmaInn: (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    intlInn: string
  ) => void;
  readonly handleSelectAllPharmaClass: (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    includeInternational: boolean
  ) => void;
  readonly handleClearAllPharmaClass: (blockIdx: number, cls: PharmaClassLookupResult) => void;
  readonly handleAddCustomPharmaInn: (blockIdx: number, cls: PharmaClassLookupResult) => void;
  readonly handleRemoveCustomPharmaInn: (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    termToRemove: string
  ) => void;
  readonly handleToggleDemographicExclusion: (blockIdx: number) => Promise<void>;
}

export function MeshAxesColumn({
  editableBlocks,
  activePositiveBlockCount,
  isGenerating,
  isUpdatingQuery,
  isRefiningAudit,
  isRunningAiAudit,
  blockRefs,
  pharmaSearchInputRefs,
  openQualifierPickerKey,
  setOpenQualifierPickerKey,
  effectiveExcludedSuperclassesByBlock,
  effectivePharmaMatchesByBlock,
  openPharmaDrawers,
  setOpenPharmaDrawers,
  showInternationalByDrawer,
  setShowInternationalByDrawer,
  customInnInputs,
  setCustomInnInputs,
  openPharmaClassPickerByBlock,
  setOpenPharmaClassPickerByBlock,
  pharmaClassQueryByBlock,
  pharmaClassResultsByBlock,
  replaceGenericByBlock,
  setReplaceGenericByBlock,
  expandedSynonymsByBlock,
  setExpandedSynonymsByBlock,
  newTermInputs,
  setNewTermInputs,
  hasComparatorDroppedNotice,
  isPassiveDropped,
  handleToggleAxisActive,
  toggleDescriptorOption,
  handleRemoveDescriptor,
  handleToggleQualifier,
  handleTogglePharmaClassPicker,
  handlePharmaClassSearchChange,
  handleSelectPharmaClassToAdd,
  handleRemoveEntryTerm,
  handleAddEntryTerm,
  getActiveExpansionForClass,
  handleTogglePharmaMolecule,
  handleToggleInternationalPharmaInn,
  handleSelectAllPharmaClass,
  handleClearAllPharmaClass,
  handleAddCustomPharmaInn,
  handleRemoveCustomPharmaInn,
  handleToggleDemographicExclusion
}: MeshAxesColumnProps) {
  const { t } = useTranslation();
  const isBusy = Boolean(isGenerating || isUpdatingQuery || isRefiningAudit || isRunningAiAudit);

  return (
    <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
      <div className="flex items-center justify-between border-b border-slate-100 pb-3">
        <h2 className="text-sm font-bold text-slate-900">{t.step2.meshColumnTitle}</h2>
      </div>

      <div className="space-y-3">
        {editableBlocks.map((block, bIdx) => {
          const isNot = block.picoType === 'NOT';
          const blockActive = isMappedBlockActive(block);
          const isLastPositiveActive = blockActive && !isNot && activePositiveBlockCount <= 1;
          return (
            <div
              key={`${block.picoType}-${bIdx}`}
              ref={(el) => {
                blockRefs.current[block.picoType] = el;
              }}
              className={`p-3.5 rounded-xl border space-y-2.5 transition-opacity ${
                !blockActive
                  ? 'bg-slate-50/40 border-slate-200/80 opacity-60'
                  : isNot
                    ? 'bg-rose-50/30 border-rose-200'
                    : 'bg-slate-50/60 border-slate-200'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-bold font-mono shrink-0 ${
                      !blockActive
                        ? 'bg-slate-200 text-slate-600'
                        : isNot
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-indigo-100 text-indigo-800'
                    }`}
                  >
                    {block.picoType}
                  </span>
                  <div className="min-w-0 space-y-1">
                    <span className="block text-xs font-semibold text-slate-800 whitespace-normal break-words leading-relaxed">
                      {block.originalText}
                    </span>
                    {!blockActive && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-700 text-[10px] font-semibold">
                        {t.step2.axisExcludedFromQueryBadge}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={blockActive}
                  disabled={Boolean(isBusy || isLastPositiveActive)}
                  title={isLastPositiveActive ? t.step2.axisCannotDisableLastTooltip : undefined}
                  onClick={() => handleToggleAxisActive(block.picoType, !blockActive)}
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold border transition-colors shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${
                    isLastPositiveActive
                      ? 'bg-emerald-50/70 border-emerald-200 text-emerald-700 opacity-60 cursor-not-allowed'
                      : blockActive
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100/70 cursor-pointer'
                        : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-100 cursor-pointer'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      blockActive ? 'bg-emerald-500' : 'bg-slate-400'
                    }`}
                  />
                  <span>
                    {blockActive ? t.step2.axisActiveLabel : t.step2.axisDisabledLabel}
                  </span>
                </button>
              </div>

              {/* Descripteurs officiels NLM Dxxxxxx ou Texte libre [tiab] */}
              <div className="space-y-1.5">
                {(block.descriptors || []).map((desc, dIdx) => {
                  const isFreeTextConcept =
                    desc.meshId === 'Concept-Libre' ||
                    desc.meshId === 'Custom' ||
                    desc.meshId.startsWith('Concept-');
                  const canRemoveDesc = removeDescriptorOrGroupFromBlock(
                    block,
                    desc.meshId || desc.descriptor
                  ).removed;
                  const allowedSubheadings = desc.allowedSubheadings || [];
                  const showQualifierControls =
                    !isNot && !isFreeTextConcept && allowedSubheadings.length > 0;
                  const deterministicImplied = showQualifierControls
                    ? inferDeterministicAxisQualification(
                        block.picoType,
                        block.originalText || block.descriptor
                      ).impliedSubheadings
                    : [];
                  const blockImpliedSubheadings = showQualifierControls
                    ? Array.from(
                        new Set([...(block.impliedSubheadings || []), ...deterministicImplied])
                      )
                    : [];
                  const activeQualifiers = showQualifierControls
                    ? resolveEffectiveDescriptorQualifiers(
                        desc,
                        block.selectedQualifiers || [],
                        blockImpliedSubheadings
                      )
                    : [];
                  const qualifierPickerKey = `${bIdx}-${dIdx}`;
                  const isQualifierPickerOpen = openQualifierPickerKey === qualifierPickerKey;

                  return (
                    <div
                      key={`${desc.meshId}-${dIdx}`}
                      className="p-2 rounded-lg bg-white border border-slate-200 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          {isFreeTextConcept ? (
                            <>
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold shrink-0">
                                {t.step2.freeTextConceptBadge}
                              </span>
                              <span className="text-xs font-bold text-slate-900 font-mono break-words">
                                "{desc.descriptor}"[tiab]
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-mono font-bold shrink-0">
                                {desc.meshId}
                              </span>
                              <span className="text-xs font-bold text-slate-900 font-mono break-words">
                                "{desc.descriptor}"[Mesh]
                              </span>
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {!isFreeTextConcept && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => toggleDescriptorOption(bIdx, dIdx, 'noExp')}
                                className={`px-2 py-0.5 rounded text-[10px] font-semibold border disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                                  desc.noExp
                                    ? 'bg-amber-50 border-amber-400 text-amber-800'
                                    : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
                                }`}
                              >
                                :NoExp
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => toggleDescriptorOption(bIdx, dIdx, 'isMajor')}
                                className={`px-2 py-0.5 rounded text-[10px] font-semibold border disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                                  desc.isMajor
                                    ? 'bg-indigo-50 border-indigo-400 text-indigo-800'
                                    : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
                                }`}
                              >
                                [Majr]
                              </button>
                              {showQualifierControls && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    setOpenQualifierPickerKey(
                                      isQualifierPickerOpen ? null : qualifierPickerKey
                                    )
                                  }
                                  className={`px-2 py-0.5 rounded text-[10px] font-semibold border disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                                    isQualifierPickerOpen || activeQualifiers.length > 0
                                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                      : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                                  }`}
                                >
                                  {t.step2.addQualifierBtn}
                                </button>
                              )}
                            </>
                          )}
                          <button
                            type="button"
                            disabled={!canRemoveDesc || isBusy}
                            title={
                              canRemoveDesc
                                ? t.step2.removeDescriptorTooltip
                                : t.step2.cannotRemoveLastDescriptorTooltip
                            }
                            aria-label={
                              canRemoveDesc
                                ? t.step2.removeDescriptorTooltip
                                : t.step2.cannotRemoveLastDescriptorTooltip
                            }
                            onClick={() => handleRemoveDescriptor(bIdx, desc)}
                            className={`p-1 rounded border transition-colors ${
                              !canRemoveDesc || isBusy
                                ? 'border-slate-100 text-slate-300 cursor-not-allowed'
                                : 'border-slate-200 text-slate-400 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 cursor-pointer'
                            }`}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {showQualifierControls && activeQualifiers.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          {activeQualifiers.map((sh) => (
                            <span
                              key={sh}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono text-emerald-800"
                            >
                              <span>/{sh}</span>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleToggleQualifier(bIdx, desc, sh)}
                                className="text-emerald-600 hover:text-rose-600 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}

                      {showQualifierControls && isQualifierPickerOpen && (
                        <div className="p-2 rounded-md bg-slate-50 border border-slate-200 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-semibold text-slate-600">
                              {t.step2.qualifiersPickerTitle}
                            </span>
                            <button
                              type="button"
                              onClick={() => setOpenQualifierPickerKey(null)}
                              className="text-slate-400 hover:text-slate-600 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                          <div className="flex flex-wrap gap-1 max-h-32 overflow-y-auto">
                            {sortSubheadingsClinically(allowedSubheadings).map((sh) => {
                              const isActive = activeQualifiers.includes(sh);
                              return (
                                <button
                                  key={sh}
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleToggleQualifier(bIdx, desc, sh)}
                                  className={`px-2 py-0.5 rounded text-[10px] font-mono border transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                                    isActive
                                      ? 'bg-emerald-600 border-emerald-600 text-white font-semibold'
                                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                                  }`}
                                >
                                  /{sh}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Note pédagogique si un descripteur correspond à une super-classe pharmacologique exclue (> 35 DCI) */}
              {(block.picoType === 'I' || block.picoType === 'C') &&
                (effectiveExcludedSuperclassesByBlock[bIdx] || []).length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {(effectiveExcludedSuperclassesByBlock[bIdx] || []).map((superCls) => (
                      <div
                        key={superCls.meshUi}
                        className="p-2 rounded-lg bg-amber-50/70 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-1.5"
                      >
                        <Info className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        <span>
                          {superCls.reason === 'curated_superclass'
                            ? t.step2.pharmaExcludedCuratedSuperclassNotice.replace(
                                '{label}',
                                superCls.meshLabel
                              )
                            : t.step2.pharmaExcludedSuperclassNotice
                                .replace('{label}', superCls.meshLabel)
                                .replace('{count}', String(superCls.count))}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

              {/* Tiroir d'expansion pharmacologique par DCI (axes I et C uniquement : ANSM/BDPM + mode optionnel International OMS ATC) */}
              {(block.picoType === 'I' || block.picoType === 'C') && (
                <PharmaExpansionDrawer
                  block={block}
                  blockIdx={bIdx}
                  isBusy={isBusy}
                  pharmaMatches={effectivePharmaMatchesByBlock[bIdx] || []}
                  openPharmaDrawers={openPharmaDrawers}
                  setOpenPharmaDrawers={setOpenPharmaDrawers}
                  showInternationalByDrawer={showInternationalByDrawer}
                  setShowInternationalByDrawer={setShowInternationalByDrawer}
                  customInnInputs={customInnInputs}
                  setCustomInnInputs={setCustomInnInputs}
                  getActiveExpansionForClass={getActiveExpansionForClass}
                  handleTogglePharmaMolecule={handleTogglePharmaMolecule}
                  handleToggleInternationalPharmaInn={handleToggleInternationalPharmaInn}
                  handleSelectAllPharmaClass={handleSelectAllPharmaClass}
                  handleClearAllPharmaClass={handleClearAllPharmaClass}
                  handleAddCustomPharmaInn={handleAddCustomPharmaInn}
                  handleRemoveCustomPharmaInn={handleRemoveCustomPharmaInn}
                />
              )}

              {/* Sélecteur local bilingue de classes thérapeutiques BDPM/ATC (mis en avant uniquement si axe pharmacologique ou tiroir/picker ouvert) */}
              {(block.picoType === 'I' || block.picoType === 'C') && (() => {
                const isPickerOpen = Boolean(openPharmaClassPickerByBlock[bIdx]);
                const hasOpenPharmaContext =
                  isLikelyPharmaAxisBlock(block) ||
                  (effectivePharmaMatchesByBlock[bIdx]?.length ?? 0) > 0 ||
                  (effectiveExcludedSuperclassesByBlock[bIdx]?.length ?? 0) > 0;
                if (!hasOpenPharmaContext && !isPickerOpen) {
                  return null;
                }
                const searchQuery = pharmaClassQueryByBlock[bIdx] || '';
                const searchResults = pharmaClassResultsByBlock[bIdx] || [];
                const genericIds = getGenericPlaceholderDescriptorIds(block);
                const genericDescriptorLabel =
                  genericIds.length > 0
                    ? (block.descriptors || []).find((d) => genericIds.includes(d.meshId))
                        ?.descriptor || genericIds[0]
                    : '';
                const shouldReplaceGeneric = replaceGenericByBlock[bIdx] ?? true;

                return (
                  <div className="pt-1 space-y-1.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleTogglePharmaClassPicker(bIdx)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100/80 disabled:opacity-60 text-indigo-800 text-[11px] font-semibold transition-colors cursor-pointer"
                    >
                      <Pill className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      <span>{t.step2.addPharmaClassBtn}</span>
                    </button>

                    {isPickerOpen && (
                      <div className="p-2.5 rounded-lg border border-indigo-200 bg-white space-y-2 shadow-2xs">
                        <div className="flex items-center gap-1.5">
                          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <input
                            ref={(el) => {
                              pharmaSearchInputRefs.current[bIdx] = el;
                            }}
                            type="text"
                            disabled={isBusy}
                            value={searchQuery}
                            onChange={(e) =>
                              handlePharmaClassSearchChange(bIdx, e.target.value)
                            }
                            placeholder={t.step2.pharmaClassSearchPlaceholder}
                            className="flex-1 rounded-md border border-slate-200 bg-slate-50/60 focus:bg-white px-2 py-1 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-400 disabled:opacity-60"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setOpenPharmaClassPickerByBlock((prev) => ({
                                ...prev,
                                [bIdx]: false
                              }))
                            }
                            className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {genericIds.length > 0 && (
                          <label className="flex items-start gap-1.5 text-[11px] text-amber-900 bg-amber-50/70 border border-amber-200 rounded-md px-2 py-1.5 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              disabled={isBusy}
                              checked={shouldReplaceGeneric}
                              onChange={(e) =>
                                setReplaceGenericByBlock((prev) => ({
                                  ...prev,
                                  [bIdx]: e.target.checked
                                }))
                              }
                              className="mt-0.5 rounded border-amber-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-50"
                            />
                            <span>
                              {t.step2.pharmaClassReplaceGenericLabel.replace(
                                '{label}',
                                genericDescriptorLabel
                              )}
                            </span>
                          </label>
                        )}

                        {searchQuery.trim().length >= 2 && (
                          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 rounded-md border border-slate-200">
                            {searchResults.length === 0 ? (
                              <div className="px-2.5 py-2 text-[11px] text-slate-500">
                                {t.step2.pharmaClassNoResults}
                              </div>
                            ) : (
                              searchResults.map((cls) => {
                                const primaryLabel = cls.labelFr || cls.meshLabel;
                                const showSecondaryMeshLabel =
                                  Boolean(cls.labelFr) &&
                                  cls.labelFr!.toLowerCase() !== cls.meshLabel.toLowerCase();
                                const codeBadge = cls.atcCodes[0] || cls.meshUi;
                                return (
                                  <button
                                    key={cls.meshUi}
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleSelectPharmaClassToAdd(bIdx, cls)}
                                    className="w-full px-2.5 py-1.5 text-left hover:bg-indigo-50/60 transition-colors flex items-start justify-between gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                  >
                                    <div className="min-w-0">
                                      <div className="text-xs font-semibold text-slate-800 break-words">
                                        {primaryLabel}
                                      </div>
                                      {showSecondaryMeshLabel && (
                                        <div className="text-[10px] font-mono text-slate-500 break-words">
                                          {cls.meshLabel}
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1 shrink-0 pt-0.5">
                                      <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-mono text-slate-600">
                                        {codeBadge}
                                      </span>
                                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-semibold text-emerald-700">
                                        {t.step2.pharmaClassMoleculesCount.replace(
                                          '{count}',
                                          String(cls.molecules.length)
                                        )}
                                      </span>
                                    </div>
                                  </button>
                                );
                              })
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Synonymes [TiAb] */}
              {(() => {
                const allTerms = block.entryTerms || [];
                const isExpanded = Boolean(expandedSynonymsByBlock[bIdx]);
                const visibleTerms = isExpanded ? allTerms : allTerms.slice(0, 5);
                const hiddenCount = Math.max(0, allTerms.length - 5);
                return (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {visibleTerms.map((term) => (
                      <span
                        key={term}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] text-slate-700 font-mono"
                      >
                        <span>{term}</span>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleRemoveEntryTerm(bIdx, term)}
                          className="text-slate-400 hover:text-rose-600 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSynonymsByBlock((prev) => ({
                            ...prev,
                            [bIdx]: !isExpanded
                          }))
                        }
                        className="px-2 py-0.5 rounded-md border border-slate-200 bg-slate-100/80 hover:bg-slate-200/70 text-[11px] font-medium text-slate-600 cursor-pointer transition-colors"
                      >
                        {isExpanded
                          ? t.step2.collapseSynonymsBtn
                          : `+ ${hiddenCount} ${t.step2.showMoreSynonymsWord}`}
                      </button>
                    )}
                  </div>
                );
              })()}

              {/* Ajout rapide d'un synonyme ou molécule */}
              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  disabled={isBusy}
                  value={newTermInputs[bIdx] || ''}
                  onChange={(e) =>
                    setNewTermInputs((prev) => ({ ...prev, [bIdx]: e.target.value }))
                  }
                  onKeyDown={(e) => e.key === 'Enter' && handleAddEntryTerm(bIdx)}
                  placeholder={t.step2.addConceptPlaceholder}
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800 placeholder:text-slate-400 disabled:opacity-60 disabled:cursor-not-allowed"
                />
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleAddEntryTerm(bIdx)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>{t.step2.addBtn}</span>
                </button>
              </div>

              {/* Bandeau sobre Cochrane si critère démographique sur P */}
              {block.picoType === 'P' &&
                block.structuredAxis &&
                (() => {
                  const demographicGroups = block.structuredAxis.groups.filter(
                    (g) => g.kind === 'demographic' && g.excludedByCochraneDefault !== undefined
                  );
                  if (demographicGroups.length === 0) return null;
                  const isDeferred = demographicGroups.some(
                    (g) => g.excludedByCochraneDefault === true
                  );
                  const labels = demographicGroups
                    .map((g) => g.labelFr || g.conceptEn)
                    .filter(Boolean)
                    .join(', ');
                  const noticeText = (
                    isDeferred
                      ? t.step2.demographicDeferredNotice
                      : t.step2.demographicActiveNotice
                  ).replace('{labels}', labels);

                  return (
                    <div
                      className={`p-2.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 leading-relaxed ${
                        isDeferred
                          ? 'bg-amber-50/60 border-amber-200 text-amber-900'
                          : 'bg-indigo-50/60 border-indigo-200 text-indigo-900'
                      }`}
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <Info
                          className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                            isDeferred ? 'text-amber-600' : 'text-indigo-600'
                          }`}
                        />
                        <span>{noticeText}</span>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleDemographicExclusion(bIdx)}
                        className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold shrink-0 transition-colors cursor-pointer disabled:opacity-60 ${
                          isDeferred
                            ? 'bg-white border-amber-300 text-amber-900 hover:bg-amber-100/70'
                            : 'bg-white border-indigo-300 text-indigo-900 hover:bg-indigo-100/70'
                        }`}
                      >
                        {isDeferred
                          ? t.step2.demographicIncludeAndBtn
                          : t.step2.demographicDeferCochraneBtn}
                      </button>
                    </div>
                  );
                })()}

              {/* Lien discret en bas de carte pour les axes I/C non pharmacologiques (comparaisons mixtes) */}
              {(block.picoType === 'I' || block.picoType === 'C') &&
                !openPharmaClassPickerByBlock[bIdx] &&
                !isLikelyPharmaAxisBlock(block) &&
                (effectivePharmaMatchesByBlock[bIdx]?.length ?? 0) === 0 &&
                (effectiveExcludedSuperclassesByBlock[bIdx]?.length ?? 0) === 0 && (
                  <div className="pt-0.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleTogglePharmaClassPicker(bIdx)}
                      className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-indigo-700 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <Pill className="w-3 h-3 shrink-0" />
                      <span>{t.step2.addPharmaClassBtn}</span>
                    </button>
                  </div>
                )}
            </div>
          );
        })}

        {hasComparatorDroppedNotice && (
          <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-200 text-xs text-amber-900 flex items-start gap-2 leading-relaxed">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-mono font-bold mr-1.5 text-amber-800">C</span>
              <span>
                {isPassiveDropped
                  ? t.step2.droppedComparatorNotice
                  : t.step2.unresolvedComparatorNotice}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
