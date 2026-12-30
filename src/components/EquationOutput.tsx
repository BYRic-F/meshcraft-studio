import { useMemo, useRef, useState } from 'react';
import {
  Copy,
  Check,
  Bookmark,
  Sparkles,
  RefreshCw,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Info,
  XCircle,
  Target,
  ChevronDown,
  ChevronUp,
  ExternalLink
} from 'lucide-react';
import {
  buildQuerySyntax,
  buildEffectivePipelineSettings,
  canShowDeactivateComparatorEditorialShortcut,
  canShowDeactivateOutcomeEditorialShortcut,
  isMappedBlockActive,
  isPubMedCountStaleForResult,
  resolveVerifiedRemovableConcepts,
  shouldShowAddPharmaClassShortcut,
  type MappedBlock,
  type PicoInputs,
  type PipelineSettings,
  type AuditObservationEntry,
  type PressCriterionScore,
  type PressStatusLevel
} from '../services/multiAgentWorkflow';
import type { CompiledAxisInventory, StructuredAxis } from '../types/structuredQuery';
import {
  isPubMedGetUrlTooLong,
  type ExcludedPharmaSuperclassInfo,
  type PharmaClassLookupResult
} from '../services/pharmaExpansionService';
import type { AuditRefinementResult } from '../services/localAiService';
import {
  auditMultiBaseTranslationDeterministic,
  partitionAuditObservations,
  resolveRefinementCtaState,
  shouldDisplayStrategyConverged,
  type StructuredAuditRecommendation,
  type SuggestedDeactivatableAxis,
  type SuggestedRemovableConcept
} from '../services/rustEngineService';
import type { BenchmarkCoverageResult } from '../services/rayyanAndMatrixService';
import type { ProsperoDraftRecord, ProsperoReviewProgress } from '../services/prosperoService';
import ProsperoPrepPanel from './ProsperoPrepPanel';
import { useTranslation } from '../i18n';
import {
  type DbTab,
  type StatusBannerState,
  buildEditorialDecisionItems,
  computeEquationAuditMetrics,
  computeEquationQueryFlags
} from './equation/equationHelpers';
import { useEquationMutations } from './equation/useEquationMutations';
import { MeshAxesColumn } from './equation/MeshAxesColumn';
import { RefinementPreviewPanel } from './equation/RefinementPreviewPanel';
import { PressAuditPanel } from './equation/PressAuditPanel';

export interface QuerySyncPayload {
  readonly mappedBlocks?: MappedBlock[];
  readonly embaseQuery?: string;
  readonly cochraneQuery?: string;
  readonly compiledInventory?: CompiledAxisInventory[];
}

export interface EquationOutputProps {
  readonly resultData: {
    readonly pubmedQuery: string;
    readonly embaseQuery: string;
    readonly cochraneQuery: string;
    readonly lastCountedPubMedQuery?: string;
    readonly mappedBlocks: MappedBlock[];
    readonly structuredAxes?: StructuredAxis[];
    readonly compiledInventory?: CompiledAxisInventory[];
    readonly usedFallback?: boolean;
    readonly droppedComparatorReason?: 'passive_comparator' | 'unresolved_mesh';
    readonly liveResult?: {
      readonly count: number;
      readonly idList?: readonly string[];
      readonly error?: string | null;
      readonly articles: ReadonlyArray<{ readonly pmid: string; readonly title: string }>;
    };
    readonly critiqueReport?: {
      readonly score: number;
      readonly pressStatus?: PressStatusLevel;
      readonly pressAlertCount?: number;
      readonly observations: readonly AuditObservationEntry[];
      readonly recommendations: readonly string[];
      readonly structuredRecommendations?: readonly StructuredAuditRecommendation[];
      readonly suggestedPharmaClassHints?: readonly string[];
      readonly suggestedRemovableConcepts?: readonly SuggestedRemovableConcept[];
      readonly suggestedAxesToTest?: readonly SuggestedDeactivatableAxis[];
      readonly pressBreakdown?: readonly PressCriterionScore[];
      readonly evaluatorModel?: string;
    };
  };
  readonly picoInputs?: PicoInputs;
  readonly rawClinicalQuestion?: string;
  readonly settings?: PipelineSettings;
  readonly onSaveHistory: (query: string) => void;
  readonly isSaved: boolean;
  readonly onPreviewAuditRefinement?: () => Promise<AuditRefinementResult | null>;
  readonly onCommitAuditRefinement?: (preview: AuditRefinementResult) => Promise<boolean | void>;
  readonly isRefiningAudit?: boolean;
  readonly isPatchStabilized?: boolean;
  readonly refinementCount?: number;
  readonly onUpdatePubMedQuery?: (newQuery: string, syncPayload?: QuerySyncPayload) => Promise<boolean | void>;
  readonly onRefreshPubMedAndAudit?: (newQuery?: string, syncPayload?: QuerySyncPayload) => Promise<void>;
  readonly onUpdateSecondaryQuery?: (target: 'embase' | 'cochrane', query: string) => void;
  readonly onToggleEmbaseExcludeConferenceAbstracts?: (exclude: boolean) => void;
  readonly onSyncBlocksAndQueries?: (payload: {
    readonly mappedBlocks: MappedBlock[];
    readonly pubmedQuery: string;
    readonly embaseQuery: string;
    readonly cochraneQuery: string;
    readonly compiledInventory?: CompiledAxisInventory[];
  }) => void;
  readonly onToggleAxisActive?: (picoType: MappedBlock['picoType'], nextActive: boolean) => void;
  readonly isGenerating?: boolean;
  readonly isUpdatingQuery?: boolean;
  readonly isPubMedCountStale?: boolean;
  readonly onRunAiAudit?: () => void | Promise<void>;
  readonly isRunningAiAudit?: boolean;
  readonly isAiAuditStale?: boolean;
  readonly onBackToStep1?: () => void;
  readonly onGoToStep3?: () => void;
  readonly reviewProgress?: ProsperoReviewProgress;
  readonly prosperoDraft?: ProsperoDraftRecord | null;
  readonly onProsperoDraftChange?: (draft: ProsperoDraftRecord | null) => void;
}

export default function EquationOutput({
  resultData,
  picoInputs,
  rawClinicalQuestion,
  settings,
  onSaveHistory,
  isSaved,
  onPreviewAuditRefinement,
  onCommitAuditRefinement,
  isRefiningAudit,
  isPatchStabilized = false,
  refinementCount = 0,
  onUpdatePubMedQuery,
  onRefreshPubMedAndAudit,
  onUpdateSecondaryQuery,
  onToggleEmbaseExcludeConferenceAbstracts,
  onSyncBlocksAndQueries,
  onToggleAxisActive,
  isGenerating = false,
  isUpdatingQuery,
  isPubMedCountStale,
  onRunAiAudit,
  isRunningAiAudit = false,
  isAiAuditStale = false,
  onBackToStep1,
  onGoToStep3,
  reviewProgress,
  prosperoDraft,
  onProsperoDraftChange
}: EquationOutputProps) {
  const { t } = useTranslation();
  const [activeDbTab, setActiveDbTab] = useState<DbTab>('pubmed');
  const [syncedResultData, setSyncedResultData] = useState(resultData);
  const [editableBlocks, setEditableBlocks] = useState<MappedBlock[]>(resultData?.mappedBlocks || []);
  const [customPubMedQuery, setCustomPubMedQuery] = useState<string>(resultData?.pubmedQuery || '');
  const [customEmbaseQuery, setCustomEmbaseQuery] = useState<string>(resultData?.embaseQuery || '');
  const [customCochraneQuery, setCustomCochraneQuery] = useState<string>(resultData?.cochraneQuery || '');

  const [newTermInputs, setNewTermInputs] = useState<Record<number, string>>({});
  const [copiedTab, setCopiedTab] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<StatusBannerState | null>(null);

  // Aperçu avant validation de l'affinage IA
  const [pendingRefinement, setPendingRefinement] = useState<AuditRefinementResult | null>(null);

  // Accordéon PMID repères (replié par défaut)
  const [showBenchmark, setShowBenchmark] = useState(false);
  const [benchmarkInput, setBenchmarkInput] = useState('');
  const [benchmarkResult, setBenchmarkResult] = useState<BenchmarkCoverageResult | null>(null);
  const [expandedSynonymsByBlock, setExpandedSynonymsByBlock] = useState<Record<number, boolean>>({});
  const [pharmaMatchesByBlock, setPharmaMatchesByBlock] = useState<
    Record<number, readonly PharmaClassLookupResult[]>
  >({});
  const [excludedSuperclassesByBlock, setExcludedSuperclassesByBlock] = useState<
    Record<number, readonly ExcludedPharmaSuperclassInfo[]>
  >({});
  const [openPharmaDrawers, setOpenPharmaDrawers] = useState<Record<string, boolean>>({});
  const [showInternationalByDrawer, setShowInternationalByDrawer] = useState<
    Record<string, boolean>
  >({});
  const [customInnInputs, setCustomInnInputs] = useState<Record<string, string>>({});
  const [openQualifierPickerKey, setOpenQualifierPickerKey] = useState<string | null>(null);
  const [openPharmaClassPickerByBlock, setOpenPharmaClassPickerByBlock] = useState<
    Record<number, boolean>
  >({});
  const [pharmaClassQueryByBlock, setPharmaClassQueryByBlock] = useState<Record<number, string>>({});
  const [pharmaClassResultsByBlock, setPharmaClassResultsByBlock] = useState<
    Record<number, readonly PharmaClassLookupResult[]>
  >({});
  const [replaceGenericByBlock, setReplaceGenericByBlock] = useState<Record<number, boolean>>({});
  const [verifiedSuggestedPharmaClasses, setVerifiedSuggestedPharmaClasses] = useState<
    readonly PharmaClassLookupResult[]
  >([]);
  const blockRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const pharmaSearchInputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const pharmaSearchSeqRef = useRef<Record<number, number>>({});

  if (resultData !== syncedResultData) {
    const blocksChanged = resultData?.mappedBlocks !== syncedResultData?.mappedBlocks;
    const isExternalBlocksChange =
      blocksChanged && (resultData?.mappedBlocks || []) !== editableBlocks;
    const pubmedChanged = resultData?.pubmedQuery !== syncedResultData?.pubmedQuery;
    const embaseChanged = resultData?.embaseQuery !== syncedResultData?.embaseQuery;
    const cochraneChanged = resultData?.cochraneQuery !== syncedResultData?.cochraneQuery;
    const liveChanged = resultData?.liveResult !== syncedResultData?.liveResult;
    setSyncedResultData(resultData);
    if (isExternalBlocksChange) {
      setEditableBlocks(resultData?.mappedBlocks || []);
    }
    if (pubmedChanged && (resultData?.pubmedQuery || '') !== customPubMedQuery) {
      setCustomPubMedQuery(resultData?.pubmedQuery || '');
    }
    if (embaseChanged && (resultData?.embaseQuery || '') !== customEmbaseQuery) {
      setCustomEmbaseQuery(resultData?.embaseQuery || '');
    }
    if (cochraneChanged && (resultData?.cochraneQuery || '') !== customCochraneQuery) {
      setCustomCochraneQuery(resultData?.cochraneQuery || '');
    }
    if (isExternalBlocksChange || pubmedChanged || liveChanged) {
      setPendingRefinement(null);
    }
    if (isExternalBlocksChange) {
      setExpandedSynonymsByBlock({});
      setOpenQualifierPickerKey(null);
      setOpenPharmaClassPickerByBlock({});
      setPharmaClassQueryByBlock({});
      setPharmaClassResultsByBlock({});
      setReplaceGenericByBlock({});
    }
  }

  const hasIcBlocks = editableBlocks.some(
    (block) => block.picoType === 'I' || block.picoType === 'C'
  );
  const activePositiveBlockCount = editableBlocks.filter(
    (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
  ).length;
  const activeIBlockIdx = editableBlocks.findIndex(
    (b) => b.picoType === 'I' && isMappedBlockActive(b)
  );
  const activeIBlock = activeIBlockIdx >= 0 ? editableBlocks[activeIBlockIdx] : undefined;

  const critiqueObservationsProp = resultData?.critiqueReport?.observations;
  const critiqueStructuredRecsProp = resultData?.critiqueReport?.structuredRecommendations;
  const critiqueSuggestedPharmaHintsProp = resultData?.critiqueReport?.suggestedPharmaClassHints;
  const critiqueSuggestedRemovableProp = resultData?.critiqueReport?.suggestedRemovableConcepts;
  const critiqueSuggestedAxesToTestProp = resultData?.critiqueReport?.suggestedAxesToTest;

  const isStep2Busy = Boolean(
    isGenerating || isUpdatingQuery || isRefiningAudit || isRunningAiAudit
  );

  const mutations = useEquationMutations({
    t,
    resultData,
    settings,
    editableBlocks,
    setEditableBlocks,
    setCustomPubMedQuery,
    setCustomEmbaseQuery,
    setCustomCochraneQuery,
    newTermInputs,
    setNewTermInputs,
    setCopiedTab,
    setStatusBanner,
    pendingRefinement,
    setPendingRefinement,
    benchmarkInput,
    setBenchmarkResult,
    setPharmaMatchesByBlock,
    setExcludedSuperclassesByBlock,
    setOpenPharmaDrawers,
    customInnInputs,
    setCustomInnInputs,
    setOpenQualifierPickerKey,
    openPharmaClassPickerByBlock,
    setOpenPharmaClassPickerByBlock,
    setPharmaClassQueryByBlock,
    setPharmaClassResultsByBlock,
    replaceGenericByBlock,
    setVerifiedSuggestedPharmaClasses,
    blockRefs,
    pharmaSearchInputRefs,
    pharmaSearchSeqRef,
    hasIcBlocks,
    activeIBlock,
    critiqueSuggestedPharmaHintsProp,
    isRefiningAudit,
    isStep2Busy,
    customPubMedQuery,
    customEmbaseQuery,
    customCochraneQuery,
    onPreviewAuditRefinement,
    onCommitAuditRefinement,
    onUpdatePubMedQuery,
    onUpdateSecondaryQuery,
    onSyncBlocksAndQueries,
    onToggleAxisActive
  });

  const effectivePharmaMatchesByBlock = hasIcBlocks ? pharmaMatchesByBlock : {};
  const effectiveExcludedSuperclassesByBlock = hasIcBlocks ? excludedSuperclassesByBlock : {};

  const effectiveIsPubMedCountStale =
    isPubMedCountStale ?? isPubMedCountStaleForResult(resultData);
  const isPubMedQueryModified =
    effectiveIsPubMedCountStale ||
    customPubMedQuery.trim() !== (resultData?.pubmedQuery || '').trim();
  const isPubMedUrlTooLong = isPubMedGetUrlTooLong(customPubMedQuery);
  const pubmedDirectOpenUrl = `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(customPubMedQuery)}`;

  const currentQueryText = activeDbTab === 'pubmed'
    ? customPubMedQuery
    : activeDbTab === 'embase'
      ? customEmbaseQuery
      : customCochraneQuery;

  const queryFlags = computeEquationQueryFlags({
    settings,
    picoInputs,
    editableBlocks,
    droppedComparatorReason: resultData?.droppedComparatorReason
  });
  const multiBaseAudit =
    activeDbTab === 'embase' || activeDbTab === 'cochrane'
      ? auditMultiBaseTranslationDeterministic({
          target: activeDbTab,
          query: currentQueryText,
          hasHumansCochraneFilter: queryFlags.hasHumansCochraneFilter,
          hasDateRange: queryFlags.hasDateRangeFilter,
          approach: settings?.approach
        })
      : null;

  const auditMetrics = computeEquationAuditMetrics(resultData);
  const { hitCount, pubmedError, rawObservations, computedPressStatus, computedAlertCount } =
    auditMetrics;

  const isStrategyConverged = shouldDisplayStrategyConverged({
    pressStatus: computedPressStatus,
    refinementCount,
    hitCount,
    pubmedError,
    isAiAuditStale,
    isPubMedQueryModified
  });
  const refinementCta = resolveRefinementCtaState({
    computedPressStatus,
    isStrategyConverged,
    isPatchStabilized: Boolean(isPatchStabilized),
    isAiAuditStale: Boolean(isAiAuditStale),
    isPubMedQueryModified,
    refinementCount,
    hitCount,
    pubmedError,
    observations: rawObservations,
    structuredRecommendations: resultData?.critiqueReport?.structuredRecommendations
  });

  const partitionedObservations = useMemo(
    () => partitionAuditObservations(critiqueObservationsProp),
    [critiqueObservationsProp]
  );

  const { editorialRecommendations, editorialObservationTexts, editorialDecisionItems } = useMemo(
    () => buildEditorialDecisionItems(partitionedObservations, critiqueStructuredRecsProp),
    [partitionedObservations, critiqueStructuredRecsProp]
  );

  const showDisableOutcomeShortcut = useMemo(
    () =>
      canShowDeactivateOutcomeEditorialShortcut({
        blocks: editableBlocks,
        editorialDecisionTexts: editorialDecisionItems,
        suggestedAxesToTest: critiqueSuggestedAxesToTestProp
      }),
    [editableBlocks, editorialDecisionItems, critiqueSuggestedAxesToTestProp]
  );
  const showDisableComparatorShortcut = useMemo(
    () =>
      canShowDeactivateComparatorEditorialShortcut({
        blocks: editableBlocks,
        editorialDecisionTexts: editorialDecisionItems,
        suggestedAxesToTest: critiqueSuggestedAxesToTestProp
      }),
    [editableBlocks, editorialDecisionItems, critiqueSuggestedAxesToTestProp]
  );

  const verifiedRemovableConcepts = useMemo(
    () => resolveVerifiedRemovableConcepts(editableBlocks, critiqueSuggestedRemovableProp, 3),
    [editableBlocks, critiqueSuggestedRemovableProp]
  );

  const effectiveVerifiedPharmaSuggestions =
    critiqueSuggestedPharmaHintsProp && critiqueSuggestedPharmaHintsProp.length > 0 && activeIBlock
      ? verifiedSuggestedPharmaClasses
      : [];

  const showAddPharmaClassShortcut = shouldShowAddPharmaClassShortcut({
    activeIBlock,
    verifiedPharmaHintsCount: effectiveVerifiedPharmaSuggestions.length,
    excludedSuperclassesCount:
      activeIBlockIdx >= 0
        ? (effectiveExcludedSuperclassesByBlock[activeIBlockIdx]?.length ?? 0)
        : 0,
    pharmaMatchesCount:
      activeIBlockIdx >= 0 ? (effectivePharmaMatchesByBlock[activeIBlockIdx]?.length ?? 0) : 0,
    editorialDecisionTexts: editorialDecisionItems
  });

  const compiledFromBlocks = useMemo(
    () => buildQuerySyntax(editableBlocks, buildEffectivePipelineSettings(settings)),
    [editableBlocks, settings]
  );
  const compiledFromBlocksPubMed = compiledFromBlocks.pubmedQuery.trim();
  const compiledFromBlocksEmbase = compiledFromBlocks.embaseQuery.trim();
  const isManualTextareaDivergent =
    activeDbTab === 'pubmed' &&
    customPubMedQuery.trim().length > 0 &&
    customPubMedQuery.trim() !== compiledFromBlocksPubMed;
  const isManualEmbaseDivergent =
    Boolean(compiledFromBlocksEmbase) &&
    customEmbaseQuery.trim().length > 0 &&
    customEmbaseQuery.trim() !== compiledFromBlocksEmbase;

  return (
    <section className="space-y-6">
      {/* En-tête de l'étape 2 */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
            {t.step2.badge}
          </span>
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
            {t.step2.title}
          </h1>
          <p className="text-xs text-slate-500 max-w-2xl">
            {t.step2.subtitle}
          </p>
        </div>

        {/* Compteurs clés (Hits PubMed & Score PRISMA-S) */}
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div
            className={`px-4 py-2.5 rounded-xl border ${
              pubmedError
                ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                : isPubMedQueryModified
                  ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                  : 'bg-slate-50 border-slate-200'
            }`}
          >
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-slate-500">
              <span>{t.step2.pubmedHitsLabel}</span>
              {!pubmedError && isPubMedQueryModified && (
                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                  {t.step2.pubmedCountStaleBadge}
                </span>
              )}
            </div>
            <div className={`text-lg font-bold font-mono ${pubmedError ? 'text-rose-700' : 'text-slate-900'}`}>
              {pubmedError ? t.step2.pubmedUnavailableValue : hitCount.toLocaleString('fr-FR')}
            </div>
          </div>

          <div
            className={`px-4 py-2.5 rounded-xl border ${
              computedPressStatus === 'compliant'
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                : computedPressStatus === 'needs_refinement'
                  ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                  : 'bg-rose-50/70 border-rose-200 text-rose-900'
            }`}
          >
            <div className="text-[11px] font-medium opacity-80">{t.step2.auditScoreLabel}</div>
            <div className="flex items-center gap-1.5 text-sm font-bold mt-0.5">
              {computedPressStatus === 'compliant' ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{t.step2.pressStatusCompliant}</span>
                </>
              ) : computedPressStatus === 'needs_refinement' ? (
                <>
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    {t.step2.pressStatusNeedsRefinement}
                    {computedAlertCount > 0 && (
                      <span className="ml-1.5 text-xs font-semibold opacity-90">
                        ({computedAlertCount}{' '}
                        {computedAlertCount === 1
                          ? t.step2.pressAlertSingle
                          : t.step2.pressAlertPlural}
                        )
                      </span>
                    )}
                  </span>
                </>
              ) : (
                <>
                  <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{t.step2.pressStatusRevisionRequired}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {pubmedError && (
        <div className="p-3.5 rounded-xl border border-rose-200 bg-rose-50 text-xs text-rose-900 flex items-start gap-2.5">
          <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <strong className="font-semibold">{t.step2.pubmedErrorBannerPrefix}</strong>{' '}
            <span>{pubmedError}</span>
          </div>
        </div>
      )}

      {statusBanner && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            statusBanner.kind === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2
              className={`w-4 h-4 shrink-0 ${
                statusBanner.kind === 'success' ? 'text-emerald-600' : 'text-amber-600'
              }`}
            />
            <span>{statusBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="font-bold cursor-pointer opacity-75 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      {/* Grille principale 2 colonnes : Gauche = Descripteurs MeSH | Droite = Équations & Audit */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Colonne Gauche (5/12) : Descripteurs MeSH validés par axe */}
        <MeshAxesColumn
          editableBlocks={editableBlocks}
          activePositiveBlockCount={activePositiveBlockCount}
          isGenerating={isGenerating}
          isUpdatingQuery={isUpdatingQuery}
          isRefiningAudit={isRefiningAudit}
          isRunningAiAudit={isRunningAiAudit}
          blockRefs={blockRefs}
          pharmaSearchInputRefs={pharmaSearchInputRefs}
          openQualifierPickerKey={openQualifierPickerKey}
          setOpenQualifierPickerKey={setOpenQualifierPickerKey}
          effectiveExcludedSuperclassesByBlock={effectiveExcludedSuperclassesByBlock}
          effectivePharmaMatchesByBlock={effectivePharmaMatchesByBlock}
          openPharmaDrawers={openPharmaDrawers}
          setOpenPharmaDrawers={setOpenPharmaDrawers}
          showInternationalByDrawer={showInternationalByDrawer}
          setShowInternationalByDrawer={setShowInternationalByDrawer}
          customInnInputs={customInnInputs}
          setCustomInnInputs={setCustomInnInputs}
          openPharmaClassPickerByBlock={openPharmaClassPickerByBlock}
          setOpenPharmaClassPickerByBlock={setOpenPharmaClassPickerByBlock}
          pharmaClassQueryByBlock={pharmaClassQueryByBlock}
          pharmaClassResultsByBlock={pharmaClassResultsByBlock}
          replaceGenericByBlock={replaceGenericByBlock}
          setReplaceGenericByBlock={setReplaceGenericByBlock}
          expandedSynonymsByBlock={expandedSynonymsByBlock}
          setExpandedSynonymsByBlock={setExpandedSynonymsByBlock}
          newTermInputs={newTermInputs}
          setNewTermInputs={setNewTermInputs}
          hasComparatorDroppedNotice={queryFlags.hasComparatorDroppedNotice}
          isPassiveDropped={queryFlags.isPassiveDropped}
          handleToggleAxisActive={mutations.handleToggleAxisActive}
          toggleDescriptorOption={mutations.toggleDescriptorOption}
          handleRemoveDescriptor={mutations.handleRemoveDescriptor}
          handleToggleQualifier={mutations.handleToggleQualifier}
          handleTogglePharmaClassPicker={mutations.handleTogglePharmaClassPicker}
          handlePharmaClassSearchChange={mutations.handlePharmaClassSearchChange}
          handleSelectPharmaClassToAdd={mutations.handleSelectPharmaClassToAdd}
          handleRemoveEntryTerm={mutations.handleRemoveEntryTerm}
          handleAddEntryTerm={mutations.handleAddEntryTerm}
          getActiveExpansionForClass={mutations.getActiveExpansionForClass}
          handleTogglePharmaMolecule={mutations.handleTogglePharmaMolecule}
          handleToggleInternationalPharmaInn={mutations.handleToggleInternationalPharmaInn}
          handleSelectAllPharmaClass={mutations.handleSelectAllPharmaClass}
          handleClearAllPharmaClass={mutations.handleClearAllPharmaClass}
          handleAddCustomPharmaInn={mutations.handleAddCustomPharmaInn}
          handleRemoveCustomPharmaInn={mutations.handleRemoveCustomPharmaInn}
          handleToggleDemographicExclusion={mutations.handleToggleDemographicExclusion}
        />

        {/* Colonne Droite (7/12) : Équations PubMed / Embase / CENTRAL, Audit & PMID repères */}
        <div className="lg:col-span-7 space-y-5">
          {/* Carte Équations Booléennes */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              {/* Onglets des 3 bases */}
              <div className="inline-flex rounded-xl bg-slate-100 p-1">
                {(
                  [
                    { id: 'pubmed', label: 'PubMed / MEDLINE' },
                    { id: 'embase', label: 'Embase.com' },
                    { id: 'cochrane', label: 'Cochrane CENTRAL' }
                  ] as const
                ).map(db => (
                  <button
                    key={db.id}
                    type="button"
                    onClick={() => setActiveDbTab(db.id)}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      activeDbTab === db.id
                        ? 'bg-white text-indigo-700 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {db.label}
                  </button>
                ))}
              </div>

              {/* Actions Copier, Ouvrir sur PubMed & Sauvegarder */}
              <div className="flex flex-wrap items-center gap-2">
                {activeDbTab === 'pubmed' && customPubMedQuery.trim().length > 0 && (
                  !isPubMedUrlTooLong ? (
                    <a
                      href={pubmedDirectOpenUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-slate-500" />
                      <span>{t.step2.openOnPubMedBtn}</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled
                      title={t.step2.pubmedUrlTooLongWarning}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-xs font-semibold opacity-80 cursor-not-allowed"
                    >
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                      <span>{t.step2.openOnPubMedBtn}</span>
                    </button>
                  )
                )}

                <button
                  type="button"
                  onClick={() => mutations.handleCopy(currentQueryText, activeDbTab)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  {copiedTab === activeDbTab ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span className="text-emerald-700">{t.step2.copiedLabel}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-slate-500" />
                      <span>{t.step2.copyQueryBtn}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onSaveHistory(customPubMedQuery)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                    isSaved
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  <span>{isSaved ? t.step2.savedBtn : t.step2.saveBtn}</span>
                </button>
              </div>
            </div>

            {/* Zone d'édition de l'équation avec police monospace haute lisibilité et hauteur adaptative */}
            <div className="space-y-1.5">
              {isManualTextareaDivergent && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={isStep2Busy}
                    onClick={mutations.handleResetQueryFromBlocks}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:text-indigo-900 underline underline-offset-2 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{t.step2.resetFromBlocksLink}</span>
                  </button>
                </div>
              )}
              <textarea
                rows={Math.max(8, Math.min(24, currentQueryText.split('\n').length + 3))}
                value={currentQueryText}
                disabled={isStep2Busy}
                onChange={e => {
                  if (isStep2Busy) return;
                  const nextVal = e.target.value;
                  if (activeDbTab === 'pubmed') {
                    setCustomPubMedQuery(nextVal);
                    onSyncBlocksAndQueries?.({
                      mappedBlocks: editableBlocks,
                      pubmedQuery: nextVal,
                      embaseQuery: customEmbaseQuery,
                      cochraneQuery: customCochraneQuery,
                      compiledInventory: resultData.compiledInventory
                    });
                  } else if (activeDbTab === 'embase') {
                    setCustomEmbaseQuery(nextVal);
                    onUpdateSecondaryQuery?.('embase', nextVal);
                  } else {
                    setCustomCochraneQuery(nextVal);
                    onUpdateSecondaryQuery?.('cochrane', nextVal);
                  }
                }}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-slate-900 focus:border-indigo-600 focus:bg-white focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed"
              />
            </div>

            {activeDbTab === 'pubmed' && isPubMedUrlTooLong && (
              <div className="p-2.5 rounded-xl border border-amber-200 bg-amber-50/70 text-xs text-amber-900 flex items-start gap-2 leading-relaxed">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>{t.step2.pubmedUrlTooLongWarning}</span>
              </div>
            )}

            {activeDbTab === 'embase' && onToggleEmbaseExcludeConferenceAbstracts && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    title={
                      isManualEmbaseDivergent
                        ? t.step2.embaseExcludeConfAbstractsDisabledHint
                        : undefined
                    }
                    className={`inline-flex items-center gap-2 text-xs font-medium ${
                      isManualEmbaseDivergent
                        ? 'text-slate-400 cursor-not-allowed'
                        : 'text-slate-800 cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(settings?.excludeEmbaseConferenceAbstracts)}
                      disabled={isManualEmbaseDivergent || isStep2Busy}
                      onChange={(e) => onToggleEmbaseExcludeConferenceAbstracts(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-50"
                    />
                    <span>{t.step2.embaseExcludeConfAbstractsLabel}</span>
                  </label>
                  {isManualEmbaseDivergent && (
                    <button
                      type="button"
                      disabled={isStep2Busy}
                      onClick={() => {
                        if (isStep2Busy) return;
                        setCustomEmbaseQuery(compiledFromBlocks.embaseQuery);
                        onUpdateSecondaryQuery?.('embase', compiledFromBlocks.embaseQuery);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:text-indigo-900 underline underline-offset-2 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>{t.step2.embaseResetManualEditBtn}</span>
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 leading-snug pl-5">
                  {isManualEmbaseDivergent
                    ? t.step2.embaseExcludeConfAbstractsDisabledHint
                    : t.step2.embaseExcludeConfAbstractsHint}
                </p>
              </div>
            )}

            {multiBaseAudit && (
              <div
                className={`rounded-xl border p-3.5 space-y-2 ${
                  multiBaseAudit.hasWarnings
                    ? 'bg-amber-50/50 border-amber-200'
                    : 'bg-slate-50/80 border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800">
                    {multiBaseAudit.target === 'embase'
                      ? t.step2.embaseCheckTitle
                      : t.step2.cochraneCheckTitle}
                  </span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-slate-200 text-slate-600">
                    {t.step2.multiBaseCheckBadgeOffline}
                  </span>
                </div>
                <ul className="space-y-1.5 text-xs">
                  {multiBaseAudit.checks.map((check) => {
                    const template = t.step2.multiBaseChecks[check.code];
                    const renderedText =
                      check.examples && check.examples.length > 0
                        ? template.replace('{examples}', check.examples.join(', '))
                        : template;
                    return (
                      <li key={check.code} className="flex items-start gap-2 leading-relaxed">
                        {check.severity === 'ok' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                        ) : check.severity === 'info' ? (
                          <Info className="w-3.5 h-3.5 text-sky-600 shrink-0 mt-0.5" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        )}
                        <span
                          className={
                            check.severity === 'warning'
                              ? 'text-amber-900 font-medium'
                              : check.severity === 'info'
                                ? 'text-slate-600'
                                : 'text-slate-700'
                          }
                        >
                          {renderedText}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {(onPreviewAuditRefinement ||
              refinementCta.state === 'refresh_pubmed_and_audit' ||
              (refinementCta.state === 're_audit' && onRunAiAudit)) && (
              <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  {refinementCta.state === 'refresh_pubmed_and_audit' ? (
                    <button
                      type="button"
                      disabled={Boolean(
                        customPubMedQuery.trim().length === 0 || isStep2Busy
                      )}
                      onClick={() => {
                        const syncPayload: QuerySyncPayload = {
                          mappedBlocks: editableBlocks,
                          embaseQuery: customEmbaseQuery,
                          cochraneQuery: customCochraneQuery,
                          compiledInventory: resultData.compiledInventory
                        };
                        if (onRefreshPubMedAndAudit) {
                          void onRefreshPubMedAndAudit(customPubMedQuery, syncPayload);
                        } else if (onUpdatePubMedQuery) {
                          void onUpdatePubMedQuery(customPubMedQuery, syncPayload);
                        }
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          isUpdatingQuery || isRunningAiAudit ? 'animate-spin' : ''
                        }`}
                      />
                      <span>
                        {isUpdatingQuery || isRunningAiAudit
                          ? t.step2.refreshingPubMedAndAuditBtn
                          : t.step2.refreshPubMedAndAuditBtn}
                      </span>
                    </button>
                  ) : refinementCta.state === 're_audit' && onRunAiAudit ? (
                    <button
                      type="button"
                      disabled={isStep2Busy}
                      onClick={() => void onRunAiAudit()}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isRunningAiAudit ? 'animate-spin' : ''}`} />
                      <span>{isRunningAiAudit ? t.step2.rerunningAiAuditBtn : t.step2.rerunAiAuditBtn}</span>
                    </button>
                  ) : onPreviewAuditRefinement && refinementCta.state === 'converged_green' ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>{t.step2.strategyConvergedBadge}</span>
                    </span>
                  ) : onPreviewAuditRefinement && refinementCta.state === 'editorial_decision_required' ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>{t.step2.editorialDecisionBadge}</span>
                    </span>
                  ) : onPreviewAuditRefinement && refinementCta.state === 'stabilized_neutral' ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium">
                      <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span>{t.step2.patchStabilizedBadge}</span>
                    </span>
                  ) : (
                    onPreviewAuditRefinement && (
                      <button
                        type="button"
                        disabled={isStep2Busy}
                        onClick={() => void mutations.handleRefineFromAudit()}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                      >
                        {isRefiningAudit ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        <span>{isRefiningAudit ? t.step2.refiningPicoBtn : t.step2.optimizePicoBtn}</span>
                      </button>
                    )
                  )}
                </div>

                {refinementCta.state === 'refresh_pubmed_and_audit' && onUpdatePubMedQuery && (
                  <button
                    type="button"
                    disabled={Boolean(
                      customPubMedQuery.trim().length === 0 || isStep2Busy
                    )}
                    onClick={() => {
                      void onUpdatePubMedQuery(customPubMedQuery, {
                        mappedBlocks: editableBlocks,
                        embaseQuery: customEmbaseQuery,
                        cochraneQuery: customCochraneQuery,
                        compiledInventory: resultData.compiledInventory
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 text-xs font-medium transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isUpdatingQuery ? 'animate-spin' : ''}`} />
                    <span>{t.step2.testVolumeOnlyBtn}</span>
                  </button>
                )}
              </div>
            )}

            {/* Aperçu Avant / Après de l'affinage PICO avant validation */}
            {pendingRefinement && (
              <RefinementPreviewPanel
                pendingRefinement={pendingRefinement}
                resultData={resultData}
                picoInputs={picoInputs}
                settings={settings}
                isRefiningAudit={isRefiningAudit}
                isBusy={isStep2Busy}
                onCancel={() => setPendingRefinement(null)}
                onConfirm={mutations.handleConfirmRefinement}
              />
            )}
          </div>

          {/* Synthèse détaillée de l'Indice PRESS & Revue qualitative */}
          {resultData?.critiqueReport && (
            <PressAuditPanel
              critiqueReport={resultData.critiqueReport}
              isAiAuditStale={isAiAuditStale}
              isGenerating={isGenerating}
              isRunningAiAudit={isRunningAiAudit}
              isUpdatingQuery={isUpdatingQuery}
              isRefiningAudit={isRefiningAudit}
              refinementCta={refinementCta}
              partitionedObservations={partitionedObservations}
              editorialRecommendations={editorialRecommendations}
              editorialObservationTexts={editorialObservationTexts}
              editorialDecisionItems={editorialDecisionItems}
              activeIBlockIdx={activeIBlockIdx}
              effectiveVerifiedPharmaSuggestions={effectiveVerifiedPharmaSuggestions}
              verifiedRemovableConcepts={verifiedRemovableConcepts}
              showAddPharmaClassShortcut={showAddPharmaClassShortcut}
              showDisableOutcomeShortcut={showDisableOutcomeShortcut}
              showDisableComparatorShortcut={showDisableComparatorShortcut}
              onRunAiAudit={onRunAiAudit}
              onBackToStep1={onBackToStep1}
              handleSelectPharmaClassToAdd={mutations.handleSelectPharmaClassToAdd}
              handleRemoveDescriptor={mutations.handleRemoveDescriptor}
              handleOpenPharmaClassPickerFromEditorial={mutations.handleOpenPharmaClassPickerFromEditorial}
              handleToggleAxisActive={mutations.handleToggleAxisActive}
            />
          )}
        </div>
      </div>

      {/* Accordéon replié par défaut en bas de page : Vérifier la présence d'articles connus (PMID repères) */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-xs">
        <button
          type="button"
          onClick={() => setShowBenchmark(prev => !prev)}
          className="w-full px-5 py-3.5 bg-slate-50/70 hover:bg-slate-100/70 rounded-2xl flex items-center justify-between text-xs font-semibold text-slate-800 cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <Target className="w-4 h-4 text-indigo-600" />
            <span>{t.step2.benchmarkTitle}</span>
          </div>
          {showBenchmark ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
        </button>

        {showBenchmark && (
          <div className="p-5 border-t border-slate-200 space-y-3">
            <p className="text-xs text-slate-500 leading-relaxed">
              {t.step2.benchmarkHelper}
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={benchmarkInput}
                onChange={e => setBenchmarkInput(e.target.value)}
                placeholder={t.step2.benchmarkPlaceholder}
                className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs font-mono text-slate-800"
              />
              <button
                type="button"
                onClick={mutations.handleCheckBenchmark}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
              >
                {t.step2.benchmarkVerifyBtn}
              </button>
            </div>

            {benchmarkResult && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
                <div className="font-semibold text-slate-900">
                  {t.step2.benchmarkCoverageSummary
                    .replace('{found}', String(benchmarkResult.foundPmids.length))
                    .replace('{total}', String(benchmarkResult.totalBenchmark))
                    .replace('{pct}', String(benchmarkResult.coveragePercent))}
                </div>
                {benchmarkResult.foundPmids.length > 0 && (
                  <div className="text-emerald-700 font-mono">
                    {t.step2.benchmarkFoundLabel} {benchmarkResult.foundPmids.join(', ')}
                  </div>
                )}
                {benchmarkResult.missingPmids.length > 0 && (
                  <div className="text-amber-700 font-mono">
                    {t.step2.benchmarkMissingLabel} {benchmarkResult.missingPmids.join(', ')}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Accordéon replié par défaut : Préparation d'enregistrement PROSPERO 2025/2026 & PDF */}
      <ProsperoPrepPanel
        picoInputs={picoInputs || { p: '', i: '', c: '', o: '', not: '' }}
        rawClinicalQuestion={rawClinicalQuestion}
        settings={settings}
        mappedBlocks={editableBlocks}
        pubmedQuery={customPubMedQuery || resultData.pubmedQuery || ''}
        embaseQuery={customEmbaseQuery || resultData.embaseQuery || ''}
        cochraneQuery={customCochraneQuery || resultData.cochraneQuery || ''}
        reviewProgress={
          reviewProgress ?? {
            corpusLoadedCount: 0,
            totalScreened: 0,
            robEvaluatedCount: 0
          }
        }
        prosperoDraft={prosperoDraft}
        onProsperoDraftChange={onProsperoDraftChange}
      />

      {/* Navigation bas de page (Retour Étape 1 / Continuer vers Étape 3) */}
      <div className="flex items-center justify-between pt-2">
        {onBackToStep1 ? (
          <button
            type="button"
            onClick={onBackToStep1}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t.step2.backToStep1}</span>
          </button>
        ) : <div />}

        {onGoToStep3 && (
          <div className="flex flex-wrap items-center justify-end gap-2.5">
            {isPubMedQueryModified && (
              <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>{t.step2.step3BlockedRecountHint}</span>
              </div>
            )}
            <button
              type="button"
              disabled={Boolean(
                effectiveIsPubMedCountStale ||
                  isPubMedQueryModified ||
                  isStep2Busy
              )}
              title={
                effectiveIsPubMedCountStale || isPubMedQueryModified
                  ? t.step2.step3BlockedRecountHint
                  : undefined
              }
              onClick={onGoToStep3}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold shadow-xs cursor-pointer"
            >
              {isUpdatingQuery ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>{t.step2.pubmedRecountingBeforeStep3}</span>
                </>
              ) : (
                <>
                  <span>{t.step2.goToStep3}</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
