/**
 * Contrats de données structurées par groupes de concepts atomiques (PICO/PECO)
 * et garde-fou linguistique anglais pour l'émission PubMed / Embase / CENTRAL.
 */

export type ConceptKind =
  | 'condition'
  | 'demographic'
  | 'drug_class'
  | 'drug_inn'
  | 'procedure'
  | 'outcome';

export type PharmaExpansionScope = 'FR_BDPM' | 'INTL_ATC_MESH';

export interface InnExpansionMeta {
  readonly meshUi: string;
  readonly scope: PharmaExpansionScope;
  readonly generatedAt: string;
  readonly internationalTerms?: readonly string[];
  readonly customTerms?: readonly string[];
}

export interface ConceptGroup {
  readonly id: string;
  readonly labelFr: string;
  readonly conceptEn: string;
  readonly broaderMeshRoot?: string;
  readonly kind: ConceptKind;
  readonly meshDescriptors: string[];
  readonly scrTerms: string[];
  readonly freeTermsEn: string[];
  readonly expandedInnTerms?: readonly string[];
  readonly innExpansionMeta?: InnExpansionMeta;
  readonly resolutionState: 'mesh' | 'supplementary_concept' | 'free_text';
  readonly lockedByUser?: boolean;
  readonly excludedByCochraneDefault?: boolean;
}

export interface StructuredAxis {
  readonly picoType: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly active: boolean;
  readonly interGroupOperator: 'AND' | 'OR';
  readonly groups: ConceptGroup[];
}

export interface CompiledAxisInventory {
  readonly axis: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly meshTermsEmitted: readonly string[];
  readonly scrTermsEmitted: readonly string[];
  readonly twTermsEmitted: readonly string[];
  readonly truncationsEmitted: readonly string[];
  readonly tiabTermsEmitted: readonly string[];
}

export type QueryPatchOp =
  | {
      op: 'add_group';
      axis: 'P' | 'I' | 'C' | 'O' | 'NOT';
      labelFr: string;
      conceptEn: string;
      broaderMeshRoot: string | null;
      kind: ConceptKind;
      freeTermsEn: string[];
    }
  | {
      op: 'add_synonyms';
      groupId: string;
      freeTermsEn: string[];
    }
  | {
      op: 'remove_synonyms';
      groupId: string;
      freeTermsEn: string[];
    }
  | {
      op: 'update_broader_root';
      groupId: string;
      broaderMeshRoot: string;
    }
  | {
      op: 'set_axis_operator';
      axis: 'P' | 'I' | 'C' | 'O' | 'NOT';
      operator: 'AND' | 'OR';
    }
  | {
      op: 'remove_group';
      groupId: string;
      reason: string;
    }
  | {
      op: 'deactivate_axis';
      axis: 'C' | 'O';
      reason: string;
    };

export interface QueryPatchProposal {
  rationaleFr: string;
  operations: QueryPatchOp[];
}

export interface PatchApplicationResult {
  nextAxes: StructuredAxis[];
  appliedOps: QueryPatchOp[];
  rejectedOps: Array<{ op: QueryPatchOp; reason: string }>;
  dirtyGroupIds: string[];
}

const FRENCH_DIACRITICS_RE = /[àâäæçéèêëîïôöœùûüÿ]/i;
const PRINTABLE_ASCII_RE = /^[\x20-\x7E]+$/;
const FORBIDDEN_SEARCH_SYNTAX_CHARS_RE = /[,[\]"*]/;

/** Mots-outils français univoques (rejetés uniquement lorsqu'ils apparaissent en minuscules). */
const FRENCH_UNAMBIGUOUS_FUNCTION_WORDS = new Set<string>([
  'chez',
  'pour',
  'dans',
  'avec',
  'sans',
  'sous',
  'entre',
  'aux',
  'une',
]);

/** Mots-outils courts ambigus : peuvent être des acronymes NLM en majuscules (DES, LES, LA, AU, ET-1, PAR-1, SUR-1). */
const FRENCH_AMBIGUOUS_FUNCTION_WORDS = new Set<string>([
  'de',
  'du',
  'des',
  'le',
  'la',
  'les',
  'et',
  'par',
  'sur',
  'au',
  'ou',
  'un',
]);

/** Morphologie dérivationnelle purement française (sans aucun nom de pathologie ni DCI en dur). */
const FRENCH_MORPHOLOGY_SUFFIX_RE =
  /^[a-z]{4,}(?:teurs?|trices?|ulaire|ulaires|iaque|iaques|mique|miques|gique|giques|tique|tiques|nique|niques|rique|riques|sique|siques|vique|viques|ienne|iennes)$/i;

const ENGLISH_FRENCH_SUFFIX_EXCEPTIONS = new Set<string>([
  'technique',
  'techniques',
  'oblique',
  'unique',
  'critique',
  'critiques',
  'boutique',
  'physique',
  'antique',
  'mystique',
  'amateur',
  'amateurs',
]);

/** Locutions médicales latines et éponymes reconnus en terminologie anglophone (NLM / PubMed). */
const PROTECTED_MEDICAL_LOAN_PHRASES_RE =
  /\b(?:torsades\s+de\s+pointes|de\s+novo|de\s+quervain|de\s+lange|de\s+bakey|du\s+bois|le\s+fort|la\s+peyronie|en\s+bloc|in\s+situ|per\s+os|ex\s+vivo|in\s+vivo|in\s+vitro|et\s+al)\b/gi;

/** Motifs syntaxiques prépositionnels français en minuscules (sensibles à la casse). */
const FRENCH_LOWERCASE_SYNTACTIC_PATTERN_RE =
  /(?:^|\s)(?:de\s+(?:la|l'|type|poids)|du\s+[a-z]{3,}|des\s+[a-z]{3,}|par\s+(?:le|la|les|des|un|une)|sur\s+(?:le|la|les|des)|ou\s+(?:de|du|des|le|la|les|un|une)|et\s+(?:de|du|des|le|la|les|un|une))\b/;

/**
 * Valide qu'un terme libre candidat (`[tiab]` / `[tw]` / `[nm]`) est une expression
 * anglaise syntaxiquement saine, dépourvue de ponctuation booléenne illégale,
 * de diacritiques ou de structures grammaticales / morphologiques françaises.
 */
export function isValidEnglishSearchTerm(term: string): boolean {
  const trimmed = term.trim();
  if (trimmed.length < 2) {
    return false;
  }
  if (FORBIDDEN_SEARCH_SYNTAX_CHARS_RE.test(trimmed)) {
    return false;
  }
  if (FRENCH_DIACRITICS_RE.test(trimmed)) {
    return false;
  }
  if (!PRINTABLE_ASCII_RE.test(trimmed)) {
    return false;
  }

  const residual = trimmed
    .replace(PROTECTED_MEDICAL_LOAN_PHRASES_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!residual) {
    return true;
  }

  const rawTokens = residual.split(/[\s/]+/).filter(Boolean);
  if (rawTokens.length === 0) {
    return false;
  }

  let lowercaseAmbiguousCount = 0;
  for (const rawTok of rawTokens) {
    const cleanRaw = rawTok.replace(/^['’(]+|['’)]+$/g, '');
    if (!cleanRaw) continue;
    const lower = cleanRaw.toLowerCase();
    const isLowercaseInSource = cleanRaw === lower;

    if (isLowercaseInSource && FRENCH_UNAMBIGUOUS_FUNCTION_WORDS.has(lower)) {
      return false;
    }

    if (
      /^[a-z]+$/.test(lower) &&
      FRENCH_MORPHOLOGY_SUFFIX_RE.test(lower) &&
      !ENGLISH_FRENCH_SUFFIX_EXCEPTIONS.has(lower)
    ) {
      return false;
    }

    if (isLowercaseInSource && FRENCH_AMBIGUOUS_FUNCTION_WORDS.has(lower)) {
      lowercaseAmbiguousCount += 1;
    }
  }

  if (rawTokens.length >= 2) {
    if (FRENCH_LOWERCASE_SYNTACTIC_PATTERN_RE.test(residual)) {
      return false;
    }
    if (lowercaseAmbiguousCount >= 2) {
      return false;
    }
  }

  return true;
}
