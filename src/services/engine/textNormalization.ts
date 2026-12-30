import type { ConceptKind } from '../../types/structuredQuery';

export interface PubMedArticle {
  pmid: string;
  pmcid?: string | null;
  title: string;
  authors: string;
  source: string;
  pubDate: string;
  doi: string | null;
  abstract: string;
  meshHeadings: string[];
  publicationTypes?: readonly string[];
  url: string;
}

export interface StratifiedTitleSample {
  readonly top: readonly string[];
  readonly middle: readonly string[];
  readonly tail: readonly string[];
}

export interface PubMedResponse {
  count: number;
  queryTranslation: string;
  articles: PubMedArticle[];
  idList?: readonly string[];
  stratifiedSample?: StratifiedTitleSample;
  error: string | null;
}

export interface MeshDescriptorItem {
  descriptor: string;
  meshId: string;
  noExp?: boolean;
  isMajor?: boolean;
  qualifiers?: string[];
  excludedQualifiers?: string[];
  allowedSubheadings?: string[];
  treeNumbers?: string[];
  isPharmacologicalSubstance?: boolean;
}

export interface MeshDetails {
  descriptor: string;
  meshId: string;
  entryTerms: string[];
  descriptors?: MeshDescriptorItem[];
  truncationTerms?: string[];
  scopeNote?: string;
  allowedSubheadings?: string[];
  treeNumbers?: string[];
  isPharmacologicalSubstance?: boolean;
  unresolvedMeshTerms?: readonly string[];
}

export type PicoAxisRoleRust =
  | 'pathology_outcome'
  | 'drug_inn_list'
  | 'therapeutic_class'
  | 'generic_intervention'
  | 'population'
  | 'comparator'
  | 'exclusion';

export interface MeshDescriptorNodeRust {
  readonly descriptor: string;
  readonly meshId: string;
  readonly allowedSubheadings?: readonly string[];
  readonly selectedSubheadings?: readonly string[];
  readonly excludedQualifiers?: readonly string[];
  readonly treeNumbers?: readonly string[];
  readonly isPharmacologicalSubstance?: boolean;
  readonly noExp?: boolean;
  readonly isMajor?: boolean;
}

export interface ConceptGroupInputRust {
  readonly id: string;
  readonly kind: ConceptKind;
  readonly descriptors: readonly MeshDescriptorNodeRust[];
  readonly scrTerms: readonly string[];
  readonly freeTermsEn: readonly string[];
  readonly expandedInnTerms?: readonly string[];
  readonly excludedByCochraneDefault?: boolean;
}

export interface AxisCompilationInputRust {
  readonly axisRole: PicoAxisRoleRust;
  readonly impliedSubheadings?: readonly string[];
  readonly descriptors: readonly MeshDescriptorNodeRust[];
  readonly entryTerms: readonly string[];
  readonly expandedInnTerms?: readonly string[];
  readonly rawClinicalTokens?: readonly string[];
  readonly customTruncations?: readonly string[];
  readonly scrTerms?: readonly string[];
  readonly groups?: readonly ConceptGroupInputRust[];
  readonly interGroupOperator?: 'AND' | 'OR';
  readonly disableTruncation?: boolean;
}

export interface CompiledAxisOutputRust {
  readonly pubmedClause: string;
  readonly embaseClause: string;
  readonly centralClause: string;
  readonly meshTermsEmitted: readonly string[];
  readonly scrTermsEmitted: readonly string[];
  readonly twTermsEmitted: readonly string[];
  readonly truncationsEmitted: readonly string[];
  readonly tiabTermsEmitted: readonly string[];
  readonly prunedBySubsumption: readonly string[];
  readonly rejectedByArity: readonly string[];
}

export interface ArityFilterResultRust {
  readonly acceptedTwClauses: readonly string[];
  readonly acceptedRawTerms: readonly string[];
  readonly rejectedTerms: readonly string[];
}

const RE_INN_MONO = /^[a-z]{4,25}$/;

const RE_INN_ACID = /^[a-z]{4,20}\s+acid$/;

const RE_ALPHA_TOKEN = /[a-z]{4,}/g;

const RE_CLINICAL_WORD = /[a-z]{2,}/g;

const RE_NLM_INVERTED_COMMA = /^([^,]+),\s+(.+)$/;

const RE_CHEMICAL_LOCANT_HEAD_END = /\d['’′]?$/;

const PHRASE_FUNCTION_WORDS = new Set<string>([
  'of', 'in', 'on', 'at', 'to', 'by', 'or', 'and', 'for', 'the', 'as', 'an', 'vs', 'non', 'pre', 'post'
]);

const NON_CLINICAL_STEMS = new Set<string>([
  'disease', 'diseases', 'disorder', 'disorders', 'syndrome', 'syndromes',
  'secondary', 'chemically', 'induced', 'adverse', 'effect', 'effects',
  'reaction', 'reactions', 'related', 'agent', 'agents', 'therapy',
  'therapies', 'treatment', 'treatments', 'acute', 'chronic', 'idiopathic',
  'symptomatic', 'experimental', 'human', 'humans', 'animal', 'animals',
  'side', 'with', 'without', 'from', 'type', 'types',
  'problem', 'problems', 'based', 'learning', 'solving', 'curriculum', 'curricula',
  'health', 'healthcare', 'care', 'clinical', 'system', 'systems', 'trial', 'trials',
  'outcome', 'outcomes', 'personnel', 'provider', 'providers', 'worker', 'workers',
  'professional', 'professionals', 'student', 'students', 'education', 'educational',
  'practice', 'practices', 'service', 'services', 'program', 'programs',
  'management', 'method', 'methods', 'study', 'studies', 'patient', 'patients',
  'group', 'groups', 'model', 'models', 'level', 'levels', 'factor', 'factors',
  'process', 'processes', 'control', 'controls', 'active', 'experiential',
  'continuing', 'development', 'staff', 'intervention', 'interventions',
  'medical', 'medicine', 'general', 'primary', 'traditional', 'standard', 'usual', 'routine',
]);

function hasNonTruncatablePluralOrGrecoLatinEsSuffix(word: string): boolean {
  return (
    word.endsWith('ies') ||
    word.endsWith('tes') ||
    word.endsWith('pes') ||
    word.endsWith('ces') ||
    word.endsWith('xes')
  );
}

export function normalizeMonolexicalBaseStem(word: string): string {
  const lower = word.trim().toLowerCase();
  if (
    lower.length >= 6 &&
    lower.endsWith('s') &&
    !lower.endsWith('ss') &&
    !lower.endsWith('is') &&
    !lower.endsWith('us') &&
    !hasNonTruncatablePluralOrGrecoLatinEsSuffix(lower)
  ) {
    return lower.slice(0, -1);
  }
  return lower;
}

/**
 * 1. Filtre d'Arité Lexicale (`[tw]`) — Moteur algébrique déterministe
 */
export function filterInnArityTwRust(candidates: readonly string[]): ArityFilterResultRust {
  const seen = new Set<string>();
  const acceptedTwClauses: string[] = [];
  const acceptedRawTerms: string[] = [];
  const rejectedTerms: string[] = [];

  for (const raw of candidates) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) continue;

    const commaMatch = RE_NLM_INVERTED_COMMA.exec(normalized);
    let candidate = normalized;
    if (commaMatch) {
      const head = commaMatch[1].trim();
      const tail = commaMatch[2].trim();
      if (head === 'acid' && !tail.includes(' ')) {
        candidate = `${tail} ${head}`;
      }
    }

    if (RE_INN_MONO.test(candidate)) {
      if (!seen.has(candidate)) {
        seen.add(candidate);
        acceptedTwClauses.push(`${candidate}[tw]`);
        acceptedRawTerms.push(candidate);
      }
    } else if (RE_INN_ACID.test(candidate)) {
      const collapsed = candidate.replace(/\s+/g, ' ');
      if (!seen.has(collapsed)) {
        seen.add(collapsed);
        acceptedTwClauses.push(`"${collapsed}"[tw]`);
        acceptedRawTerms.push(collapsed);
      }
    } else {
      rejectedTerms.push(raw.trim());
    }
  }

  return { acceptedTwClauses, acceptedRawTerms, rejectedTerms };
}

/**
 * Suffixes morphologiques officiels OMS (WHO INN stems) permettant de reconnaître
 * une DCI pharmacologique monolexicale (ex. -xaban, -gatran, -coumarol, -coumon, -dione, -arin,
 * -statin, -gliflozin, -mab, -tinib...) afin d'éviter toute troncature `*` inutile sur les DCI
 * ajoutées en texte libre (`freeTermsEn`). Règle morphologique générique, zéro dictionnaire en dur.
 */
const RE_WHO_INN_SUFFIX_STEM =
  /(?:xaban|gatran|parin|parinux|coumarol|coumon|dione|arin|darone|mab|cept|tinib|rafenib|metinib|citinib|statin|gliflozin|glutide|natide|patide|rutide|dutide|tutide|sartan|pril|prilat|olol|prazole|oxacin|cycline|mycin|cillin|conazole|navir|buvir|previr|asvir|tegravir|dronate|lukast|triptan|dipine|setron|glitazone|gliptin|tidine|thiazide|vaptan|ciclib|parib|zomib|limus|fibrate|afil|caine|stigmine|tropium|terol|sonide|fenac|profen|oxicam|coxib|oxetine|triptyline|pramine|peridone|piprazole|zapine|tiapine|racetam|platin|rubicin|taxel|tecan|mustine|vudine|citabine|poetin|grastim|grelor|zosin|sulosin|sentan|gepant)$/i;

export function isWhoInnMorphologicalTerm(token: string): boolean {
  const clean = token.trim().toLowerCase();
  return clean.length >= 7 && /^[a-z]+$/.test(clean) && RE_WHO_INN_SUFFIX_STEM.test(clean);
}

/**
 * 2. Dominance Dérivationnelle des Troncatures — Moteur algébrique déterministe
 */
export function computeDerivationalStemsRust(
  descriptors: readonly MeshDescriptorNodeRust[],
  entryTerms: readonly string[],
  customTruncations: readonly string[] = []
): string[] {
  const derivationalCandidates: string[] = [];
  const monolexicalTokens: string[] = [];

  const collectPhraseTokens = (rawPhrase: string) => {
    const lower = rawPhrase.trim().toLowerCase();
    if (!lower) return;
    const matches = lower.match(RE_ALPHA_TOKEN) ?? [];
    if (matches.length === 1 && !lower.includes(' ') && !lower.includes('-')) {
      const tok = matches[0];
      if (!NON_CLINICAL_STEMS.has(tok)) {
        monolexicalTokens.push(tok);
      }
    }
    // Ne jamais extraire un adjectif/modificateur isolé depuis un syntagme composé à >= 2 mots cliniques
    // (ex. "Rheumatoid Spondylitis", "Spondylitis, Rheumatoid", "Acute Lymphoid Leukemia", "Mediterranean Diet").
    // Seuls un terme monolexical ou un concept clinique unique entouré de mots génériques (ex. "Parkinsonian Disorders",
    // "Secondary Parkinsonism") peuvent alimenter la dérivation morphologique (-ism / -ian).
    const clinicalWords = (lower.match(RE_CLINICAL_WORD) ?? []).filter(
      (w) => !NON_CLINICAL_STEMS.has(w) && !PHRASE_FUNCTION_WORDS.has(w)
    );
    if (clinicalWords.length === 1) {
      derivationalCandidates.push(clinicalWords[0]);
    }
  };

  for (const d of descriptors) {
    collectPhraseTokens(d.descriptor);
  }

  for (const entry of entryTerms) {
    collectPhraseTokens(entry);
  }

  const derivedStems: string[] = [];
  const baseStems: string[] = [];

  for (const tok of derivationalCandidates) {
    if (tok.length >= 8 && (tok.endsWith('ism') || tok.endsWith('isms'))) {
      const stem = tok.endsWith('isms') ? tok.slice(0, -2) : tok.slice(0, -1);
      if (stem.length >= 5 && !NON_CLINICAL_STEMS.has(stem) && !derivedStems.includes(stem)) {
        derivedStems.push(stem);
      }
      continue;
    }
    if (tok.length >= 8 && (tok.endsWith('ian') || tok.endsWith('ians'))) {
      const stem = tok.endsWith('ians') ? tok.slice(0, -1) : tok;
      if (stem.length >= 5 && !NON_CLINICAL_STEMS.has(stem) && !derivedStems.includes(stem)) {
        derivedStems.push(stem);
      }
      continue;
    }
  }

  for (const mono of monolexicalTokens) {
    if (
      mono.endsWith('ism') ||
      mono.endsWith('isms') ||
      mono.endsWith('ian') ||
      mono.endsWith('ians') ||
      hasNonTruncatablePluralOrGrecoLatinEsSuffix(mono) ||
      isWhoInnMorphologicalTerm(mono)
    ) {
      continue;
    }
    const stem = normalizeMonolexicalBaseStem(mono);
    if (stem.length >= 6 && !NON_CLINICAL_STEMS.has(stem) && !baseStems.includes(stem)) {
      baseStems.push(stem);
    }
  }

  for (const custom of customTruncations) {
    const clean = custom.trim().replace(/\*+$/, '').toLowerCase();
    if (
      clean.length >= 5 &&
      /^[a-z]+$/.test(clean) &&
      !NON_CLINICAL_STEMS.has(clean) &&
      !derivedStems.includes(clean) &&
      !baseStems.includes(clean)
    ) {
      if (clean.endsWith('is') || clean.endsWith('ian') || clean.endsWith('oid')) {
        derivedStems.push(clean);
      } else {
        baseStems.push(clean);
      }
    }
  }

  // Tri morphologique canonique : substantifs nosologiques (-is) > adjectifs (-ian) > (-oid)
  derivedStems.sort((a, b) => {
    const rank = (s: string) => (s.endsWith('is') ? 0 : s.endsWith('ian') ? 1 : 2);
    return rank(a) - rank(b);
  });

  const activeStems: string[] = [...derivedStems];

  const hasSyndromicContext = descriptors.some((d) => {
    const low = d.descriptor.toLowerCase();
    return (
      low.includes(', secondary') ||
      low.includes('disorders') ||
      low.includes('syndrome') ||
      (d.selectedSubheadings ?? []).some((s) => s.toLowerCase() === 'chemically induced')
    );
  });

  for (const bStem of baseStems) {
    const isDominated = derivedStems.some(
      (dStem) =>
        dStem.startsWith(bStem) &&
        dStem.length > bStem.length &&
        dStem.length - bStem.length <= 5
    );
    if (!isDominated && (!hasSyndromicContext || derivedStems.length === 0)) {
      if (!activeStems.includes(bStem)) {
        activeStems.push(bStem);
      }
    }
  }

  // Déduplication par préfixe : si une troncature plus courte `other*` englobe `stem*`,
  // supprimer la variante plus longue (ex: `mortal*` absorbe `mortality*`, `mortalitie*`, `mortalities*`).
  const deduplicatedStems: string[] = [];
  for (const stem of activeStems) {
    if (deduplicatedStems.includes(stem)) continue;
    const subsumedByShorter = activeStems.some(
      (other) => other.length < stem.length && stem.startsWith(other)
    );
    if (!subsumedByShorter) {
      deduplicatedStems.push(stem);
    }
  }

  return deduplicatedStems;
}

export function normalizeNlmEntryForTiabRust(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const commaMatch = RE_NLM_INVERTED_COMMA.exec(trimmed);
  if (commaMatch) {
    const head = commaMatch[1].trim();
    const tail = commaMatch[2].trim();
    if (head && tail && !tail.includes(',') && !RE_CHEMICAL_LOCANT_HEAD_END.test(head)) {
      return `${tail} ${head}`;
    }
  }
  return trimmed;
}

const CHEMICAL_PRIME_PLACEHOLDER = '\uE000';

/**
 * Sécurise un littéral Embase :
 * élimine les apostrophes possessives anglaises (`alzheimer's disease` -> `alzheimer disease`,
 * `patients' satisfaction` -> `patients satisfaction`) tout en préservant intacts les primes
 * de locants chimiques (`5'-nucleotidase`, `3',5'-cyclic-amp`).
 */
export function sanitizeEmbaseLiteralRust(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\b(\d+[a-z]?)['’′](?=[-\s,]|$)/g, `$1${CHEMICAL_PRIME_PLACEHOLDER}`)
    .replace(/['’]s\b/g, '')
    .replace(/s['’]\b/g, 's')
    .replace(/['’]/g, ' ')
    .replace(new RegExp(CHEMICAL_PRIME_PLACEHOLDER, 'g'), "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function quoteEmbaseLiteralRust(sanitizedLiteral: string): string {
  return sanitizedLiteral.includes("'") ? `"${sanitizedLiteral}"` : `'${sanitizedLiteral}'`;
}

/**
 * Formate un descripteur MeSH NLM pour Embase.com :
 * désinverse les formes NLM à virgule ("Diabetes Mellitus, Type 2" -> "type 2 diabetes mellitus"),
 * propage `/mj` lorsque `isMajor` est actif, et bascule en `:ti,ab,kw` si multi-virgules résiduel.
 */
export function formatEmbaseDescriptorTermRust(
  descClean: string,
  noExp: boolean,
  isMajor: boolean
): string {
  const uninverted = normalizeNlmEntryForTiabRust(descClean);
  const embaseDesc = sanitizeEmbaseLiteralRust(uninverted);
  if (!embaseDesc) return '';

  if (embaseDesc.includes(',') && !/\d'?,(?=\d)/.test(embaseDesc)) {
    const cleanFree = embaseDesc.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    return cleanFree ? `${quoteEmbaseLiteralRust(cleanFree)}:ti,ab,kw` : '';
  }

  const suffix = isMajor ? (noExp ? '/mj' : '/exp/mj') : noExp ? '/de' : '/exp';
  return `${quoteEmbaseLiteralRust(embaseDesc)}${suffix}`;
}

const RE_IUPAC_CHEMICAL_RADICAL =
  /(?:chloro|fluoro|bromo|iodo|methyl|ethyl|propyl|butyl|phenyl|benzyl|amino|hydroxy|methoxy|ethoxy|carbox|sulfonyl|phospho|nitro|cyano|oxo|aza|oxa|thia|cyclo|dihydro|tetrahydro|pyran|furan|thiaz|piperid|morpholin|oxazolidin|imidaz|pyrimid|pyridin|quinolin|indol|benzimidazol|yl\b)/i;

const RE_IUPAC_LOCANT_PAIR = /(?:\b\d+[a-z]?-[a-z]|[a-z]-\d+-)/i;

const RE_IUPAC_MULTI_LOCANT = /\b\d+[a-z]?,\d+[a-z]?-/i;

const RE_LAB_CODE_SHORT = /^[a-z]{2,5}[-\s]?(?:\d{3,}|\d{2,}[-\s]\d{2,})[a-z0-9-\s]*$/i;

const RE_LAB_CODE_DECIMAL = /^[a-z]{1,5}[-\s]?\d{2,}\.\d+[a-z0-9-\s]*$/i;

export function isIupacOrLabCodeTerm(phrase: string): boolean {
  const trimmed = phrase.trim();
  if (!trimmed) return false;
  if (trimmed.includes('(') || trimmed.includes(')') || trimmed.includes('[') || trimmed.includes(']')) {
    return true;
  }
  if (RE_LAB_CODE_SHORT.test(trimmed)) return true;
  if (RE_LAB_CODE_DECIMAL.test(trimmed)) return true;
  if (RE_IUPAC_MULTI_LOCANT.test(trimmed)) return true;

  const hasChemicalRadical = RE_IUPAC_CHEMICAL_RADICAL.test(trimmed);
  if (hasChemicalRadical && RE_IUPAC_LOCANT_PAIR.test(trimmed)) return true;

  const digitCount = (trimmed.match(/\d/g) || []).length;
  const hyphenCount = (trimmed.match(/-/g) || []).length;
  if (hasChemicalRadical && digitCount >= 2 && hyphenCount >= 2) {
    return true;
  }
  if (hasChemicalRadical && trimmed.length > 60 && (digitCount >= 1 || hyphenCount >= 3)) {
    return true;
  }
  return false;
}

/**
 * 3. Subsomption Préfixielle Booléenne ($A \lor (A \land B) \equiv A$) — Miroir exact de `prune_by_prefix_subsumption`
 */
export function pruneByPrefixSubsumptionRust(
  candidatePhrases: readonly string[],
  activeStems: readonly string[]
): { retained: string[]; pruned: string[] } {
  const retained: string[] = [];
  const pruned: string[] = [];
  const seen = new Set<string>();

  for (const raw of candidatePhrases) {
    const normalized = normalizeNlmEntryForTiabRust(raw)
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/["“”«»[\]]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!normalized || normalized.includes(',')) continue;
    if (isIupacOrLabCodeTerm(normalized)) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    const words = normalized.split(/[^a-z]+/).filter(Boolean);
    const isSubsumed = words.some((word) =>
      activeStems.some((stem) => stem.length >= 5 && word.startsWith(stem))
    );

    if (isSubsumed) {
      pruned.push(normalized);
    } else {
      retained.push(normalized);
    }
  }

  return { retained, pruned };
}

function normalizeSubheadingComparisonKey(subheading: string): string {
  return subheading
    .trim()
    .toLowerCase()
    .replace(/\s*&\s*/g, ' and ')
    .replace(/\s+/g, ' ');
}

export function resolveActiveSubheadingsRust(
  node: MeshDescriptorNodeRust,
  impliedSubheadings: readonly string[]
): string[] {
  const excludedSet = new Set(
    (node.excludedQualifiers ?? [])
      .map((sh) => normalizeSubheadingComparisonKey(sh))
      .filter(Boolean)
  );

  const explicitSelected: string[] = [];
  const seenKeys = new Set<string>();
  for (const sh of node.selectedSubheadings ?? []) {
    const key = normalizeSubheadingComparisonKey(sh);
    if (key && !seenKeys.has(key)) {
      seenKeys.add(key);
      explicitSelected.push(key);
    }
  }

  if (node.allowedSubheadings === undefined) {
    // Lorsque la liste blanche NLM `allowedSubheadings` est inconnue (ex. descripteur non hydraté
    // après patch incrémental), n'appliquer jamais aveuglément `impliedSubheadings` et refuser
    // tout subheading sur un identifiant synthétique (`D-MeSH`).
    if (!/^D\d+$/i.test(node.meshId.trim())) {
      return [];
    }
    return explicitSelected.filter((sh) => !excludedSet.has(sh));
  }

  if (node.allowedSubheadings.length === 0) {
    return [];
  }

  const combined = [...explicitSelected];
  for (const sh of impliedSubheadings) {
    const key = normalizeSubheadingComparisonKey(sh);
    if (key && !seenKeys.has(key)) {
      seenKeys.add(key);
      combined.push(key);
    }
  }
  const allowedSet = new Set(node.allowedSubheadings.map((s) => normalizeSubheadingComparisonKey(s)));
  return combined.filter((sh) => allowedSet.has(sh) && !excludedSet.has(sh));
}

/**
 * Calcule la liste exacte des qualificateurs actifs pour un descripteur MeSH dans l'UI,
 * en appliquant la même logique que `resolveActiveSubheadingsRust` (union des qualificateurs
 * explicites + implicites, filtrée par `allowedSubheadings` et soustraite de `excludedQualifiers`).
 */
export function resolveEffectiveDescriptorQualifiers(
  desc: Pick<MeshDescriptorItem, 'descriptor' | 'meshId' | 'qualifiers' | 'excludedQualifiers' | 'allowedSubheadings'>,
  blockSelectedQualifiers: readonly string[] = [],
  blockImpliedSubheadings: readonly string[] = []
): string[] {
  return resolveActiveSubheadingsRust(
    {
      descriptor: desc.descriptor,
      meshId: desc.meshId,
      allowedSubheadings: desc.allowedSubheadings,
      selectedSubheadings: [...(desc.qualifiers ?? []), ...blockSelectedQualifiers],
      excludedQualifiers: desc.excludedQualifiers
    },
    blockImpliedSubheadings
  );
}

export function subheadingToCentralCodeRust(subheading: string): string | null {
  switch (normalizeSubheadingComparisonKey(subheading)) {
    case 'chemically induced': return 'CI';
    case 'adverse effects': return 'AE';
    case 'drug therapy': return 'DT';
    case 'therapy': return 'TH';
    case 'diet therapy': return 'DH';
    case 'diagnostic imaging': return 'DG';
    case 'surgery': return 'SU';
    case 'therapeutic use': return 'TU';
    case 'administration and dosage': return 'AD';
    case 'toxicity': return 'TO';
    case 'poisoning': return 'PO';
    case 'pharmacology': return 'PD';
    case 'pharmacokinetics': return 'PK';
    case 'etiology': return 'ET';
    case 'diagnosis': return 'DI';
    case 'prevention and control': return 'PC';
    case 'epidemiology': return 'EP';
    case 'mortality': return 'MO';
    case 'complications': return 'CO';
    case 'rehabilitation': return 'RH';
    case 'radiotherapy': return 'RT';
    case 'physiopathology': return 'PP';
    case 'metabolism': return 'ME';
    case 'genetics': return 'GE';
    case 'immunology': return 'IM';
    case 'pathology': return 'PA';
    case 'psychology': return 'PX';
    case 'classification': return 'CL';
    case 'economics': return 'EC';
    case 'nursing': return 'NU';
    case 'secondary': return 'SC';
    case 'transmission': return 'TM';
    case 'blood': return 'BL';
    case 'urine': return 'UR';
    case 'analysis': return 'AN';
    case 'methods': return 'MT';
    case 'standards': return 'ST';
    case 'trends': return 'TD';
    case 'utilization': return 'UT';
    default: return null;
  }
}
