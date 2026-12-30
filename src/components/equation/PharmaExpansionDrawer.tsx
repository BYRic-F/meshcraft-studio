import type React from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Info,
  Pill,
  X
} from 'lucide-react';
import {
  getSiblingCoveredInnTermsForClass,
  type MappedBlock
} from '../../services/multiAgentWorkflow';
import {
  expandMoleculeSearchTerms,
  formatPharmaFreshnessMonth,
  isPharmaSnapshotStale,
  type PharmaClassLookupResult
} from '../../services/pharmaExpansionService';
import { useTranslation } from '../../i18n';

export interface PharmaExpansionDrawerProps {
  readonly block: MappedBlock;
  readonly blockIdx: number;
  readonly isBusy?: boolean;
  readonly pharmaMatches: readonly PharmaClassLookupResult[];
  readonly openPharmaDrawers: Readonly<Record<string, boolean>>;
  readonly setOpenPharmaDrawers: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  readonly showInternationalByDrawer: Readonly<Record<string, boolean>>;
  readonly setShowInternationalByDrawer: React.Dispatch<
    React.SetStateAction<Record<string, boolean>>
  >;
  readonly customInnInputs: Readonly<Record<string, string>>;
  readonly setCustomInnInputs: React.Dispatch<React.SetStateAction<Record<string, string>>>;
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
}

export function PharmaExpansionDrawer({
  block,
  blockIdx,
  isBusy = false,
  pharmaMatches,
  openPharmaDrawers,
  setOpenPharmaDrawers,
  showInternationalByDrawer,
  setShowInternationalByDrawer,
  customInnInputs,
  setCustomInnInputs,
  getActiveExpansionForClass,
  handleTogglePharmaMolecule,
  handleToggleInternationalPharmaInn,
  handleSelectAllPharmaClass,
  handleClearAllPharmaClass,
  handleAddCustomPharmaInn,
  handleRemoveCustomPharmaInn
}: PharmaExpansionDrawerProps) {
  const { t } = useTranslation();

  if (pharmaMatches.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2 pt-1">
      {pharmaMatches.map((cls) => {
        const drawerKey = `${blockIdx}-${cls.meshUi}`;
        const isDrawerOpen = openPharmaDrawers[drawerKey] ?? false;
        const {
          terms: selectedTerms,
          internationalTerms,
          customTerms
        } = getActiveExpansionForClass(block, cls.meshUi);
        const siblingCoveredTerms = getSiblingCoveredInnTermsForClass(block, cls.meshUi);
        const selectedSet = new Set(
          selectedTerms.map((item) => item.trim().toLowerCase())
        );
        const selectedFrCount = cls.molecules.filter((m) => selectedSet.has(m.inn)).length;
        const selectedIntlCount = cls.internationalInns.filter((inn) =>
          selectedSet.has(inn)
        ).length;
        const showInternational =
          showInternationalByDrawer[drawerKey] ??
          (selectedIntlCount > 0 || internationalTerms.length > 0);
        const hasInternationalScopeActive =
          showInternational || selectedIntlCount > 0 || customTerms.length > 0;
        const totalSelectedMolecules =
          selectedFrCount + selectedIntlCount + customTerms.length;
        const totalSelectablePool = showInternational
          ? cls.molecules.length + cls.internationalInns.length
          : cls.molecules.length;
        const allSelectableSelected =
          totalSelectablePool > 0 &&
          selectedFrCount === cls.molecules.length &&
          (!showInternational || selectedIntlCount === cls.internationalInns.length);
        const nothingSelected = totalSelectedMolecules === 0;
        const freshnessMonth = formatPharmaFreshnessMonth(cls.generatedAt, cls.freshnessMonth);
        const isStale = isPharmaSnapshotStale(cls.generatedAt);
        const drawerHeading = cls.isCytokineTarget
          ? t.step2.pharmaCytokineDrawerTitle
          : cls.classType === 'atc4_secondary' && cls.atc4Key
            ? t.step2.pharmaAtc4DrawerTitle
                .replace('{label}', cls.labelFr || cls.meshLabel)
                .replace('{atc4}', cls.atc4Key)
            : t.step2.pharmaDrawerTitle;

        return (
          <div
            key={drawerKey}
            className="rounded-lg border border-slate-200 bg-white overflow-hidden"
          >
            <button
              type="button"
              onClick={() =>
                setOpenPharmaDrawers((prev) => ({
                  ...prev,
                  [drawerKey]: !isDrawerOpen
                }))
              }
              className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <div className="flex items-start gap-1.5 min-w-0">
                <Pill className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
                <span
                  title={drawerHeading}
                  className="text-[11px] font-semibold text-slate-800 leading-snug break-words"
                >
                  {drawerHeading}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${
                    totalSelectedMolecules > 0
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border border-slate-200'
                  }`}
                >
                  {t.step2.pharmaSelectedSummary
                    .replace('{selected}', String(totalSelectedMolecules))
                    .replace('{total}', String(totalSelectablePool))}
                </span>
                {isDrawerOpen ? (
                  <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                )}
              </div>
            </button>

            {isDrawerOpen && (
              <div className="px-2.5 pb-2.5 pt-2 border-t border-slate-100 space-y-2 bg-slate-50/40">
                {/* Bandeau très visible de périmètre (France uniquement vs International OMS ATC) */}
                <div
                  className={`p-2 rounded-md border text-[10px] leading-snug ${
                    hasInternationalScopeActive
                      ? 'bg-indigo-50/70 border-indigo-200 text-indigo-950'
                      : 'bg-amber-50/70 border-amber-200 text-amber-950'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Info
                      className={`w-3 h-3 shrink-0 ${
                        hasInternationalScopeActive ? 'text-indigo-600' : 'text-amber-600'
                      }`}
                    />
                    <span>
                      {hasInternationalScopeActive
                        ? t.step2.pharmaIntlScopeBannerTitle
                        : t.step2.pharmaFranceScopeBannerTitle}
                    </span>
                  </div>
                  {!hasInternationalScopeActive && (
                    <p className="mt-0.5 text-amber-900/90">
                      {t.step2.pharmaFranceScopeBannerHint}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={allSelectableSelected || isBusy}
                      onClick={() =>
                        handleSelectAllPharmaClass(blockIdx, cls, showInternational)
                      }
                      className="px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[10px] font-medium cursor-pointer transition-colors disabled:opacity-45 disabled:bg-slate-50 disabled:text-slate-400 disabled:hover:bg-slate-50 disabled:cursor-not-allowed"
                    >
                      {t.step2.pharmaSelectAllBtn}
                    </button>
                    <button
                      type="button"
                      disabled={nothingSelected || isBusy}
                      onClick={() => handleClearAllPharmaClass(blockIdx, cls)}
                      className="px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[10px] font-medium cursor-pointer transition-colors disabled:opacity-45 disabled:bg-slate-50 disabled:text-slate-400 disabled:hover:bg-slate-50 disabled:cursor-not-allowed"
                    >
                      {t.step2.pharmaClearAllBtn}
                    </button>
                  </div>
                  <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-600">
                    {(hasInternationalScopeActive
                      ? t.step2.pharmaSnapshotTraceIntlBadge
                      : t.step2.pharmaSnapshotTraceBadge
                    ).replace('{month}', freshnessMonth)}
                  </span>
                </div>

                {cls.internationalInns.length > 0 && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-indigo-900 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={isBusy}
                      checked={showInternational}
                      onChange={(e) =>
                        setShowInternationalByDrawer((prev) => ({
                          ...prev,
                          [drawerKey]: e.target.checked
                        }))
                      }
                      className="rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-50"
                    />
                    <span>
                      {t.step2.pharmaIncludeInternationalToggle.replace(
                        '{count}',
                        String(cls.internationalInns.length)
                      )}
                    </span>
                  </label>
                )}

                <p className="text-[10px] text-slate-500 leading-snug">
                  {t.step2.pharmaScopeHint}
                </p>

                {isStale && (
                  <div className="p-2 rounded-md bg-amber-50 border border-amber-200 text-[10px] text-amber-900 flex items-start gap-1.5">
                    <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      {t.step2.pharmaSnapshotStaleWarning.replace('{month}', freshnessMonth)}
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 max-h-56 overflow-y-auto pr-0.5">
                  {cls.molecules.map((mol, molIdx) => {
                    const checked = selectedSet.has(mol.inn);
                    const isAlreadyInAxis = expandMoleculeSearchTerms(mol).some((term) =>
                      siblingCoveredTerms.has(term)
                    );
                    return (
                      <label
                        key={mol.inn}
                        className={`flex items-start gap-1.5 px-2 py-1 rounded-md border text-[11px] cursor-pointer transition-colors ${
                          checked
                            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                            : isAlreadyInAxis
                              ? 'bg-slate-50 border-indigo-200/80 text-slate-700 hover:bg-slate-100/70'
                              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={isBusy}
                          checked={checked}
                          onChange={() => handleTogglePharmaMolecule(blockIdx, cls, molIdx)}
                          className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-50"
                        />
                        <span className="min-w-0 leading-tight">
                          <span className="font-mono font-medium break-words">{mol.inn}</span>
                          {mol.aliases.length > 0 && (
                            <span className="text-[10px] text-slate-500 font-mono ml-1">
                              (+ {mol.aliases.join(', ')})
                            </span>
                          )}
                          {mol.marketedStatus === 'combination_only' && (
                            <span className="inline-block ml-1 px-1 py-0.2 rounded bg-amber-50 border border-amber-200 text-[9px] font-semibold text-amber-800">
                              {t.step2.pharmaCombinationOnlyBadge}
                            </span>
                          )}
                          {isAlreadyInAxis && (
                            <span className="inline-block ml-1 px-1 py-0.2 rounded bg-indigo-50 border border-indigo-200 text-[9px] font-semibold text-indigo-700">
                              {t.step2.pharmaAlreadyInAxisBadge}
                            </span>
                          )}
                        </span>
                      </label>
                    );
                  })}

                  {showInternational &&
                    cls.internationalInns.map((intlInn) => {
                      const checked = selectedSet.has(intlInn);
                      const isAlreadyInAxis = siblingCoveredTerms.has(intlInn);
                      return (
                        <label
                          key={`intl-${intlInn}`}
                          className={`flex items-start gap-1.5 px-2 py-1 rounded-md border text-[11px] cursor-pointer transition-colors ${
                            checked
                              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                              : 'bg-indigo-50/30 border-indigo-200/80 text-slate-700 hover:bg-indigo-50/60'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={isBusy}
                            checked={checked}
                            onChange={() =>
                              handleToggleInternationalPharmaInn(blockIdx, cls, intlInn)
                            }
                            className="mt-0.5 rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer disabled:opacity-50"
                          />
                          <span className="min-w-0 leading-tight">
                            <span className="font-mono font-medium break-words">{intlInn}</span>
                            <span className="inline-block ml-1 px-1 py-0.2 rounded bg-amber-50 border border-amber-200 text-[9px] font-semibold text-amber-800">
                              {t.step2.pharmaOutsideFranceBadge}
                            </span>
                            {isAlreadyInAxis && (
                              <span className="inline-block ml-1 px-1 py-0.2 rounded bg-indigo-50 border border-indigo-200 text-[9px] font-semibold text-indigo-700">
                                {t.step2.pharmaAlreadyInAxisBadge}
                              </span>
                            )}
                          </span>
                        </label>
                      );
                    })}
                </div>

                {customTerms.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {customTerms.map((customTerm) => (
                      <span
                        key={customTerm}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 border border-indigo-200 text-[10px] font-mono text-indigo-900"
                      >
                        <span>{customTerm}</span>
                        <span className="text-[9px] font-sans font-semibold text-indigo-600">
                          ({t.step2.pharmaCustomBadge})
                        </span>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleRemoveCustomPharmaInn(blockIdx, cls, customTerm)}
                          className="text-indigo-400 hover:text-rose-600 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-1.5 pt-0.5">
                  <input
                    type="text"
                    disabled={isBusy}
                    value={customInnInputs[drawerKey] || ''}
                    onChange={(e) =>
                      setCustomInnInputs((prev) => ({
                        ...prev,
                        [drawerKey]: e.target.value
                      }))
                    }
                    onKeyDown={(e) =>
                      e.key === 'Enter' && handleAddCustomPharmaInn(blockIdx, cls)
                    }
                    placeholder={t.step2.pharmaCustomInputPlaceholder}
                    className="flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-mono text-slate-800 placeholder:font-sans placeholder:text-slate-400 disabled:opacity-60 disabled:cursor-not-allowed"
                  />
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleAddCustomPharmaInn(blockIdx, cls)}
                    className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-900 disabled:opacity-50 disabled:cursor-not-allowed text-white text-[10px] font-semibold cursor-pointer shrink-0"
                  >
                    {t.step2.pharmaCustomAddBtn}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
