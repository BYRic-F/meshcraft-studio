import type {
  SuggestedDeactivatableAxis,
  SuggestedRemovableConcept,
  MeshDescriptorItem
} from '../rustEngineService';
import {
  getNormalizedInnExpansionsByClass,
  summarizeInnExpansionsByClass,
  type InnClassExpansionEntry
} from '../../types/structuredQuery';
import { reconcileGroupFreeTermsWithPharmaClasses } from '../queryPatchEngine';
import {
  lookupPharmaClassesForBlock,
  lookupPharmaClassesForDescriptors,
  shouldOfferPharmaExpansionForClass,
  type PharmaClassLookupResult
} from '../pharmaExpansionService';
import {
  isComparatorDeactivationRecommendationText,
  isOutcomeDeactivationRecommendationText
} from '../localAiService';
import { isMappedBlockActive, type MappedBlock } from './shared';
import { removeDescriptorOrGroupFromBlock } from './blockMutations';

/**
 * Détermine de façon déterministe si le raccourci « Désactiver l'axe O pour tester »
 * doit être affiché dans l'encart ambre « Décision méthodologique requise ».
 */
export function canShowDeactivateOutcomeEditorialShortcut(params: {
  readonly blocks: readonly MappedBlock[];
  readonly editorialDecisionTexts: readonly string[];
  readonly suggestedAxesToTest?: readonly SuggestedDeactivatableAxis[];
}): boolean {
  const oBlock = params.blocks.find((b) => b.picoType === 'O');
  if (!oBlock || !isMappedBlockActive(oBlock)) {
    return false;
  }
  const activePositiveCount = params.blocks.filter(
    (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
  ).length;
  if (activePositiveCount <= 1) {
    return false;
  }
  if (params.suggestedAxesToTest !== undefined) {
    return params.suggestedAxesToTest.includes('O');
  }
  return params.editorialDecisionTexts.some((txt) => isOutcomeDeactivationRecommendationText(txt));
}

/**
 * Détermine de façon déterministe si le raccourci « Désactiver l'axe C pour tester »
 * doit être affiché dans l'encart ambre « Décision méthodologique requise ».
 */
export function canShowDeactivateComparatorEditorialShortcut(params: {
  readonly blocks: readonly MappedBlock[];
  readonly editorialDecisionTexts: readonly string[];
  readonly suggestedAxesToTest?: readonly SuggestedDeactivatableAxis[];
}): boolean {
  const cBlock = params.blocks.find((b) => b.picoType === 'C');
  if (!cBlock || !isMappedBlockActive(cBlock)) {
    return false;
  }
  const activePositiveCount = params.blocks.filter(
    (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
  ).length;
  if (activePositiveCount <= 1) {
    return false;
  }
  if (params.suggestedAxesToTest !== undefined) {
    return params.suggestedAxesToTest.includes('C');
  }
  return params.editorialDecisionTexts.some((txt) =>
    isComparatorDeactivationRecommendationText(txt)
  );
}

export const GENERIC_PLACEHOLDER_MESH_IDS = new Set<string>([
  'D004364', // Pharmaceutical Preparations
  'D011307', // Prescription Drugs
  'D009585' // Nonprescription Drugs
]);

/**
 * Retourne les identifiants MeSH des descripteurs génériques de remplissage présents sur un bloc
 * (ex. `D004364` *Pharmaceutical Preparations*, `D011307` *Prescription Drugs*, `D009585` *Nonprescription Drugs*)
 * éligibles au remplacement lors de l'ajout d'une classe BDPM/ATC.
 */
export function getGenericPlaceholderDescriptorIds(block: MappedBlock): string[] {
  const out: string[] = [];
  for (const desc of block.descriptors || []) {
    const normId = (desc.meshId || '').trim().toUpperCase();
    if (GENERIC_PLACEHOLDER_MESH_IDS.has(normId) && !out.includes(normId)) {
      out.push(normId);
    }
  }
  return out;
}

const LIKELY_PHARMA_AXIS_TEXT_RE =
  /\b(?:m[ée]dicaments?|pharmacoth[ée]rap\w*|pharmacolog\w*|chimioth[ée]rap\w*|antibioth[ée]rap\w*|antihypertens\w*|antipsychot\w*|antid[ée]press\w*|anticoagul\w*|antiagr[ée]g\w*|antalg\w*|analg[ée]s\w*|statin\w*|cortico[ïi]d\w*|inhibiteurs?|antagonistes?|agonistes?|bloqueurs?|drugs?|medications?|pharmaceuticals?|pharmacotherapy|chemotherapy|antibiotics?)\b/i;

const EDITORIAL_PHARMA_MENTION_RE =
  /\b(?:classes?\s+th[ée]rapeutiques?|classes?\s+m[ée]dicamenteuses?|dci|substances?\s+actives?|mol[ée]cules?|m[ée]dicaments?|drug\s+class(?:es)?|therapeutic\s+class(?:es)?|inn|pharmacolog\w*)\b/i;

/**
 * Détermine si un bloc (généralement l'axe `I`) porte un signal pharmacologique réel
 * (Tree Number NLM `D*`, rôle/kind médicamenteux ou signal lexical pharmacologique explicite),
 * afin de ne pas traiter une chirurgie, psychothérapie, rééducation ou imagerie comme un axe médicament.
 */
export function isLikelyPharmaAxisBlock(block: MappedBlock | undefined): boolean {
  if (!block) return false;
  if (getGenericPlaceholderDescriptorIds(block).length > 0) {
    return true;
  }

  // Priorité absolue aux Tree Numbers officiels NLM : si tous les descripteurs MeSH résolus
  // du bloc possèdent des Tree Numbers non vides et qu'AUCUN n'appartient à la branche D
  // (Chemicals and Drugs), le bloc est non pharmacologique (ex. E01 Ultrasonography, E04 chirurgie,
  // F04 psychothérapie), indépendamment du `kind` LLM ou de la regex textuelle.
  const resolvedMeshDescriptors = (block.descriptors || []).filter(
    (d) => Boolean(d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom')
  );
  if (
    resolvedMeshDescriptors.length > 0 &&
    resolvedMeshDescriptors.every((d) => (d.treeNumbers?.length ?? 0) > 0)
  ) {
    const hasBranchD = resolvedMeshDescriptors.some((d) =>
      (d.treeNumbers ?? []).some((tn) => /^D\d/i.test(tn.trim()))
    );
    return hasBranchD;
  }

  if (block.isPharmacologicalSubstance) return true;
  if (block.axisRole === 'therapeutic_class' || block.axisRole === 'drug_inn_list') {
    return true;
  }
  if (
    (block.descriptors || []).some((d) =>
      (d.treeNumbers ?? []).some((tn) => /^D\d/i.test(tn.trim()))
    )
  ) {
    return true;
  }
  if (
    block.structuredAxis?.groups.some(
      (g) => !g.excludedByCochraneDefault && (g.kind === 'drug_class' || g.kind === 'drug_inn')
    )
  ) {
    return true;
  }
  const textSample = `${block.originalText || ''} ${block.descriptor || ''}`.trim();
  return textSample.length > 0 && LIKELY_PHARMA_AXIS_TEXT_RE.test(textSample);
}

/**
 * Détermine si le raccourci `+ Ajouter une classe thérapeutique (BDPM/ATC)` doit être affiché
 * dans l'encart ambre « Décision méthodologique requise ».
 * Ne se déclenche JAMAIS uniquement parce que `pharmaMatches.length === 0` (évite tout faux positif
 * sur les questions chirurgicales, psychothérapeutiques, rééducatives ou diagnostiques).
 */
export function shouldShowAddPharmaClassShortcut(params: {
  readonly activeIBlock?: MappedBlock;
  readonly verifiedPharmaHintsCount?: number;
  readonly excludedSuperclassesCount?: number;
  readonly pharmaMatchesCount?: number;
  readonly editorialDecisionTexts?: readonly string[];
}): boolean {
  const { activeIBlock } = params;
  if (!activeIBlock || !isMappedBlockActive(activeIBlock)) {
    return false;
  }
  if ((params.verifiedPharmaHintsCount ?? 0) > 0) {
    return true;
  }
  if ((params.excludedSuperclassesCount ?? 0) > 0) {
    return true;
  }
  if (getGenericPlaceholderDescriptorIds(activeIBlock).length > 0) {
    return true;
  }
  if (
    (params.pharmaMatchesCount ?? 0) > 0 &&
    (params.editorialDecisionTexts ?? []).some((txt) => EDITORIAL_PHARMA_MENTION_RE.test(txt))
  ) {
    return true;
  }
  return isLikelyPharmaAxisBlock(activeIBlock);
}

export interface VerifiedRemovableConceptSuggestion {
  readonly axis: MappedBlock['picoType'];
  readonly blockIdx: number;
  readonly descriptor: string;
  readonly meshId: string;
  readonly descriptorItem: MeshDescriptorItem;
}

function foldRemovableConceptLabel(raw: string): string {
  return (raw || '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/["'«»`]/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Vérifie de manière strictement déterministe les suggestions de concepts retirables
 * (`suggestedRemovableConcepts`) contre les `editableBlocks` actifs :
 * - vérifie que l'axe cible existe et est actif ;
 * - matche un descripteur ou groupe réellement présent sur cet axe (par `descriptor`, `meshId` ou libellé de groupe FR/EN) ;
 * - applique le garde-fou F2 (`removeDescriptorOrGroupFromBlock(...).removed === true`, protégeant `last_emittable_term`).
 */
export function resolveVerifiedRemovableConcepts(
  blocks: readonly MappedBlock[],
  suggestions: readonly SuggestedRemovableConcept[] | undefined,
  maxResults = 3
): VerifiedRemovableConceptSuggestion[] {
  if (!suggestions || suggestions.length === 0 || maxResults <= 0) {
    return [];
  }

  const verified: VerifiedRemovableConceptSuggestion[] = [];
  const seenKeys = new Set<string>();

  for (const suggestion of suggestions) {
    if (verified.length >= maxResults) break;
    const normTarget = foldRemovableConceptLabel(suggestion.targetLabel);
    if (normTarget.length < 2) continue;

    const blockIdx = blocks.findIndex(
      (b) => b.picoType === suggestion.axis && isMappedBlockActive(b)
    );
    if (blockIdx < 0) continue;

    const block = blocks[blockIdx];
    let matchedDesc: MeshDescriptorItem | undefined = (block.descriptors || []).find(
      (d) =>
        foldRemovableConceptLabel(d.descriptor) === normTarget ||
        foldRemovableConceptLabel(d.meshId) === normTarget
    );

    if (!matchedDesc && block.structuredAxis) {
      const matchedGroup = block.structuredAxis.groups.find(
        (g) =>
          !g.excludedByCochraneDefault &&
          (foldRemovableConceptLabel(g.conceptEn) === normTarget ||
            foldRemovableConceptLabel(g.labelFr || '') === normTarget ||
            g.meshDescriptors.some((md) => foldRemovableConceptLabel(md) === normTarget))
      );
      if (matchedGroup) {
        const candidateNames = [
          ...matchedGroup.meshDescriptors,
          matchedGroup.conceptEn
        ].map(foldRemovableConceptLabel);
        matchedDesc = (block.descriptors || []).find((d) =>
          candidateNames.includes(foldRemovableConceptLabel(d.descriptor))
        );
      }
    }

    if (!matchedDesc) continue;

    const removalCheck = removeDescriptorOrGroupFromBlock(
      block,
      matchedDesc.meshId || matchedDesc.descriptor
    );
    if (!removalCheck.removed) {
      continue;
    }

    const dedupKey = `${suggestion.axis}:${(matchedDesc.meshId || matchedDesc.descriptor).toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    verified.push({
      axis: suggestion.axis,
      blockIdx,
      descriptor: matchedDesc.descriptor,
      meshId: matchedDesc.meshId,
      descriptorItem: matchedDesc
    });
  }

  return verified;
}

/**
 * Construit la table multi-classes `groupId -> readonly PharmaClassLookupResult[]` pour les groupes
 * `drug_class` des axes `I`/`C` (permet à un même groupe `AOD` de porter `ATC4:B01AE` ET `ATC4:B01AF`).
 */
export async function resolveAllPharmaClassesByGroupIdFromBlocks(
  blocks: readonly MappedBlock[],
  approach?: 'pico' | 'peco'
): Promise<ReadonlyMap<string, readonly PharmaClassLookupResult[]>> {
  const map = new Map<string, PharmaClassLookupResult[]>();
  const appendClass = (groupId: string, cls: PharmaClassLookupResult) => {
    const normUi = cls.meshUi.trim().toUpperCase();
    const list = map.get(groupId) ?? [];
    if (!list.some((item) => item.meshUi.trim().toUpperCase() === normUi)) {
      list.push(cls);
      map.set(groupId, list);
    }
  };

  for (const block of blocks) {
    if (!isMappedBlockActive(block)) continue;
    if (block.picoType !== 'I' && block.picoType !== 'C') continue;
    const axis = block.structuredAxis;
    if (!axis || axis.groups.length === 0) continue;
    const activeDrugClassGroups = axis.groups.filter(
      (g) => !g.excludedByCochraneDefault && g.kind === 'drug_class'
    );
    if (activeDrugClassGroups.length === 0 && !axis.groups.some((g) => g.kind === 'drug_class')) {
      continue;
    }

    // Résout à la fois les descripteurs MeSH Dxxxxxx et les clés secondaires ATC4 (ex. B01AA / B01AE / B01AF
    // après retrait de D000925 par collision I ∩ C)
    const rawMatches = await lookupPharmaClassesForBlock(block, {
      approach,
      axisText: block.originalText || block.descriptor
    });
    if (rawMatches.length === 0) {
      // Filet de sécurité : tenter un lookup direct sur les descripteurs si présent
      const descMatches = await lookupPharmaClassesForDescriptors(block.descriptors || []);
      if (descMatches.length === 0) continue;
    }

    for (const cls of rawMatches) {
      const normUi = cls.meshUi.trim().toUpperCase();
      const matchingDesc = (block.descriptors || []).find(
        (d) => d.meshId.trim().toUpperCase() === normUi
      );
      const qualifiers = [
        ...(matchingDesc?.qualifiers ?? []),
        ...(block.selectedQualifiers ?? [])
      ];
      if (
        !shouldOfferPharmaExpansionForClass(cls, {
          approach,
          axisText: block.originalText || block.descriptor,
          descriptorQualifiers: qualifiers
        })
      ) {
        continue;
      }

      const matchingDescNames = new Set(
        (block.descriptors || [])
          .filter((d) => d.meshId.trim().toUpperCase() === normUi)
          .map((d) => d.descriptor.trim().toLowerCase())
      );
      let targetGroup = axis.groups.find(
        (g) =>
          g.kind === 'drug_class' &&
          (Boolean(getNormalizedInnExpansionsByClass(g)[normUi]) ||
            g.meshDescriptors.some((d) => matchingDescNames.has(d.trim().toLowerCase())))
      );
      // Pour les classes secondaires ATC4 (ex. B01AE + B01AF sur un seul groupe `i-aod`),
      // associer au groupe `drug_class` correspondant (ou à l'unique groupe `drug_class` actif)
      if (!targetGroup && cls.classType === 'atc4_secondary') {
        if (activeDrugClassGroups.length === 1) {
          targetGroup = activeDrugClassGroups[0];
        } else {
          targetGroup =
            activeDrugClassGroups.find((g) => !map.has(g.id)) ?? activeDrugClassGroups[0];
        }
      }
      if (targetGroup) {
        appendClass(targetGroup.id, cls);
      }
    }
  }
  return map;
}

/**
 * Construit la table `groupId -> PharmaClassLookupResult` (1re classe par groupe, compatibilité ascendante).
 * Utiliser `resolveAllPharmaClassesByGroupIdFromBlocks` pour la réconciliation multi-tiroirs (ex. AOD B01AE + B01AF).
 */
export async function resolvePharmaClassesByGroupIdFromBlocks(
  blocks: readonly MappedBlock[],
  approach?: 'pico' | 'peco'
): Promise<ReadonlyMap<string, PharmaClassLookupResult>> {
  const allByGroup = await resolveAllPharmaClassesByGroupIdFromBlocks(blocks, approach);
  const singleMap = new Map<string, PharmaClassLookupResult>();
  for (const [groupId, list] of allByGroup.entries()) {
    if (list.length > 0) {
      singleMap.set(groupId, list[0]);
    }
  }
  return singleMap;
}

/**
 * Réconcilie les `MappedBlock` après un patch IA : tout terme libre ajouté sur un groupe `drug_class`
 * correspondant à une DCI (ou un alias) de l'une de ses classes dans `bdpm-mesh-inn-index.json` est routé
 * automatiquement vers `innExpansionsByClass` / `expandedInnTerms` et retiré de `freeTermsEn` / `entryTerms`.
 */
export async function reconcileMappedBlocksWithPharmaIndex(
  blocks: readonly MappedBlock[],
  approach?: 'pico' | 'peco'
): Promise<MappedBlock[]> {
  const pharmaByGroupId = await resolveAllPharmaClassesByGroupIdFromBlocks(blocks, approach);
  if (pharmaByGroupId.size === 0) {
    return [...blocks];
  }

  return blocks.map((block) => {
    const axis = block.structuredAxis;
    if (!axis || (block.picoType !== 'I' && block.picoType !== 'C')) {
      return block;
    }

    let axisChanged = false;
    const nextGroups = axis.groups.map((group) => {
      const classes = pharmaByGroupId.get(group.id);
      if (!classes || classes.length === 0) return group;
      const reconciled = reconcileGroupFreeTermsWithPharmaClasses(group, classes);
      if (reconciled !== group) {
        axisChanged = true;
      }
      return reconciled;
    });

    if (!axisChanged) {
      return block;
    }

    const activeGroups = nextGroups.filter((g) => !g.excludedByCochraneDefault);
    const groupsForSummary = activeGroups.length > 0 ? activeGroups : nextGroups;
    const nextEntryTerms = Array.from(
      new Set(groupsForSummary.flatMap((g) => [...g.freeTermsEn, ...g.scrTerms]))
    );
    const blockByClass: Record<string, InnClassExpansionEntry> = {};
    for (const g of nextGroups) {
      for (const [ui, entry] of Object.entries(getNormalizedInnExpansionsByClass(g))) {
        blockByClass[ui] = entry;
      }
    }
    const blockSummary = summarizeInnExpansionsByClass(blockByClass);

    return {
      ...block,
      entryTerms: nextEntryTerms,
      expandedInnTerms: blockSummary.expandedInnTerms,
      innExpansionMeta: blockSummary.innExpansionMeta,
      innExpansionsByClass: blockSummary.innExpansionsByClass,
      structuredAxis: {
        ...axis,
        groups: nextGroups
      }
    };
  });
}
