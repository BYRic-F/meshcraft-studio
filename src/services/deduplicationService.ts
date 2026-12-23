/**
 * Service de déduplication multi-bases par fusion (Survivorship) et comptabilité PRISMA 2020.
 *
 * Cascade déterministe en 4 niveaux :
 * 1. DOI normalisé
 * 2. PMID numérique exact
 * 3. ID Embase / ID Cochrane / ID Registre (entre registres uniquement)
 * 4. Titre normalisé :
 *    - >= 25 caractères : année ±1 (tolérance Ahead of print) ou 1er auteur concordant si année absente
 *    - < 25 caractères  : titre normalisé + nom de famille du 1er auteur non vide + année exacte obligatoires
 *
 * Conforme à `GEMINI.md` : zéro `any`, logique 100 % pure et déterministe.
 */

import {
  BibliographicSource,
  CANONICAL_SOURCE_ORDER,
  CanonicalStudyRecord,
  CorpusDeduplicationStats,
  SourceImportBatch,
  StudyIdentifiers,
  StudyRecordKind,
  createEmptySourceCounts,
  extractBracketedEnglishTitleForDedup,
  extractFirstAuthorSurname,
  extractPubYear,
  isConferenceAbstractRecord,
  normalizeDoi,
  normalizeEmbaseId,
  normalizePmcId,
  normalizePmid,
  normalizeTitleForDedup,
  resolvePreferredUrl
} from './studyRecordTypes';

export interface DeduplicationMergeResult {
  readonly records: CanonicalStudyRecord[];
  readonly stats: CorpusDeduplicationStats;
  readonly mergedDuplicatesCount: number;
  readonly addedRecordsCount: number;
  readonly sameSourceDuplicatesCount: number;
  readonly isFullyOverlappingReimport: boolean;
}

const RECORD_KIND_PRIORITY: Readonly<Record<StudyRecordKind, number>> = {
  article: 4,
  review: 3,
  other: 2,
  trial_registry: 1
};

function mergeSourceLists(
  a: readonly BibliographicSource[],
  b: readonly BibliographicSource[]
): BibliographicSource[] {
  const combined = new Set<BibliographicSource>([...a, ...b]);
  return CANONICAL_SOURCE_ORDER.filter((src) => combined.has(src));
}

function mergeIdentifiers(a: StudyIdentifiers, b: StudyIdentifiers): StudyIdentifiers {
  const pmid = normalizePmid(a.pmid) ?? normalizePmid(b.pmid);
  const pmcid = normalizePmcId(a.pmcid) ?? normalizePmcId(b.pmcid);
  const doi = normalizeDoi(a.doi) ?? normalizeDoi(b.doi);
  const embaseId = normalizeEmbaseId(a.embaseId) ?? normalizeEmbaseId(b.embaseId);
  const embasePui = a.embasePui || b.embasePui;
  const cochraneId = a.cochraneId || b.cochraneId;

  const regSet = new Set<string>();
  const registryIds: string[] = [];
  for (const reg of [...(a.registryIds ?? []), ...(b.registryIds ?? [])]) {
    const clean = reg.trim();
    if (clean && !regSet.has(clean.toUpperCase())) {
      regSet.add(clean.toUpperCase());
      registryIds.push(clean);
    }
  }

  return {
    ...(pmid ? { pmid } : {}),
    ...(pmcid ? { pmcid } : {}),
    ...(doi ? { doi } : {}),
    ...(embaseId ? { embaseId } : {}),
    ...(embasePui ? { embasePui } : {}),
    ...(cochraneId ? { cochraneId } : {}),
    ...(registryIds.length > 0 ? { registryIds } : {})
  };
}

function mergeUniqueStringsCaseInsensitive(
  first: readonly string[] | undefined,
  second: readonly string[] | undefined
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of [...(first ?? []), ...(second ?? [])]) {
    const clean = item.trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(clean);
    }
  }
  return out;
}

function pickBestAbstract(a: string, b: string): string {
  const cleanA = (a || '').trim();
  const cleanB = (b || '').trim();
  const isEmptyA = !cleanA || /aucun r[ée]sum[ée] disponible|no abstract available/i.test(cleanA);
  const isEmptyB = !cleanB || /aucun r[ée]sum[ée] disponible|no abstract available/i.test(cleanB);

  if (isEmptyA && !isEmptyB) return cleanB;
  if (!isEmptyA && isEmptyB) return cleanA;
  return cleanB.length > cleanA.length ? cleanB : cleanA;
}

function pickBestAuthors(a: string, b: string): string {
  const cleanA = (a || '').trim();
  const cleanB = (b || '').trim();
  if (!cleanA) return cleanB;
  if (!cleanB) return cleanA;
  return cleanB.length > cleanA.length ? cleanB : cleanA;
}

function pickBestJournalName(a: string, b: string): string {
  const cleanA = (a || '').trim();
  const cleanB = (b || '').trim();
  const aIsUrl = /^https?:\/\//i.test(cleanA);
  const bIsUrl = /^https?:\/\//i.test(cleanB);
  if (aIsUrl && !bIsUrl && cleanB) return cleanB;
  if (!aIsUrl && bIsUrl && cleanA) return cleanA;
  if (!cleanA) return cleanB;
  if (!cleanB) return cleanA;
  return cleanB.length > cleanA.length ? cleanB : cleanA;
}

function getRecordMetadataPriority(rec: CanonicalStudyRecord): number {
  const hasPmid = Boolean(normalizePmid(rec.identifiers.pmid ?? rec.pmid));
  if (rec.sources.includes('pubmed') && hasPmid) return 5;
  if (rec.sources.includes('pubmed')) return 4;
  if (rec.sources.includes('cochrane_reviews')) return 3;
  if (rec.sources.includes('embase')) return 2;
  if (rec.sources.includes('cochrane_central')) return 1;
  return 0;
}

function isEditorialOrErratumNotice(rec: CanonicalStudyRecord): boolean {
  const pubTypes = (rec.publicationTypes ?? []).map((t) => t.trim().toLowerCase());
  if (
    pubTypes.some(
      (pt) =>
        pt === 'erratum' ||
        pt === 'published erratum' ||
        pt === 'corrigendum' ||
        pt === 'comment' ||
        pt === 'letter' ||
        pt === 'retraction of publication' ||
        pt === 'retracted publication'
    )
  ) {
    return true;
  }
  const titleTrimmed = (rec.title || '').trim();
  return /^(?:erratum|corrigendum|comment\s+on|reply\s+to|retraction(?:\s+of)?|letter\s+to\s+the\s+editor)\b/i.test(
    titleTrimmed
  );
}

function isPublishedFullArticleRecord(rec: CanonicalStudyRecord): boolean {
  const hasPublishedId = Boolean(
    normalizePmid(rec.identifiers.pmid ?? rec.pmid) || normalizeDoi(rec.identifiers.doi ?? rec.doi)
  );
  if (!hasPublishedId || isConferenceAbstractRecord(rec)) {
    return false;
  }
  if (rec.recordKind === 'article') {
    return true;
  }
  const pubTypes = (rec.publicationTypes ?? []).map((pt) => pt.trim().toLowerCase());
  return pubTypes.some(
    (pt) =>
      pt === 'journal article' ||
      pt === 'randomized controlled trial' ||
      pt === 'controlled clinical trial' ||
      pt === 'clinical trial' ||
      pt === 'observational study'
  );
}

/**
 * Fusionne deux notices reconnues comme doublons selon les règles de survivorship :
 * - conserve strictement `survivor.id` pour la stabilité des clés React / RoB 2
 * - privilégie les métadonnées canoniques (PubMed avec PMID > Cochrane Reviews > Embase > CENTRAL > autres RIS)
 * - unit `sources[]`, `identifiers`, `meshHeadings` et `publicationTypes`
 * - conserve toute décision humaine/Rayyan/IA déjà prise sur le survivant.
 */
export function mergeStudyRecords(
  survivor: CanonicalStudyRecord,
  incoming: CanonicalStudyRecord
): CanonicalStudyRecord {
  const mergedIdentifiers = mergeIdentifiers(survivor.identifiers, incoming.identifiers);
  const mergedSources = mergeSourceLists(survivor.sources, incoming.sources);
  const mergedKind: StudyRecordKind =
    RECORD_KIND_PRIORITY[incoming.recordKind] > RECORD_KIND_PRIORITY[survivor.recordKind]
      ? incoming.recordKind
      : survivor.recordKind;

  const incomingHigherPriority =
    getRecordMetadataPriority(incoming) > getRecordMetadataPriority(survivor);
  const primaryMeta = incomingHigherPriority ? incoming : survivor;
  const secondaryMeta = incomingHigherPriority ? survivor : incoming;

  const pmid = mergedIdentifiers.pmid ?? normalizePmid(survivor.pmid) ?? normalizePmid(incoming.pmid) ?? '';
  const doi = mergedIdentifiers.doi ?? normalizeDoi(survivor.doi) ?? normalizeDoi(incoming.doi);
  const url = resolvePreferredUrl(mergedIdentifiers, primaryMeta.url || secondaryMeta.url);

  const survivorHasDecision = survivor.status !== 'pending';
  const incomingHasDecision = incoming.status !== 'pending';
  const useIncomingDecision = !survivorHasDecision && incomingHasDecision;

  const mergedTitle =
    primaryMeta.title.trim().length > 0
      ? primaryMeta.title
      : secondaryMeta.title;
  const mergedAuthors =
    primaryMeta.authors.trim().length > 0
      ? primaryMeta.authors
      : pickBestAuthors(survivor.authors, incoming.authors);
  const mergedJournal =
    primaryMeta.source.trim().length > 0 && !/^https?:\/\//i.test(primaryMeta.source.trim())
      ? primaryMeta.source
      : pickBestJournalName(survivor.source, incoming.source);

  const rawMergedPubTypes = mergeUniqueStringsCaseInsensitive(
    survivor.publicationTypes,
    incoming.publicationTypes
  );
  const hasPublishedFullArticle =
    isPublishedFullArticleRecord(survivor) || isPublishedFullArticleRecord(incoming);
  const mergedPubTypes = hasPublishedFullArticle
    ? rawMergedPubTypes.filter((pt) => {
        const low = pt.trim().toLowerCase();
        return (
          !low.includes('conference abstract') &&
          !low.includes('meeting abstract') &&
          !low.includes('conference paper')
        );
      })
    : rawMergedPubTypes;

  const volume = primaryMeta.volume || secondaryMeta.volume;
  const issue = primaryMeta.issue || secondaryMeta.issue;
  const startPage = primaryMeta.startPage || secondaryMeta.startPage;
  const endPage = primaryMeta.endPage || secondaryMeta.endPage;

  return {
    id: survivor.id,
    pmid,
    ...(doi ? { doi } : {}),
    identifiers: mergedIdentifiers,
    sources: mergedSources,
    recordKind: mergedKind,
    title: mergedTitle,
    authors: mergedAuthors,
    source: mergedJournal,
    pubDate: primaryMeta.pubDate || secondaryMeta.pubDate,
    ...(volume ? { volume } : {}),
    ...(issue ? { issue } : {}),
    ...(startPage ? { startPage } : {}),
    ...(endPage ? { endPage } : {}),
    abstract: pickBestAbstract(survivor.abstract, incoming.abstract),
    meshHeadings: mergeUniqueStringsCaseInsensitive(survivor.meshHeadings, incoming.meshHeadings),
    publicationTypes: mergedPubTypes,
    ...(primaryMeta.language || secondaryMeta.language
      ? { language: primaryMeta.language || secondaryMeta.language }
      : {}),
    url,
    status: useIncomingDecision ? incoming.status : survivor.status,
    ...(useIncomingDecision
      ? incoming.exclusionReason
        ? { exclusionReason: incoming.exclusionReason }
        : {}
      : survivor.exclusionReason
        ? { exclusionReason: survivor.exclusionReason }
        : {}),
    ...(useIncomingDecision
      ? incoming.evidenceSnippet
        ? { evidenceSnippet: incoming.evidenceSnippet }
        : {}
      : survivor.evidenceSnippet
        ? { evidenceSnippet: survivor.evidenceSnippet }
        : {}),
    ...(useIncomingDecision
      ? incoming.evaluatedBy
        ? { evaluatedBy: incoming.evaluatedBy }
        : {}
      : survivor.evaluatedBy
        ? { evaluatedBy: survivor.evaluatedBy }
        : {})
  };
}

function hasStrongIdentifierConflict(a: CanonicalStudyRecord, b: CanonicalStudyRecord): boolean {
  const doiA = normalizeDoi(a.identifiers.doi ?? a.doi);
  const doiB = normalizeDoi(b.identifiers.doi ?? b.doi);
  if (doiA && doiB && doiA !== doiB) return true;

  const pmidA = normalizePmid(a.identifiers.pmid ?? a.pmid);
  const pmidB = normalizePmid(b.identifiers.pmid ?? b.pmid);
  if (pmidA && pmidB && pmidA !== pmidB) return true;

  // Deux accession numbers Embase (`L...`) différents ne constituent pas un conflit bloquant :
  // Embase attribue souvent deux IDs distincts à des doublons d'abstracts ou double indexation.
  return false;
}

const FUZZY_TITLE_STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'of',
  'in',
  'on',
  'for',
  'to',
  'and',
  'or',
  'with',
  'by',
  'from',
  'at',
  'as',
  'de',
  'du',
  'des',
  'la',
  'le',
  'les',
  'et',
  'ou',
  'en'
]);

const ROMAN_NUMERAL_TO_ARABIC: Readonly<Record<string, string>> = {
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10'
};

const STRUCTURAL_PART_PREFIXES = new Set([
  'part',
  'phase',
  'stage',
  'type',
  'study',
  'trial',
  'arm',
  'grade',
  'section',
  'cohort'
]);

function extractTitleNumericAndPartSignature(normTitle: string): string[] {
  const tokens = normTitle.split(/\s+/).filter(Boolean);
  const signature: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (/^\d+$/.test(tok)) {
      signature.push(tok);
      continue;
    }
    const prev = i > 0 ? tokens[i - 1] : '';
    if (tok in ROMAN_NUMERAL_TO_ARABIC) {
      if (STRUCTURAL_PART_PREFIXES.has(prev) || (tok !== 'i' && tok !== 'v')) {
        signature.push(ROMAN_NUMERAL_TO_ARABIC[tok]);
      }
    }
  }
  return signature;
}

function computeSignificantTitleJaccard(normTitleA: string, normTitleB: string): number {
  const toTokens = (text: string): Set<string> => {
    const set = new Set<string>();
    for (const tok of text.split(/\s+/)) {
      if (!tok) continue;
      if (FUZZY_TITLE_STOPWORDS.has(tok)) continue;
      if (tok.length >= 2 || /^\d+$/.test(tok)) {
        set.add(tok);
      }
    }
    return set;
  };
  const setA = toTokens(normTitleA);
  const setB = toTokens(normTitleB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function hasMatchingBibliographicCoords(a: CanonicalStudyRecord, b: CanonicalStudyRecord): boolean {
  const volA = (a.volume || '').trim().toLowerCase();
  const volB = (b.volume || '').trim().toLowerCase();
  const spA = (a.startPage || '').trim().toLowerCase();
  const spB = (b.startPage || '').trim().toLowerCase();
  return Boolean(volA && volB && spA && spB && volA === volB && spA === spB);
}

function canMatchByFuzzyTitleBramer(a: CanonicalStudyRecord, b: CanonicalStudyRecord): boolean {
  if (
    (a.recordKind === 'trial_registry' && b.recordKind !== 'trial_registry') ||
    (b.recordKind === 'trial_registry' && a.recordKind !== 'trial_registry')
  ) {
    return false;
  }
  if (isEditorialOrErratumNotice(a) !== isEditorialOrErratumNotice(b)) {
    return false;
  }
  if (hasStrongIdentifierConflict(a, b)) {
    return false;
  }

  const normTitleA = normalizeTitleForDedup(a.title);
  const normTitleB = normalizeTitleForDedup(b.title);
  if (normTitleA.length < 35 || normTitleB.length < 35) {
    return false;
  }

  const surnameA = extractFirstAuthorSurname(a.authors);
  const surnameB = extractFirstAuthorSurname(b.authors);
  if (!surnameA || !surnameB || surnameA !== surnameB) {
    return false;
  }

  const yearA = extractPubYear(a.pubDate);
  const yearB = extractPubYear(b.pubDate);
  const exactYearMatch = yearA !== null && yearB !== null && yearA === yearB;
  if (!exactYearMatch && !hasMatchingBibliographicCoords(a, b)) {
    return false;
  }

  const sigA = extractTitleNumericAndPartSignature(normTitleA);
  const sigB = extractTitleNumericAndPartSignature(normTitleB);
  if (sigA.length !== sigB.length || sigA.some((v, idx) => v !== sigB[idx])) {
    return false;
  }

  return computeSignificantTitleJaccard(normTitleA, normTitleB) >= 0.9;
}

function canMatchByTitleFallback(a: CanonicalStudyRecord, b: CanonicalStudyRecord): boolean {
  // Ne jamais fusionner un enregistrement de protocole de registre avec un article publié / revue
  if (
    (a.recordKind === 'trial_registry' && b.recordKind !== 'trial_registry') ||
    (b.recordKind === 'trial_registry' && a.recordKind !== 'trial_registry')
  ) {
    return false;
  }

  // Ne jamais fusionner un Erratum / Corrigendum / Comment / Letter / Retraction avec l'article original
  if (isEditorialOrErratumNotice(a) !== isEditorialOrErratumNotice(b)) {
    return false;
  }

  if (hasStrongIdentifierConflict(a, b)) {
    return false;
  }

  const normTitleA = normalizeTitleForDedup(a.title);
  const normTitleB = normalizeTitleForDedup(b.title);
  if (!normTitleA || !normTitleB) {
    return false;
  }

  const bracketA = extractBracketedEnglishTitleForDedup(a.title);
  const bracketB = extractBracketedEnglishTitleForDedup(b.title);

  let matchedLen = 0;
  if (normTitleA === normTitleB) {
    matchedLen = normTitleA.length;
  } else if (bracketA && bracketA === normTitleB) {
    matchedLen = bracketA.length;
  } else if (bracketB && normTitleA === bracketB) {
    matchedLen = bracketB.length;
  } else if (bracketA && bracketB && bracketA === bracketB) {
    matchedLen = bracketA.length;
  } else {
    return false;
  }

  const yearA = extractPubYear(a.pubDate);
  const yearB = extractPubYear(b.pubDate);
  const surnameA = extractFirstAuthorSurname(a.authors);
  const surnameB = extractFirstAuthorSurname(b.authors);

  // Règle stricte pour titres courts (< 25 caractères) : titre + nom du 1er auteur non vide + année exacte requis
  if (matchedLen < 25) {
    return (
      surnameA.length > 0 &&
      surnameB.length > 0 &&
      surnameA === surnameB &&
      yearA !== null &&
      yearB !== null &&
      yearA === yearB
    );
  }

  // Titre >= 25 caractères : bloquer la fusion si les 1ers auteurs sont tous deux renseignés et différents
  if (surnameA.length > 0 && surnameB.length > 0 && surnameA !== surnameB) {
    return false;
  }

  // Année avec tolérance ±1 (Ahead of print)
  if (yearA !== null && yearB !== null) {
    return Math.abs(yearA - yearB) <= 1;
  }

  // Si au moins une année est absente : exiger impérativement la concordance du 1er auteur non vide
  return surnameA.length > 0 && surnameB.length > 0 && surnameA === surnameB;
}

/**
 * Garantit qu'un corpus contenant déjà des notices PubMed (ex. restauré depuis « Mes revues »
 * ou chargé avant l'introduction des `importBatches`) dispose bien d'un lot PubMed cohérent
 * avant le calcul des compteurs PRISMA 2020, afin de préserver strictement l'invariant :
 * `totalIdentified (chargées) - duplicatesRemoved === uniqueCorpusCount`.
 */
export function ensureBaselinePubMedBatch(
  records: readonly CanonicalStudyRecord[],
  importBatches?: readonly SourceImportBatch[],
  additionalBaselineRecords?: readonly CanonicalStudyRecord[]
): SourceImportBatch[] {
  const existingBatches = importBatches ? [...importBatches] : [];
  const hasPubMedBatch = existingBatches.some(
    (b) => b.source === 'pubmed' || (b.rawBySource?.pubmed ?? 0) > 0
  );
  if (hasPubMedBatch) {
    return existingBatches;
  }

  const primaryPubMed = records.filter((rec) => rec.sources.includes('pubmed'));
  const secondaryPubMed = (additionalBaselineRecords ?? []).filter((rec) =>
    rec.sources.includes('pubmed')
  );
  const pubmedRecords =
    secondaryPubMed.length > primaryPubMed.length ? secondaryPubMed : primaryPubMed;

  if (pubmedRecords.length === 0) {
    return existingBatches;
  }

  const pubmedRegistryCount = pubmedRecords.filter(
    (rec) => rec.recordKind === 'trial_registry'
  ).length;
  const synthesizedBatch: SourceImportBatch = {
    batchId: 'pubmed:synthesized-baseline',
    source: 'pubmed',
    importedAt: Date.now(),
    rawRecordCount: pubmedRecords.length,
    registryRecordCount: pubmedRegistryCount,
    rawBySource: { pubmed: pubmedRecords.length }
  };

  return [synthesizedBatch, ...existingBatches];
}

/**
 * Calcule les compteurs PRISMA 2020 exacts (brut par base, bases vs registres, doublons retirés, corpus unique).
 */
export function computeCorpusDeduplicationStats(
  uniqueRecords: readonly CanonicalStudyRecord[],
  importBatches?: readonly SourceImportBatch[]
): CorpusDeduplicationStats {
  const rawBySource = createEmptySourceCounts();
  let totalIdentifiedDatabases = 0;
  let totalIdentifiedRegisters = 0;

  if (importBatches && importBatches.length > 0) {
    const effectiveBatches = ensureBaselinePubMedBatch(uniqueRecords, importBatches);
    for (const batch of effectiveBatches) {
      if (batch.rawBySource && Object.keys(batch.rawBySource).length > 0) {
        for (const [src, count] of Object.entries(batch.rawBySource) as Array<
          [BibliographicSource, number | undefined]
        >) {
          if (typeof count === 'number' && count > 0) {
            rawBySource[src] = (rawBySource[src] ?? 0) + count;
          }
        }
      } else {
        rawBySource[batch.source] = (rawBySource[batch.source] ?? 0) + batch.rawRecordCount;
      }
      const regs = Math.max(0, Math.min(batch.rawRecordCount, batch.registryRecordCount));
      totalIdentifiedRegisters += regs;
      totalIdentifiedDatabases += Math.max(0, batch.rawRecordCount - regs);
    }
  } else {
    for (const rec of uniqueRecords) {
      for (const src of rec.sources) {
        rawBySource[src] = (rawBySource[src] ?? 0) + 1;
      }
      if (rec.recordKind === 'trial_registry') {
        totalIdentifiedRegisters += rec.sources.length;
      } else {
        totalIdentifiedDatabases += rec.sources.length;
      }
    }
  }

  const totalIdentified = totalIdentifiedDatabases + totalIdentifiedRegisters;
  const uniqueCorpusCount = uniqueRecords.length;
  const duplicatesRemoved = Math.max(0, totalIdentified - uniqueCorpusCount);

  return {
    rawBySource,
    totalIdentifiedDatabases,
    totalIdentifiedRegisters,
    totalIdentified,
    duplicatesRemoved,
    uniqueCorpusCount
  };
}

/**
 * Déduplique et fusionne un lot entrant `incomingRecords` dans `existingRecords`
 * en appliquant la cascade DOI > PMID > Embase/Cochrane/Registre > Titre normalisé.
 */
export function deduplicateAndMergeCorpus(
  existingRecords: readonly CanonicalStudyRecord[],
  incomingRecords: readonly CanonicalStudyRecord[],
  importBatches?: readonly SourceImportBatch[]
): DeduplicationMergeResult {
  const mergedList: CanonicalStudyRecord[] = [];

  const doiIndex = new Map<string, number>();
  const pmidIndex = new Map<string, number>();
  const embaseIndex = new Map<string, number>();
  const cochraneIndex = new Map<string, number>();
  const registryIndex = new Map<string, number>();
  const titleIndex = new Map<string, number[]>();
  const authorYearIndex = new Map<string, number[]>();
  const authorBibIndex = new Map<string, number[]>();

  const addBucketEntry = (map: Map<string, number[]>, key: string | null, idx: number) => {
    if (!key) return;
    const bucket = map.get(key) ?? [];
    if (!bucket.includes(idx)) {
      bucket.push(idx);
      map.set(key, bucket);
    }
  };

  const registerIndices = (rec: CanonicalStudyRecord, idx: number) => {
    const doi = normalizeDoi(rec.identifiers.doi ?? rec.doi);
    if (doi && !doiIndex.has(doi)) doiIndex.set(doi, idx);

    const pmid = normalizePmid(rec.identifiers.pmid ?? rec.pmid);
    if (pmid && !pmidIndex.has(pmid)) pmidIndex.set(pmid, idx);

    const embaseId = normalizeEmbaseId(rec.identifiers.embaseId);
    if (embaseId && !embaseIndex.has(embaseId)) embaseIndex.set(embaseId, idx);

    const cochraneId = rec.identifiers.cochraneId?.trim().toUpperCase();
    if (cochraneId && !cochraneIndex.has(cochraneId)) cochraneIndex.set(cochraneId, idx);

    if (rec.recordKind === 'trial_registry') {
      for (const reg of rec.identifiers.registryIds ?? []) {
        const key = reg.trim().toUpperCase();
        if (key && !registryIndex.has(key)) {
          registryIndex.set(key, idx);
        }
      }
    }

    addBucketEntry(titleIndex, normalizeTitleForDedup(rec.title), idx);
    addBucketEntry(titleIndex, extractBracketedEnglishTitleForDedup(rec.title), idx);

    const surname = extractFirstAuthorSurname(rec.authors);
    if (surname) {
      const year = extractPubYear(rec.pubDate);
      if (year !== null) {
        addBucketEntry(authorYearIndex, `${surname}|${year}`, idx);
      }
      const vol = (rec.volume || '').trim().toLowerCase();
      const sp = (rec.startPage || '').trim().toLowerCase();
      if (vol && sp) {
        addBucketEntry(authorBibIndex, `${surname}|${vol}|${sp}`, idx);
      }
    }
  };

  const findMatchingIndex = (candidate: CanonicalStudyRecord): number => {
    // 1. DOI normalisé
    const doi = normalizeDoi(candidate.identifiers.doi ?? candidate.doi);
    if (doi && doiIndex.has(doi)) {
      return doiIndex.get(doi)!;
    }

    // 2. PMID numérique exact
    const pmid = normalizePmid(candidate.identifiers.pmid ?? candidate.pmid);
    if (pmid && pmidIndex.has(pmid)) {
      return pmidIndex.get(pmid)!;
    }

    // 3. ID Embase / ID Cochrane / ID Registre (entre trial_registry uniquement)
    const embaseId = normalizeEmbaseId(candidate.identifiers.embaseId);
    if (embaseId && embaseIndex.has(embaseId)) {
      return embaseIndex.get(embaseId)!;
    }

    const cochraneId = candidate.identifiers.cochraneId?.trim().toUpperCase();
    if (cochraneId && cochraneIndex.has(cochraneId)) {
      return cochraneIndex.get(cochraneId)!;
    }

    if (candidate.recordKind === 'trial_registry') {
      for (const reg of candidate.identifiers.registryIds ?? []) {
        const key = reg.trim().toUpperCase();
        if (key && registryIndex.has(key)) {
          const matchedIdx = registryIndex.get(key)!;
          if (mergedList[matchedIdx]?.recordKind === 'trial_registry') {
            return matchedIdx;
          }
        }
      }
    }

    // 4. Repli titre normalisé (+ variante bilingue entre crochets >= 25 car.)
    const titleKeysToCheck = [
      normalizeTitleForDedup(candidate.title),
      extractBracketedEnglishTitleForDedup(candidate.title)
    ].filter((k): k is string => Boolean(k));
    const checkedIndices = new Set<number>();
    for (const key of titleKeysToCheck) {
      const candidates = titleIndex.get(key) ?? [];
      for (const idx of candidates) {
        if (checkedIndices.has(idx)) continue;
        checkedIndices.add(idx);
        if (canMatchByTitleFallback(mergedList[idx], candidate)) {
          return idx;
        }
      }
    }

    // 5. Repli Bramer 2016 (titre souple Jaccard >= 0.90 + parité numérique + 1er auteur + année ou VL/SP)
    const candSurname = extractFirstAuthorSurname(candidate.authors);
    if (candSurname) {
      const fuzzyBucketIndices = new Set<number>();
      const candYear = extractPubYear(candidate.pubDate);
      if (candYear !== null) {
        for (const idx of authorYearIndex.get(`${candSurname}|${candYear}`) ?? []) {
          fuzzyBucketIndices.add(idx);
        }
      }
      const candVol = (candidate.volume || '').trim().toLowerCase();
      const candSp = (candidate.startPage || '').trim().toLowerCase();
      if (candVol && candSp) {
        for (const idx of authorBibIndex.get(`${candSurname}|${candVol}|${candSp}`) ?? []) {
          fuzzyBucketIndices.add(idx);
        }
      }
      for (const idx of fuzzyBucketIndices) {
        if (checkedIndices.has(idx)) continue;
        checkedIndices.add(idx);
        if (canMatchByFuzzyTitleBramer(mergedList[idx], candidate)) {
          return idx;
        }
      }
    }

    return -1;
  };

  let mergedDuplicatesCount = 0;
  let addedRecordsCount = 0;
  let sameSourceDuplicatesCount = 0;

  const insertOrMerge = (record: CanonicalStudyRecord, countStats: boolean) => {
    const matchIdx = findMatchingIndex(record);
    if (matchIdx >= 0) {
      const prevExisting = mergedList[matchIdx];
      const incomingPrimarySource = record.sources[0];
      if (
        countStats &&
        incomingPrimarySource &&
        prevExisting.sources.includes(incomingPrimarySource)
      ) {
        sameSourceDuplicatesCount += 1;
      }
      const updated = mergeStudyRecords(prevExisting, record);
      mergedList[matchIdx] = updated;
      registerIndices(updated, matchIdx);
      if (countStats) mergedDuplicatesCount += 1;
    } else {
      const nextIdx = mergedList.length;
      mergedList.push(record);
      registerIndices(record, nextIdx);
      if (countStats) addedRecordsCount += 1;
    }
  };

  for (const existing of existingRecords) {
    insertOrMerge(existing, false);
  }
  for (const incoming of incomingRecords) {
    insertOrMerge(incoming, true);
  }

  const effectiveBatches =
    importBatches && importBatches.length > 0
      ? ensureBaselinePubMedBatch(mergedList, importBatches, existingRecords)
      : importBatches;
  const stats = computeCorpusDeduplicationStats(mergedList, effectiveBatches);
  const fullyOverlapping =
    isFullyOverlappingReimport(incomingRecords.length, addedRecordsCount, mergedDuplicatesCount) &&
    sameSourceDuplicatesCount === incomingRecords.length;

  return {
    records: mergedList,
    stats,
    mergedDuplicatesCount,
    addedRecordsCount,
    sameSourceDuplicatesCount,
    isFullyOverlappingReimport: fullyOverlapping
  };
}

/**
 * Détecte un ré-import RIS intégralement recouvrant (0 nouvelle notice ajoutée et 100 % des notices entrantes fusionnées)
 * malgré un `contentHash` différent (ex. même export Embase régénéré avec un horodatage différent).
 */
export function isFullyOverlappingReimport(
  incomingCount: number,
  addedRecordsCount: number,
  mergedDuplicatesCount: number
): boolean {
  return incomingCount > 0 && addedRecordsCount === 0 && mergedDuplicatesCount === incomingCount;
}

/**
 * Met à jour la liste des lots importés de manière idempotente :
 * - un rechargement PubMed remplace le lot PubMed précédent sans jamais le doubler ;
 * - un fichier RIS déjà importé (même `contentHash`, même `batchId` ou recouvrement à 100 % de même source) est ignoré côté compteurs.
 */
export function mergeImportBatchIdempotent(
  existingBatches: readonly SourceImportBatch[],
  incomingBatch: SourceImportBatch,
  options?: { readonly isFullyOverlappingReimport?: boolean }
): {
  readonly batches: SourceImportBatch[];
  readonly wasDuplicateBatch: boolean;
  readonly wasOverlappingReimport: boolean;
} {
  if (incomingBatch.source === 'pubmed') {
    const withoutPrevPubmed = existingBatches.filter((b) => b.source !== 'pubmed');
    return {
      batches: [incomingBatch, ...withoutPrevPubmed],
      wasDuplicateBatch: false,
      wasOverlappingReimport: false
    };
  }

  if (options?.isFullyOverlappingReimport) {
    return {
      batches: [...existingBatches],
      wasDuplicateBatch: true,
      wasOverlappingReimport: true
    };
  }

  const alreadyImported = existingBatches.some(
    (b) =>
      b.batchId === incomingBatch.batchId ||
      (Boolean(incomingBatch.contentHash) && b.contentHash === incomingBatch.contentHash)
  );
  if (alreadyImported) {
    return {
      batches: [...existingBatches],
      wasDuplicateBatch: true,
      wasOverlappingReimport: false
    };
  }

  return {
    batches: [...existingBatches, incomingBatch],
    wasDuplicateBatch: false,
    wasOverlappingReimport: false
  };
}
