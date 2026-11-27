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

export interface ConceptGroup {
  readonly id: string;
  readonly labelFr: string;
  readonly conceptEn: string;
  readonly broaderMeshRoot?: string;
  readonly kind: ConceptKind;
  readonly meshDescriptors: string[];
  readonly scrTerms: string[];
  readonly freeTermsEn: string[];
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

const FRENCH_FUNCTION_AND_MORPHOLOGY_WORDS = new Set<string>([
  'de',
  'du',
  'des',
  'le',
  'la',
  'les',
  'un',
  'une',
  'au',
  'aux',
  'chez',
  'pour',
  'dans',
  'avec',
  'sans',
  'sur',
  'sous',
  'entre',
  'par',
  'ou',
  'et',
  'inhibiteur',
  'inhibiteurs',
  'medicament',
  'medicaments',
  'medicamenteux',
  'medicamenteuse',
  'traitement',
  'traitements',
  'maladie',
  'maladies',
  'insuffisance',
  'cardiaque',
  'renale',
  'chronique',
  'aigue',
  'diabete',
  'adulte',
  'adultes',
  'auriculaire',
  'ischemique',
  'hemorragie',
  'hemorragies',
  'majeure',
  'majeures',
  'mortalite',
  'hospitalisation',
  'survenue',
  'comparaison',
  'oraux',
  'antivitamine',
  'antivitamines',
  'warfarine',
  'empagliflozine',
  'dapagliflozine',
  'parkinsonisme',
  'obesite',
  'surpoids',
  'jeune',
  'avc',
]);

/**
 * Valide qu'un terme libre candidat (`[tiab]` / `[tw]` / `[nm]`) est une expression
 * anglaise syntaxiquement saine, dépourvue de ponctuation booléenne illégale,
 * de diacritiques ou de mots-outils / formes morphologiques françaises.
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

  const tokens = trimmed
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  if (tokens.length === 0) {
    return false;
  }

  for (const token of tokens) {
    if (FRENCH_FUNCTION_AND_MORPHOLOGY_WORDS.has(token)) {
      return false;
    }
  }

  return true;
}
