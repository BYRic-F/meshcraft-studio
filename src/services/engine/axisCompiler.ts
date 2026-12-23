import { isValidEnglishSearchTerm, type StructuredAxis } from '../../types/structuredQuery';
import {
  filterInnArityTwRust,
  computeDerivationalStemsRust,
  normalizeNlmEntryForTiabRust,
  sanitizeEmbaseLiteralRust,
  quoteEmbaseLiteralRust,
  formatEmbaseDescriptorTermRust,
  isIupacOrLabCodeTerm,
  pruneByPrefixSubsumptionRust,
  resolveActiveSubheadingsRust,
  subheadingToCentralCodeRust,
  type PicoAxisRoleRust,
  type MeshDescriptorNodeRust,
  type ConceptGroupInputRust,
  type AxisCompilationInputRust,
  type CompiledAxisOutputRust
} from './textNormalization';

function isValidEnglishCandidate(rawTerm: string, normalizedTerm: string): boolean {
  if (isValidEnglishSearchTerm(normalizedTerm)) return true;
  const rawClean = rawTerm.trim().replace(/\s+/g, ' ');
  return /[A-Z]/.test(rawClean) && isValidEnglishSearchTerm(rawClean);
}

const PHARMACOLOGICAL_CLASS_HEADING_RE = /\b(?:agents|drugs|inhibitors|antagonists|agonists|blockers|stimulants|depressants|therapeutics|preparations|compounds|derivatives|hormones|antibiotics|analgesics|anesthetics|vaccines|receptors|enzymes|analogues|analogs)\b/i;

function isPharmacologicalClassNodeRust(
  node: MeshDescriptorNodeRust,
  allNodes: readonly MeshDescriptorNodeRust[]
): boolean {
  const hasD27Tree = (node.treeNumbers ?? []).some((tn) =>
    tn.trim().toUpperCase().startsWith('D27')
  );
  if (hasD27Tree) return true;
  if (PHARMACOLOGICAL_CLASS_HEADING_RE.test(node.descriptor)) return true;
  return (
    node.isPharmacologicalSubstance === false &&
    allNodes.some((other) => other.isPharmacologicalSubstance === true)
  );
}

interface StructuredGroupOutputRust {
  readonly pubmedClause: string;
  readonly embaseClause: string;
  readonly centralClause: string;
  readonly meshTermsEmitted: readonly string[];
  readonly scrTermsEmitted: readonly string[];
  readonly truncationsEmitted: readonly string[];
  readonly tiabTermsEmitted: readonly string[];
  readonly prunedBySubsumption: readonly string[];
}

function compileStructuredGroupRust(
  group: ConceptGroupInputRust,
  impliedSubheadings: readonly string[],
  disableTruncation: boolean,
  skipExpandedInnTerms?: ReadonlySet<string>
): StructuredGroupOutputRust | null {
  if (group.excludedByCochraneDefault) {
    return null;
  }

  const meshTermsEmitted: string[] = [];
  const scrTermsEmitted: string[] = [];
  const scrTiabTerms: string[] = [];
  const embaseParts: string[] = [];
  const centralParts: string[] = [];
  const seenMesh = new Set<string>();
  const seenEmbase = new Set<string>();
  const seenCentral = new Set<string>();
  const seenTiab = new Set<string>();
  const seenScrClean = new Set<string>();

  for (const node of group.descriptors) {
    const descClean = node.descriptor.trim();
    const meshIdClean = node.meshId.trim();
    if (!descClean || !meshIdClean || meshIdClean.toUpperCase().startsWith('C')) {
      continue;
    }

    const tag = node.isMajor
      ? node.noExp
        ? '[Majr:NoExp]'
        : '[Majr]'
      : node.noExp
        ? '[Mesh:NoExp]'
        : '[Mesh]';

    const activeSh = resolveActiveSubheadingsRust(node, impliedSubheadings);
    if (activeSh.length === 0) {
      const formatted = `"${descClean}"${tag}`;
      if (!seenMesh.has(formatted)) {
        seenMesh.add(formatted);
        meshTermsEmitted.push(formatted);
        const embaseTerm = formatEmbaseDescriptorTermRust(descClean, Boolean(node.noExp), Boolean(node.isMajor));
        if (embaseTerm && !seenEmbase.has(embaseTerm)) {
          seenEmbase.add(embaseTerm);
          embaseParts.push(embaseTerm);
        }
        const centralTerm = `[mh ${node.noExp ? '^' : ''}"${descClean}"]`;
        if (!seenCentral.has(centralTerm)) {
          seenCentral.add(centralTerm);
          centralParts.push(centralTerm);
        }
      }
    } else {
      for (const sh of activeSh) {
        const formatted = `"${descClean}/${sh}"${tag}`;
        if (!seenMesh.has(formatted)) {
          seenMesh.add(formatted);
          meshTermsEmitted.push(formatted);
          const embaseTerm = formatEmbaseDescriptorTermRust(descClean, Boolean(node.noExp), Boolean(node.isMajor));
          if (embaseTerm && !seenEmbase.has(embaseTerm)) {
            seenEmbase.add(embaseTerm);
            embaseParts.push(embaseTerm);
          }
          const centralCode = subheadingToCentralCodeRust(sh);
          const centralTerm = centralCode
            ? `[mh ${node.noExp ? '^' : ''}"${descClean}"/${centralCode}]`
            : `[mh ${node.noExp ? '^' : ''}"${descClean}"]`;
          if (!seenCentral.has(centralTerm)) {
            seenCentral.add(centralTerm);
            centralParts.push(centralTerm);
          }
        }
      }
    }
  }

  for (const rawScr of group.scrTerms) {
    const clean = normalizeNlmEntryForTiabRust(rawScr);
    if (
      !clean ||
      clean.includes(',') ||
      isIupacOrLabCodeTerm(clean) ||
      !isValidEnglishCandidate(rawScr, clean)
    ) {
      continue;
    }
    if (seenScrClean.has(clean)) continue;
    seenScrClean.add(clean);

    scrTermsEmitted.push(`"${clean}"[nm]`);
    const tiabTag = `"${clean}"[tiab]`;
    if (!seenTiab.has(tiabTag)) {
      seenTiab.add(tiabTag);
      scrTiabTerms.push(tiabTag);
    }
    const embaseClean = sanitizeEmbaseLiteralRust(clean);
    const embaseTerm = `${quoteEmbaseLiteralRust(embaseClean)}:ti,ab,kw`;
    if (embaseClean && !seenEmbase.has(embaseTerm)) {
      seenEmbase.add(embaseTerm);
      embaseParts.push(embaseTerm);
    }
    const centralTerm = `"${clean}":ti,ab,kw`;
    if (!seenCentral.has(centralTerm)) {
      seenCentral.add(centralTerm);
      centralParts.push(centralTerm);
    }
  }

  const expandedInnNormSet = new Set<string>();
  for (const rawInn of group.expandedInnTerms ?? []) {
    const clean = rawInn.trim().toLowerCase().replace(/\s+/g, ' ');
    if (clean && !clean.includes(',') && !clean.includes('*') && isValidEnglishCandidate(rawInn, clean)) {
      expandedInnNormSet.add(clean);
    }
  }

  const candidateFreeTerms: string[] = [];
  const seenCandidate = new Set<string>();
  for (const rawFree of group.freeTermsEn) {
    const norm = normalizeNlmEntryForTiabRust(rawFree);
    if (
      !norm ||
      norm.includes(',') ||
      isIupacOrLabCodeTerm(norm) ||
      !isValidEnglishCandidate(rawFree, norm)
    ) {
      continue;
    }
    if (!seenScrClean.has(norm) && !expandedInnNormSet.has(norm) && !seenCandidate.has(norm)) {
      seenCandidate.add(norm);
      candidateFreeTerms.push(norm);
    }
  }
  for (const node of group.descriptors) {
    if (node.isPharmacologicalSubstance) {
      const norm = normalizeNlmEntryForTiabRust(node.descriptor);
      if (
        norm &&
        !norm.includes(',') &&
        !isIupacOrLabCodeTerm(norm) &&
        isValidEnglishCandidate(node.descriptor, norm) &&
        !seenScrClean.has(norm) &&
        !seenCandidate.has(norm)
      ) {
        seenCandidate.add(norm);
        candidateFreeTerms.push(norm);
      }
    }
  }

  const effectiveDisableTruncation = disableTruncation || group.kind === 'drug_inn';
  const activeStems = effectiveDisableTruncation
    ? []
    : computeDerivationalStemsRust(group.descriptors, candidateFreeTerms, []);

  const truncationsEmitted = activeStems.map((stem) => `${stem}*[tiab]`);
  for (const stem of activeStems) {
    const embaseTerm = `${stem}*:ti,ab,kw`;
    if (!seenEmbase.has(embaseTerm)) {
      seenEmbase.add(embaseTerm);
      embaseParts.push(embaseTerm);
    }
    const centralTerm = `${stem}*:ti,ab,kw`;
    if (!seenCentral.has(centralTerm)) {
      seenCentral.add(centralTerm);
      centralParts.push(centralTerm);
    }
  }

  const { retained, pruned } = pruneByPrefixSubsumptionRust(candidateFreeTerms, activeStems);
  const tiabTermsEmitted: string[] = [...scrTiabTerms];
  for (const p of retained) {
    const tiabTag = `"${p}"[tiab]`;
    if (!seenTiab.has(tiabTag)) {
      seenTiab.add(tiabTag);
      tiabTermsEmitted.push(tiabTag);
    }
    const embasePhrase = sanitizeEmbaseLiteralRust(p);
    const embaseTerm = `${quoteEmbaseLiteralRust(embasePhrase)}:ti,ab,kw`;
    if (embasePhrase && !seenEmbase.has(embaseTerm)) {
      seenEmbase.add(embaseTerm);
      embaseParts.push(embaseTerm);
    }
    const centralTerm = `"${p}":ti,ab,kw`;
    if (!seenCentral.has(centralTerm)) {
      seenCentral.add(centralTerm);
      centralParts.push(centralTerm);
    }
  }

  // Expansion pharmacologique (DCI commercialisées en France / ajouts manuels) :
  // émise en OR interne APRÈS computeDerivationalStemsRust et HORS pruneByPrefixSubsumptionRust (zéro troncature '*').
  // Sur un axe OR multi-groupes, ignore les DCI déjà couvertes en texte libre par un groupe frère.
  for (const rawInn of group.expandedInnTerms ?? []) {
    const clean = rawInn.trim().toLowerCase().replace(/\s+/g, ' ');
    if (
      !clean ||
      clean.includes(',') ||
      clean.includes('*') ||
      !isValidEnglishCandidate(rawInn, clean) ||
      skipExpandedInnTerms?.has(clean)
    ) {
      continue;
    }
    const tiabTag = `"${clean}"[tiab]`;
    if (!seenTiab.has(tiabTag)) {
      seenTiab.add(tiabTag);
      tiabTermsEmitted.push(tiabTag);
    }
    const embasePhrase = sanitizeEmbaseLiteralRust(clean);
    const embaseTerm = `${quoteEmbaseLiteralRust(embasePhrase)}:ti,ab,kw`;
    if (embasePhrase && !seenEmbase.has(embaseTerm)) {
      seenEmbase.add(embaseTerm);
      embaseParts.push(embaseTerm);
    }
    const centralTerm = `"${clean}":ti,ab,kw`;
    if (!seenCentral.has(centralTerm)) {
      seenCentral.add(centralTerm);
      centralParts.push(centralTerm);
    }
  }

  const allPubmedParts = [
    ...meshTermsEmitted,
    ...scrTermsEmitted,
    ...truncationsEmitted,
    ...tiabTermsEmitted,
  ];
  if (allPubmedParts.length === 0) {
    return null;
  }

  return {
    pubmedClause: `(${allPubmedParts.join(' OR ')})`,
    embaseClause: embaseParts.length > 0 ? `(${embaseParts.join(' OR ')})` : '',
    centralClause: centralParts.length > 0 ? `(${centralParts.join(' OR ')})` : '',
    meshTermsEmitted,
    scrTermsEmitted,
    truncationsEmitted,
    tiabTermsEmitted,
    prunedBySubsumption: pruned,
  };
}

function pushUniqueItems(
  target: string[],
  seen: Set<string>,
  items: readonly string[]
): void {
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      target.push(item);
    }
  }
}

function extractNormalizedTiabTermSet(tiabTerms: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const tag of tiabTerms) {
    const m = tag.match(/^"([^"]+)"\[tiab\]$/i);
    if (m) {
      const clean = m[1].trim().toLowerCase().replace(/\s+/g, ' ');
      if (clean) out.add(clean);
    }
  }
  return out;
}

/**
 * 4. Compilation Algébrique d'un Axe PICO/PECO — Miroir exact de `compile_axis_block_rust`
 */
export function compileAxisBlockRust(input: AxisCompilationInputRust): CompiledAxisOutputRust {
  if (input.groups && input.groups.length > 0) {
    const impliedSh = input.impliedSubheadings ?? [];
    const disableTrunc = Boolean(input.disableTruncation);
    const op = input.interGroupOperator === 'AND' ? 'AND' : 'OR';
    const shouldDedupOrExpandedInns =
      op === 'OR' &&
      input.groups.length > 1 &&
      input.groups.some(
        (g) => !g.excludedByCochraneDefault && (g.expandedInnTerms?.length ?? 0) > 0
      );

    const groupOutputs: StructuredGroupOutputRust[] = [];
    if (shouldDedupOrExpandedInns) {
      const baseOutputs: Array<StructuredGroupOutputRust | null> = input.groups.map((group) =>
        (group.expandedInnTerms?.length ?? 0) > 0
          ? compileStructuredGroupRust(
              { ...group, expandedInnTerms: undefined },
              impliedSh,
              disableTrunc
            )
          : compileStructuredGroupRust(group, impliedSh, disableTrunc)
      );
      const baseTiabByIdx: Array<Set<string>> = baseOutputs.map((out) =>
        out ? extractNormalizedTiabTermSet(out.tiabTermsEmitted) : new Set<string>()
      );
      const emittedExpandedAcrossOr = new Set<string>();

      for (let i = 0; i < input.groups.length; i += 1) {
        const group = input.groups[i];
        if ((group.expandedInnTerms?.length ?? 0) === 0) {
          const baseOut = baseOutputs[i];
          if (baseOut) groupOutputs.push(baseOut);
          continue;
        }
        const skipSet = new Set<string>(emittedExpandedAcrossOr);
        for (let j = 0; j < baseTiabByIdx.length; j += 1) {
          if (j === i) continue;
          for (const term of baseTiabByIdx[j]) {
            skipSet.add(term);
          }
        }
        const compiledGroup = compileStructuredGroupRust(group, impliedSh, disableTrunc, skipSet);
        if (compiledGroup) {
          groupOutputs.push(compiledGroup);
          for (const rawInn of group.expandedInnTerms ?? []) {
            const clean = rawInn.trim().toLowerCase().replace(/\s+/g, ' ');
            if (clean && !skipSet.has(clean)) {
              emittedExpandedAcrossOr.add(clean);
            }
          }
        }
      }
    } else {
      for (const group of input.groups) {
        const compiledGroup = compileStructuredGroupRust(group, impliedSh, disableTrunc);
        if (compiledGroup) {
          groupOutputs.push(compiledGroup);
        }
      }
    }

    if (groupOutputs.length === 0) {
      return {
        pubmedClause: '',
        embaseClause: '',
        centralClause: '',
        meshTermsEmitted: [],
        scrTermsEmitted: [],
        twTermsEmitted: [],
        truncationsEmitted: [],
        tiabTermsEmitted: [],
        prunedBySubsumption: [],
        rejectedByArity: [],
      };
    }

    const joiner = ` ${op} `;
    const joinClauses = (clauses: string[]): string => {
      if (clauses.length === 0) return '';
      if (clauses.length === 1) return clauses[0];
      return `(${clauses.join(joiner)})`;
    };

    const pubmedClauses = groupOutputs
      .map((g) => g.pubmedClause)
      .filter((c) => c.length > 0);
    const embaseClauses = groupOutputs
      .map((g) => g.embaseClause)
      .filter((c) => c.length > 0);
    const centralClauses = groupOutputs
      .map((g) => g.centralClause)
      .filter((c) => c.length > 0);

    const meshTermsEmitted: string[] = [];
    const scrTermsEmitted: string[] = [];
    const truncationsEmitted: string[] = [];
    const tiabTermsEmitted: string[] = [];
    const prunedBySubsumption: string[] = [];

    const seenMesh = new Set<string>();
    const seenScr = new Set<string>();
    const seenTrunc = new Set<string>();
    const seenTiab = new Set<string>();
    const seenPruned = new Set<string>();

    for (const g of groupOutputs) {
      pushUniqueItems(meshTermsEmitted, seenMesh, g.meshTermsEmitted);
      pushUniqueItems(scrTermsEmitted, seenScr, g.scrTermsEmitted);
      pushUniqueItems(truncationsEmitted, seenTrunc, g.truncationsEmitted);
      pushUniqueItems(tiabTermsEmitted, seenTiab, g.tiabTermsEmitted);
      pushUniqueItems(prunedBySubsumption, seenPruned, g.prunedBySubsumption);
    }

    return {
      pubmedClause: joinClauses(pubmedClauses),
      embaseClause: joinClauses(embaseClauses),
      centralClause: joinClauses(centralClauses),
      meshTermsEmitted,
      scrTermsEmitted,
      twTermsEmitted: [],
      truncationsEmitted,
      tiabTermsEmitted,
      prunedBySubsumption,
      rejectedByArity: [],
    };
  }

  const hasPharmacologicalClass = input.descriptors.some((d) =>
    isPharmacologicalClassNodeRust(d, input.descriptors)
  );
  const isDrugList =
    !hasPharmacologicalClass &&
    (input.axisRole === 'drug_inn_list' ||
      (input.descriptors.length > 1 &&
        input.descriptors.every((d) => Boolean(d.isPharmacologicalSubstance))));

  if (isDrugList) {
    const allCandidates: string[] = [];
    for (const d of input.descriptors) allCandidates.push(d.descriptor);
    for (const raw of input.rawClinicalTokens ?? []) allCandidates.push(raw);
    for (const entry of input.entryTerms) allCandidates.push(entry);

    const arity = filterInnArityTwRust(allCandidates);
    const pubmedClause =
      arity.acceptedTwClauses.length > 0 ? `(${arity.acceptedTwClauses.join(' OR ')})` : '';
    const embaseTerms = Array.from(
      new Set(
        arity.acceptedRawTerms
          .map((t) => sanitizeEmbaseLiteralRust(t))
          .filter(Boolean)
          .map((t) => `'${t}':ti,ab,kw`)
      )
    );
    const embaseClause = embaseTerms.length > 0 ? `(${embaseTerms.join(' OR ')})` : '';
    const centralTerms = arity.acceptedRawTerms.map((t) =>
      t.includes(' ') ? `"${t}":ti,ab,kw` : `${t}:ti,ab,kw`
    );
    const centralClause = centralTerms.length > 0 ? `(${centralTerms.join(' OR ')})` : '';

    return {
      pubmedClause,
      embaseClause,
      centralClause,
      meshTermsEmitted: [],
      scrTermsEmitted: [],
      twTermsEmitted: arity.acceptedTwClauses,
      truncationsEmitted: [],
      tiabTermsEmitted: [],
      prunedBySubsumption: [],
      rejectedByArity: arity.rejectedTerms,
    };
  }

  const meshTermsEmitted: string[] = [];
  const scrTermsEmitted: string[] = [];
  const scrTiabTerms: string[] = [];
  const embaseParts: string[] = [];
  const centralParts: string[] = [];
  const seenMesh = new Set<string>();
  const seenEmbase = new Set<string>();
  const seenCentral = new Set<string>();
  const seenScrClean = new Set<string>();
  const seenTiab = new Set<string>();

  for (const node of input.descriptors) {
    const descClean = node.descriptor.trim();
    const meshIdClean = node.meshId.trim();
    if (!descClean || !meshIdClean || meshIdClean.toUpperCase().startsWith('C')) continue;
    const tag = node.isMajor
      ? node.noExp
        ? '[Majr:NoExp]'
        : '[Majr]'
      : node.noExp
        ? '[Mesh:NoExp]'
        : '[Mesh]';

    const activeSh = resolveActiveSubheadingsRust(node, input.impliedSubheadings ?? []);
    if (activeSh.length === 0) {
      const formatted = `"${descClean}"${tag}`;
      if (!seenMesh.has(formatted)) {
        seenMesh.add(formatted);
        meshTermsEmitted.push(formatted);
        const embaseTerm = formatEmbaseDescriptorTermRust(descClean, Boolean(node.noExp), Boolean(node.isMajor));
        if (embaseTerm && !seenEmbase.has(embaseTerm)) {
          seenEmbase.add(embaseTerm);
          embaseParts.push(embaseTerm);
        }
        const centralTerm = `[mh ${node.noExp ? '^' : ''}"${descClean}"]`;
        if (!seenCentral.has(centralTerm)) {
          seenCentral.add(centralTerm);
          centralParts.push(centralTerm);
        }
      }
    } else {
      for (const sh of activeSh) {
        const formatted = `"${descClean}/${sh}"${tag}`;
        if (!seenMesh.has(formatted)) {
          seenMesh.add(formatted);
          meshTermsEmitted.push(formatted);
          const embaseTerm = formatEmbaseDescriptorTermRust(descClean, Boolean(node.noExp), Boolean(node.isMajor));
          if (embaseTerm && !seenEmbase.has(embaseTerm)) {
            seenEmbase.add(embaseTerm);
            embaseParts.push(embaseTerm);
          }
          const centralCode = subheadingToCentralCodeRust(sh);
          const centralTerm = centralCode
            ? `[mh ${node.noExp ? '^' : ''}"${descClean}"/${centralCode}]`
            : `[mh ${node.noExp ? '^' : ''}"${descClean}"]`;
          if (!seenCentral.has(centralTerm)) {
            seenCentral.add(centralTerm);
            centralParts.push(centralTerm);
          }
        }
      }
    }
  }

  for (const rawScr of input.scrTerms ?? []) {
    const clean = normalizeNlmEntryForTiabRust(rawScr);
    if (
      !clean ||
      clean.includes(',') ||
      isIupacOrLabCodeTerm(clean) ||
      !isValidEnglishCandidate(rawScr, clean)
    ) {
      continue;
    }
    if (seenScrClean.has(clean)) continue;
    seenScrClean.add(clean);

    scrTermsEmitted.push(`"${clean}"[nm]`);
    const tiabTag = `"${clean}"[tiab]`;
    if (!seenTiab.has(tiabTag)) {
      seenTiab.add(tiabTag);
      scrTiabTerms.push(tiabTag);
    }
    const embaseClean = sanitizeEmbaseLiteralRust(clean);
    const embaseTerm = `${quoteEmbaseLiteralRust(embaseClean)}:ti,ab,kw`;
    if (embaseClean && !seenEmbase.has(embaseTerm)) {
      seenEmbase.add(embaseTerm);
      embaseParts.push(embaseTerm);
    }
    const centralTerm = `"${clean}":ti,ab,kw`;
    if (!seenCentral.has(centralTerm)) {
      seenCentral.add(centralTerm);
      centralParts.push(centralTerm);
    }
  }

  const flatExpandedInnNormSet = new Set<string>();
  for (const rawInn of input.expandedInnTerms ?? []) {
    const clean = rawInn.trim().toLowerCase().replace(/\s+/g, ' ');
    if (clean && !clean.includes(',') && !clean.includes('*') && isValidEnglishCandidate(rawInn, clean)) {
      flatExpandedInnNormSet.add(clean);
    }
  }

  // Garantir que les molécules individuelles présentes dans un axe mixte (classe D27 + DCI)
  // restent également émises en variantes [tiab]/[tw] en plus du [Mesh] de la classe.
  const effectiveEntryTerms: string[] = input.entryTerms.filter((t) => {
    const norm = normalizeNlmEntryForTiabRust(t);
    return !seenScrClean.has(norm) && !flatExpandedInnNormSet.has(norm);
  });
  const seenEntryLower = new Set(effectiveEntryTerms.map((t) => t.trim().toLowerCase()));
  for (const node of input.descriptors) {
    if (node.isPharmacologicalSubstance) {
      const lowerName = node.descriptor.trim().toLowerCase();
      if (lowerName && !seenScrClean.has(lowerName) && !seenEntryLower.has(lowerName)) {
        seenEntryLower.add(lowerName);
        effectiveEntryTerms.push(lowerName);
      }
    }
  }

  const activeStems = input.disableTruncation
    ? []
    : computeDerivationalStemsRust(
        input.descriptors,
        effectiveEntryTerms,
        input.customTruncations ?? []
      );

  const truncationsEmitted = activeStems.map((stem) => `${stem}*[tiab]`);
  for (const stem of activeStems) {
    const embaseTerm = `${stem}*:ti,ab,kw`;
    if (!seenEmbase.has(embaseTerm)) {
      seenEmbase.add(embaseTerm);
      embaseParts.push(embaseTerm);
    }
    const centralTerm = `${stem}*:ti,ab,kw`;
    if (!seenCentral.has(centralTerm)) {
      seenCentral.add(centralTerm);
      centralParts.push(centralTerm);
    }
  }

  const { retained, pruned } = pruneByPrefixSubsumptionRust(effectiveEntryTerms, activeStems);
  const tiabTermsEmitted: string[] = [...scrTiabTerms];
  for (const p of retained) {
    const tiabTag = `"${p}"[tiab]`;
    if (!seenTiab.has(tiabTag)) {
      seenTiab.add(tiabTag);
      tiabTermsEmitted.push(tiabTag);
    }
    const embasePhrase = sanitizeEmbaseLiteralRust(p);
    const embaseTerm = `${quoteEmbaseLiteralRust(embasePhrase)}:ti,ab,kw`;
    if (embasePhrase && !seenEmbase.has(embaseTerm)) {
      seenEmbase.add(embaseTerm);
      embaseParts.push(embaseTerm);
    }
    const centralTerm = `"${p}":ti,ab,kw`;
    if (!seenCentral.has(centralTerm)) {
      seenCentral.add(centralTerm);
      centralParts.push(centralTerm);
    }
  }

  // Parité mode plat : émission des DCI étendues en OR interne sans troncature ni subsomption préfixielle.
  for (const rawInn of input.expandedInnTerms ?? []) {
    const clean = rawInn.trim().toLowerCase().replace(/\s+/g, ' ');
    if (
      !clean ||
      clean.includes(',') ||
      clean.includes('*') ||
      !isValidEnglishCandidate(rawInn, clean)
    ) {
      continue;
    }
    const tiabTag = `"${clean}"[tiab]`;
    if (!seenTiab.has(tiabTag)) {
      seenTiab.add(tiabTag);
      tiabTermsEmitted.push(tiabTag);
    }
    const embasePhrase = sanitizeEmbaseLiteralRust(clean);
    const embaseTerm = `${quoteEmbaseLiteralRust(embasePhrase)}:ti,ab,kw`;
    if (embasePhrase && !seenEmbase.has(embaseTerm)) {
      seenEmbase.add(embaseTerm);
      embaseParts.push(embaseTerm);
    }
    const centralTerm = `"${clean}":ti,ab,kw`;
    if (!seenCentral.has(centralTerm)) {
      seenCentral.add(centralTerm);
      centralParts.push(centralTerm);
    }
  }

  const allPubmedParts = [
    ...meshTermsEmitted,
    ...scrTermsEmitted,
    ...truncationsEmitted,
    ...tiabTermsEmitted,
  ];

  return {
    pubmedClause: allPubmedParts.length > 0 ? `(${allPubmedParts.join(' OR ')})` : '',
    embaseClause: embaseParts.length > 0 ? `(${embaseParts.join(' OR ')})` : '',
    centralClause: centralParts.length > 0 ? `(${centralParts.join(' OR ')})` : '',
    meshTermsEmitted,
    scrTermsEmitted,
    twTermsEmitted: [],
    truncationsEmitted,
    tiabTermsEmitted,
    prunedBySubsumption: pruned,
    rejectedByArity: [],
  };
}

function resolveStructuredAxisRole(axis: StructuredAxis): PicoAxisRoleRust {
  if (axis.picoType === 'NOT') return 'exclusion';
  if (axis.picoType === 'P') return 'population';
  if (axis.picoType === 'C') return 'comparator';
  if (axis.picoType === 'O') return 'pathology_outcome';

  const activeGroups = axis.groups.filter((g) => !g.excludedByCochraneDefault);
  if (activeGroups.length > 0 && activeGroups.every((g) => g.kind === 'drug_class')) {
    return 'therapeutic_class';
  }
  if (activeGroups.length > 0 && activeGroups.every((g) => g.kind === 'drug_inn')) {
    return 'drug_inn_list';
  }
  return 'generic_intervention';
}

function lookupDescriptorMeta(
  name: string,
  metadata?: ReadonlyMap<string, MeshDescriptorNodeRust>
): MeshDescriptorNodeRust | undefined {
  if (!metadata) return undefined;
  const direct = metadata.get(name);
  if (direct) return direct;
  const lower = name.trim().toLowerCase();
  for (const [key, value] of metadata.entries()) {
    if (key.trim().toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

/**
 * Compile un axe structuré (`StructuredAxis`) via le moteur algébrique unifié (`compileAxisBlockRust`).
 */
export function compileStructuredAxisRust(
  axis: StructuredAxis,
  options?: {
    readonly strategy?: 'sensitive' | 'balanced' | 'specific';
    readonly useTruncation?: boolean;
    readonly noExplode?: boolean;
    readonly descriptorMetadata?: ReadonlyMap<string, MeshDescriptorNodeRust>;
    readonly impliedSubheadings?: readonly string[];
    readonly selectedQualifiers?: readonly string[];
  }
): CompiledAxisOutputRust {
  if (!axis.active) {
    return {
      pubmedClause: '',
      embaseClause: '',
      centralClause: '',
      meshTermsEmitted: [],
      scrTermsEmitted: [],
      twTermsEmitted: [],
      truncationsEmitted: [],
      tiabTermsEmitted: [],
      prunedBySubsumption: [],
      rejectedByArity: [],
    };
  }

  const isNotAxis = axis.picoType === 'NOT';
  const isSpecific = options?.strategy === 'specific' && !isNotAxis;

  const groups: ConceptGroupInputRust[] = axis.groups.map((group) => {
    const descriptors: MeshDescriptorNodeRust[] = [];
    for (const descName of group.meshDescriptors) {
      const meta = lookupDescriptorMeta(descName, options?.descriptorMetadata);
      if (!meta || !meta.meshId.trim()) continue;
      const combinedSubheadings = isNotAxis
        ? []
        : Array.from(
            new Set([
              ...(meta.selectedSubheadings ?? []),
              ...(options?.selectedQualifiers ?? []),
            ])
          );
      descriptors.push({
        descriptor: meta.descriptor || descName,
        meshId: meta.meshId,
        allowedSubheadings:
          meta.allowedSubheadings !== undefined
            ? meta.allowedSubheadings
            : /^D\d+$/i.test(meta.meshId.trim())
              ? undefined
              : [],
        selectedSubheadings: combinedSubheadings,
        ...(meta.excludedQualifiers && meta.excludedQualifiers.length > 0
          ? { excludedQualifiers: [...meta.excludedQualifiers] }
          : {}),
        treeNumbers: meta.treeNumbers ?? [],
        isPharmacologicalSubstance: Boolean(meta.isPharmacologicalSubstance),
        noExp: Boolean(meta.noExp || options?.noExplode),
        isMajor: Boolean(meta.isMajor || isSpecific),
      });
    }

    return {
      id: group.id,
      kind: group.kind,
      descriptors,
      scrTerms: [...group.scrTerms],
      freeTermsEn: [...group.freeTermsEn],
      ...(group.expandedInnTerms && group.expandedInnTerms.length > 0
        ? { expandedInnTerms: [...group.expandedInnTerms] }
        : {}),
      excludedByCochraneDefault: Boolean(group.excludedByCochraneDefault),
    };
  });

  const payload: AxisCompilationInputRust = {
    axisRole: resolveStructuredAxisRole(axis),
    impliedSubheadings: isNotAxis ? [] : [...(options?.impliedSubheadings ?? [])],
    descriptors: [],
    entryTerms: [],
    rawClinicalTokens: [],
    customTruncations: [],
    scrTerms: [],
    groups,
    interGroupOperator: axis.interGroupOperator,
    disableTruncation: options?.useTruncation === false,
  };

  return compileAxisBlockRust(payload);
}
