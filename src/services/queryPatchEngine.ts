import {
  ConceptGroup,
  PatchApplicationResult,
  PatchOpPreviewMeta,
  QueryPatchOp,
  StructuredAxis,
  cloneInnExpansionMeta,
  cloneInnExpansionsByClass,
  getNormalizedInnExpansionsByClass,
  isValidEnglishSearchTerm,
  summarizeInnExpansionsByClass
} from '../types/structuredQuery';
import {
  applyPostIncrementalAxisInvariants,
  resolveConceptGroupOfficial
} from './meshDatabase';
import {
  compileStructuredAxisRust,
  type CompiledAxisOutputRust,
  type MeshDescriptorItem,
  type MeshDescriptorNodeRust
} from './rustEngineService';
import { isPassiveComparatorConcept } from './localAiService';
import {
  expandMoleculeSearchTerms,
  matchTermToPharmaClassMolecule,
  matchTermToPharmaInternationalInn,
  type PharmaClassLookupResult
} from './pharmaExpansionService';

export interface ApplyQueryPatchOptions {
  readonly initialComparatorActive?: boolean;
  readonly articleCount?: number;
  readonly disableTruncation?: boolean;
  readonly pharmaClassesByGroupId?: ReadonlyMap<
    string,
    PharmaClassLookupResult | readonly PharmaClassLookupResult[]
  >;
}

/**
 * Réconcilie les termes libres (`freeTermsEn`) d'un groupe `drug_class` avec sa classe ANSM/BDPM ou ATC4 :
 * tout terme correspondant à une DCI (ou un alias) de cette classe est routé vers `innExpansionsByClass[meshUi]`
 * et `expandedInnTerms` (avec tous ses termes de recherche associés) et retiré de `freeTermsEn` afin que la case
 * se coche automatiquement dans le tiroir correspondant sans écraser les autres tiroirs du même groupe.
 */
export function reconcileGroupFreeTermsWithPharmaClass(
  group: ConceptGroup,
  cls: PharmaClassLookupResult
): ConceptGroup {
  if (group.kind !== 'drug_class' || group.freeTermsEn.length === 0) {
    return group;
  }

  const normalizedUi = cls.meshUi.trim().toUpperCase();
  const existingByClass = getNormalizedInnExpansionsByClass(group);
  const currentEntry = existingByClass[normalizedUi];

  const remainingFreeTerms: string[] = [];
  const nextClassTerms = new Set<string>(
    (currentEntry?.terms ?? [])
      .map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))
      .filter(Boolean)
  );
  const nextInternationalTerms = new Set<string>(
    (currentEntry?.meta.internationalTerms ?? [])
      .map((t) => t.trim().toLowerCase().replace(/\s+/g, ' '))
      .filter(Boolean)
  );
  let movedAny = false;

  for (const term of group.freeTermsEn) {
    const matchedMol = matchTermToPharmaClassMolecule(cls, term);
    if (matchedMol) {
      movedAny = true;
      for (const expanded of expandMoleculeSearchTerms(matchedMol)) {
        nextClassTerms.add(expanded);
      }
      continue;
    }
    const matchedIntl = matchTermToPharmaInternationalInn(cls, term);
    if (matchedIntl) {
      movedAny = true;
      nextClassTerms.add(matchedIntl);
      nextInternationalTerms.add(matchedIntl);
      continue;
    }
    remainingFreeTerms.push(term);
  }

  if (!movedAny) {
    return group;
  }

  const existingCustom = currentEntry?.meta.customTerms;
  const intlList = Array.from(nextInternationalTerms);
  const resolvedScope =
    intlList.length > 0 ||
    (existingCustom && existingCustom.length > 0) ||
    currentEntry?.meta.scope === 'INTL_ATC_MESH'
      ? 'INTL_ATC_MESH'
      : 'FR_BDPM';

  existingByClass[normalizedUi] = {
    terms: Array.from(nextClassTerms),
    meta: {
      meshUi: normalizedUi,
      scope: resolvedScope,
      generatedAt: cls.generatedAt || currentEntry?.meta.generatedAt || '',
      ...(intlList.length > 0 ? { internationalTerms: intlList } : {}),
      ...(existingCustom && existingCustom.length > 0 ? { customTerms: [...existingCustom] } : {})
    }
  };

  const summary = summarizeInnExpansionsByClass(existingByClass);

  return {
    ...group,
    freeTermsEn: remainingFreeTerms,
    expandedInnTerms: summary.expandedInnTerms,
    innExpansionMeta: summary.innExpansionMeta,
    innExpansionsByClass: summary.innExpansionsByClass
  };
}

/**
 * Réconcilie les termes libres d'un groupe `drug_class` contre une ou plusieurs classes pharmacologiques
 * (ex. `ATC4:B01AE` + `ATC4:B01AF` sur un même groupe `AOD`).
 */
export function reconcileGroupFreeTermsWithPharmaClasses(
  group: ConceptGroup,
  classes: PharmaClassLookupResult | readonly PharmaClassLookupResult[]
): ConceptGroup {
  const list = Array.isArray(classes) ? classes : [classes];
  let current = group;
  for (const cls of list) {
    current = reconcileGroupFreeTermsWithPharmaClass(current, cls);
  }
  return current;
}

export interface IncrementalResolutionResult {
  resolvedAxes: StructuredAxis[];
  rolledBackGroupIds: string[];
  resolvedCount: number;
  readonly mergedGroupLabels?: readonly string[];
}

export interface IncrementalResolutionWithMetadataResult extends IncrementalResolutionResult {
  descriptorMetadataByAxis: ReadonlyMap<'P' | 'I' | 'C' | 'O' | 'NOT', ReadonlyMap<string, MeshDescriptorItem>>;
}

interface MutableAxis {
  picoType: 'P' | 'I' | 'C' | 'O' | 'NOT';
  active: boolean;
  interGroupOperator: 'AND' | 'OR';
  groups: ConceptGroup[];
}

function cloneGroup(group: ConceptGroup): ConceptGroup {
  const clonedByClass = cloneInnExpansionsByClass(group.innExpansionsByClass);
  return {
    ...group,
    meshDescriptors: [...group.meshDescriptors],
    scrTerms: [...group.scrTerms],
    freeTermsEn: [...group.freeTermsEn],
    ...(group.expandedInnTerms ? { expandedInnTerms: [...group.expandedInnTerms] } : {}),
    ...(group.innExpansionMeta ? { innExpansionMeta: cloneInnExpansionMeta(group.innExpansionMeta) } : {}),
    ...(clonedByClass ? { innExpansionsByClass: clonedByClass } : {})
  };
}

function cloneAxes(axes: readonly StructuredAxis[]): MutableAxis[] {
  return axes.map((axis) => ({
    picoType: axis.picoType,
    active: axis.active,
    interGroupOperator: axis.interGroupOperator,
    groups: axis.groups.map(cloneGroup)
  }));
}

function deduplicateEnglishTerms(
  candidates: readonly string[],
  existing: readonly string[] = []
): string[] {
  const seen = new Set(existing.map((t) => t.trim().toLowerCase()));
  const accepted: string[] = [];

  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!isValidEnglishSearchTerm(trimmed)) {
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    accepted.push(trimmed);
  }

  return accepted;
}

function generateNextGroupId(
  axisType: 'P' | 'I' | 'C' | 'O' | 'NOT',
  axes: readonly MutableAxis[]
): string {
  const prefix = axisType.toLowerCase();
  const idPattern = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  const existingIds = new Set<string>();
  let maxNum = 0;

  for (const axis of axes) {
    for (const group of axis.groups) {
      existingIds.add(group.id.toLowerCase());
      const match = group.id.match(idPattern);
      if (match) {
        const parsed = Number.parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed > maxNum) {
          maxNum = parsed;
        }
      }
    }
  }

  let candidateNum = maxNum + 1;
  while (existingIds.has(`${prefix}-${candidateNum}`)) {
    candidateNum += 1;
  }
  return `${prefix}-${candidateNum}`;
}

function findGroupLocation(
  axes: readonly MutableAxis[],
  groupId: string
): { axisIndex: number; groupIndex: number } | null {
  for (let axisIndex = 0; axisIndex < axes.length; axisIndex += 1) {
    const groups = axes[axisIndex].groups;
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
      if (groups[groupIndex].id === groupId) {
        return { axisIndex, groupIndex };
      }
    }
  }
  return null;
}

const FORBIDDEN_BROADER_ROOT_SYNTAX_RE = /[[\]"“”«»*;#=<>\\|]/;

function normalizeMeshDescriptorLabelForComparison(raw: string): string {
  return raw
    .replace(/\[[^\]]+\]/g, '')
    .replace(/"/g, '')
    .split('/')[0]
    .trim()
    .toLowerCase();
}

function compileAxisDryRunResult(
  axis: StructuredAxis,
  disableTruncation = false
): CompiledAxisOutputRust {
  const syntheticMeta = new Map<string, MeshDescriptorNodeRust>();
  let idx = 1;
  for (const group of axis.groups) {
    for (const rawDesc of group.meshDescriptors) {
      const cleanDesc = rawDesc
        .replace(/\[[^\]]+\]/g, '')
        .replace(/"/g, '')
        .split('/')[0]
        .trim();
      if (!cleanDesc) continue;
      const node: MeshDescriptorNodeRust = {
        descriptor: cleanDesc,
        meshId: `D9999${String(idx).padStart(2, '0')}`,
        allowedSubheadings: [],
        noExp: false,
        isMajor: false
      };
      idx += 1;
      if (!syntheticMeta.has(rawDesc)) {
        syntheticMeta.set(rawDesc, node);
      }
      if (!syntheticMeta.has(cleanDesc)) {
        syntheticMeta.set(cleanDesc, node);
      }
    }
  }
  return compileStructuredAxisRust(axis, {
    strategy: 'balanced',
    useTruncation: !disableTruncation,
    descriptorMetadata: syntheticMeta
  });
}

function compileAxisDryRunPubmedClause(
  axis: StructuredAxis,
  disableTruncation = false
): string {
  return compileAxisDryRunResult(axis, disableTruncation).pubmedClause;
}

function extractActiveStemsFromTruncations(truncationsEmitted: readonly string[]): string[] {
  const stems: string[] = [];
  for (const raw of truncationsEmitted) {
    const cleaned = raw
      .replace(/\[[^\]]+\]/g, '')
      .replace(/["*]/g, '')
      .trim()
      .toLowerCase();
    if (cleaned.length >= 5 && !stems.includes(cleaned)) {
      stems.push(cleaned);
    }
  }
  return stems;
}

function isTermSubsumedByAxisTruncations(
  rawTerm: string,
  truncationsEmitted: readonly string[]
): boolean {
  const activeStems = extractActiveStemsFromTruncations(truncationsEmitted);
  if (activeStems.length === 0) return false;
  const words = rawTerm.trim().toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return words.some((word) => activeStems.some((stem) => word.startsWith(stem)));
}

/**
 * Valide une racine MeSH NLM anglaise pour `update_broader_root` / `broaderMeshRoot`.
 * Autorise la virgule NLM inversée (ex. "Nephritis, Interstitial", "Administration, Oral")
 * tout en conservant le rejet des accents français, balises [Mesh] et caractères non-ASCII.
 */
function isValidBroaderMeshRootEn(rawRoot: string): boolean {
  const clean = (rawRoot || '').trim();
  if (clean.length < 2) return false;
  if (FORBIDDEN_BROADER_ROOT_SYNTAX_RE.test(clean)) return false;
  if (/(?:^,)|(?:,$)|(?:,\s*,)/.test(clean)) return false;
  const commaNormalized = clean.replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return isValidEnglishSearchTerm(commaNormalized);
}

/**
 * Applique de façon pure, déterministe et synchrone une proposition de patch
 * sur les axes structurés PICO/PECO en appliquant les invariants de sécurité :
 * - Invariant 2 : Verrou DCI / `lockedByUser` sur `remove_group`
 * - Invariant 3 : Verrou Comparateur `C` actif
 * - Invariant 4 : Préparation du cliquet MeSH `Dxxxxxx` sur `update_broader_root`
 * - Invariant 5 : Filtre anglais strict sur `add_group` et `add_synonyms`
 */
export function applyQueryPatchTransaction(
  currentAxes: readonly StructuredAxis[],
  proposal: {
    readonly rationaleFr: string;
    readonly operations: readonly QueryPatchOp[];
  },
  options?: ApplyQueryPatchOptions
): PatchApplicationResult {
  const nextAxes = cloneAxes(currentAxes);
  const appliedOps: QueryPatchOp[] = [];
  const rejectedOps: Array<{ op: QueryPatchOp; reason: string }> = [];
  const dirtyGroupIds = new Set<string>();
  const opPreviewMeta: Record<number, PatchOpPreviewMeta> = {};

  const initialComparatorAxis = currentAxes.find((a) => a.picoType === 'C');
  const wasComparatorActive =
    Boolean(options?.initialComparatorActive) ||
    Boolean(
      initialComparatorAxis &&
        initialComparatorAxis.active &&
        initialComparatorAxis.groups.length >= 1
    );

  for (const op of proposal.operations) {
    if (op.op === 'add_group') {
      const cleanConceptEn = (op.conceptEn || '').trim();
      if (!isValidEnglishSearchTerm(cleanConceptEn)) {
        rejectedOps.push({
          op,
          reason: `Terme conceptEn non conforme au filtre anglais strict : "${op.conceptEn}".`
        });
        continue;
      }

      const filteredFreeTerms = deduplicateEnglishTerms(op.freeTermsEn || []);
      const cleanBroaderRoot =
        op.broaderMeshRoot && isValidBroaderMeshRootEn(op.broaderMeshRoot)
          ? op.broaderMeshRoot.trim()
          : undefined;

      const existingAxis = nextAxes.find((a) => a.picoType === op.axis);
      const existingAxisDryRun =
        existingAxis &&
        existingAxis.active &&
        existingAxis.groups.some((g) => !g.excludedByCochraneDefault)
          ? compileAxisDryRunResult(existingAxis, Boolean(options?.disableTruncation))
          : null;

      if (existingAxis && existingAxis.active) {
        const cleanConceptLower = cleanConceptEn.toLowerCase();
        const duplicateGroup = existingAxis.groups.find(
          (g) =>
            !g.excludedByCochraneDefault &&
            g.conceptEn.trim().toLowerCase() === cleanConceptLower
        );
        if (duplicateGroup) {
          const cleanBroaderLower = cleanBroaderRoot?.toLowerCase();
          const hasNewBroaderRoot = Boolean(
            cleanBroaderLower &&
              cleanBroaderLower !== (duplicateGroup.broaderMeshRoot || '').trim().toLowerCase() &&
              !duplicateGroup.meshDescriptors.some(
                (d) => normalizeMeshDescriptorLabelForComparison(d) === cleanBroaderLower
              )
          );
          const existingDupTerms = new Set<string>(
            [
              ...duplicateGroup.freeTermsEn,
              ...(duplicateGroup.expandedInnTerms ?? []),
              ...duplicateGroup.scrTerms
            ]
              .map((t) => t.trim().toLowerCase())
              .filter(Boolean)
          );
          const hasNovelNonSubsumedFreeTerm = filteredFreeTerms.some(
            (t) =>
              !existingDupTerms.has(t.toLowerCase()) &&
              !(
                existingAxisDryRun &&
                isTermSubsumedByAxisTruncations(t, existingAxisDryRun.truncationsEmitted)
              )
          );

          if (!hasNewBroaderRoot && !hasNovelNonSubsumedFreeTerm) {
            rejectedOps.push({
              op,
              reason: `Opération sans effet (no-op) : le concept "${cleanConceptEn}" existe déjà sur l'axe "${op.axis}" sans nouvelle racine MeSH ni synonyme non subsumé.`
            });
            continue;
          }
        }
      }

      const freeTermsSubsumedInAxis = Boolean(
        existingAxis &&
          existingAxis.active &&
          existingAxis.interGroupOperator === 'OR' &&
          existingAxisDryRun &&
          existingAxisDryRun.truncationsEmitted.length > 0 &&
          filteredFreeTerms.length > 0 &&
          filteredFreeTerms.every((t) =>
            isTermSubsumedByAxisTruncations(t, existingAxisDryRun.truncationsEmitted)
          )
      );

      let targetAxis = existingAxis;
      if (!targetAxis) {
        targetAxis = {
          picoType: op.axis,
          active: true,
          interGroupOperator: op.axis === 'P' ? 'AND' : 'OR',
          groups: []
        };
        nextAxes.push(targetAxis);
      } else {
        targetAxis.active = true;
      }

      const newId = generateNextGroupId(op.axis, nextAxes);
      const newGroup: ConceptGroup = {
        id: newId,
        labelFr: (op.labelFr || cleanConceptEn).trim(),
        conceptEn: cleanConceptEn,
        ...(cleanBroaderRoot ? { broaderMeshRoot: cleanBroaderRoot } : {}),
        kind: op.kind,
        meshDescriptors: [],
        scrTerms: [],
        freeTermsEn: filteredFreeTerms,
        resolutionState: 'free_text',
        lockedByUser: op.kind === 'drug_inn'
      };

      targetAxis.groups.push(newGroup);
      dirtyGroupIds.add(newId);
      const opIdx = appliedOps.length;
      appliedOps.push({
        ...op,
        conceptEn: cleanConceptEn,
        broaderMeshRoot: cleanBroaderRoot ?? null,
        freeTermsEn: filteredFreeTerms
      });
      opPreviewMeta[opIdx] = {
        pendingNlmResolution: true,
        ...(freeTermsSubsumedInAxis ? { freeTermsSubsumedInAxis: true } : {})
      };
      continue;
    }

    if (op.op === 'add_synonyms') {
      const loc = findGroupLocation(nextAxes, op.groupId);
      if (!loc) {
        rejectedOps.push({
          op,
          reason: `Groupe introuvable pour add_synonyms : "${op.groupId}".`
        });
        continue;
      }

      const targetAxis = nextAxes[loc.axisIndex];
      const targetGroup = targetAxis.groups[loc.groupIndex];
      if (!targetAxis.active) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : l'axe "${targetAxis.picoType}" ciblé par add_synonyms est inactif.`
        });
        continue;
      }
      if (targetGroup.excludedByCochraneDefault === true) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : le groupe "${op.groupId}" est reporté hors équation par défaut Cochrane (excludedByCochraneDefault).`
        });
        continue;
      }

      const newTerms = deduplicateEnglishTerms(op.freeTermsEn || [], [
        ...targetGroup.freeTermsEn,
        ...(targetGroup.expandedInnTerms ?? [])
      ]);
      if (newTerms.length === 0) {
        rejectedOps.push({
          op,
          reason: `Aucun nouveau synonyme anglais valide à ajouter pour "${op.groupId}".`
        });
        continue;
      }

      const updatedRawGroup: ConceptGroup = {
        ...targetGroup,
        freeTermsEn: [...targetGroup.freeTermsEn, ...newTerms]
      };
      const matchedPharmaClasses = options?.pharmaClassesByGroupId?.get(targetGroup.id);
      const reconciledGroup = matchedPharmaClasses
        ? reconcileGroupFreeTermsWithPharmaClasses(updatedRawGroup, matchedPharmaClasses)
        : updatedRawGroup;

      const beforeClause = compileAxisDryRunPubmedClause(
        targetAxis,
        Boolean(options?.disableTruncation)
      );
      const candidateAxis: StructuredAxis = {
        ...targetAxis,
        groups: targetAxis.groups.map((g, idx) =>
          idx === loc.groupIndex ? reconciledGroup : g
        )
      };
      const afterClause = compileAxisDryRunPubmedClause(
        candidateAxis,
        Boolean(options?.disableTruncation)
      );
      if (afterClause === beforeClause) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : les synonymes proposés pour "${op.groupId}" (${newTerms.join(', ')}) sont intégralement absorbés par subsomption de troncature ou filtrage lexical.`
        });
        continue;
      }

      targetAxis.groups[loc.groupIndex] = reconciledGroup;
      appliedOps.push({
        ...op,
        freeTermsEn: newTerms
      });
      continue;
    }

    if (op.op === 'remove_synonyms') {
      const loc = findGroupLocation(nextAxes, op.groupId);
      if (!loc) {
        rejectedOps.push({
          op,
          reason: `Groupe introuvable pour remove_synonyms : "${op.groupId}".`
        });
        continue;
      }

      const targetAxis = nextAxes[loc.axisIndex];
      const targetGroup = targetAxis.groups[loc.groupIndex];
      if (!targetAxis.active) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : l'axe "${targetAxis.picoType}" ciblé par remove_synonyms est inactif.`
        });
        continue;
      }
      if (targetGroup.excludedByCochraneDefault === true) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : le groupe "${op.groupId}" est reporté hors équation par défaut Cochrane (excludedByCochraneDefault).`
        });
        continue;
      }

      const requestedNorm = new Set(
        (op.freeTermsEn || []).map((t) => t.trim().toLowerCase()).filter(Boolean)
      );
      if (requestedNorm.size === 0) {
        rejectedOps.push({
          op,
          reason: `Aucun synonyme valide fourni pour remove_synonyms sur "${op.groupId}".`
        });
        continue;
      }

      const canonicalInnNorm = targetGroup.conceptEn.trim().toLowerCase();
      if (targetGroup.kind === 'drug_inn' && canonicalInnNorm && requestedNorm.has(canonicalInnNorm)) {
        rejectedOps.push({
          op,
          reason: `Retrait refusé : impossible de retirer la DCI canonique "${targetGroup.conceptEn}" du groupe "${targetGroup.id}".`
        });
        continue;
      }

      const expandedInnSet = new Set(
        (targetGroup.expandedInnTerms ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)
      );
      const protectedExpansionHits = Array.from(requestedNorm).filter((t) => expandedInnSet.has(t));
      if (protectedExpansionHits.length > 0 && protectedExpansionHits.length === requestedNorm.size) {
        rejectedOps.push({
          op,
          reason: `Retrait refusé : les DCI d'expansion pharmacologique (${protectedExpansionHits.join(', ')}) sont protégées contre les patchs automatiques.`
        });
        continue;
      }

      const matchedTerms: string[] = [];
      const remainingFreeTerms: string[] = [];
      for (const term of targetGroup.freeTermsEn) {
        const lowerTerm = term.trim().toLowerCase();
        if (requestedNorm.has(lowerTerm) && !expandedInnSet.has(lowerTerm)) {
          matchedTerms.push(term);
        } else {
          remainingFreeTerms.push(term);
        }
      }

      if (matchedTerms.length === 0) {
        rejectedOps.push({
          op,
          reason: `Aucun des synonymes demandés n'est présent dans "${op.groupId}".`
        });
        continue;
      }

      const stillEmittable =
        targetGroup.meshDescriptors.length > 0 ||
        targetGroup.scrTerms.length > 0 ||
        remainingFreeTerms.length > 0 ||
        (targetGroup.expandedInnTerms?.length ?? 0) > 0;
      if (!stillEmittable) {
        rejectedOps.push({
          op,
          reason: `Retrait refusé : supprimer ces synonymes viderait totalement le groupe "${targetGroup.id}".`
        });
        continue;
      }

      const candidateGroup: ConceptGroup = {
        ...targetGroup,
        freeTermsEn: remainingFreeTerms
      };
      const beforeClause = compileAxisDryRunPubmedClause(
        targetAxis,
        Boolean(options?.disableTruncation)
      );
      const candidateAxis: StructuredAxis = {
        ...targetAxis,
        groups: targetAxis.groups.map((g, idx) =>
          idx === loc.groupIndex ? candidateGroup : g
        )
      };
      const afterClause = compileAxisDryRunPubmedClause(
        candidateAxis,
        Boolean(options?.disableTruncation)
      );
      if (afterClause === beforeClause) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : les synonymes retirés sur "${op.groupId}" étaient déjà masqués par subsomption (clause compilée inchangée).`
        });
        continue;
      }

      targetAxis.groups[loc.groupIndex] = candidateGroup;
      appliedOps.push({
        ...op,
        freeTermsEn: matchedTerms
      });
      continue;
    }

    if (op.op === 'update_broader_root') {
      const loc = findGroupLocation(nextAxes, op.groupId);
      if (!loc) {
        rejectedOps.push({
          op,
          reason: `Groupe introuvable pour update_broader_root : "${op.groupId}".`
        });
        continue;
      }

      const cleanBroader = (op.broaderMeshRoot || '').trim();
      if (!isValidBroaderMeshRootEn(cleanBroader)) {
        rejectedOps.push({
          op,
          reason: `Racine MeSH élargie invalide (filtre anglais strict) : "${op.broaderMeshRoot}".`
        });
        continue;
      }

      const targetAxis = nextAxes[loc.axisIndex];
      const targetGroup = targetAxis.groups[loc.groupIndex];
      if (!targetAxis.active) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : l'axe "${targetAxis.picoType}" ciblé par update_broader_root est inactif.`
        });
        continue;
      }
      if (targetGroup.excludedByCochraneDefault === true) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : le groupe "${op.groupId}" est reporté hors équation par défaut Cochrane (excludedByCochraneDefault).`
        });
        continue;
      }
      if (targetGroup.lockedByUser === true || targetGroup.kind === 'drug_inn') {
        rejectedOps.push({
          op,
          reason: `Modification refusée : le groupe "${targetGroup.id}" (${targetGroup.conceptEn}) est verrouillé (DCI / lockedByUser).`
        });
        continue;
      }

      const cleanBroaderLower = cleanBroader.toLowerCase();
      const alreadySameBroader =
        (targetGroup.broaderMeshRoot || '').trim().toLowerCase() === cleanBroaderLower ||
        (targetGroup.meshDescriptors.length === 1 &&
          normalizeMeshDescriptorLabelForComparison(targetGroup.meshDescriptors[0]) ===
            cleanBroaderLower);
      if (alreadySameBroader) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : le groupe "${targetGroup.id}" utilise déjà la racine MeSH "${cleanBroader}".`
        });
        continue;
      }

      targetAxis.groups[loc.groupIndex] = {
        ...targetGroup,
        broaderMeshRoot: cleanBroader
      };
      dirtyGroupIds.add(targetGroup.id);
      const opIdx = appliedOps.length;
      appliedOps.push({
        ...op,
        broaderMeshRoot: cleanBroader
      });
      opPreviewMeta[opIdx] = {
        pendingNlmResolution: true
      };
      continue;
    }

    if (op.op === 'set_axis_operator') {
      const targetAxis = nextAxes.find((a) => a.picoType === op.axis);
      if (!targetAxis) {
        rejectedOps.push({
          op,
          reason: `Axe "${op.axis}" introuvable pour set_axis_operator.`
        });
        continue;
      }

      if (!targetAxis.active) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : l'axe "${op.axis}" est inactif.`
        });
        continue;
      }

      const activeNonDeferredGroups = targetAxis.groups.filter((g) => !g.excludedByCochraneDefault);
      if (targetAxis.interGroupOperator === op.operator || activeNonDeferredGroups.length <= 1) {
        rejectedOps.push({
          op,
          reason: `Opération sans effet (no-op) : l'opérateur "${op.operator}" sur l'axe "${op.axis}" ne modifie pas la clause compilée.`
        });
        continue;
      }

      if (op.operator === 'AND' && targetAxis.picoType !== 'P') {
        const natureCounts = new Map<string, number>();
        for (const group of targetAxis.groups) {
          const nature =
            group.kind === 'drug_inn' || group.kind === 'drug_class' ? 'pharma' : group.kind;
          natureCounts.set(nature, (natureCounts.get(nature) ?? 0) + 1);
        }
        const hasSubstitutiveDuplicates = Array.from(natureCounts.values()).some((count) => count >= 2);
        if (hasSubstitutiveDuplicates) {
          rejectedOps.push({
            op,
            reason: `Opérateur AND refusé sur l'axe "${targetAxis.picoType}" : l'axe contient au moins 2 groupes alternatifs de même nature (doivent rester en OR).`
          });
          continue;
        }
      }

      targetAxis.interGroupOperator = op.operator;
      appliedOps.push(op);
      continue;
    }

    if (op.op === 'remove_group') {
      const loc = findGroupLocation(nextAxes, op.groupId);
      if (!loc) {
        rejectedOps.push({
          op,
          reason: `Groupe introuvable pour remove_group : "${op.groupId}".`
        });
        continue;
      }

      const targetAxis = nextAxes[loc.axisIndex];
      const targetGroup = targetAxis.groups[loc.groupIndex];

      const hasProtectedInnExpansion = Boolean(
        targetGroup.expandedInnTerms && targetGroup.expandedInnTerms.length > 0
      );
      if (
        targetGroup.lockedByUser === true ||
        targetGroup.kind === 'drug_inn' ||
        hasProtectedInnExpansion
      ) {
        rejectedOps.push({
          op,
          reason: `Suppression refusée : le groupe "${targetGroup.id}" (${targetGroup.conceptEn}) est verrouillé (DCI / expansion pharmacologique / lockedByUser).`
        });
        continue;
      }

      if (targetAxis.picoType === 'C' && wasComparatorActive && targetAxis.groups.length <= 1) {
        const isPassiveGroup =
          isPassiveComparatorConcept(targetGroup.labelFr) ||
          isPassiveComparatorConcept(targetGroup.conceptEn);
        const isCochraneSilence =
          typeof options?.articleCount === 'number' &&
          Number.isFinite(options.articleCount) &&
          options.articleCount < 25;
        if (!isPassiveGroup && !isCochraneSilence) {
          rejectedOps.push({
            op,
            reason: `Suppression refusée : impossible de supprimer le dernier groupe actif de l'axe Comparateur (C).`
          });
          continue;
        }
      }

      targetAxis.groups.splice(loc.groupIndex, 1);
      if (targetAxis.groups.length === 0) {
        targetAxis.active = false;
      }
      dirtyGroupIds.delete(targetGroup.id);
      appliedOps.push(op);
      continue;
    }

    if (op.op === 'deactivate_axis') {
      const requestedAxis = op.axis as string;
      if (requestedAxis !== 'C' && requestedAxis !== 'O') {
        rejectedOps.push({
          op,
          reason: `Désactivation d'axe refusée : seul l'axe Comparateur (C) ou Critère de jugement (O) peut être désactivé (reçu "${requestedAxis}").`
        });
        continue;
      }

      const targetAxis = nextAxes.find((a) => a.picoType === requestedAxis);
      if (!targetAxis) {
        rejectedOps.push({
          op,
          reason: `Axe "${requestedAxis}" introuvable pour deactivate_axis.`
        });
        continue;
      }

      if (!targetAxis.active) {
        rejectedOps.push({
          op,
          reason: `L'axe "${requestedAxis}" est déjà inactif.`
        });
        continue;
      }

      const hasArticleCount =
        typeof options?.articleCount === 'number' && Number.isFinite(options.articleCount);

      if (requestedAxis === 'O') {
        const isAllowedForOutcome = !hasArticleCount || (options!.articleCount as number) < 2500;
        if (!isAllowedForOutcome) {
          rejectedOps.push({
            op,
            reason: `Désactivation de l'axe O refusée : le volume PubMed est déjà élevé (>= 2 500 notices).`
          });
          continue;
        }
      } else {
        const isCochraneSilence = hasArticleCount && (options!.articleCount as number) < 25;
        const isAllPassiveComparator =
          targetAxis.groups.length > 0 &&
          targetAxis.groups.every(
            (g) => isPassiveComparatorConcept(g.labelFr) || isPassiveComparatorConcept(g.conceptEn)
          );
        if (!isCochraneSilence && !isAllPassiveComparator) {
          rejectedOps.push({
            op,
            reason: `Désactivation de l'axe C refusée : réservée aux situations de silence documentaire (< 25 notices) ou aux comparateurs purement passifs.`
          });
          continue;
        }
      }

      targetAxis.active = false;
      appliedOps.push(op);
    }
  }

  return {
    nextAxes,
    appliedOps,
    rejectedOps,
    dirtyGroupIds: Array.from(dirtyGroupIds),
    ...(Object.keys(opPreviewMeta).length > 0 ? { opPreviewMeta } : {})
  };
}

/**
 * Résout de manière incrémentale uniquement les groupes marqués dirty dans `patchResult`,
 * avec cliquet anti-régression MeSH `Dxxxxxx` si la résolution échoue à retrouver un descripteur MeSH.
 */
export async function resolveDirtyGroupsIncrementalWithMetadata(
  previousAxes: readonly StructuredAxis[],
  patchResult: PatchApplicationResult,
  resolver?: (group: ConceptGroup) => Promise<ConceptGroup>
): Promise<IncrementalResolutionWithMetadataResult> {
  const dirtySet = new Set(patchResult.dirtyGroupIds);
  const v1GroupsById = new Map<string, ConceptGroup>();
  for (const axis of previousAxes) {
    for (const group of axis.groups) {
      v1GroupsById.set(group.id, group);
    }
  }

  const rolledBackGroupIds: string[] = [];
  const mergedGroupLabels: string[] = [];
  const descriptorMetadataByAxis = new Map<
    'P' | 'I' | 'C' | 'O' | 'NOT',
    Map<string, MeshDescriptorItem>
  >();
  let resolvedCount = 0;

  const resolvedAxes: StructuredAxis[] = [];

  for (const axis of patchResult.nextAxes) {
    const axisMetaMap = new Map<string, MeshDescriptorItem>();
    const resolvedGroups: ConceptGroup[] = [];

    for (const group of axis.groups) {
      if (!dirtySet.has(group.id)) {
        resolvedGroups.push(cloneGroup(group));
        continue;
      }

      resolvedCount += 1;
      const v1Group = v1GroupsById.get(group.id);
      const isBroaderRootUpdate = Boolean(
        v1Group &&
          group.broaderMeshRoot &&
          group.broaderMeshRoot.trim().toLowerCase() !==
            (v1Group.broaderMeshRoot || '').trim().toLowerCase()
      );
      let candidateGroup: ConceptGroup;
      if (resolver) {
        candidateGroup = await resolver(cloneGroup(group));
      } else {
        const officialResult = await resolveConceptGroupOfficial(
          {
            conceptFr: group.labelFr,
            conceptEn: group.conceptEn,
            broaderMeshRoot: group.broaderMeshRoot,
            preferBroaderMeshRoot: isBroaderRootUpdate,
            kind: group.kind,
            lockedByUser: group.lockedByUser,
            synonymsTiab: group.freeTermsEn
          },
          axis.picoType,
          group.id
        );
        candidateGroup = officialResult.group;
        for (const [key, item] of officialResult.descriptorMetadata.entries()) {
          axisMetaMap.set(key, item);
        }
      }

      const hasOfficialMeshMeta = (g: ConceptGroup): boolean =>
        g.resolutionState === 'mesh' &&
        g.meshDescriptors.length > 0 &&
        g.meshDescriptors.some((descName) => {
          const meta = axisMetaMap.get(descName);
          return meta ? /^D\d+$/i.test(meta.meshId.trim()) : true;
        });
      const v1HadOfficialMesh = Boolean(v1Group && hasOfficialMeshMeta(v1Group));
      const v1HadOfficialScr = Boolean(
        v1Group &&
          v1Group.resolutionState === 'supplementary_concept' &&
          v1Group.scrTerms.length > 0
      );
      const resolvedHasOfficialMesh = hasOfficialMeshMeta(candidateGroup);
      const resolvedHasOfficialScr =
        candidateGroup.resolutionState === 'supplementary_concept' &&
        candidateGroup.scrTerms.length > 0;

      const shouldRollbackOfficial =
        (v1HadOfficialMesh && !resolvedHasOfficialMesh) ||
        (v1HadOfficialScr && !resolvedHasOfficialMesh && !resolvedHasOfficialScr);

      if (shouldRollbackOfficial && v1Group) {
        const mergedFreeTerms = deduplicateEnglishTerms([
          ...v1Group.freeTermsEn,
          ...group.freeTermsEn,
          ...candidateGroup.freeTermsEn
        ]);
        const preservedExpansionTerms = v1Group.expandedInnTerms ?? group.expandedInnTerms;
        const preservedExpansionMeta = v1Group.innExpansionMeta ?? group.innExpansionMeta;
        const preservedByClass = cloneInnExpansionsByClass(
          v1Group.innExpansionsByClass ?? group.innExpansionsByClass
        );
        const rolledBackGroup: ConceptGroup = {
          ...candidateGroup,
          id: group.id,
          meshDescriptors: [...v1Group.meshDescriptors],
          scrTerms: [...v1Group.scrTerms],
          ...(v1Group.broaderMeshRoot ? { broaderMeshRoot: v1Group.broaderMeshRoot } : {}),
          ...(preservedExpansionTerms ? { expandedInnTerms: [...preservedExpansionTerms] } : {}),
          ...(preservedExpansionMeta
            ? { innExpansionMeta: cloneInnExpansionMeta(preservedExpansionMeta) }
            : {}),
          ...(preservedByClass ? { innExpansionsByClass: preservedByClass } : {}),
          resolutionState: v1Group.resolutionState,
          freeTermsEn: mergedFreeTerms
        };
        if (!v1Group.broaderMeshRoot) {
          delete (rolledBackGroup as { broaderMeshRoot?: string }).broaderMeshRoot;
        }
        rolledBackGroupIds.push(group.id);
        resolvedGroups.push(rolledBackGroup);
      } else {
        const preservedExpansionTerms = group.expandedInnTerms ?? v1Group?.expandedInnTerms;
        const preservedExpansionMeta = group.innExpansionMeta ?? v1Group?.innExpansionMeta;
        const preservedByClass = cloneInnExpansionsByClass(
          group.innExpansionsByClass ?? v1Group?.innExpansionsByClass
        );
        resolvedGroups.push({
          ...cloneGroup(candidateGroup),
          id: group.id,
          ...(preservedExpansionTerms ? { expandedInnTerms: [...preservedExpansionTerms] } : {}),
          ...(preservedExpansionMeta
            ? { innExpansionMeta: cloneInnExpansionMeta(preservedExpansionMeta) }
            : {}),
          ...(preservedByClass ? { innExpansionsByClass: preservedByClass } : {})
        });
      }
    }

    if (axisMetaMap.size > 0) {
      descriptorMetadataByAxis.set(axis.picoType, axisMetaMap);
    }

    const postInvariantAxis = applyPostIncrementalAxisInvariants(
      {
        picoType: axis.picoType,
        active: axis.active && resolvedGroups.length > 0,
        interGroupOperator: axis.interGroupOperator,
        groups: resolvedGroups
      },
      axisMetaMap,
      dirtySet
    );

    const survivingGroupIds = new Set(postInvariantAxis.groups.map((g) => g.id));
    for (const preGroup of resolvedGroups) {
      if (!preGroup.excludedByCochraneDefault && !survivingGroupIds.has(preGroup.id)) {
        const label = `[${axis.picoType}] ${preGroup.conceptEn || preGroup.labelFr}`;
        if (!mergedGroupLabels.includes(label)) {
          mergedGroupLabels.push(label);
        }
      }
    }

    resolvedAxes.push(postInvariantAxis);
  }

  return {
    resolvedAxes,
    rolledBackGroupIds,
    resolvedCount,
    ...(mergedGroupLabels.length > 0 ? { mergedGroupLabels } : {}),
    descriptorMetadataByAxis
  };
}

/**
 * Résolution incrémentale des seuls groupes `dirtyGroupIds` avec cliquet anti-régression MeSH.
 */
export async function resolveDirtyGroupsIncremental(
  previousAxes: readonly StructuredAxis[],
  patchResult: PatchApplicationResult,
  resolver?: (group: ConceptGroup) => Promise<ConceptGroup>
): Promise<IncrementalResolutionResult> {
  const { resolvedAxes, rolledBackGroupIds, resolvedCount } =
    await resolveDirtyGroupsIncrementalWithMetadata(previousAxes, patchResult, resolver);
  return {
    resolvedAxes,
    rolledBackGroupIds,
    resolvedCount
  };
}

export interface AxisPatchDiffItem {
  readonly axis: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly key: 'p' | 'i' | 'c' | 'o' | 'not';
  readonly badge: string;
  readonly beforeActive: boolean;
  readonly afterActive: boolean;
  readonly beforeSummary: string;
  readonly afterSummary: string;
}

const AXIS_ORDER: ReadonlyArray<{
  readonly axis: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly key: 'p' | 'i' | 'c' | 'o' | 'not';
  readonly badge: string;
}> = [
  { axis: 'P', key: 'p', badge: 'P' },
  { axis: 'I', key: 'i', badge: 'I/E' },
  { axis: 'C', key: 'c', badge: 'C' },
  { axis: 'O', key: 'o', badge: 'O' },
  { axis: 'NOT', key: 'not', badge: 'NOT' }
];

function findGroupLocationInAxes(
  axes: readonly StructuredAxis[],
  groupId: string
): { readonly axis?: 'P' | 'I' | 'C' | 'O' | 'NOT'; readonly group?: ConceptGroup } {
  for (const ax of axes) {
    const found = ax.groups.find((g) => g.id === groupId);
    if (found) {
      return { axis: ax.picoType, group: found };
    }
  }
  return {};
}

/**
 * Retourne l'ensemble des axes réellement ciblés par au moins une opération appliquée.
 */
export function resolveTargetedAxesFromPatchOps(
  currentAxes: readonly StructuredAxis[],
  appliedOps: readonly QueryPatchOp[],
  nextAxes?: readonly StructuredAxis[]
): ReadonlySet<'P' | 'I' | 'C' | 'O' | 'NOT'> {
  const targeted = new Set<'P' | 'I' | 'C' | 'O' | 'NOT'>();
  for (const op of appliedOps) {
    switch (op.op) {
      case 'add_group':
      case 'set_axis_operator':
      case 'deactivate_axis':
        targeted.add(op.axis);
        break;
      case 'add_synonyms':
      case 'remove_synonyms':
      case 'update_broader_root':
      case 'remove_group': {
        const fromBefore = findGroupLocationInAxes(currentAxes, op.groupId).axis;
        const fromAfter = nextAxes ? findGroupLocationInAxes(nextAxes, op.groupId).axis : undefined;
        const resolved = fromBefore ?? fromAfter;
        if (resolved) {
          targeted.add(resolved);
        }
        break;
      }
    }
  }
  return targeted;
}

/**
 * Formate de façon symétrique le résumé d'un axe structuré (même représentation avant et après).
 */
export function formatStructuredAxisSummary(axis?: StructuredAxis): string {
  if (!axis || !axis.active || axis.groups.length === 0) {
    return '';
  }
  const labels = axis.groups
    .map((g) => (g.labelFr || g.conceptEn).trim())
    .filter(Boolean);
  if (labels.length === 0) {
    return '';
  }
  const sep = axis.interGroupOperator === 'AND' && labels.length > 1 ? ' AND ' : ', ';
  return labels.join(sep);
}

function formatTouchedGroupsDetailedSummary(
  axis: StructuredAxis | undefined,
  touchedGroupIds: ReadonlySet<string>,
  broaderRootUpdatedGroupIds: ReadonlySet<string> = new Set<string>()
): string {
  if (!axis || !axis.active || axis.groups.length === 0) {
    return '';
  }
  const relevantGroups =
    touchedGroupIds.size > 0
      ? axis.groups.filter((g) => touchedGroupIds.has(g.id))
      : axis.groups;
  const groupsToRender = relevantGroups.length > 0 ? relevantGroups : axis.groups;
  return groupsToRender
    .map((g) => {
      const base = (g.labelFr || g.conceptEn).trim();
      const terms = [...(g.freeTermsEn || []), ...(g.expandedInnTerms || [])]
        .map((t) => t.trim())
        .filter(Boolean);
      const compiledMesh = (g.meshDescriptors || [])
        .map((d) => d.trim())
        .filter(Boolean);
      const parts: string[] = [base];
      if (compiledMesh.length > 0) {
        parts.push(`[MeSH: ${compiledMesh.join(', ')}]`);
      }
      if (broaderRootUpdatedGroupIds.has(g.id) && g.broaderMeshRoot && g.broaderMeshRoot.trim()) {
        const cleanRoot = g.broaderMeshRoot.trim();
        const alreadyInMesh = compiledMesh.some(
          (d) => d.toLowerCase() === cleanRoot.toLowerCase()
        );
        if (!alreadyInMesh) {
          parts.push(`[Racine MeSH: ${cleanRoot}]`);
        }
      }
      if (terms.length > 0) {
        parts.push(`(${terms.join(', ')})`);
      }
      return parts.join(' ');
    })
    .filter(Boolean)
    .join(' ; ');
}

/**
 * Construit l'aperçu Avant/Après strictement limité aux axes ciblés par `patchPreview.appliedOps`,
 * en comparant `currentAxes` vs `patchPreview.nextAxes` dans la même représentation (zéro diff fantôme).
 */
export function buildAxisPatchDiffPreview(
  currentAxes: readonly StructuredAxis[],
  patchPreview: PatchApplicationResult
): readonly AxisPatchDiffItem[] {
  if (!patchPreview || patchPreview.appliedOps.length === 0) {
    return [];
  }

  const targetedAxes = resolveTargetedAxesFromPatchOps(
    currentAxes,
    patchPreview.appliedOps,
    patchPreview.nextAxes
  );

  const touchedGroupIdsByAxis = new Map<'P' | 'I' | 'C' | 'O' | 'NOT', Set<string>>();
  const broaderRootUpdatedGroupIds = new Set<string>();
  for (const op of patchPreview.appliedOps) {
    if (
      op.op === 'add_synonyms' ||
      op.op === 'remove_synonyms' ||
      op.op === 'update_broader_root' ||
      op.op === 'remove_group'
    ) {
      if (op.op === 'update_broader_root') {
        broaderRootUpdatedGroupIds.add(op.groupId);
      }
      const axis =
        findGroupLocationInAxes(currentAxes, op.groupId).axis ??
        findGroupLocationInAxes(patchPreview.nextAxes, op.groupId).axis;
      if (axis) {
        const set = touchedGroupIdsByAxis.get(axis) ?? new Set<string>();
        set.add(op.groupId);
        touchedGroupIdsByAxis.set(axis, set);
      }
    }
  }

  const diffs: AxisPatchDiffItem[] = [];
  for (const meta of AXIS_ORDER) {
    if (!targetedAxes.has(meta.axis)) {
      continue;
    }
    const beforeAxis = currentAxes.find((a) => a.picoType === meta.axis);
    const afterAxis = patchPreview.nextAxes.find((a) => a.picoType === meta.axis);
    const beforeActive = Boolean(beforeAxis?.active && beforeAxis.groups.length > 0);
    const afterActive = Boolean(afterAxis?.active && afterAxis.groups.length > 0);

    let beforeSummary = formatStructuredAxisSummary(beforeAxis);
    let afterSummary = formatStructuredAxisSummary(afterAxis);

    if (beforeSummary === afterSummary && beforeActive === afterActive) {
      const touchedIds = touchedGroupIdsByAxis.get(meta.axis) ?? new Set<string>();
      beforeSummary = formatTouchedGroupsDetailedSummary(
        beforeAxis,
        touchedIds,
        broaderRootUpdatedGroupIds
      );
      afterSummary = formatTouchedGroupsDetailedSummary(
        afterAxis,
        touchedIds,
        broaderRootUpdatedGroupIds
      );
    }

    diffs.push({
      axis: meta.axis,
      key: meta.key,
      badge: meta.badge,
      beforeActive,
      afterActive,
      beforeSummary,
      afterSummary
    });
  }

  return diffs;
}

/**
 * Construit un résumé exact et traçable des opérations appliquées pour `previousAudit.changesSummary`
 * (exclusivement à partir de `appliedOps`, jamais d'un diff cosmétique sur `picoInputs`).
 */
export function formatAppliedOpsChangesSummary(
  currentAxes: readonly StructuredAxis[],
  appliedOps: readonly QueryPatchOp[]
): string {
  if (appliedOps.length === 0) {
    return '';
  }

  const parts: string[] = [];
  for (const op of appliedOps) {
    switch (op.op) {
      case 'add_group': {
        const syns = op.freeTermsEn.length > 0 ? ` (${op.freeTermsEn.join(', ')})` : '';
        parts.push(`[${op.axis}] +groupe "${op.conceptEn}"${syns}`);
        break;
      }
      case 'add_synonyms': {
        const loc = findGroupLocationInAxes(currentAxes, op.groupId);
        const axLabel = loc.axis ?? '?';
        const grpLabel = loc.group ? loc.group.conceptEn || loc.group.labelFr : op.groupId;
        parts.push(`[${axLabel}] +synonymes (${grpLabel}): ${op.freeTermsEn.join(', ')}`);
        break;
      }
      case 'remove_synonyms': {
        const loc = findGroupLocationInAxes(currentAxes, op.groupId);
        const axLabel = loc.axis ?? '?';
        const grpLabel = loc.group ? loc.group.conceptEn || loc.group.labelFr : op.groupId;
        parts.push(`[${axLabel}] -synonymes (${grpLabel}): ${op.freeTermsEn.join(', ')}`);
        break;
      }
      case 'update_broader_root': {
        const loc = findGroupLocationInAxes(currentAxes, op.groupId);
        const axLabel = loc.axis ?? '?';
        const grpLabel = loc.group ? loc.group.conceptEn || loc.group.labelFr : op.groupId;
        parts.push(`[${axLabel}] broaderMeshRoot (${grpLabel}) -> "${op.broaderMeshRoot}"`);
        break;
      }
      case 'set_axis_operator': {
        parts.push(`[${op.axis}] opérateur -> ${op.operator}`);
        break;
      }
      case 'remove_group': {
        const loc = findGroupLocationInAxes(currentAxes, op.groupId);
        const axLabel = loc.axis ?? '?';
        const grpLabel = loc.group ? loc.group.conceptEn || loc.group.labelFr : op.groupId;
        parts.push(`[${axLabel}] -groupe "${grpLabel}" (${op.reason})`);
        break;
      }
      case 'deactivate_axis': {
        parts.push(`[${op.axis}] axe désactivé (${op.reason})`);
        break;
      }
    }
  }

  return parts.join(' ; ');
}

/**
 * Reconstruit les chaînes P/I/C/O/NOT affichables à partir des groupes actifs des axes structurés.
 */
export function buildPicoPreviewFromAxes(
  axes: readonly StructuredAxis[],
  currentPico: { p: string; i: string; c: string; o: string; not?: string }
): { p: string; i: string; c: string; o: string; not?: string } {
  const findAxisSummary = (
    picoType: 'P' | 'I' | 'C' | 'O' | 'NOT',
    fallback: string
  ): string => {
    const axis = axes.find((a) => a.picoType === picoType);
    if (!axis) {
      return fallback;
    }
    if (!axis.active || axis.groups.length === 0) {
      return '';
    }
    return axis.groups
      .map((g) => (g.labelFr || g.conceptEn).trim())
      .filter(Boolean)
      .join(', ');
  };

  const nextNot = findAxisSummary('NOT', currentPico.not ?? '');

  return {
    p: findAxisSummary('P', currentPico.p),
    i: findAxisSummary('I', currentPico.i),
    c: findAxisSummary('C', currentPico.c),
    o: findAxisSummary('O', currentPico.o),
    ...(currentPico.not !== undefined || nextNot ? { not: nextNot } : {})
  };
}
