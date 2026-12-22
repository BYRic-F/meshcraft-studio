/**
 * Core Engine Bridge & Methodological Critique Service (TypeScript)
 * Centralizes shared domain interfaces and deterministic PRISMA 2020 / Cochrane validation rules.
 */

import { queryPubMedLive } from './pubmedApi';
import { searchNcbiMesh, AtomicConceptInput } from './meshDatabase';
import {
  CompiledAxisInventory,
  ConceptGroup,
  ConceptKind,
  StructuredAxis,
  isValidEnglishSearchTerm,
} from '../types/structuredQuery';

export interface PubMedArticle {
  pmid: string;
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

function isValidEnglishCandidate(rawTerm: string, normalizedTerm: string): boolean {
  if (isValidEnglishSearchTerm(normalizedTerm)) return true;
  const rawClean = rawTerm.trim().replace(/\s+/g, ' ');
  return /[A-Z]/.test(rawClean) && isValidEnglishSearchTerm(rawClean);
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
    const normalized = normalizeNlmEntryForTiabRust(raw);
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

function resolveActiveSubheadingsRust(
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

export type PressStatusLevel = 'compliant' | 'needs_refinement' | 'revision_required';

export interface PressCriterionScore {
  readonly id:
    | 'mesh_coverage'
    | 'input_terms_coverage'
    | 'syntax_integrity'
    | 'pubmed_volume'
    | 'cochrane_c_not';
  readonly label: string;
  readonly score: number;
  readonly maxScore: number;
  readonly status: 'ok' | 'warning' | 'penalty';
  readonly detail: string;
}

export interface PressAuditBlockInput {
  readonly picoType: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly active?: boolean;
  readonly meshId?: string;
  readonly originalText?: string;
  readonly descriptors: ReadonlyArray<{ readonly meshId: string; readonly descriptor?: string }>;
  readonly structuredAxis?: StructuredAxis;
}

export interface PressAuditInput {
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly blocks: readonly PressAuditBlockInput[];
  readonly activeCoreAxesCount: number;
  readonly articleCount: number;
  readonly totalSynonyms: number;
  readonly hasActiveComparator: boolean;
  readonly hasActiveNot: boolean;
  readonly hasStrictHumansFilter?: boolean;
  readonly compiledInventory?: readonly CompiledAxisInventory[];
  readonly activeUserAxes?: ReadonlyArray<{
    readonly picoType: 'P' | 'I' | 'C' | 'O' | 'NOT';
    readonly text: string;
  }>;
}

export type AuditObservationSeverity = 'ok' | 'info' | 'warning';

export type AuditResolutionOwner =
  | 'auto_patchable'
  | 'user_editorial_decision'
  | 'screening_stage'
  | 'none';

export interface StructuredAuditRecommendation {
  readonly text: string;
  readonly resolutionOwner: AuditResolutionOwner;
}

export interface AuditObservationItem {
  readonly severity: AuditObservationSeverity;
  readonly text: string;
  readonly resolutionOwner?: AuditResolutionOwner;
}

export type AuditObservationEntry = string | AuditObservationItem;

const VALID_AUDIT_RESOLUTION_OWNERS = new Set<AuditResolutionOwner>([
  'auto_patchable',
  'user_editorial_decision',
  'screening_stage',
  'none'
]);

export function normalizeAuditResolutionOwner(raw: unknown): AuditResolutionOwner | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().toLowerCase() as AuditResolutionOwner;
  return VALID_AUDIT_RESOLUTION_OWNERS.has(cleaned) ? cleaned : undefined;
}

const LEADING_OBSERVATION_EMOJI_RE = /^(?:(?:✅|⚠️|⚠|❌|🔴|💡)[\uFE0F\s]*)+/u;

export function stripLeadingObservationEmojis(text: string): string {
  return text.replace(LEADING_OBSERVATION_EMOJI_RE, '').trim();
}

export function normalizeAuditObservation(entry: unknown): AuditObservationItem | null {
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    if (!trimmed) return null;
    const isWarning = trimmed.includes('⚠️') || trimmed.includes('⚠') || trimmed.includes('🔴') || trimmed.includes('❌');
    const isInfo = !isWarning && trimmed.includes('💡');
    const cleanText = stripLeadingObservationEmojis(trimmed);
    return cleanText ? { severity: isWarning ? 'warning' : isInfo ? 'info' : 'ok', text: cleanText } : null;
  }

  if (entry && typeof entry === 'object') {
    const record = entry as Record<string, unknown>;
    const rawText = typeof record.text === 'string' ? record.text.trim() : '';
    if (!rawText) return null;
    const rawSeverity = typeof record.severity === 'string' ? record.severity.toLowerCase().trim() : '';
    let severity: AuditObservationSeverity;
    if (
      rawSeverity === 'warning' ||
      rawSeverity === 'warn' ||
      rawSeverity === 'alert' ||
      rawSeverity === 'error' ||
      rawSeverity === 'penalty' ||
      rawSeverity === 'high' ||
      rawSeverity === 'moderate' ||
      rawSeverity === 'medium'
    ) {
      severity = 'warning';
    } else if (rawSeverity === 'info' || rawSeverity === 'note' || rawSeverity === 'notice' || rawSeverity === 'suggestion') {
      severity = 'info';
    } else if (rawSeverity === 'ok' || rawSeverity === 'pass') {
      severity = 'ok';
    } else {
      severity =
        rawText.includes('⚠️') || rawText.includes('⚠') || rawText.includes('🔴') || rawText.includes('❌')
          ? 'warning'
          : rawText.includes('💡')
            ? 'info'
            : 'ok';
    }
    const cleanText = stripLeadingObservationEmojis(rawText);
    if (!cleanText) return null;
    const resolutionOwner = normalizeAuditResolutionOwner(record.resolutionOwner);
    return resolutionOwner ? { severity, text: cleanText, resolutionOwner } : { severity, text: cleanText };
  }

  return null;
}

export function normalizeAuditObservations(entries: unknown): AuditObservationItem[] {
  if (!Array.isArray(entries)) return [];
  const normalized: AuditObservationItem[] = [];
  for (const entry of entries) {
    const item = normalizeAuditObservation(entry);
    if (item) normalized.push(item);
  }
  return normalized;
}

export interface SuggestedRemovableConcept {
  readonly axis: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly targetLabel: string;
}

export type SuggestedDeactivatableAxis = 'C' | 'O';

export interface CritiqueReport {
  score: number;
  observations: AuditObservationEntry[];
  recommendations: string[];
  readonly structuredRecommendations?: readonly StructuredAuditRecommendation[];
  readonly suggestedPharmaClassHints?: readonly string[];
  readonly suggestedRemovableConcepts?: readonly SuggestedRemovableConcept[];
  readonly suggestedAxesToTest?: readonly SuggestedDeactivatableAxis[];
  pressBreakdown?: readonly PressCriterionScore[];
  pressStatus?: PressStatusLevel;
  pressAlertCount?: number;
  source?: 'openai' | 'rules';
  evaluatorModel?: string;
  auditError?: string;
}

export interface PartitionedAuditObservations {
  readonly editorialDecisions: readonly AuditObservationItem[];
  readonly autoPatchableWarnings: readonly AuditObservationItem[];
  readonly screeningNotes: readonly AuditObservationItem[];
  readonly informativeNotes: readonly AuditObservationItem[];
  readonly okItems: readonly AuditObservationItem[];
  /** Champ dérivé pour rétrocompatibilité : union ordonnée hors editorialDecisions et okItems */
  readonly attentionItems: readonly AuditObservationItem[];
}

/**
 * Partitionne les observations d'audit en 5 seaux strictement disjoints (alignement 1:1 avec
 * `resolveRefinementCtaState`, 0 doublon UI) :
 * 1. `editorialDecisions` : `resolutionOwner === 'user_editorial_decision'` (encart ambre uniquement)
 * 2. `autoPatchableWarnings` : `severity === 'warning' && (resolutionOwner === 'auto_patchable' || resolutionOwner === undefined)`
 * 3. `screeningNotes` : `resolutionOwner === 'screening_stage'` (hors `user_editorial_decision`)
 * 4. `informativeNotes` : `severity === 'info'` hors `user_editorial_decision` et hors `screening_stage`
 *    (plus d'éventuels `warning` de `resolutionOwner === 'none'`)
 * 5. `okItems` : `severity === 'ok'` hors `user_editorial_decision` (accordéon replié par défaut)
 */
export function partitionAuditObservations(
  observations: readonly AuditObservationEntry[] | undefined
): PartitionedAuditObservations {
  const normalized = normalizeAuditObservations(observations ?? []);
  const editorialDecisions: AuditObservationItem[] = [];
  const autoPatchableWarnings: AuditObservationItem[] = [];
  const screeningNotes: AuditObservationItem[] = [];
  const informativeNotes: AuditObservationItem[] = [];
  const okItems: AuditObservationItem[] = [];

  for (const item of normalized) {
    if (item.resolutionOwner === 'user_editorial_decision') {
      editorialDecisions.push(item);
    } else if (item.resolutionOwner === 'screening_stage') {
      screeningNotes.push(item);
    } else if (item.severity === 'ok') {
      okItems.push(item);
    } else if (
      item.severity === 'warning' &&
      (item.resolutionOwner === 'auto_patchable' || item.resolutionOwner === undefined)
    ) {
      autoPatchableWarnings.push(item);
    } else {
      informativeNotes.push(item);
    }
  }

  return {
    editorialDecisions,
    autoPatchableWarnings,
    screeningNotes,
    informativeNotes,
    okItems,
    attentionItems: [...autoPatchableWarnings, ...screeningNotes, ...informativeNotes]
  };
}

export type LegacyCritiqueReport = Omit<CritiqueReport, 'observations'> & {
  observations: string[];
};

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

/**
 * Détermine si le badge « Stratégie convergée » peut être affiché à l'Étape 2.
 * Interdit formellement l'état convergé en cas de `revision_required`, d'effectif nul (`hitCount <= 0`)
 * ou d'erreur d'interrogation PubMed (`pubmedError`).
 */
export function shouldDisplayStrategyConverged(params: {
  readonly pressStatus: PressStatusLevel;
  readonly refinementCount: number;
  readonly hitCount: number;
  readonly pubmedError?: string | null;
  readonly isAiAuditStale?: boolean;
  readonly isPubMedQueryModified?: boolean;
}): boolean {
  if (params.pubmedError && params.pubmedError.trim().length > 0) return false;
  if (params.hitCount <= 0) return false;
  if (params.pressStatus === 'revision_required') return false;
  if (params.isAiAuditStale || params.isPubMedQueryModified) return false;
  return params.pressStatus === 'compliant' || params.refinementCount >= 2;
}

export type RefinementCtaState =
  | 'refresh_pubmed_and_audit'
  | 're_audit'
  | 'converged_green'
  | 'editorial_decision_required'
  | 'stabilized_neutral'
  | 'optimize';

export interface RefinementCtaStateResult {
  readonly state: RefinementCtaState;
  readonly autoPatchableWarningCount: number;
  readonly editorialDecisionCount: number;
}

/**
 * Sélecteur pur d'état de la barre d'actions d'affinage à l'Étape 2 :
 * priorise la réactualisation PubMed + Audit IA dès que la requête a divergé,
 * puis sépare la relance d'audit, la conformité PRESS verte, l'attente de décision
 * méthodologique chercheur (`user_editorial_decision`), la stabilisation neutre et le CTA d'affinage.
 */
export function resolveRefinementCtaState(params: {
  readonly computedPressStatus: PressStatusLevel;
  readonly isStrategyConverged: boolean;
  readonly isPatchStabilized: boolean;
  readonly isAiAuditStale: boolean;
  readonly isPubMedQueryModified: boolean;
  readonly refinementCount: number;
  readonly hitCount: number;
  readonly pubmedError?: string | null;
  readonly observations: readonly AuditObservationEntry[];
  readonly structuredRecommendations?: readonly StructuredAuditRecommendation[];
}): RefinementCtaStateResult {
  const normalizedObs = normalizeAuditObservations(params.observations);
  const autoPatchableWarningCount = normalizedObs.filter(
    (obs) =>
      obs.severity === 'warning' &&
      (obs.resolutionOwner === 'auto_patchable' || obs.resolutionOwner === undefined)
  ).length;

  const editorialTexts = new Set<string>();
  for (const obs of normalizedObs) {
    if (obs.resolutionOwner === 'user_editorial_decision') {
      editorialTexts.add(obs.text.trim().toLowerCase());
    }
  }
  for (const rec of params.structuredRecommendations ?? []) {
    if (rec.resolutionOwner === 'user_editorial_decision' && rec.text.trim()) {
      editorialTexts.add(rec.text.trim().toLowerCase());
    }
  }
  const editorialDecisionCount = editorialTexts.size;

  if (params.isPubMedQueryModified) {
    return {
      state: 'refresh_pubmed_and_audit',
      autoPatchableWarningCount,
      editorialDecisionCount
    };
  }

  if (params.isAiAuditStale) {
    return {
      state: 're_audit',
      autoPatchableWarningCount,
      editorialDecisionCount
    };
  }

  const hasBlockingCondition =
    Boolean(params.pubmedError && params.pubmedError.trim().length > 0) ||
    params.hitCount <= 0 ||
    params.computedPressStatus === 'revision_required' ||
    params.isPubMedQueryModified;

  if (
    !hasBlockingCondition &&
    params.computedPressStatus === 'compliant' &&
    params.isStrategyConverged &&
    editorialDecisionCount === 0
  ) {
    return {
      state: 'converged_green',
      autoPatchableWarningCount,
      editorialDecisionCount
    };
  }

  if (
    !hasBlockingCondition &&
    editorialDecisionCount > 0 &&
    (autoPatchableWarningCount === 0 || params.refinementCount >= 2)
  ) {
    return {
      state: 'editorial_decision_required',
      autoPatchableWarningCount,
      editorialDecisionCount
    };
  }

  if (
    !hasBlockingCondition &&
    (params.isPatchStabilized ||
      (params.isStrategyConverged && params.computedPressStatus !== 'compliant'))
  ) {
    return {
      state: 'stabilized_neutral',
      autoPatchableWarningCount,
      editorialDecisionCount
    };
  }

  return {
    state: 'optimize',
    autoPatchableWarningCount,
    editorialDecisionCount
  };
}

export type MultiBaseAuditTarget = 'embase' | 'cochrane';
export type MultiBaseCheckSeverity = 'ok' | 'info' | 'warning';
export type MultiBaseCheckCode =
  | 'embase_syntax_ok'
  | 'embase_syntax_unbalanced'
  | 'embase_pubmed_tag_leak'
  | 'embase_quoted_truncation_warning'
  | 'embase_internal_apostrophe_warning'
  | 'embase_emtree_candidates_info'
  | 'embase_inverted_comma_warning'
  | 'embase_nonhuman_ok'
  | 'embase_nonhuman_missing_warning'
  | 'cochrane_syntax_ok'
  | 'cochrane_syntax_unbalanced'
  | 'cochrane_foreign_tag_leak'
  | 'cochrane_multiline_warning'
  | 'cochrane_animal_filter_ok'
  | 'cochrane_animal_filter_missing_warning'
  | 'cochrane_date_range_info';

export interface MultiBaseTranslationCheck {
  readonly code: MultiBaseCheckCode;
  readonly severity: MultiBaseCheckSeverity;
  readonly examples?: readonly string[];
}

export interface MultiBaseTranslationAuditResult {
  readonly target: MultiBaseAuditTarget;
  readonly hasWarnings: boolean;
  readonly checks: readonly MultiBaseTranslationCheck[];
}

function areDelimitersBalanced(query: string, checkSingleQuotes: boolean): boolean {
  let parenDepth = 0;
  let bracketDepth = 0;
  let doubleQuotes = 0;
  let singleQuotes = 0;
  let inDoubleQuote = false;

  for (const ch of query) {
    if (ch === '"') {
      doubleQuotes += 1;
      inDoubleQuote = !inDoubleQuote;
    } else if (ch === "'" && !inDoubleQuote) {
      singleQuotes += 1;
    } else if (!inDoubleQuote) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')') {
        parenDepth -= 1;
        if (parenDepth < 0) return false;
      } else if (ch === '[') bracketDepth += 1;
      else if (ch === ']') {
        bracketDepth -= 1;
        if (bracketDepth < 0) return false;
      }
    }
  }

  if (parenDepth !== 0 || bracketDepth !== 0 || doubleQuotes % 2 !== 0) {
    return false;
  }
  if (checkSingleQuotes && singleQuotes % 2 !== 0) {
    return false;
  }
  return true;
}

function scanEmbaseSingleQuotedLiterals(query: string): {
  readonly quotedTruncExamples: string[];
  readonly internalApostropheExamples: string[];
} {
  const quotedTruncExamples: string[] = [];
  const seenQuotedTrunc = new Set<string>();
  const internalApostropheExamples: string[] = [];
  const seenInternalApos = new Set<string>();

  const registerTrunc = (literal: string) => {
    const clean = literal.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seenQuotedTrunc.has(key) && quotedTruncExamples.length < 3) {
      seenQuotedTrunc.add(key);
      quotedTruncExamples.push(clean);
    }
  };

  const registerApos = (snippet: string) => {
    const clean = snippet.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seenInternalApos.has(key) && internalApostropheExamples.length < 3) {
      seenInternalApos.add(key);
      internalApostropheExamples.push(clean);
    }
  };

  // Scanner séquentiel des vrais littéraux '...' hors segments entre guillemets doubles "..."
  let inQuote = false;
  let inDoubleQuote = false;
  let quoteStart = -1;
  for (let i = 0; i < query.length; i += 1) {
    const ch = query[i];
    if (ch === '"' && !inQuote) {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (inDoubleQuote || ch !== "'") continue;
    if (!inQuote) {
      inQuote = true;
      quoteStart = i;
      continue;
    }
    const rest = query.slice(i + 1);
    const validClose =
      rest.length === 0 ||
      /^[\x2f:)\],]/.test(rest) ||
      /^\s+(?:OR\b|AND\b|NOT\b|\)|\]|$)/i.test(rest);
    if (!validClose) {
      const nextSpaceOrDelim = rest.search(/[\x2f:)\]]/);
      const endIdx = nextSpaceOrDelim >= 0 ? i + 1 + nextSpaceOrDelim : Math.min(query.length, i + 25);
      registerApos(query.slice(quoteStart, endIdx));
      // Reste dans le littéral ouvert pour absorber l'apostrophe interne
      continue;
    }
    const literal = query.slice(quoteStart, i + 1);
    if (literal.includes('*')) {
      registerTrunc(literal);
    }
    if (literal.includes('’')) {
      registerApos(literal);
    }
    inQuote = false;
    quoteStart = -1;
  }

  return { quotedTruncExamples, internalApostropheExamples };
}

/**
 * Contrôle déterministe 100 % hors-ligne (zéro appel LLM, zéro réseau) de la traduction
 * booléenne Embase.com ou Cochrane CENTRAL affichée à l'Étape 2.
 */
export function auditMultiBaseTranslationDeterministic(params: {
  readonly target: MultiBaseAuditTarget;
  readonly query: string;
  readonly hasHumansCochraneFilter?: boolean;
  readonly hasDateRange?: boolean;
}): MultiBaseTranslationAuditResult {
  const trimmed = (params.query || '').trim();
  const checks: MultiBaseTranslationCheck[] = [];

  if (params.target === 'embase') {
    const hasPubMedTagLeak = /\[(mesh|mh|majr|tiab|tw|pt|dp)\b/i.test(trimmed);
    const isBalanced = trimmed.length > 0 && areDelimitersBalanced(trimmed, true);

    const { quotedTruncExamples, internalApostropheExamples } = scanEmbaseSingleQuotedLiterals(trimmed);

    if (hasPubMedTagLeak) {
      checks.push({ code: 'embase_pubmed_tag_leak', severity: 'warning' });
    }
    if (!isBalanced) {
      checks.push({ code: 'embase_syntax_unbalanced', severity: 'warning' });
    }
    if (quotedTruncExamples.length > 0) {
      checks.push({
        code: 'embase_quoted_truncation_warning',
        severity: 'warning',
        examples: quotedTruncExamples
      });
    }
    if (internalApostropheExamples.length > 0) {
      checks.push({
        code: 'embase_internal_apostrophe_warning',
        severity: 'warning',
        examples: internalApostropheExamples
      });
    }
    if (
      !hasPubMedTagLeak &&
      isBalanced &&
      quotedTruncExamples.length === 0 &&
      internalApostropheExamples.length === 0
    ) {
      checks.push({ code: 'embase_syntax_ok', severity: 'ok' });
    }

    const emtreeRegex = /(?:'([^']+)'|"([^"]+)")\/(?:exp|de)\b/gi;
    let emtreeCount = 0;
    const invertedExamples: string[] = [];
    const seenInverted = new Set<string>();
    let match = emtreeRegex.exec(trimmed);
    while (match !== null) {
      emtreeCount += 1;
      const fullTag = match[0];
      const termInside = match[1] ?? match[2] ?? '';
      if (termInside.includes(',') && !/\d'?,(?=\d)/.test(termInside)) {
        const dedupKey = fullTag.toLowerCase();
        if (!seenInverted.has(dedupKey) && invertedExamples.length < 3) {
          seenInverted.add(dedupKey);
          invertedExamples.push(fullTag);
        }
      }
      match = emtreeRegex.exec(trimmed);
    }

    if (emtreeCount > 0) {
      checks.push({ code: 'embase_emtree_candidates_info', severity: 'info' });
    }
    if (invertedExamples.length > 0) {
      checks.push({
        code: 'embase_inverted_comma_warning',
        severity: 'warning',
        examples: invertedExamples
      });
    }

    const expectsAnimalExclusion =
      Boolean(params.hasHumansCochraneFilter) || /'animal'\/exp/i.test(trimmed);
    if (expectsAnimalExclusion) {
      if (/'nonhuman'\/exp/i.test(trimmed)) {
        checks.push({ code: 'embase_nonhuman_ok', severity: 'ok' });
      } else {
        checks.push({ code: 'embase_nonhuman_missing_warning', severity: 'warning' });
      }
    }
  } else {
    const hasForeignTagLeak =
      /\[(mesh|majr|tiab|tw|pt|dp)\b/i.test(trimmed) ||
      /'[^']+'\/(?:exp|de)\b/i.test(trimmed) ||
      /:ti,ab,kw,de\b/i.test(trimmed);
    const isBalanced = trimmed.length > 0 && areDelimitersBalanced(trimmed, false);
    const hasLineBreaks = /[\r\n]/.test(trimmed);

    if (hasForeignTagLeak) {
      checks.push({ code: 'cochrane_foreign_tag_leak', severity: 'warning' });
    }
    if (!isBalanced) {
      checks.push({ code: 'cochrane_syntax_unbalanced', severity: 'warning' });
    }
    if (hasLineBreaks) {
      checks.push({ code: 'cochrane_multiline_warning', severity: 'warning' });
    }
    if (!hasForeignTagLeak && isBalanced && !hasLineBreaks) {
      checks.push({ code: 'cochrane_syntax_ok', severity: 'ok' });
    }

    if (params.hasHumansCochraneFilter) {
      if (/NOT\s*\(\s*\[mh\s+"Animals"\]\s+NOT\s+\[mh\s+"Humans"\]\s*\)/i.test(trimmed)) {
        checks.push({ code: 'cochrane_animal_filter_ok', severity: 'ok' });
      } else {
        checks.push({ code: 'cochrane_animal_filter_missing_warning', severity: 'warning' });
      }
    }

    if (params.hasDateRange) {
      checks.push({ code: 'cochrane_date_range_info', severity: 'info' });
    }
  }

  return {
    target: params.target,
    hasWarnings: checks.some((c) => c.severity === 'warning'),
    checks
  };
}
