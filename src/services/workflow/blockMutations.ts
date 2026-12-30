import { resolveEffectiveDescriptorQualifiers, type MeshDescriptorItem } from '../rustEngineService';
import {
  getNormalizedInnExpansionsByClass,
  isValidEnglishSearchTerm,
  summarizeInnExpansionsByClass,
  type StructuredAxis,
  type ConceptGroup,
  type InnClassExpansionEntry,
  type InnExpansionMeta
} from '../../types/structuredQuery';
import { registerAttachedPharmaClassKey, type PharmaClassLookupResult } from '../pharmaExpansionService';
import { inferDeterministicAxisQualification } from '../localAiService';
import {
  computePicoGenerationFingerprint,
  isMappedBlockActive,
  type PicoInputs,
  type PipelineSettings,
  type MappedBlock,
  type PipelineExecutionResult
} from './shared';
import { recompileBlockMutation, applyLocalQueryUpdateToResult } from './queryCompiler';

export interface ToggleBlockActiveStateResult {
  readonly blocks: MappedBlock[];
  readonly changed: boolean;
  readonly blockedReason?: 'last_positive_axis';
}

/**
 * Active ou désactive de façon réversible un axe (`P`, `I`, `C`, `O`, `NOT`) en préservant
 * intégralement ses descripteurs MeSH, synonymes, métadonnées et expansions BDPM.
 * Interdit de désactiver le dernier axe positif actif (hors `NOT`).
 */
export function toggleBlockActiveState(
  blocks: readonly MappedBlock[],
  picoType: MappedBlock['picoType'],
  nextActive: boolean
): ToggleBlockActiveStateResult {
  const targetIdx = blocks.findIndex((b) => b.picoType === picoType);
  if (targetIdx < 0) {
    return { blocks: [...blocks], changed: false };
  }

  const targetBlock = blocks[targetIdx];
  const currentActive = isMappedBlockActive(targetBlock);
  if (currentActive === nextActive) {
    return { blocks: [...blocks], changed: false };
  }

  if (!nextActive && picoType !== 'NOT') {
    const activePositiveCount = blocks.filter(
      (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
    ).length;
    if (activePositiveCount <= 1) {
      return {
        blocks: [...blocks],
        changed: false,
        blockedReason: 'last_positive_axis'
      };
    }
  }

  const nextBlocks = blocks.map((block, idx) => {
    if (idx !== targetIdx) return block;
    return {
      ...block,
      active: nextActive,
      ...(block.structuredAxis
        ? {
            structuredAxis: {
              ...block.structuredAxis,
              active: nextActive
            }
          }
        : {})
    };
  });

  return {
    blocks: nextBlocks,
    changed: true
  };
}

/**
 * Applique un toggle d'axe en Étape 2 sur `resultData` et `settings` en synchronisant
 * `settings.activePico` ET `resultData.picoFingerprint` dans le même cycle d'état afin
 * d'éviter tout faux déclenchement de `isPicoStale` / retour forcé à l'Étape 1.
 */
export function applyAxisToggleToReviewState(params: {
  readonly currentResult: PipelineExecutionResult;
  readonly picoInputs: PicoInputs;
  readonly currentSettings: PipelineSettings;
  readonly picoType: MappedBlock['picoType'];
  readonly nextActive: boolean;
}): {
  readonly changed: boolean;
  readonly blockedReason?: 'last_positive_axis';
  readonly nextSettings: PipelineSettings;
  readonly nextResult: PipelineExecutionResult;
} {
  const toggled = toggleBlockActiveState(
    params.currentResult.mappedBlocks,
    params.picoType,
    params.nextActive
  );
  if (!toggled.changed) {
    return {
      changed: false,
      ...(toggled.blockedReason ? { blockedReason: toggled.blockedReason } : {}),
      nextSettings: params.currentSettings,
      nextResult: params.currentResult
    };
  }

  const baseActivePico = params.currentSettings.activePico ?? {
    p: true,
    i: true,
    c: false,
    o: true,
    not: false
  };
  const axisKey = params.picoType.toLowerCase() as 'p' | 'i' | 'c' | 'o' | 'not';
  const nextActivePico = {
    ...baseActivePico,
    [axisKey]: params.nextActive
  };

  const nextSettings: PipelineSettings = {
    ...params.currentSettings,
    activePico: nextActivePico,
    previousAudit: undefined
  };

  const rebuilt = recompileBlockMutation(toggled.blocks, nextSettings);
  const { nextResult: updatedLocal } = applyLocalQueryUpdateToResult(params.currentResult, rebuilt);
  const nextResult: PipelineExecutionResult = {
    ...updatedLocal,
    picoFingerprint: computePicoGenerationFingerprint(params.picoInputs, nextSettings)
  };

  return {
    changed: true,
    nextSettings,
    nextResult
  };
}

/**
 * Ajoute un terme libre (entry term) à un MappedBlock et le synchronise
 * dans `structuredAxis.groups` pour que `compileStructuredAxisRust` le compile.
 */
export function addEntryTermToBlock(block: MappedBlock, rawTerm: string): MappedBlock {
  const clean = rawTerm
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/["“”«»[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!clean) return block;

  const alreadyInEntryTerms = block.entryTerms.some((t) => t.trim().toLowerCase() === clean);
  if (alreadyInEntryTerms) return block;

  const nextEntryTerms = [...block.entryTerms, clean];

  if (!block.structuredAxis || block.structuredAxis.groups.length === 0) {
    return {
      ...block,
      entryTerms: nextEntryTerms
    };
  }

  const activeGroupIndex = block.structuredAxis.groups.findIndex((g) => !g.excludedByCochraneDefault);
  const targetIndex = activeGroupIndex >= 0 ? activeGroupIndex : 0;

  const nextGroups = block.structuredAxis.groups.map((group, idx) => {
    if (idx !== targetIndex) return group;
    const alreadyInFreeTerms = group.freeTermsEn.some((t) => t.trim().toLowerCase() === clean);
    if (alreadyInFreeTerms) return group;
    return {
      ...group,
      freeTermsEn: [...group.freeTermsEn, clean]
    };
  });

  return {
    ...block,
    entryTerms: nextEntryTerms,
    structuredAxis: {
      ...block.structuredAxis,
      groups: nextGroups
    }
  };
}

/**
 * Retire un terme libre (insensible à la casse) d'un MappedBlock
 * et de tous les groupes (`freeTermsEn` et `scrTerms`) de son `structuredAxis`.
 */
export function removeEntryTermFromBlock(block: MappedBlock, termToRemove: string): MappedBlock {
  const targetNorm = termToRemove.trim().toLowerCase();
  if (!targetNorm) return block;

  const nextEntryTerms = block.entryTerms.filter((t) => t.trim().toLowerCase() !== targetNorm);

  if (!block.structuredAxis) {
    return {
      ...block,
      entryTerms: nextEntryTerms
    };
  }

  const nextGroups = block.structuredAxis.groups.map((group) => ({
    ...group,
    freeTermsEn: group.freeTermsEn.filter((t) => t.trim().toLowerCase() !== targetNorm),
    scrTerms: group.scrTerms.filter((t) => t.trim().toLowerCase() !== targetNorm)
  }));

  return {
    ...block,
    entryTerms: nextEntryTerms,
    structuredAxis: {
      ...block.structuredAxis,
      groups: nextGroups
    }
  };
}

/**
 * Inverse `noExp` ou `isMajor` sur un descripteur MeSH d'un MappedBlock
 * et synchronise `descriptorMetadata` (sérialisé en Record via Object.fromEntries).
 */
export function toggleDescriptorOptionOnBlock(
  block: MappedBlock,
  descIdx: number,
  field: 'noExp' | 'isMajor'
): MappedBlock {
  if (descIdx < 0 || descIdx >= block.descriptors.length) {
    return block;
  }

  const targetDesc = block.descriptors[descIdx];
  const updatedDesc: MeshDescriptorItem = {
    ...targetDesc,
    [field]: !targetDesc[field]
  };
  const nextDescriptors = block.descriptors.map((d, idx) => (idx === descIdx ? updatedDesc : d));

  const nextMetaMap = new Map<string, MeshDescriptorItem>();
  if (block.descriptorMetadata) {
    const rawEntries: Iterable<readonly [string, MeshDescriptorItem]> =
      block.descriptorMetadata instanceof Map
        ? block.descriptorMetadata.entries()
        : Object.entries(block.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
    for (const [key, item] of rawEntries) {
      if (item && typeof item === 'object') {
        nextMetaMap.set(key, item);
      }
    }
  }

  const existingMeta = nextMetaMap.get(targetDesc.descriptor);
  nextMetaMap.set(targetDesc.descriptor, {
    ...(existingMeta ?? targetDesc),
    [field]: updatedDesc[field]
  });

  return {
    ...block,
    descriptors: nextDescriptors,
    descriptorMetadata: Object.fromEntries(nextMetaMap.entries())
  };
}

function cloneBlockDescriptorMetadataMap(block: MappedBlock): Map<string, MeshDescriptorItem> {
  const map = new Map<string, MeshDescriptorItem>();
  if (block.descriptorMetadata) {
    const rawEntries: Iterable<readonly [string, MeshDescriptorItem]> =
      block.descriptorMetadata instanceof Map
        ? block.descriptorMetadata.entries()
        : Object.entries(block.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
    for (const [key, item] of rawEntries) {
      if (item && typeof item === 'object') {
        map.set(key, { ...item });
      }
    }
  }
  for (const desc of block.descriptors || []) {
    if (desc.descriptor && !map.has(desc.descriptor)) {
      map.set(desc.descriptor, { ...desc });
    }
  }
  return map;
}

function normalizeQualifierComparisonKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s+/g, ' ');
}

function generateNextBlockGroupId(
  picoType: MappedBlock['picoType'],
  groups: readonly ConceptGroup[]
): string {
  const prefix = picoType.toLowerCase();
  const re = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  let maxNum = 0;
  const existing = new Set<string>();
  for (const g of groups) {
    existing.add(g.id.toLowerCase());
    const m = re.exec(g.id);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  let next = maxNum + 1;
  while (existing.has(`${prefix}-${next}`)) next += 1;
  return `${prefix}-${next}`;
}

/**
 * Ajoute une classe thérapeutique issue de l'index BDPM/ATC (`Dxxxxxx` ou `ATC4:XXXXX`)
 * sur un bloc `I` ou `C`, enregistre sa clé pour ouvrir immédiatement son tiroir BDPM,
 * et remplace optionnellement les descripteurs génériques spécifiés (ex. `D004364`).
 */
export function addPharmaClassToBlock(
  block: MappedBlock,
  cls: PharmaClassLookupResult,
  options?: { readonly replaceGenericDescriptorIds?: readonly string[] }
): MappedBlock {
  const replaceIds = new Set(
    (options?.replaceGenericDescriptorIds ?? []).map((id) => id.trim().toUpperCase()).filter(Boolean)
  );
  const replacedDescLabels = new Set<string>();
  for (const desc of block.descriptors || []) {
    if (replaceIds.has((desc.meshId || '').trim().toUpperCase())) {
      replacedDescLabels.add(desc.descriptor.trim().toLowerCase());
    }
  }

  let nextDescriptors = (block.descriptors || []).filter(
    (d) => !replaceIds.has((d.meshId || '').trim().toUpperCase())
  );
  const nextMetaMap = cloneBlockDescriptorMetadataMap(block);
  for (const [key, item] of Array.from(nextMetaMap.entries())) {
    if (
      replaceIds.has((item.meshId || '').trim().toUpperCase()) ||
      replacedDescLabels.has(key.trim().toLowerCase())
    ) {
      nextMetaMap.delete(key);
    }
  }

  const isValidMeshUi = /^D\d{6,}$/i.test((cls.meshUi || '').trim());
  const normalizedUi = cls.meshUi.trim().toUpperCase();
  const cleanLabelEn = (cls.meshLabel || '').trim();
  const cleanLabelLower = cleanLabelEn.toLowerCase();

  if (isValidMeshUi && cleanLabelEn) {
    const alreadyPresent = nextDescriptors.some(
      (d) =>
        d.meshId.trim().toUpperCase() === normalizedUi ||
        d.descriptor.trim().toLowerCase() === cleanLabelLower
    );
    if (!alreadyPresent) {
      const newDesc: MeshDescriptorItem = {
        descriptor: cleanLabelEn,
        meshId: normalizedUi,
        noExp: false,
        isMajor: false,
        qualifiers: [],
        isPharmacologicalSubstance: false
      };
      nextDescriptors = [...nextDescriptors, newDesc];
      nextMetaMap.set(cleanLabelEn, newDesc);
    }
  }

  const candidateFreeTerms = isValidEnglishSearchTerm(cleanLabelLower)
    ? [cleanLabelLower]
    : cls.molecules.slice(0, 3).map((m) => m.inn).filter((t) => isValidEnglishSearchTerm(t));

  let nextStructuredAxis: StructuredAxis | undefined = block.structuredAxis;
  if (block.structuredAxis) {
    const filteredGroups = block.structuredAxis.groups
      .map((g) => {
        if (replacedDescLabels.size === 0) return g;
        const remainingMesh = g.meshDescriptors.filter(
          (md) => !replacedDescLabels.has(md.trim().toLowerCase())
        );
        const hadReplacedMesh = remainingMesh.length !== g.meshDescriptors.length;
        if (!hadReplacedMesh) return g;
        const remainingFree = g.freeTermsEn.filter(
          (ft) => !replacedDescLabels.has(ft.trim().toLowerCase())
        );
        const stillHasOwnContent =
          remainingMesh.length > 0 ||
          (g.scrTerms?.length ?? 0) > 0 ||
          (g.expandedInnTerms?.length ?? 0) > 0;
        if (!stillHasOwnContent) {
          return null;
        }
        return {
          ...g,
          meshDescriptors: remainingMesh,
          freeTermsEn: remainingFree,
          resolutionState:
            remainingMesh.length > 0
              ? ('mesh' as const)
              : g.scrTerms.length > 0
                ? ('supplementary_concept' as const)
                : ('free_text' as const)
        };
      })
      .filter((g): g is ConceptGroup => g !== null);

    const alreadyHasGroup = filteredGroups.some(
      (g) =>
        (isValidMeshUi &&
          g.meshDescriptors.some((md) => md.trim().toLowerCase() === cleanLabelLower)) ||
        (g.conceptEn || '').trim().toLowerCase() === cleanLabelLower
    );

    const nextGroups = alreadyHasGroup
      ? filteredGroups
      : [
          ...filteredGroups,
          {
            id: generateNextBlockGroupId(block.picoType, filteredGroups),
            labelFr: (cls.labelFr || cleanLabelEn || normalizedUi).trim(),
            conceptEn: cleanLabelEn || normalizedUi,
            kind: 'drug_class' as const,
            meshDescriptors: isValidMeshUi && cleanLabelEn ? [cleanLabelEn] : [],
            scrTerms: [],
            freeTermsEn: candidateFreeTerms,
            resolutionState: isValidMeshUi && cleanLabelEn ? ('mesh' as const) : ('free_text' as const)
          }
        ];

    nextStructuredAxis = {
      ...block.structuredAxis,
      active: block.structuredAxis.active,
      groups: nextGroups
    };
  }

  const nextEntryTerms = nextStructuredAxis
    ? Array.from(
        new Set(
          nextStructuredAxis.groups
            .filter((g) => !g.excludedByCochraneDefault)
            .flatMap((g) => [...g.freeTermsEn, ...g.scrTerms])
        )
      )
    : Array.from(
        new Set([
          ...(block.entryTerms || []).filter(
            (t) => !replacedDescLabels.has(t.trim().toLowerCase())
          ),
          ...candidateFreeTerms
        ])
      );

  const nextAttachedKeys = registerAttachedPharmaClassKey(block.attachedPharmaClassKeys, cls);
  const primaryDesc = nextDescriptors[0];

  return {
    ...block,
    descriptor: primaryDesc?.descriptor || cleanLabelEn || block.descriptor,
    meshId: primaryDesc?.meshId || (isValidMeshUi ? normalizedUi : block.meshId),
    descriptors: nextDescriptors,
    entryTerms: nextEntryTerms,
    attachedPharmaClassKeys: nextAttachedKeys,
    ...(nextStructuredAxis ? { structuredAxis: nextStructuredAxis } : {}),
    descriptorMetadata: Object.fromEntries(nextMetaMap.entries())
  };
}

export interface RemoveDescriptorOrGroupResult {
  readonly block: MappedBlock;
  readonly removed: boolean;
  readonly blockedReason?: 'last_emittable_term';
}

/**
 * Retire un descripteur MeSH (et son groupe associé s'il devient vide) d'un bloc,
 * en bloquant proprement (`blockedReason: 'last_emittable_term'`) si cela viderait
 * totalement l'axe de tout terme émettable.
 */
export function removeDescriptorOrGroupFromBlock(
  block: MappedBlock,
  descriptorIdOrMeshLabel: string
): RemoveDescriptorOrGroupResult {
  const needle = (descriptorIdOrMeshLabel || '').trim().toLowerCase();
  if (!needle) {
    return { block, removed: false };
  }

  const targetDesc = (block.descriptors || []).find(
    (d) =>
      d.meshId.trim().toLowerCase() === needle || d.descriptor.trim().toLowerCase() === needle
  );
  if (!targetDesc) {
    return { block, removed: false };
  }

  const targetMeshIdLower = targetDesc.meshId.trim().toLowerCase();
  const targetLabelLower = targetDesc.descriptor.trim().toLowerCase();

  const nextDescriptors = (block.descriptors || []).filter(
    (d) =>
      !(
        d.meshId.trim().toLowerCase() === targetMeshIdLower &&
        d.descriptor.trim().toLowerCase() === targetLabelLower
      )
  );

  const nextMetaMap = cloneBlockDescriptorMetadataMap(block);
  for (const [key, item] of Array.from(nextMetaMap.entries())) {
    if (
      key.trim().toLowerCase() === targetLabelLower ||
      (item.meshId.trim().toLowerCase() === targetMeshIdLower &&
        item.descriptor.trim().toLowerCase() === targetLabelLower)
    ) {
      nextMetaMap.delete(key);
    }
  }

  let nextStructuredAxis: StructuredAxis | undefined = block.structuredAxis;
  let nextEntryTerms = [...(block.entryTerms || [])];

  if (block.structuredAxis) {
    const nextGroups = block.structuredAxis.groups
      .map((g) => {
        const remainingMesh = g.meshDescriptors.filter(
          (md) => md.trim().toLowerCase() !== targetLabelLower
        );
        if (remainingMesh.length === g.meshDescriptors.length) {
          return g;
        }
        const remainingFree = g.freeTermsEn.filter(
          (ft) => ft.trim().toLowerCase() !== targetLabelLower
        );
        const stillEmittableGroup =
          remainingMesh.length > 0 ||
          (g.scrTerms?.length ?? 0) > 0 ||
          (g.expandedInnTerms?.length ?? 0) > 0 ||
          (remainingFree.length > 0 && nextDescriptors.length > 0);
        if (!stillEmittableGroup) {
          return null;
        }
        return {
          ...g,
          meshDescriptors: remainingMesh,
          freeTermsEn: remainingFree,
          resolutionState:
            remainingMesh.length > 0
              ? ('mesh' as const)
              : g.scrTerms.length > 0
                ? ('supplementary_concept' as const)
                : ('free_text' as const)
        };
      })
      .filter((g): g is ConceptGroup => g !== null);

    const hasEmittableInAxis = nextGroups.some(
      (g) =>
        !g.excludedByCochraneDefault &&
        (g.meshDescriptors.length > 0 ||
          g.scrTerms.length > 0 ||
          g.freeTermsEn.length > 0 ||
          (g.expandedInnTerms?.length ?? 0) > 0)
    );

    if (!hasEmittableInAxis) {
      return {
        block,
        removed: false,
        blockedReason: 'last_emittable_term'
      };
    }

    nextStructuredAxis = {
      ...block.structuredAxis,
      groups: nextGroups
    };
    nextEntryTerms = Array.from(
      new Set(
        nextGroups
          .filter((g) => !g.excludedByCochraneDefault)
          .flatMap((g) => [...g.freeTermsEn, ...g.scrTerms])
      )
    );
  } else {
    nextEntryTerms = nextEntryTerms.filter((t) => t.trim().toLowerCase() !== targetLabelLower);
    const hasEmittableLegacy =
      nextDescriptors.length > 0 ||
      nextEntryTerms.length > 0 ||
      (block.expandedInnTerms?.length ?? 0) > 0;
    if (!hasEmittableLegacy) {
      return {
        block,
        removed: false,
        blockedReason: 'last_emittable_term'
      };
    }
  }

  const nextAttachedKeys = (block.attachedPharmaClassKeys ?? []).filter(
    (k) => k.trim().toLowerCase() !== targetMeshIdLower
  );
  const nextPrimary = nextDescriptors[0];

  return {
    removed: true,
    block: {
      ...block,
      descriptor: nextPrimary?.descriptor || nextEntryTerms[0] || block.descriptor,
      meshId: nextPrimary?.meshId || 'Concept-Libre',
      descriptors: nextDescriptors,
      entryTerms: nextEntryTerms,
      ...(block.attachedPharmaClassKeys ? { attachedPharmaClassKeys: nextAttachedKeys } : {}),
      ...(nextStructuredAxis ? { structuredAxis: nextStructuredAxis } : {}),
      descriptorMetadata: Object.fromEntries(nextMetaMap.entries())
    }
  };
}

/**
 * Active ou désactive un sous-descripteur MeSH (`qualifier`, ex. `chemically induced`, `adverse effects`)
 * sur un descripteur donné d'un `MappedBlock`.
 * Si le qualificateur retiré provenait de `impliedSubheadings` ou de l'inférence déterministe,
 * il est explicitement enregistré dans `excludedQualifiers` afin que `resolveActiveSubheadingsRust`
 * respecte le choix du chercheur après recompilation PubMed / Embase.com / Cochrane CENTRAL.
 */
export function toggleDescriptorQualifierOnBlock(
  block: MappedBlock,
  descriptorIdOrLabel: string,
  rawQualifier: string
): MappedBlock {
  const qualKey = normalizeQualifierComparisonKey(rawQualifier);
  const needle = (descriptorIdOrLabel || '').trim().toLowerCase();
  if (!qualKey || !needle) {
    return block;
  }

  const targetIdx = (block.descriptors || []).findIndex(
    (d) =>
      d.meshId.trim().toLowerCase() === needle || d.descriptor.trim().toLowerCase() === needle
  );
  if (targetIdx < 0) {
    return block;
  }

  const targetDesc = block.descriptors[targetIdx];
  const inferred = inferDeterministicAxisQualification(
    block.picoType,
    block.originalText || block.descriptor
  );
  const effectiveImplied = Array.from(
    new Set([...(block.impliedSubheadings ?? []), ...inferred.impliedSubheadings])
  );
  const currentlyActive = resolveEffectiveDescriptorQualifiers(
    targetDesc,
    block.selectedQualifiers ?? [],
    effectiveImplied
  );
  const isCurrentlyActive = currentlyActive.includes(qualKey);

  const prevQuals = (targetDesc.qualifiers ?? []).map(normalizeQualifierComparisonKey).filter(Boolean);
  const prevExcluded = (targetDesc.excludedQualifiers ?? [])
    .map(normalizeQualifierComparisonKey)
    .filter(Boolean);

  let nextQuals: string[];
  let nextExcluded: string[];

  if (isCurrentlyActive) {
    nextQuals = prevQuals.filter((q) => q !== qualKey);
    nextExcluded = Array.from(new Set([...prevExcluded, qualKey]));
  } else {
    nextQuals = Array.from(new Set([...prevQuals, qualKey]));
    nextExcluded = prevExcluded.filter((q) => q !== qualKey);
  }

  const updatedDesc: MeshDescriptorItem = {
    ...targetDesc,
    qualifiers: nextQuals,
    ...(nextExcluded.length > 0 ? { excludedQualifiers: nextExcluded } : {})
  };
  if (nextExcluded.length === 0 && 'excludedQualifiers' in updatedDesc) {
    delete (updatedDesc as { excludedQualifiers?: string[] }).excludedQualifiers;
  }

  const nextDescriptors = block.descriptors.map((d, idx) => (idx === targetIdx ? updatedDesc : d));
  const nextMetaMap = cloneBlockDescriptorMetadataMap(block);
  const existingMeta = nextMetaMap.get(targetDesc.descriptor);
  const mergedMeta: MeshDescriptorItem = {
    ...(existingMeta ?? targetDesc),
    qualifiers: nextQuals,
    ...(nextExcluded.length > 0 ? { excludedQualifiers: nextExcluded } : {})
  };
  if (nextExcluded.length === 0 && 'excludedQualifiers' in mergedMeta) {
    delete (mergedMeta as { excludedQualifiers?: string[] }).excludedQualifiers;
  }
  nextMetaMap.set(targetDesc.descriptor, mergedMeta);

  return {
    ...block,
    descriptors: nextDescriptors,
    descriptorMetadata: Object.fromEntries(nextMetaMap.entries())
  };
}

/**
 * Met à jour de façon pure les DCI d'expansion pharmacologique (ANSM/BDPM + ajouts manuels)
 * sur un `MappedBlock` et sur le `ConceptGroup` correspondant de son `structuredAxis`.
 */
export function updateBlockPharmaExpansion(
  block: MappedBlock,
  meshUi: string,
  expandedInnTerms: readonly string[],
  meta: InnExpansionMeta | undefined
): MappedBlock {
  const normalizedUi = meshUi.trim().toUpperCase();
  const cleanTerms = Array.from(
    new Set(
      expandedInnTerms
        .map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))
        .filter((t) => t.length >= 2 && !t.includes(',') && !t.includes('*'))
    )
  );
  const cleanInternational = meta?.internationalTerms
    ? Array.from(
        new Set(
          meta.internationalTerms
            .map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))
            .filter((t) => t.length >= 2 && !t.includes(',') && !t.includes('*'))
        )
      )
    : [];
  const cleanCustom = meta?.customTerms
    ? Array.from(
        new Set(
          meta.customTerms
            .map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))
            .filter((t) => t.length >= 2 && !t.includes(',') && !t.includes('*'))
        )
      )
    : [];

  const resolvedScope =
    meta?.scope === 'INTL_ATC_MESH' || cleanInternational.length > 0 || cleanCustom.length > 0
      ? 'INTL_ATC_MESH'
      : 'FR_BDPM';

  const nextMeta: InnExpansionMeta | undefined =
    cleanTerms.length > 0 && meta
      ? {
          meshUi: normalizedUi,
          scope: resolvedScope,
          generatedAt: meta.generatedAt,
          ...(cleanInternational.length > 0 ? { internationalTerms: cleanInternational } : {}),
          ...(cleanCustom.length > 0 ? { customTerms: cleanCustom } : {})
        }
      : undefined;

  if (!block.structuredAxis || block.structuredAxis.groups.length === 0) {
    const byClass = getNormalizedInnExpansionsByClass(block);
    if (cleanTerms.length > 0 && nextMeta) {
      byClass[normalizedUi] = { terms: cleanTerms, meta: nextMeta };
    } else {
      delete byClass[normalizedUi];
    }
    const summary = summarizeInnExpansionsByClass(byClass);
    const nextBlock: MappedBlock = {
      ...block,
      expandedInnTerms: summary.expandedInnTerms,
      innExpansionMeta: summary.innExpansionMeta,
      innExpansionsByClass: summary.innExpansionsByClass
    };
    return nextBlock;
  }

  // Résoudre le nom de descripteur correspondant au meshUi dans ce bloc
  const matchingDescriptorNames = new Set<string>();
  for (const desc of block.descriptors || []) {
    if (desc.meshId.trim().toUpperCase() === normalizedUi) {
      matchingDescriptorNames.add(desc.descriptor.trim().toLowerCase());
    }
  }
  if (block.descriptorMetadata) {
    const entries: Iterable<readonly [string, MeshDescriptorItem]> =
      block.descriptorMetadata instanceof Map
        ? block.descriptorMetadata.entries()
        : Object.entries(block.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
    for (const [key, item] of entries) {
      if (item && item.meshId.trim().toUpperCase() === normalizedUi) {
        matchingDescriptorNames.add(key.trim().toLowerCase());
        if (item.descriptor) matchingDescriptorNames.add(item.descriptor.trim().toLowerCase());
      }
    }
  }

  let targetIdx = block.structuredAxis.groups.findIndex(
    (g) =>
      Boolean(getNormalizedInnExpansionsByClass(g)[normalizedUi]) ||
      g.meshDescriptors.some((d) => matchingDescriptorNames.has(d.trim().toLowerCase()))
  );
  if (targetIdx < 0) {
    targetIdx = block.structuredAxis.groups.findIndex(
      (g) => !g.excludedByCochraneDefault && g.kind === 'drug_class'
    );
  }
  if (targetIdx < 0) {
    targetIdx = block.structuredAxis.groups.findIndex((g) => !g.excludedByCochraneDefault);
  }
  if (targetIdx < 0) {
    targetIdx = 0;
  }

  const nextGroups = block.structuredAxis.groups.map((group, idx) => {
    if (idx !== targetIdx) return group;
    const byClass = getNormalizedInnExpansionsByClass(group);
    if (cleanTerms.length > 0 && nextMeta) {
      byClass[normalizedUi] = { terms: cleanTerms, meta: nextMeta };
    } else {
      delete byClass[normalizedUi];
    }
    const summary = summarizeInnExpansionsByClass(byClass);
    const updatedGroup: ConceptGroup = {
      ...group,
      expandedInnTerms: summary.expandedInnTerms,
      innExpansionMeta: summary.innExpansionMeta,
      innExpansionsByClass: summary.innExpansionsByClass
    };
    return updatedGroup;
  });

  const blockByClass: Record<string, InnClassExpansionEntry> = {};
  for (const g of nextGroups) {
    for (const [ui, entry] of Object.entries(getNormalizedInnExpansionsByClass(g))) {
      blockByClass[ui] = entry;
    }
  }
  const blockSummary = summarizeInnExpansionsByClass(blockByClass);

  return {
    ...block,
    expandedInnTerms: blockSummary.expandedInnTerms,
    innExpansionMeta: blockSummary.innExpansionMeta,
    innExpansionsByClass: blockSummary.innExpansionsByClass,
    structuredAxis: {
      ...block.structuredAxis,
      groups: nextGroups
    }
  };
}

/**
 * Lit de façon pure les DCI d'expansion pharmacologique actives pour une classe MeSH ou ATC4 donnée
 * sur un `MappedBlock` (compatible blocs multi-tiroirs, blocs structurés et revues sauvegardées pré-Lot 6).
 */
export function getActivePharmaExpansionForClass(
  block: MappedBlock,
  meshUi: string
): {
  readonly terms: readonly string[];
  readonly internationalTerms: readonly string[];
  readonly customTerms: readonly string[];
  readonly scope: 'FR_BDPM' | 'INTL_ATC_MESH';
} {
  const normUi = meshUi.trim().toUpperCase();
  if (block.structuredAxis && block.structuredAxis.groups.length > 0) {
    for (const group of block.structuredAxis.groups) {
      const entry = getNormalizedInnExpansionsByClass(group)[normUi];
      if (entry) {
        return {
          terms: entry.terms,
          internationalTerms: entry.meta.internationalTerms ?? [],
          customTerms: entry.meta.customTerms ?? [],
          scope: entry.meta.scope
        };
      }
    }
    const matchingDescNames = new Set(
      (block.descriptors || [])
        .filter((d) => d.meshId.trim().toUpperCase() === normUi)
        .map((d) => d.descriptor.trim().toLowerCase())
    );
    const legacyUntaggedGroup = block.structuredAxis.groups.find(
      (g) =>
        !g.innExpansionsByClass &&
        !g.innExpansionMeta &&
        (g.expandedInnTerms?.length ?? 0) > 0 &&
        g.meshDescriptors.some((d) => matchingDescNames.has(d.trim().toLowerCase()))
    );
    if (legacyUntaggedGroup) {
      return {
        terms: legacyUntaggedGroup.expandedInnTerms ?? [],
        internationalTerms: [],
        customTerms: [],
        scope: 'FR_BDPM'
      };
    }
  }
  const blockEntry = getNormalizedInnExpansionsByClass(block)[normUi];
  if (blockEntry) {
    return {
      terms: blockEntry.terms,
      internationalTerms: blockEntry.meta.internationalTerms ?? [],
      customTerms: blockEntry.meta.customTerms ?? [],
      scope: blockEntry.meta.scope
    };
  }
  return { terms: [], internationalTerms: [], customTerms: [], scope: 'FR_BDPM' };
}

/**
 * Retourne l'ensemble (en minuscules) des DCI/termes déjà couverts par un groupe frère actif
 * sur le même axe `OR` (ex. groupe `drug_inn` `empagliflozin`/`dapagliflozin` à côté d'une classe iSGLT2).
 * Retourne un ensemble vide sur un axe `AND` ou sans `structuredAxis` multi-groupes.
 */
export function getSiblingCoveredInnTermsForClass(
  block: MappedBlock,
  meshUi: string
): ReadonlySet<string> {
  const axis = block.structuredAxis;
  if (!axis || axis.interGroupOperator !== 'OR' || axis.groups.length < 2) {
    return new Set<string>();
  }

  const normUi = meshUi.trim().toUpperCase();
  const matchingDescNames = new Set(
    (block.descriptors || [])
      .filter((d) => d.meshId.trim().toUpperCase() === normUi)
      .map((d) => d.descriptor.trim().toLowerCase())
  );
  const ownerIdx = axis.groups.findIndex(
    (g) =>
      Boolean(getNormalizedInnExpansionsByClass(g)[normUi]) ||
      g.meshDescriptors.some((d) => matchingDescNames.has(d.trim().toLowerCase()))
  );

  const covered = new Set<string>();
  const addTerm = (raw: string | undefined) => {
    const clean = (raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (clean) covered.add(clean);
  };

  for (let i = 0; i < axis.groups.length; i += 1) {
    if (i === ownerIdx) continue;
    const sibling = axis.groups[i];
    if (sibling.excludedByCochraneDefault) continue;
    for (const term of sibling.scrTerms) addTerm(term);
    for (const term of sibling.freeTermsEn) addTerm(term);
    for (const term of sibling.expandedInnTerms ?? []) addTerm(term);
    if (sibling.kind === 'drug_inn') {
      addTerm(sibling.conceptEn);
      for (const desc of sibling.meshDescriptors) addTerm(desc);
    }
  }

  return covered;
}
