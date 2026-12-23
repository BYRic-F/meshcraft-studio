import {
  type ConceptKind,
  isValidEnglishSearchTerm
} from '../../types/structuredQuery';
import { sanitizePicoConcept } from './shared';

/**
 * Rôles sémantiques universels d'un axe PICO/PECO pour le compilateur booléen PRISMA-S
 */
export type PicoAxisRole =
  | 'drug_inn_list'
  | 'iatrogenic_generic'
  | 'induced_syndrome'
  | 'clinical_condition'
  | 'passive_comparator'
  | 'demographic_unrestricted';

export interface NormalizedAtomicConcept {
  readonly conceptFr: string;
  readonly conceptEn: string;
  readonly broaderMeshRoot?: string;
  readonly kind?: ConceptKind;
  readonly lockedByUser?: boolean;
  readonly synonymsTiab: readonly string[];
}

export type NormalizedPicoConceptsMap = Partial<
  Record<'p' | 'i' | 'c' | 'o' | 'not', readonly NormalizedAtomicConcept[]>
>;

export interface AxisSemanticQualification {
  readonly axisRole: PicoAxisRole;
  readonly impliedSubheadings: readonly string[];
  readonly coreClinicalConcept: string;
  readonly englishCoreTerms: readonly string[];
  readonly atomicConcepts?: readonly NormalizedAtomicConcept[];
}

export interface PicoSemanticQualifications {
  readonly p?: AxisSemanticQualification;
  readonly i?: AxisSemanticQualification;
  readonly c?: AxisSemanticQualification;
  readonly o?: AxisSemanticQualification;
  readonly not?: AxisSemanticQualification;
  readonly recommendedActivePico?: {
    readonly p: boolean;
    readonly i: boolean;
    readonly c: boolean;
    readonly o: boolean;
    readonly not: boolean;
  };
}

export interface ClinicalPicoExtractionResult {
  approach?: 'pico' | 'peco';
  p: string;
  i: string;
  c: string;
  o: string;
  not: string;
  qualifications?: PicoSemanticQualifications;
  source?: 'openai' | 'rules';
  modelUsed?: string;
  confidence?: number;
  reasoning?: string;
}

const ALLOWED_NLM_SUBHEADINGS = new Set<string>([
  'chemically induced',
  'adverse effects',
  'poisoning',
  'toxicity',
  'drug therapy',
  'therapy',
  'diet therapy',
  'diagnosis',
  'diagnostic imaging',
  'prevention and control',
  'epidemiology',
  'mortality',
  'etiology',
  'complications',
  'surgery',
  'therapeutic use',
  'pharmacology',
  'administration and dosage'
]);

export const VALID_CONCEPT_KINDS: readonly ConceptKind[] = [
  'condition',
  'demographic',
  'drug_class',
  'drug_inn',
  'procedure',
  'outcome'
];

function isValidEnglishConceptLabel(term: string): boolean {
  const clean = term.trim();
  if (isValidEnglishSearchTerm(clean)) return true;
  // Autorise les intitulés NLM inversés contenant une unique virgule (ex. "Diabetes Mellitus, Type 2")
  if (/^[^,[\]"*]+,\s*[^,[\]"*]+$/.test(clean)) {
    return isValidEnglishSearchTerm(clean.replace(/,/g, ' ').replace(/\s+/g, ' ').trim());
  }
  return false;
}

const IATROGENIC_OUTCOME_CLAUSE_RE =
  /^(?:pharmacovigilance|iatrog[ée]n(?:ie|ique)s?|effets?\s+ind[ée]sirables?(?:\s+m[ée]dicamenteux)?|drug[\s-]+related\s+side\s+effects?(?:\s+and\s+adverse\s+reactions?)?|adverse\s+drug\s+reactions?|side\s+effects?)$/i;

/**
 * Purge les termes génériques d'iatrogénie / pharmacovigilance égarés dans l'Axe O (Outcome)
 * uniquement lorsqu'au moins un phénotype ou critère clinique cible coexiste dans O.
 * Préserve intégralement O lorsqu'il s'agit uniquement d'un critère de tolérance.
 */
export function stripIatrogenicTermsFromOutcome(rawOutcome: string): string {
  if (!rawOutcome) return '';
  const clauses = rawOutcome
    .split(/[,;]/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  if (clauses.length === 0) return '';

  const nonIatrogenic = clauses.filter((c) => !IATROGENIC_OUTCOME_CLAUSE_RE.test(c));
  if (nonIatrogenic.length === 0) {
    return clauses.join(', ').trim();
  }
  return nonIatrogenic.join(', ').trim();
}

const LEADING_NEGATIVE_COMPARATOR_RE =
  /^(?:(?:prise\s+en\s+charge|strat[ée]gie|traitement(?:\s+conservateur)?|approche|suivi|management|strategy|care|treatment|conservative\s+(?:management|care|treatment))\s+)?(?:pas\s+d(?:['’]|e\s+)|sans\s+|absence\s+d(?:['’]|e\s+)|aucun(?:e)?\s+|no\s+|without\s+|non[\s-]+(?:antibiotic|drug|pharmacolog\w*)\b)/i;

const EXPLICIT_ACTIVE_ALTERNATIVE_RE =
  /\b(?:vs\.?|versus|contre|plut[ôo]t\s+que|mais|but|instead\s+of|avec|with|plus)\b|[()]/i;

const PASSIVE_SINGLE_CLAUSE_RE =
  /^(?:placebo(?:\s+(?:alone|only|seul))?|aucun\s+traitement|sans\s+traitement(?:\s+actif)?|absence\s+de\s+traitement|pas\s+de\s+traitement|abstention(?:\s+(?:th[ée]rapeutique|hormonale|m[ée]dicamenteuse))?|groupe\s+(?:t[ée]moin|contr[ôo]le)|control\s+group|soins?\s+(?:habituels?|courants?|standards?|usuels?|ordinaires?|conventionnels?|de\s+routine)(?:\s+seuls?)?|soins?\s+de\s+support(?:\s+optimaux)?(?:\s+seuls?)?|prise\s+en\s+charge\s+(?:habituelle|standard|usuelle|courante|conventionnelle|conservatrice|symptomatique|expectative)(?:\s+seule)?|traitement\s+(?:habituel|standard|usuel|courant|conventionnel|conservateur|symptomatique)(?:\s+seul)?|suivi\s+(?:habituel|usuel|standard|courant)(?:\s+seul)?|surveillance\s+(?:simple|active|usuelle|habituelle)(?:\s+seule)?|observation(?:\s+(?:simple|clinique|seule))?|active\s+surveillance(?:\s+(?:alone|only))?|watchful\s+waiting(?:\s+(?:alone|only))?|conservative\s+(?:management|care|treatment|approach|strategy)(?:\s+(?:alone|only))?|expectant\s+management(?:\s+(?:alone|only))?|(?:best\s+)?supportive\s+care(?:\s+(?:alone|only))?|liste\s+d['’]attente|wait(?:ing)?\s*list(?:\s+control)?|sham(?:\s+(?:procedure|intervention|treatment|therapy|control))?|no\s+(?:treatment|intervention|therapy|active\s+treatment|comparator|control)|usual\s+(?:care|treatment|diet)(?:\s+(?:alone|only))?|standard(?:\s+of)?\s+care(?:\s+(?:alone|only))?|standard\s+(?:treatment|therapy)(?:\s+(?:alone|only))?|routine\s+care(?:\s+(?:alone|only))?|treatment\s+as\s+usual(?:\s+(?:alone|only))?|tau(?:\s+(?:alone|only))?|habitual\s+diet|normal\s+diet|usual\s+diet|r[ée]gime\s+habituel|alimentation\s+(?:habituelle|normale|usuelle)|apprentissage\s+traditionnel|traditional\s+learning|non[\s-]+expos[ée]s?|unexposed|absence\s+d['’](?:exposition|intervention|restriction|traitement)|sans\s+(?:exposition|intervention|restriction)|no\s+exposure)$/i;

function extractOuterParentheticalParts(
  clause: string
): { readonly base: string; readonly innerSegments: readonly string[] } | null {
  if (!clause.includes('(') && !clause.includes(')')) {
    return null;
  }
  let depth = 0;
  let base = '';
  let currentInner = '';
  const innerSegments: string[] = [];

  for (let i = 0; i < clause.length; i++) {
    const ch = clause[i];
    if (ch === '(') {
      if (depth === 0) {
        currentInner = '';
      } else {
        currentInner += ch;
      }
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth < 0) return null;
      if (depth === 0) {
        innerSegments.push(currentInner.trim());
      } else {
        currentInner += ch;
      }
    } else if (depth === 0) {
      base += ch;
    } else {
      currentInner += ch;
    }
  }

  if (depth !== 0 || innerSegments.length === 0) {
    return null;
  }
  return { base: base.replace(/\s+/g, ' ').trim(), innerSegments };
}

function splitTopLevelComparatorClauses(rawText: string): string[] {
  const clauses: string[] = [];
  let current = '';
  let depth = 0;

  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (ch === '(') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (depth === 0) {
      if (ch === ',' || ch === ';') {
        if (current.trim()) clauses.push(current.trim());
        current = '';
        continue;
      }
      const rest = rawText.slice(i);
      const sepMatch = /^\s+(?:ou|or)\s+/i.exec(rest);
      if (sepMatch && current.trim().length > 0) {
        clauses.push(current.trim());
        current = '';
        i += sepMatch[0].length - 1;
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) clauses.push(current.trim());
  return clauses;
}

function isSinglePassiveComparatorClause(clause: string): boolean {
  const cleanClause = clause.trim();
  if (!cleanClause) return false;

  const parenParts = extractOuterParentheticalParts(cleanClause);
  if (parenParts) {
    if (parenParts.innerSegments.some((seg) => !seg)) {
      return false;
    }
    const baseIsPassive =
      parenParts.base.length > 0 ? isSinglePassiveComparatorClause(parenParts.base) : true;
    return (
      baseIsPassive &&
      parenParts.innerSegments.every((inner) => isPassiveComparatorConcept(inner))
    );
  }

  if (PASSIVE_SINGLE_CLAUSE_RE.test(cleanClause)) {
    return true;
  }
  return (
    LEADING_NEGATIVE_COMPARATOR_RE.test(cleanClause) &&
    !EXPLICIT_ACTIVE_ALTERNATIVE_RE.test(cleanClause)
  );
}

/**
 * Détecte de façon déterministe si un texte correspond à un comparateur passif non discriminant :
 * retourne `true` uniquement si toutes les clauses séparées par `,` / `;` / `ou` / `or` (hors parenthèses)
 * ainsi que leurs éventuels segments entre parenthèses sont passifs.
 */
export function isPassiveComparatorConcept(rawText: string): boolean {
  const clean = (rawText || '').trim();
  if (!clean) return true;
  const clauses = splitTopLevelComparatorClauses(clean);
  if (clauses.length === 0) return true;
  return clauses.every(isSinglePassiveComparatorClause);
}

/**
 * Détecte de façon déterministe si un texte de Population correspond à une démographie générale
 * non restreinte à une pathologie spécifique
 */
export function isUnrestrictedDemographicConcept(rawText: string): boolean {
  const clean = (rawText || '').trim();
  if (!clean) return true;
  // Un contexte de soins primaires / médecine générale / ambulatoire est un vrai critère de cadrage clinique
  if (
    /\b(?:soins?\s+primaires?|m[ée]decine\s+g[ée]n[ée]rale|ambulatoires?|primary\s+care|general\s+practice|ambulatory|outpatients?)\b/i.test(
      clean
    )
  ) {
    return false;
  }
  return /^(?:adultes?(?:\s+(?:de\s+)?(?:18\s+ans\s+(?:et|ou)\s+plus|[≥>=]+\s*18\s+ans))?(?:\s+tout\s+pays)?|population\s+g[ée]n[ée]rale(?:\s+adulte)?|patients?(?:\s+adultes?)?(?:\s+expos[ée]s?|\s+trait[ée]s?)?|sujets?\s+adultes?|tout\s+[âa]ge|humains?)$/i.test(
    clean
  );
}

const POSTPOSED_DRUG_ADJECTIVE_FOLDED_RE = /\bmedicamenteu(?:x|se|ses)\b/;
const POSTPOSED_DRUG_ADJECTIVE_RAW_RE = /\bm[ée]dicamenteu(?:x|se|ses)\b/gi;
const NON_PATHOLOGICAL_PROCESS_HEAD_RE =
  /\b(?:traitements?|therapies?|prises?\s+en\s+charge|observances?|adhesions?|inobservances?|consommations?|prescriptions?|deprescriptions?|erreurs?|interactions?|reponses?|recours|escalades?|ajustements?|adaptations?|conciliations?|bilans?|revues?|optimisations?|couts?|depenses?|fardeaux?|charges?|besoins?|effets?\s+indesirables?|iatrogenies?|protocoles?|schemas?|strategies?|arsenaux?|arsenal|classes?|associations?|polymedications?|polypharmacies?|automedications?|mesusages?|surdosages?|sevrages?|resistances?|penuries?|ruptures?|echappements?|benefices?|risques?)\b/;

function foldFrenchAsciiForQualification(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Détecte l'adjectif postposé « médicamenteux / médicamenteuse(s) » sur une clause d'Outcome (`O`)
 * en excluant les noms têtes de processus, soins ou comportements non pathologiques
 * (traitement, observance, erreur, interaction, conciliation, coût, effet indésirable, iatrogénie…).
 */
export function hasPostposedDrugInducedAdjective(clause: string): boolean {
  const folded = foldFrenchAsciiForQualification(clause || '');
  if (!folded) return false;

  const match = POSTPOSED_DRUG_ADJECTIVE_FOLDED_RE.exec(folded);
  if (!match || match.index === 0) {
    return false;
  }

  const prefixBeforeAdjective = folded.slice(0, match.index).trim();
  if (!/[a-z]{2,}/.test(prefixBeforeAdjective)) {
    return false;
  }

  if (NON_PATHOLOGICAL_PROCESS_HEAD_RE.test(prefixBeforeAdjective)) {
    return false;
  }

  return true;
}

const CAUSAL_CHEMICALLY_INDUCED_EXPLICIT_RE =
  /\b(?:induit(?:e|s|es)?\s+chimiquement|chimiquement\s+induit(?:e|s|es)?|induit(?:e|s|es)?\s+par\s+(?:les?\s+|des?\s+|un[e]?\s+|certains?\s+)?(?:m[ée]dicaments?|substances?|traitements?)|d['’]origine\s+m[ée]dicamenteuse|secondaires?\s+(?:[àa]\s+la\s+prise\s+de\s+m[ée]dicaments?|aux\s+m[ée]dicaments?)|chemically[\s-]+induced|drug[\s-]+induced|medication[\s-]+induced|adverse\s+effect\s+of)\b/i;

const CAUSAL_CHEMICALLY_INDUCED_STRIP_RE = new RegExp(
  CAUSAL_CHEMICALLY_INDUCED_EXPLICIT_RE.source,
  'gi'
);

/**
 * Inférence morphosyntaxique déterministe de la qualification d'un axe PICO/PECO
 */
export function inferDeterministicAxisQualification(
  axisType: 'P' | 'I' | 'C' | 'O' | 'NOT',
  rawText: string
): AxisSemanticQualification {
  const baseText = axisType === 'O' ? stripIatrogenicTermsFromOutcome(rawText) : rawText;
  const clean = (baseText || '').trim();
  if (!clean) {
    return {
      axisRole: axisType === 'C' ? 'passive_comparator' : 'clinical_condition',
      impliedSubheadings: [],
      coreClinicalConcept: '',
      englishCoreTerms: []
    };
  }

  if (axisType === 'C' && isPassiveComparatorConcept(clean)) {
    return {
      axisRole: 'passive_comparator',
      impliedSubheadings: [],
      coreClinicalConcept: '',
      englishCoreTerms: []
    };
  }

  if (axisType === 'P' && isUnrestrictedDemographicConcept(clean)) {
    return {
      axisRole: 'demographic_unrestricted',
      impliedSubheadings: [],
      coreClinicalConcept: '',
      englishCoreTerms: []
    };
  }

  const isGenericIatrogenicAxis =
    axisType === 'I' &&
    (/\b(?:pharmacovigilance|iatrog[ée]n(?:ie|ique|es)?|effets?\s+ind[ée]sirables?\s+m[ée]dicamenteux|drug[\s-]+related\s+side\s+effects?|adverse\s+drug\s+reactions?)\b/i.test(clean) ||
      /^(?:les?\s+|des?\s+|tous\s+les\s+)?m[ée]dicaments?$/i.test(clean)) &&
    clean.split(/[,;]/).length <= 4;

  if (isGenericIatrogenicAxis) {
    return {
      axisRole: 'iatrogenic_generic',
      impliedSubheadings: ['adverse effects'],
      coreClinicalConcept: clean,
      englishCoreTerms: []
    };
  }

  const commaParts = clean
    .split(/[,;]|\s+(?:ou|or)\s+/i)
    .map(p => p.trim())
    .filter(Boolean);

  const looksLikeMoleculeToken = (token: string): boolean => {
    const t = token.replace(/^["']+|["']+$/g, '').trim();
    if (!t || /\s/.test(t)) {
      return /^(?:acide\s+[a-zàâäéèêëîïôöùûü]{4,20}|[a-z]{4,20}\s+acid)$/i.test(t);
    }
    return /^[a-zàâäéèêëîïôöùûü]{4,28}(?:statine?|pril|sartan|olol|dipine|prazole|flozine?|gliptine?|glutide|xaban|gatran|parine?|mab|nib|cilline?|mycine?|cycline?|floxacine?|conazole|navir|triptan|azepam|zolam|ca[ïi]ne|platine?|taxel|rubicine?|setron|lukast|terol|tropium|tidine|prof[èe]ne?|coxib|p[ée]ridol|p[ée]ridone|zapine|tiapine|formine?|grel|xostat|olone|asone|fibrate|vir|vudine|phylline|barbital|glitazone|clovir|conazol|mide|zide|nide)$/i.test(
      t
    );
  };

  if (
    axisType === 'I' &&
    commaParts.length >= 2 &&
    commaParts.every(looksLikeMoleculeToken)
  ) {
    return {
      axisRole: 'drug_inn_list',
      impliedSubheadings: [],
      coreClinicalConcept: clean,
      englishCoreTerms: commaParts.filter((part) => isValidEnglishSearchTerm(part))
    };
  }

  const causalChemicallyInducedPattern =
    axisType === 'O' && CAUSAL_CHEMICALLY_INDUCED_EXPLICIT_RE.test(clean);

  const outcomeClauses =
    axisType === 'O'
      ? clean
          .split(/[,;]/)
          .map((c) => c.trim())
          .filter(Boolean)
      : [];
  const hasGuardedDrugInducedAdjective =
    axisType === 'O' &&
    !causalChemicallyInducedPattern &&
    outcomeClauses.some((clause) => hasPostposedDrugInducedAdjective(clause));

  if (causalChemicallyInducedPattern || hasGuardedDrugInducedAdjective) {
    const clauses = outcomeClauses.filter(
      (c) =>
        !/^(?:effets?\s+ind[ée]sirables?(?:\s+m[ée]dicamenteux)?|pharmacovigilance|iatrog[ée]nie)$/i.test(
          c
        )
    );

    const strippedClauses = (clauses.length > 0 ? clauses : [clean])
      .map((c) => {
        if (CAUSAL_CHEMICALLY_INDUCED_EXPLICIT_RE.test(c)) {
          return c
            .replace(CAUSAL_CHEMICALLY_INDUCED_STRIP_RE, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        }
        if (hasPostposedDrugInducedAdjective(c)) {
          return c
            .replace(POSTPOSED_DRUG_ADJECTIVE_RAW_RE, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        }
        return c;
      })
      .filter(Boolean);

    const coreConcept = strippedClauses.join(', ') || clean;

    return {
      axisRole: 'induced_syndrome',
      impliedSubheadings: ['chemically induced'],
      coreClinicalConcept: coreConcept,
      englishCoreTerms: []
    };
  }

  return {
    axisRole: 'clinical_condition',
    impliedSubheadings: [],
    coreClinicalConcept: clean,
    englishCoreTerms: []
  };
}

export function sanitizeAxisQualification(
  rawQual: unknown,
  axisType: 'P' | 'I' | 'C' | 'O' | 'NOT',
  fallbackConceptText: string
): AxisSemanticQualification {
  const deterministic = inferDeterministicAxisQualification(axisType, fallbackConceptText);
  if (!rawQual || typeof rawQual !== 'object') {
    return deterministic;
  }

  const candidate = rawQual as Record<string, unknown>;
  const validRoles: readonly PicoAxisRole[] = [
    'drug_inn_list',
    'iatrogenic_generic',
    'induced_syndrome',
    'clinical_condition',
    'passive_comparator',
    'demographic_unrestricted'
  ];

  const rawRole = String(candidate.axisRole || '').trim() as PicoAxisRole;
  const axisRole: PicoAxisRole =
    deterministic.axisRole === 'passive_comparator' ||
    deterministic.axisRole === 'demographic_unrestricted'
      ? deterministic.axisRole
      : rawRole === 'passive_comparator' || rawRole === 'demographic_unrestricted'
        ? deterministic.axisRole
        : validRoles.includes(rawRole)
          ? rawRole
          : deterministic.axisRole;

  if (axisRole === 'passive_comparator' || axisRole === 'demographic_unrestricted') {
    return {
      axisRole,
      impliedSubheadings: [],
      coreClinicalConcept: '',
      englishCoreTerms: []
    };
  }

  const rawSubheadings = Array.isArray(candidate.impliedSubheadings)
    ? candidate.impliedSubheadings
        .map((s) =>
          String(s || '')
            .toLowerCase()
            .replace(/\s*&\s*/g, ' and ')
            .replace(/\s+/g, ' ')
            .trim()
        )
        .filter((s) => ALLOWED_NLM_SUBHEADINGS.has(s))
    : [];

  const impliedSubheadings = Array.from(
    new Set([...rawSubheadings, ...deterministic.impliedSubheadings])
  );

  const rawCore =
    typeof candidate.coreClinicalConcept === 'string' &&
    candidate.coreClinicalConcept.trim().length > 1
      ? sanitizePicoConcept(candidate.coreClinicalConcept.replace(/\([^)]*\)/g, ' ').trim())
      : deterministic.coreClinicalConcept;

  const coreClinicalConcept =
    axisType === 'O'
      ? stripIatrogenicTermsFromOutcome(rawCore)
      : axisRole === 'iatrogenic_generic' && /^(?:les?\s+|des?\s+|tous\s+les\s+)?m[ée]dicaments?$/i.test(rawCore)
        ? deterministic.coreClinicalConcept
        : rawCore;

  const outcomeGenericIatrogenicRe =
    /\b(?:pharmacovigilance|iatrogen|adverse\s+drug\s+reactions?|side\s+effects?|adverse\s+reactions?)\b/i;

  const rawAtomics = sanitizeAtomicConceptList(candidate.atomicConcepts);
  const hasNonIatrogenicAtomic = rawAtomics.some(
    (c) => !outcomeGenericIatrogenicRe.test(c.conceptEn)
  );
  const atomicConcepts = rawAtomics.filter(
    (c) =>
      !(
        axisType === 'O' &&
        hasNonIatrogenicAtomic &&
        outcomeGenericIatrogenicRe.test(c.conceptEn)
      ) &&
      !(
        axisType === 'I' &&
        /^(?:pharmaceutical\s+preparations?|surgical\s+instruments?|drugs?)$/i.test(c.conceptEn)
      )
  );

  const validCandidateTerms = Array.isArray(candidate.englishCoreTerms)
    ? candidate.englishCoreTerms
        .map((t) => String(t || '').trim())
        .filter((t) => t.length > 1 && isValidEnglishConceptLabel(t))
    : [];
  const hasNonIatrogenicEnglish = validCandidateTerms.some(
    (t) => !outcomeGenericIatrogenicRe.test(t)
  );
  const filteredEnglishTerms = validCandidateTerms.filter(
    (t) =>
      !(
        axisType === 'O' &&
        hasNonIatrogenicEnglish &&
        outcomeGenericIatrogenicRe.test(t)
      ) &&
      !(
        axisType === 'I' &&
        /^(?:pharmaceutical\s+preparations?|surgical\s+instruments?|drugs?)$/i.test(t)
      )
  );

  const englishCoreTerms =
    filteredEnglishTerms.length > 0
      ? filteredEnglishTerms
      : atomicConcepts.length > 0
        ? atomicConcepts.map((c) => c.conceptEn)
        : deterministic.englishCoreTerms;

  return {
    axisRole,
    impliedSubheadings,
    coreClinicalConcept: coreClinicalConcept || fallbackConceptText,
    englishCoreTerms,
    ...(atomicConcepts.length > 0 ? { atomicConcepts } : {})
  };
}

export function sanitizeAtomicConceptList(raw: unknown): NormalizedAtomicConcept[] {
  if (!Array.isArray(raw)) return [];
  const results: NormalizedAtomicConcept[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const conceptEn = String(obj.conceptEn || '')
      .replace(/\[[^\]]+\]/g, '')
      .replace(/["“”«»]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const conceptFr = String(obj.conceptFr || '')
      .replace(/\[[^\]]+\]/g, '')
      .replace(/["“”«»]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const broaderMeshRoot = String(obj.broaderMeshRoot || '')
      .replace(/\[[^\]]+\]/g, '')
      .replace(/["“”«»*]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!conceptEn || conceptEn.length < 2 || !isValidEnglishConceptLabel(conceptEn)) continue;

    const dedupKey = conceptEn.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const rawKind = typeof obj.kind === 'string' ? obj.kind.trim() : '';
    const kind: ConceptKind | undefined = VALID_CONCEPT_KINDS.includes(rawKind as ConceptKind)
      ? (rawKind as ConceptKind)
      : undefined;
    const lockedByUser = kind === 'drug_inn' ? true : undefined;

    const rawSyns = Array.isArray(obj.synonymsTiab) ? obj.synonymsTiab : [];
    const synonymsTiab = Array.from(
      new Set(
        rawSyns
          .map((s) =>
            String(s || '')
              .replace(/\[[^\]]+\]/g, '')
              .replace(/["“”«»*]/g, '')
              .replace(/\s+/g, ' ')
              .trim()
          )
          .filter((s) => s.length >= 2 && isValidEnglishSearchTerm(s))
      )
    ).slice(0, 6);

    const hasDistinctBroaderRoot =
      broaderMeshRoot.length >= 2 &&
      isValidEnglishConceptLabel(broaderMeshRoot) &&
      broaderMeshRoot.toLowerCase() !== conceptEn.toLowerCase();

    results.push({
      conceptFr: conceptFr || conceptEn,
      conceptEn,
      ...(hasDistinctBroaderRoot ? { broaderMeshRoot } : {}),
      ...(kind ? { kind } : {}),
      ...(lockedByUser ? { lockedByUser } : {}),
      synonymsTiab
    });
  }

  return results;
}

/**
 * Normalise directement chaque axe PICO/PECO actif en concepts biomédicaux atomiques
 */
