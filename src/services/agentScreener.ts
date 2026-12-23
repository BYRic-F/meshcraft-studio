/**
 * Agent de Dépouillement Clinique — OpenAI Cloud (Tier 'batch' : gpt-6.1-terra -> gpt-6-luna)
 *
 * L'analyse sémantique est effectuée par le modèle OpenAI haut-débit (Tier 'batch')
 * qui lit le titre, le résumé compressé et les descripteurs MeSH réels de chaque notice bibliographique.
 */

import {
  aiScreenBatchArticles,
  allowsSecondaryLiterature,
  isFatalAuthErrorMessage,
  isSystematicOnlyScreening,
  normalizeScreeningDateRange,
  BatchScreenItemResult,
  PRISMA_EXCLUSION_LABELS_FR,
  ScreeningContext,
  ScreeningJsonParseError,
  formatPrismaExclusionReason,
  getAiConfig,
  getActiveProviderLabel,
  mapErrorToUserMessage
} from './localAiService';
import {
  BibliographicSource,
  CanonicalStudyRecord,
  StudyEvaluatorKind,
  StudyIdentifiers,
  StudyRecordKind,
  buildCanonicalRecordId,
  extractFirstAuthorSurname,
  extractPubYear,
  getArticleKey,
  inferRecordKindFromPubTypes,
  isConferenceAbstractRecord,
  isTrialRegistryOrProtocolRecord,
  normalizeDoi,
  normalizePmcId,
  normalizePmid,
  normalizeTitleForDedup,
  resolvePreferredUrl
} from './studyRecordTypes';

export type {
  BibliographicSource,
  CanonicalStudyRecord,
  ScreeningContext,
  StudyEvaluatorKind,
  StudyIdentifiers,
  StudyRecordKind
};

export interface ScreenedArticle {
  id?: string;
  pmid: string;
  doi?: string;
  identifiers?: StudyIdentifiers;
  sources?: readonly BibliographicSource[];
  recordKind?: StudyRecordKind;
  title: string;
  authors: string;
  source: string;
  pubDate: string;
  volume?: string;
  issue?: string;
  startPage?: string;
  endPage?: string;
  abstract: string;
  meshHeadings: string[];
  publicationTypes?: string[];
  language?: string;
  status: 'pending' | 'included' | 'maybe' | 'excluded' | 'error';
  exclusionReason?: string;
  evidenceSnippet?: string;
  url: string;
  evaluatedBy?: StudyEvaluatorKind;
  evaluatedModel?: string;
}

export interface ScreeningReport {
  totalScreened: number;
  totalIncluded: number;
  totalMaybe?: number;
  totalExcluded: number;
  totalPending?: number;
  failedPendingCount?: number;
  failedRecordKeys?: readonly string[];
  lastErrorMessage?: string;
  exclusionBreakdown: Array<{ reason: string; count: number; pmids: string[] }>;
  screenedArticles: ScreenedArticle[];
}

function hasMissingOrEmptyAbstract(abstractText?: string): boolean {
  if (!abstractText) return true;
  const clean = abstractText.trim();
  if (clean.length < 25) return true;
  if (/aucun r[ée]sum[ée] disponible|no abstract available/i.test(clean)) return true;
  return false;
}

const NARRATIVE_OR_EDITORIAL_PUBTYPE_SET = new Set([
  'review',
  'editorial',
  'comment',
  'letter',
  'practice guideline',
  'guideline'
]);

const EXPLICIT_SECONDARY_SYNTHESIS_PUBTYPE_SET = new Set([
  'systematic review',
  'meta-analysis',
  'network meta-analysis'
]);

const PRIMARY_STUDY_PUBTYPE_SET = new Set([
  'randomized controlled trial',
  'controlled clinical trial',
  'pragmatic clinical trial',
  'clinical trial',
  'clinical trial, phase i',
  'clinical trial, phase ii',
  'clinical trial, phase i/ii',
  'clinical trial, phase iii',
  'clinical trial, phase iv',
  'observational study',
  'comparative study',
  'multicenter study',
  'cohort studies'
]);

const PRIMARY_OR_SYSTEMATIC_PUBTYPE_SET = new Set([
  ...EXPLICIT_SECONDARY_SYNTHESIS_PUBTYPE_SET,
  ...PRIMARY_STUDY_PUBTYPE_SET
]);

const PRIMARY_OR_SYSTEMATIC_TEXT_RE =
  /\b(?:systematic\s+review|meta[\s-]analysis|randomi[sz]ed|clinical\s+trial|cohort|case[\s-]control|observational|multicenter\s+study)\b/i;

const PURE_NON_ORIGINAL_PUBTYPE_SET = new Set([
  'editorial',
  'comment',
  'letter'
]);

const RETRACTED_ERRATUM_OR_GUIDELINE_PUBTYPE_SET = new Set([
  'retracted publication',
  'retraction of publication',
  'published erratum',
  'corrected and republished article',
  'practice guideline',
  'guideline'
]);

const SECONDARY_OR_REVIEW_PUBTYPE_SET = new Set([
  'review',
  'systematic review',
  'meta-analysis',
  'network meta-analysis'
]);

const PRIMARY_EXCLUDING_REVIEW_PUBTYPE_SET = new Set([
  ...PRIMARY_STUDY_PUBTYPE_SET,
  'case reports',
  'evaluation study',
  'validation study'
]);

const PRIMARY_STUDY_MARKER_RE =
  /\b(?:randomi[sz]ed|clinical\s+trial|cohort|case[\s-]control|cross[\s-]sectional|observational|multicenter|double[\s-]blind|placebo[\s-]controlled)\b/i;

const SR_MA_PROTOCOL_TITLE_RE =
  /\b(?:protocol\s+for\s+a\s+(?:systematic\s+review|scoping\s+review|meta[\s-]analysis)|(?:systematic\s+review|scoping\s+review|meta[\s-]analysis|network\s+meta[\s-]analysis)(?:\s+and\s+(?:network\s+)?meta[\s-]analysis)?(?:\s*[:\-–—]?\s*(?:a\s+)?(?:study\s+)?protocol|\s+protocol)|protocol\s+(?:of|for)\s+(?:a\s+)?(?:systematic|scoping)\s+review)\b/i;

const FOUR_DIGIT_YEAR_RE = /\b(19\d{2}|20\d{2})\b/;

const ELIGIBLE_STUDY_PUBTYPE_RE =
  /\b(?:randomized\s+controlled\s+trial|controlled\s+clinical\s+trial|pragmatic\s+clinical\s+trial|clinical\s+trial|clinical\s+study|observational\s+study|comparative\s+study|multicenter\s+study|cohort\s+studies|systematic\s+review|meta[\s-]analysis|equivalence\s+trial|evaluation\s+study|validation\s+study|case\s+reports)\b/i;

const RESEARCH_LETTER_OR_BRIEF_REPORT_RE =
  /\b(?:research\s+letter|brief\s+(?:report|communication)|short\s+(?:report|communication)|original\s+investigation)\b/i;

function parseScreeningDateRangeYearBounds(
  rawDateRange?: string
): { readonly startYear?: number; readonly endYear?: number; readonly normalizedLabel: string } | null {
  const normalized = normalizeScreeningDateRange(rawDateRange);
  if (!normalized) return null;

  const yearMatches = Array.from(normalized.matchAll(/\b(19\d{2}|20\d{2})\b/g)).map((m) =>
    Number.parseInt(m[1], 10)
  );
  if (yearMatches.length >= 2) {
    const first = yearMatches[0];
    const second = yearMatches[1];
    return {
      startYear: Math.min(first, second),
      endYear: Math.max(first, second),
      normalizedLabel: normalized
    };
  }
  if (yearMatches.length === 1) {
    const singleYear = yearMatches[0];
    if (/^\s*[-–—≤<=]|(?:until|before|jusqu|avant)\b/i.test(normalized)) {
      return { endYear: singleYear, normalizedLabel: normalized };
    }
    if (/[-–—]\s*$|^(?:from|since|after|depuis|>=|≥)/i.test(normalized)) {
      return { startYear: singleYear, normalizedLabel: normalized };
    }
    return { startYear: singleYear, endYear: singleYear, normalizedLabel: normalized };
  }
  return null;
}

function isHumanClinicalReviewScope(screeningContext?: ScreeningContext): boolean {
  if (!screeningContext) return true;
  const normalizedFilters = (screeningContext.activeFilters ?? [])
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean);
  if (normalizedFilters.includes('humans_cochrane')) return true;
  if (screeningContext.approach === 'pico' || screeningContext.approach === 'peco') return true;
  return true;
}

export interface DeterministicScreeningPreFilterDecision {
  readonly status: 'maybe' | 'excluded';
  readonly exclusionReason?: string;
  readonly evidenceSnippet: string;
  readonly evaluatedBy: 'local_guardrail';
}

/**
 * Pré-filtre déterministe avant tout appel LLM (`aiScreenBatchArticles`) :
 * court-circuite avec 0 token les notices déjà caractérisables par leurs métadonnées structurées
 * (rétractations/errata/guidelines purs, hors-fenêtre temporelle certaine, préclinique animal pur,
 * protocoles de RS/MA hors littérature secondaire, protocoles/registres, abstracts de congrès,
 * types purement non originaux Editorial/Comment/Letter, revues narratives/secondaires pures, et résumés absents).
 */
export function evaluateDeterministicScreeningPreFilter(
  record: {
    readonly id?: string;
    readonly pmid?: string;
    readonly doi?: string;
    readonly url?: string;
    readonly source?: string;
    readonly pubDate?: string;
    readonly title?: string;
    readonly abstract?: string;
    readonly recordKind?: StudyRecordKind;
    readonly publicationTypes?: readonly string[];
    readonly meshHeadings?: readonly string[];
    readonly identifiers?: StudyIdentifiers;
  },
  screeningContext?: ScreeningContext
): DeterministicScreeningPreFilterDecision | null {
  const rawPubTypes = (record.publicationTypes ?? []).map((pt) => pt.trim()).filter(Boolean);
  const normalizedPubTypes = rawPubTypes.map((pt) => pt.toLowerCase());
  const hasPrimaryOrSystematicType = normalizedPubTypes.some((pt) =>
    PRIMARY_OR_SYSTEMATIC_PUBTYPE_SET.has(pt)
  );
  const hasExplicitSecondarySynthesis = normalizedPubTypes.some((pt) =>
    EXPLICIT_SECONDARY_SYNTHESIS_PUBTYPE_SET.has(pt)
  );
  const hasPrimaryStudyType = normalizedPubTypes.some((pt) =>
    PRIMARY_STUDY_PUBTYPE_SET.has(pt)
  );
  const secondaryAllowed = allowsSecondaryLiterature(screeningContext);

  // 1. Notices rétractées, errata et recommandations pures (hors type d'étude éligible)
  const matchedRetractedOrGuideline = rawPubTypes.filter((pt) =>
    RETRACTED_ERRATUM_OR_GUIDELINE_PUBTYPE_SET.has(pt.toLowerCase())
  );
  if (matchedRetractedOrGuideline.length > 0 && !hasPrimaryOrSystematicType) {
    return {
      status: 'excluded',
      exclusionReason: PRISMA_EXCLUSION_LABELS_FR.study_design,
      evidenceSnippet: `Type de publication exclu (${matchedRetractedOrGuideline.join(', ')}) : exclu de façon déterministe avant dépouillement IA.`,
      evaluatedBy: 'local_guardrail'
    };
  }

  // 2. Hors fenêtre temporelle certaine (`dateRange` actif + année 4 chiffres univoque sur `pubDate`)
  const dateBounds = parseScreeningDateRangeYearBounds(screeningContext?.dateRange);
  if (dateBounds) {
    const pubYearMatch = FOUR_DIGIT_YEAR_RE.exec(record.pubDate || '');
    if (pubYearMatch) {
      const pubYear = Number.parseInt(pubYearMatch[1], 10);
      const isBeforeStart = dateBounds.startYear !== undefined && pubYear < dateBounds.startYear;
      const isAfterEnd = dateBounds.endYear !== undefined && pubYear > dateBounds.endYear;
      if (isBeforeStart || isAfterEnd) {
        return {
          status: 'excluded',
          exclusionReason: PRISMA_EXCLUSION_LABELS_FR.other,
          evidenceSnippet: `Année de publication (${pubYear}) hors fenêtre temporelle configurée (${dateBounds.normalizedLabel}) : exclu de façon déterministe.`,
          evaluatedBy: 'local_guardrail'
        };
      }
    }
  }

  // 3. Modèle préclinique animal pur (`Animals` sans `Humans` dans `meshHeadings` + aucun type d'étude clinique humaine)
  if (isHumanClinicalReviewScope(screeningContext) && (record.meshHeadings?.length ?? 0) > 0) {
    const mainMeshHeadings = (record.meshHeadings ?? []).map((mh) =>
      mh.split('/')[0].replace(/^\*+/, '').trim().toLowerCase()
    );
    const hasAnimalsMesh = mainMeshHeadings.includes('animals');
    const hasHumansMesh = mainMeshHeadings.includes('humans');
    const hasHumanClinicalPubType = normalizedPubTypes.some(
      (pt) => PRIMARY_STUDY_PUBTYPE_SET.has(pt) || ELIGIBLE_STUDY_PUBTYPE_RE.test(pt)
    );
    if (hasAnimalsMesh && !hasHumansMesh && !hasHumanClinicalPubType) {
      return {
        status: 'excluded',
        exclusionReason: PRISMA_EXCLUSION_LABELS_FR.preclinical,
        evidenceSnippet:
          'Descripteur MeSH Animals sans Humans ni type d\'étude clinique humaine : modèle préclinique exclu de façon déterministe.',
        evaluatedBy: 'local_guardrail'
      };
    }
  }

  // 4. Protocoles de revues systématiques / méta-analyses lorsque la littérature secondaire n'est pas autorisée
  if (
    !secondaryAllowed &&
    !hasPrimaryStudyType &&
    SR_MA_PROTOCOL_TITLE_RE.test(record.title || '')
  ) {
    return {
      status: 'excluded',
      exclusionReason: PRISMA_EXCLUSION_LABELS_FR.study_design,
      evidenceSnippet:
        'Protocole de revue systématique / méta-analyse exclu en revue d\'études primaires (0 token).',
      evaluatedBy: 'local_guardrail'
    };
  }

  if (isTrialRegistryOrProtocolRecord(record)) {
    return {
      status: 'maybe',
      evidenceSnippet:
        "Protocole ou fiche de registre d'essai sans résultats publiés : retenu par précaution pour vérification (directive Cochrane / PRISMA 2020).",
      evaluatedBy: 'local_guardrail'
    };
  }

  if (isConferenceAbstractRecord(record)) {
    return {
      status: 'maybe',
      evidenceSnippet:
        "Abstract de congrès isolé : à vérifier pour rechercher une publication complète (directive Cochrane / PRISMA 2020).",
      evaluatedBy: 'local_guardrail'
    };
  }

  const matchedNonOriginal = rawPubTypes.filter((pt) =>
    PURE_NON_ORIGINAL_PUBTYPE_SET.has(pt.toLowerCase())
  );

  if (matchedNonOriginal.length > 0) {
    const hasEligibleStudyType = normalizedPubTypes.some(
      (pt) => PRIMARY_OR_SYSTEMATIC_PUBTYPE_SET.has(pt) || ELIGIBLE_STUDY_PUBTYPE_RE.test(pt)
    );
    const isResearchLetter =
      RESEARCH_LETTER_OR_BRIEF_REPORT_RE.test(record.title || '') ||
      normalizedPubTypes.some((pt) => RESEARCH_LETTER_OR_BRIEF_REPORT_RE.test(pt));

    if (!hasEligibleStudyType && !isResearchLetter) {
      return {
        status: 'excluded',
        exclusionReason: PRISMA_EXCLUSION_LABELS_FR.study_design,
        evidenceSnippet: `Type de publication non original (${matchedNonOriginal.join(', ')}) : exclu de façon déterministe avant dépouillement IA.`,
        evaluatedBy: 'local_guardrail'
      };
    }
  }

  if (isSystematicOnlyScreening(screeningContext)) {
    if (hasPrimaryStudyType && !hasExplicitSecondarySynthesis) {
      return {
        status: 'excluded',
        exclusionReason: PRISMA_EXCLUSION_LABELS_FR.study_design,
        evidenceSnippet:
          'Étude primaire isolée exclue de façon déterministe en mode Revues systématiques / Méta-analyses exclusif.',
        evaluatedBy: 'local_guardrail'
      };
    }
  }

  // 5. Revues narratives pures / synthèses secondaires sans données primaires lorsque !allowsSecondaryLiterature (AVANT hasMissingOrEmptyAbstract)
  if (!secondaryAllowed) {
    const hasSecondaryOrReviewType = normalizedPubTypes.some((pt) =>
      SECONDARY_OR_REVIEW_PUBTYPE_SET.has(pt)
    );
    const hasPrimaryExcludingReviewType = normalizedPubTypes.some((pt) =>
      PRIMARY_EXCLUDING_REVIEW_PUBTYPE_SET.has(pt)
    );
    if (hasSecondaryOrReviewType && !hasPrimaryExcludingReviewType) {
      const combinedText = `${record.title || ''} ${record.abstract || ''}`;
      if (hasExplicitSecondarySynthesis || !PRIMARY_STUDY_MARKER_RE.test(combinedText)) {
        return {
          status: 'excluded',
          exclusionReason: PRISMA_EXCLUSION_LABELS_FR.study_design,
          evidenceSnippet: hasExplicitSecondarySynthesis
            ? 'Revue systématique / méta-analyse / NMA exclue en revue d\'études primaires (utile pour recoupement bibliographique / snowballing).'
            : 'Revue narrative / synthèse sans marqueur d\'étude primaire exclue de façon déterministe avant dépouillement IA.',
          evaluatedBy: 'local_guardrail'
        };
      }
    }
  }

  if (hasMissingOrEmptyAbstract(record.abstract)) {
    return {
      status: 'maybe',
      evidenceSnippet:
        "Résumé absent dans la notice : retenu par précaution pour vérification sur texte intégral (directive Cochrane / PRISMA 2020).",
      evaluatedBy: 'local_guardrail'
    };
  }

  return null;
}

/**
 * Garde-fou déterministe de précaution Cochrane au dépouillement :
 * plafonne toute décision IA `'included'` en `'maybe'` (À vérifier) si la notice est
 * un protocole/fiche registre sans résultats publiés, un abstract de congrès isolé,
 * ou une revue narrative / éditorial probable dépourvu de marqueurs d'étude primaire ou systématique.
 */
export function applyScreeningPrecautionGuardrail(
  record: {
    readonly id?: string;
    readonly pmid?: string;
    readonly doi?: string;
    readonly url?: string;
    readonly source?: string;
    readonly title?: string;
    readonly abstract?: string;
    readonly recordKind?: StudyRecordKind;
    readonly publicationTypes?: readonly string[];
    readonly identifiers?: StudyIdentifiers;
  },
  aiDecision: Pick<BatchScreenItemResult, 'status' | 'evidenceSnippet' | 'exclusionCategory'>,
  screeningContext?: ScreeningContext
): {
  readonly status: BatchScreenItemResult['status'];
  readonly exclusionCategory?: BatchScreenItemResult['exclusionCategory'];
  readonly evidenceSnippet?: string;
} {
  if (aiDecision.status !== 'included') {
    return {
      status: aiDecision.status,
      ...(aiDecision.exclusionCategory ? { exclusionCategory: aiDecision.exclusionCategory } : {}),
      ...(aiDecision.evidenceSnippet ? { evidenceSnippet: aiDecision.evidenceSnippet } : {})
    };
  }

  if (isTrialRegistryOrProtocolRecord(record)) {
    return {
      status: 'maybe',
      evidenceSnippet: 'Protocole / registre sans résultats publiés : à vérifier.'
    };
  }

  if (isConferenceAbstractRecord(record)) {
    return {
      status: 'maybe',
      evidenceSnippet: 'Abstract de congrès : vérifier l\'existence d\'une publication complète.'
    };
  }

  const normalizedPubTypes = (record.publicationTypes ?? [])
    .map((pt) => pt.trim().toLowerCase())
    .filter(Boolean);

  const hasExplicitSecondarySynthesis = normalizedPubTypes.some((pt) =>
    EXPLICIT_SECONDARY_SYNTHESIS_PUBTYPE_SET.has(pt)
  );
  const hasPrimaryStudyType = normalizedPubTypes.some((pt) =>
    PRIMARY_STUDY_PUBTYPE_SET.has(pt)
  );

  if (!allowsSecondaryLiterature(screeningContext)) {
    if (hasExplicitSecondarySynthesis && !hasPrimaryStudyType) {
      return {
        status: 'excluded',
        exclusionCategory: 'study_design',
        evidenceSnippet:
          'Revue systématique / méta-analyse / NMA exclue en revue d\'études primaires (utile pour recoupement bibliographique / snowballing).'
      };
    }
  } else if (isSystematicOnlyScreening(screeningContext)) {
    if (hasPrimaryStudyType && !hasExplicitSecondarySynthesis) {
      return {
        status: 'excluded',
        exclusionCategory: 'study_design',
        evidenceSnippet:
          'Étude primaire isolée exclue en mode Revues systématiques / Méta-analyses exclusif.'
      };
    }
  }

  const hasNarrativeOrEditorialType = normalizedPubTypes.some((pt) =>
    NARRATIVE_OR_EDITORIAL_PUBTYPE_SET.has(pt)
  );
  if (hasNarrativeOrEditorialType) {
    const hasPrimaryOrSystematicType = normalizedPubTypes.some((pt) =>
      PRIMARY_OR_SYSTEMATIC_PUBTYPE_SET.has(pt)
    );
    const combinedText = `${record.title || ''} ${record.abstract || ''}`;
    if (
      !hasPrimaryOrSystematicType &&
      !PRIMARY_OR_SYSTEMATIC_TEXT_RE.test(combinedText) &&
      !RESEARCH_LETTER_OR_BRIEF_REPORT_RE.test(record.title || '')
    ) {
      return {
        status: 'maybe',
        evidenceSnippet: 'Revue narrative / éditorial probable : vérifier l\'existence de données primaires.'
      };
    }
  }

  return {
    status: aiDecision.status,
    ...(aiDecision.evidenceSnippet ? { evidenceSnippet: aiDecision.evidenceSnippet } : {})
  };
}

export interface RawPubMedArticleInput {
  readonly id?: string;
  readonly pmid?: string | number;
  readonly pmcid?: string | null;
  readonly doi?: string | null;
  readonly identifiers?: StudyIdentifiers;
  readonly sources?: readonly BibliographicSource[];
  readonly recordKind?: StudyRecordKind;
  readonly title?: string;
  readonly authors?: string;
  readonly source?: string;
  readonly pubDate?: string;
  readonly volume?: string;
  readonly issue?: string;
  readonly startPage?: string;
  readonly endPage?: string;
  readonly abstract?: string;
  readonly meshHeadings?: readonly string[];
  readonly publicationTypes?: readonly string[];
  readonly language?: string;
  readonly url?: string;
}

/**
 * Normalise une notice brute PubMed (ou un objet compatible) vers le format canonique `CanonicalStudyRecord`.
 */
export function normalizePubMedToCanonical(art: RawPubMedArticleInput): CanonicalStudyRecord {
  const pmid = normalizePmid(art.pmid) ?? (art.pmid !== undefined ? String(art.pmid).trim() : '');
  const pmcid = normalizePmcId(art.identifiers?.pmcid ?? art.pmcid);
  const doi = normalizeDoi(art.doi);
  const title = art.title || '';
  const authors = art.authors || '';
  const pubDate = art.pubDate || '';
  const publicationTypes = Array.isArray(art.publicationTypes) ? [...art.publicationTypes] : [];
  const identifiers: StudyIdentifiers = {
    ...(normalizePmid(pmid) ? { pmid } : {}),
    ...(pmcid ? { pmcid } : {}),
    ...(doi ? { doi } : {})
  };
  const id = buildCanonicalRecordId(
    identifiers,
    normalizeTitleForDedup(title),
    extractFirstAuthorSurname(authors),
    extractPubYear(pubDate)
  );
  const url = resolvePreferredUrl(
    identifiers,
    art.url || (pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : '')
  );

  return {
    id,
    pmid,
    ...(doi ? { doi } : {}),
    identifiers,
    sources: ['pubmed'],
    recordKind: inferRecordKindFromPubTypes(publicationTypes, 'pubmed'),
    title,
    authors,
    source: art.source || '',
    pubDate,
    abstract: art.abstract || '',
    meshHeadings: Array.isArray(art.meshHeadings) ? [...art.meshHeadings] : [],
    publicationTypes,
    url,
    status: 'pending'
  };
}

/**
 * Initialise la liste des articles reçus de PubMed en statut "En attente de dépouillement"
 */
export function initializeUnscreenedArticles(articles: readonly RawPubMedArticleInput[]): ScreenedArticle[] {
  if (!articles || articles.length === 0) return [];
  return articles.map(art => normalizePubMedToCanonical(art));
}

export const SCREENING_BATCH_SIZE = 15;
export const SCREENING_CONCURRENCY = 4;

/**
 * Dépouillement clinique intégral par lots avec respect du principe de précaution Cochrane.
 * Émet les résultats par lots (`onArticlesScreenedBatch`) pour une fusion O(N) sans re-rendus unitaires.
 * Propage toute erreur d'authentification, de quota ou de réponse invalide vers l'interface appelante.
 */
export async function runAgentScreeningDeep(
  articles: readonly RawPubMedArticleInput[],
  pico: { p: string; i: string; c: string; o: string; not?: string },
  onProgress?: (current: number, total: number, articleTitle: string) => void,
  onArticlesScreenedBatch?: (batch: readonly ScreenedArticle[], completedCount: number, total: number) => void,
  shouldCancel?: () => boolean,
  abortSignal?: AbortSignal,
  screeningContext?: ScreeningContext
): Promise<ScreeningReport> {
  if (!articles || articles.length === 0) {
    return {
      totalScreened: 0,
      totalIncluded: 0,
      totalMaybe: 0,
      totalExcluded: 0,
      totalPending: 0,
      exclusionBreakdown: [],
      screenedArticles: []
    };
  }

  const total = articles.length;
  const config = getAiConfig();
  const BATCH_SIZE = SCREENING_BATCH_SIZE;
  const CONCURRENCY = SCREENING_CONCURRENCY;
  const providerLabel = getActiveProviderLabel(config, 'batch');
  const evaluatedBy = 'openai' as const;
  const includedFallbackNote =
    screeningContext?.approach === 'peco'
      ? 'Conforme aux critères PECO'
      : 'Conforme aux critères PICO';

  const isCancelled = (): boolean => Boolean(abortSignal?.aborted || (shouldCancel && shouldCancel()));

  interface IndexedArticle {
    readonly slotIndex: number;
    readonly article: RawPubMedArticleInput;
  }

  const screenedSlots: Array<ScreenedArticle | undefined> = new Array(total);
  let completedCount = 0;
  let failedPendingCount = 0;
  const failedRecordKeySet = new Set<string>();
  let lastErrorMessage: string | undefined;
  let fatalAuthError: Error | null = null;

  const buildCanonicalBase = (art: RawPubMedArticleInput): ScreenedArticle => {
    const rawPmid = art.pmid !== undefined ? String(art.pmid).trim() : '';
    const normPmid = normalizePmid(art.identifiers?.pmid ?? rawPmid);
    const normPmcId = normalizePmcId(art.identifiers?.pmcid ?? art.pmcid);
    const normDoi = normalizeDoi(art.identifiers?.doi ?? art.doi);
    const identifiers: StudyIdentifiers = {
      ...(art.identifiers ?? {}),
      ...(normPmid ? { pmid: normPmid } : {}),
      ...(normPmcId ? { pmcid: normPmcId } : {}),
      ...(normDoi ? { doi: normDoi } : {})
    };
    const sources: readonly BibliographicSource[] =
      art.sources && art.sources.length > 0 ? [...art.sources] : ['pubmed'];
    const publicationTypes = Array.isArray(art.publicationTypes) ? [...art.publicationTypes] : [];
    const recordKind: StudyRecordKind =
      art.recordKind ?? inferRecordKindFromPubTypes(publicationTypes, sources[0]);
    const title = art.title || '';
    const authors = art.authors || '';
    const pubDate = art.pubDate || '';
    const id =
      (typeof art.id === 'string' && art.id.trim().length > 0 ? art.id.trim() : undefined) ??
      buildCanonicalRecordId(
        identifiers,
        normalizeTitleForDedup(title),
        extractFirstAuthorSurname(authors),
        extractPubYear(pubDate)
      );
    const url = resolvePreferredUrl(
      identifiers,
      art.url || (normPmid ? `https://pubmed.ncbi.nlm.nih.gov/${normPmid}/` : '')
    );

    return {
      id,
      pmid: normPmid ?? rawPmid,
      ...(normDoi ? { doi: normDoi } : {}),
      identifiers,
      sources,
      recordKind,
      title,
      authors,
      source: art.source || '',
      pubDate,
      ...(art.volume ? { volume: art.volume } : {}),
      ...(art.issue ? { issue: art.issue } : {}),
      ...(art.startPage ? { startPage: art.startPage } : {}),
      ...(art.endPage ? { endPage: art.endPage } : {}),
      abstract: art.abstract || '',
      meshHeadings: Array.isArray(art.meshHeadings) ? [...art.meshHeadings] : [],
      publicationTypes,
      ...(art.language ? { language: art.language } : {}),
      status: 'pending',
      url
    };
  };

  const buildPendingArticle = (art: RawPubMedArticleInput): ScreenedArticle => buildCanonicalBase(art);

  const markItemsPending = (items: readonly IndexedArticle[], countAsFailure = false) => {
    for (const entry of items) {
      if (!screenedSlots[entry.slotIndex]) {
        const pendingArt = buildPendingArticle(entry.article);
        screenedSlots[entry.slotIndex] = pendingArt;
        if (countAsFailure) {
          failedPendingCount++;
          const failedKey = getArticleKey(pendingArt);
          if (failedKey) {
            failedRecordKeySet.add(failedKey);
          }
        }
      }
    }
  };

  const recordScreenedSlot = (slotIndex: number, screened: ScreenedArticle) => {
    screenedSlots[slotIndex] = screened;
    completedCount++;
  };

  /**
   * Traite un sous-lot d'articles ayant un résumé avec :
   * 1. 1 tentative automatique supplémentaire en cas d'échec de parsing JSON ;
   * 2. Bisection en 2 moitiés si l'échec persiste et que le sous-lot compte > 2 notices ;
   * 3. Émission groupée par lot via `onArticlesScreenedBatch`.
   */
  const screenAbstractSubBatch = async (
    itemsWithAbstract: readonly IndexedArticle[],
    allowBisection: boolean
  ): Promise<void> => {
    if (itemsWithAbstract.length === 0) return;
    if (isCancelled()) {
      markItemsPending(itemsWithAbstract, false);
      return;
    }

    const toPayload = (list: readonly IndexedArticle[]) =>
      list.map(({ article }) => {
        const base = buildCanonicalBase(article);
        return {
          id: base.id,
          pmid: base.pmid,
          ...(base.doi ? { doi: base.doi } : {}),
          ...(base.url ? { url: base.url } : {}),
          ...(base.source ? { source: base.source } : {}),
          ...(base.pubDate ? { pubDate: base.pubDate } : {}),
          identifiers: base.identifiers,
          sources: base.sources,
          recordKind: base.recordKind,
          ...(base.publicationTypes && base.publicationTypes.length > 0
            ? { publicationTypes: [...base.publicationTypes] }
            : {}),
          title: base.title,
          abstract: base.abstract,
          meshHeadings: [...base.meshHeadings]
        };
      });

    let evaluatedBatch: BatchScreenItemResult[] = [];
    let lastErr: unknown = null;
    let isParseFailure = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      if (isCancelled()) {
        markItemsPending(itemsWithAbstract, false);
        return;
      }
      try {
        evaluatedBatch = await aiScreenBatchArticles(
          toPayload(itemsWithAbstract),
          pico,
          abortSignal,
          screeningContext
        );
        lastErr = null;
        isParseFailure = false;
        break;
      } catch (err: unknown) {
        if (isCancelled() || (err instanceof DOMException && err.name === 'AbortError')) {
          markItemsPending(itemsWithAbstract, false);
          return;
        }
        lastErr = err;
        isParseFailure = err instanceof ScreeningJsonParseError;
        // Seul un échec de parsing JSON déclenche la 2e tentative automatique ; les erreurs auth/réseau/quota sortent immédiatement
        if (!isParseFailure) {
          break;
        }
      }
    }

    if (lastErr !== null) {
      if (isFatalAuthErrorMessage(lastErr)) {
        const formattedFatal = mapErrorToUserMessage(lastErr);
        lastErrorMessage = formattedFatal;
        fatalAuthError = lastErr instanceof Error ? lastErr : new Error(formattedFatal);
        markItemsPending(itemsWithAbstract, true);
        return;
      }
      if (isParseFailure && allowBisection && itemsWithAbstract.length > 2 && !isCancelled()) {
        const mid = Math.ceil(itemsWithAbstract.length / 2);
        await screenAbstractSubBatch(itemsWithAbstract.slice(0, mid), false);
        await screenAbstractSubBatch(itemsWithAbstract.slice(mid), false);
        return;
      }
      lastErrorMessage = mapErrorToUserMessage(lastErr);
      markItemsPending(itemsWithAbstract, true);
      return;
    }

    const evalMap = new Map<string, BatchScreenItemResult>();
    for (const e of evaluatedBatch) {
      if (e.recordId && e.recordId.trim()) {
        evalMap.set(e.recordId.trim(), e);
      }
      if (e.pmid && String(e.pmid).trim()) {
        evalMap.set(String(e.pmid).trim(), e);
      }
    }

    const missingEntries: IndexedArticle[] = [];
    const batchScreened: ScreenedArticle[] = [];
    for (const entry of itemsWithAbstract) {
      const { slotIndex, article } = entry;
      const base = buildCanonicalBase(article);
      const artKey = getArticleKey(base);
      const pmidTrimmed = String(base.pmid || '').trim();
      const aiRes = evalMap.get(artKey) ?? (pmidTrimmed ? evalMap.get(pmidTrimmed) : undefined);
      if (!aiRes) {
        missingEntries.push(entry);
        continue;
      }

      const guarded = applyScreeningPrecautionGuardrail(base, aiRes, screeningContext);
      const screened: ScreenedArticle = {
        ...base,
        status: guarded.status,
        exclusionReason:
          guarded.status === 'excluded'
            ? formatPrismaExclusionReason(
                guarded.exclusionCategory ?? aiRes.exclusionCategory,
                aiRes.exclusionReason
              )
            : undefined,
        evidenceSnippet:
          guarded.evidenceSnippet ||
          (guarded.status === 'included'
            ? includedFallbackNote
            : guarded.status === 'maybe'
              ? 'Information partielle au résumé : à vérifier sur texte intégral.'
              : PRISMA_EXCLUSION_LABELS_FR.other),
        evaluatedBy,
        ...(aiRes.evaluatedModel ? { evaluatedModel: aiRes.evaluatedModel } : {})
      };
      recordScreenedSlot(slotIndex, screened);
      batchScreened.push(screened);
    }

    if (batchScreened.length > 0 && !isCancelled()) {
      onArticlesScreenedBatch?.(batchScreened, completedCount, total);
    }

    // Si le modèle a omis quelques PMIDs dans un lot par ailleurs valide, tenter une passe réduite sur les manquants
    if (missingEntries.length > 0 && !isCancelled()) {
      if (allowBisection && missingEntries.length < itemsWithAbstract.length) {
        await screenAbstractSubBatch(missingEntries, false);
      } else if (allowBisection && missingEntries.length > 2) {
        const mid = Math.ceil(missingEntries.length / 2);
        await screenAbstractSubBatch(missingEntries.slice(0, mid), false);
        await screenAbstractSubBatch(missingEntries.slice(mid), false);
      } else {
        lastErrorMessage = `Réponse IA incomplète : ${missingEntries.length} notice(s) omise(s) dans le sous-lot.`;
        markItemsPending(missingEntries, true);
      }
    }
  };

  // 1. Pré-filtrage déterministe AVANT le découpage en lots (0 appel LLM) :
  //    protocoles/registres, abstracts de congrès, types purement non originaux (Editorial/Comment/Letter hors RCT/Research Letter) et notices sans résumé.
  const articlesForLlm: IndexedArticle[] = [];
  let preFilteredBatch: ScreenedArticle[] = [];
  for (let i = 0; i < total; i++) {
    const article = articles[i];
    const base = buildCanonicalBase(article);
    const deterministicDecision = evaluateDeterministicScreeningPreFilter(base, screeningContext);
    if (deterministicDecision) {
      const screened: ScreenedArticle = {
        ...base,
        status: deterministicDecision.status,
        ...(deterministicDecision.exclusionReason
          ? { exclusionReason: deterministicDecision.exclusionReason }
          : {}),
        evidenceSnippet: deterministicDecision.evidenceSnippet,
        evaluatedBy: deterministicDecision.evaluatedBy
      };
      recordScreenedSlot(i, screened);
      preFilteredBatch.push(screened);
      if (preFilteredBatch.length >= BATCH_SIZE) {
        onArticlesScreenedBatch?.(preFilteredBatch, completedCount, total);
        preFilteredBatch = [];
      }
    } else {
      articlesForLlm.push({ slotIndex: i, article });
    }
  }
  if (preFilteredBatch.length > 0) {
    onArticlesScreenedBatch?.(preFilteredBatch, completedCount, total);
  }

  const totalForLlm = articlesForLlm.length;
  const preFilteredCount = total - totalForLlm;
  const formatUnifiedProgressMessage = (): string => {
    const preFilterSuffix =
      preFilteredCount > 0 ? ` (${preFilteredCount} pré-filtrées localement)` : '';
    if (completedCount >= total) {
      return `Dépouillement terminé : ${completedCount} / ${total} notices traitées${preFilterSuffix}.`;
    }
    return `Analyse IA par ${providerLabel} : ${completedCount} / ${total} notices traitées${preFilterSuffix}...`;
  };

  if (preFilteredCount > 0 && !isCancelled()) {
    onProgress?.(completedCount, total, formatUnifiedProgressMessage());
  }

  const batches: Array<{ startIdx: number; items: readonly IndexedArticle[] }> = [];
  for (let i = 0; i < totalForLlm; i += BATCH_SIZE) {
    batches.push({
      startIdx: i,
      items: articlesForLlm.slice(i, i + BATCH_SIZE)
    });
  }

  const processBatch = async (batchEntry: { startIdx: number; items: readonly IndexedArticle[] }) => {
    const { items: batch } = batchEntry;

    if (isCancelled() || fatalAuthError !== null) {
      markItemsPending(batch, fatalAuthError !== null);
      return;
    }

    onProgress?.(completedCount, total, formatUnifiedProgressMessage());

    // 2. Traitement résilient du sous-lot avec retry + bisection
    await screenAbstractSubBatch(batch, true);

    if (!isCancelled() && fatalAuthError === null) {
      onProgress?.(completedCount, total, formatUnifiedProgressMessage());
    }
  };

  // Warm-up cache 30 min sur le lot 0 avant de lancer la concurrence sur les lots suivants
  let startBatchIdx = 0;
  if (batches.length >= 2 && CONCURRENCY > 1) {
    if (isCancelled() || fatalAuthError !== null) {
      for (let rem = 0; rem < batches.length; rem++) {
        markItemsPending(batches[rem].items, fatalAuthError !== null);
      }
      startBatchIdx = batches.length;
    } else {
      await processBatch(batches[0]);
      startBatchIdx = 1;
    }
  }

  for (let b = startBatchIdx; b < batches.length; b += CONCURRENCY) {
    if (isCancelled() || fatalAuthError !== null) {
      for (let rem = b; rem < batches.length; rem++) {
        markItemsPending(batches[rem].items, fatalAuthError !== null);
      }
      break;
    }

    const wave = batches.slice(b, b + CONCURRENCY);
    await Promise.allSettled(wave.map(batchEntry => processBatch(batchEntry)));
  }

  const screenedArticles = screenedSlots.filter((item): item is ScreenedArticle => Boolean(item));
  const metrics = computeScreeningMetrics(screenedArticles);

  // Erreur fatale auth/quota/modèle (401, clé invalide, insufficient_quota, 404 model_not_found / deprecated) : propager même si des notices ont été pré-filtrées localement
  if (fatalAuthError !== null && !isCancelled()) {
    throw new Error(
      `${lastErrorMessage || mapErrorToUserMessage(fatalAuthError)} (${failedPendingCount} notice(s) restée(s) en attente).`
    );
  }

  // Si aucune notice n'a pu être évaluée et qu'une erreur a laissé des notices en attente, propager l'erreur explicite
  if (failedPendingCount > 0 && metrics.totalScreened === 0 && !isCancelled()) {
    throw new Error(
      `${lastErrorMessage || "Erreur lors du dépouillement IA."} (${failedPendingCount} notice(s) restée(s) en attente).`
    );
  }

  return {
    ...metrics,
    ...(failedPendingCount > 0
      ? {
          failedPendingCount,
          lastErrorMessage,
          failedRecordKeys: Array.from(failedRecordKeySet)
        }
      : {})
  };
}

/**
 * Calcule de manière centralisée les effectifs PRISMA (inclus, à vérifier, exclus, en attente, motifs d'exclusion)
 * à partir d'une liste d'articles dépouillés.
 */
export function computeScreeningMetrics(
  articles: ScreenedArticle[],
  locale: 'fr' | 'en' = 'fr'
): ScreeningReport & { totalPending: number; totalMaybe: number } {
  const list = articles || [];
  const included = list.filter(a => a.status === 'included');
  const maybe = list.filter(a => a.status === 'maybe');
  const excluded = list.filter(a => a.status === 'excluded');
  const pending = list.filter(a => a.status === 'pending');
  const evaluated = list.filter(a => a.status === 'included' || a.status === 'maybe' || a.status === 'excluded');

  const fallbackReason = locale === 'en' ? 'Reason not specified' : 'Motif non précisé';
  const reasonMap: Record<string, string[]> = {};
  excluded.forEach(a => {
    const normalizedReason = (a.exclusionReason || '').trim() || fallbackReason;
    if (!reasonMap[normalizedReason]) reasonMap[normalizedReason] = [];
    reasonMap[normalizedReason].push(getArticleKey(a));
  });

  const localeTag = locale === 'en' ? 'en' : 'fr';
  const exclusionBreakdown = Object.entries(reasonMap)
    .map(([reason, pmids]) => ({
      reason,
      count: pmids.length,
      pmids
    }))
    .sort((a, b) => {
      const aFallback = a.reason === fallbackReason ? 1 : 0;
      const bFallback = b.reason === fallbackReason ? 1 : 0;
      if (aFallback !== bFallback) return aFallback - bFallback;
      return b.count - a.count || a.reason.localeCompare(b.reason, localeTag);
    });

  return {
    totalScreened: evaluated.length,
    totalPending: pending.length,
    totalIncluded: included.length,
    totalMaybe: maybe.length,
    totalExcluded: excluded.length,
    exclusionBreakdown,
    screenedArticles: list
  };
}

/**
 * Sélectionne strictement les `limit` prochaines notices encore en attente (`status === 'pending'`),
 * sans jamais ré-soumettre les notices déjà tranchées manuellement, par IA ou importées depuis Rayyan.
 */
export function selectPendingArticlesBatch(
  articles: readonly ScreenedArticle[],
  limit?: number
): ScreenedArticle[] {
  const pending = (articles || []).filter(a => a.status === 'pending');
  if (typeof limit === 'number' && limit > 0) {
    return pending.slice(0, limit);
  }
  return pending;
}

/**
 * Fusionne en une seule passe O(N) un lot complet d'articles dépouillés par clé canonique (`id` ou `pmid`)
 * en préservant strictement les décisions humaines (`manual`) ou importées (`rayyan`).
 */
export function mergeScreenedArticlesBatch(
  articles: readonly ScreenedArticle[],
  updates: readonly ScreenedArticle[]
): ScreenedArticle[] {
  if (!updates || updates.length === 0) {
    return [...articles];
  }

  const byKey = new Map<string, ScreenedArticle>();
  const byPmid = new Map<string, ScreenedArticle>();
  for (const upd of updates) {
    const key = getArticleKey(upd);
    if (key) {
      byKey.set(key, upd);
    }
    const pmid = upd.pmid?.trim();
    if (pmid) {
      byPmid.set(pmid, upd);
    }
  }

  return articles.map(art => {
    const artKey = getArticleKey(art);
    const pmid = art.pmid?.trim();
    const match = (artKey ? byKey.get(artKey) : undefined) ?? (pmid ? byPmid.get(pmid) : undefined);
    if (!match) return art;
    if (art.status !== 'pending' && (art.evaluatedBy === 'manual' || art.evaluatedBy === 'rayyan')) {
      return art;
    }
    return match;
  });
}

/**
 * Fusionne de façon immuable le résultat d'un article dépouillé par clé canonique (`id` ou `pmid`)
 * en préservant toutes les autres décisions existantes (manuelles, Rayyan ou IA précédente).
 */
export function mergeScreenedArticleUpdate(
  articles: readonly ScreenedArticle[],
  updated: ScreenedArticle
): ScreenedArticle[] {
  return mergeScreenedArticlesBatch(articles, [updated]);
}
