/**
 * Modèle de données canonique unifié multi-bases (PubMed, Embase, Cochrane Reviews, CENTRAL, autres RIS)
 * pour MeSHcraft Studio (PRISMA 2020 / Cochrane Handbook).
 *
 * Conforme à `GEMINI.md` : typage strict (zéro `any`), fonctions pures déterministes sans effet de bord UI.
 */

export type BibliographicSource =
  | 'pubmed'
  | 'embase'
  | 'cochrane_reviews'
  | 'cochrane_central'
  | 'other_ris';

export type StudyRecordKind =
  | 'article'
  | 'review'
  | 'trial_registry'
  | 'other';

export interface StudyIdentifiers {
  readonly pmid?: string;
  readonly pmcid?: string;
  readonly doi?: string;
  readonly embaseId?: string;
  readonly embasePui?: string;
  readonly cochraneId?: string;
  readonly registryIds?: readonly string[];
}

export type StudyEvaluatorKind =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'manual'
  | 'rayyan'
  | 'local_guardrail';

export interface CanonicalStudyRecord {
  readonly id: string;
  readonly pmid: string;
  readonly doi?: string;
  readonly identifiers: StudyIdentifiers;
  readonly sources: readonly BibliographicSource[];
  readonly recordKind: StudyRecordKind;
  readonly title: string;
  readonly authors: string;
  readonly source: string;
  readonly pubDate: string;
  readonly volume?: string;
  readonly issue?: string;
  readonly startPage?: string;
  readonly endPage?: string;
  readonly abstract: string;
  readonly meshHeadings: string[];
  readonly publicationTypes?: string[];
  readonly language?: string;
  readonly url: string;
  readonly status: 'pending' | 'included' | 'maybe' | 'excluded' | 'error';
  readonly exclusionReason?: string;
  readonly evidenceSnippet?: string;
  readonly evaluatedBy?: StudyEvaluatorKind;
  readonly evaluatedModel?: string;
}

export interface SourceImportBatch {
  readonly batchId: string;
  readonly source: BibliographicSource;
  readonly fileName?: string;
  readonly contentHash?: string;
  readonly importedAt: number;
  readonly rawRecordCount: number;
  readonly registryRecordCount: number;
  readonly rawBySource?: Readonly<Partial<Record<BibliographicSource, number>>>;
}

export interface CorpusDeduplicationStats {
  readonly rawBySource: Readonly<Record<BibliographicSource, number>>;
  readonly totalIdentifiedDatabases: number;
  readonly totalIdentifiedRegisters: number;
  readonly totalIdentified: number;
  readonly duplicatesRemoved: number;
  readonly uniqueCorpusCount: number;
}

export const CANONICAL_SOURCE_ORDER: readonly BibliographicSource[] = [
  'pubmed',
  'embase',
  'cochrane_reviews',
  'cochrane_central',
  'other_ris'
];

/**
 * Normalise un vrai DOI (supprime préfixes URL/doi:, espaces, point final, casse minuscule).
 * Rejette strictement toute URL non-DOI (ex. clinicaltrials.gov, liens éditeurs) ou identifiant non conforme.
 */
export function normalizeDoi(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  let cleaned = String(raw).trim();
  if (!cleaned) return undefined;
  if (/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//i.test(cleaned)) {
    cleaned = cleaned.replace(/[?#].*$/, '');
  }
  cleaned = cleaned
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/\s+/g, '')
    .replace(/[;),\].]+$/, '')
    .toLowerCase();
  if (!/^10\.\d{2,}\/\S+$/i.test(cleaned)) return undefined;
  return cleaned;
}

/**
 * Normalise un PMID numérique (5 à 10 chiffres).
 */
export function normalizePmid(raw?: string | number | null): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const cleaned = String(raw).trim();
  if (!/^\d{5,10}$/.test(cleaned)) return undefined;
  return cleaned;
}

/**
 * Normalise un identifiant PubMed Central (ex. "PMC1234567" ou "pmc 1234567" -> "PMC1234567").
 */
export function normalizePmcId(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = String(raw).trim().replace(/\s+/g, '').toUpperCase();
  const match = /^(?:PMC)(\d{4,10})(?:\.\d+)?$/.exec(cleaned);
  if (!match) return undefined;
  return `PMC${match[1]}`;
}

/**
 * Normalise un identifiant Embase (ex: "L2051170234" ou "623793174" -> "2051170234" / "623793174").
 */
export function normalizeEmbaseId(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = String(raw).trim();
  const match = /^[Ll]?(\d{6,15})$/.exec(cleaned);
  return match ? match[1] : undefined;
}

const UK_TO_US_ORTHOGRAPHY_MAP: Readonly<Record<string, string>> = {
  randomised: 'randomized',
  randomising: 'randomizing',
  randomisation: 'randomization',
  paediatric: 'pediatric',
  paediatrics: 'pediatrics',
  tumour: 'tumor',
  tumours: 'tumors',
  oedema: 'edema',
  haemorrhage: 'hemorrhage',
  haemorrhages: 'hemorrhages',
  haemorrhagic: 'hemorrhagic',
  anaemia: 'anemia',
  anaemic: 'anemic',
  ischaemic: 'ischemic',
  ischaemia: 'ischemia',
  behaviour: 'behavior',
  behaviours: 'behaviors',
  behavioural: 'behavioral',
  centre: 'center',
  centres: 'centers',
  multicentre: 'multicenter',
  programme: 'program',
  programmes: 'programs'
};

const UK_TO_US_ORTHOGRAPHY_REGEX = new RegExp(
  `\\b(${Object.keys(UK_TO_US_ORTHOGRAPHY_MAP).join('|')})\\b`,
  'g'
);

const GREEK_LETTER_MAP: Readonly<Record<string, string>> = {
  '\u03B1': 'alpha',
  '\u0391': 'alpha',
  '\u03B2': 'beta',
  '\u0392': 'beta',
  '\u03B3': 'gamma',
  '\u0393': 'gamma',
  '\u03B4': 'delta',
  '\u0394': 'delta',
  '\u03B5': 'epsilon',
  '\u0395': 'epsilon',
  '\u03BA': 'kappa',
  '\u039A': 'kappa',
  '\u03BB': 'lambda',
  '\u039B': 'lambda',
  '\u03BC': 'mu',
  '\u039C': 'mu',
  '\u00B5': 'mu',
  '\u03C9': 'omega',
  '\u03A9': 'omega'
};

const GREEK_LETTER_REGEX = new RegExp(`[${Object.keys(GREEK_LETTER_MAP).join('')}]`, 'g');
const TRAILING_LANGUAGE_BRACKET_RE = /\s*\[(?:article\s+in|in)\s+[a-z\s-]{2,28}\]\s*\.?$/i;

/**
 * Normalise un titre pour la déduplication :
 * - supprime les suffixes linguistiques entre crochets en fin de titre (`[Article in French]`, `[In German]`)
 * - retire les crochets `[...]` encadrant un titre traduit PubMed (et le point final éventuel)
 * - translittère les lettres grecques (`α`->`alpha`, `β`->`beta`, ...) et caractères latins non décomposés (`ı`, `İ`, `ø`, `æ`, `œ`, `ß`, `ł`, `đ`)
 * - supprime les diacritiques, normalise toute ponctuation/tiret Unicode en espace simple
 * - harmonise les variantes orthographiques UK/US courantes (ex. randomised/randomized, ischaemic/ischemic).
 */
export function normalizeTitleForDedup(title: string): string {
  if (!title) return '';
  let s = title.trim();
  // Supprime les mentions linguistiques finales (ex: "[Article in French]") sans toucher aux titres traduits longs
  s = s.replace(TRAILING_LANGUAGE_BRACKET_RE, '').trim();

  // Retire les crochets encadrant les titres traduits PubMed, ex: "[Low back pain in adults]."
  const bracketed = /^\[([\s\S]+)\]\s*\.?$/.exec(s);
  if (bracketed) {
    s = bracketed[1].trim();
  }

  s = s
    .replace(GREEK_LETTER_REGEX, (ch) => GREEK_LETTER_MAP[ch] ?? ch)
    .replace(/\u0131/g, 'i')
    .replace(/\u0130/g, 'i')
    .replace(/[\u00F8\u00D8]/g, 'o')
    .replace(/[\u00E6\u00C6]/g, 'ae')
    .replace(/[\u0153\u0152]/g, 'oe')
    .replace(/\u00DF/g, 'ss')
    .replace(/[\u0142\u0141]/g, 'l')
    .replace(/[\u0111\u0110]/g, 'd')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(UK_TO_US_ORTHOGRAPHY_REGEX, (word) => UK_TO_US_ORTHOGRAPHY_MAP[word] ?? word)
    .replace(/\s+/g, ' ')
    .trim();

  return s;
}

/**
 * Extrait et normalise la variante anglaise entre crochets `[...]` d'un titre bilingue
 * (ex. "Étude clinique... [Randomized clinical trial...]"), uniquement si >= 25 caractères.
 */
export function extractBracketedEnglishTitleForDedup(title: string): string | null {
  if (!title) return null;
  const trimmed = title.trim().replace(TRAILING_LANGUAGE_BRACKET_RE, '').trim();
  // Si tout le titre est déjà encadré par un seul [...], normalizeTitleForDedup le gère déjà
  if (/^\[[^[\]]+\]\s*\.?$/.test(trimmed)) return null;
  const match = /\[([^[\]]{25,})\]\s*\.?$/.exec(trimmed);
  if (!match) return null;
  const normalized = normalizeTitleForDedup(match[1]);
  return normalized.length >= 25 ? normalized : null;
}

/**
 * Extrait le nom de famille normalisé du premier auteur pour le contrôle strict des titres courts.
 */
export function extractFirstAuthorSurname(authors: string): string {
  const clean = (authors || '').trim();
  if (!clean) return '';
  const firstSegment = clean.split(';')[0].trim();
  const hasComma = firstSegment.includes(',');
  const commaIdx = hasComma ? firstSegment.indexOf(',') : -1;
  const firstClause = hasComma ? firstSegment.slice(0, commaIdx).trim() : firstSegment;
  const afterComma = hasComma ? firstSegment.slice(commaIdx + 1).trim() : '';
  const parts = firstClause.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';

  // Format RIS/Embase "DE BOER, P.", "VAN DER BERG, J.", "DEL RIO, M.", "De Boer, Paul"
  const isAllUpperBeforeComma =
    hasComma && parts.every((p) => p === p.toUpperCase() && /[A-Z]/.test(p));
  const afterCommaLooksLikeGivenOrInitials =
    hasComma &&
    afterComma.length > 0 &&
    (/^(?:[A-Z]\.?\s*){1,4}$/.test(afterComma) ||
      (!/\s/.test(afterComma) && /^[A-Za-zÀ-ÖØ-öø-ÿ'-]+\.?$/.test(afterComma)));

  // Format PubMed abrégé fréquent : "Smith J", "Martin P.", "Anker SD", "De Boer P"
  let rawSurname = '';
  if (isAllUpperBeforeComma || afterCommaLooksLikeGivenOrInitials) {
    rawSurname = firstClause;
  } else if (parts.length >= 2 && /^[A-Z](?:\.?[A-Z]){0,3}\.?$/.test(parts[parts.length - 1])) {
    rawSurname = parts.slice(0, -1).join(' ');
  } else if (hasComma) {
    rawSurname = firstClause;
  } else {
    rawSurname = parts[0];
  }

  const normalized = rawSurname
    .replace(/\u0131/g, 'i')
    .replace(/\u0130/g, 'i')
    .replace(/[\u00F8\u00D8]/g, 'o')
    .replace(/[\u00E6\u00C6]/g, 'ae')
    .replace(/[\u0153\u0152]/g, 'oe')
    .replace(/\u00DF/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  if (normalized === 'anonymous' || normalized === 'anonym') return '';
  return normalized;
}

/**
 * Extrait l'année de publication sur 4 chiffres (ex. "2026 Nov" -> 2026).
 */
export function extractPubYear(pubDate: string): number | null {
  const match = (pubDate || '').match(/\b(19\d{2}|20\d{2})\b/);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  return Number.isFinite(year) ? year : null;
}

/**
 * Calcule une empreinte 64-bit déterministe (double FNV-1a 32-bit en hexadécimal sur 16 caractères).
 */
export function computeStableFingerprintId(
  normalizedTitle: string,
  firstAuthorSurname: string,
  year: number | null
): string {
  const payload = `${normalizedTitle}|${firstAuthorSurname}|${year !== null ? String(year) : ''}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < payload.length; i++) {
    const code = payload.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (code + (i & 0xff)) & 0xffff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `fp:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Construit une clé primaire canonique stable selon la hiérarchie :
 * pmid > doi > cochrane > embase > registry > empreinte titre/auteur/année.
 */
export function buildCanonicalRecordId(
  identifiers: StudyIdentifiers,
  normalizedTitle: string,
  firstAuthorSurname: string,
  year: number | null
): string {
  if (identifiers.pmid) return `pmid:${identifiers.pmid}`;
  if (identifiers.doi) return `doi:${identifiers.doi}`;
  if (identifiers.cochraneId) return `cochrane:${identifiers.cochraneId.toUpperCase()}`;
  if (identifiers.embaseId) return `embase:${identifiers.embaseId}`;
  if (identifiers.registryIds && identifiers.registryIds.length > 0) {
    return `registry:${identifiers.registryIds[0].toUpperCase()}`;
  }
  return computeStableFingerprintId(normalizedTitle, firstAuthorSurname, year);
}

/**
 * Valide et normalise une URL externe : n'autorise strictement que `http:` et `https:`.
 * Bloque tout schéma dangereux (`javascript:`, `data:`, `vbscript:`, etc.) en renvoyant `""`.
 */
export function sanitizeExternalUrl(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return '';
  } catch {
    return '';
  }
}

/**
 * Résout l'URL canonique préférée d'une notice :
 * PubMed (si PMID) > DOI resolver > URL source de repli validée (http/https uniquement).
 */
export function resolvePreferredUrl(identifiers: StudyIdentifiers, fallbackUrl?: string): string {
  if (identifiers.pmid) {
    return `https://pubmed.ncbi.nlm.nih.gov/${identifiers.pmid}/`;
  }
  if (identifiers.doi) {
    return `https://doi.org/${identifiers.doi}`;
  }
  return sanitizeExternalUrl(fallbackUrl);
}

/**
 * Formate une valeur brute issue d'un champ DOI / URL / registre / identifiant en étiquette propre :
 * - Vrai DOI (`10.xxxx/...` ou `doi.org/10.xxxx/...` ou `doi:10.xxxx/...`) -> `DOI: 10.xxxx/...`
 * - URL ClinicalTrials.gov ou identifiant `NCT\d+` -> `NCT: NCTxxxxxxxx` (majuscules)
 * - Toute autre URL générique (`http://` ou `https://`) -> `URL: ...`
 */
function formatDoiOrUrlOrNct(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  const doiCandidate = trimmed
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  if (/^10\.\d{2,}\/\S+$/i.test(doiCandidate)) {
    return `DOI: ${doiCandidate}`;
  }

  if (/^NCT\d+$/i.test(trimmed)) {
    return `NCT: ${trimmed.toUpperCase()}`;
  }

  if (/^https?:\/\/(?:www\.)?clinicaltrials\.gov\//i.test(trimmed)) {
    const nctMatch = /\b(NCT\d+)\b/i.exec(trimmed);
    if (nctMatch) {
      return `NCT: ${nctMatch[1].toUpperCase()}`;
    }
    return `URL: ${trimmed}`;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return `URL: ${trimmed}`;
  }

  return null;
}

/**
 * Formate le badge d'identifiant principal lisible pour l'UI et la matrice de lecture.
 */
export function formatPrimaryIdentifierLabel(record: {
  readonly id?: string;
  readonly pmid?: string;
  readonly doi?: string;
  readonly url?: string;
  readonly identifiers?: StudyIdentifiers;
}): string {
  const pmid = normalizePmid(record.identifiers?.pmid ?? record.pmid);
  if (pmid) return `PMID: ${pmid}`;

  const cochraneId = record.identifiers?.cochraneId;
  if (cochraneId) {
    const upper = cochraneId.toUpperCase();
    return upper.startsWith('CN-') ? `CENTRAL: ${upper}` : `Cochrane: ${upper}`;
  }

  if (record.identifiers?.embasePui) {
    return `Embase: ${record.identifiers.embasePui}`;
  }
  if (record.identifiers?.embaseId) {
    return `Embase: ${record.identifiers.embaseId}`;
  }

  const rawDoi = record.identifiers?.doi ?? record.doi;
  if (rawDoi) {
    const formattedDoiLike = formatDoiOrUrlOrNct(rawDoi);
    if (formattedDoiLike) return formattedDoiLike;
  }

  if (record.identifiers?.registryIds && record.identifiers.registryIds.length > 0) {
    const regId = record.identifiers.registryIds[0].trim();
    const formattedReg = formatDoiOrUrlOrNct(regId);
    if (formattedReg) return formattedReg;
    if (regId) return `Registre: ${regId}`;
  }

  if (record.url) {
    const formattedUrl = formatDoiOrUrlOrNct(record.url);
    if (formattedUrl) return formattedUrl;
  }

  if (record.id) {
    const cleanedId = record.id.trim();
    const strippedId = cleanedId.replace(/^(?:doi|registry|url):/i, '').trim();
    const formattedId = formatDoiOrUrlOrNct(strippedId);
    if (formattedId) return formattedId;
    return `ID: ${cleanedId}`;
  }
  return 'ID: N/A';
}

const TRIAL_REGISTRY_DOMAIN_PATTERN =
  /(?:clinicaltrials\.gov|trialsearch\.who\.int|isrctn\.com|euclinicaltrials\.eu|clinicaltrialsregister\.eu|chictr\.org|anzctr\.org\.au)/i;

const TRIAL_REGISTRY_SOURCE_NAME_PATTERN =
  /^(?:clinicaltrials\.gov|who\s+ictrp|isrctn|chictr|eu\s+clinical\s+trials\s+register|trial\s+registry)$/i;

const NON_PUBLISHING_CENTRAL_SOURCE_PATTERN =
  /^(?:cochrane\s+central\s+register\s+of\s+controlled\s+trials|central)$/i;

const TRIAL_REGISTRY_ID_EXACT_PATTERN =
  /^(?:NCT\d{6,}|ISRCTN\d{6,}|EUCTR\d{4}-\d{6}-\d{2}|ChiCTR\d{6,}|ACTRN\d{10,}|DRKS\d{6,}|UMIN\d{8,}|CTRI\/\d{4}\/\d+\/\d+)$/i;

const PROTOCOL_TITLE_PATTERN =
  /\b(?:study\s+protocol|trial\s+protocol|rationale\s+(?:and\s+design\s+)?for|design\s+and\s+rationale|protocol\s+for\s+a)\b/i;

export interface TrialRegistryCheckInput {
  readonly id?: string;
  readonly pmid?: string;
  readonly doi?: string;
  readonly url?: string;
  readonly source?: string;
  readonly title?: string;
  readonly recordKind?: StudyRecordKind;
  readonly publicationTypes?: readonly string[];
  readonly identifiers?: StudyIdentifiers;
}

/**
 * Prédicat déterministe centralisé identifiant une fiche de registre d'essai ou protocole sans résultats publiés.
 *
 * Garde-fou anti-faux-positif strict :
 * Un article publié portant un PMID ou un vrai DOI (`10.xxxx/...`) qui cite simplement un numéro `NCT\d+`
 * dans son résumé ou ses identifiants croisés reste un article publié (jamais `trial_registry`),
 * sauf si ses `publicationTypes` explicites indiquent `Trial Registry Record`, `Clinical Trial Protocol` ou `Study Protocol`,
 * ou si son titre signe explicitement un protocole d'étude sans résultats (`Study protocol`, `Rationale and design for...`).
 */
export function isTrialRegistryOrProtocolRecord(record: TrialRegistryCheckInput): boolean {
  if (record.recordKind === 'trial_registry') {
    return true;
  }

  const normalizedPubTypes = (record.publicationTypes ?? [])
    .map((pt) => pt.trim().toLowerCase())
    .filter(Boolean);
  if (
    normalizedPubTypes.some(
      (pt) =>
        pt.includes('trial registry record') ||
        pt === 'clinical trial protocol' ||
        pt === 'study protocol'
    )
  ) {
    return true;
  }

  if (record.title && PROTOCOL_TITLE_PATTERN.test(record.title)) {
    return true;
  }

  const hasPublishedPmid = Boolean(normalizePmid(record.identifiers?.pmid ?? record.pmid));
  const hasRealDoi = Boolean(normalizeDoi(record.identifiers?.doi ?? record.doi));
  if (hasPublishedPmid || hasRealDoi) {
    return false;
  }

  const urlCandidates = [record.url, record.doi, record.identifiers?.doi]
    .map((v) => (v || '').trim())
    .filter(Boolean);
  if (urlCandidates.some((v) => TRIAL_REGISTRY_DOMAIN_PATTERN.test(v))) {
    return true;
  }

  const sourceClean = (record.source || '').trim();
  if (
    sourceClean &&
    (TRIAL_REGISTRY_DOMAIN_PATTERN.test(sourceClean) ||
      TRIAL_REGISTRY_SOURCE_NAME_PATTERN.test(sourceClean))
  ) {
    return true;
  }

  const rawDoiValue = (record.identifiers?.doi ?? record.doi ?? '').trim();
  if (rawDoiValue && TRIAL_REGISTRY_ID_EXACT_PATTERN.test(rawDoiValue)) {
    return true;
  }

  const cleanedId = (record.id || '').trim();
  if (cleanedId.toLowerCase().startsWith('registry:')) {
    return true;
  }
  const strippedId = cleanedId.replace(/^(?:doi|registry|url):/i, '').trim();
  if (strippedId && (TRIAL_REGISTRY_DOMAIN_PATTERN.test(strippedId) || TRIAL_REGISTRY_ID_EXACT_PATTERN.test(strippedId))) {
    return true;
  }

  // En l'absence de revue publiante (ou source CENTRAL non publiante), de PMID et de vrai DOI, la présence d'un identifiant de registre signe une fiche registre
  if (
    (!sourceClean || NON_PUBLISHING_CENTRAL_SOURCE_PATTERN.test(sourceClean)) &&
    (record.identifiers?.registryIds?.length ?? 0) > 0
  ) {
    return true;
  }

  return false;
}

/**
 * Détecte de façon déterministe une communication ou un abstract de congrès (Embase / PubMed).
 */
export function isConferenceAbstractRecord(record: {
  readonly publicationTypes?: readonly string[];
}): boolean {
  const normalizedPubTypes = (record.publicationTypes ?? [])
    .map((pt) => pt.trim().toLowerCase())
    .filter(Boolean);
  return normalizedPubTypes.some(
    (pt) =>
      pt.includes('conference abstract') ||
      pt.includes('meeting abstract') ||
      pt.includes('conference paper')
  );
}

/**
 * Déduit le `StudyRecordKind` à partir des types de publication et de la source.
 */
export function inferRecordKindFromPubTypes(
  publicationTypes?: readonly string[],
  source?: BibliographicSource
): StudyRecordKind {
  const normalized = (publicationTypes || []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (normalized.some((t) => t.includes('trial registry record'))) {
    return 'trial_registry';
  }
  if (source === 'cochrane_reviews') {
    return 'review';
  }
  if (
    normalized.some(
      (t) =>
        t === 'review' ||
        t.includes('systematic review') ||
        t.includes('meta-analysis') ||
        t.includes('scoping review')
    )
  ) {
    return 'review';
  }
  if (
    normalized.some(
      (t) =>
        t === 'editorial' ||
        t === 'letter' ||
        t === 'comment' ||
        t.includes('congress') ||
        t.includes('conference abstract')
    )
  ) {
    return 'other';
  }
  return 'article';
}

export function createEmptySourceCounts(): Record<BibliographicSource, number> {
  return {
    pubmed: 0,
    embase: 0,
    cochrane_reviews: 0,
    cochrane_central: 0,
    other_ris: 0
  };
}

/**
 * Retourne la clé primaire canonique d'une notice (priorité `id`, sinon `pmid:<digits>`, sinon `pmid` brut).
 */
export function getArticleKey(art: {
  readonly id?: string;
  readonly pmid?: string;
  readonly identifiers?: StudyIdentifiers;
}): string {
  if (typeof art.id === 'string' && art.id.trim().length > 0) {
    return art.id.trim();
  }
  const normPmid = normalizePmid(art.identifiers?.pmid ?? art.pmid);
  if (normPmid) {
    return `pmid:${normPmid}`;
  }
  return (art.pmid || '').trim();
}

/**
 * Calcule une empreinte 64-bit déterministe du contenu brut normalisé d'un fichier RIS
 * afin de garantir l'idempotence en cas de réimportation du même fichier.
 */
export function computeContentFingerprint(rawText: string): string {
  const normalized = (rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (code + (i & 0xff)) & 0xffff;
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}
