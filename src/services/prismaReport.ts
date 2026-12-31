/**
 * Service de génération et de modélisation du flux PRISMA 2020
 * Conforme aux standards internationaux (Page MJ, et al. BMJ 2021;372:n71)
 * et aux exigences des revues systématiques de la littérature.
 */

import type { CorpusDeduplicationStats } from './studyRecordTypes';
import type { Rob2ArticleEvaluation, StudyDesignType } from './localAiService';
import { getRoleModelConfig } from './modelRegistry';
import { isMappedBlockActive, type MappedBlock, type PipelineSettings } from './multiAgentWorkflow';
import { formatPharmaFreshnessMonth } from './pharmaExpansionService';
import { isExplicitNoComparatorText, isPecoExposureReview } from './prosperoService';
import { getNormalizedInnExpansionsByClass } from '../types/structuredQuery';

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

const CANONICAL_EXCLUSION_REASON_PAIRS: ReadonlyArray<{
  readonly fr: string;
  readonly en: string;
  readonly aliases?: readonly string[];
}> = [
  {
    fr: 'Population hors périmètre',
    en: 'Out-of-scope population'
  },
  {
    fr: 'Intervention / Exposition non conforme',
    en: 'Non-eligible intervention / exposure'
  },
  {
    fr: 'Comparateur non conforme',
    en: 'Non-eligible comparator'
  },
  {
    fr: 'Critère de jugement absent ou hors périmètre',
    en: 'Target outcome not reported'
  },
  {
    fr: "Plan d'étude ou type de publication hors protocole",
    en: 'Study design or publication type outside protocol scope',
    aliases: [
      "Plan d'étude exclu (revue narrative, éditorial, protocole, cas isolé)",
      'Excluded study design (narrative review, editorial, protocol, case report)'
    ]
  },
  {
    fr: 'Modèle préclinique (animal ou in vitro)',
    en: 'Preclinical model (animal or in vitro)'
  },
  {
    fr: "Autre motif d'exclusion",
    en: 'Other exclusion reason'
  },
  {
    fr: 'Motif non précisé',
    en: 'Reason not specified'
  }
];

function normalizeExclusionReasonKey(value: string): string {
  return value.trim().replace(/[’']/g, "'").replace(/\s+/g, ' ').toLowerCase();
}

const EXCLUSION_REASON_LOOKUP: ReadonlyMap<string, { readonly fr: string; readonly en: string }> =
  (() => {
    const map = new Map<string, { readonly fr: string; readonly en: string }>();
    for (const entry of CANONICAL_EXCLUSION_REASON_PAIRS) {
      map.set(normalizeExclusionReasonKey(entry.fr), { fr: entry.fr, en: entry.en });
      map.set(normalizeExclusionReasonKey(entry.en), { fr: entry.fr, en: entry.en });
      for (const alias of entry.aliases ?? []) {
        map.set(normalizeExclusionReasonKey(alias), { fr: entry.fr, en: entry.en });
      }
    }
    return map;
  })();

export function localizeExclusionReasonLabel(
  rawReason: string,
  locale: PrismaReportLocale = 'fr'
): string {
  const trimmed = rawReason.trim();
  if (!trimmed) return getUnspecifiedExclusionReasonLabel(locale);
  const canonical = EXCLUSION_REASON_LOOKUP.get(normalizeExclusionReasonKey(trimmed));
  if (canonical) {
    return locale === 'en' ? canonical.en : canonical.fr;
  }
  return trimmed;
}

/**
 * Réconcilie arithmétiquement la ventilation des motifs d'exclusion par rapport au total d'exclus :
 * - Regroupe tout motif vide/absent dans « Motif non précisé » (FR) / « Reason not specified » (EN).
 * - Traduit bidirectionnellement les 7 libellés canoniques FR/EN selon `locale` et fusionne les libellés identiques.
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
    const label = trimmed.length > 0 ? localizeExclusionReasonLabel(trimmed, locale) : fallbackLabel;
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

function formatDuplicatesRemovedLocalized(count: number, locale: PrismaReportLocale = 'fr'): string {
  const formatted = count.toLocaleString(locale === 'en' ? 'en-US' : 'fr-FR');
  if (locale === 'en') {
    return count <= 1 ? `${formatted} duplicate removed` : `${formatted} duplicates removed`;
  }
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

export function buildPharmaExpansionMethodologyNote(
  mappedBlocks?: readonly MappedBlock[],
  locale: PrismaReportLocale = 'fr'
): string {
  if (!mappedBlocks || mappedBlocks.length === 0) {
    return '';
  }

  const allExpandedInns: string[] = [];
  const seenExpanded = new Set<string>();
  const internationalTerms: string[] = [];
  const seenInternational = new Set<string>();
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
    readonly scope: 'FR_BDPM' | 'INTL_ATC_MESH';
    readonly generatedAt: string;
    readonly internationalTerms?: readonly string[];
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
    for (const it of meta.internationalTerms ?? []) {
      const clean = it.trim().toLowerCase();
      if (clean && !seenInternational.has(clean)) {
        seenInternational.add(clean);
        internationalTerms.push(clean);
      }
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
    if (!isMappedBlockActive(block)) continue;
    let collectedFromGroups = false;
    if (block.structuredAxis && block.structuredAxis.groups.length > 0) {
      for (const group of block.structuredAxis.groups) {
        const byClass = getNormalizedInnExpansionsByClass(group);
        const classEntries = Object.values(byClass);
        if (classEntries.length > 0) {
          collectedFromGroups = true;
          for (const entry of classEntries) {
            collectTerms(entry.terms);
            collectMeta(entry.meta);
          }
        } else if (group.expandedInnTerms && group.expandedInnTerms.length > 0) {
          collectedFromGroups = true;
          collectTerms(group.expandedInnTerms);
          collectMeta(group.innExpansionMeta);
        }
      }
    }
    const blockByClass = getNormalizedInnExpansionsByClass(block);
    const blockClassEntries = Object.values(blockByClass);
    if (blockClassEntries.length > 0) {
      for (const entry of blockClassEntries) {
        collectTerms(entry.terms);
        collectMeta(entry.meta);
      }
    } else if (!collectedFromGroups && block.expandedInnTerms && block.expandedInnTerms.length > 0) {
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
  const frInns = allExpandedInns.filter((t) => !seenCustom.has(t) && !seenInternational.has(t));

  if (locale === 'en') {
    const frPart =
      frInns.length > 0
        ? ` Pharmacological class expansion (ANSM/BDPM French marketed INN snapshot, ${snapshotMonth}${meshUis.length > 0 ? `, MeSH/ATC ${meshUis.join(', ')}` : ''}): exact free-text English INNs added inside the class OR block (${frInns.join(', ')}).`
        : '';
    const intlPart =
      internationalTerms.length > 0
        ? ` International WHO ATC INNs outside French market added: ${internationalTerms.join(', ')}.`
        : '';
    const customPart =
      customTerms.length > 0
        ? ` Manual non-France INN additions: ${customTerms.join(', ')}.`
        : '';
    return `\n\nPharmacological class expansion (PRISMA-S transparency):${frPart}${intlPart}${customPart}`;
  }

  const hasAtc4Keys = meshUis.some((ui) => /^ATC4:/i.test(ui));
  const hasMeshKeys = meshUis.some((ui) => /^D\d/i.test(ui));
  const frClassDescriptorLabel = hasAtc4Keys
    ? hasMeshKeys
      ? 'des descripteurs de classes pharmacologiques MeSH/ATC'
      : 'des classes pharmacologiques OMS ATC'
    : 'des descripteurs de classes pharmacologiques MeSH';

  const frPart =
    frInns.length > 0
      ? ` En complément ${frClassDescriptorLabel}${meshUis.length > 0 ? ` (${meshUis.join(', ')})` : ''}, les dénominations communes internationales (DCI) en anglais correspondant aux spécialités commercialisées en France (référentiel officiel ANSM/BDPM, instantané ${snapshotMonth}) ont été ajoutées en texte libre exact ([tiab] / :ti,ab,kw, sans troncature) au sein du bloc OR de la classe : ${frInns.join(', ')}.`
      : '';
  const intlPart =
    internationalTerms.length > 0
      ? ` DCI internationales hors marché France issues de la classification OMS ATC ajoutées : ${internationalTerms.join(', ')}.`
      : '';
  const customPart =
    customTerms.length > 0
      ? ` Ajouts manuels complémentaires hors périmètre France : ${customTerms.join(', ')}.`
      : '';
  return `\n\nExpansion pharmacologique par DCI (traçabilité PRISMA-S) :${frPart}${intlPart}${customPart}`;
}

export type MethodologyContentBlock =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code'; readonly label: string; readonly code: string };

export interface ThesisMethodologySection {
  readonly code: 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
  readonly heading: string;
  readonly blocks: readonly MethodologyContentBlock[];
}

export interface ThesisMethodologyDocument {
  readonly locale: PrismaReportLocale;
  readonly title: string;
  readonly subtitle: string;
  readonly dateLine: string;
  readonly prosperoLine?: string;
  readonly sections: readonly ThesisMethodologySection[];
  readonly rawText: string;
}

export interface PrismaReportDocument {
  readonly locale: PrismaReportLocale;
  readonly headerTitle: string;
  readonly prosperoLine?: string;
  readonly primaryQueryLabel: string;
  readonly pubmedQuery: string;
  readonly flowHeading: string;
  readonly flowLines: readonly string[];
  readonly methodology: ThesisMethodologyDocument;
  readonly rawText: string;
}

export function buildThesisMethodologyDocument(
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
  mappedBlocks?: readonly MappedBlock[],
  robEvaluations?: Readonly<Record<string, Rob2ArticleEvaluation>>,
  includedRecordKeys?: readonly string[]
): ThesisMethodologyDocument {
  const isEn = locale === 'en';
  const numLocale = isEn ? 'en-US' : 'fr-FR';
  const dateStr = new Date().toLocaleDateString(numLocale, { year: 'numeric', month: 'long', day: 'numeric' });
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
    : isEn
      ? 'Not provided in this export.'
      : 'Non renseignée dans cet export.';

  const cochraneSection = cochraneQuery && cochraneQuery.trim().length > 0
    ? isEn
      ? `\n\nCochrane CENTRAL search strategy:\n${cochraneQuery}`
      : `\n\nÉquation de recherche Cochrane CENTRAL :\n${cochraneQuery}`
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

  const hasNotOperator = [pubmedQuery, embaseQuery, cochraneQuery || ''].some((q) =>
    /\bNOT\b/.test(q || '')
  );
  const booleanOpsEn = hasNotOperator ? 'AND, OR, and NOT' : 'AND and OR';
  const booleanOpsFr = hasNotOperator ? 'AND, OR et NOT' : 'AND et OR';

  let databasesParagraph = '';
  if (isEn) {
    if (!hasEmbase && !hasCochrane && !hasOtherRis) {
      databasesParagraph =
        `PubMed / MEDLINE (National Library of Medicine) was searched using controlled MeSH descriptors combined with title/abstract free-text terms [TiAb] linked by Boolean operators ${booleanOpsEn}. Translated strategies for Embase (Elsevier) and Cochrane CENTRAL are provided below for multi-database extension.`;
    } else {
      const queriedDbs = [
        ...(hasPubmed ? ['PubMed / MEDLINE (National Library of Medicine)'] : []),
        ...(hasEmbase ? ['Embase (Elsevier)'] : []),
        ...(hasCochrane ? ['Cochrane Library (Reviews & CENTRAL)'] : []),
        ...(hasOtherRis ? ['Additional bibliographic imports (.ris)'] : [])
      ];
      const joinedDbs =
        queriedDbs.length <= 1
          ? queriedDbs[0] || 'PubMed / MEDLINE (National Library of Medicine)'
          : queriedDbs.length === 2
            ? `${queriedDbs[0]} and ${queriedDbs[1]}`
            : `${queriedDbs.slice(0, -1).join(', ')}, and ${queriedDbs[queriedDbs.length - 1]}`;
      const unqueriedDbsEn = [
        ...(!hasEmbase ? ['Embase (Elsevier)'] : []),
        ...(!hasCochrane ? ['Cochrane CENTRAL'] : [])
      ];
      const remainingNote =
        unqueriedDbsEn.length === 2
          ? ` Translated strategies for ${unqueriedDbsEn[0]} and ${unqueriedDbsEn[1]} are provided below for optional extension.`
          : unqueriedDbsEn.length === 1
            ? ` The translated strategy for ${unqueriedDbsEn[0]} is provided below for optional extension.`
            : '';
      databasesParagraph = `${joinedDbs} were searched. Strategies combine controlled vocabulary descriptors (MeSH for PubMed/Cochrane${hasEmbase ? ', Emtree for Embase' : ''}) and title/abstract free-text terms [TiAb] linked by Boolean operators ${booleanOpsEn}.${remainingNote}`;
    }
  } else if (!hasEmbase && !hasCochrane && !hasOtherRis) {
    databasesParagraph =
      `La base de données PubMed / MEDLINE (National Library of Medicine) a été interrogée. L'équation combine les descripteurs contrôlés MeSH et les termes libres correspondants dans le titre et le résumé [TiAb], reliés par les opérateurs booléens ${booleanOpsFr}. Les équations traduites pour Embase (Elsevier) et Cochrane CENTRAL sont fournies ci-dessous pour une extension multi-bases.`;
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
    const unqueriedDbsFr = [
      ...(!hasEmbase ? ['Embase (Elsevier)'] : []),
      ...(!hasCochrane ? ['Cochrane CENTRAL'] : [])
    ];
    const remainingNote =
      unqueriedDbsFr.length === 2
        ? ` Les équations traduites pour ${unqueriedDbsFr[0]} et ${unqueriedDbsFr[1]} sont fournies ci-dessous pour une extension ultérieure.`
        : unqueriedDbsFr.length === 1
          ? ` L'équation traduite pour ${unqueriedDbsFr[0]} est fournie ci-dessous pour une extension ultérieure.`
          : '';
    databasesParagraph = `Les bases de données ${joinedDbs} ont été interrogées. Les équations combinent les descripteurs contrôlés (MeSH pour PubMed/Cochrane${hasEmbase ? ', Emtree pour Embase' : ''}) et les termes libres correspondants dans le titre et le résumé [TiAb], reliés par les opérateurs booléens ${booleanOpsFr}.${remainingNote}`;
  }

  // Tous les axes cliniques renseignés (P, I, C, O, NOT) restent conservés dans le protocole
  // clinique (Sections A & B) même s'ils ne sont pas intersectés par AND / exclus par NOT
  // dans l'équation électronique (Cochrane/PRESS).
  const isPActive = settings?.activePico ? Boolean(settings.activePico.p) : true;
  const isIActive = settings?.activePico ? Boolean(settings.activePico.i) : true;
  const isCActive = settings?.activePico ? Boolean(settings.activePico.c) : true;
  const isOActive = settings?.activePico ? Boolean(settings.activePico.o) : true;
  const isNotActive = settings?.activePico ? Boolean(settings.activePico.not) : true;

  const effectiveP = (pico.p || '').trim();
  const isPopulationOmittedFromQuery = !isPActive && effectiveP.length > 0;
  const effectiveI = isIActive ? (pico.i || '').trim() : '';
  const rawC = (pico.c || '').trim();
  const effectiveC = rawC && !isExplicitNoComparatorText(rawC) ? rawC : '';
  const isComparatorOmittedFromQuery = !isCActive && effectiveC.length > 0;
  const effectiveO = (pico.o || '').trim();
  const isOutcomeOmittedFromQuery = !isOActive && effectiveO.length > 0;
  const effectiveNot = (pico.not || '').trim();
  const isNotOmittedFromQuery = !isNotActive && effectiveNot.length > 0;

  const activeFilters = settings?.filters ?? [];
  const translationCaveatNotes: string[] = [];
  if (isPopulationOmittedFromQuery) {
    translationCaveatNotes.push(
      isEn
        ? '- Search recall optimization (Cochrane / PRESS): the Population axis (P) is not intersected with AND in the electronic search query in order to maximize sensitivity; population eligibility is evaluated during title/abstract and full-text screening.'
        : '- Sensibilité de la requête (Cochrane / PRESS) : l\'axe Population (P) n\'est pas intersecté par AND dans l\'équation électronique afin de préserver la sensibilité ; la population reste évaluée lors du dépouillement titre/résumé et sur texte intégral.'
    );
  }
  if (isComparatorOmittedFromQuery) {
    translationCaveatNotes.push(
      isEn
        ? '- Search recall optimization (Cochrane / PRESS): the Comparator axis (C) is not intersected with AND in the electronic search query in order to maximize sensitivity; comparator eligibility is evaluated during title/abstract and full-text screening.'
        : '- Sensibilité de la requête (Cochrane / PRESS) : l\'axe Comparateur (C) n\'est pas intersecté par AND dans l\'équation électronique afin de préserver la sensibilité ; le comparateur reste évalué lors du dépouillement titre/résumé et sur texte intégral.'
    );
  }
  if (isOutcomeOmittedFromQuery) {
    translationCaveatNotes.push(
      isEn
        ? '- Search recall optimization (Cochrane / PRESS): the Outcome axis (O) is not intersected with AND in the electronic search query in order to maximize sensitivity; outcomes are evaluated during title/abstract and full-text screening.'
        : '- Sensibilité de la requête (Cochrane / PRESS) : l\'axe Critère de jugement (Outcome) n\'est pas intersecté par AND dans l\'équation électronique afin de préserver la sensibilité ; les critères de jugement sont évalués lors du dépouillement titre/résumé et sur texte intégral.'
    );
  }
  if (isNotOmittedFromQuery) {
    translationCaveatNotes.push(
      isEn
        ? '- Search recall optimization (Cochrane / PRESS): the Exclusion axis (NOT) is not excluded with NOT in the electronic search query in order to avoid dropping mixed or comparative studies; exclusion criteria are applied during title/abstract and full-text screening.'
        : '- Sensibilité de la requête (Cochrane / PRESS) : l\'axe Exclusion (NOT) n\'est pas exclu par NOT dans l\'équation électronique afin d\'éviter la perte d\'études mixtes ou comparatives ; ces critères d\'exclusion sont appliqués lors du dépouillement titre/résumé et sur texte intégral.'
    );
  }
  if (embaseQuery && embaseQuery.trim().length > 0) {
    translationCaveatNotes.push(
      isEn
        ? '- Embase.com verification: /exp descriptors mapped from MeSH must be verified in the official Emtree thesaurus on Embase.com prior to execution.'
        : '- Vérification Embase.com : les descripteurs /exp issus du mapping MeSH doivent être vérifiés dans le thésaurus Emtree officiel sur Embase.com avant exécution.'
    );
  }
  const effectiveEmbaseQuery = (embaseQuery || '').trim();
  const hasEmbaseConfAbstractExclusion = effectiveEmbaseQuery
    ? /'conference abstract'\/it/i.test(effectiveEmbaseQuery)
    : Boolean(settings?.excludeEmbaseConferenceAbstracts);
  if (hasEmbaseConfAbstractExclusion) {
    translationCaveatNotes.push(
      isEn
        ? "- Embase conference abstracts exclusion: conference abstracts were excluded from the Embase.com strategy via NOT 'conference abstract'/it (trade-off between reduced screening noise and potential grey-literature publication bias)."
        : "- Exclusion des résumés de congrès Embase.com : les résumés de congrès ont été exclus via NOT 'conference abstract'/it (compromis réduction du bruit documentaire vs risque potentiel de biais de publication sur la littérature grise)."
    );
  }
  if (cochraneQuery && cochraneQuery.trim().length > 0) {
    translationCaveatNotes.push(
      isEn
        ? '- Cochrane CENTRAL date filters: the exported CENTRAL syntax does not embed publication date bounds natively; apply date limits directly in the Cochrane Library interface filters.'
        : '- Filtres de dates Cochrane CENTRAL : la syntaxe CENTRAL exportée n\'inclut pas nativement les bornes de dates ; celles-ci doivent être appliquées dans les filtres de l\'interface Cochrane Library.'
    );
    if (activeFilters.includes('humans') || activeFilters.includes('humans_cochrane')) {
      translationCaveatNotes.push(
        isEn
          ? '- Non-destructive human filter on CENTRAL: even when the strict "humans" option is enabled, Cochrane CENTRAL applies NOT ([mh "Animals"] NOT [mh "Humans"]) instead of AND [mh "Humans"] to avoid silently dropping unindexed ClinicalTrials.gov, WHO ICTRP, Embase, and In-Process records.'
          : '- Filtre Humains non destructif sur CENTRAL : même lorsque l\'option « humains » est cochée, Cochrane CENTRAL applique exclusivement NOT ([mh "Animals"] NOT [mh "Humans"]) (jamais AND [mh "Humans"]) afin de ne pas exclure silencieusement les essais ClinicalTrials.gov, WHO ICTRP, Embase et In-Process non indexés MeSH.'
      );
    }
  }
  const translationCaveatsBlock =
    translationCaveatNotes.length > 0
      ? `\n\n${isEn ? 'Multi-database methodological notices (PRISMA-S):' : 'Avertissements méthodologiques multi-bases (PRISMA-S) :'}\n${translationCaveatNotes.join('\n')}`
      : '';

  const refUnit = isEn ? 'records' : 'références';
  const identificationDetailLines: string[] = [
    isPartialPubmed
      ? isEn
        ? `   - PubMed / MEDLINE: ${prisma.identification.pubmedHits.toLocaleString(numLocale)} ${refUnit} (${pubmedLoadedCount.toLocaleString(numLocale)} loaded in preview; ${pubmedUnloadedCount.toLocaleString(numLocale)} not loaded)`
        : `   - PubMed / MEDLINE : ${prisma.identification.pubmedHits.toLocaleString(numLocale)} ${refUnit} (${pubmedLoadedCount.toLocaleString(numLocale)} chargées en aperçu ; ${pubmedUnloadedCount.toLocaleString(numLocale)} non chargées)`
      : `   - PubMed / MEDLINE${isEn ? ':' : ' :'} ${prisma.identification.pubmedHits.toLocaleString(numLocale)} ${refUnit}`,
    `   - Embase (Elsevier)${isEn ? ':' : ' :'} ${prisma.identification.embaseEstimatedHits.toLocaleString(numLocale)} ${refUnit}`
  ];
  if ((prisma.identification.cochraneReviewsHits ?? 0) > 0 || (prisma.identification.cochraneCentralHits ?? 0) > 0) {
    identificationDetailLines.push(
      `   - Cochrane Reviews${isEn ? ':' : ' :'} ${(prisma.identification.cochraneReviewsHits ?? 0).toLocaleString(numLocale)} ${refUnit}`,
      `   - Cochrane CENTRAL${isEn ? ':' : ' :'} ${(prisma.identification.cochraneCentralHits ?? 0).toLocaleString(numLocale)} ${refUnit}`
    );
  } else {
    identificationDetailLines.push(
      `   - Cochrane Library${isEn ? ':' : ' :'} ${prisma.identification.cochraneEstimatedHits.toLocaleString(numLocale)} ${refUnit}`
    );
  }
  if (hasOtherRis) {
    identificationDetailLines.push(
      `   - ${isEn ? 'Other RIS sources:' : 'Autres sources RIS :'} ${(prisma.identification.otherRisHits ?? 0).toLocaleString(numLocale)} ${refUnit}`
    );
  }
  if (registersHits > 0) {
    identificationDetailLines.push(
      isEn
        ? `   - PRISMA 2020 breakdown: ${(prisma.identification.databasesTotal ?? Math.max(0, prisma.identification.totalIdentified - registersHits)).toLocaleString(numLocale)} from databases + ${registersHits.toLocaleString(numLocale)} from trial registers`
        : `   - Ventilation PRISMA 2020 : ${(prisma.identification.databasesTotal ?? Math.max(0, prisma.identification.totalIdentified - registersHits)).toLocaleString(numLocale)} en bases de données + ${registersHits.toLocaleString(numLocale)} en registres d'essais`
    );
  }
  identificationDetailLines.push(
    `   - ${isEn ? 'Total identified (raw):' : 'Total brut identifié :'} ${prisma.identification.totalIdentified.toLocaleString(numLocale)} ${refUnit}`
  );
  if (isPartialPubmed) {
    identificationDetailLines.push(
      isEn
        ? `   - Locally loaded corpus: ${loadedRawTotal.toLocaleString(numLocale)} loaded of ${prisma.identification.totalIdentified.toLocaleString(numLocale)} identified (${pubmedUnloadedCount.toLocaleString(numLocale)} PubMed records not loaded in preview)`
        : `   - Corpus chargé localement : ${loadedRawTotal.toLocaleString(numLocale)} chargées sur ${prisma.identification.totalIdentified.toLocaleString(numLocale)} identifiées (${pubmedUnloadedCount.toLocaleString(numLocale)} notices PubMed non chargées en aperçu)`
    );
  }

  const includedRegistryCount = Math.max(0, includedDesignCounts?.trial_registry ?? 0);
  const includedOtherCount = Math.max(0, includedDesignCounts?.other ?? 0);

  const defaultExclusionBullets = (
    isEn
      ? [
          ...(effectiveNot ? [`Specific clinical exclusion criterion (NOT axis): ${effectiveNot}`] : []),
          includedRegistryCount > 0
            ? 'Out-of-scope studies, isolated conference abstracts without full report, and opinion editorials (ongoing trial registry records retained for transparency are flagged outside bias appraisal grids)'
            : 'Out-of-scope studies, isolated conference abstracts without full report, opinion editorials, and protocols without usable results',
          'Exclusively animal or in vitro / cellular preclinical models'
        ]
      : [
          ...(effectiveNot ? [`Critère d'exclusion clinique spécifique (Axe NOT) : ${effectiveNot}`] : []),
          includedRegistryCount > 0
            ? 'Études hors périmètre clinique, résumés de congrès isolés sans article complet et éditoriaux d\'opinion (les registres/protocoles d\'essais en cours recensés à titre indicatif sont distingués hors grille d\'évaluation des biais)'
            : 'Études hors périmètre clinique, résumés de congrès isolés sans article complet, éditoriaux d\'opinion et protocoles sans résultats exploitables',
          'Modèles précliniques exclusivement animaux ou in vitro / cellulaires'
        ]
  ).map((line) => `   - ${line.trim()}`).join('\n');

  const sectionBCoherenceParts: string[] = [];
  if (includedRegistryCount > 0) {
    sectionBCoherenceParts.push(
      isEn
        ? includedRegistryCount === 1
          ? '1 trial registry/protocol record'
          : `${includedRegistryCount} trial registry/protocol records`
        : includedRegistryCount === 1
          ? '1 registre/protocole d\'essai'
          : `${includedRegistryCount} registres/protocoles d'essai`
    );
  }
  if (includedOtherCount > 0) {
    sectionBCoherenceParts.push(
      isEn
        ? includedOtherCount === 1
          ? '1 narrative review/guideline/other record'
          : `${includedOtherCount} narrative reviews/guidelines/other records`
        : includedOtherCount === 1
          ? '1 revue narrative/recommandation/autre'
          : `${includedOtherCount} revues narratives/recommandations/autres`
    );
  }
  const sectionBCoherenceNote =
    sectionBCoherenceParts.length > 0
      ? isEn
        ? `\n\n3. Methodological consistency note (title/abstract selection):\n   - Current selection includes ${sectionBCoherenceParts.join(' and ')} flagged outside bias appraisal grids (N/A); final retention or exclusion must be confirmed on full text per protocol.`
        : `\n\n3. Note de cohérence méthodologique (sélection après tri titre/résumé) :\n   - La sélection actuelle comporte ${sectionBCoherenceParts.join(' et ')} classé(s) hors grille d'évaluation des biais (N/A) ; leur maintien ou exclusion définitive devra être confirmé lors de la lecture sur texte intégral conformément au protocole retenu.`
      : '';

  const dedupLine = isPartialPubmed
    ? isEn
      ? `   - ${formatDuplicatesRemovedLocalized(prisma.identification.duplicatesRemoved, locale)} on loaded corpus (${loadedRawTotal.toLocaleString(numLocale)} loaded → ${uniqueAfterDedup.toLocaleString(numLocale)} unique)`
      : `   - ${formatDuplicatesRemovedLocalized(prisma.identification.duplicatesRemoved, locale)} sur le corpus chargé (${loadedRawTotal.toLocaleString(numLocale)} chargées → ${uniqueAfterDedup.toLocaleString(numLocale)} uniques)`
    : `   - ${formatDuplicatesRemovedLocalized(prisma.identification.duplicatesRemoved, locale)}`;

  const screenedLine = pendingScreening > 0
    ? isEn
      ? `   - ${prisma.screening.recordsScreened.toLocaleString(numLocale)} records screened (${pendingScreening.toLocaleString(numLocale)} pending)`
      : `   - ${prisma.screening.recordsScreened.toLocaleString(numLocale)} références examinées (${pendingScreening.toLocaleString(numLocale)} en attente)`
    : isEn
      ? `   - ${prisma.screening.recordsScreened.toLocaleString(numLocale)} records screened`
      : `   - ${prisma.screening.recordsScreened.toLocaleString(numLocale)} références examinées`;

  const cleanProsperoId = (prosperoId || '').trim();
  const prosperoHeaderLine = cleanProsperoId
    ? isEn
      ? `\nPROSPERO registration: ${cleanProsperoId}`
      : `\nEnregistrement PROSPERO : ${cleanProsperoId}`
    : '';
  const prosperoSectionALine = cleanProsperoId
    ? isEn
      ? `\n• Protocol registration (PRISMA 2020, item 24): PROSPERO [${cleanProsperoId}]`
      : `\n• Enregistrement du protocole (PRISMA 2020, item 24) : PROSPERO [${cleanProsperoId}]`
    : '';

  const isPeco = isPecoExposureReview(settings);
  const hasComparator = effectiveC.length > 0;
  const hasOutcome = effectiveO.length > 0;
  const hasLanguageRestriction = /\[(?:la|lang|language)\]/i.test(pubmedQuery || '');
  const isRctOnly = activeFilters.includes('rct') && !activeFilters.includes('systematic');
  const isSystematicOnly = activeFilters.includes('systematic') && !activeFilters.includes('rct');
  const isSystematicAndRct = activeFilters.includes('systematic') && activeFilters.includes('rct');
  const includeSystematic =
    activeFilters.includes('systematic') || (includedDesignCounts?.review ?? 0) > 0;
  const hasRetainedPrimaryStudies =
    (includedDesignCounts?.rct ?? 0) > 0 ||
    (includedDesignCounts?.observational ?? 0) > 0;

  const populationDisplay = effectiveP
    ? isPopulationOmittedFromQuery
      ? isEn
        ? `${effectiveP} (evaluated at screening; not intersected with AND in the electronic query)`
        : `${effectiveP} (évalué au dépouillement ; non intersecté par AND dans l'équation)`
      : effectiveP
    : isEn
      ? 'Not specified'
      : 'Non spécifiée';
  const comparatorDisplay = hasComparator
    ? effectiveC
    : isEn
      ? 'No comparator specified (single-arm / no comparator axis)'
      : 'Aucun comparateur spécifié (revue sans groupe contrôle)';
  const outcomeDisplay = hasOutcome
    ? isOutcomeOmittedFromQuery
      ? isEn
        ? `${effectiveO} (evaluated at screening; not intersected with AND in the electronic query)`
        : `${effectiveO} (évalué au dépouillement ; non intersecté par AND dans l'équation)`
      : effectiveO
    : isEn
      ? 'Primary and secondary clinical outcomes'
      : 'Critère de jugement principal et secondaire';
  const exclusionDisplay = effectiveNot
    ? isNotOmittedFromQuery
      ? isEn
        ? `${effectiveNot} (evaluated at screening; not excluded with NOT in the electronic query)`
        : `${effectiveNot} (évalué au dépouillement ; non exclu par NOT dans l'équation)`
      : effectiveNot
    : isEn
      ? 'No active clinical exclusion criterion'
      : 'Aucun critère clinique actif spécifique';
  const lowerFirstIfNotAcronym = (val: string): string => {
    const trimmed = val.trim();
    if (!trimmed) return trimmed;
    if (/^[A-Z]{2,}\b/.test(trimmed)) return trimmed;
    return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
  };
  const formatPopulationClauseFr = (pop: string): string => {
    const clean = pop.trim();
    if (!clean) return 'Chez les patients présentant la pathologie cible';
    if (/^(?:les|des|la|le|l'|une|un)\s+/i.test(clean)) {
      return `Chez ${lowerFirstIfNotAcronym(clean)}`;
    }
    if (/^population\b/i.test(clean)) {
      return `Chez la ${lowerFirstIfNotAcronym(clean)}`;
    }
    if (/^(?:adultes?|patients?|patientes?|enfants?|personnes?|femmes?|hommes?|sujets?)\b/i.test(clean)) {
      return `Chez les ${lowerFirstIfNotAcronym(clean)}`;
    }
    return `Chez les patients présentant ${lowerFirstIfNotAcronym(clean)}`;
  };
  const formatPopulationClauseEn = (pop: string): string => {
    const clean = pop.trim();
    if (!clean) return 'In patients with the target condition';
    if (/^(?:adults?|patients?|children|infants?|adolescents?|people|individuals?|women|men|subjects?|populations?)\b/i.test(clean)) {
      return `In ${lowerFirstIfNotAcronym(clean)}`;
    }
    return `In patients with ${lowerFirstIfNotAcronym(clean)}`;
  };
  const researchQuestionText = isEn
    ? hasComparator
      ? `${formatPopulationClauseEn(effectiveP)}, what is the effect or association of ${effectiveI || 'the intervention or exposure'} compared with ${effectiveC}${hasOutcome ? ` on ${effectiveO}` : ''}?`
      : `${formatPopulationClauseEn(effectiveP)}, what is the effect or association of ${effectiveI || 'the intervention or exposure'}${hasOutcome ? ` on ${effectiveO}` : ''}?`
    : hasComparator
      ? `${formatPopulationClauseFr(effectiveP)}, quel est l'effet ou l'association de ${effectiveI || "l'intervention ou l'exposition"} comparé à ${effectiveC}${hasOutcome ? ` sur ${effectiveO}` : ''} ?`
      : `${formatPopulationClauseFr(effectiveP)}, quel est l'effet ou l'association de ${effectiveI || "l'intervention ou l'exposition"}${hasOutcome ? ` sur ${effectiveO}` : ''} ?`;

  const studyDesignInclusionLine = isEn
    ? isSystematicOnly
      ? 'Systematic reviews and meta-analyses matching the PICO/PECO framing defined above'
      : isSystematicAndRct
        ? 'Randomized controlled trials (RCTs), systematic reviews, and meta-analyses matching the PICO/PECO framing defined above'
        : isRctOnly
          ? 'Randomized controlled trials (RCTs) matching the PICO/PECO framing defined above'
          : isPeco
            ? 'Non-randomized observational / etiological studies matching the PECO framing defined above'
            : 'Original clinical studies matching the PICO/PECO framing defined above (controlled trials, cohorts, or comparative studies)'
    : isSystematicOnly
      ? 'Revues systématiques et méta-analyses répondant au cadrage PICO/PECO défini ci-dessus'
      : isSystematicAndRct
        ? 'Essais contrôlés randomisés (ECR), revues systématiques et méta-analyses répondant au cadrage PICO/PECO défini ci-dessus'
        : isRctOnly
          ? 'Études cliniques contrôlées randomisées (ECR) répondant au cadrage PICO/PECO défini ci-dessus'
          : isPeco
            ? 'Études observationnelles / étiologiques non randomisées répondant au cadrage PECO défini ci-dessus'
            : 'Études cliniques originales répondant au cadrage PICO/PECO défini ci-dessus (essais contrôlés, cohortes ou études comparatives selon la question clinique)';

  const languageEligibilityLine = isEn
    ? hasLanguageRestriction
      ? 'Language restrictions applied in the search strategy ([la]/[lang])'
      : 'No language restrictions applied to the literature search strategy'
    : hasLanguageRestriction
      ? 'Restrictions linguistiques appliquées dans la stratégie de recherche ([la]/[lang])'
      : 'Aucune restriction linguistique appliquée à la stratégie de recherche documentaire';

  const includedKeySetForThesis =
    includedRecordKeys !== undefined ? new Set(includedRecordKeys) : null;
  const filteredRobEntries =
    includedKeySetForThesis !== null
      ? Object.entries(robEvaluations ?? {}).filter(([key, val]) => {
          if (!val) return false;
          if (includedKeySetForThesis.has(key)) return true;
          const cleanPmid = val.pmid?.trim();
          return Boolean(
            cleanPmid &&
              (includedKeySetForThesis.has(cleanPmid) ||
                includedKeySetForThesis.has(`pmid:${cleanPmid}`))
          );
        })
      : Object.entries(robEvaluations ?? {}).filter(([, val]) => Boolean(val));
  const robEvalValues = filteredRobEntries.map(([, val]) => val);
  const fullTextPdfEvals = robEvalValues.filter((e) => e.sourceType === 'fulltext_pdf');
  const fullTextPmcEvals = robEvalValues.filter((e) => e.sourceType === 'fulltext_pmc');
  const fullTextAllEvals = [...fullTextPdfEvals, ...fullTextPmcEvals];
  const fullTextRob2Count = fullTextAllEvals.filter((e) => e.tool === 'rob2').length;
  const fullTextRobinsICount = fullTextAllEvals.filter((e) => e.tool === 'robins_i').length;
  const fullTextExtractedCount = fullTextAllEvals.filter((e) => Boolean(e.extractedData)).length;
  const abstractOnlyCount = robEvalValues.filter(
    (e) => e.overall !== 'na' && e.sourceType !== 'fulltext_pdf' && e.sourceType !== 'fulltext_pmc'
  ).length;

  const robSectionLines: string[] = [];
  if (fullTextAllEvals.length > 0) {
    const toolsUsedEn: string[] = [];
    const toolsUsedFr: string[] = [];
    if (fullTextRob2Count > 0) {
      toolsUsedEn.push(
        `Cochrane RoB 2 — effect of assignment to intervention (ITT, 5 domains, 22 deterministic signaling questions; n = ${fullTextRob2Count})`
      );
      toolsUsedFr.push(
        `Cochrane RoB 2 — effet d'assignation à l'intervention (ITT, 5 domaines, 22 questions de signalisation déterministes ; n = ${fullTextRob2Count})`
      );
    }
    if (fullTextRobinsICount > 0) {
      toolsUsedEn.push(
        `adapted ROBINS-I checklist (7 domains · 17 key signaling questions, 5-level scale; n = ${fullTextRobinsICount})`
      );
      toolsUsedFr.push(
        `grille adaptée de ROBINS-I (7 domaines · 17 questions de signalisation clés, échelle à 5 niveaux ; n = ${fullTextRobinsICount})`
      );
    }

    const hasPmc = fullTextPmcEvals.length > 0;
    const hasPdf = fullTextPdfEvals.length > 0;

    if (isEn) {
      if (!hasPmc) {
        robSectionLines.push(
          `• Full-text PDF risk of bias appraisal (local browser extraction, zero server PDF storage): ${fullTextPdfEvals.length} study(ies) were appraised on full-text PDF${toolsUsedEn.length > 0 ? ` using ${toolsUsedEn.join(' and ')}` : ''}, with verbatim page-referenced citations and deterministic domain/overall rating computation.`
        );
        if (fullTextExtractedCount > 0) {
          robSectionLines.push(
            `• Assisted quantitative data extraction from full-text PDFs: structured clinical parameters (sample size, setting, intervention/comparator regimens, follow-up, primary outcome effect estimates, adverse events, and funding/COI) were extracted with page-level traceability for ${fullTextExtractedCount} study(ies).`
          );
        }
      } else {
        const sourceBreakdownEn = hasPdf
          ? `${fullTextPdfEvals.length} from local PDF and ${fullTextPmcEvals.length} from PubMed Central Open Access JATS XML`
          : `${fullTextPmcEvals.length} from PubMed Central Open Access JATS XML`;
        robSectionLines.push(
          `• Full-text risk of bias appraisal (${sourceBreakdownEn}): ${fullTextAllEvals.length} study(ies) were appraised on full text${toolsUsedEn.length > 0 ? ` using ${toolsUsedEn.join(' and ')}` : ''}, with verbatim page/section-referenced citations and deterministic domain/overall rating computation.`
        );
        if (fullTextExtractedCount > 0) {
          robSectionLines.push(
            `• Assisted quantitative data extraction from full texts: structured clinical parameters (sample size, setting, intervention/comparator regimens, follow-up, primary outcome effect estimates, adverse events, and funding/COI) were extracted with page/section-level traceability for ${fullTextExtractedCount} study(ies).`
          );
        }
      }
      if (abstractOnlyCount > 0) {
        robSectionLines.push(
          `• Remaining studies (${abstractOnlyCount}) currently hold indicative abstract-only pre-appraisals and require full-text adjudication.`
        );
      }
      robSectionLines.push(
        '• Non-RCT / non-eligible formats (systematic reviews requiring AMSTAR 2, narrative reviews, editorials, guidelines, and trial registries without results) remain excluded from the RoB 2 / ROBINS-I checklists.'
      );
    } else {
      if (!hasPmc) {
        robSectionLines.push(
          `• Évaluation du risque de biais sur texte intégral PDF (extraction locale dans le navigateur, aucun PDF stocké sur serveur) : ${fullTextPdfEvals.length} étude(s) évaluée(s) sur texte intégral PDF${toolsUsedFr.length > 0 ? ` via ${toolsUsedFr.join(' et ')}` : ''}, avec citations verbatim référencées par numéro de page et calcul déterministe des jugements de domaine et du risque global.`
        );
        if (fullTextExtractedCount > 0) {
          robSectionLines.push(
            `• Extraction chiffrée assistée sur texte intégral PDF : les données cliniques structurées (effectif, population/cadre, schémas intervention/comparateur, suivi, résultat du critère principal, événements indésirables et financement/conflits d'intérêts) ont été extraites avec traçabilité des pages pour ${fullTextExtractedCount} étude(s).`
          );
        }
      } else {
        const sourceBreakdownFr = hasPdf
          ? `${fullTextPdfEvals.length} depuis PDF local et ${fullTextPmcEvals.length} depuis PubMed Central Open Access (JATS XML)`
          : `${fullTextPmcEvals.length} depuis PubMed Central Open Access (JATS XML)`;
        robSectionLines.push(
          `• Évaluation du risque de biais sur texte intégral (${sourceBreakdownFr}) : ${fullTextAllEvals.length} étude(s) évaluée(s) sur texte intégral${toolsUsedFr.length > 0 ? ` via ${toolsUsedFr.join(' et ')}` : ''}, avec citations verbatim référencées par page ou section et calcul déterministe des jugements de domaine et du risque global.`
        );
        if (fullTextExtractedCount > 0) {
          robSectionLines.push(
            `• Extraction chiffrée assistée sur texte intégral : les données cliniques structurées (effectif, population/cadre, schémas intervention/comparateur, suivi, résultat du critère principal, événements indésirables et financement/conflits d'intérêts) ont été extraites avec traçabilité des pages/sections pour ${fullTextExtractedCount} étude(s).`
          );
        }
      }
      if (abstractOnlyCount > 0) {
        robSectionLines.push(
          `• Études restantes (${abstractOnlyCount}) : disposent encore d'un pré-repérage indicatif sur résumé seul et nécessitent une adjudication sur texte intégral.`
        );
      }
      robSectionLines.push(
        '• Formats hors grille RoB 2 / ROBINS-I : les revues systématiques (relevant d\'AMSTAR 2), les revues narratives, éditoriaux, recommandations (`other`) et registres d\'essais sans résultats restent écartés de ces grilles.'
      );
    }
  } else if (isEn) {
    robSectionLines.push(
      '• Preparatory title/abstract screening indicator (MeSHcraft Studio): harmonized 5-domain pre-appraisal (D1–D5) — selection/randomization, deviations/blinding, missing data, outcome measurement, selective reporting — designed solely as a preparatory triage aid prior to independent full-text adjudication by human reviewers.',
      '• Non-RCT formats (systematic reviews requiring AMSTAR 2, narrative reviews, editorials, guidelines, and trial registries without results) are deterministically short-circuited outside the RoB 2 randomized-trial grid.'
    );
    if (isSystematicOnly && !hasRetainedPrimaryStudies) {
      robSectionLines.push(
        '• Definitive full-text appraisal for systematic reviews: AMSTAR 2 checklist assessment will be confirmed on full text by independent dual human review.'
      );
    } else {
      if (isPeco) {
        if (isRctOnly || isSystematicAndRct) {
          robSectionLines.push(
            '• Definitive full-text appraisal for RCTs: Cochrane RoB 2 (5 domains) assessment will be confirmed on full text by independent dual human review.'
          );
        }
        robSectionLines.push(
          '• Definitive full-text appraisal for observational / exposure studies: ROBINS-E / ROBINS-I assessment will be confirmed on full text by independent dual human review.'
        );
      } else if (isRctOnly || isSystematicAndRct) {
        robSectionLines.push(
          '• Definitive full-text appraisal for RCTs: Cochrane RoB 2 (5 domains) assessment will be confirmed on full text by independent dual human review.'
        );
      } else {
        robSectionLines.push(
          '• Definitive full-text appraisal for RCTs: Cochrane RoB 2 (5 domains) assessment will be confirmed on full text by independent dual human review.',
          '• Definitive full-text appraisal for non-randomized studies: ROBINS-I assessment will be confirmed on full text by independent dual human review.'
        );
      }
      if (includeSystematic) {
        robSectionLines.push(
          '• Definitive full-text appraisal for systematic reviews: AMSTAR 2 checklist assessment will be confirmed on full text by independent dual human review.'
        );
      }
    }
  } else {
    robSectionLines.push(
      '• Pré-repérage indicatif sur titre/résumé (MeSHcraft Studio) : pré-évaluation harmonisée en 5 domaines (D1–D5 : sélection/randomisation, déviations/insu, données manquantes, mesure du critère de jugement, sélection du résultat rapporté), conçue uniquement comme aide préparatoire avant l\'adjudication définitive sur texte intégral par des relecteurs humains indépendants.',
      '• Court-circuit hors grille RoB 2 : les revues systématiques (relevant d\'AMSTAR 2), les revues narratives, éditoriaux, recommandations (`other`) et registres d\'essais sans résultats sont exclus de manière déterministe de la grille RoB 2 dédiée aux essais randomisés.'
    );
    if (isSystematicOnly && !hasRetainedPrimaryStudies) {
      robSectionLines.push(
        '• Adjudication définitive sur texte intégral pour les revues systématiques : l\'évaluation selon la grille AMSTAR 2 devra être confirmée sur texte intégral par double lecture humaine indépendante.'
      );
    } else {
      if (isPeco) {
        if (isRctOnly || isSystematicAndRct) {
          robSectionLines.push(
            '• Adjudication définitive sur texte intégral pour les essais contrôlés randomisés : l\'évaluation selon l\'outil Cochrane RoB 2 (5 domaines) devra être confirmée sur texte intégral par double lecture humaine indépendante.'
          );
        }
        robSectionLines.push(
          '• Adjudication définitive sur texte intégral pour les études observationnelles / d\'exposition : l\'évaluation selon l\'outil ROBINS-E / ROBINS-I devra être confirmée sur texte intégral par double lecture humaine indépendante.'
        );
      } else if (isRctOnly || isSystematicAndRct) {
        robSectionLines.push(
          '• Adjudication définitive sur texte intégral pour les essais contrôlés randomisés : l\'évaluation selon l\'outil Cochrane RoB 2 (5 domaines) devra être confirmée sur texte intégral par double lecture humaine indépendante.'
        );
      } else {
        robSectionLines.push(
          '• Adjudication définitive sur texte intégral pour les essais contrôlés randomisés : l\'évaluation selon l\'outil Cochrane RoB 2 (5 domaines) devra être confirmée sur texte intégral par double lecture humaine indépendante.',
          '• Adjudication définitive sur texte intégral pour les études non randomisées : l\'évaluation selon l\'outil ROBINS-I devra être confirmée sur texte intégral par double lecture humaine indépendante.'
        );
      }
      if (includeSystematic) {
        robSectionLines.push(
          '• Adjudication définitive sur texte intégral pour les revues systématiques : l\'évaluation selon la grille AMSTAR 2 devra être confirmée sur texte intégral par double lecture humaine indépendante.'
        );
      }
    }
  }

  const fullTextAppraisedCount = fullTextAllEvals.length;
  const totalIncludedCount = prisma.included.studiesIncluded;
  const awaitingFullTextCount = Math.max(0, totalIncludedCount - fullTextAppraisedCount);
  const hasPartialFullTextAdjudication =
    fullTextAppraisedCount > 0 && awaitingFullTextCount > 0 && prisma.eligibility.fullTextExcluded === 0;
  const hasCompletedFullTextAdjudication =
    prisma.eligibility.fullTextExcluded > 0 ||
    (fullTextAppraisedCount > 0 && awaitingFullTextCount === 0);

  const preselectedLabelFr =
    prisma.included.studiesIncluded === 1
      ? 'référence présélectionnée'
      : 'références présélectionnées';
  const preselectedLabelEn =
    prisma.included.studiesIncluded === 1
      ? 'record preselected'
      : 'records preselected';

  const sectionDEligibilityAndInclusionEn = hasPartialFullTextAdjudication
    ? `4. Full-text eligibility & appraisal (in progress):
   - ${prisma.eligibility.fullTextAssessed.toLocaleString(numLocale)} records retained after title/abstract screening for full-text eligibility
   - ${fullTextAppraisedCount.toLocaleString(numLocale)} study(ies) already appraised on full text (PDF / PMC Open Access)
   - ${awaitingFullTextCount.toLocaleString(numLocale)} preselected study(ies) awaiting full-text appraisal (abstract only)
   - ${pendingFullText.toLocaleString(numLocale)} record(s) pending full-text verification (Maybe)
   - 0 full-text reports excluded at this stage
5. Inclusion (full-text adjudication in progress):
   - ${totalIncludedCount.toLocaleString(numLocale)} studies retained at this stage (${fullTextAppraisedCount.toLocaleString(numLocale)} appraised on full text; ${awaitingFullTextCount.toLocaleString(numLocale)} preselected on abstract awaiting full text)`
    : hasCompletedFullTextAdjudication
      ? `4. Full-text eligibility:
   - ${prisma.eligibility.fullTextAssessed.toLocaleString(numLocale)} reports sought for full-text assessment${fullTextAppraisedCount > 0 ? ` (${fullTextAppraisedCount.toLocaleString(numLocale)} appraised on full text)` : ''}
   - ${pendingFullText.toLocaleString(numLocale)} reports pending full-text verification (Maybe)
   - ${prisma.eligibility.fullTextExcluded.toLocaleString(numLocale)} reports excluded after full-text reading${fullTextReasonsBlock ? `\n   - Exclusion reasons (Full text):\n${fullTextReasonsBlock}` : ''}
5. Final inclusion:
   - ${prisma.included.studiesIncluded.toLocaleString(numLocale)} studies included in the systematic review`
      : `4. Full-text eligibility (full-text adjudication pending):
   - ${prisma.eligibility.fullTextAssessed.toLocaleString(numLocale)} records retained after title/abstract screening for full-text eligibility (including ${pendingFullText.toLocaleString(numLocale)} pending full-text verification — Maybe)
   - 0 full-text reports excluded (full-text adjudication pending)
5. Title/abstract preselection prior to full-text reading:
   - ${prisma.included.studiesIncluded.toLocaleString(numLocale)} ${preselectedLabelEn} on title/abstract prior to full-text reading and potential consolidation of multiple reports of the same trial`;

  const sectionDEligibilityAndInclusionFr = hasPartialFullTextAdjudication
    ? `4. Éligibilité & adjudication sur texte intégral (en cours) :
   - ${prisma.eligibility.fullTextAssessed.toLocaleString(numLocale)} références retenues après titre/résumé pour éligibilité sur texte intégral
   - ${fullTextAppraisedCount.toLocaleString(numLocale)} étude(s) déjà évaluée(s) sur texte intégral (PDF / PMC Open Access)
   - ${awaitingFullTextCount.toLocaleString(numLocale)} étude(s) présélectionnée(s) en attente d'évaluation sur texte intégral (résumé seul)
   - ${pendingFullText.toLocaleString(numLocale)} référence(s) en attente de vérification (« À vérifier »)
   - 0 texte intégral exclu à ce stade
5. Inclusion (adjudication sur texte intégral en cours) :
   - ${totalIncludedCount.toLocaleString(numLocale)} études retenues à ce stade (${fullTextAppraisedCount.toLocaleString(numLocale)} évaluées sur texte intégral ; ${awaitingFullTextCount.toLocaleString(numLocale)} présélectionnées sur résumé en attente de texte intégral)`
    : hasCompletedFullTextAdjudication
      ? `4. Éligibilité sur texte intégral :
   - ${prisma.eligibility.fullTextAssessed.toLocaleString(numLocale)} articles retenus pour évaluation sur texte intégral${fullTextAppraisedCount > 0 ? ` (${fullTextAppraisedCount.toLocaleString(numLocale)} évalués sur texte intégral)` : ''}
   - ${pendingFullText.toLocaleString(numLocale)} articles en attente de vérification sur texte intégral (À vérifier)
   - ${prisma.eligibility.fullTextExcluded.toLocaleString(numLocale)} articles exclus après lecture intégrale${fullTextReasonsBlock ? `\n   - Motifs d'exclusion (Texte intégral) :\n${fullTextReasonsBlock}` : ''}
5. Inclusion finale :
   - ${prisma.included.studiesIncluded.toLocaleString(numLocale)} études incluses dans la revue systématique`
      : `4. Éligibilité sur texte intégral (adjudication sur texte intégral à compléter) :
   - ${prisma.eligibility.fullTextAssessed.toLocaleString(numLocale)} références retenues après titre/résumé pour éligibilité sur texte intégral (dont ${pendingFullText.toLocaleString(numLocale)} en attente de vérification — À vérifier)
   - 0 texte intégral exclu (adjudication sur texte intégral à compléter)
5. Présélection sur titre/résumé avant lecture intégrale :
   - ${prisma.included.studiesIncluded.toLocaleString(numLocale)} ${preselectedLabelFr} sur titre/résumé avant lecture intégrale et regroupement éventuel des rapports multiples d'un même essai`;

  const pharmaExpansionNote = buildPharmaExpansionMethodologyNote(mappedBlocks, locale);
  const aiDisclosureSection = buildAiTransparencyDisclosureSection(locale);
  const aiDisclosureBody = aiDisclosureSection.split('\n').slice(2).join('\n');

  const cleanCochraneQuery = cochraneQuery && cochraneQuery.trim().length > 0 ? cochraneQuery.trim() : '';

  if (isEn) {
    const sectionABody = `• Population (P)                  : ${populationDisplay}
• Intervention / Exposure (I/E)   : ${effectiveI || 'Not specified'}
• Comparator (C)                  : ${comparatorDisplay}
• Outcome (O)                     : ${outcomeDisplay}
• Exclusion (NOT)                 : ${exclusionDisplay}${prosperoSectionALine}

Research question:
"${researchQuestionText}"${effectiveNot ? `\nFormal clinical exclusion criteria: ${effectiveNot}` : ''}`;

    const sectionBBody = `1. Inclusion criteria:
${(inclusionCriteria && inclusionCriteria.length > 0)
  ? inclusionCriteria.map(c => `   - ${c}`).join('\n')
  : `   - ${studyDesignInclusionLine}
   - Target population (P): ${effectiveP || 'Per clinical protocol definition'}
   - Target intervention / exposure (I/E): ${effectiveI || 'Per clinical protocol definition'}
${hasComparator ? `   - Comparator (C): ${effectiveC}\n` : ''}${hasOutcome ? `   - Outcome (O): ${effectiveO}\n` : ''}   - ${languageEligibilityLine}`}

2. Exclusion criteria:
${(exclusionCriteria && exclusionCriteria.length > 0)
  ? exclusionCriteria.map(c => `   - ${c.trim()}`).join('\n')
  : defaultExclusionBullets}${sectionBCoherenceNote}`;

    const sectionCProse = `${databasesParagraph}${pharmaExpansionNote}${translationCaveatsBlock}`;
    const sectionCBlocks: MethodologyContentBlock[] = [
      { kind: 'text', text: sectionCProse },
      { kind: 'code', label: 'PubMed search strategy:', code: pubmedQuery },
      { kind: 'code', label: 'Embase search strategy:', code: embaseSection },
      ...(cleanCochraneQuery
        ? [{ kind: 'code' as const, label: 'Cochrane CENTRAL search strategy:', code: cleanCochraneQuery }]
        : [])
    ];

    const sectionDBody = `Study selection followed PRISMA 2020 guidelines:
1. Identification:
${identificationDetailLines.join('\n')}
2. Deduplication:
${dedupLine}
3. Title and abstract screening:
${screenedLine}
   - ${prisma.screening.recordsExcluded.toLocaleString(numLocale)} records excluded on title/abstract${screeningReasonsBlock ? `\n   - Exclusion reasons (Title/Abstract):\n${screeningReasonsBlock}` : ''}
${sectionDEligibilityAndInclusionEn}`;

    const sectionEBody = `Methodological quality appraisal combines an indicative title/abstract pre-screening aid (5 domains D1–D5) with definitive full-text adjudication using reference checklists:
${robSectionLines.join('\n')}`;

    const rawText = `========================================================================
CHAPTER: MATERIALS AND METHODS — SYSTEMATIC LITERATURE REVIEW
Methodological protocol: PRISMA 2020 & Cochrane Handbook Standards
Date generated: ${dateStr}${prosperoHeaderLine}
========================================================================

A. CLINICAL FRAMING AND RESEARCH QUESTION (PICO / PECO MODEL)
------------------------------------------------------------------------
• Population (P)                  : ${populationDisplay}
• Intervention / Exposure (I/E)   : ${effectiveI || 'Not specified'}
• Comparator (C)                  : ${comparatorDisplay}
• Outcome (O)                     : ${outcomeDisplay}
• Exclusion (NOT)                 : ${exclusionDisplay}${prosperoSectionALine}

Research question:
"${researchQuestionText}"
${effectiveNot ? `Formal clinical exclusion criteria: ${effectiveNot}\n` : ''}
B. ELIGIBILITY CRITERIA
------------------------------------------------------------------------
${sectionBBody}


C. LITERATURE SEARCH STRATEGY
------------------------------------------------------------------------
${sectionCProse}

PubMed search strategy:
${pubmedQuery}

Embase search strategy:
${embaseSection}${cochraneSection}


D. STUDY SELECTION PROCESS & PRISMA 2020 FLOW
------------------------------------------------------------------------
${sectionDBody}


E. RISK OF BIAS ASSESSMENT
------------------------------------------------------------------------
${sectionEBody}


${aiDisclosureSection}
========================================================================`;

    return {
      locale,
      title: 'CHAPTER: MATERIALS AND METHODS — SYSTEMATIC LITERATURE REVIEW',
      subtitle: 'Methodological protocol: PRISMA 2020 & Cochrane Handbook Standards',
      dateLine: `Date generated: ${dateStr}`,
      ...(cleanProsperoId ? { prosperoLine: `PROSPERO registration: ${cleanProsperoId}` } : {}),
      sections: [
        { code: 'A', heading: 'A. CLINICAL FRAMING AND RESEARCH QUESTION (PICO / PECO MODEL)', blocks: [{ kind: 'text', text: sectionABody }] },
        { code: 'B', heading: 'B. ELIGIBILITY CRITERIA', blocks: [{ kind: 'text', text: sectionBBody }] },
        { code: 'C', heading: 'C. LITERATURE SEARCH STRATEGY', blocks: sectionCBlocks },
        { code: 'D', heading: 'D. STUDY SELECTION PROCESS & PRISMA 2020 FLOW', blocks: [{ kind: 'text', text: sectionDBody }] },
        { code: 'E', heading: 'E. RISK OF BIAS ASSESSMENT', blocks: [{ kind: 'text', text: sectionEBody }] },
        { code: 'F', heading: 'F. ARTIFICIAL INTELLIGENCE DISCLOSURE (ICMJE / PRISMA-trAIce)', blocks: [{ kind: 'text', text: aiDisclosureBody }] }
      ],
      rawText
    };
  }

  const sectionABodyFr = `• Population (P)                  : ${populationDisplay}
• Intervention / Exposition (I/E) : ${effectiveI || 'Non spécifiée'}
• Comparateur (C)                 : ${comparatorDisplay}
• Outcome (O)                     : ${outcomeDisplay}
• Exclusion (NOT)                 : ${exclusionDisplay}${prosperoSectionALine}

Question de recherche formulée :
"${researchQuestionText}"${effectiveNot ? `\nCritères formels d'exclusion clinique : ${effectiveNot}` : ''}`;

  const sectionBBodyFr = `1. Critères d'inclusion :
${(inclusionCriteria && inclusionCriteria.length > 0) 
  ? inclusionCriteria.map(c => `   - ${c}`).join('\n') 
  : `   - ${studyDesignInclusionLine}
   - Population cible (P) : ${effectiveP || 'Selon définition clinique du protocole'}
   - Intervention / Exposition ciblée (I/E) : ${effectiveI || 'Selon définition clinique du protocole'}
${hasComparator ? `   - Comparateur (C) : ${effectiveC}\n` : ''}${hasOutcome ? `   - Critère de jugement (O) : ${effectiveO}\n` : ''}   - ${languageEligibilityLine}`}

2. Critères d'exclusion :
${(exclusionCriteria && exclusionCriteria.length > 0) 
  ? exclusionCriteria.map(c => `   - ${c.trim()}`).join('\n') 
  : defaultExclusionBullets}${sectionBCoherenceNote}`;

  const sectionCProseFr = `${databasesParagraph}${pharmaExpansionNote}${translationCaveatsBlock}`;
  const sectionCBlocksFr: MethodologyContentBlock[] = [
    { kind: 'text', text: sectionCProseFr },
    { kind: 'code', label: 'Équation de recherche PubMed :', code: pubmedQuery },
    { kind: 'code', label: 'Équation de recherche Embase :', code: embaseSection },
    ...(cleanCochraneQuery
      ? [{ kind: 'code' as const, label: 'Équation de recherche Cochrane CENTRAL :', code: cleanCochraneQuery }]
      : [])
  ];

  const sectionDBodyFr = `La sélection des études a suivi les recommandations PRISMA 2020 :
1. Identification :
${identificationDetailLines.join('\n')}
2. Dédoublonnage :
${dedupLine}
3. Sélection sur titre et résumé (Screening) :
${screenedLine}
   - ${prisma.screening.recordsExcluded.toLocaleString(numLocale)} références exclues sur titre/résumé${screeningReasonsBlock ? `\n   - Motifs d'exclusion (Titre/Résumé) :\n${screeningReasonsBlock}` : ''}
${sectionDEligibilityAndInclusionFr}`;

  const sectionEBodyFr = `L'évaluation de la qualité méthodologique combine un pré-repérage indicatif sur titre/résumé en 5 domaines (D1–D5) et une adjudication définitive sur texte intégral selon les grilles de référence internationales :
${robSectionLines.join('\n')}`;

  const rawTextFr = `========================================================================
CHAPITRE : MATÉRIEL ET MÉTHODES — REVUE SYSTÉMATIQUE DE LA LITTÉRATURE
Protocole méthodologique : Standards PRISMA 2020 & Guide Cochrane
Date de réalisation : ${dateStr}${prosperoHeaderLine}
========================================================================

A. CADRAGE ET QUESTION DE RECHERCHE CLINIQUE (MODÈLE PICO / PECO)
------------------------------------------------------------------------
• Population (P)                  : ${populationDisplay}
• Intervention / Exposition (I/E) : ${effectiveI || 'Non spécifiée'}
• Comparateur (C)                 : ${comparatorDisplay}
• Outcome (O)                     : ${outcomeDisplay}
• Exclusion (NOT)                 : ${exclusionDisplay}${prosperoSectionALine}

Question de recherche formulée :
"${researchQuestionText}"
${effectiveNot ? `Critères formels d'exclusion clinique : ${effectiveNot}\n` : ''}
B. CRITÈRES D'ÉLIGIBILITÉ
------------------------------------------------------------------------
${sectionBBodyFr}


C. STRATÉGIE DE RECHERCHE DOCUMENTAIRE
------------------------------------------------------------------------
${sectionCProseFr}

Équation de recherche PubMed :
${pubmedQuery}

Équation de recherche Embase :
${embaseSection}${cochraneSection}


D. PROCESSUS DE SÉLECTION & DIAGRAMME DE FLUX PRISMA 2020
------------------------------------------------------------------------
${sectionDBodyFr}


E. ÉVALUATION DU RISQUE DE BIAIS
------------------------------------------------------------------------
${sectionEBodyFr}


${aiDisclosureSection}
========================================================================`;

  return {
    locale,
    title: 'CHAPITRE : MATÉRIEL ET MÉTHODES — REVUE SYSTÉMATIQUE DE LA LITTÉRATURE',
    subtitle: 'Protocole méthodologique : Standards PRISMA 2020 & Guide Cochrane',
    dateLine: `Date de réalisation : ${dateStr}`,
    ...(cleanProsperoId ? { prosperoLine: `Enregistrement PROSPERO : ${cleanProsperoId}` } : {}),
    sections: [
      { code: 'A', heading: 'A. CADRAGE ET QUESTION DE RECHERCHE CLINIQUE (MODÈLE PICO / PECO)', blocks: [{ kind: 'text', text: sectionABodyFr }] },
      { code: 'B', heading: 'B. CRITÈRES D\'ÉLIGIBILITÉ', blocks: [{ kind: 'text', text: sectionBBodyFr }] },
      { code: 'C', heading: 'C. STRATÉGIE DE RECHERCHE DOCUMENTAIRE', blocks: sectionCBlocksFr },
      { code: 'D', heading: 'D. PROCESSUS DE SÉLECTION & DIAGRAMME DE FLUX PRISMA 2020', blocks: [{ kind: 'text', text: sectionDBodyFr }] },
      { code: 'E', heading: 'E. ÉVALUATION DU RISQUE DE BIAIS', blocks: [{ kind: 'text', text: sectionEBodyFr }] },
      { code: 'F', heading: 'F. DÉCLARATION D\'USAGE DE L\'INTELLIGENCE ARTIFICIELLE (ICMJE / PRISMA-trAIce)', blocks: [{ kind: 'text', text: aiDisclosureBody }] }
    ],
    rawText: rawTextFr
  };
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
  mappedBlocks?: readonly MappedBlock[],
  robEvaluations?: Readonly<Record<string, Rob2ArticleEvaluation>>,
  includedRecordKeys?: readonly string[]
): string {
  return buildThesisMethodologyDocument(
    pico,
    pubmedQuery,
    embaseQuery,
    prisma,
    inclusionCriteria,
    exclusionCriteria,
    cochraneQuery,
    locale,
    includedDesignCounts,
    prosperoId,
    settings,
    mappedBlocks,
    robEvaluations,
    includedRecordKeys
  ).rawText;
}

/**
 * Génère la section F de déclaration d'usage de l'IA (ICMJE / PRISMA-trAIce)
 * en lisant dynamiquement les modèles configurés dans `src/config/models.json`.
 */
export function buildAiTransparencyDisclosureSection(
  locale: PrismaReportLocale = 'fr'
): string {
  const picoModel = getRoleModelConfig('extract_pico').primary;
  const normalizeModel = getRoleModelConfig('normalize_pico').primary;
  const picoModelsLabel =
    picoModel === normalizeModel ? picoModel : `${picoModel} / ${normalizeModel}`;
  const auditModel = getRoleModelConfig('audit_press').primary;
  const patchModel = getRoleModelConfig('patch_ast').primary;
  const auditPatchModelsLabel =
    auditModel === patchModel ? auditModel : `${auditModel} / ${patchModel}`;
  const screenModel = getRoleModelConfig('screen_batch').primary;
  const robBatchModel = getRoleModelConfig('rob_batch').primary;
  const robFullTextModel = getRoleModelConfig('rob_fulltext').primary;
  const extractDataModel = getRoleModelConfig('extract_study_data').primary;

  if (locale === 'en') {
    return `F. ARTIFICIAL INTELLIGENCE DISCLOSURE (ICMJE / PRISMA-trAIce)
------------------------------------------------------------------------
• Platform and provider: MeSHcraft Studio, interfacing with the OpenAI API (models locked via the central application registry):
  - PICO/PECO structuring and normalization: ${picoModelsLabel}
  - Qualitative PRESS audit and AST refinement proposals: ${auditPatchModelsLabel}
  - Title/abstract assisted pre-screening: ${screenModel}
  - Indicative abstract-level risk of bias pre-appraisal: ${robBatchModel}
  - Full-text risk of bias appraisal (signaling questions): ${robFullTextModel}
  - Structured synthesis matrix data extraction: ${extractDataModel}
• Methodological safeguards and human responsibility: MeSH descriptor resolution (HeTOP / NCBI Entrez), multi-database Boolean compilation, and risk-of-bias decision trees (RoB 2 / ROBINS-I) are executed deterministically outside the LLM. Artificial intelligence is used strictly as a preparatory aid; search strategy validation, final study selection, risk-of-bias adjudication, and scientific interpretation remain under the sole responsibility of the human review team.`;
  }

  return `F. DÉCLARATION D'USAGE DE L'INTELLIGENCE ARTIFICIELLE (ICMJE / PRISMA-trAIce)
------------------------------------------------------------------------
• Plateforme et fournisseur : MeSHcraft Studio, utilisant l'API OpenAI (modèles verrouillés via le registre applicatif central) :
  - Structuration et normalisation PICO/PECO : ${picoModelsLabel}
  - Audit qualitatif PRESS et propositions d'affinage AST : ${auditPatchModelsLabel}
  - Pré-dépouillement titre/résumé (screening assisté) : ${screenModel}
  - Pré-repérage indicatif du risque de biais sur résumé : ${robBatchModel}
  - Évaluation du risque de biais sur texte intégral (questions de signalisation) : ${robFullTextModel}
  - Extraction structurée des données de la matrice de synthèse : ${extractDataModel}
• Encadrement méthodologique et responsabilité humaine : la résolution des descripteurs MeSH (HeTOP / NCBI Entrez), la compilation booléenne multi-bases et les arbres de décision du risque de biais (RoB 2 / ROBINS-I) sont exécutés de manière déterministe hors LLM. L'intelligence artificielle intervient exclusivement en assistance préparatoire ; la validation des équations, la sélection finale des études, l'adjudication du risque de biais et l'interprétation scientifique relèvent intégralement de la responsabilité de l'équipe de revue humaine.`;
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
  readonly robEvaluations?: Readonly<Record<string, Rob2ArticleEvaluation>>;
  readonly includedRecordKeys?: readonly string[];
}

export function buildPrismaReportDocument(
  pubmedQuery: string,
  stats: PrismaReportStatsInput,
  context?: PrismaReportContextInput
): PrismaReportDocument {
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

  const isEn = locale === 'en';
  const numLocale = isEn ? 'en-US' : 'fr-FR';
  const pubmedSummaryLine = isPartialPubmed
    ? isEn
      ? `   - PubMed: ${stats.pubmedCount.toLocaleString(numLocale)} (${pubmedLoadedCount.toLocaleString(numLocale)} loaded in preview; ${pubmedUnloadedCount.toLocaleString(numLocale)} not loaded)`
      : `   - PubMed : ${stats.pubmedCount.toLocaleString(numLocale)} (${pubmedLoadedCount.toLocaleString(numLocale)} chargées en aperçu ; ${pubmedUnloadedCount.toLocaleString(numLocale)} non chargées)`
    : `   - PubMed${isEn ? ':' : ' :'} ${stats.pubmedCount}`;

  const sourceSummaryLines = [
    pubmedSummaryLine,
    `   - Embase${isEn ? ':' : ' :'} ${stats.embaseCount}`,
    ...(cochraneEstimatedHits > 0
      ? [`   - Cochrane Library${isEn ? ':' : ' :'} ${cochraneEstimatedHits} (Reviews: ${cochraneReviewsHits}, CENTRAL: ${cochraneCentralHits})`]
      : []),
    ...(otherRisHits > 0 ? [`   - ${isEn ? 'Other RIS sources:' : 'Autres sources RIS :'} ${otherRisHits}`] : []),
    ...(registersHits > 0 ? [`   - ${isEn ? 'Including trial registers:' : 'Dont registres d\'essais :'} ${registersHits}`] : []),
    ...(isPartialPubmed
      ? [
          isEn
            ? `   - Locally loaded volume: ${loadedRawTotal.toLocaleString(numLocale)} loaded of ${stats.identifiedTotal.toLocaleString(numLocale)} identified`
            : `   - Volume chargé localement : ${loadedRawTotal.toLocaleString(numLocale)} chargées sur ${stats.identifiedTotal.toLocaleString(numLocale)} identifiées`
        ]
      : [])
  ].join('\n');

  const duplicatesLine = isPartialPubmed
    ? isEn
      ? `2. Duplicates removed (loaded corpus): ${stats.duplicatesRemoved} (${uniqueLoadedCount.toLocaleString(numLocale)} unique)`
      : `2. Doublons retirés (corpus chargé) : ${stats.duplicatesRemoved} (${uniqueLoadedCount.toLocaleString(numLocale)} uniques)`
    : isEn
      ? `2. Duplicates removed: ${stats.duplicatesRemoved}`
      : `2. Doublons retirés : ${stats.duplicatesRemoved}`;

  const screenedSummaryLine = pendingScreening > 0
    ? isEn
      ? `3. Records screened on title/abstract: ${stats.screened} (${pendingScreening} pending)`
      : `3. Références examinées sur titre/résumé : ${stats.screened} (${pendingScreening} en attente)`
    : isEn
      ? `3. Records screened on title/abstract: ${stats.screened}`
      : `3. Références examinées sur titre/résumé : ${stats.screened}`;

  const cleanProsperoId = (context?.prosperoId || '').trim();
  const topProsperoHeaderLine = cleanProsperoId
    ? isEn
      ? `\nPROSPERO registration: ${cleanProsperoId}`
      : `\nEnregistrement PROSPERO : ${cleanProsperoId}`
    : '';

  const methodology = buildThesisMethodologyDocument(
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
    context?.mappedBlocks,
    context?.robEvaluations,
    context?.includedRecordKeys
  );
  const thesisSection = methodology.rawText;

  const includedKeySet =
    context?.includedRecordKeys !== undefined
      ? new Set(context.includedRecordKeys)
      : null;
  const scopedRobEvalValues = Object.entries(context?.robEvaluations ?? {})
    .filter(([key, e]) => {
      if (!e) return false;
      if (!includedKeySet) return true;
      if (includedKeySet.has(key)) return true;
      const cleanPmid = e.pmid?.trim();
      return Boolean(cleanPmid && (includedKeySet.has(cleanPmid) || includedKeySet.has(`pmid:${cleanPmid}`)));
    })
    .map(([, e]) => e);
  const topFullTextAppraisedCount = scopedRobEvalValues.filter(
    (e) => e.sourceType === 'fulltext_pdf' || e.sourceType === 'fulltext_pmc'
  ).length;
  const topAwaitingFullTextCount = Math.max(0, stats.includedFinal - topFullTextAppraisedCount);
  const topHasPartialFullText =
    topFullTextAppraisedCount > 0 && topAwaitingFullTextCount > 0 && stats.excludedFullText === 0;
  const topHasCompletedFullText =
    stats.excludedFullText > 0 ||
    (topFullTextAppraisedCount > 0 && topAwaitingFullTextCount === 0);

  const flowEligibilityAndInclusionEn = topHasPartialFullText
    ? `5. Records retained for full-text eligibility: ${stats.fullTextAssessed}
   - Appraised on full text (PDF / PMC Open Access): ${topFullTextAppraisedCount}
   - Preselected awaiting full-text appraisal (abstract only): ${topAwaitingFullTextCount}
   - Pending full-text verification (Maybe): ${pendingFullText}
6. Full-text reports excluded: 0 (adjudication in progress)
7. Studies retained at this stage: ${stats.includedFinal} (${topFullTextAppraisedCount} appraised on full text; ${topAwaitingFullTextCount} awaiting full text)`
    : topHasCompletedFullText
      ? `5. Reports assessed / retained for full-text eligibility: ${stats.fullTextAssessed}${topFullTextAppraisedCount > 0 ? ` (${topFullTextAppraisedCount} appraised on full text)` : ''}
   - Pending full-text verification (Maybe): ${pendingFullText}
6. Full-text reports excluded: ${stats.excludedFullText}${fullTextReasonsBlock}
7. Studies included in qualitative / quantitative synthesis: ${stats.includedFinal}`
      : `5. Records retained after title/abstract screening for full-text eligibility: ${stats.fullTextAssessed}
   - Pending full-text verification (Maybe): ${pendingFullText}
6. Full-text reports excluded: 0 (full-text adjudication pending)
7. Records preselected on title/abstract (prior to full-text reading and consolidation of multiple reports of the same trial): ${stats.includedFinal}`;

  const flowEligibilityAndInclusionFr = topHasPartialFullText
    ? `5. Références retenues pour éligibilité sur texte intégral : ${stats.fullTextAssessed}
   - Évaluées sur texte intégral (PDF / PMC Open Access) : ${topFullTextAppraisedCount}
   - Présélectionnées en attente de texte intégral (résumé seul) : ${topAwaitingFullTextCount}
   - En attente de vérification (« À vérifier ») : ${pendingFullText}
6. Textes intégraux exclus : 0 (adjudication en cours)
7. Études retenues à ce stade : ${stats.includedFinal} (${topFullTextAppraisedCount} évaluées sur texte intégral ; ${topAwaitingFullTextCount} en attente de texte intégral)`
    : topHasCompletedFullText
      ? `5. Textes intégraux évalués / retenus pour éligibilité : ${stats.fullTextAssessed}${topFullTextAppraisedCount > 0 ? ` (${topFullTextAppraisedCount} évalués sur texte intégral)` : ''}
   - En attente de vérification sur texte intégral (À vérifier) : ${pendingFullText}
6. Textes intégraux exclus : ${stats.excludedFullText}${fullTextReasonsBlock}
7. Articles inclus définitivement dans la synthèse qualitative / quantitative : ${stats.includedFinal}`
      : `5. Références retenues après titre/résumé pour éligibilité sur texte intégral : ${stats.fullTextAssessed}
   - En attente de vérification sur texte intégral (À vérifier) : ${pendingFullText}
6. Textes intégraux exclus : 0 (adjudication sur texte intégral à compléter)
7. Références présélectionnées sur titre/résumé avant lecture intégrale (et regroupement éventuel des rapports multiples d'un même essai) : ${stats.includedFinal}`;

  if (isEn) {
    const flowTextEn = `1. Total records identified: ${stats.identifiedTotal}
${sourceSummaryLines}
${duplicatesLine}
${screenedSummaryLine}
4. Records excluded on title/abstract: ${stats.excludedScreening}${screeningReasonsBlock}
${flowEligibilityAndInclusionEn}`;
    const rawText = `========================================================================
PRISMA 2020 METHODOLOGICAL REPORT — SYSTEMATIC LITERATURE REVIEW${topProsperoHeaderLine}
========================================================================

PRIMARY SEARCH STRATEGY (PUBMED):
${pubmedQuery}

DETAILED SELECTION FLOW:
${flowTextEn}

${thesisSection}`;

    return {
      locale,
      headerTitle: 'PRISMA 2020 METHODOLOGICAL REPORT — SYSTEMATIC LITERATURE REVIEW',
      ...(cleanProsperoId ? { prosperoLine: `PROSPERO registration: ${cleanProsperoId}` } : {}),
      primaryQueryLabel: 'PRIMARY SEARCH STRATEGY (PUBMED):',
      pubmedQuery,
      flowHeading: 'DETAILED SELECTION FLOW:',
      flowLines: flowTextEn.split('\n'),
      methodology,
      rawText
    };
  }

  const flowTextFr = `1. Références identifiées au total : ${stats.identifiedTotal}
${sourceSummaryLines}
${duplicatesLine}
${screenedSummaryLine}
4. Références exclues sur titre/résumé : ${stats.excludedScreening}${screeningReasonsBlock}
${flowEligibilityAndInclusionFr}`;
  const rawTextFr = `========================================================================
RAPPORT MÉTHODOLOGIQUE PRISMA 2020 — REVUE SYSTÉMATIQUE DE LA LITTÉRATURE${topProsperoHeaderLine}
========================================================================

ÉQUATION DE RECHERCHE PRINCIPALE (PUBMED) :
${pubmedQuery}

FLUX DE SÉLECTION DÉTAILLÉ :
${flowTextFr}

${thesisSection}`;

  return {
    locale,
    headerTitle: 'RAPPORT MÉTHODOLOGIQUE PRISMA 2020 — REVUE SYSTÉMATIQUE DE LA LITTÉRATURE',
    ...(cleanProsperoId ? { prosperoLine: `Enregistrement PROSPERO : ${cleanProsperoId}` } : {}),
    primaryQueryLabel: 'ÉQUATION DE RECHERCHE PRINCIPALE (PUBMED) :',
    pubmedQuery,
    flowHeading: 'FLUX DE SÉLECTION DÉTAILLÉ :',
    flowLines: flowTextFr.split('\n'),
    methodology,
    rawText: rawTextFr
  };
}

export function generatePrismaReportText(
  pubmedQuery: string,
  stats: PrismaReportStatsInput,
  context?: PrismaReportContextInput
): string {
  return buildPrismaReportDocument(pubmedQuery, stats, context).rawText;
}
