import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Check,
  Bookmark,
  Sparkles,
  RefreshCw,
  Plus,
  X,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Info,
  XCircle,
  Target,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Pill,
  Search
} from 'lucide-react';
import {
  buildQuerySyntax,
  buildEffectivePipelineSettings,
  canShowDeactivateComparatorEditorialShortcut,
  canShowDeactivateOutcomeEditorialShortcut,
  isLikelyPharmaAxisBlock,
  isMappedBlockActive,
  isPubMedCountStaleForResult,
  recompileBlockMutation,
  addEntryTermToBlock,
  removeEntryTermFromBlock,
  toggleBlockActiveState,
  toggleDescriptorOptionOnBlock,
  addPharmaClassToBlock,
  getGenericPlaceholderDescriptorIds,
  removeDescriptorOrGroupFromBlock,
  resolveVerifiedRemovableConcepts,
  shouldShowAddPharmaClassShortcut,
  toggleDescriptorQualifierOnBlock,
  getActivePharmaExpansionForClass,
  getSiblingCoveredInnTermsForClass,
  updateBlockPharmaExpansion,
  MappedBlock,
  PicoInputs,
  PipelineSettings,
  AuditObservationEntry,
  normalizeAuditObservation,
  PressCriterionScore,
  PressStatusLevel
} from '../services/multiAgentWorkflow';
import {
  isValidEnglishSearchTerm,
  type CompiledAxisInventory,
  type InnExpansionMeta,
  type StructuredAxis
} from '../types/structuredQuery';
import { buildAxisPatchDiffPreview } from '../services/queryPatchEngine';
import {
  expandMoleculeSearchTerms,
  formatPharmaFreshnessMonth,
  isPharmaSnapshotStale,
  isPubMedGetUrlTooLong,
  lookupExcludedSuperclassesForDescriptors,
  lookupPharmaClassesForBlock,
  resolveVerifiedPharmaHintsAsync,
  searchPharmaClasses,
  type ExcludedPharmaSuperclassInfo,
  type PharmaClassLookupResult
} from '../services/pharmaExpansionService';
import {
  AuditRefinementResult,
  inferDeterministicAxisQualification,
  isPassiveComparatorConcept
} from '../services/localAiService';
import {
  auditMultiBaseTranslationDeterministic,
  partitionAuditObservations,
  resolveEffectiveDescriptorQualifiers,
  resolveRefinementCtaState,
  shouldDisplayStrategyConverged,
  type MeshDescriptorItem,
  type StructuredAuditRecommendation,
  type SuggestedDeactivatableAxis,
  type SuggestedRemovableConcept
} from '../services/rustEngineService';
import { parseBenchmarkPmids, evaluateBenchmarkCoverage, BenchmarkCoverageResult } from '../services/rayyanAndMatrixService';
import type { ProsperoDraftRecord, ProsperoReviewProgress } from '../services/prosperoService';
import ProsperoPrepPanel from './ProsperoPrepPanel';
import { useTranslation } from '../i18n';

const PRIORITY_MESH_QUALIFIERS: readonly string[] = [
  'chemically induced',
  'adverse effects',
  'drug therapy',
  'therapeutic use',
  'etiology',
  'toxicity',
  'prevention and control',
  'therapy',
  'diagnosis',
  'epidemiology',
  'mortality',
  'pharmacology'
];

function sortSubheadingsClinically(subheadings: readonly string[]): string[] {
  const unique = Array.from(
    new Set(subheadings.map((s) => s.trim().toLowerCase()).filter(Boolean))
  );
  const priorityMap = new Map<string, number>();
  PRIORITY_MESH_QUALIFIERS.forEach((sh, idx) => priorityMap.set(sh, idx));
  return unique.sort((a, b) => {
    const pa = priorityMap.get(a);
    const pb = priorityMap.get(b);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return a.localeCompare(b);
  });
}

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
  readonly onUpdatePubMedQuery?: (newQuery: string, syncPayload?: QuerySyncPayload) => Promise<void>;
  readonly onRefreshPubMedAndAudit?: (newQuery?: string, syncPayload?: QuerySyncPayload) => Promise<void>;
  readonly onUpdateSecondaryQuery?: (target: 'embase' | 'cochrane', query: string) => void;
  readonly onSyncBlocksAndQueries?: (payload: {
    readonly mappedBlocks: MappedBlock[];
    readonly pubmedQuery: string;
    readonly embaseQuery: string;
    readonly cochraneQuery: string;
    readonly compiledInventory?: CompiledAxisInventory[];
  }) => void;
  readonly onToggleAxisActive?: (picoType: MappedBlock['picoType'], nextActive: boolean) => void;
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
  onSyncBlocksAndQueries,
  onToggleAxisActive,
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
  const [activeDbTab, setActiveDbTab] = useState<'pubmed' | 'embase' | 'cochrane'>('pubmed');
  const [syncedResultData, setSyncedResultData] = useState(resultData);
  const [editableBlocks, setEditableBlocks] = useState<MappedBlock[]>(resultData?.mappedBlocks || []);
  const [customPubMedQuery, setCustomPubMedQuery] = useState<string>(resultData?.pubmedQuery || '');
  const [customEmbaseQuery, setCustomEmbaseQuery] = useState<string>(resultData?.embaseQuery || '');
  const [customCochraneQuery, setCustomCochraneQuery] = useState<string>(resultData?.cochraneQuery || '');

  const [newTermInputs, setNewTermInputs] = useState<Record<number, string>>({});
  const [copiedTab, setCopiedTab] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    readonly kind: 'success' | 'info';
    readonly text: string;
  } | null>(null);
  const [pendingRefinement, setPendingRefinement] = useState<AuditRefinementResult | null>(null);

  // Contrôle des PMID repères (accordéon replié par défaut en bas de page)
  const [showBenchmark, setShowBenchmark] = useState<boolean>(false);
  const [benchmarkInput, setBenchmarkInput] = useState<string>('');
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
  const [pharmaClassQueryByBlock, setPharmaClassQueryByBlock] = useState<Record<number, string>>(
    {}
  );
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

  // Chargement paresseux des classes pharmacologiques (MeSH Dxxxxxx + clés secondaires ATC4 + super-classes > 35 DCI)
  // dès qu'au moins un axe I ou C est présent
  const hasIcBlocks = editableBlocks.some(
    (block) => block.picoType === 'I' || block.picoType === 'C'
  );

  useEffect(() => {
    if (!hasIcBlocks) {
      return;
    }
    let cancelled = false;
    const icBlocks = editableBlocks
      .map((block, index) => ({ block, index }))
      .filter(({ block }) => block.picoType === 'I' || block.picoType === 'C');

    void (async () => {
      const nextMatches: Record<number, readonly PharmaClassLookupResult[]> = {};
      const nextExcludedSuperclasses: Record<number, readonly ExcludedPharmaSuperclassInfo[]> = {};
      for (const { block, index } of icBlocks) {
        const eligible = await lookupPharmaClassesForBlock(block, {
          approach: settings?.approach,
          axisText: block.originalText || block.descriptor
        });
        if (eligible.length > 0) {
          nextMatches[index] = eligible;
        }
        const excludedSupers = await lookupExcludedSuperclassesForDescriptors(
          block.descriptors || []
        );
        if (excludedSupers.length > 0) {
          nextExcludedSuperclasses[index] = excludedSupers;
        }
      }
      if (!cancelled) {
        setPharmaMatchesByBlock(nextMatches);
        setExcludedSuperclassesByBlock(nextExcludedSuperclasses);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [editableBlocks, hasIcBlocks, settings?.approach]);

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

  const hasHumansCochraneFilter = Boolean(settings?.filters?.includes('humans_cochrane'));
  const hasDateRangeFilter = Boolean(
    settings?.dateRange?.enabled ||
      (settings?.dateRange?.startDate && settings?.dateRange?.endDate)
  );
  const multiBaseAudit =
    activeDbTab === 'embase' || activeDbTab === 'cochrane'
      ? auditMultiBaseTranslationDeterministic({
          target: activeDbTab,
          query: currentQueryText,
          hasHumansCochraneFilter: hasHumansCochraneFilter,
          hasDateRange: hasDateRangeFilter
        })
      : null;

  const handleCopy = (text: string, tabName: string) => {
    navigator.clipboard.writeText(text);
    setCopiedTab(tabName);
    setTimeout(() => setCopiedTab(null), 2000);
  };

  const commitLocalBlockMutation = (updatedBlocks: MappedBlock[]) => {
    setStatusBanner(null);
    setEditableBlocks(updatedBlocks);
    const rebuilt = recompileBlockMutation(updatedBlocks, settings);
    setCustomPubMedQuery(rebuilt.pubmedQuery);
    setCustomEmbaseQuery(rebuilt.embaseQuery);
    setCustomCochraneQuery(rebuilt.cochraneQuery);
    if (onSyncBlocksAndQueries) {
      onSyncBlocksAndQueries({
        mappedBlocks: rebuilt.mappedBlocks,
        pubmedQuery: rebuilt.pubmedQuery,
        embaseQuery: rebuilt.embaseQuery,
        cochraneQuery: rebuilt.cochraneQuery,
        compiledInventory: rebuilt.compiledInventory
      });
    } else {
      onUpdateSecondaryQuery?.('embase', rebuilt.embaseQuery);
      onUpdateSecondaryQuery?.('cochrane', rebuilt.cochraneQuery);
    }
  };

  const toggleDescriptorOption = (blockIdx: number, descIdx: number, field: 'noExp' | 'isMajor') => {
    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx ? toggleDescriptorOptionOnBlock(b, descIdx, field) : b
    );
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleRemoveDescriptor = (blockIdx: number, desc: MeshDescriptorItem) => {
    const block = editableBlocks[blockIdx];
    if (!block) return;
    const result = removeDescriptorOrGroupFromBlock(block, desc.meshId || desc.descriptor);
    if (!result.removed) return;
    setOpenQualifierPickerKey(null);
    const updatedBlocks = editableBlocks.map((b, idx) => (idx === blockIdx ? result.block : b));
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleToggleQualifier = (
    blockIdx: number,
    desc: MeshDescriptorItem,
    qualifier: string
  ) => {
    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx
        ? toggleDescriptorQualifierOnBlock(b, desc.meshId || desc.descriptor, qualifier)
        : b
    );
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleTogglePharmaClassPicker = (blockIdx: number) => {
    const nextOpen = !openPharmaClassPickerByBlock[blockIdx];
    setOpenPharmaClassPickerByBlock((prev) => ({ ...prev, [blockIdx]: nextOpen }));
    if (nextOpen) {
      setTimeout(() => {
        pharmaSearchInputRefs.current[blockIdx]?.focus();
      }, 40);
    }
  };

  const handlePharmaClassSearchChange = (blockIdx: number, query: string) => {
    setPharmaClassQueryByBlock((prev) => ({ ...prev, [blockIdx]: query }));
    const nextSeq = (pharmaSearchSeqRef.current[blockIdx] || 0) + 1;
    pharmaSearchSeqRef.current[blockIdx] = nextSeq;
    if (query.trim().length < 2) {
      setPharmaClassResultsByBlock((prev) => ({ ...prev, [blockIdx]: [] }));
      return;
    }
    void searchPharmaClasses(query, 12).then((results) => {
      if (pharmaSearchSeqRef.current[blockIdx] === nextSeq) {
        setPharmaClassResultsByBlock((prev) => ({ ...prev, [blockIdx]: results }));
      }
    });
  };

  const handleSelectPharmaClassToAdd = (blockIdx: number, cls: PharmaClassLookupResult) => {
    const block = editableBlocks[blockIdx];
    if (!block) return;
    const genericIds = getGenericPlaceholderDescriptorIds(block);
    const shouldReplaceGeneric = replaceGenericByBlock[blockIdx] ?? true;
    const nextBlock = addPharmaClassToBlock(
      block,
      cls,
      shouldReplaceGeneric && genericIds.length > 0
        ? { replaceGenericDescriptorIds: genericIds }
        : undefined
    );
    const updatedBlocks = editableBlocks.map((b, idx) => (idx === blockIdx ? nextBlock : b));
    setOpenPharmaClassPickerByBlock((prev) => ({ ...prev, [blockIdx]: false }));
    setPharmaClassQueryByBlock((prev) => ({ ...prev, [blockIdx]: '' }));
    setPharmaClassResultsByBlock((prev) => ({ ...prev, [blockIdx]: [] }));
    setOpenPharmaDrawers((prev) => ({ ...prev, [`${blockIdx}-${cls.meshUi}`]: true }));
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleOpenPharmaClassPickerFromEditorial = () => {
    const targetIdx = editableBlocks.findIndex(
      (b) => b.picoType === 'I' && isMappedBlockActive(b)
    );
    if (targetIdx < 0) return;
    setOpenPharmaClassPickerByBlock((prev) => ({ ...prev, [targetIdx]: true }));
    blockRefs.current['I']?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => {
      pharmaSearchInputRefs.current[targetIdx]?.focus();
    }, 100);
  };

  const handleToggleAxisActive = (picoType: MappedBlock['picoType'], nextActive: boolean) => {
    if (onToggleAxisActive) {
      onToggleAxisActive(picoType, nextActive);
      return;
    }
    const toggled = toggleBlockActiveState(editableBlocks, picoType, nextActive);
    if (!toggled.changed) return;
    commitLocalBlockMutation(toggled.blocks);
  };

  const handleRemoveEntryTerm = (blockIdx: number, termToRemove: string) => {
    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx ? removeEntryTermFromBlock(b, termToRemove) : b
    );
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleAddEntryTerm = (blockIdx: number) => {
    const val = (newTermInputs[blockIdx] || '').trim();
    if (!val) return;
    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx ? addEntryTermToBlock(b, val) : b
    );
    setNewTermInputs(prev => ({ ...prev, [blockIdx]: '' }));
    commitLocalBlockMutation(updatedBlocks);
  };

  const getActiveExpansionForClass = (
    block: MappedBlock,
    meshUi: string
  ): {
    readonly terms: readonly string[];
    readonly internationalTerms: readonly string[];
    readonly customTerms: readonly string[];
    readonly scope: 'FR_BDPM' | 'INTL_ATC_MESH';
  } => getActivePharmaExpansionForClass(block, meshUi);

  const applyPharmaExpansionUpdate = (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    nextTerms: readonly string[],
    nextInternationalTerms: readonly string[],
    nextCustomTerms: readonly string[]
  ) => {
    const scope: InnExpansionMeta['scope'] =
      nextInternationalTerms.length > 0 || nextCustomTerms.length > 0
        ? 'INTL_ATC_MESH'
        : 'FR_BDPM';
    const meta: InnExpansionMeta | undefined =
      nextTerms.length > 0
        ? {
            meshUi: cls.meshUi,
            scope,
            generatedAt: cls.generatedAt,
            ...(nextInternationalTerms.length > 0
              ? { internationalTerms: nextInternationalTerms }
              : {}),
            ...(nextCustomTerms.length > 0 ? { customTerms: nextCustomTerms } : {})
          }
        : undefined;

    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx ? updateBlockPharmaExpansion(b, cls.meshUi, nextTerms, meta) : b
    );
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleTogglePharmaMolecule = (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    molIdx: number
  ) => {
    const block = editableBlocks[blockIdx];
    const mol = cls.molecules[molIdx];
    if (!block || !mol) return;

    const { terms, internationalTerms, customTerms } = getActiveExpansionForClass(block, cls.meshUi);
    const currentSet = new Set(terms.map((item) => item.trim().toLowerCase()));
    const molTerms = expandMoleculeSearchTerms(mol);
    const isCurrentlySelected = currentSet.has(mol.inn);

    if (isCurrentlySelected) {
      for (const term of molTerms) {
        currentSet.delete(term);
      }
    } else {
      for (const term of molTerms) {
        currentSet.add(term);
      }
    }
    applyPharmaExpansionUpdate(
      blockIdx,
      cls,
      Array.from(currentSet),
      internationalTerms,
      customTerms
    );
  };

  const handleToggleInternationalPharmaInn = (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    intlInn: string
  ) => {
    const block = editableBlocks[blockIdx];
    if (!block) return;
    const norm = intlInn.trim().toLowerCase();
    if (!norm) return;

    const { terms, internationalTerms, customTerms } = getActiveExpansionForClass(block, cls.meshUi);
    const currentTermsSet = new Set(terms.map((item) => item.trim().toLowerCase()));
    const currentIntlSet = new Set(internationalTerms.map((item) => item.trim().toLowerCase()));

    if (currentTermsSet.has(norm)) {
      currentTermsSet.delete(norm);
      currentIntlSet.delete(norm);
    } else {
      currentTermsSet.add(norm);
      currentIntlSet.add(norm);
    }
    applyPharmaExpansionUpdate(
      blockIdx,
      cls,
      Array.from(currentTermsSet),
      Array.from(currentIntlSet),
      customTerms
    );
  };

  const handleSelectAllPharmaClass = (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    includeInternational: boolean
  ) => {
    const block = editableBlocks[blockIdx];
    if (!block) return;
    const { internationalTerms, customTerms } = getActiveExpansionForClass(block, cls.meshUi);
    const allTerms = new Set<string>([...internationalTerms, ...customTerms]);
    const nextIntlSet = new Set<string>(internationalTerms);
    for (const mol of cls.molecules) {
      for (const term of expandMoleculeSearchTerms(mol)) {
        allTerms.add(term);
      }
    }
    if (includeInternational) {
      for (const intlInn of cls.internationalInns) {
        allTerms.add(intlInn);
        nextIntlSet.add(intlInn);
      }
    }
    applyPharmaExpansionUpdate(
      blockIdx,
      cls,
      Array.from(allTerms),
      Array.from(nextIntlSet),
      customTerms
    );
  };

  const handleClearAllPharmaClass = (blockIdx: number, cls: PharmaClassLookupResult) => {
    applyPharmaExpansionUpdate(blockIdx, cls, [], [], []);
  };

  const handleAddCustomPharmaInn = (blockIdx: number, cls: PharmaClassLookupResult) => {
    const drawerKey = `${blockIdx}-${cls.meshUi}`;
    const raw = (customInnInputs[drawerKey] || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!raw || !isValidEnglishSearchTerm(raw)) return;

    const block = editableBlocks[blockIdx];
    if (!block) return;
    const { terms, internationalTerms, customTerms } = getActiveExpansionForClass(block, cls.meshUi);
    const nextTerms = Array.from(new Set([...terms, raw]));
    const nextCustom = Array.from(new Set([...customTerms, raw]));
    applyPharmaExpansionUpdate(blockIdx, cls, nextTerms, internationalTerms, nextCustom);
    setCustomInnInputs((prev) => ({ ...prev, [drawerKey]: '' }));
  };

  const handleRemoveCustomPharmaInn = (
    blockIdx: number,
    cls: PharmaClassLookupResult,
    termToRemove: string
  ) => {
    const block = editableBlocks[blockIdx];
    if (!block) return;
    const norm = termToRemove.trim().toLowerCase();
    const { terms, internationalTerms, customTerms } = getActiveExpansionForClass(block, cls.meshUi);
    const nextTerms = terms.filter((item) => item.trim().toLowerCase() !== norm);
    const nextIntl = internationalTerms.filter((item) => item.trim().toLowerCase() !== norm);
    const nextCustom = customTerms.filter((item) => item.trim().toLowerCase() !== norm);
    applyPharmaExpansionUpdate(blockIdx, cls, nextTerms, nextIntl, nextCustom);
  };

  const handleToggleDemographicExclusion = async (blockIdx: number) => {
    setStatusBanner(null);
    const updatedBlocks = editableBlocks.map((b, idx) => {
      if (idx !== blockIdx || !b.structuredAxis) return b;
      const demoGroups = b.structuredAxis.groups.filter(
        (g) => g.kind === 'demographic' && g.excludedByCochraneDefault !== undefined
      );
      if (demoGroups.length === 0) return b;
      const currentlyDeferred = demoGroups.some((g) => g.excludedByCochraneDefault === true);
      const nextExcluded = !currentlyDeferred;
      const nextGroups = b.structuredAxis.groups.map((g) =>
        g.kind === 'demographic' && g.excludedByCochraneDefault !== undefined
          ? { ...g, excludedByCochraneDefault: nextExcluded }
          : g
      );

      const demoDescriptorNames = new Set(demoGroups.flatMap((g) => g.meshDescriptors));
      let nextDescriptors = [...(b.descriptors || [])];
      if (!nextExcluded && b.descriptorMetadata) {
        const metadataSource = b.descriptorMetadata;
        for (const descName of demoDescriptorNames) {
          const meta =
            metadataSource instanceof Map
              ? metadataSource.get(descName)
              : (metadataSource as Readonly<Record<string, MeshDescriptorItem>>)[descName];
          if (
            meta &&
            !nextDescriptors.some((d) => d.descriptor.toLowerCase() === meta.descriptor.toLowerCase())
          ) {
            nextDescriptors.push(meta);
          }
        }
      } else if (nextExcluded) {
        nextDescriptors = nextDescriptors.filter((d) => !demoDescriptorNames.has(d.descriptor));
      }

      return {
        ...b,
        descriptors: nextDescriptors,
        structuredAxis: {
          ...b.structuredAxis,
          groups: nextGroups
        }
      };
    });

    setEditableBlocks(updatedBlocks);
    const effectiveSettings = buildEffectivePipelineSettings(settings);
    const rebuilt = buildQuerySyntax(updatedBlocks, effectiveSettings);
    setCustomPubMedQuery(rebuilt.pubmedQuery);
    setCustomEmbaseQuery(rebuilt.embaseQuery);
    setCustomCochraneQuery(rebuilt.cochraneQuery);
    if (onUpdatePubMedQuery) {
      await onUpdatePubMedQuery(rebuilt.pubmedQuery, {
        mappedBlocks: updatedBlocks,
        embaseQuery: rebuilt.embaseQuery,
        cochraneQuery: rebuilt.cochraneQuery,
        compiledInventory: rebuilt.compiledInventory
      });
    }
  };

  const handleResetQueryFromBlocks = () => {
    commitLocalBlockMutation(editableBlocks);
  };

  const handleRefineFromAudit = async () => {
    if (!onPreviewAuditRefinement || isRefiningAudit) return;
    setStatusBanner(null);
    const preview = await onPreviewAuditRefinement();
    if (preview) {
      setPendingRefinement(preview);
    }
  };

  const handleConfirmRefinement = async () => {
    if (!pendingRefinement || !onCommitAuditRefinement || isRefiningAudit) return;
    const toApply = pendingRefinement;
    setPendingRefinement(null);
    const didCommit = await onCommitAuditRefinement(toApply);
    if (didCommit !== false) {
      setStatusBanner({
        kind: 'success',
        text: t.step2.refinedSuccessBanner
      });
    }
  };

  const hasComparatorDroppedNotice =
    Boolean(settings?.activePico?.c && picoInputs?.c?.trim()) &&
    !editableBlocks.some((b) => b.picoType === 'C');

  const isPassiveDropped =
    resultData?.droppedComparatorReason === 'passive_comparator' ||
    (Boolean(picoInputs?.c) && isPassiveComparatorConcept(picoInputs?.c || ''));

  const handleCheckBenchmark = () => {
    const benchList = parseBenchmarkPmids(benchmarkInput);
    const retrievedPmids =
      resultData?.liveResult?.idList && resultData.liveResult.idList.length > 0
        ? resultData.liveResult.idList.map(id => String(id))
        : (resultData?.liveResult?.articles || []).map(a => String(a.pmid));
    const coverage = evaluateBenchmarkCoverage(benchList, retrievedPmids);
    setBenchmarkResult(coverage);
  };

  const score = resultData?.critiqueReport?.score ?? 85;
  const hitCount = resultData?.liveResult?.count ?? 0;
  const pubmedError = resultData?.liveResult?.error || null;
  const rawObservations = resultData?.critiqueReport?.observations || [];
  const rawBreakdown = resultData?.critiqueReport?.pressBreakdown || [];
  const qualitativeAlertCount = rawObservations.filter(
    obs => normalizeAuditObservation(obs)?.severity === 'warning'
  ).length;
  const technicalWarningCount = rawBreakdown.filter(item => item.status === 'warning').length;
  const technicalErrorCount = rawBreakdown.filter(item => item.status === 'penalty').length;
  const basePressStatus: PressStatusLevel =
    resultData?.critiqueReport?.pressStatus ??
    (hitCount === 0 || score === 0 || technicalErrorCount > 0
      ? 'revision_required'
      : hitCount > 2500 || technicalWarningCount > 0 || qualitativeAlertCount > 0
        ? 'needs_refinement'
        : 'compliant');
  const computedPressStatus: PressStatusLevel = pubmedError ? 'revision_required' : basePressStatus;
  const computedAlertCount =
    resultData?.critiqueReport?.pressAlertCount ??
    (technicalErrorCount + technicalWarningCount + qualitativeAlertCount);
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
  const critiqueObservationsProp = resultData?.critiqueReport?.observations;
  const critiqueStructuredRecsProp = resultData?.critiqueReport?.structuredRecommendations;
  const critiqueSuggestedPharmaHintsProp = resultData?.critiqueReport?.suggestedPharmaClassHints;
  const critiqueSuggestedRemovableProp = resultData?.critiqueReport?.suggestedRemovableConcepts;
  const critiqueSuggestedAxesToTestProp = resultData?.critiqueReport?.suggestedAxesToTest;

  const partitionedObservations = useMemo(
    () => partitionAuditObservations(critiqueObservationsProp),
    [critiqueObservationsProp]
  );

  const editorialRecommendations = useMemo(() => {
    const seen = new Set<string>();
    const items: string[] = [];
    for (const rec of critiqueStructuredRecsProp ?? []) {
      if (rec.resolutionOwner === 'user_editorial_decision' && rec.text.trim()) {
        const key = rec.text.trim().toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          items.push(rec.text.trim());
        }
      }
    }
    return items;
  }, [critiqueStructuredRecsProp]);

  const editorialObservationTexts = useMemo(() => {
    const recKeys = new Set(editorialRecommendations.map((r) => r.trim().toLowerCase()));
    const seen = new Set<string>();
    const items: string[] = [];
    for (const obs of partitionedObservations.editorialDecisions) {
      const clean = obs.text.trim();
      const key = clean.toLowerCase();
      if (clean && !recKeys.has(key) && !seen.has(key)) {
        seen.add(key);
        items.push(clean);
      }
    }
    return items;
  }, [partitionedObservations.editorialDecisions, editorialRecommendations]);

  const editorialDecisionItems = useMemo(
    () => [...editorialRecommendations, ...editorialObservationTexts],
    [editorialRecommendations, editorialObservationTexts]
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
  const activePositiveBlockCount = editableBlocks.filter(
    (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
  ).length;
  const activeIBlockIdx = editableBlocks.findIndex(
    (b) => b.picoType === 'I' && isMappedBlockActive(b)
  );
  const activeIBlock = activeIBlockIdx >= 0 ? editableBlocks[activeIBlockIdx] : undefined;

  const verifiedRemovableConcepts = useMemo(
    () => resolveVerifiedRemovableConcepts(editableBlocks, critiqueSuggestedRemovableProp, 3),
    [editableBlocks, critiqueSuggestedRemovableProp]
  );

  useEffect(() => {
    if (!critiqueSuggestedPharmaHintsProp || critiqueSuggestedPharmaHintsProp.length === 0 || !activeIBlock) {
      return;
    }
    let cancelled = false;
    void resolveVerifiedPharmaHintsAsync(critiqueSuggestedPharmaHintsProp, activeIBlock, 5).then(
      (resolved) => {
        if (!cancelled) {
          setVerifiedSuggestedPharmaClasses(resolved);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [critiqueSuggestedPharmaHintsProp, activeIBlock]);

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

  const compiledFromBlocksPubMed = useMemo(
    () =>
      buildQuerySyntax(editableBlocks, buildEffectivePipelineSettings(settings)).pubmedQuery.trim(),
    [editableBlocks, settings]
  );
  const isManualTextareaDivergent =
    activeDbTab === 'pubmed' &&
    customPubMedQuery.trim().length > 0 &&
    customPubMedQuery.trim() !== compiledFromBlocksPubMed;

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
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">
              {t.step2.meshColumnTitle}
            </h2>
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
                      disabled={Boolean(isUpdatingQuery || isRefiningAudit || isLastPositiveActive)}
                      title={isLastPositiveActive ? t.step2.axisCannotDisableLastTooltip : undefined}
                      onClick={() => handleToggleAxisActive(block.picoType, !blockActive)}
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold border transition-colors shrink-0 ${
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
                                    onClick={() => toggleDescriptorOption(bIdx, dIdx, 'noExp')}
                                    className={`px-2 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
                                      desc.noExp
                                        ? 'bg-amber-50 border-amber-400 text-amber-800'
                                        : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
                                    }`}
                                  >
                                    :NoExp
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => toggleDescriptorOption(bIdx, dIdx, 'isMajor')}
                                    className={`px-2 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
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
                                      onClick={() =>
                                        setOpenQualifierPickerKey(
                                          isQualifierPickerOpen ? null : qualifierPickerKey
                                        )
                                      }
                                      className={`px-2 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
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
                                disabled={!canRemoveDesc || Boolean(isUpdatingQuery || isRefiningAudit)}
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
                                  !canRemoveDesc || isUpdatingQuery || isRefiningAudit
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
                                    onClick={() => handleToggleQualifier(bIdx, desc, sh)}
                                    className="text-emerald-600 hover:text-rose-600 cursor-pointer"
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
                                      onClick={() => handleToggleQualifier(bIdx, desc, sh)}
                                      className={`px-2 py-0.5 rounded text-[10px] font-mono border transition-colors cursor-pointer ${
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
                  {(block.picoType === 'I' || block.picoType === 'C') &&
                    (effectivePharmaMatchesByBlock[bIdx] || []).length > 0 && (
                      <div className="space-y-2 pt-1">
                        {(effectivePharmaMatchesByBlock[bIdx] || []).map((cls) => {
                          const drawerKey = `${bIdx}-${cls.meshUi}`;
                          const isDrawerOpen = openPharmaDrawers[drawerKey] ?? true;
                          const {
                            terms: selectedTerms,
                            internationalTerms,
                            customTerms
                          } = getActiveExpansionForClass(block, cls.meshUi);
                          const siblingCoveredTerms = getSiblingCoveredInnTermsForClass(
                            block,
                            cls.meshUi
                          );
                          const selectedSet = new Set(
                            selectedTerms.map((item) => item.trim().toLowerCase())
                          );
                          const selectedFrCount = cls.molecules.filter((m) =>
                            selectedSet.has(m.inn)
                          ).length;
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
                            (!showInternational ||
                              selectedIntlCount === cls.internationalInns.length);
                          const nothingSelected = totalSelectedMolecules === 0;
                          const freshnessMonth = formatPharmaFreshnessMonth(
                            cls.generatedAt,
                            cls.freshnessMonth
                          );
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
                                          hasInternationalScopeActive
                                            ? 'text-indigo-600'
                                            : 'text-amber-600'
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
                                        disabled={allSelectableSelected}
                                        onClick={() =>
                                          handleSelectAllPharmaClass(
                                            bIdx,
                                            cls,
                                            showInternational
                                          )
                                        }
                                        className="px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-[10px] font-medium cursor-pointer transition-colors disabled:opacity-45 disabled:bg-slate-50 disabled:text-slate-400 disabled:hover:bg-slate-50 disabled:cursor-not-allowed"
                                      >
                                        {t.step2.pharmaSelectAllBtn}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={nothingSelected}
                                        onClick={() => handleClearAllPharmaClass(bIdx, cls)}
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
                                        checked={showInternational}
                                        onChange={(e) =>
                                          setShowInternationalByDrawer((prev) => ({
                                            ...prev,
                                            [drawerKey]: e.target.checked
                                          }))
                                        }
                                        className="rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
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
                                        {t.step2.pharmaSnapshotStaleWarning.replace(
                                          '{month}',
                                          freshnessMonth
                                        )}
                                      </span>
                                    </div>
                                  )}

                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 max-h-56 overflow-y-auto pr-0.5">
                                    {cls.molecules.map((mol, molIdx) => {
                                      const checked = selectedSet.has(mol.inn);
                                      const isAlreadyInAxis = expandMoleculeSearchTerms(mol).some(
                                        (term) => siblingCoveredTerms.has(term)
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
                                            checked={checked}
                                            onChange={() =>
                                              handleTogglePharmaMolecule(bIdx, cls, molIdx)
                                            }
                                            className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                                          />
                                          <span className="min-w-0 leading-tight">
                                            <span className="font-mono font-medium break-words">
                                              {mol.inn}
                                            </span>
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
                                              checked={checked}
                                              onChange={() =>
                                                handleToggleInternationalPharmaInn(
                                                  bIdx,
                                                  cls,
                                                  intlInn
                                                )
                                              }
                                              className="mt-0.5 rounded border-indigo-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                                            />
                                            <span className="min-w-0 leading-tight">
                                              <span className="font-mono font-medium break-words">
                                                {intlInn}
                                              </span>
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
                                            onClick={() =>
                                              handleRemoveCustomPharmaInn(bIdx, cls, customTerm)
                                            }
                                            className="text-indigo-400 hover:text-rose-600 cursor-pointer"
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
                                      value={customInnInputs[drawerKey] || ''}
                                      onChange={(e) =>
                                        setCustomInnInputs((prev) => ({
                                          ...prev,
                                          [drawerKey]: e.target.value
                                        }))
                                      }
                                      onKeyDown={(e) =>
                                        e.key === 'Enter' && handleAddCustomPharmaInn(bIdx, cls)
                                      }
                                      placeholder={t.step2.pharmaCustomInputPlaceholder}
                                      className="flex-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-mono text-slate-800 placeholder:font-sans placeholder:text-slate-400"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleAddCustomPharmaInn(bIdx, cls)}
                                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-900 text-white text-[10px] font-semibold cursor-pointer shrink-0"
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
                          disabled={Boolean(isUpdatingQuery || isRefiningAudit)}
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
                                value={searchQuery}
                                onChange={(e) =>
                                  handlePharmaClassSearchChange(bIdx, e.target.value)
                                }
                                placeholder={t.step2.pharmaClassSearchPlaceholder}
                                className="flex-1 rounded-md border border-slate-200 bg-slate-50/60 focus:bg-white px-2 py-1 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-indigo-400"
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
                                  checked={shouldReplaceGeneric}
                                  onChange={(e) =>
                                    setReplaceGenericByBlock((prev) => ({
                                      ...prev,
                                      [bIdx]: e.target.checked
                                    }))
                                  }
                                  className="mt-0.5 rounded border-amber-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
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
                                        onClick={() => handleSelectPharmaClassToAdd(bIdx, cls)}
                                        className="w-full px-2.5 py-1.5 text-left hover:bg-indigo-50/60 transition-colors flex items-start justify-between gap-2 cursor-pointer"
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
                        {visibleTerms.map(term => (
                          <span
                            key={term}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] text-slate-700 font-mono"
                          >
                            <span>{term}</span>
                            <button
                              type="button"
                              onClick={() => handleRemoveEntryTerm(bIdx, term)}
                              className="text-slate-400 hover:text-rose-600 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}
                        {hiddenCount > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSynonymsByBlock(prev => ({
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
                      value={newTermInputs[bIdx] || ''}
                      onChange={e => setNewTermInputs(prev => ({ ...prev, [bIdx]: e.target.value }))}
                      onKeyDown={e => e.key === 'Enter' && handleAddEntryTerm(bIdx)}
                      placeholder={t.step2.addConceptPlaceholder}
                      className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800 placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      onClick={() => handleAddEntryTerm(bIdx)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium cursor-pointer"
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
                            disabled={Boolean(isUpdatingQuery || isRefiningAudit)}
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
                          disabled={Boolean(isUpdatingQuery || isRefiningAudit)}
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
                  onClick={() => handleCopy(currentQueryText, activeDbTab)}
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
                    disabled={Boolean(isUpdatingQuery || isRefiningAudit || isRunningAiAudit)}
                    onClick={handleResetQueryFromBlocks}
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
                onChange={e => {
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
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-slate-900 focus:border-indigo-600 focus:bg-white focus:outline-none"
              />
            </div>

            {activeDbTab === 'pubmed' && isPubMedUrlTooLong && (
              <div className="p-2.5 rounded-xl border border-amber-200 bg-amber-50/70 text-xs text-amber-900 flex items-start gap-2 leading-relaxed">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>{t.step2.pubmedUrlTooLongWarning}</span>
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
                        customPubMedQuery.trim().length === 0 ||
                          isRunningAiAudit ||
                          isUpdatingQuery ||
                          isRefiningAudit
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
                      disabled={Boolean(isRunningAiAudit || isUpdatingQuery || isRefiningAudit)}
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
                        disabled={Boolean(isRefiningAudit || isUpdatingQuery)}
                        onClick={() => void handleRefineFromAudit()}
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
                      customPubMedQuery.trim().length === 0 ||
                        isUpdatingQuery ||
                        isRefiningAudit ||
                        isRunningAiAudit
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
              <div className="p-4 rounded-xl bg-indigo-50/50 border border-indigo-200 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold text-indigo-950">
                      {t.step2.refinePreviewTitle}
                    </h4>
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

                  const axesList: ReadonlyArray<{ readonly key: 'p' | 'i' | 'c' | 'o' | 'not'; readonly badge: string }> = [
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
                      <div className="text-xs text-slate-600 italic">
                        {t.step2.refineNoChangesNotice}
                      </div>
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
                          <div key={key} className="p-2.5 rounded-lg bg-white border border-indigo-100 text-xs space-y-1">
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
                                  {afterAct ? t.step2.refineActivatedBadge : t.step2.refineDeactivatedBadge}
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
                                  <span className="font-semibold text-indigo-700 mr-1">{t.step2.refineAfterLabel} :</span>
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
                  const findGroupMeta = (groupId: string): { axis?: 'P' | 'I' | 'C' | 'O' | 'NOT'; label?: string } => {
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
                  const getOpLabel = (opType: typeof preview.appliedOps[number]['op']): string => {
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
                  const describeOp = (opItem: typeof preview.appliedOps[number]): { axisBadge?: string; detail: string } => {
                    switch (opItem.op) {
                      case 'add_group': {
                        const syns = opItem.freeTermsEn.length > 0 ? ` (${opItem.freeTermsEn.join(', ')})` : '';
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
                                <li
                                  key={`${opItem.op}-${idx}`}
                                  className="space-y-1 text-xs text-slate-800"
                                >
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
                                    <span className="font-semibold text-[11px]">
                                      {getOpLabel(rej.op.op)}
                                    </span>
                                    <span className="font-mono text-[11px] break-all">
                                      {detail}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-amber-800 pl-1">
                                    {rej.reason}
                                  </div>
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
                      onClick={() => setPendingRefinement(null)}
                      className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
                    >
                      {t.step2.refineCloseBtn}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setPendingRefinement(null)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
                      >
                        {t.step2.refineCancelBtn}
                      </button>
                      <button
                        type="button"
                        disabled={isRefiningAudit}
                        onClick={() => void handleConfirmRefinement()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{t.step2.refineApplyBtn}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Synthèse détaillée de l'Indice PRESS & Revue qualitative */}
          {resultData?.critiqueReport && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
              <p className="text-[11px] text-slate-500 leading-relaxed flex items-start gap-1.5 pb-2.5 border-b border-slate-100">
                <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                <span>{t.step2.auditMotherStrategyScopeHint}</span>
              </p>
              {resultData.critiqueReport.pressBreakdown && resultData.critiqueReport.pressBreakdown.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    {t.step2.pressBreakdownTitle}
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {resultData.critiqueReport.pressBreakdown.map((item) => (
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
                  {resultData.critiqueReport.pressBreakdown.some(item => item.status !== 'ok') && (
                    <div className="space-y-1.5 pt-0.5">
                      {resultData.critiqueReport.pressBreakdown
                        .filter(item => item.status !== 'ok')
                        .map(item => (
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
                    {resultData.critiqueReport.evaluatorModel && (
                      <span className="text-[11px] font-medium text-slate-500">
                        {resultData.critiqueReport.evaluatorModel}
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
                          <span>{isRunningAiAudit ? t.step2.rerunningAiAuditBtn : t.step2.rerunAiAuditBtn}</span>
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
                    const structuredRecs = resultData.critiqueReport.structuredRecommendations;
                    const visibleRecs: Array<{
                      text: string;
                      owner?: 'auto_patchable' | 'user_editorial_decision' | 'screening_stage' | 'none';
                    }> =
                      structuredRecs && structuredRecs.length > 0
                        ? structuredRecs
                            .filter((r) => r.resolutionOwner !== 'user_editorial_decision')
                            .map((r) => ({ text: r.text, owner: r.resolutionOwner }))
                        : (resultData.critiqueReport.recommendations || []).map((text) => ({ text }));

                    if (visibleRecs.length === 0) return null;
                    return (
                      <div className="pt-2.5 border-t border-slate-100 space-y-2">
                        {visibleRecs.map((rec, idx) => {
                          const isActionRec =
                            rec.owner === 'auto_patchable' || rec.owner === undefined;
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
                onClick={handleCheckBenchmark}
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
                  isUpdatingQuery ||
                  isRefiningAudit ||
                  isRunningAiAudit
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
