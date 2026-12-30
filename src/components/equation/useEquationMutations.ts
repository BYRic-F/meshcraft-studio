import { useEffect } from 'react';
import type React from 'react';
import {
  addEntryTermToBlock,
  addPharmaClassToBlock,
  buildEffectivePipelineSettings,
  buildQuerySyntax,
  getActivePharmaExpansionForClass,
  getGenericPlaceholderDescriptorIds,
  isMappedBlockActive,
  recompileBlockMutation,
  removeDescriptorOrGroupFromBlock,
  removeEntryTermFromBlock,
  toggleBlockActiveState,
  toggleDescriptorOptionOnBlock,
  toggleDescriptorQualifierOnBlock,
  updateBlockPharmaExpansion,
  type MappedBlock,
  type PipelineSettings
} from '../../services/multiAgentWorkflow';
import {
  isValidEnglishSearchTerm,
  type CompiledAxisInventory,
  type InnExpansionMeta
} from '../../types/structuredQuery';
import {
  expandMoleculeSearchTerms,
  lookupExcludedSuperclassesForDescriptors,
  lookupPharmaClassesForBlock,
  resolveVerifiedPharmaHintsAsync,
  searchPharmaClasses,
  type ExcludedPharmaSuperclassInfo,
  type PharmaClassLookupResult
} from '../../services/pharmaExpansionService';
import type { AuditRefinementResult } from '../../services/localAiService';
import type { MeshDescriptorItem } from '../../services/rustEngineService';
import {
  evaluateBenchmarkCoverage,
  parseBenchmarkPmids,
  type BenchmarkCoverageResult
} from '../../services/rayyanAndMatrixService';
import type { TranslationDictionary } from '../../i18n';
import type { EquationResultDataInput, StatusBannerState } from './equationHelpers';

export interface EquationQuerySyncPayload {
  readonly mappedBlocks?: MappedBlock[];
  readonly embaseQuery?: string;
  readonly cochraneQuery?: string;
  readonly compiledInventory?: CompiledAxisInventory[];
}

export interface UseEquationMutationsParams {
  readonly t: TranslationDictionary;
  readonly resultData: EquationResultDataInput;
  readonly settings?: PipelineSettings;
  readonly editableBlocks: MappedBlock[];
  readonly setEditableBlocks: React.Dispatch<React.SetStateAction<MappedBlock[]>>;
  readonly setCustomPubMedQuery: React.Dispatch<React.SetStateAction<string>>;
  readonly setCustomEmbaseQuery: React.Dispatch<React.SetStateAction<string>>;
  readonly setCustomCochraneQuery: React.Dispatch<React.SetStateAction<string>>;
  readonly newTermInputs: Readonly<Record<number, string>>;
  readonly setNewTermInputs: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  readonly setCopiedTab: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setStatusBanner: React.Dispatch<React.SetStateAction<StatusBannerState | null>>;
  readonly pendingRefinement: AuditRefinementResult | null;
  readonly setPendingRefinement: React.Dispatch<React.SetStateAction<AuditRefinementResult | null>>;
  readonly benchmarkInput: string;
  readonly setBenchmarkResult: React.Dispatch<React.SetStateAction<BenchmarkCoverageResult | null>>;
  readonly setPharmaMatchesByBlock: React.Dispatch<
    React.SetStateAction<Record<number, readonly PharmaClassLookupResult[]>>
  >;
  readonly setExcludedSuperclassesByBlock: React.Dispatch<
    React.SetStateAction<Record<number, readonly ExcludedPharmaSuperclassInfo[]>>
  >;
  readonly setOpenPharmaDrawers: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  readonly customInnInputs: Readonly<Record<string, string>>;
  readonly setCustomInnInputs: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  readonly setOpenQualifierPickerKey: React.Dispatch<React.SetStateAction<string | null>>;
  readonly openPharmaClassPickerByBlock: Readonly<Record<number, boolean>>;
  readonly setOpenPharmaClassPickerByBlock: React.Dispatch<
    React.SetStateAction<Record<number, boolean>>
  >;
  readonly setPharmaClassQueryByBlock: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  readonly setPharmaClassResultsByBlock: React.Dispatch<
    React.SetStateAction<Record<number, readonly PharmaClassLookupResult[]>>
  >;
  readonly replaceGenericByBlock: Readonly<Record<number, boolean>>;
  readonly setVerifiedSuggestedPharmaClasses: React.Dispatch<
    React.SetStateAction<readonly PharmaClassLookupResult[]>
  >;
  readonly blockRefs: React.MutableRefObject<Record<string, HTMLDivElement | null>>;
  readonly pharmaSearchInputRefs: React.MutableRefObject<Record<number, HTMLInputElement | null>>;
  readonly pharmaSearchSeqRef: React.MutableRefObject<Record<number, number>>;
  readonly hasIcBlocks: boolean;
  readonly activeIBlock?: MappedBlock;
  readonly critiqueSuggestedPharmaHintsProp?: readonly string[];
  readonly isRefiningAudit?: boolean;
  readonly onPreviewAuditRefinement?: () => Promise<AuditRefinementResult | null>;
  readonly onCommitAuditRefinement?: (preview: AuditRefinementResult) => Promise<boolean | void>;
  readonly onUpdatePubMedQuery?: (
    newQuery: string,
    syncPayload?: EquationQuerySyncPayload
  ) => Promise<boolean | void>;
  readonly onUpdateSecondaryQuery?: (target: 'embase' | 'cochrane', query: string) => void;
  readonly onSyncBlocksAndQueries?: (payload: {
    readonly mappedBlocks: MappedBlock[];
    readonly pubmedQuery: string;
    readonly embaseQuery: string;
    readonly cochraneQuery: string;
    readonly compiledInventory?: CompiledAxisInventory[];
  }) => void;
  readonly onToggleAxisActive?: (picoType: MappedBlock['picoType'], nextActive: boolean) => void;
  readonly isStep2Busy?: boolean;
  readonly customPubMedQuery: string;
  readonly customEmbaseQuery: string;
  readonly customCochraneQuery: string;
}

export interface DemographicToggleSnapshot {
  readonly blocks: MappedBlock[];
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
}

export async function executeDemographicExclusionToggle(params: {
  readonly blockIdx: number;
  readonly snapshot: DemographicToggleSnapshot;
  readonly settings?: PipelineSettings;
  readonly applyState: (next: DemographicToggleSnapshot) => void;
  readonly onUpdatePubMedQuery?: (
    newQuery: string,
    syncPayload?: EquationQuerySyncPayload
  ) => Promise<boolean | void>;
}): Promise<boolean> {
  const { blockIdx, snapshot, settings, applyState, onUpdatePubMedQuery } = params;
  const updatedBlocks = snapshot.blocks.map((b, idx) => {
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

  const effectiveSettings = buildEffectivePipelineSettings(settings);
  const rebuilt = buildQuerySyntax(updatedBlocks, effectiveSettings);
  applyState({
    blocks: updatedBlocks,
    pubmedQuery: rebuilt.pubmedQuery,
    embaseQuery: rebuilt.embaseQuery,
    cochraneQuery: rebuilt.cochraneQuery
  });

  let updatedOk = true;
  if (onUpdatePubMedQuery) {
    try {
      const outcome = await onUpdatePubMedQuery(rebuilt.pubmedQuery, {
        mappedBlocks: updatedBlocks,
        embaseQuery: rebuilt.embaseQuery,
        cochraneQuery: rebuilt.cochraneQuery,
        compiledInventory: rebuilt.compiledInventory
      });
      if (outcome === false) {
        updatedOk = false;
      }
    } catch {
      updatedOk = false;
    }
  }

  if (!updatedOk) {
    applyState(snapshot);
    return false;
  }
  return true;
}

export interface EquationMutationsResult {
  readonly handleCopy: (text: string, tabName: string) => void;
  readonly commitLocalBlockMutation: (updatedBlocks: MappedBlock[]) => void;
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
  readonly handleOpenPharmaClassPickerFromEditorial: () => void;
  readonly handleToggleAxisActive: (picoType: MappedBlock['picoType'], nextActive: boolean) => void;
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
  readonly handleResetQueryFromBlocks: () => void;
  readonly handleRefineFromAudit: () => Promise<void>;
  readonly handleConfirmRefinement: () => Promise<void>;
  readonly handleCheckBenchmark: () => void;
}

export function useEquationMutations(
  params: UseEquationMutationsParams
): EquationMutationsResult {
  const {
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
    onPreviewAuditRefinement,
    onCommitAuditRefinement,
    onUpdatePubMedQuery,
    onUpdateSecondaryQuery,
    onSyncBlocksAndQueries,
    onToggleAxisActive,
    isStep2Busy = false,
    customPubMedQuery,
    customEmbaseQuery,
    customCochraneQuery
  } = params;

  // Chargement paresseux des classes pharmacologiques (MeSH Dxxxxxx + clés secondaires ATC4 + super-classes > 35 DCI)
  // dès qu'au moins un axe I ou C est présent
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
  }, [editableBlocks, hasIcBlocks, settings?.approach, setPharmaMatchesByBlock, setExcludedSuperclassesByBlock]);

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
  }, [critiqueSuggestedPharmaHintsProp, activeIBlock, setVerifiedSuggestedPharmaClasses]);

  const handleCopy = (text: string, tabName: string) => {
    navigator.clipboard.writeText(text);
    setCopiedTab(tabName);
    setTimeout(() => setCopiedTab(null), 2000);
  };

  const commitLocalBlockMutation = (updatedBlocks: MappedBlock[]) => {
    if (isStep2Busy) return;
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
    if (isStep2Busy) return;
    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx ? toggleDescriptorOptionOnBlock(b, descIdx, field) : b
    );
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleRemoveDescriptor = (blockIdx: number, desc: MeshDescriptorItem) => {
    if (isStep2Busy) return;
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
    if (isStep2Busy) return;
    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx
        ? toggleDescriptorQualifierOnBlock(b, desc.meshId || desc.descriptor, qualifier)
        : b
    );
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleTogglePharmaClassPicker = (blockIdx: number) => {
    if (isStep2Busy) return;
    const nextOpen = !openPharmaClassPickerByBlock[blockIdx];
    setOpenPharmaClassPickerByBlock((prev) => ({ ...prev, [blockIdx]: nextOpen }));
    if (nextOpen) {
      setTimeout(() => {
        pharmaSearchInputRefs.current[blockIdx]?.focus();
      }, 40);
    }
  };

  const handlePharmaClassSearchChange = (blockIdx: number, query: string) => {
    if (isStep2Busy) return;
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
    if (isStep2Busy) return;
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
    if (isStep2Busy) return;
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
    if (isStep2Busy) return;
    if (onToggleAxisActive) {
      onToggleAxisActive(picoType, nextActive);
      return;
    }
    const toggled = toggleBlockActiveState(editableBlocks, picoType, nextActive);
    if (!toggled.changed) return;
    commitLocalBlockMutation(toggled.blocks);
  };

  const handleRemoveEntryTerm = (blockIdx: number, termToRemove: string) => {
    if (isStep2Busy) return;
    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx ? removeEntryTermFromBlock(b, termToRemove) : b
    );
    commitLocalBlockMutation(updatedBlocks);
  };

  const handleAddEntryTerm = (blockIdx: number) => {
    if (isStep2Busy) return;
    const val = (newTermInputs[blockIdx] || '').trim();
    if (!val) return;
    const updatedBlocks = editableBlocks.map((b, idx) =>
      idx === blockIdx ? addEntryTermToBlock(b, val) : b
    );
    setNewTermInputs((prev) => ({ ...prev, [blockIdx]: '' }));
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
    if (isStep2Busy) return;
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
    if (isStep2Busy) return;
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
    if (isStep2Busy) return;
    setStatusBanner(null);
    const snapshot: DemographicToggleSnapshot = {
      blocks: editableBlocks,
      pubmedQuery: customPubMedQuery,
      embaseQuery: customEmbaseQuery,
      cochraneQuery: customCochraneQuery
    };
    await executeDemographicExclusionToggle({
      blockIdx,
      snapshot,
      settings,
      applyState: (next) => {
        setEditableBlocks(next.blocks);
        setCustomPubMedQuery(next.pubmedQuery);
        setCustomEmbaseQuery(next.embaseQuery);
        setCustomCochraneQuery(next.cochraneQuery);
      },
      onUpdatePubMedQuery
    });
  };

  const handleResetQueryFromBlocks = () => {
    if (isStep2Busy) return;
    commitLocalBlockMutation(editableBlocks);
  };

  const handleRefineFromAudit = async () => {
    if (!onPreviewAuditRefinement || isRefiningAudit || isStep2Busy) return;
    setStatusBanner(null);
    const preview = await onPreviewAuditRefinement();
    if (preview) {
      setPendingRefinement(preview);
    }
  };

  const handleConfirmRefinement = async () => {
    if (!pendingRefinement || !onCommitAuditRefinement || isRefiningAudit || isStep2Busy) return;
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

  const handleCheckBenchmark = () => {
    const benchList = parseBenchmarkPmids(benchmarkInput);
    const retrievedPmids =
      resultData?.liveResult?.idList && resultData.liveResult.idList.length > 0
        ? resultData.liveResult.idList.map((id) => String(id))
        : (resultData?.liveResult?.articles || []).map((a) => String(a.pmid));
    const coverage = evaluateBenchmarkCoverage(benchList, retrievedPmids);
    setBenchmarkResult(coverage);
  };

  return {
    handleCopy,
    commitLocalBlockMutation,
    toggleDescriptorOption,
    handleRemoveDescriptor,
    handleToggleQualifier,
    handleTogglePharmaClassPicker,
    handlePharmaClassSearchChange,
    handleSelectPharmaClassToAdd,
    handleOpenPharmaClassPickerFromEditorial,
    handleToggleAxisActive,
    handleRemoveEntryTerm,
    handleAddEntryTerm,
    getActiveExpansionForClass,
    handleTogglePharmaMolecule,
    handleToggleInternationalPharmaInn,
    handleSelectAllPharmaClass,
    handleClearAllPharmaClass,
    handleAddCustomPharmaInn,
    handleRemoveCustomPharmaInn,
    handleToggleDemographicExclusion,
    handleResetQueryFromBlocks,
    handleRefineFromAudit,
    handleConfirmRefinement,
    handleCheckBenchmark
  };
}
