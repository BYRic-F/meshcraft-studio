import {
  compileAxisBlockRust,
  compileStructuredAxisRust,
  quoteEmbaseLiteralRust,
  sanitizeEmbaseLiteralRust,
  type CompiledAxisOutputRust,
  type MeshDescriptorItem,
  type AxisCompilationInputRust,
  type MeshDescriptorNodeRust,
  type PicoAxisRoleRust
} from '../rustEngineService';
import type {
  StructuredAxis,
  CompiledAxisInventory,
  ConceptGroup
} from '../../types/structuredQuery';
import { inferDeterministicAxisQualification } from '../localAiService';
import {
  normalizeToRustAxisRole,
  buildEffectivePipelineSettings,
  isMappedBlockActive,
  resolveEffectiveDateBounds,
  type PipelineSettings,
  type MappedBlock,
  type PipelineExecutionResult,
  type LocalQuerySyncPayload
} from './shared';

function extractGenericCollisionStem(descriptorNorm: string): string {
  const words = descriptorNorm.split(/\s+/).filter(Boolean);
  if (words.length !== 1) return '';
  const word = words[0];
  if (word.length < 6) return '';
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

function isBareGenericTermOfDescriptor(term: string, sharedNorm: string, sharedStem: string): boolean {
  const clean = term.trim().toLowerCase();
  if (!clean) return false;
  if (clean === sharedNorm) return true;
  if (sharedStem && !clean.includes(' ')) {
    if (clean === sharedStem || clean === `${sharedStem}s` || clean.startsWith(sharedStem)) {
      return true;
    }
  }
  return false;
}

function axisHasSpecificTermsBeyondDescriptor(
  block: MappedBlock,
  sharedNorm: string,
  sharedStem: string
): boolean {
  if (block.structuredAxis) {
    const activeGroups = block.structuredAxis.groups.filter((g) => !g.excludedByCochraneDefault);
    for (const g of activeGroups) {
      if (g.kind === 'drug_inn') return true;
      if (g.scrTerms.length > 0) return true;
      if (g.meshDescriptors.some((d) => d.trim().toLowerCase() !== sharedNorm)) return true;
      if (g.freeTermsEn.some((t) => !isBareGenericTermOfDescriptor(t, sharedNorm, sharedStem))) return true;
    }
    return false;
  }

  if (block.descriptors.some((d) => d.descriptor.trim().toLowerCase() !== sharedNorm)) return true;
  if (block.entryTerms.some((t) => !isBareGenericTermOfDescriptor(t, sharedNorm, sharedStem))) return true;
  return false;
}

function axisUsesDescriptorAsGenericFallback(block: MappedBlock, sharedNorm: string): boolean {
  if (!block.structuredAxis) return true;
  return block.structuredAxis.groups.some((g) => {
    if (g.excludedByCochraneDefault) return false;
    const hasDesc = g.meshDescriptors.some((d) => d.trim().toLowerCase() === sharedNorm);
    if (!hasDesc) return false;
    const broaderMatches = (g.broaderMeshRoot || '').trim().toLowerCase() === sharedNorm;
    const conceptDiffers = g.conceptEn.trim().toLowerCase() !== sharedNorm;
    return broaderMatches || conceptDiffers;
  });
}

function stripCollidingDescriptorsFromBlock(
  block: MappedBlock,
  collidingNorms: ReadonlyMap<string, string>
): MappedBlock {
  if (collidingNorms.size === 0) return block;

  const isBareColliding = (term: string): boolean => {
    for (const [sharedNorm, sharedStem] of collidingNorms.entries()) {
      if (isBareGenericTermOfDescriptor(term, sharedNorm, sharedStem)) return true;
    }
    return false;
  };

  const nextDescriptors = block.descriptors.filter(
    (d) => !collidingNorms.has(d.descriptor.trim().toLowerCase())
  );
  const nextEntryTerms = block.entryTerms.filter((t) => !isBareColliding(t));

  if (!block.structuredAxis) {
    return {
      ...block,
      descriptors: nextDescriptors,
      entryTerms: nextEntryTerms
    };
  }

  const nextGroups = block.structuredAxis.groups.map((g) => {
    const filteredMesh = g.meshDescriptors.filter(
      (d) => !collidingNorms.has(d.trim().toLowerCase())
    );
    const meshRemoved = filteredMesh.length !== g.meshDescriptors.length;
    const filteredFree = g.freeTermsEn.filter((t) => !isBareColliding(t));
    const broaderNorm = (g.broaderMeshRoot || '').trim().toLowerCase();
    const broaderCollides = Boolean(broaderNorm && collidingNorms.has(broaderNorm));
    if (!meshRemoved && filteredFree.length === g.freeTermsEn.length && !broaderCollides) {
      return g;
    }
    const nextState: 'mesh' | 'supplementary_concept' | 'free_text' =
      filteredMesh.length > 0
        ? 'mesh'
        : g.scrTerms.length > 0
          ? 'supplementary_concept'
          : 'free_text';
    const updatedGroup: ConceptGroup = {
      ...g,
      meshDescriptors: filteredMesh,
      freeTermsEn: filteredFree,
      resolutionState: nextState,
      ...(broaderCollides ? { broaderMeshRoot: undefined } : {})
    };
    if (broaderCollides) {
      delete (updatedGroup as { broaderMeshRoot?: string }).broaderMeshRoot;
    }
    return updatedGroup;
  });

  return {
    ...block,
    descriptors: nextDescriptors,
    entryTerms: nextEntryTerms,
    structuredAxis: {
      ...block.structuredAxis,
      groups: nextGroups
    }
  };
}

/**
 * Résout de manière déterministe les collisions booléennes I ∩ C :
 * lorsqu'un axe I et un axe C actifs partagent le même descripteur MeSH générique
 * issu d'un fallback broaderMeshRoot alors que chaque axe possède ses propres DCI/termes spécifiques,
 * ce descripteur dupliqué (et son radical générique nu) est retiré des deux axes en conflit.
 */
export function deduplicateInterventionComparatorCollisions(
  mappedBlocks: readonly MappedBlock[]
): MappedBlock[] {
  const iBlock = mappedBlocks.find((b) => b.picoType === 'I');
  const cBlock = mappedBlocks.find((b) => b.picoType === 'C');
  if (!iBlock || !cBlock) return [...mappedBlocks];

  const cInferred = inferDeterministicAxisQualification(
    cBlock.picoType,
    cBlock.originalText || cBlock.descriptor
  );
  const cRole = cBlock.axisRole ?? (cInferred.axisRole as PicoAxisRoleRust);
  if (cRole === ('passive_comparator' as PicoAxisRoleRust)) {
    return [...mappedBlocks];
  }

  const collectMeshNorms = (block: MappedBlock): Set<string> => {
    const norms = new Set<string>();
    if (block.structuredAxis) {
      for (const g of block.structuredAxis.groups) {
        if (g.excludedByCochraneDefault) continue;
        for (const d of g.meshDescriptors) {
          const norm = d.trim().toLowerCase();
          if (norm) norms.add(norm);
        }
      }
    } else {
      for (const d of block.descriptors) {
        if (d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom') {
          const norm = d.descriptor.trim().toLowerCase();
          if (norm) norms.add(norm);
        }
      }
    }
    return norms;
  };

  const iMeshes = collectMeshNorms(iBlock);
  const cMeshes = collectMeshNorms(cBlock);

  const collidingToStrip = new Map<string, string>();
  for (const sharedNorm of iMeshes) {
    if (!cMeshes.has(sharedNorm)) continue;
    const sharedStem = extractGenericCollisionStem(sharedNorm);
    const isGenericFallback =
      axisUsesDescriptorAsGenericFallback(iBlock, sharedNorm) ||
      axisUsesDescriptorAsGenericFallback(cBlock, sharedNorm);
    const bothHaveSpecificTerms =
      axisHasSpecificTermsBeyondDescriptor(iBlock, sharedNorm, sharedStem) &&
      axisHasSpecificTermsBeyondDescriptor(cBlock, sharedNorm, sharedStem);
    if (isGenericFallback && bothHaveSpecificTerms) {
      collidingToStrip.set(sharedNorm, sharedStem);
    }
  }

  if (collidingToStrip.size === 0) {
    return [...mappedBlocks];
  }

  return mappedBlocks.map((block) =>
    block.picoType === 'I' || block.picoType === 'C'
      ? stripCollidingDescriptorsFromBlock(block, collidingToStrip)
      : block
  );
}

/**
 * Déduplication déterministe des descripteurs `[Mesh]` partagés entre `P` et `O` :
 * si un groupe de l'axe `O` résout sur un descripteur `[Mesh]` déjà présent dans `P`
 * (ex. `"Migraine Disorders"[Mesh]` pour « fréquence des crises de migraine »)
 * ET possède des variantes textuelles propres (`[tiab]`), on retire ce `[Mesh]` redondant
 * de `O` tout en conservant les `[tiab]` spécifiques d'`O`.
 */
export function deduplicatePopulationOutcomeMeshOverlap(
  mappedBlocks: readonly MappedBlock[]
): MappedBlock[] {
  const pBlock = mappedBlocks.find((b) => b.picoType === 'P');
  const oBlock = mappedBlocks.find((b) => b.picoType === 'O');
  if (!pBlock || !oBlock) return [...mappedBlocks];

  const pMeshNorms = new Set<string>();
  if (pBlock.structuredAxis) {
    for (const g of pBlock.structuredAxis.groups) {
      if (g.excludedByCochraneDefault) continue;
      for (const d of g.meshDescriptors) {
        const norm = d.trim().toLowerCase();
        if (norm) pMeshNorms.add(norm);
      }
    }
  } else {
    for (const d of pBlock.descriptors) {
      if (d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom') {
        const norm = d.descriptor.trim().toLowerCase();
        if (norm) pMeshNorms.add(norm);
      }
    }
  }
  if (pMeshNorms.size === 0) return [...mappedBlocks];

  const strippedFromO = new Set<string>();

  if (oBlock.structuredAxis) {
    const nextGroups = oBlock.structuredAxis.groups.map((g) => {
      const overlapping = g.meshDescriptors.filter((d) => pMeshNorms.has(d.trim().toLowerCase()));
      if (overlapping.length === 0) return g;

      const overlappingSet = new Set(overlapping.map((d) => d.trim().toLowerCase()));
      const specificFreeTerms = g.freeTermsEn.filter(
        (t) => !overlappingSet.has(t.trim().toLowerCase())
      );
      const hasSpecificTerms = specificFreeTerms.length > 0 || g.scrTerms.length > 0;
      if (!hasSpecificTerms) return g;

      for (const norm of overlappingSet) strippedFromO.add(norm);
      const nextMesh = g.meshDescriptors.filter((d) => !overlappingSet.has(d.trim().toLowerCase()));
      const nextState: 'mesh' | 'supplementary_concept' | 'free_text' =
        nextMesh.length > 0
          ? 'mesh'
          : g.scrTerms.length > 0
            ? 'supplementary_concept'
            : 'free_text';

      return {
        ...g,
        meshDescriptors: nextMesh,
        freeTermsEn: specificFreeTerms,
        resolutionState: nextState
      };
    });

    if (strippedFromO.size === 0) return [...mappedBlocks];

    const retainedOMeshNorms = new Set<string>();
    for (const g of nextGroups) {
      for (const d of g.meshDescriptors) retainedOMeshNorms.add(d.trim().toLowerCase());
    }
    const nextDescriptors = oBlock.descriptors.filter((d) => {
      const norm = d.descriptor.trim().toLowerCase();
      return !strippedFromO.has(norm) || retainedOMeshNorms.has(norm);
    });
    const nextEntryTerms = oBlock.entryTerms.filter(
      (t) => !strippedFromO.has(t.trim().toLowerCase()) || retainedOMeshNorms.has(t.trim().toLowerCase())
    );

    return mappedBlocks.map((block) =>
      block.picoType === 'O'
        ? {
            ...block,
            descriptors: nextDescriptors,
            entryTerms: nextEntryTerms,
            structuredAxis: {
              ...block.structuredAxis!,
              groups: nextGroups
            }
          }
        : block
    );
  }

  // Fallback legacy sans structuredAxis
  const overlappingLegacy = oBlock.descriptors.filter(
    (d) =>
      d.meshId &&
      !d.meshId.startsWith('Concept-') &&
      d.meshId !== 'Custom' &&
      pMeshNorms.has(d.descriptor.trim().toLowerCase())
  );
  if (overlappingLegacy.length === 0) return [...mappedBlocks];

  const overlappingSet = new Set(overlappingLegacy.map((d) => d.descriptor.trim().toLowerCase()));
  const specificEntries = oBlock.entryTerms.filter(
    (t) => !overlappingSet.has(t.trim().toLowerCase())
  );
  if (specificEntries.length === 0) return [...mappedBlocks];

  const nextDescriptors = oBlock.descriptors.filter(
    (d) => !overlappingSet.has(d.descriptor.trim().toLowerCase())
  );

  return mappedBlocks.map((block) =>
    block.picoType === 'O'
      ? {
          ...block,
          descriptors: nextDescriptors,
          entryTerms: specificEntries
        }
      : block
  );
}

/**
 * Prépare et normalise le payload `AxisCompilationInputRust` destiné au moteur algébrique déterministe.
 */
export function buildAxisCompilationPayload(
  block: MappedBlock,
  settings: PipelineSettings
): AxisCompilationInputRust {
  const inferred = inferDeterministicAxisQualification(block.picoType, block.originalText || block.descriptor);
  const isNotBlock = block.picoType === 'NOT';
  const isSpecific = settings.strategy === 'specific' && !isNotBlock;

  const isRealMesh = Boolean(
    block.meshId && !block.meshId.startsWith('Concept-') && block.meshId !== 'Custom'
  );

  const rawDescriptors: MeshDescriptorItem[] =
    block.descriptors && block.descriptors.length > 0
      ? block.descriptors.filter((d) =>
          Boolean(d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom')
        )
      : isRealMesh
        ? [
            {
              descriptor: block.descriptor,
              meshId: block.meshId,
              noExp: false,
              isMajor: false,
              allowedSubheadings: block.allowedSubheadings,
              isPharmacologicalSubstance: block.isPharmacologicalSubstance
            }
          ]
        : [];

  const descriptorNodes: MeshDescriptorNodeRust[] = rawDescriptors.map((d) => ({
    descriptor: d.descriptor,
    meshId: d.meshId,
    allowedSubheadings: d.allowedSubheadings ?? block.allowedSubheadings,
    selectedSubheadings: isNotBlock
      ? []
      : [...(d.qualifiers ?? []), ...(block.selectedQualifiers ?? [])],
    ...(d.excludedQualifiers && d.excludedQualifiers.length > 0
      ? { excludedQualifiers: [...d.excludedQualifiers] }
      : {}),
    treeNumbers: d.treeNumbers ?? [],
    isPharmacologicalSubstance: Boolean(d.isPharmacologicalSubstance ?? block.isPharmacologicalSubstance),
    noExp: Boolean(d.noExp || settings.noExplode),
    isMajor: Boolean(d.isMajor || isSpecific)
  }));

  const hasPharmaClass = descriptorNodes.some(
    (d) =>
      (d.treeNumbers ?? []).some((tn) => tn.trim().toUpperCase().startsWith('D27')) ||
      /\b(?:agents|drugs|inhibitors|antagonists|agonists|blockers|stimulants|depressants|therapeutics|preparations|compounds|derivatives|hormones|antibiotics|analgesics|anesthetics|vaccines|receptors|enzymes|analogues|analogs)\b/i.test(
        d.descriptor
      ) ||
      (!d.isPharmacologicalSubstance && descriptorNodes.some((other) => other.isPharmacologicalSubstance))
  );

  const allDescriptorsArePharma =
    !hasPharmaClass &&
    descriptorNodes.length > 1 &&
    descriptorNodes.every((d) => d.isPharmacologicalSubstance);

  const baseRole = normalizeToRustAxisRole(
    block.picoType,
    block.axisRole ?? (allDescriptorsArePharma ? 'drug_inn_list' : inferred.axisRole)
  );
  const resolvedAxisRole: PicoAxisRoleRust =
    hasPharmaClass && baseRole === 'drug_inn_list' ? 'therapeutic_class' : baseRole;

  const impliedSubheadings = isNotBlock
    ? []
    : Array.from(
        new Set([
          ...(block.impliedSubheadings ?? []),
          ...inferred.impliedSubheadings
        ])
      );

  const rawClinicalTokens = (block.originalText || '')
    .split(/[,;]|\s+(?:ou|or|et|and)\s+/i)
    .map((t) => t.replace(/[()]/g, '').trim())
    .filter((t) => t.length >= 4);

  return {
    axisRole: resolvedAxisRole,
    impliedSubheadings,
    descriptors: descriptorNodes,
    entryTerms: block.entryTerms || [],
    ...(block.expandedInnTerms && block.expandedInnTerms.length > 0
      ? { expandedInnTerms: [...block.expandedInnTerms] }
      : {}),
    rawClinicalTokens,
    customTruncations: settings.useTruncation !== false ? (block.truncationTerms || []) : [],
    disableTruncation: settings.useTruncation === false
  };
}

function buildDescriptorNodeMetadataMap(
  block: MappedBlock
): ReadonlyMap<string, MeshDescriptorNodeRust> {
  const map = new Map<string, MeshDescriptorNodeRust>();
  const toNode = (item: MeshDescriptorItem): MeshDescriptorNodeRust => ({
    descriptor: item.descriptor,
    meshId: item.meshId,
    allowedSubheadings: item.allowedSubheadings,
    selectedSubheadings: item.qualifiers,
    ...(item.excludedQualifiers && item.excludedQualifiers.length > 0
      ? { excludedQualifiers: [...item.excludedQualifiers] }
      : {}),
    treeNumbers: item.treeNumbers,
    isPharmacologicalSubstance: item.isPharmacologicalSubstance,
    noExp: item.noExp,
    isMajor: item.isMajor
  });

  if (block.descriptorMetadata) {
    const rawEntries: Iterable<readonly [string, MeshDescriptorItem]> =
      block.descriptorMetadata instanceof Map
        ? block.descriptorMetadata.entries()
        : Object.entries(block.descriptorMetadata as Readonly<Record<string, MeshDescriptorItem>>);
    for (const [key, item] of rawEntries) {
      if (item && typeof item === 'object') {
        map.set(key, toNode(item));
      }
    }
  }

  for (const item of block.descriptors || []) {
    if (!item.meshId || item.meshId.startsWith('Concept-') || item.meshId === 'Custom') {
      continue;
    }
    const existing = map.get(item.descriptor);
    map.set(item.descriptor, {
      ...(existing ?? toNode(item)),
      noExp: Boolean(item.noExp),
      isMajor: Boolean(item.isMajor),
      selectedSubheadings: item.qualifiers ?? existing?.selectedSubheadings,
      ...(item.excludedQualifiers !== undefined
        ? { excludedQualifiers: [...item.excludedQualifiers] }
        : existing?.excludedQualifiers
          ? { excludedQualifiers: [...existing.excludedQualifiers] }
          : {})
    });
  }

  return map;
}

/**
 * GÉNÉRATEUR D'ÉQUATIONS BOOLÉENNES MÉDICALES DE HAUT NIVEAU (PRISMA-S / PRESS)
 * Délègue la compilation algébrique de chaque axe PICO au moteur pur `compileAxisBlockRust` :
 * - Filtre d'arité lexicale `[tw]` sur les listes de substances pharmacologiques (`drug_inn_list`)
 * - Loi d'absorption des sous-descripteurs (`"Descriptor/subheading"[Mesh]`)
 * - Dominance dérivationnelle des troncatures (`parkinsonis*`, `parkinsonian*` $\succ$ `parkinson*`)
 * - Subsomption préfixielle booléenne ($A \lor (A \land B) \equiv A$)
 */
export function buildQuerySyntax(mappedBlocks: MappedBlock[], settings: PipelineSettings) {
  const mode = settings.strategy || 'balanced';
  const useTrunc = settings.useTruncation !== false;
  const activeBlocksOnly = mappedBlocks.filter((b) => isMappedBlockActive(b));
  const sanitizedBlocks = deduplicatePopulationOutcomeMeshOverlap(
    deduplicateInterventionComparatorCollisions(activeBlocksOnly)
  );

  const pubmedPositiveParts: string[] = [];
  const corePositiveParts: string[] = [];
  const pubmedNotParts: string[] = [];

  const embasePositiveParts: string[] = [];
  const embaseNotParts: string[] = [];

  const cochranePositiveParts: string[] = [];
  const cochraneNotParts: string[] = [];
  const compiledInventory: CompiledAxisInventory[] = [];

  sanitizedBlocks.forEach((block) => {
    const inferred = inferDeterministicAxisQualification(
      block.picoType,
      block.originalText || block.descriptor
    );
    const effectiveRole = block.axisRole ?? (inferred.axisRole as PicoAxisRoleRust);
    if (
      effectiveRole === ('passive_comparator' as PicoAxisRoleRust) ||
      effectiveRole === ('demographic_unrestricted' as PicoAxisRoleRust)
    ) {
      return;
    }

    const isNotBlock = block.picoType === 'NOT';
    let compiled: CompiledAxisOutputRust;

    if (block.structuredAxis) {
      const impliedSubheadings = isNotBlock
        ? []
        : Array.from(new Set([...(block.impliedSubheadings ?? []), ...inferred.impliedSubheadings]));
      const selectedQualifiers = isNotBlock ? [] : [...(block.selectedQualifiers ?? [])];
      compiled = compileStructuredAxisRust(block.structuredAxis, {
        strategy: mode,
        useTruncation: useTrunc,
        noExplode: settings.noExplode,
        descriptorMetadata: buildDescriptorNodeMetadataMap(block),
        impliedSubheadings,
        selectedQualifiers
      });

      if (!compiled.pubmedClause) {
        return;
      }
    } else {
      const payload = buildAxisCompilationPayload(block, settings);
      compiled = compileAxisBlockRust(payload);
    }

    compiledInventory.push({
      axis: block.picoType,
      meshTermsEmitted: compiled.meshTermsEmitted,
      scrTermsEmitted: compiled.scrTermsEmitted,
      twTermsEmitted: compiled.twTermsEmitted,
      truncationsEmitted: compiled.truncationsEmitted,
      tiabTermsEmitted: compiled.tiabTermsEmitted,
      ...(compiled.prunedBySubsumption.length > 0
        ? { prunedBySubsumption: compiled.prunedBySubsumption }
        : {})
    });

    let pubmedBlock = compiled.pubmedClause;
    let embaseBlock = compiled.embaseClause;
    let cochraneBlock = compiled.centralClause;

    // Fallback si Concept-Libre (aucun descripteur NLM Dxxxxxx valide et non-médicament)
    if (!pubmedBlock && !block.structuredAxis) {
      const textTag = mode === 'specific' && !isNotBlock ? '[Ti]' : '[TiAb]';
      const secondaryFieldTag = mode === 'specific' && !isNotBlock ? ':ti' : ':ti,ab,kw';
      const rawTerms = block.entryTerms && block.entryTerms.length > 0 ? block.entryTerms : [block.descriptor];
      const safeDescriptorFallback = block.descriptor
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/["“”«»[\],]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const validTerms = Array.from(new Set([block.descriptor.toLowerCase(), ...rawTerms.map((t) => t.toLowerCase())]))
        .map((t) => t.replace(/\[[^\]]*\]/g, ' ').replace(/["“”«»[\]]/g, '').replace(/\s+/g, ' ').trim())
        .filter((t) => Boolean(t) && !t.includes(','));
      const termStrings = validTerms.slice(0, 60).map((term) => `"${term}"${textTag}`);
      const cleanTruncs = useTrunc
        ? (block.truncationTerms || [])
            .slice(0, 4)
            .map((t) =>
              t
                .replace(/\[[^\]]*\]/g, '')
                .replace(/["“”«»[\]*]/g, '')
                .trim()
            )
            .filter((stem) => /^[a-z]{5,}$/i.test(stem))
        : [];
      const truncStrings = cleanTruncs.map((t) => `${t}*${textTag}`);

      const combined = [...termStrings, ...truncStrings];
      pubmedBlock =
        combined.length > 1
          ? `(${combined.join(' OR ')})`
          : combined[0] || `"${safeDescriptorFallback}"[TiAb]`;

      const embaseValidTerms = Array.from(
        new Set(validTerms.slice(0, 60).map((t) => sanitizeEmbaseLiteralRust(t)).filter(Boolean))
      );
      const embaseLexParts = [
        ...embaseValidTerms.map((t) => `${quoteEmbaseLiteralRust(t)}${secondaryFieldTag}`),
        ...cleanTruncs.map((t) => `${t}*${secondaryFieldTag}`)
      ];
      embaseBlock =
        embaseLexParts.length > 1
          ? `(${embaseLexParts.join(' OR ')})`
          : embaseLexParts[0] ||
            `${quoteEmbaseLiteralRust(sanitizeEmbaseLiteralRust(safeDescriptorFallback))}${secondaryFieldTag}`;

      const cochraneLex = [
        ...validTerms.slice(0, 60).map((t) => `"${t}"`),
        ...cleanTruncs.map((t) => `${t}*`)
      ];
      cochraneBlock =
        cochraneLex.length > 1
          ? `(${cochraneLex.join(' OR ')})${secondaryFieldTag}`
          : `${cochraneLex[0] || `"${safeDescriptorFallback}"`}${secondaryFieldTag}`;
    }

    if (isNotBlock) {
      pubmedNotParts.push(pubmedBlock);
      embaseNotParts.push(embaseBlock);
      cochraneNotParts.push(cochraneBlock);
    } else {
      pubmedPositiveParts.push(pubmedBlock);
      if (block.picoType !== 'C') {
        corePositiveParts.push(pubmedBlock);
      }
      embasePositiveParts.push(embaseBlock);
      cochranePositiveParts.push(cochraneBlock);
    }
  });

  const pubmedFilterElements: string[] = [];
  const embaseFilterElements: string[] = [];
  const cochraneFilterElements: string[] = [];
  let pubmedAnimalExclusion = '';
  let embaseAnimalExclusion = '';
  let cochraneAnimalExclusion = '';

  const dateBounds = resolveEffectiveDateBounds(settings.dateRange, settings.filters);

  if (settings.filters && settings.filters.length > 0) {
    const pubmedStudyTypes: string[] = [];
    const embaseStudyTypes: string[] = [];

    settings.filters.forEach((f) => {
      if (f === 'rct') {
        pubmedStudyTypes.push(`"Randomized Controlled Trial"[pt]`);
        embaseStudyTypes.push(`'randomized controlled trial'/exp`);
      } else if (f === 'systematic') {
        pubmedStudyTypes.push(`("Systematic Review"[pt] OR "Meta-Analysis"[pt])`);
        embaseStudyTypes.push(`('systematic review'/exp OR 'meta analysis'/exp)`);
      } else if (f === 'humans') {
        pubmedFilterElements.push(`"Humans"[mh]`);
        embaseFilterElements.push(`'human'/exp`);
        // P0-7 (Cochrane Handbook) : ne jamais imposer AND [mh "Humans"] sur CENTRAL
        // afin de ne pas exclure les essais ClinicalTrials.gov / ICTRP / Embase / In-Process non indexés MeSH.
        cochraneAnimalExclusion = `NOT ([mh "Animals"] NOT [mh "Humans"])`;
      } else if (f === 'humans_cochrane') {
        pubmedAnimalExclusion = `NOT ("Animals"[Mesh] NOT "Humans"[Mesh])`;
        embaseAnimalExclusion = `NOT (('animal'/exp OR 'nonhuman'/exp) NOT 'human'/exp)`;
        cochraneAnimalExclusion = `NOT ([mh "Animals"] NOT [mh "Humans"])`;
      } else if (f === 'last5') {
        if (!dateBounds.enabled || dateBounds.isLast5Years) {
          pubmedFilterElements.push(`"last 5 years"[dp]`);
          if (dateBounds.embaseStart && dateBounds.embaseEnd) {
            embaseFilterElements.push(`[${dateBounds.embaseStart} to ${dateBounds.embaseEnd}]/pd`);
          }
        }
      }
    });

    if (pubmedStudyTypes.length > 0) {
      pubmedFilterElements.push(
        pubmedStudyTypes.length > 1 ? `(${pubmedStudyTypes.join(' OR ')})` : pubmedStudyTypes[0]
      );
    }
    if (embaseStudyTypes.length > 0) {
      embaseFilterElements.push(
        embaseStudyTypes.length > 1 ? `(${embaseStudyTypes.join(' OR ')})` : embaseStudyTypes[0]
      );
    }
  }

  if (dateBounds.enabled && !dateBounds.isLast5Years && dateBounds.pubmedStart && dateBounds.pubmedEnd) {
    pubmedFilterElements.push(`("${dateBounds.pubmedStart}"[dp] : "${dateBounds.pubmedEnd}"[dp])`);
    if (dateBounds.embaseStart && dateBounds.embaseEnd) {
      embaseFilterElements.push(`[${dateBounds.embaseStart} to ${dateBounds.embaseEnd}]/pd`);
    }
  }

  const pubmedFilterBlock =
    pubmedFilterElements.length > 1
      ? `(${pubmedFilterElements.join(' AND ')})`
      : pubmedFilterElements[0] || '';

  const assembleBooleanQuery = (
    positiveParts: readonly string[],
    filterTail: readonly string[],
    notParts: readonly string[],
    animalExclusion: string,
    singleLine = false
  ): string => {
    if (positiveParts.length === 0) {
      return '';
    }
    const andSep = singleLine ? ' AND ' : '\nAND\n';
    const notSep = singleLine ? ' NOT ' : '\nNOT\n';
    const tailSep = singleLine ? ' ' : '\n';
    const positives = [...positiveParts, ...filterTail];
    const hasAnyNot = notParts.length > 0 || Boolean(animalExclusion);
    let assembled =
      positives.length > 1 && hasAnyNot
        ? `(${positives.join(andSep)})`
        : positives.join(andSep);

    if (notParts.length > 0 && assembled.trim().length > 0) {
      const notClause =
        notParts.length > 1 ? `${notSep}(${notParts.join(' OR ')})` : `${notSep}${notParts[0]}`;
      assembled += notClause;
    }
    if (animalExclusion && assembled.trim().length > 0) {
      if (notParts.length > 0) {
        assembled = `(${assembled})`;
      }
      assembled += `${tailSep}${animalExclusion}`;
    }
    return singleLine
      ? assembled.replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
      : assembled;
  };

  const fullPubMed = assembleBooleanQuery(
    pubmedPositiveParts,
    pubmedFilterBlock ? [pubmedFilterBlock] : [],
    pubmedNotParts,
    pubmedAnimalExclusion
  );
  const corePubMedBase = corePositiveParts.length > 0 ? corePositiveParts : pubmedPositiveParts;
  const corePubMed = assembleBooleanQuery(
    corePubMedBase,
    pubmedFilterBlock ? [pubmedFilterBlock] : [],
    pubmedNotParts,
    pubmedAnimalExclusion
  );

  // Exclusion optionnelle des résumés de congrès Embase (`NOT 'conference abstract'/it`)
  if (settings.excludeEmbaseConferenceAbstracts) {
    embaseNotParts.push(`'conference abstract'/it`);
  }

  // Assemblage Embase.com : regrouper les blocs positifs (AND) entre parenthèses avant tout NOT final
  const fullEmbase = assembleBooleanQuery(
    embasePositiveParts,
    embaseFilterElements,
    embaseNotParts,
    embaseAnimalExclusion
  );

  // Assemblage Cochrane CENTRAL : mono-ligne stricte (zéro '\n') requise par Cochrane Search Manager avec ':ti,ab,kw'
  const fullCochrane = assembleBooleanQuery(
    cochranePositiveParts,
    cochraneFilterElements,
    cochraneNotParts,
    cochraneAnimalExclusion,
    true
  );

  return {
    pubmedQuery: fullPubMed,
    corePubMedQuery: corePubMed,
    embaseQuery: fullEmbase,
    cochraneQuery: fullCochrane,
    compiledInventory
  };
}

/**
 * Recompile localement et de manière purement synchrone (zéro appel réseau) les équations multi-bases
 * après une édition de bloc (ajout/retrait de synonyme, bascule :NoExp / [Majr], tiroir DCI).
 */
export function recompileBlockMutation(
  blocks: readonly MappedBlock[],
  settings?: PipelineSettings
): {
  readonly mappedBlocks: MappedBlock[];
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly compiledInventory: CompiledAxisInventory[];
} {
  const mutableBlocks = [...blocks];
  const effectiveSettings = buildEffectivePipelineSettings(settings);
  const rebuilt = buildQuerySyntax(mutableBlocks, effectiveSettings);
  return {
    mappedBlocks: mutableBlocks,
    pubmedQuery: rebuilt.pubmedQuery,
    embaseQuery: rebuilt.embaseQuery,
    cochraneQuery: rebuilt.cochraneQuery,
    compiledInventory: rebuilt.compiledInventory
  };
}

/**
 * Applique une mutation locale d'équation/blocs sur `resultData` :
 * - met à jour `pubmedQuery` et les requêtes secondaires immédiatement,
 * - invalide immédiatement les PMID/articles périmés (`liveResult.idList = []`, `articles = []`,
 *   `stratifiedSample = undefined`) ET réinitialise `lastCountedPubMedQuery: undefined` dès que
 *   `pubmedQuery` diverge de la dernière requête comptée, afin qu'un aller-retour `Q1 -> Q2 -> Q1`
 *   ne réutilise jamais une clé de cache privée de son échantillon de titres.
 */
export function applyLocalQueryUpdateToResult(
  prev: PipelineExecutionResult,
  payload: LocalQuerySyncPayload
): { readonly nextResult: PipelineExecutionResult; readonly pubmedChanged: boolean } {
  const prevPubmed = (prev.pubmedQuery || '').trim();
  const nextPubmed = payload.pubmedQuery.trim();
  const pubmedChanged = prevPubmed !== nextPubmed;
  const isStaleVsCounted = nextPubmed !== (prev.lastCountedPubMedQuery || '').trim();
  const shouldInvalidateLiveResult = Boolean(prev.liveResult && (pubmedChanged || isStaleVsCounted));

  const nextStructuredAxes = payload.mappedBlocks
    .map((b) => b.structuredAxis)
    .filter((axis): axis is StructuredAxis => Boolean(axis));

  const nextLiveResult = shouldInvalidateLiveResult
    ? {
        ...prev.liveResult,
        idList: [],
        articles: [],
        stratifiedSample: undefined
      }
    : prev.liveResult;

  const nextResult: PipelineExecutionResult = {
    ...prev,
    mappedBlocks: payload.mappedBlocks,
    structuredAxes: nextStructuredAxes.length > 0 ? nextStructuredAxes : prev.structuredAxes,
    compiledInventory: payload.compiledInventory ?? prev.compiledInventory,
    pubmedQuery: payload.pubmedQuery,
    lastCountedPubMedQuery: shouldInvalidateLiveResult ? undefined : prev.lastCountedPubMedQuery,
    embaseQuery: payload.embaseQuery,
    cochraneQuery: payload.cochraneQuery,
    liveResult: nextLiveResult
  };

  return { nextResult, pubmedChanged };
}
