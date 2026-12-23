import { queryPubMedLive } from '../pubmedApi';
import { searchNcbiMesh, type AtomicConceptInput } from '../meshDatabase';
import type { CompiledAxisInventory, ConceptGroup } from '../../types/structuredQuery';
import type { PubMedResponse, MeshDetails } from './textNormalization';
import {
  normalizeAuditObservation,
  type PressStatusLevel,
  type PressCriterionScore,
  type PressAuditBlockInput,
  type PressAuditInput,
  type AuditObservationItem,
  type AuditObservationEntry,
  type CritiqueReport,
  type LegacyCritiqueReport
} from './auditObservations';

export async function queryPubMedRust(query: string, options: { maxResults?: number; sort?: string } = {}): Promise<PubMedResponse> {
  return await queryPubMedLive(query, options);
}

export async function searchMeshRust(
  term: string,
  targetAxis?: 'P' | 'I' | 'C' | 'O' | 'NOT',
  englishHints?: readonly string[],
  atomicConcepts?: readonly AtomicConceptInput[]
): Promise<MeshDetails | null> {
  return await searchNcbiMesh(term, targetAxis, englishHints, atomicConcepts);
}

/**
 * Évalue la qualité méthodologique d'une équation documentaire selon les critères universels PRISMA 2020 & Cochrane
 */
export function evaluateCritiqueRust(
  count: number,
  totalSynonyms: number,
  descriptors: string[] = [],
  pico?: { p?: string; i?: string; c?: string; o?: string }
): LegacyCritiqueReport {
  let score = 95;
  const observations: string[] = [];
  const recommendations: string[] = [];

  // 1. Richesse synonymique et couverture lexicale
  if (totalSynonyms > 0 && totalSynonyms < 3 && count < 50) {
    score -= 5;
    observations.push(`⚠️ Couverture synonymique restreinte (${totalSynonyms} terme(s) d'entrée).`);
    recommendations.push("Enrichissez les synonymes en texte libre [TiAb] pour capter les études récemment publiées non encore indexées.");
  }

  // 2. Recommandation Méthodologique Cochrane sur le groupe Comparateur (C)
  if (pico?.c && count < 25) {
    observations.push("💡 Conseil Méthodologique Cochrane : L'inclusion d'un groupe comparateur strict (C) en AND dans l'équation est la cause fréquente de silence documentaire.");
    recommendations.push("Désactivez temporairement le comparateur dans l'équation de recherche et évaluez-le lors du dépouillement.");
  }

  // 3. Volumétrie bibliographique (Standards PRISMA 2020)
  if (count === 0) {
    score -= 40;
    observations.push("🔴 Aucun article trouvé sur PubMed. La combinaison booléenne est trop restrictive ou contient une contrainte bloquante.");
    recommendations.push("Désactivez temporairement le bloc Comparaison (C) ou repassez en mode Revue Systématique.");
  } else if (count < 15) {
    score -= 5;
    observations.push(`⚠️ Volume très restreint (${count.toLocaleString()} article${count > 1 ? 's' : ''}). Risque de silence documentaire (omission d'études éligibles).`);
    recommendations.push("💡 Conseil Cochrane : Désactivez le filtre Comparateur (C) ou Outcome (O) dans l'équation booléenne.");
  } else if (count > 20000) {
    score -= 15;
    observations.push(`⚠️ Volume très élevé (${count.toLocaleString()} articles). Risque de bruit bibliographique.`);
    recommendations.push("Activez des filtres restrictifs ou précisez la population/intervention pour affiner votre revue systématique.");
  } else {
    observations.push(`✅ Volume optimal (${count.toLocaleString()} articles) pour une revue de littérature.`);
  }

  if (descriptors.length > 0) {
    observations.push(`✅ Descripteurs MeSH vérifiés (${descriptors.length}) : ${descriptors.slice(0, 4).join(', ')}${descriptors.length > 4 ? '...' : ''}.`);
  }

  return { 
    score: Math.max(score, 40), 
    observations, 
    recommendations,
    source: 'rules',
    evaluatorModel: 'Règles PRISMA (Déterministe)'
  };
}

function collectSyntaxDefectsForPress(
  pubmedQuery: string,
  embaseQuery: string,
  cochraneQuery: string
): string[] {
  const defects: string[] = [];
  const queries: Array<{ readonly label: string; readonly value: string }> = [
    { label: 'PubMed', value: pubmedQuery },
    { label: 'Embase', value: embaseQuery },
    { label: 'CENTRAL', value: cochraneQuery }
  ];

  for (const q of queries) {
    if (!q.value.trim()) {
      defects.push(`${q.label} : équation vide`);
      continue;
    }
    const open = (q.value.match(/\(/g) || []).length;
    const close = (q.value.match(/\)/g) || []).length;
    if (open !== close) {
      defects.push(`${q.label} : parenthèses déséquilibrées (${open}/${close})`);
    }
  }

  if (pubmedQuery.trim()) {
    const pubQuotes = (pubmedQuery.match(/"/g) || []).length;
    if (pubQuotes % 2 !== 0) {
      defects.push('PubMed : nombre impair de guillemets');
    }
    if (pubmedQuery.includes('""')) {
      defects.push('PubMed : guillemets doublés ""');
    }
    if (/\[[^\]]+\]\[[^\]]+\]/.test(pubmedQuery)) {
      defects.push('PubMed : balises doublées');
    }
    if (/(?:^|[\s(])[a-z]{1,4}\*\[/i.test(pubmedQuery)) {
      defects.push('PubMed : troncature trop courte (< 5 car.)');
    }
    if (/"[^"]+,[^"]+"\[tiab\]/i.test(pubmedQuery)) {
      defects.push('PubMed : virgule inversée dans [tiab]');
    }
    if (/^\s*(?:AND|OR)\b|\b(?:AND|OR)\s*$/i.test(pubmedQuery)) {
      defects.push('PubMed : opérateur booléen orphelin');
    }
  }

  return defects;
}

const INPUT_TERM_NOISE_WORDS = new Set<string>([
  'adulte', 'adultes', 'patient', 'patients', 'sujet', 'sujets', 'femme', 'femmes',
  'homme', 'hommes', 'population', 'populations', 'inhibiteur', 'inhibiteurs',
  'traitement', 'traitements', 'prise', 'charge',
  'standard', 'standards', 'absence', 'exposition', 'placebo', 'variation', 'variations',
  'etude', 'etudes', 'chronique', 'chroniques', 'aigue', 'aigues', 'secondaire',
  'secondaires', 'primaire', 'primaires', 'maladie', 'maladies', 'syndrome', 'syndromes',
  'trouble', 'troubles', 'risque', 'risques', 'survenue', 'facteur', 'facteurs',
  'forme', 'formes', 'severe', 'severes', 'modere', 'moderee', 'efficacite', 'securite',
  'tolerance', 'evaluation', 'critere', 'criteres', 'jugement', 'principal', 'principale',
  'corporel', 'corporelle', 'restriction',
  'prevention', 'controle', 'induit', 'induite', 'induits', 'induites', 'chimiquement',
  'medicamenteux', 'medicamenteuse', 'medicamenteuses',
  'association', 'associe', 'associee', 'associes', 'associees', 'comparaison', 'compare',
  'severity', 'severe', 'moderate', 'moderately', 'mild', 'acute', 'chronic', 'stable',
  'unstable', 'active', 'inactive', 'primary', 'secondary', 'general', 'overall', 'total',
  'major', 'minor', 'recurrent', 'refractory', 'valvular', 'nonvalvular', 'randomise',
  'randomises', 'randomisee', 'randomisees', 'randomized', 'clinical', 'clinicale',
  'utilise', 'utilises', 'utilisee', 'utilisees',
  'commercialise', 'commercialises', 'commercialisee', 'commercialisees',
  'prescrit', 'prescrits', 'prescrite', 'prescrites',
  'disponible', 'disponibles',
  'recommande', 'recommandes', 'recommandee', 'recommandees',
  'administre', 'administres', 'administree', 'administrees',
  'dispense', 'dispenses', 'dispensee', 'dispensees',
  'rembourse', 'rembourses', 'remboursee', 'remboursees',
  'presentant', 'beneficiant', 'recevant', 'souffrant',
  'atteint', 'atteints', 'atteinte', 'atteintes',
  'expose', 'exposes', 'exposee', 'exposees',
  'actuellement', 'couramment', 'frequemment'
]);

const INN_OR_COGNATE_SUFFIX_RE = /(?:ine|ines|ol|ols|ide|ides|ate|ates|mab|mabs|mabe|mabes|nib|nibs|tinib|tinibs|tinibe|tinibes|vir|virs|stat|stats|pril|prils|prile|priles|sartan|sartans|sartane|sartanes|statin|statins|statine|statines|xaban|xabans|xabane|xabanes|gatran|gatrans|gatrane|gatranes|dipine|zine|mycine|cilline|prazole|prazoles|prazol|prazols|gliptine|gliptines|gliptin|gliptins|gliflozin|gliflozins|gliflozine|gliflozines|glutide|lukast|triptan|coxib|pamine)$/i;

export function extractInnLikeTokens(text: string): string[] {
  if (!text || !text.trim()) return [];
  const rawTokens = text
    .split(/[\s,;()/'’"-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 6);
  const found: string[] = [];
  const seen = new Set<string>();
  for (const tok of rawTokens) {
    const norm = normalizeAsciiLower(tok);
    if (!/^[a-z]+$/.test(norm) || INPUT_TERM_NOISE_WORDS.has(norm)) continue;
    if (INN_OR_COGNATE_SUFFIX_RE.test(norm) && !seen.has(norm)) {
      seen.add(norm);
      found.push(tok);
    }
  }
  return found;
}

function normalizeAsciiLower(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function isConceptGroupCoveredInQuery(group: ConceptGroup, normalizedQuery: string): boolean {
  const candidates = [
    ...group.meshDescriptors,
    ...group.scrTerms,
    ...group.freeTermsEn,
    group.conceptEn
  ];
  for (const raw of candidates) {
    const norm = normalizeAsciiLower(raw);
    if (!norm) continue;
    if (normalizedQuery.includes(norm)) return true;
    const words = norm.split(/[\s/'’"-]+/).filter((w) => w.length >= 5);
    if (words.length > 0 && words.every((w) => normalizedQuery.includes(w.slice(0, 5)))) {
      return true;
    }
  }
  return false;
}

function isTokenCoveredByResolvedGroups(
  normToken: string,
  groups: readonly ConceptGroup[],
  normalizedQuery: string
): boolean {
  for (const group of groups) {
    if (group.excludedByCochraneDefault) continue;
    if (!isConceptGroupCoveredInQuery(group, normalizedQuery)) continue;
    const labelTokens = normalizeAsciiLower(group.labelFr)
      .split(/[\s,;()/'’"-]+/)
      .filter((t) => t.length >= 4);
    if (
      labelTokens.some(
        (lt) =>
          lt === normToken ||
          (lt.length >= 5 && normToken.length >= 5 && (lt.startsWith(normToken.slice(0, 5)) || normToken.startsWith(lt.slice(0, 5))))
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Détecte de façon algorithmique (zéro dictionnaire médical en dur) les termes significatifs
 * saisis par l'utilisateur (notamment les molécules DCI en `-ine`, `-ol`, etc. ou clauses non couvertes)
 * absents de l'équation PubMed finale.
 */
export function findMissingUserTermsInQuery(
  activeUserAxes: ReadonlyArray<{ readonly picoType: 'P' | 'I' | 'C' | 'O' | 'NOT'; readonly text: string }>,
  blocks: readonly PressAuditBlockInput[],
  pubmedQuery: string
): string[] {
  const normalizedQuery = normalizeAsciiLower(pubmedQuery);
  const missing: string[] = [];

  for (const axis of activeUserAxes) {
    if (!axis.text || !axis.text.trim()) continue;
    const rawClauses = axis.text
      .split(/[,;()]|\s+(?:ou|or|et|and)\s+/i)
      .map((c) => c.trim())
      .filter((c) => c.length > 2);

    const blockForAxis = blocks.find((b) => b.picoType === axis.picoType);
    const resolvedDescriptorsCount = blockForAxis ? blockForAxis.descriptors.length : 0;
    const axisGroups = blockForAxis?.structuredAxis?.groups ?? [];

    for (const clause of rawClauses) {
      const tokens = clause
        .split(/[\s/'’"-]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 6);

      const meaningfulTokens = tokens.filter((tok) => {
        const norm = normalizeAsciiLower(tok);
        return /^[a-z]+$/.test(norm) && !INPUT_TERM_NOISE_WORDS.has(norm);
      });

      if (meaningfulTokens.length === 0) continue;

      const clauseMatchedInQuery = meaningfulTokens.some((tok) => {
        const norm = normalizeAsciiLower(tok);
        const stem = norm.slice(0, 5);
        return (
          (stem.length >= 5 && normalizedQuery.includes(stem)) ||
          isTokenCoveredByResolvedGroups(norm, axisGroups, normalizedQuery)
        );
      });

      for (const tok of meaningfulTokens) {
        const norm = normalizeAsciiLower(tok);
        const stem = norm.slice(0, 5);
        const isInnLike = INN_OR_COGNATE_SUFFIX_RE.test(norm);

        if (
          isInnLike &&
          !normalizedQuery.includes(stem) &&
          !isTokenCoveredByResolvedGroups(norm, axisGroups, normalizedQuery)
        ) {
          if (!missing.some((m) => normalizeAsciiLower(m) === norm)) {
            missing.push(tok);
          }
        }
      }

      if (!clauseMatchedInQuery && resolvedDescriptorsCount < rawClauses.length) {
        const fallbackTok = meaningfulTokens.find((tok) => {
          const norm = normalizeAsciiLower(tok);
          return (
            !normalizedQuery.includes(norm.slice(0, 5)) &&
            !isTokenCoveredByResolvedGroups(norm, axisGroups, normalizedQuery)
          );
        });
        if (fallbackTok && !missing.some((m) => normalizeAsciiLower(m) === normalizeAsciiLower(fallbackTok))) {
          missing.push(fallbackTok);
        }
      }
    }
  }

  return missing;
}

function normalizeMeshTagToBaseDescriptor(rawTag: string): string {
  return rawTag
    .replace(/\[[^\]]+\]/g, '')
    .replace(/"/g, '')
    .split('/')[0]
    .trim()
    .toLowerCase();
}

/**
 * Détecte une collision booléenne I ∩ C (descripteur MeSH identique émis simultanément
 * sur l'axe Intervention I et sur l'axe Comparateur C actif).
 */
export function detectInterventionComparatorCollision(
  blocks: readonly PressAuditBlockInput[],
  compiledInventory?: readonly CompiledAxisInventory[]
): string[] {
  const iInv = compiledInventory?.find((inv) => inv.axis === 'I');
  const cInv = compiledInventory?.find((inv) => inv.axis === 'C');

  if (iInv && cInv) {
    const iMeshMap = new Map<string, string>();
    for (const tag of iInv.meshTermsEmitted) {
      const base = normalizeMeshTagToBaseDescriptor(tag);
      if (base) {
        const display = tag.replace(/\[[^\]]+\]/g, '').replace(/"/g, '').split('/')[0].trim();
        iMeshMap.set(base, display);
      }
    }
    const collisions: string[] = [];
    const seen = new Set<string>();
    for (const tag of cInv.meshTermsEmitted) {
      const base = normalizeMeshTagToBaseDescriptor(tag);
      if (base && iMeshMap.has(base) && !seen.has(base)) {
        seen.add(base);
        collisions.push(iMeshMap.get(base) || base);
      }
    }
    return collisions;
  }

  const iBlock = blocks.find((b) => b.picoType === 'I');
  const cBlock = blocks.find((b) => b.picoType === 'C');
  if (!iBlock || !cBlock) return [];

  const iSet = new Map<string, string>();
  for (const d of iBlock.descriptors) {
    if (d.descriptor && d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom') {
      iSet.set(d.descriptor.trim().toLowerCase(), d.descriptor.trim());
    }
  }
  const collisions: string[] = [];
  const seen = new Set<string>();
  for (const d of cBlock.descriptors) {
    if (d.descriptor && d.meshId && !d.meshId.startsWith('Concept-') && d.meshId !== 'Custom') {
      const norm = d.descriptor.trim().toLowerCase();
      if (iSet.has(norm) && !seen.has(norm)) {
        seen.add(norm);
        collisions.push(iSet.get(norm) || d.descriptor.trim());
      }
    }
  }
  return collisions;
}

/**
 * Calcule le statut PRESS officiel à 3 niveaux à partir du bilan technique déterministe
 * et des éventuelles alertes ⚠️ remontées par la revue qualitative IA.
 */
export function finalizePressStatus(
  pressReport: Pick<CritiqueReport, 'score' | 'pressBreakdown'>,
  qualitativeObservations: readonly AuditObservationEntry[],
  articleCount: number,
  hasActiveEmptyError = false
): { readonly pressStatus: PressStatusLevel; readonly pressAlertCount: number } {
  const breakdown = pressReport.pressBreakdown || [];
  const syntaxFailed = breakdown.some(
    (c) => c.id === 'syntax_integrity' && c.status === 'penalty'
  );
  const meshFailed = breakdown.some(
    (c) => c.id === 'mesh_coverage' && c.status === 'penalty'
  );
  const anyTechPenalty = breakdown.some((c) => c.status === 'penalty');

  if (articleCount === 0 || hasActiveEmptyError || syntaxFailed || meshFailed || anyTechPenalty) {
    return { pressStatus: 'revision_required', pressAlertCount: 1 };
  }

  const techWarnings = breakdown.filter((c) => c.status === 'warning').length;
  const aiWarnings = qualitativeObservations.filter(
    (obs) => normalizeAuditObservation(obs)?.severity === 'warning'
  ).length;
  const highVolumeAlert = articleCount > 2500 && !breakdown.some((c) => c.id === 'pubmed_volume' && c.status === 'warning') ? 1 : 0;

  const totalAlerts = techWarnings + aiWarnings + highVolumeAlert;
  if (totalAlerts > 0 || articleCount > 2500) {
    return {
      pressStatus: 'needs_refinement',
      pressAlertCount: Math.max(1, totalAlerts)
    };
  }

  return { pressStatus: 'compliant', pressAlertCount: 0 };
}

/**
 * Évalue la qualité PRESS de manière 100 % déterministe et explicable selon 5 contrôles objectifs :
 * 1. Couverture MeSH des axes cliniques actifs
 * 2. Couverture des termes saisis par l'utilisateur (molécules, sous-concepts)
 * 3. Intégrité syntaxique multi-bases PRISMA-S
 * 4. Volumétrie PubMed (alerte > 2 500 notices, erreur si 0)
 * 5. Conformité Cochrane sur C / NOT / filtres
 */
export function evaluatePressIndexDeterministic(input: PressAuditInput): CritiqueReport {
  const observations: AuditObservationItem[] = [];
  const recommendations: string[] = [];
  const breakdown: PressCriterionScore[] = [];

  // 1. Couverture MeSH / Concept-SCR officielle NLM sur les axes cliniques actifs (/25)
  const activeBlocks = input.blocks.filter(
    (b) => b.active !== false && b.structuredAxis?.active !== false
  );
  const coreBlocks = activeBlocks.filter((b) => b.picoType !== 'NOT');
  const axesWithOfficialMesh = coreBlocks.filter((b) => {
    const hasDescriptorOrScrId = b.descriptors.some((d) => {
      const id = (d.meshId || '').trim();
      if (!id) return false;
      if (/^[DC]\d+$/i.test(id)) return true;
      return !id.startsWith('Concept-') && id !== 'Custom';
    });
    if (hasDescriptorOrScrId) return true;
    const blockMeshId = (b.meshId || '').trim();
    if (blockMeshId === 'Concept-SCR' || /^C\d+$/i.test(blockMeshId)) return true;
    const hasStructuredScr = Boolean(
      b.structuredAxis?.groups.some(
        (g) =>
          !g.excludedByCochraneDefault &&
          (g.resolutionState === 'supplementary_concept' || g.scrTerms.length > 0)
      )
    );
    if (hasStructuredScr) return true;
    return Boolean(
      input.compiledInventory?.some(
        (inv) => inv.axis === b.picoType && inv.scrTermsEmitted.length > 0
      )
    );
  }).length;
  const expectedAxes = Math.max(1, input.activeCoreAxesCount, coreBlocks.length);

  let meshScore = 0;
  let meshStatus: PressCriterionScore['status'] = 'ok';
  let meshDetail = '';
  if (axesWithOfficialMesh === 0) {
    meshScore = 0;
    meshStatus = 'penalty';
    meshDetail = 'Aucun descripteur MeSH officiel NLM résolu sur les axes actifs.';
    observations.push({ severity: 'warning', text: meshDetail });
    recommendations.push('Précisez des termes cliniques reconnus pour activer les descripteurs MeSH officiels.');
  } else if (axesWithOfficialMesh < expectedAxes) {
    meshScore = Math.round((axesWithOfficialMesh / expectedAxes) * 25);
    meshStatus = 'warning';
    meshDetail = `${axesWithOfficialMesh} / ${expectedAxes} axe(s) actif(s) couverts par un descripteur MeSH NLM.`;
    observations.push({ severity: 'warning', text: meshDetail });
  } else {
    meshScore = 25;
    meshStatus = 'ok';
    meshDetail = `Tous les axes cliniques actifs (${axesWithOfficialMesh}) sont couverts par MeSH NLM.`;
    observations.push({ severity: 'ok', text: meshDetail });
  }
  breakdown.push({
    id: 'mesh_coverage',
    label: 'Couverture MeSH',
    score: meshScore,
    maxScore: 25,
    status: meshStatus,
    detail: meshDetail
  });

  // 2. Couverture des termes saisis par l'utilisateur + richesse lexicale [tiab]/[tw] (/20)
  const axesForCoverage =
    input.activeUserAxes ??
    input.blocks
      .filter((b) => Boolean(b.originalText?.trim()))
      .map((b) => ({ picoType: b.picoType, text: b.originalText || '' }));

  const missingUserTerms = findMissingUserTermsInQuery(
    axesForCoverage,
    input.blocks,
    input.pubmedQuery
  );
  const freeTagCount = (input.pubmedQuery.match(/\[(?:tiab|tw)\]/gi) || []).length;
  const lexicalCount = Math.max(input.totalSynonyms, freeTagCount);

  let termsScore = 20;
  let termsStatus: PressCriterionScore['status'] = 'ok';
  let termsDetail = '';
  if (missingUserTerms.length > 0) {
    termsScore = 10;
    termsStatus = 'warning';
    termsDetail = `Terme(s) saisi(s) absent(s) de l'équation finale : ${missingUserTerms.join(', ')}.`;
    observations.push({ severity: 'warning', text: termsDetail });
    recommendations.push(`Ajoutez en texte libre [tiab]/[tw] les termes manquants (${missingUserTerms.join(', ')}) ou séparez-les sur l'axe concerné.`);
  } else if (lexicalCount < 2) {
    termsScore = 14;
    termsStatus = 'warning';
    termsDetail = 'Couverture synonymique restreinte (< 2 variantes [tiab]/[tw]).';
    observations.push({ severity: 'warning', text: termsDetail });
    recommendations.push('Ajoutez des variantes [tiab] en colonne gauche pour limiter le silence documentaire.');
  } else {
    termsScore = 20;
    termsStatus = 'ok';
    termsDetail = `Termes saisis couverts et enrichis (${lexicalCount} variantes [tiab]/[tw]).`;
    observations.push({ severity: 'ok', text: termsDetail });
  }
  breakdown.push({
    id: 'input_terms_coverage',
    label: 'Couverture des termes saisis',
    score: termsScore,
    maxScore: 20,
    status: termsStatus,
    detail: termsDetail
  });

  // 3. Intégrité syntaxique multi-bases PRISMA-S (/20)
  const syntaxDefects = collectSyntaxDefectsForPress(
    input.pubmedQuery,
    input.embaseQuery,
    input.cochraneQuery
  );
  const syntaxScore = syntaxDefects.length === 0 ? 20 : Math.max(0, 20 - syntaxDefects.length * 10);
  const syntaxStatus: PressCriterionScore['status'] = syntaxDefects.length === 0 ? 'ok' : 'penalty';
  const syntaxDetail =
    syntaxDefects.length === 0
      ? 'Équilibre parenthèses/guillemets et syntaxe multi-bases conformes.'
      : syntaxDefects.join(' ; ');
  if (syntaxDefects.length > 0) {
    observations.push({ severity: 'warning', text: `Anomalie syntaxique : ${syntaxDetail}` });
    recommendations.push('Recalculez l\'équation depuis la colonne MeSH ou corrigez la syntaxe manuelle.');
  } else {
    observations.push({ severity: 'ok', text: syntaxDetail });
  }
  breakdown.push({
    id: 'syntax_integrity',
    label: 'Syntaxe PRISMA-S',
    score: syntaxScore,
    maxScore: 20,
    status: syntaxStatus,
    detail: syntaxDetail
  });

  // 4. Volumétrie PubMed (alerte ⚠️ > 2 500 notices, erreur ❌ si 0) (/20)
  let volScore = 20;
  let volStatus: PressCriterionScore['status'] = 'ok';
  let volDetail = '';
  if (input.articleCount === 0) {
    volScore = 0;
    volStatus = 'penalty';
    volDetail = 'Silence documentaire (0 notice PubMed identifiée).';
    observations.push({ severity: 'warning', text: volDetail });
    recommendations.push('Désactivez un axe restrictif (C ou NOT) ou passez en profil Haute sensibilité.');
  } else if (input.articleCount < 15) {
    volScore = 14;
    volStatus = 'warning';
    volDetail = `Volume très restreint (${input.articleCount} notice(s)) : risque de perte d'études éligibles.`;
    observations.push({ severity: 'warning', text: volDetail });
    recommendations.push('Vérifiez l\'absence de contrainte excessive (Comparateur C, Outcome O ou exclusion NOT).');
  } else if (input.articleCount > 2500) {
    volScore = input.articleCount > 20000 ? 10 : 20;
    volStatus = 'warning';
    volDetail = `Volume élevé (${input.articleCount.toLocaleString('fr-FR')} notices > 2 500) : envisagez un affinage pour le dépouillement.`;
    observations.push({ severity: 'warning', text: volDetail });
    recommendations.push('Précisez les critères ou activez un filtre méthodologique dans l\'affinage expert si le volume dépasse vos capacités de lecture.');
  } else {
    volScore = 20;
    volStatus = 'ok';
    volDetail = `Volume maîtrisé (${input.articleCount.toLocaleString('fr-FR')} notices ≤ 2 500).`;
    observations.push({ severity: 'ok', text: volDetail });
  }
  breakdown.push({
    id: 'pubmed_volume',
    label: 'Volume PubMed',
    score: volScore,
    maxScore: 20,
    status: volStatus,
    detail: volDetail
  });

  // 5. Conformité Cochrane sur C / NOT / filtres (/15)
  let cochranePenalty = 0;
  const cochraneNotes: string[] = [];
  const hasCompiledC = coreBlocks.some((b) => b.picoType === 'C');
  const hasStrictHumansInQuery =
    Boolean(input.hasStrictHumansFilter) ||
    /"Humans"\[(?:mh|Mesh)\]/i.test(input.pubmedQuery) &&
      !/NOT\s*\(\s*"Animals"\[Mesh\]\s+NOT\s+"Humans"\[Mesh\]\s*\)/i.test(input.pubmedQuery);

  if (input.hasActiveComparator && hasCompiledC && input.articleCount < 25) {
    cochranePenalty += 5;
    cochraneNotes.push('Comparateur C actif en AND avec volume < 25 (risque de silence Cochrane).');
  }
  if (input.hasActiveNot && input.articleCount < 50) {
    cochranePenalty += 5;
    cochraneNotes.push('Exclusion NOT active avec volume < 50 (risque d\'exclusion d\'études mixtes).');
  }
  if (hasStrictHumansInQuery) {
    cochranePenalty += 5;
    cochraneNotes.push('Filtre "Humans"[mh] strict : privilégier l\'exclusion animale non destructive Cochrane.');
  }

  const icCollisions =
    input.hasActiveComparator && hasCompiledC
      ? detectInterventionComparatorCollision(input.blocks, input.compiledInventory)
      : [];
  if (icCollisions.length > 0) {
    cochranePenalty += 10;
    const collisionMsg = `Collision booléenne I ∩ C : descripteur(s) MeSH générique(s) partagé(s) entre Intervention et Comparateur (${icCollisions.join(', ')}), ce qui neutralise l'axe C.`;
    cochraneNotes.push(collisionMsg);
    observations.push({ severity: 'warning', text: collisionMsg });
  }

  const cochraneScore = Math.max(0, 15 - cochranePenalty);
  const cochraneStatus: PressCriterionScore['status'] =
    cochranePenalty >= 10 ? 'penalty' : cochranePenalty > 0 ? 'warning' : 'ok';
  const cochraneDetail =
    cochraneNotes.length > 0
      ? cochraneNotes.join(' ')
      : 'Gestion des axes C/NOT et des filtres conforme aux recommandations Cochrane.';
  if (cochranePenalty > 0) {
    recommendations.push(cochraneDetail);
  }
  breakdown.push({
    id: 'cochrane_c_not',
    label: 'Conformité Cochrane',
    score: cochraneScore,
    maxScore: 15,
    status: cochraneStatus,
    detail: cochraneDetail
  });

  const totalScore = Math.min(100, Math.max(0, meshScore + termsScore + syntaxScore + volScore + cochraneScore));
  const preliminaryReport = { score: totalScore, pressBreakdown: breakdown };
  const { pressStatus, pressAlertCount } = finalizePressStatus(
    preliminaryReport,
    observations,
    input.articleCount,
    false
  );

  return {
    score: totalScore,
    observations,
    recommendations,
    pressBreakdown: breakdown,
    pressStatus,
    pressAlertCount,
    source: 'rules',
    evaluatorModel: 'Contrôles PRESS (Déterministe)'
  };
}
