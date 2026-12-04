/**
 * Service de génération et de modélisation du flux PRISMA 2020
 * Conforme aux standards internationaux (Page MJ, et al. BMJ 2021;372:n71)
 * et aux exigences des revues systématiques de la littérature.
 */

import type { CorpusDeduplicationStats } from './studyRecordTypes';
import type { StudyDesignType } from './localAiService';
import type { MappedBlock, PipelineSettings } from './multiAgentWorkflow';
import { formatPharmaFreshnessMonth } from './pharmaExpansionService';
import { isPecoExposureReview } from './prosperoService';

export interface PrismaFlowData {
  identification: {
    pubmedHits: number;
    pubmedLoadedCount?: number;
    pubmedUnloadedCount?: number;
    loadedRawTotal?: number;
    embaseEstimatedHits: number;
    cochraneEstimatedHits: number;
    cochraneReviewsHits?: number;
    cochraneCentralHits?: number;
    otherRisHits?: number;
    registersHits?: number;
    databasesTotal?: number;
    uniqueRecordsAfterDedup?: number;
    totalIdentified: number;
    duplicatesRemoved: number;
  };
  screening: {
    recordsScreened: number;
    recordsPending?: number;
    recordsExcluded: number;
    reasonsScreening: string[];
  };
  eligibility: {
    fullTextAssessed: number;
    pendingFullText?: number;
    fullTextExcluded: number;
    exclusionBreakdown: Array<{ reason: string; count: number }>;
    fullTextExclusionBreakdown?: Array<{ reason: string; count: number }>;
  };
  included: {
    studiesIncluded: number;
    meshDescriptorsUsed: number;
  };
}

import { ScreenedArticle, computeScreeningMetrics } from './agentScreener';

export type PrismaReportLocale = 'fr' | 'en';

export function getUnspecifiedExclusionReasonLabel(locale: PrismaReportLocale = 'fr'): string {
  return locale === 'en' ? 'Reason not specified' : 'Motif non précisé';
}

/**
 * Réconcilie arithmétiquement la ventilation des motifs d'exclusion par rapport au total d'exclus :
 * - Regroupe tout motif vide/absent dans « Motif non précisé » (FR) / « Reason not specified » (EN).
 * - Fusionne les libellés identiques après trim.
 * - Ajoute tout écart résiduel (`totalExcluded - sum`) dans le bucket « Motif non précisé » / « Reason not specified »
 *   afin de garantir strictement `sum(counts) === totalExcluded`.
 */
export function reconcileExclusionBreakdown(
  breakdown: ReadonlyArray<{ readonly reason?: string | null; readonly count: number }> | undefined,
  totalExcluded: number,
  locale: PrismaReportLocale = 'fr'
): Array<{ reason: string; count: number }> {
  const safeTotal = Number.isFinite(totalExcluded) ? Math.max(0, Math.floor(totalExcluded)) : 0;
  if (safeTotal === 0) return [];

  const fallbackLabel = getUnspecifiedExclusionReasonLabel(locale);
  const counts = new Map<string, number>();

  for (const item of breakdown || []) {
    if (!item || !Number.isFinite(item.count) || item.count <= 0) continue;
    const count = Math.floor(item.count);
    const trimmed = typeof item.reason === 'string' ? item.reason.trim() : '';
    const label = trimmed.length > 0 ? trimmed : fallbackLabel;
    counts.set(label, (counts.get(label) ?? 0) + count);
  }

  let accounted = 0;
  for (const c of counts.values()) {
    accounted += c;
  }

  if (accounted < safeTotal) {
    const missing = safeTotal - accounted;
    counts.set(fallbackLabel, (counts.get(fallbackLabel) ?? 0) + missing);
  }

  const localeTag = locale === 'en' ? 'en' : 'fr';
  return Array.from(counts.entries())
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => {
      const aFallback = a.reason === fallbackLabel ? 1 : 0;
      const bFallback = b.reason === fallbackLabel ? 1 : 0;
      if (aFallback !== bFallback) return aFallback - bFallback;
      return b.count - a.count || a.reason.localeCompare(b.reason, localeTag);
    });
}

function formatDuplicatesRemovedFr(count: number): string {
  const formatted = count.toLocaleString('fr-FR');
  return count <= 1 ? `${formatted} doublon éliminé` : `${formatted} doublons éliminés`;
}

export function generatePrismaSummaryData(
  liveResult: { readonly count?: number } | null | undefined,
  mappedBlocks: readonly unknown[],
  _pico?: { p: string; i: string; c: string; o: string },
  customScreenedArticles?: ScreenedArticle[],
  deduplicationStats?: CorpusDeduplicationStats,
  locale: PrismaReportLocale = 'fr'
): PrismaFlowData {
  const pubmedRaw = deduplicationStats?.rawBySource.pubmed ?? 0;
  const pubmedHits = Math.max(liveResult?.count || 0, pubmedRaw);
  const pubmedLoadedCount = deduplicationStats
    ? deduplicationStats.rawBySource.pubmed
    : customScreenedArticles
      ? customScreenedArticles.filter(
          (a) => !a.sources || a.sources.length === 0 || a.sources.includes('pubmed')
        ).length
      : pubmedHits;
  const pubmedUnloadedCount = Math.max(0, pubmedHits - pubmedLoadedCount);
  const embaseHits = deduplicationStats?.rawBySource.embase ?? 0;
  const cochraneReviewsHits = deduplicationStats?.rawBySource.cochrane_reviews ?? 0;
  const cochraneCentralHits = deduplicationStats?.rawBySource.cochrane_central ?? 0;
  const cochraneHits = cochraneReviewsHits + cochraneCentralHits;
  const otherRisHits = deduplicationStats?.rawBySource.other_ris ?? 0;
  const registersHits = deduplicationStats?.totalIdentifiedRegisters ?? 0;
  const duplicatesRemoved = deduplicationStats?.duplicatesRemoved ?? 0;
  const totalIdentified = pubmedHits + embaseHits + cochraneHits + otherRisHits;
  const loadedRawTotal = pubmedLoadedCount + embaseHits + cochraneHits + otherRisHits;
  const databasesTotal = Math.max(0, totalIdentified - registersHits);
  const uniqueRecordsAfterDedup =
    deduplicationStats?.uniqueCorpusCount ??
    (customScreenedArticles ? customScreenedArticles.length : pubmedHits);
  const meshCount = mappedBlocks?.length || 0;

  // Si l'IA ou le lecteur a dépouillé des articles
  if (customScreenedArticles && customScreenedArticles.length > 0) {
    const metrics = computeScreeningMetrics(customScreenedArticles, locale);
    const reconciledBreakdown = reconcileExclusionBreakdown(
      metrics.exclusionBreakdown,
      metrics.totalExcluded,
      locale
    );

    return {
      identification: {
        pubmedHits,
        pubmedLoadedCount,
        pubmedUnloadedCount,
        loadedRawTotal,
        embaseEstimatedHits: embaseHits,
        cochraneEstimatedHits: cochraneHits,
        cochraneReviewsHits,
        cochraneCentralHits,
        otherRisHits,
        registersHits,
        databasesTotal,
        uniqueRecordsAfterDedup,
        totalIdentified,
        duplicatesRemoved,
      },
      screening: {
        recordsScreened: metrics.totalScreened,
        recordsPending: metrics.totalPending,
        recordsExcluded: metrics.totalExcluded,
        reasonsScreening: reconciledBreakdown.map(b => b.reason)
      },
      eligibility: {
        fullTextAssessed: metrics.totalIncluded + metrics.totalMaybe,
        pendingFullText: metrics.totalMaybe,
        fullTextExcluded: 0,
        exclusionBreakdown: reconciledBreakdown
      },
      included: {
        studiesIncluded: metrics.totalIncluded,
        meshDescriptorsUsed: meshCount,
      }
    };
  }

  // Par défaut : aucun screening automatique, tout est identifié et prêt pour le dépouillement IA
  return {
    identification: {
      pubmedHits,
      pubmedLoadedCount,
      pubmedUnloadedCount,
      loadedRawTotal,
      embaseEstimatedHits: embaseHits,
      cochraneEstimatedHits: cochraneHits,
      cochraneReviewsHits,
      cochraneCentralHits,
      otherRisHits,
      registersHits,
      databasesTotal,
      uniqueRecordsAfterDedup,
      totalIdentified,
      duplicatesRemoved,
    },
    screening: {
      recordsScreened: 0,
      recordsPending: 0,
      recordsExcluded: 0,
      reasonsScreening: []
    },
    eligibility: {
      fullTextAssessed: 0,
      pendingFullText: 0,
      fullTextExcluded: 0,
      exclusionBreakdown: []
    },
    included: {
      studiesIncluded: 0,
      meshDescriptorsUsed: meshCount,
    }
  };
}

function buildPharmaExpansionMethodologyNote(
  mappedBlocks?: readonly MappedBlock[],
  locale: PrismaReportLocale = 'fr'
): string {
  if (!mappedBlocks || mappedBlocks.length === 0) {
    return '';
  }

  const allExpandedInns: string[] = [];
  const seenExpanded = new Set<string>();
  const customTerms: string[] = [];
  const seenCustom = new Set<string>();
  const meshUis: string[] = [];
  const seenUi = new Set<string>();
  let snapshotDateRaw = '';

  const collectTerms = (terms?: readonly string[]) => {
    for (const t of terms ?? []) {
      const clean = t.trim().toLowerCase();
      if (clean && !seenExpanded.has(clean)) {
        seenExpanded.add(clean);
        allExpandedInns.push(clean);
      }
    }
  };
  const collectMeta = (meta?: {
    readonly meshUi: string;
    readonly scope: 'FR_BDPM';
    readonly generatedAt: string;
    readonly customTerms?: readonly string[];
  }) => {
    if (!meta) return;
    if (meta.meshUi && !seenUi.has(meta.meshUi)) {
      seenUi.add(meta.meshUi);
      meshUis.push(meta.meshUi);
    }
    if (!snapshotDateRaw && meta.generatedAt) {
      snapshotDateRaw = meta.generatedAt;
    }
    for (const ct of meta.customTerms ?? []) {
      const clean = ct.trim().toLowerCase();
      if (clean && !seenCustom.has(clean)) {
        seenCustom.add(clean);
        customTerms.push(clean);
      }
    }
  };

  for (const block of mappedBlocks) {
    if (block.structuredAxis && block.structuredAxis.groups.length > 0) {
      for (const group of block.structuredAxis.groups) {
        if (group.expandedInnTerms && group.expandedInnTerms.length > 0) {
          collectTerms(group.expandedInnTerms);
          collectMeta(group.innExpansionMeta);
        }
      }
    }
    if (block.expandedInnTerms && block.expandedInnTerms.length > 0) {
      collectTerms(block.expandedInnTerms);
      collectMeta(block.innExpansionMeta);
    }
  }

  if (allExpandedInns.length === 0) {
    return '';
  }

  const snapshotMonth = snapshotDateRaw
    ? formatPharmaFreshnessMonth(snapshotDateRaw)
    : locale === 'en'
      ? 'undated snapshot'
      : 'date non précisée';
  const frInns = allExpandedInns.filter((t) => !seenCustom.has(t));

  if (locale === 'en') {
    const frPart =
      frInns.length > 0
        ? ` Pharmacological class expansion (ANSM/BDPM French marketed INN snapshot, ${snapshotMonth}${meshUis.length > 0 ? `, MeSH ${meshUis.join(', ')}` : ''}): exact free-text English INNs added inside the class OR block (${frInns.join(', ')}).`
        : '';
    const customPart =
      customTerms.length > 0
        ? ` Manual non-France INN additions: ${customTerms.join(', ')}.`
        : '';
    return `\n\nPharmacological class expansion (PRISMA-S transparency):${frPart}${customPart}`;
  }

  const frPart =
    frInns.length > 0
      ? ` En complément des descripteurs de classes pharmacologiques MeSH${meshUis.length > 0 ? ` (${meshUis.join(', ')})` : ''}, les dénominations communes internationales (DCI) en anglais correspondant aux spécialités commercialisées en France (référentiel officiel ANSM/BDPM, instantané ${snapshotMonth}) ont été ajoutées en texte libre exact ([tiab] / :ti,ab,kw, sans troncature) au sein du bloc OR de la classe : ${frInns.join(', ')}.`
      : '';
  const customPart =
    customTerms.length > 0
      ? ` Ajouts manuels complémentaires hors périmètre France : ${customTerms.join(', ')}.`
      : '';
  return `\n\nExpansion pharmacologique par DCI (traçabilité PRISMA-S) :${frPart}${customPart}`;
}

export function generateThesisMethodologyText(
  pico: { p: string; i: string; c: string; o: string; not?: string },
  pubmedQuery: string,
  embaseQuery: string,
  prisma: PrismaFlowData,
  inclusionCriteria?: string[],
  exclusionCriteria?: string[],
  cochraneQuery?: string,
  locale: PrismaReportLocale = 'fr',
  includedDesignCounts?: Partial<Record<StudyDesignType, number>>,
  prosperoId?: string,
  settings?: PipelineSettings,
  mappedBlocks?: readonly MappedBlock[]
): string {
  const dateStr = new Date().toLocaleDateString('fr-FR', { year: 'numeric', month: 'long', day: 'numeric' });
  const pendingFullText = prisma.eligibility.pendingFullText ?? 0;
  const reconciledScreeningBreakdown = reconcileExclusionBreakdown(
    prisma.eligibility.exclusionBreakdown,
    prisma.screening.recordsExcluded,
    locale
  );
  const screeningReasonsBlock = reconciledScreeningBreakdown
    .map(item => `     * ${item.reason} (n = ${item.count})`)
    .join('\n');

  const reconciledFullTextBreakdown =
    prisma.eligibility.fullTextExclusionBreakdown !== undefined
      ? reconcileExclusionBreakdown(
          prisma.eligibility.fullTextExclusionBreakdown,
          prisma.eligibility.fullTextExcluded,
          locale
        )
      : [];
  const fullTextReasonsBlock = reconciledFullTextBreakdown
    .map(item => `     * ${item.reason} (n = ${item.count})`)
    .join('\n');

  const embaseSection = embaseQuery && embaseQuery.trim().length > 0
    ? embaseQuery
    : 'Non renseignée dans cet export.';

  const cochraneSection = cochraneQuery && cochraneQuery.trim().length > 0
    ? `\n\nÉquation de recherche Cochrane CENTRAL :\n${cochraneQuery}`
    : '';

  const hasPubmed = prisma.identification.pubmedHits > 0;
  const hasEmbase = prisma.identification.embaseEstimatedHits > 0;
  const hasCochrane = prisma.identification.cochraneEstimatedHits > 0;
  const hasOtherRis = (prisma.identification.otherRisHits ?? 0) > 0;
  const registersHits = prisma.identification.registersHits ?? 0;
  const pubmedLoadedCount = prisma.identification.pubmedLoadedCount ?? prisma.identification.pubmedHits;
  const pubmedUnloadedCount =
    prisma.identification.pubmedUnloadedCount ??
    Math.max(0, prisma.identification.pubmedHits - pubmedLoadedCount);
  const isPartialPubmed = pubmedUnloadedCount > 0;
  const loadedRawTotal =
    prisma.identification.loadedRawTotal ??
    (pubmedLoadedCount +
      prisma.identification.embaseEstimatedHits +
      prisma.identification.cochraneEstimatedHits +
      (prisma.identification.otherRisHits ?? 0));
  const uniqueAfterDedup =
    prisma.identification.uniqueRecordsAfterDedup ??
    Math.max(0, loadedRawTotal - prisma.identification.duplicatesRemoved);
  const pendingScreening = prisma.screening.recordsPending ?? 0;

  let databasesParagraph = '';
  if (!hasEmbase && !hasCochrane && !hasOtherRis) {
    databasesParagraph =
      "La base de données PubMed / MEDLINE (National Library of Medicine) a été interrogée. L'équation combine les descripteurs contrôlés MeSH et les termes libres correspondants dans le titre et le résumé [TiAb], reliés par les opérateurs booléens AND, OR et NOT. Les équations traduites pour Embase (Elsevier) et Cochrane CENTRAL sont fournies ci-dessous pour une extension multi-bases.";
  } else {
    const queriedDbs = [
      ...(hasPubmed ? ['PubMed / MEDLINE (National Library of Medicine)'] : []),
      ...(hasEmbase ? ['Embase (Elsevier)'] : []),
      ...(hasCochrane ? ['Cochrane Library (Reviews & CENTRAL)'] : []),
      ...(hasOtherRis ? ['Imports bibliographiques complémentaires (.ris)'] : [])
    ];
    const joinedDbs =
      queriedDbs.length <= 1
        ? queriedDbs[0] || 'PubMed / MEDLINE (National Library of Medicine)'
        : queriedDbs.length === 2
          ? `${queriedDbs[0]} et ${queriedDbs[1]}`
          : `${queriedDbs.slice(0, -1).join(', ')} et ${queriedDbs[queriedDbs.length - 1]}`;
    const remainingNote =
      !hasEmbase
        ? " L'équation traduite pour Embase (Elsevier) est fournie ci-dessous pour une extension ultérieure."
        : !hasCochrane
          ? " L'équation traduite pour Cochrane CENTRAL est fournie ci-dessous pour une extension ultérieure."
          : '';
    databasesParagraph = `Les bases de données ${joinedDbs} ont été interrogées. Les équations combinent les descripteurs contrôlés (MeSH pour PubMed/Cochrane${hasEmbase ? ', Emtree pour Embase' : ''}) et les termes libres correspondants dans le titre et le résumé [TiAb], reliés par les opérateurs booléens AND, OR et NOT.${remainingNote}`;
  }

  const identificationDetailLines: string[] = [
    isPartialPubmed
      ? `   - PubMed / MEDLINE : ${prisma.identification.pubmedHits.toLocaleString('fr-FR')} références (${pubmedLoadedCount.toLocaleString('fr-FR')} chargées en aperçu ; ${pubmedUnloadedCount.toLocaleString('fr-FR')} non chargées)`
      : `   - PubMed / MEDLINE : ${prisma.identification.pubmedHits.toLocaleString('fr-FR')} références`,
    `   - Embase (Elsevier) : ${prisma.identification.embaseEstimatedHits.toLocaleString('fr-FR')} références`
  ];
  if ((prisma.identification.cochraneReviewsHits ?? 0) > 0 || (prisma.identification.cochraneCentralHits ?? 0) > 0) {
    identificationDetailLines.push(
      `   - Cochrane Reviews : ${(prisma.identification.cochraneReviewsHits ?? 0).toLocaleString('fr-FR')} références`,
      `   - Cochrane CENTRAL : ${(prisma.identification.cochraneCentralHits ?? 0).toLocaleString('fr-FR')} références`
    );
  } else {
    identificationDetailLines.push(
      `   - Cochrane Library : ${prisma.identification.cochraneEstimatedHits.toLocaleString('fr-FR')} références`
    );
  }
  if (hasOtherRis) {
    identificationDetailLines.push(
      `   - Autres sources RIS : ${(prisma.identification.otherRisHits ?? 0).toLocaleString('fr-FR')} références`
    );
  }
  if (registersHits > 0) {
    identificationDetailLines.push(
      `   - Ventilation PRISMA 2020 : ${(prisma.identification.databasesTotal ?? Math.max(0, prisma.identification.totalIdentified - registersHits)).toLocaleString('fr-FR')} en bases de données + ${registersHits.toLocaleString('fr-FR')} en registres d'essais`
    );
  }
  identificationDetailLines.push(
    `   - Total brut identifié : ${prisma.identification.totalIdentified.toLocaleString('fr-FR')} références`
  );
  if (isPartialPubmed) {
    identificationDetailLines.push(
      `   - Corpus chargé localement : ${loadedRawTotal.toLocaleString('fr-FR')} chargées sur ${prisma.identification.totalIdentified.toLocaleString('fr-FR')} identifiées (${pubmedUnloadedCount.toLocaleString('fr-FR')} notices PubMed non chargées en aperçu)`
    );
  }

  const includedRegistryCount = Math.max(0, includedDesignCounts?.trial_registry ?? 0);
  const includedOtherCount = Math.max(0, includedDesignCounts?.other ?? 0);

  const defaultExclusionBullets = [
    ...(pico.not ? [`Critère d'exclusion clinique spécifique (Axe NOT) : ${pico.not}`] : []),
    includedRegistryCount > 0
      ? 'Études hors périmètre clinique, résumés de congrès isolés sans article complet et éditoriaux d\'opinion (les registres/protocoles d\'essais en cours recensés à titre indicatif sont distingués hors grille d\'évaluation des biais)'
      : 'Études hors périmètre clinique, résumés de congrès isolés sans article complet, éditoriaux d\'opinion et protocoles sans résultats exploitables',
    'Modèles précliniques exclusivement animaux ou in vitro / cellulaires'
  ].map((line) => `   - ${line.trim()}`).join('\n');

  const sectionBCoherenceParts: string[] = [];
  if (includedRegistryCount > 0) {
    sectionBCoherenceParts.push(
      includedRegistryCount === 1
        ? '1 registre/protocole d\'essai'
        : `${includedRegistryCount} registres/protocoles d'essai`
    );
  }
  if (includedOtherCount > 0) {
    sectionBCoherenceParts.push(
      includedOtherCount === 1
        ? '1 revue narrative/recommandation/autre'
        : `${includedOtherCount} revues narratives/recommandations/autres`
    );
  }
  const sectionBCoherenceNote =
    sectionBCoherenceParts.length > 0
      ? `\n\n3. Note de cohérence méthodologique (sélection après tri titre/résumé) :\n   - La sélection actuelle comporte ${sectionBCoherenceParts.join(' et ')} classé(s) hors grille d'évaluation des biais (N/A) ; leur maintien ou exclusion définitive devra être confirmé lors de la lecture sur texte intégral conformément au protocole retenu.`
      : '';

  const dedupLine = isPartialPubmed
    ? `   - ${formatDuplicatesRemovedFr(prisma.identification.duplicatesRemoved)} sur le corpus chargé (${loadedRawTotal.toLocaleString('fr-FR')} chargées → ${uniqueAfterDedup.toLocaleString('fr-FR')} uniques)`
    : `   - ${formatDuplicatesRemovedFr(prisma.identification.duplicatesRemoved)}`;

  const screenedLine = pendingScreening > 0
    ? `   - ${prisma.screening.recordsScreened.toLocaleString('fr-FR')} références examinées (${pendingScreening.toLocaleString('fr-FR')} en attente)`
    : `   - ${prisma.screening.recordsScreened.toLocaleString('fr-FR')} références examinées`;

  const cleanProsperoId = (prosperoId || '').trim();
  const prosperoHeaderLine = cleanProsperoId
    ? `\nEnregistrement PROSPERO : ${cleanProsperoId}`
    : '';
  const prosperoSectionALine = cleanProsperoId
    ? `\n• Enregistrement du protocole (PRISMA 2020, item 24) : PROSPERO [${cleanProsperoId}]`
    : '';

  const isPeco = isPecoExposureReview(settings);
  const activeFilters = settings?.filters ?? [];
  const hasComparator = (pico.c || '').trim().length > 0;
  const hasLanguageRestriction = /\[(?:la|lang|language)\]/i.test(pubmedQuery || '');
  const isRctOnly = activeFilters.includes('rct');
  const includeSystematic =
    activeFilters.includes('systematic') || (includedDesignCounts?.review ?? 0) > 0;

  const comparatorDisplay = hasComparator
    ? pico.c.trim()
    : 'Aucun comparateur spécifié (revue sans groupe contrôle)';
  const researchQuestionText = hasComparator
    ? `Chez les patients présentant [${pico.p || 'la pathologie'}], quel est l'effet ou l'association de [${pico.i || "l'intervention ou l'exposition"}] comparé à [${pico.c.trim()}] sur [${pico.o || 'les critères de jugement'}] ?`
    : `Chez les patients présentant [${pico.p || 'la pathologie'}], quel est l'effet ou l'association de [${pico.i || "l'intervention ou l'exposition"}] sur [${pico.o || 'les critères de jugement'}] ?`;

  const studyDesignInclusionLine = isRctOnly
    ? 'Études cliniques contrôlées randomisées (ECR) répondant au cadrage PICO/PECO défini ci-dessus'
    : isPeco
      ? 'Études observationnelles / étiologiques non randomisées répondant au cadrage PECO défini ci-dessus'
      : 'Études cliniques originales répondant au cadrage PICO/PECO défini ci-dessus (essais contrôlés, cohortes ou études comparatives selon la question clinique)';

  const languageEligibilityLine = hasLanguageRestriction
    ? 'Restrictions linguistiques appliquées dans la stratégie de recherche ([la]/[lang])'
    : 'Aucune restriction linguistique appliquée à la stratégie de recherche documentaire';

  const robSectionLines: string[] = [];
  if (isPeco) {
    if (isRctOnly) {
      robSectionLines.push(
        '• Pour les essais contrôlés randomisés : Outil Cochrane RoB 2 (Risk of Bias 2) évaluant 5 domaines (processus de randomisation, déviation des interventions, données manquantes, mesure du critère de jugement, sélection des résultats rapportés).'
      );
    }
    robSectionLines.push(
      '• Pour les études observationnelles / d\'exposition : Outil ROBINS-E / ROBINS-I (Risk Of Bias In Non-randomized Studies of Exposures / Interventions).'
    );
  } else if (isRctOnly) {
    robSectionLines.push(
      '• Pour les essais contrôlés randomisés : Outil Cochrane RoB 2 (Risk of Bias 2) évaluant 5 domaines (processus de randomisation, déviation des interventions, données manquantes, mesure du critère de jugement, sélection des résultats rapportés).'
    );
  } else {
    robSectionLines.push(
      '• Pour les essais contrôlés randomisés : Outil Cochrane RoB 2 (Risk of Bias 2) évaluant 5 domaines (processus de randomisation, déviation des interventions, données manquantes, mesure du critère de jugement, sélection des résultats rapportés).',
      '• Pour les études non randomisées : Outil ROBINS-I (Risk Of Bias In Non-randomized Studies of Interventions).'
    );
  }
  if (includeSystematic) {
    robSectionLines.push('• Pour les revues systématiques : Grille AMSTAR 2.');
  }

  const pharmaExpansionNote = buildPharmaExpansionMethodologyNote(mappedBlocks, locale);

  return `========================================================================
CHAPITRE : MATÉRIEL ET MÉTHODES — REVUE SYSTÉMATIQUE DE LA LITTÉRATURE
Protocole méthodologique : Standards PRISMA 2020 & Guide Cochrane
Date de réalisation : ${dateStr}${prosperoHeaderLine}
========================================================================

A. CADRAGE ET QUESTION DE RECHERCHE CLINIQUE (MODÈLE PICO / PECO)
------------------------------------------------------------------------
• Population (P)                  : ${pico.p || 'Non spécifiée'}
• Intervention / Exposition (I/E) : ${pico.i || 'Non spécifiée'}
• Comparateur (C)                 : ${comparatorDisplay}
• Outcome (O)                     : ${pico.o || 'Critère de jugement principal et secondaire'}
• Exclusion (NOT)                 : ${pico.not || 'Aucun critère clinique spécifique'}${prosperoSectionALine}

Question de recherche formulée :
"${researchQuestionText}"
${pico.not ? `Critères formels d'exclusion clinique : [${pico.not}]\n` : ''}

B. CRITÈRES D'ÉLIGIBILITÉ
------------------------------------------------------------------------
1. Critères d'inclusion :
${(inclusionCriteria && inclusionCriteria.length > 0) 
  ? inclusionCriteria.map(c => `   - ${c}`).join('\n') 
  : `   - ${studyDesignInclusionLine}
   - Population cible (P) : ${pico.p || 'Selon définition clinique du protocole'}
   - Intervention / Exposition ciblée (I/E) : ${pico.i || 'Selon définition clinique du protocole'}
${hasComparator ? `   - Comparateur (C) : ${pico.c.trim()}\n` : ''}   - Critère de jugement (O) : ${pico.o || "Outcomes principaux d'efficacité ou de sécurité"}
   - ${languageEligibilityLine}`}

2. Critères d'exclusion :
${(exclusionCriteria && exclusionCriteria.length > 0) 
  ? exclusionCriteria.map(c => `   - ${c.trim()}`).join('\n') 
  : defaultExclusionBullets}${sectionBCoherenceNote}


C. STRATÉGIE DE RECHERCHE DOCUMENTAIRE
------------------------------------------------------------------------
${databasesParagraph}${pharmaExpansionNote}

Équation de recherche PubMed :
${pubmedQuery}

Équation de recherche Embase :
${embaseSection}${cochraneSection}


D. PROCESSUS DE SÉLECTION & DIAGRAMME DE FLUX PRISMA 2020
------------------------------------------------------------------------
La sélection des études a suivi les recommandations PRISMA 2020 :
1. Identification :
${identificationDetailLines.join('\n')}
2. Dédoublonnage :
${dedupLine}
3. Sélection sur titre et résumé (Screening) :
${screenedLine}
   - ${prisma.screening.recordsExcluded.toLocaleString('fr-FR')} références exclues sur titre/résumé${screeningReasonsBlock ? `\n   - Motifs d'exclusion (Titre/Résumé) :\n${screeningReasonsBlock}` : ''}
4. Éligibilité sur texte intégral :
   - ${prisma.eligibility.fullTextAssessed.toLocaleString('fr-FR')} articles retenus pour évaluation sur texte intégral
   - ${pendingFullText.toLocaleString('fr-FR')} articles en attente de vérification sur texte intégral (À vérifier)
   - ${prisma.eligibility.fullTextExcluded.toLocaleString('fr-FR')} articles exclus après lecture intégrale${fullTextReasonsBlock ? `\n   - Motifs d'exclusion (Texte intégral) :\n${fullTextReasonsBlock}` : ''}
5. Inclusion finale :
   - ${prisma.included.studiesIncluded.toLocaleString('fr-FR')} études incluses dans la revue systématique


E. ÉVALUATION DU RISQUE DE BIAIS
------------------------------------------------------------------------
La qualité méthodologique des études incluses est évaluée selon les grilles de référence internationales :
${robSectionLines.join('\n')}
========================================================================`;
}

export interface PrismaReportStatsInput {
  readonly identifiedTotal: number;
  readonly pubmedCount: number;
  readonly pubmedLoadedCount?: number;
  readonly embaseCount: number;
  readonly cochraneCount?: number;
  readonly cochraneReviewsCount?: number;
  readonly cochraneCentralCount?: number;
  readonly otherRisCount?: number;
  readonly registersCount?: number;
  readonly duplicatesRemoved: number;
  readonly screened: number;
  readonly pendingScreening?: number;
  readonly excludedScreening: number;
  readonly fullTextAssessed: number;
  readonly pendingFullText?: number;
  readonly excludedFullText: number;
  readonly includedFinal: number;
  readonly exclusionBreakdown?: ReadonlyArray<{ readonly reason?: string | null; readonly count: number }>;
  readonly fullTextExclusionBreakdown?: ReadonlyArray<{ readonly reason?: string | null; readonly count: number }>;
}

export interface PrismaReportContextInput {
  readonly pico?: {
    readonly p: string;
    readonly i: string;
    readonly c: string;
    readonly o: string;
    readonly not?: string;
  };
  readonly embaseQuery?: string;
  readonly cochraneQuery?: string;
  readonly meshDescriptorsUsed?: number;
  readonly locale?: PrismaReportLocale;
  readonly includedDesignCounts?: Partial<Record<StudyDesignType, number>>;
  readonly prosperoId?: string;
  readonly settings?: PipelineSettings;
  readonly mappedBlocks?: readonly MappedBlock[];
}

export function generatePrismaReportText(
  pubmedQuery: string,
  stats: PrismaReportStatsInput,
  context?: PrismaReportContextInput
): string {
  const locale: PrismaReportLocale = context?.locale ?? 'fr';
  const pendingFullText = stats.pendingFullText ?? 0;
  const exclusionBreakdown = reconcileExclusionBreakdown(
    stats.exclusionBreakdown,
    stats.excludedScreening,
    locale
  );
  const fullTextExclusionBreakdown =
    stats.fullTextExclusionBreakdown !== undefined
      ? reconcileExclusionBreakdown(
          stats.fullTextExclusionBreakdown,
          stats.excludedFullText,
          locale
        )
      : undefined;

  const cochraneReviewsHits = stats.cochraneReviewsCount ?? 0;
  const cochraneCentralHits = stats.cochraneCentralCount ?? 0;
  const cochraneEstimatedHits = stats.cochraneCount ?? (cochraneReviewsHits + cochraneCentralHits);
  const otherRisHits = stats.otherRisCount ?? 0;
  const registersHits = stats.registersCount ?? 0;
  const databasesTotal = Math.max(0, stats.identifiedTotal - registersHits);
  const pubmedLoadedCount = stats.pubmedLoadedCount ?? stats.pubmedCount;
  const pubmedUnloadedCount = Math.max(0, stats.pubmedCount - pubmedLoadedCount);
  const loadedRawTotal = pubmedLoadedCount + stats.embaseCount + cochraneEstimatedHits + otherRisHits;
  const isPartialPubmed = pubmedUnloadedCount > 0;
  const uniqueLoadedCount = Math.max(0, loadedRawTotal - stats.duplicatesRemoved);
  const pendingScreening = stats.pendingScreening ?? 0;

  const prismaData: PrismaFlowData = {
    identification: {
      pubmedHits: stats.pubmedCount,
      pubmedLoadedCount,
      pubmedUnloadedCount,
      loadedRawTotal,
      embaseEstimatedHits: stats.embaseCount,
      cochraneEstimatedHits,
      cochraneReviewsHits,
      cochraneCentralHits,
      otherRisHits,
      registersHits,
      databasesTotal,
      uniqueRecordsAfterDedup: uniqueLoadedCount,
      totalIdentified: stats.identifiedTotal,
      duplicatesRemoved: stats.duplicatesRemoved
    },
    screening: {
      recordsScreened: stats.screened,
      recordsPending: pendingScreening,
      recordsExcluded: stats.excludedScreening,
      reasonsScreening: exclusionBreakdown.map(b => b.reason)
    },
    eligibility: {
      fullTextAssessed: stats.fullTextAssessed,
      pendingFullText,
      fullTextExcluded: stats.excludedFullText,
      exclusionBreakdown,
      ...(fullTextExclusionBreakdown !== undefined ? { fullTextExclusionBreakdown } : {})
    },
    included: {
      studiesIncluded: stats.includedFinal,
      meshDescriptorsUsed: context?.meshDescriptorsUsed ?? 0
    }
  };

  const picoInput = context?.pico ?? { p: '', i: '', c: '', o: '' };
  const screeningReasonsBlock = exclusionBreakdown.length > 0
    ? `\n${exclusionBreakdown.map(b => `   - ${b.reason} (n = ${b.count})`).join('\n')}`
    : '';
  const fullTextReasonsBlock =
    fullTextExclusionBreakdown && fullTextExclusionBreakdown.length > 0
      ? `\n${fullTextExclusionBreakdown.map(b => `   - ${b.reason} (n = ${b.count})`).join('\n')}`
      : '';

  const pubmedSummaryLine = isPartialPubmed
    ? `   - PubMed : ${stats.pubmedCount.toLocaleString('fr-FR')} (${pubmedLoadedCount.toLocaleString('fr-FR')} chargées en aperçu ; ${pubmedUnloadedCount.toLocaleString('fr-FR')} non chargées)`
    : `   - PubMed : ${stats.pubmedCount}`;

  const sourceSummaryLines = [
    pubmedSummaryLine,
    `   - Embase : ${stats.embaseCount}`,
    ...(cochraneEstimatedHits > 0
      ? [`   - Cochrane Library : ${cochraneEstimatedHits} (Reviews: ${cochraneReviewsHits}, CENTRAL: ${cochraneCentralHits})`]
      : []),
    ...(otherRisHits > 0 ? [`   - Autres sources RIS : ${otherRisHits}`] : []),
    ...(registersHits > 0 ? [`   - Dont registres d'essais : ${registersHits}`] : []),
    ...(isPartialPubmed
      ? [`   - Volume chargé localement : ${loadedRawTotal.toLocaleString('fr-FR')} chargées sur ${stats.identifiedTotal.toLocaleString('fr-FR')} identifiées`]
      : [])
  ].join('\n');

  const duplicatesLine = isPartialPubmed
    ? `2. Doublons retirés (corpus chargé) : ${stats.duplicatesRemoved} (${uniqueLoadedCount.toLocaleString('fr-FR')} uniques)`
    : `2. Doublons retirés : ${stats.duplicatesRemoved}`;

  const screenedSummaryLine = pendingScreening > 0
    ? `3. Références examinées sur titre/résumé : ${stats.screened} (${pendingScreening} en attente)`
    : `3. Références examinées sur titre/résumé : ${stats.screened}`;

  const cleanProsperoId = (context?.prosperoId || '').trim();
  const topProsperoHeaderLine = cleanProsperoId
    ? `\nEnregistrement PROSPERO : ${cleanProsperoId}`
    : '';

  return `========================================================================
RAPPORT MÉTHODOLOGIQUE PRISMA 2020 — REVUE SYSTÉMATIQUE DE LA LITTÉRATURE${topProsperoHeaderLine}
========================================================================

ÉQUATION DE RECHERCHE PRINCIPALE (PUBMED) :
${pubmedQuery}

FLUX DE SÉLECTION DÉTAILLÉ :
1. Références identifiées au total : ${stats.identifiedTotal}
${sourceSummaryLines}
${duplicatesLine}
${screenedSummaryLine}
4. Références exclues sur titre/résumé : ${stats.excludedScreening}${screeningReasonsBlock}
5. Textes intégraux évalués / retenus pour éligibilité : ${stats.fullTextAssessed}
   - En attente de vérification sur texte intégral (À vérifier) : ${pendingFullText}
6. Textes intégraux exclus : ${stats.excludedFullText}${fullTextReasonsBlock}
7. Articles inclus définitivement dans la synthèse qualitative / quantitative : ${stats.includedFinal}

${generateThesisMethodologyText(
    picoInput,
    pubmedQuery,
    context?.embaseQuery || '',
    prismaData,
    undefined,
    undefined,
    context?.cochraneQuery,
    locale,
    context?.includedDesignCounts,
    cleanProsperoId || undefined,
    context?.settings,
    context?.mappedBlocks
  )}`;
}
