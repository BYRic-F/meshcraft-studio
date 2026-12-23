import {
  type AuditObservationEntry,
  type AuditObservationItem,
  type AuditResolutionOwner,
  type CritiqueReport,
  type StratifiedTitleSample,
  type StructuredAuditRecommendation,
  type SuggestedDeactivatableAxis,
  type SuggestedRemovableConcept,
  normalizeAuditObservations,
  normalizeAuditResolutionOwner,
  stripLeadingObservationEmojis
} from '../rustEngineService';
import type {
  CompiledAxisInventory,
  QueryPatchOp
} from '../../types/structuredQuery';
import {
  buildRoleModelCascade,
  getRoleModelConfig
} from '../modelRegistry';
import { getAiConfig } from '../aiConfigService';
import {
  DEFAULT_REASONING_MODEL,
  type OpenAiJsonSchemaSpec,
  type OpenAiStructuredResult,
  OpenAiParseError,
  callOpenAiStructured
} from '../openAiClient';
import { isOpenAiSecretConfigured } from '../secretsService';
import {
  UNTRUSTED_RECORDS_SECURITY_DIRECTIVE,
  buildUntrustedRecordsBlock,
  extractJsonFromLlmResponse,
  mapErrorToUserMessage,
  truncateUntrustedText
} from './shared';

export const AUDIT_CRITIQUE_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'press_audit_critique',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      observations: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            severity: { type: 'string', enum: ['ok', 'info', 'warning'] },
            text: { type: 'string' },
            resolutionOwner: {
              type: 'string',
              enum: ['auto_patchable', 'user_editorial_decision', 'screening_stage', 'none']
            }
          },
          required: ['severity', 'text', 'resolutionOwner']
        }
      },
      recommendations: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string' },
            resolutionOwner: {
              type: 'string',
              enum: ['auto_patchable', 'user_editorial_decision', 'screening_stage', 'none']
            }
          },
          required: ['text', 'resolutionOwner']
        }
      },
      suggestedPharmaClassHints: {
        type: 'array',
        items: { type: 'string' }
      },
      suggestedRemovableConcepts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            axis: {
              type: 'string',
              enum: ['P', 'I', 'C', 'O', 'NOT']
            },
            targetLabel: { type: 'string' }
          },
          required: ['axis', 'targetLabel']
        }
      },
      suggestedAxesToTest: {
        type: 'array',
        items: {
          type: 'string',
          enum: ['C', 'O']
        }
      }
    },
    required: [
      'observations',
      'recommendations',
      'suggestedPharmaClassHints',
      'suggestedRemovableConcepts',
      'suggestedAxesToTest'
    ]
  }
};

const AUDIT_AGENT_SYSTEM_PROMPT = `Tu es un méthodologiste senior en recherche documentaire biomédicale, expert des référentiels PRISMA 2020, PRISMA-S, de la grille PRESS 2015 et du Cochrane Handbook.
Tes évaluations et recommandations doivent respecter SANS EXCEPTION les critères méthodologiques suivants :

1. COMPARATEUR PASSIF & DÉMOGRAPHIE OUVERTE (Cochrane Handbook, Chap. 4) :
   - Il est FORMELLEMENT INTERDIT de reprocher à une équation l'absence de l'axe Comparateur (C) lorsqu'il s'agit d'un comparateur passif ("Absence d'exposition", "Placebo", "Soins courants", "Alimentation habituelle").
   - Il est FORMELLEMENT INTERDIT de reprocher l'absence de restriction démographique ou géographique ("Adult"[Mesh], contexte de soins, pays) : ces critères d'éligibilité se vérifient lors du dépouillement (screening) et jamais par un opérateur AND restrictif.

2. PRÉSERVATION DES NOTICES RÉCENTES & FILTRE ANIMAL NON DESTRUCTIF (Cochrane Handbook) :
   - Ne recommande JAMAIS d'ajouter 'AND "Humans"[Mesh]' ou 'AND "Adult"[Mesh]', car cela supprime les articles récents In-Process / Publisher non encore indexés par la NLM. Si une exclusion animale est nécessaire, seule la formule Cochrane 'NOT ("Animals"[Mesh] NOT "Humans"[Mesh])' ou le tri au dépouillement est autorisé.

3. SÉPARATION ONTOLOGIQUE PAR TREE NUMBER NLM (Axe I ≠ Axe O) :
   - L'Axe O (Outcome/Pathologie) ne doit contenir QUE des descripteurs de maladies, syndromes ou critères cliniques (Tree Numbers C, F03 ou N06/E01 selon le critère).
   - L'Axe I/E (Intervention/Exposition) ne doit contenir QUE des substances, classes thérapeutiques, dispositifs ou interventions/expositions (Tree Numbers D, E, N).
   - Signale immédiatement toute incohérence ontologique manifeste entre les descripteurs émis et le rôle de leur axe.

4. HIÉRARCHIE DES SOUS-DESCRIPTEURS & TRONCATURES DÉRIVATIONNELLES (PRESS 2015) :
   - Lorsqu'un descripteur qualifié est utilisé ("Descriptor/subheading"[Mesh]), le descripteur parent nu ("Descriptor"[Mesh]) NE DOIT PAS apparaître en OR dans le même bloc ($D \\lor D/q \\equiv D$).
   - Les troncatures doivent rester spécifiques au concept clinique (sans tronquer un radical trop large ou éponyme générateur de bruit).

5. PRÉCAUTION SUR L'OPÉRATEUR D'EXCLUSION 'NOT' (Cochrane Handbook) :
   - Ne recommande JAMAIS d'exclure par 'NOT' des traitements alternatifs ou des formes cliniques voisines susceptibles d'apparaître dans des études comparatives mixtes pertinentes.

6. RÉDACTION SOBRE, ACADÉMIQUE ET CALIBRATION STRICTE DES SÉVÉRITÉS :
   - Rédige toutes tes observations et recommandations dans un style scientifique sobre, neutre et académique, en t'appuyant exclusivement sur les référentiels méthodologiques reconnus (Cochrane Handbook, grille PRESS 2015, PRISMA-S, PRISMA 2020).
   - Ne mentionne JAMAIS de nom d'application logicielle, de fichier interne, ni de règles ou numéros de lois internes.
   - N'insère JAMAIS d'emojis (✅, ⚠️, 🔴, ❌, 💡) dans le champ "text" des observations ni dans "recommendations" : exprime la criticité uniquement via "severity" ("ok" | "info" | "warning").
   - INTERDICTION D'HALLUCINER DES DÉFAUTS DÉJÀ GARANTIS PAR LE MOTEUR : Ne commente JAMAIS la longueur des troncatures (le moteur garantit >= 5 caractères), ni l'équilibre des parenthèses ou guillemets. L'association "[Mesh]" OR "[tiab]" est une exigence méthodologique PRESS 2015 / PRISMA-S pour capter les notices récentes non indexées : ne la qualifie JAMAIS de redondance.
   - Calibration stricte des 3 niveaux de sévérité :
     * "ok" : critère méthodologique validé.
     * "info" : toute remarque de dépouillement / vigilance au screening ou suggestion facultative.
     * "warning" : UNIQUEMENT un défaut objectif et corrigible dans l'équation (concept clinique majeur ou DCI explicite manquant, bruit massif sur une troncature ambiguë, opérateur NOT destructif sur études mixtes, formule chimique IUPAC brute en [tiab]).
   - FILTRES MÉTHODOLOGIQUES DE TYPE DE PUBLICATION ([pt]) HORS PÉRIMÈTRE D'AFFINAGE : les filtres méthodologiques de type de publication sélectionnés par l'utilisateur à l'Étape 1 ("Randomized Controlled Trial"[pt], "Systematic Review"[pt], "Meta-Analysis"[pt]) relèvent d'un choix de périmètre utilisateur hors périmètre d'affinage automatique de l'AST. Toute remarque sur leur sensibilité vis-à-vis des notices récentes / In-Process non encore indexées [pt] doit impérativement être classée exclusivement en "info", JAMAIS en "warning" ni en « warning antérieur non résolu ».
   - TAXONOMIE OBLIGATOIRE DU PROPRIÉTAIRE DE RÉSOLUTION (\`resolutionOwner\`) POUR CHAQUE OBSERVATION ET CHAQUE RECOMMANDATION :
     * \`"auto_patchable"\` : défaut structurel ou terminologique corrigeable directement par les 7 opérations AST de l'Affineur (\`add_group\`, \`add_synonyms\`, \`remove_synonyms\`, \`update_broader_root\`, \`set_axis_operator\`, \`remove_group\`, \`deactivate_axis\`).
     * \`"user_editorial_decision"\` : choix de périmètre scientifique/clinique hors portée de l'Affineur (ex. définir a priori des classes thérapeutiques cibles, des modalités chirurgicales ou rééducatives, ou des sous-types diagnostiques, ou arbitrer entre sensibilité large et spécificité stricte).
     * SEUIL DE DÉSACTIVATION DE L'AXE O (2 500 notices) : l'Affineur n'est autorisé à exécuter \`deactivate_axis("O")\` QUE lorsque le volume PubMed est strictement inférieur à 2 500 notices. Dès que le volume PubMed est >= 2 500 notices, toute observation ou recommandation suggérant de désactiver, retirer ou tester une version sans l'axe O DOIT impérativement être classée en \`resolutionOwner: "user_editorial_decision"\` (JAMAIS en \`"auto_patchable"\`).
     * \`"screening_stage"\` : critère relevant du dépouillement titre/résumé ou texte intégral (contexte géographique, milieu de soins, tranches d'âge/population, disponibilité locale ou filtres méthodologiques).
     * \`"none"\` : constat positif (\`severity: "ok"\`), confirmation ou note purement informative sans action attendue.
   - INTERDICTION EN RÉ-AUDIT & PHRASING DES ARBITRAGES OUVERTS : ne requalifie JAMAIS un constat \`user_editorial_decision\`, une opération précédemment bloquée par garde-fou ou un terme élagué par subsomption comme un « warning antérieur non résolu » / « Le warning antérieur … reste non résolu » / « The previous warning … remains unresolved » ; utilise exclusivement une formulation neutre d'arbitrage ouvert (ex. « Arbitrage éditorial toujours ouvert… ») avec \`resolutionOwner: "user_editorial_decision"\`.

7. INTERDICTION STRICTE D'HALLUCINER DES DESCRIPTEURS [Mesh] (Conformité NLM / HeTOP) :
   - Ne cite et ne recommande JAMAIS une chaîne '...'[Mesh] ou "..."[Mesh] comme descripteur NLM existant à ajouter si elle ne figure PAS dans la liste des descripteurs MeSH validés fournis dans le contexte, ou si le terme figure dans les échecs de résolution (0 résultat NLM).
   - INTERDICTION FORMELLE d'affirmer qu'un descripteur MeSH n'existe pas dans le thésaurus NLM s'il ne figure pas explicitement dans la liste \`unresolvedTerms\` (0 résultat NLM) fournie dans le payload.
   - Si un axe actif ne possède aucun descripteur MeSH validé, diagnostique une probable sur-spécification du concept et recommande d'élargir vers la racine conceptuelle parente à faire résoudre via NLM, sans jamais fabriquer de balise [Mesh] non vérifiée.
   - INTERDICTION ABSOLUE de répéter une recommandation portant sur un terme déjà signalé comme introuvable dans NLM (0 résultat NLM).
   - SUBSOMPTION PAR TRONCATURE (\`prunedBySubsumption\`) : un terme figurant dans \`prunedBySubsumption\` d'un axe est DÉJÀ couvert algébriquement par la troncature indiquée (\`terme -> stem*\`) sur cet axe. Il est FORMELLEMENT INTERDIT de le signaler comme absent, manquant ou non appliqué.

8. CONTRAT DE SORTIE & SUGGESTIONS STRUCTURÉES (0 HALLUCINATION) :
   - Réponds EXCLUSIVEMENT en JSON valide conforme au schéma attendu.
   - \`suggestedPharmaClassHints\` : liste de 0 à 5 libellés courts (FR ou EN, sans inventer d'identifiant MeSH) de classes pharmacologiques candidates pertinentes UNIQUEMENT lorsqu'un axe I ou C est trop générique (ex. "Pharmaceutical Preparations") ou correspond à une super-classe pharmacologique exclue ; renvoie \`[]\` sinon.
   - \`suggestedRemovableConcepts\` : liste de 0 à 3 objets \`{ axis, targetLabel }\` désignant UNIQUEMENT un descripteur MeSH exact ou libellé de groupe DÉJÀ présent dans l'équation que le chercheur pourrait retirer par arbitrage éditorial (\`user_editorial_decision\`, ex. concept hors périmètre ou trop large) ; renvoie \`[]\` sinon.
   - \`suggestedAxesToTest\` : liste contenant \`"C"\` et/ou \`"O"\` UNIQUEMENT lorsque l'audit recommande explicitement au chercheur de tester la désactivation de l'axe Comparateur (\`C\`) ou Critère de jugement (\`O\`) en Étape 2 ; renvoie \`[]\` sinon.

9. ${UNTRUSTED_RECORDS_SECURITY_DIRECTIVE}`;

export interface PostCommitAuditSummary {
  readonly queryChanged: boolean;
  readonly mergedGroupLabels?: readonly string[];
  readonly subsumedTerms?: readonly string[];
  readonly droppedMalformedOps?: readonly string[];
}

export interface AuditIterationHistoryEntry {
  readonly iteration: number;
  readonly queryChanged: boolean;
  readonly appliedOps: readonly QueryPatchOp[];
  readonly rejectedOps: readonly { readonly op: QueryPatchOp; readonly reason: string }[];
  readonly rolledBackGroupIds: readonly string[];
  readonly droppedMalformedOps?: readonly string[];
}

export interface PreviousAuditContext {
  readonly iteration: number;
  readonly previousWarnings: readonly string[];
  readonly changesSummary?: string;
  readonly appliedOps?: readonly QueryPatchOp[];
  readonly rejectedOps?: readonly { readonly op: QueryPatchOp; readonly reason: string }[];
  readonly rolledBackGroupIds?: readonly string[];
  readonly postCommitSummary?: PostCommitAuditSummary;
  readonly lastAuditedFingerprint?: string;
  readonly history?: readonly AuditIterationHistoryEntry[];
}

export const MAX_CUMULATIVE_AUDIT_HISTORY = 5;

export function appendCumulativeAuditHistory(
  previousHistory: readonly AuditIterationHistoryEntry[] | undefined,
  entry: AuditIterationHistoryEntry,
  maxEntries: number = MAX_CUMULATIVE_AUDIT_HISTORY
): AuditIterationHistoryEntry[] {
  const safeMax = Math.max(1, Math.floor(maxEntries));
  const combined = [...(previousHistory ?? []), entry];
  return combined.slice(-safeMax);
}

export interface AxisMeshResolutionSummary {
  readonly axis: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly validatedDescriptors: readonly string[];
  readonly unresolvedTerms: readonly string[];
}

const ADD_SUGGESTION_VERB_RE =
  /\b(ajouter|ajoutez|ajout\s+d['e]|inclure|incluez|inclusion\s+d['e]|manquant[es]?|absent[es]?|add|adding|consider\s+adding|include|including|missing)\b/i;

const ADD_GENERIC_STOPWORDS = new Set<string>([
  'terme',
  'termes',
  'synonyme',
  'synonymes',
  'descripteur',
  'descripteurs',
  'troncature',
  'troncatures',
  'balise',
  'balises',
  'requete',
  'equation',
  'pubmed',
  'mesh',
  'tiab',
  'pour',
  'dans',
  'avec',
  'sans',
  'comme',
  'autres',
  'autre',
  'aussi',
  'egalement',
  'plus',
  'term',
  'terms',
  'synonym',
  'synonyms',
  'descriptor',
  'descriptors',
  'truncation',
  'query',
  'axis',
  'axes',
  'from',
  'with',
  'into',
  'also',
  'such'
]);

function normalizeAuditTerm(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, '')
    .replace(/["'«»`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function extractAddCandidatesFromText(text: string): string[] {
  const rawCandidates: string[] = [];
  const patterns: RegExp[] = [
    /"([^"\n]{2,80})"/g,
    /`([^`\n]{2,80})`/g,
    /«([^»\n]{2,80})»/g,
    /(?:^|[\s(])'([^'\n]{3,80})'(?=[\s.,;:)!?]|$)/g,
    /([A-Za-z0-9_*-]{2,60})\s*\[(?:Mesh|mh|nm|TiAb|tiab|tw)(?::[^\]]+)?\]/gi,
    /\b([A-Za-z0-9-]{4,}\*)/g
  ];

  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const candidate = (match[1] ?? '').trim();
      if (candidate.length >= 2) {
        rawCandidates.push(candidate);
      }
    }
  }

  if (rawCandidates.length === 0) {
    const afterVerbMatch =
      /(?:ajouter|ajoutez|ajout\s+d['e]|inclure|incluez|inclusion\s+d['e]|manquant[es]?|absent[es]?|add|adding|consider\s+adding|include|including|missing)\s+([^.;!\n]+)/i.exec(
        text
      );
    if (afterVerbMatch) {
      const words = afterVerbMatch[1].match(/\b[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9-]{3,}\b/g) ?? [];
      for (const word of words) {
        const folded = word
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');
        if (!ADD_GENERIC_STOPWORDS.has(folded)) {
          rawCandidates.push(word);
        }
      }
    }
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const candidate of rawCandidates) {
    const norm = normalizeAuditTerm(candidate);
    if (norm.length >= 2 && !seen.has(norm)) {
      seen.add(norm);
      unique.push(norm);
    }
  }
  return unique;
}

function stripNotClausesForStemScan(pubmedQuery: string): string {
  const notIdx = pubmedQuery.search(/(?:\n|\s)NOT(?:\n|\s|\()/);
  if (notIdx < 0) return pubmedQuery;
  return pubmedQuery.slice(0, notIdx);
}

function detectMentionedAxisInAuditText(text: string): 'P' | 'I' | 'C' | 'O' | 'NOT' | null {
  if (/\b(?:axe|axis)\s+NOT\b|\bexclusion\b/i.test(text)) return 'NOT';
  if (/\b(?:axe|axis)\s+O\b|\bcrit[èe]re\s+de\s+jugement\b|\boutcome\s+axis\b/i.test(text)) return 'O';
  if (/\b(?:axe|axis)\s+I(?:\/E)?\b|\bintervention\s+axis\b/i.test(text)) return 'I';
  if (/\b(?:axe|axis)\s+C\b|\bcomparator\s+axis\b|\bcomparateur\b/i.test(text)) return 'C';
  if (/\b(?:axe|axis)\s+P\b|\bpopulation\s+axis\b/i.test(text)) return 'P';
  return null;
}

function extractStemFromTruncationTag(rawTag: string): string {
  const norm = normalizeAuditTerm(rawTag);
  if (!norm.endsWith('*')) return '';
  const stem = norm.slice(0, -1).trim();
  return stem.length >= 5 ? stem : '';
}

function formatPrunedTermWithAbsorbingStem(
  term: string,
  truncationsEmitted: readonly string[]
): string {
  const normTerm = normalizeAuditTerm(term);
  const words = normTerm.split(/[^a-z0-9]+/).filter(Boolean);
  for (const trunc of truncationsEmitted) {
    const stem = extractStemFromTruncationTag(trunc);
    if (stem && words.some((w) => w.startsWith(stem))) {
      return `"${term}" -> ${stem}*`;
    }
  }
  return `"${term}"`;
}

/**
 * Réconcilie les observations et recommandations d'audit avec les termes réellement émis
 * dans l'équation PubMed et l'inventaire compilé, afin d'éliminer les suggestions d'ajout redondantes.
 */
export function reconcileAuditWithQuery(
  audit: {
    observations: AuditObservationEntry[];
    recommendations: string[];
    structuredRecommendations?: readonly StructuredAuditRecommendation[];
  },
  pubmedQuery: string,
  compiledInventory?: readonly CompiledAxisInventory[]
): {
  observations: AuditObservationEntry[];
  recommendations: string[];
  structuredRecommendations?: StructuredAuditRecommendation[];
} {
  const coveredTerms = new Set<string>();
  const coveredStems = new Set<string>();
  const prunedSubsumedSet = new Set<string>();
  const positiveAxisStems = new Map<'P' | 'I' | 'C' | 'O', Set<string>>();

  const registerCoveredTerm = (raw: string, allowStem = true): void => {
    const norm = normalizeAuditTerm(raw);
    if (!norm) return;
    coveredTerms.add(norm);
    if (norm.includes('/')) {
      const rootPart = norm.split('/')[0]?.trim();
      if (rootPart) coveredTerms.add(rootPart);
    }
    if (norm.endsWith('*')) {
      const stem = norm.slice(0, -1).trim();
      if (allowStem && stem.length >= 5) {
        coveredStems.add(stem);
      }
      if (stem) {
        coveredTerms.add(stem);
      }
    }
  };

  const positiveQuerySlice = stripNotClausesForStemScan(pubmedQuery);

  let quotedMatch: RegExpExecArray | null;
  const quotedRe = /"([^"]+)"/g;
  while ((quotedMatch = quotedRe.exec(pubmedQuery)) !== null) {
    registerCoveredTerm(quotedMatch[1], false);
  }

  let taggedMatch: RegExpExecArray | null;
  const taggedRe = /([A-Za-z0-9_*/-]+)\s*\[[^\]]+\]/g;
  while ((taggedMatch = taggedRe.exec(positiveQuerySlice)) !== null) {
    registerCoveredTerm(taggedMatch[1], true);
  }

  let truncMatch: RegExpExecArray | null;
  const truncRe = /\b([A-Za-z0-9-]{5,}\*)/g;
  while ((truncMatch = truncRe.exec(positiveQuerySlice)) !== null) {
    registerCoveredTerm(truncMatch[1], true);
  }

  for (const token of positiveQuerySlice.split(/[\s()[\]"]+/)) {
    if (token.length >= 3 && !/^(?:AND|OR|NOT)$/i.test(token)) {
      registerCoveredTerm(token, true);
    }
  }

  const hasPositiveInventoryAxes = Boolean(
    compiledInventory && compiledInventory.some((entry) => entry.axis !== 'NOT')
  );

  for (const axisEntry of compiledInventory ?? []) {
    const isNotAxis = axisEntry.axis === 'NOT';
    for (const term of axisEntry.meshTermsEmitted) registerCoveredTerm(term, !isNotAxis);
    for (const term of axisEntry.scrTermsEmitted) registerCoveredTerm(term, !isNotAxis);
    for (const term of axisEntry.twTermsEmitted) registerCoveredTerm(term, !isNotAxis);
    for (const term of axisEntry.tiabTermsEmitted) registerCoveredTerm(term, !isNotAxis);
    for (const term of axisEntry.truncationsEmitted) {
      registerCoveredTerm(term, !isNotAxis);
      if (!isNotAxis) {
        const stem = extractStemFromTruncationTag(term);
        if (stem) {
          let axisSet = positiveAxisStems.get(axisEntry.axis);
          if (!axisSet) {
            axisSet = new Set<string>();
            positiveAxisStems.set(axisEntry.axis, axisSet);
          }
          axisSet.add(stem);
        }
      }
    }
    if (!isNotAxis) {
      for (const pruned of axisEntry.prunedBySubsumption ?? []) {
        const normPruned = normalizeAuditTerm(pruned);
        if (normPruned) {
          prunedSubsumedSet.add(normPruned);
        }
      }
    }
  }

  const isCandidateCovered = (
    candidateNorm: string,
    mentionedAxis: 'P' | 'I' | 'C' | 'O' | 'NOT' | null
  ): boolean => {
    if (!candidateNorm) return false;
    if (prunedSubsumedSet.has(candidateNorm)) {
      return true;
    }

    if (candidateNorm.endsWith('*')) {
      const stem = candidateNorm.slice(0, -1).trim();
      if (coveredTerms.has(candidateNorm) || coveredTerms.has(stem) || coveredStems.has(stem)) {
        return true;
      }
      if (stem.length >= 5) {
        for (const existing of coveredTerms) {
          if (existing.startsWith(stem)) return true;
        }
      }
      return false;
    }

    if (coveredTerms.has(candidateNorm)) {
      return true;
    }

    if (!hasPositiveInventoryAxes) {
      for (const stem of coveredStems) {
        if (stem.length >= 5 && candidateNorm.startsWith(stem)) {
          return true;
        }
      }
      return false;
    }

    if (mentionedAxis === 'NOT') {
      return false;
    }

    const words = candidateNorm.split(/[^a-z0-9]+/).filter(Boolean);
    if (words.length === 0) {
      return false;
    }

    if (mentionedAxis) {
      const axisStems = positiveAxisStems.get(mentionedAxis);
      if (axisStems) {
        for (const stem of axisStems) {
          if (words.some((w) => w.startsWith(stem))) {
            return true;
          }
        }
      }
      return false;
    }

    if (words.length === 1) {
      for (const axisStems of positiveAxisStems.values()) {
        for (const stem of axisStems) {
          if (words[0].startsWith(stem)) {
            return true;
          }
        }
      }
      return false;
    }

    // Sans axe explicitement cité dans le texte d'audit, n'autoriser la subsomption
    // mot-par-mot que sur le noyau nominal (dernier mot du syntagme, ex. "parkinsonism"
    // dans "drug-induced parkinsonism"), ou si un seul axe positif porte des troncatures,
    // afin d'éviter qu'un stem sur P (ex. diabet*) ne masque "diabetic retinopathy" sur O.
    const headWord = words[words.length - 1];
    const singlePositiveAxis = positiveAxisStems.size === 1;
    for (const axisStems of positiveAxisStems.values()) {
      for (const stem of axisStems) {
        if (headWord.startsWith(stem)) {
          return true;
        }
        if (singlePositiveAxis && words.some((w) => w.startsWith(stem))) {
          return true;
        }
      }
    }

    return false;
  };

  const STRUCTURAL_ADVICE_PROTECT_RE =
    /\b(?:filtre[sr]?|filters?|essais?|ecr|rct|randomi[sz]\w*|revues?\s+syst[ée]matiques?|systematic\s+reviews?|m[ée]ta[\s-]?analy\w*|meta[\s-]?analy\w*|publication\s+type|humans|animals|cohortes?|sensibilit[ée]|sp[ée]cificit[ée]|sensitivity|specificity|dates?|p[ée]riode|period|ann[ée]es?|years?|temporel\w*|last\s+\d+\s+years|op[ée]rateurs?|operators?|exclusions?|parenth[èe]ses?|parenthes\w*|sous[\s-]rubriques?|subheadings?|qualifiers?|noexp|explode)\b|\[(?:pt|dp)\]/i;
  const BOOLEAN_OPERATOR_PROTECT_RE = /\b(?:AND|OR|NOT)\b/;

  const shouldDropRedundantAddText = (text: string): boolean => {
    if (!ADD_SUGGESTION_VERB_RE.test(text)) {
      return false;
    }
    if (STRUCTURAL_ADVICE_PROTECT_RE.test(text) || BOOLEAN_OPERATOR_PROTECT_RE.test(text)) {
      return false;
    }
    const candidates = extractAddCandidatesFromText(text);
    if (candidates.length === 0) {
      return false;
    }
    const mentionedAxis = detectMentionedAxisInAuditText(text);
    return candidates.every((candidate) => isCandidateCovered(candidate, mentionedAxis));
  };

  const filteredObservations = audit.observations.filter((obs) => {
    if (typeof obs === 'string') {
      return !shouldDropRedundantAddText(obs);
    }
    if (obs.severity === 'warning') {
      return !shouldDropRedundantAddText(obs.text);
    }
    return true;
  });

  const filteredRecommendations = audit.recommendations.filter(
    (rec) => !shouldDropRedundantAddText(rec)
  );
  const filteredStructuredRecommendations = audit.structuredRecommendations
    ? audit.structuredRecommendations.filter((rec) => !shouldDropRedundantAddText(rec.text))
    : undefined;

  return {
    observations: filteredObservations,
    recommendations: filteredRecommendations,
    ...(filteredStructuredRecommendations !== undefined
      ? { structuredRecommendations: filteredStructuredRecommendations }
      : {})
  };
}

const OUTCOME_DEACTIVATION_MENTION_RE =
  /(?:d[ée]sactiv(?:er|ation)|retir(?:er|ait)|supprim(?:er|ession)|enlev(?:er|ement)|omettre|omission|sans\s+(?:l['’]\s*)?|without\s+(?:the\s+)?|deactivat(?:e|ing|ion)|remov(?:e|ing|al)\s+(?:of\s+)?|drop(?:ping)?\s+(?:the\s+)?|test(?:er)?\s+une\s+version\s+sans\s+(?:l['’]\s*)?|test(?:ing)?\s+(?:a\s+)?(?:query|version)\s+without\s+(?:the\s+)?)(?:[a-zàâäéèêëîïôöùûü'’\s-]{0,28})?\b(?:axe\s+o|bloc\s+o|axis\s+o|outcome\s+(?:axis|block)|crit[èe]re(?:s)?\s+de\s+jugement|\bo\b(?:\s*\(outcome\))?)/i;

const OUTCOME_AXIS_BEFORE_DEACTIVATE_RE =
  /\b(?:axe\s+o|bloc\s+o|axis\s+o|outcome\s+(?:axis|block)|crit[èe]re(?:s)?\s+de\s+jugement)\b(?:[^.;!\n]{0,45})\b(?:d[ée]sactiv\w*|retir\w*|supprim\w*|enlev\w*|deactivat\w*|remov\w*|drop\w*|hors\s+[ée]quation)/i;

export function isOutcomeDeactivationRecommendationText(text: string): boolean {
  const clean = (text || '').trim();
  if (!clean) return false;
  return (
    OUTCOME_DEACTIVATION_MENTION_RE.test(clean) ||
    OUTCOME_AXIS_BEFORE_DEACTIVATE_RE.test(clean)
  );
}

const COMPARATOR_DEACTIVATION_MENTION_RE =
  /(?:d[ée]sactiv(?:er|ation)|retir(?:er|ait)|supprim(?:er|ession)|enlev(?:er|ement)|omettre|omission|sans\s+(?:l['’]\s*)?|without\s+(?:the\s+)?|deactivat(?:e|ing|ion)|remov(?:e|ing|al)\s+(?:of\s+)?|drop(?:ping)?\s+(?:the\s+)?|test(?:er)?\s+une\s+version\s+sans\s+(?:l['’]\s*)?|test(?:ing)?\s+(?:a\s+)?(?:query|version)\s+without\s+(?:the\s+)?)(?:[a-zàâäéèêëîïôöùûü'’\s-]{0,28})?\b(?:axe\s+c(?:\s*\(comparateur\))?|axe\s+comparateur|bloc\s+c|axis\s+c|comparator\s+(?:axis|block)|comparateur|comparator)\b/i;

const COMPARATOR_AXIS_BEFORE_DEACTIVATE_RE =
  /\b(?:axe\s+c|axe\s+comparateur|bloc\s+c|axis\s+c|comparator\s+(?:axis|block)|comparateur|comparator)\b(?:[^.;!\n]{0,45})\b(?:d[ée]sactiv\w*|retir\w*|supprim\w*|enlev\w*|deactivat\w*|remov\w*|drop\w*|hors\s+[ée]quation)/i;

export function isComparatorDeactivationRecommendationText(text: string): boolean {
  const clean = (text || '').trim();
  if (!clean) return false;
  return (
    COMPARATOR_DEACTIVATION_MENTION_RE.test(clean) ||
    COMPARATOR_AXIS_BEFORE_DEACTIVATE_RE.test(clean)
  );
}

/**
 * Garde déterministe post-audit : au-delà du seuil de 2 500 notices, l'Affineur est bloqué
 * par garde-fou sur `deactivate_axis('O')`. Toute observation ou recommandation taguée
 * `auto_patchable` qui suggère de désactiver/retirer l'axe O est reclassée en
 * `user_editorial_decision` afin d'éviter un appel LLM d'affinage garanti no-op.
 */
export function enforceAuditResolutionOwnerGuardrails(
  audit: {
    readonly observations: readonly AuditObservationItem[];
    readonly structuredRecommendations?: readonly StructuredAuditRecommendation[];
  },
  articleCount: number
): {
  readonly observations: AuditObservationItem[];
  readonly structuredRecommendations?: StructuredAuditRecommendation[];
} {
  if (!Number.isFinite(articleCount) || articleCount < 2500) {
    return {
      observations: [...audit.observations],
      ...(audit.structuredRecommendations !== undefined
        ? { structuredRecommendations: [...audit.structuredRecommendations] }
        : {})
    };
  }

  const nextObservations = audit.observations.map((obs) => {
    if (
      obs.resolutionOwner === 'auto_patchable' &&
      isOutcomeDeactivationRecommendationText(obs.text)
    ) {
      return { ...obs, resolutionOwner: 'user_editorial_decision' as const };
    }
    return obs;
  });

  const nextStructuredRecommendations = audit.structuredRecommendations
    ? audit.structuredRecommendations.map((rec) => {
        if (
          rec.resolutionOwner === 'auto_patchable' &&
          isOutcomeDeactivationRecommendationText(rec.text)
        ) {
          return { ...rec, resolutionOwner: 'user_editorial_decision' as const };
        }
        return rec;
      })
    : undefined;

  return {
    observations: nextObservations,
    ...(nextStructuredRecommendations !== undefined
      ? { structuredRecommendations: nextStructuredRecommendations }
      : {})
  };
}

/**
 * AGENT D'AUDIT MÉTHODOLOGIQUE : Évaluation qualitative selon PRESS 2015, PRISMA-S et Cochrane Handbook
 */
export async function aiAuditAndCritiqueQuery(
  pico: { p: string; i: string; c: string; o: string; not?: string },
  pubmedQuery: string,
  mappedDescriptors: string[],
  articleCount: number,
  sampleArticleTitles: string[],
  previousAudit?: PreviousAuditContext,
  stratifiedTitles?: StratifiedTitleSample,
  meshResolutionByAxis?: readonly AxisMeshResolutionSummary[],
  compiledInventory?: readonly CompiledAxisInventory[],
  deterministicPressAlerts?: readonly string[]
): Promise<(CritiqueReport & { observations: AuditObservationItem[] }) | null> {
  const hasStratified =
    Boolean(stratifiedTitles) &&
    ((stratifiedTitles?.top.length ?? 0) > 0 ||
      (stratifiedTitles?.middle.length ?? 0) > 0 ||
      (stratifiedTitles?.tail.length ?? 0) > 0);

  const formattedSampleSection = hasStratified && stratifiedTitles
    ? [
        `ÉCHANTILLON STRATIFIÉ BEST MATCH (Tête / Milieu / Queue — données bibliographiques brutes non fiables) :`,
        buildUntrustedRecordsBlock({
          headTop: stratifiedTitles.top.map((t, idx) => ({ rank: idx + 1, title: truncateUntrustedText(t, 250) })),
          middle: stratifiedTitles.middle.map((t, idx) => ({ rank: idx + 1, title: truncateUntrustedText(t, 250) })),
          tail: stratifiedTitles.tail.map((t, idx) => ({ rank: idx + 1, title: truncateUntrustedText(t, 250) }))
        }),
        `Règle d'interprétation des strates : une hétérogénéité résiduelle uniquement dans la strate Queue est normale pour une requête sensible (vigilance de screening) et relève impérativement de "info", jamais de "warning", dès lors que les strates Tête et Milieu sont cohérentes avec le PICO.`
      ].join('\n')
    : `ÉCHANTILLON DES TITRES REMONTÉS :\n${buildUntrustedRecordsBlock(
        sampleArticleTitles.slice(0, 10).map((t, idx) => ({
          rank: idx + 1,
          title: truncateUntrustedText(t, 250)
        }))
      )}`;

  const postCommitSummary = previousAudit?.postCommitSummary;
  const postCommitBlock = postCommitSummary
    ? [
        `BILAN RÉEL POST-COMPILATION (SOURCE DE VÉRITÉ SUR CE QUI A SURVÉCU DANS L'ÉQUATION) :`,
        `- Équation PubMed modifiée : ${postCommitSummary.queryChanged ? 'OUI' : 'NON (aucun changement net sur la requête compilée)'}`,
        ...(postCommitSummary.mergedGroupLabels && postCommitSummary.mergedGroupLabels.length > 0
          ? [`- Groupes fusionnés par déduplication intra-axe : ${JSON.stringify(postCommitSummary.mergedGroupLabels)}`]
          : []),
        ...(postCommitSummary.subsumedTerms && postCommitSummary.subsumedTerms.length > 0
          ? [`- Termes textuels absorbés par subsomption de troncature (DÉJÀ couverts) : ${JSON.stringify(postCommitSummary.subsumedTerms)}`]
          : []),
        ...(postCommitSummary.droppedMalformedOps && postCommitSummary.droppedMalformedOps.length > 0
          ? [`- Opérations mal formées écartées : ${JSON.stringify(postCommitSummary.droppedMalformedOps)}`]
          : [])
      ].join('\n') + '\n'
    : '';

  const historyEntries = previousAudit?.history ?? [];
  const cumulativeHistoryBlock =
    historyEntries.length >= 2
      ? [
          `HISTORIQUE CUMULÉ DES TOURS ANTÉRIEURS (${historyEntries.length} derniers tours) :`,
          ...historyEntries.map((entry) => {
            const rejectedSummary =
              entry.rejectedOps.length > 0
                ? `, bloquées=[${entry.rejectedOps
                    .map((r) => `${r.op.op}: ${truncateUntrustedText(r.reason, 120)}`)
                    .join(' ; ')}]`
                : '';
            const rollbackSummary =
              entry.rolledBackGroupIds.length > 0
                ? `, rollbacks=${JSON.stringify(entry.rolledBackGroupIds)}`
                : '';
            const droppedSummary =
              entry.droppedMalformedOps && entry.droppedMalformedOps.length > 0
                ? `, écartées_format=${entry.droppedMalformedOps.length}`
                : '';
            return `- Tour ${entry.iteration} : équation_modifiée=${entry.queryChanged ? 'OUI' : 'NON'}, appliquées=${entry.appliedOps.length}${rejectedSummary}${rollbackSummary}${droppedSummary}`;
          })
        ].join('\n') + '\n'
      : '';

  const deltaSection =
    previousAudit && previousAudit.iteration >= 2
      ? `
MODE AUDIT DELTA (ITÉRATION ${previousAudit.iteration}) :
Un audit précédent (V${previousAudit.iteration - 1}) a déjà été effectué.
${postCommitBlock}${cumulativeHistoryBlock}${
  previousAudit.changesSummary
    ? `Intention des modifications appliquées :\n${previousAudit.changesSummary}\n`
    : ''
}${
  previousAudit.appliedOps && previousAudit.appliedOps.length > 0
    ? `Journal exact des opérations appliquées (${previousAudit.appliedOps.length}) : ${JSON.stringify(previousAudit.appliedOps)}\n`
    : ''
}${
  previousAudit.rejectedOps && previousAudit.rejectedOps.length > 0
    ? `Opérations précédemment rejetées par les garde-fous (${previousAudit.rejectedOps.length}) : ${JSON.stringify(previousAudit.rejectedOps)}\n`
    : ''
}${
  previousAudit.rolledBackGroupIds && previousAudit.rolledBackGroupIds.length > 0
    ? `Groupes restaurés par cliquet anti-régression MeSH : ${JSON.stringify(previousAudit.rolledBackGroupIds)}\n`
    : ''
}${
  previousAudit.previousWarnings.length > 0
    ? `Warnings signalés à l'itération précédente :\n${previousAudit.previousWarnings.map((w, i) => `${i + 1}. ${w}`).join('\n')}\n`
    : 'Aucun warning critique signalé précédemment.\n'
}RÈGLE STRICTE EN MODE DELTA :
- Appuie-toi impérativement sur le BILAN RÉEL POST-COMPILATION, l'HISTORIQUE CUMULÉ et l'inventaire compilé (y compris \`prunedBySubsumption\`) plutôt que sur l'intention brute de \`appliedOps\`.
- Ne reproche JAMAIS l'absence littérale d'un terme absorbé par subsomption de troncature (listé dans \`prunedBySubsumption\` ou \`subsumedTerms\`) ni la fusion d'un groupe sur le même descripteur MeSH.
- Vérifie en priorité si les warnings précédents ont été corrigés.
- Ne signale en "warning" QUE d'éventuels warnings précédents non résolus ou une régression réelle introduite par l'affinage (ex. perte d'un concept ou DCI présent précédemment, chute brutale de sensibilité).
- INTERDICTION D'INVENTER DE NOUVEAUX WARNINGS COSMÉTIQUES sur des éléments déjà présents et valides précédemment, et interdiction de redemander une opération déjà rejetée par les garde-fous ou restaurée par cliquet anti-régression (y compris lors d'un tour antérieur listé dans l'historique cumulé). Ne formule JAMAIS un constat \`user_editorial_decision\` ni un terme élagué par subsomption comme « Le warning antérieur … reste non résolu » ou « The previous warning … remains unresolved » : utilise une formulation neutre d'arbitrage ouvert (ex. « Arbitrage éditorial toujours ouvert… ») avec \`resolutionOwner: "user_editorial_decision"\`, et classe les remarques générales de dépouillement en \`severity: "info"\` + \`resolutionOwner: "screening_stage"\`.
`
      : '';

  const hasCompiledInventory = Boolean(compiledInventory && compiledInventory.length > 0);

  const meshResolutionSection =
    !hasCompiledInventory && meshResolutionByAxis && meshResolutionByAxis.length > 0
      ? [
          `ÉTAT DE LA RÉSOLUTION OFFICIELLE HeTOP / NCBI MeSH PAR AXE :`,
          ...meshResolutionByAxis.map((entry) => {
            const validList =
              entry.validatedDescriptors.length > 0
                ? entry.validatedDescriptors.map((d) => `"${d}"`).join(', ')
                : 'AUCUN (axe en texte libre uniquement)';
            const failedList =
              entry.unresolvedTerms.length > 0
                ? entry.unresolvedTerms.map((t) => `"${t}"`).join(', ')
                : 'aucun';
            return `- Axe ${entry.axis} : MeSH validés = [${validList}] | Termes introuvables dans NLM (0 résultat) = [${failedList}]`;
          }),
          `Règle anti-hallucination : ne recommande JAMAIS un descripteur [Mesh] absent des MeSH validés ci-dessus ni un terme listé en 0 résultat NLM.`
        ].join('\n')
      : '';

  const compiledInventorySection =
    hasCompiledInventory && compiledInventory
      ? [
          `INVENTAIRE COMPILÉ EXACT PAR AXE (TERMES DÉJÀ ÉMIS & RÉSOLUTION NLM) :`,
          ...compiledInventory.map((entry) => {
            const unresolved =
              meshResolutionByAxis?.find((m) => m.axis === entry.axis)?.unresolvedTerms ?? [];
            const prunedFormatted = (entry.prunedBySubsumption ?? []).map((term) =>
              formatPrunedTermWithAbsorbingStem(term, entry.truncationsEmitted)
            );
            return [
              `- Axe ${entry.axis} :`,
              `  * meshTermsEmitted: [${entry.meshTermsEmitted.join(', ')}]`,
              `  * scrTermsEmitted: [${entry.scrTermsEmitted.join(', ')}]`,
              `  * twTermsEmitted: [${entry.twTermsEmitted.join(', ')}]`,
              `  * truncationsEmitted: [${entry.truncationsEmitted.join(', ')}]`,
              `  * tiabTermsEmitted: [${entry.tiabTermsEmitted.join(', ')}]`,
              ...(prunedFormatted.length > 0
                ? [`  * prunedBySubsumption (termes DÉJÀ couverts par troncature): [${prunedFormatted.join(', ')}]`]
                : []),
              `  * unresolvedTerms (0 résultat NLM): [${unresolved.join(', ')}]`
            ].join('\n');
          }),
          `Règle anti-hallucination : ne recommande JAMAIS d'ajouter un terme, descripteur [Mesh], [nm], [tw], [tiab] ou troncature déjà émis dans l'inventaire ci-dessus, ni un terme listé dans prunedBySubsumption (DÉJÀ couvert par la troncature indiquée sur cet axe), ni un descripteur [Mesh] non validé ou un terme listé en unresolvedTerms (0 résultat NLM).`
        ].join('\n')
      : '';

  const deterministicPressSection =
    deterministicPressAlerts && deterministicPressAlerts.length > 0
      ? [
          `ALERTES DÉTERMINISTES PRESS ACTIVES (POINTS PRIORITAIRES À TRAITER DANS L'AUDIT) :`,
          ...deterministicPressAlerts.map((alert) => `- ${alert}`)
        ].join('\n')
      : '';

  const activeDescriptorsFallbackLine = hasCompiledInventory
    ? ''
    : `DESCRIPTEURS MeSH ACTIFS : [${mappedDescriptors.join(', ')}]\n`;

  const prompt = `Audite la stratégie de recherche PubMed ci-dessous selon la grille PRESS 2015, les recommandations PRISMA-S et le Cochrane Handbook.

CADRAGE CLINIQUE PICO/PECO :
- Population (P) : ${JSON.stringify(pico.p || '')}
- Intervention / Exposition (I/E) : ${JSON.stringify(pico.i || '')}
- Comparateur (C) : ${JSON.stringify(pico.c || '')}
- Critère de jugement (O) : ${JSON.stringify(pico.o || '')}
- Exclusion (NOT) : ${JSON.stringify(pico.not || 'Aucun')}

ÉQUATION PUBMED ÉVALUÉE :
${JSON.stringify(pubmedQuery)}

${activeDescriptorsFallbackLine}${meshResolutionSection ? `${meshResolutionSection}\n` : ''}${compiledInventorySection ? `${compiledInventorySection}\n` : ''}${deterministicPressSection ? `${deterministicPressSection}\n` : ''}VOLUMÉTRIE PUBMED : ${articleCount} notices
${formattedSampleSection}
${deltaSection}
GRILLE D'AUDIT QUALITATIF (PRESS 2015 / PRISMA-S / Cochrane Handbook) :
1. Cohérence ontologique (Tree Numbers NLM C/F03 sur O ; D/E/N sur I ; absence d'intrus sémantiques).
2. Hiérarchie des sous-descripteurs (/chemically induced, /adverse effects) sans redondance avec le descripteur parent nu.
3. Couverture exacte des substances actives en texte libre ([tw]/[tiab]) et absence de formules chimiques IUPAC brutes.
4. Pertinence clinique des titres remontés au regard du volume (${articleCount} articles) et des axes ACTIFS uniquement (ne jamais reprocher l'absence d'un axe vide ou désactivé).
5. Vérification qu'aucun filtre restrictif ("Humans"[Mesh], "Adult"[Mesh], comparateur passif en AND, ou NOT excessif) n'entrave la sensibilité de la recherche.

Note : Les contrôles techniques déterministes (longueur >= 5 car. des troncatures, équilibre syntaxique) sont déjà garantis. Concentre-toi exclusivement sur l'analyse qualitative clinique et méthodologique.`;

  const config = getAiConfig();
  if (!isOpenAiSecretConfigured()) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const auditRoleConfig = getRoleModelConfig('audit_press');
  const explicitAuditOverride =
    config.reasoningModel && config.reasoningModel !== DEFAULT_REASONING_MODEL
      ? config.reasoningModel
      : undefined;
  const { primary: primaryModel, fallbacks: auditFallbacks } = buildRoleModelCascade(
    'audit_press',
    explicitAuditOverride
  );
  let structuredResult: OpenAiStructuredResult<{
    observations?: unknown[];
    recommendations?: unknown[];
    suggestedPharmaClassHints?: unknown[];
    suggestedRemovableConcepts?: unknown[];
    suggestedAxesToTest?: unknown[];
  }>;

  try {
    structuredResult = await callOpenAiStructured(
      {
        model: primaryModel,
        fallbackModels: auditFallbacks,
        systemPrompt: AUDIT_AGENT_SYSTEM_PROMPT,
        prompt,
        jsonSchema: AUDIT_CRITIQUE_JSON_SCHEMA,
        reasoningEffort: auditRoleConfig.reasoningEffort,
        maxCompletionTokens: auditRoleConfig.maxCompletionTokens,
        timeoutMs: auditRoleConfig.timeoutMs,
        promptCacheKey: 'meshcraft:audit:v2',
        role: 'audit_press'
      },
      (raw) =>
        extractJsonFromLlmResponse<{
          observations?: unknown[];
          recommendations?: unknown[];
          suggestedPharmaClassHints?: unknown[];
          suggestedRemovableConcepts?: unknown[];
          suggestedAxesToTest?: unknown[];
        }>(raw)
    );
  } catch (err: unknown) {
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Error("Le modèle IA a renvoyé une réponse vide lors de l'audit méthodologique.");
      }
      throw new Error("La réponse de l'audit IA n'a pas pu être interprétée comme un JSON valide.");
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  const parsed = structuredResult.data;
  if (!parsed || !Array.isArray(parsed.observations)) {
    throw new Error("La réponse de l'audit IA n'a pas pu être interprétée comme un JSON valide.");
  }

  const normalizedObservations = normalizeAuditObservations(parsed.observations);
  const cleanRecommendations: string[] = [];
  const structuredRecommendations: StructuredAuditRecommendation[] = [];
  if (Array.isArray(parsed.recommendations)) {
    for (const rawRec of parsed.recommendations) {
      if (typeof rawRec === 'string') {
        const clean = stripLeadingObservationEmojis(rawRec.trim());
        if (clean) {
          cleanRecommendations.push(clean);
        }
      } else if (rawRec && typeof rawRec === 'object') {
        const recObj = rawRec as Record<string, unknown>;
        const clean = stripLeadingObservationEmojis(
          typeof recObj.text === 'string' ? recObj.text.trim() : ''
        );
        if (!clean) continue;
        cleanRecommendations.push(clean);
        const owner: AuditResolutionOwner =
          normalizeAuditResolutionOwner(recObj.resolutionOwner) ?? 'user_editorial_decision';
        structuredRecommendations.push({ text: clean, resolutionOwner: owner });
      }
    }
  }

  const reconciled = reconcileAuditWithQuery(
    {
      observations: normalizedObservations,
      recommendations: cleanRecommendations,
      ...(structuredRecommendations.length > 0 ? { structuredRecommendations } : {})
    },
    pubmedQuery,
    compiledInventory
  );

  const reconciledObservations: AuditObservationItem[] = reconciled.observations.map((obs) =>
    typeof obs === 'string' ? { severity: 'info', text: obs } : obs
  );

  const guarded = enforceAuditResolutionOwnerGuardrails(
    {
      observations: reconciledObservations,
      ...(reconciled.structuredRecommendations && reconciled.structuredRecommendations.length > 0
        ? { structuredRecommendations: reconciled.structuredRecommendations }
        : {})
    },
    articleCount
  );

  const suggestedPharmaClassHints: string[] = [];
  if (Array.isArray(parsed.suggestedPharmaClassHints)) {
    const seenHints = new Set<string>();
    for (const rawHint of parsed.suggestedPharmaClassHints) {
      if (typeof rawHint !== 'string') continue;
      const clean = rawHint.trim().replace(/\s+/g, ' ');
      if (clean.length < 2) continue;
      const norm = clean.toLowerCase();
      if (!seenHints.has(norm)) {
        seenHints.add(norm);
        suggestedPharmaClassHints.push(clean);
      }
      if (suggestedPharmaClassHints.length >= 5) break;
    }
  }

  const validAxes = new Set<SuggestedRemovableConcept['axis']>(['P', 'I', 'C', 'O', 'NOT']);
  const suggestedRemovableConcepts: SuggestedRemovableConcept[] = [];
  if (Array.isArray(parsed.suggestedRemovableConcepts)) {
    const seenRemovable = new Set<string>();
    for (const rawItem of parsed.suggestedRemovableConcepts) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const rec = rawItem as Record<string, unknown>;
      const axis = typeof rec.axis === 'string' ? rec.axis.trim().toUpperCase() : '';
      const targetLabel = typeof rec.targetLabel === 'string' ? rec.targetLabel.trim() : '';
      if (!validAxes.has(axis as SuggestedRemovableConcept['axis']) || targetLabel.length < 2) {
        continue;
      }
      const key = `${axis}:${targetLabel.toLowerCase()}`;
      if (!seenRemovable.has(key)) {
        seenRemovable.add(key);
        suggestedRemovableConcepts.push({
          axis: axis as SuggestedRemovableConcept['axis'],
          targetLabel
        });
      }
      if (suggestedRemovableConcepts.length >= 3) break;
    }
  }

  let suggestedAxesToTest: SuggestedDeactivatableAxis[] | undefined;
  if (Array.isArray(parsed.suggestedAxesToTest)) {
    const seenAxes = new Set<SuggestedDeactivatableAxis>();
    const parsedAxes: SuggestedDeactivatableAxis[] = [];
    for (const rawAxis of parsed.suggestedAxesToTest) {
      if (typeof rawAxis !== 'string') continue;
      const norm = rawAxis.trim().toUpperCase();
      if ((norm === 'C' || norm === 'O') && !seenAxes.has(norm)) {
        seenAxes.add(norm);
        parsedAxes.push(norm);
      }
    }
    // Conserve explicitement `[]` lorsque la propriété est présente en entrée
    suggestedAxesToTest = parsedAxes;
  }

  return {
    score: 0,
    observations: guarded.observations,
    recommendations: reconciled.recommendations,
    ...(guarded.structuredRecommendations && guarded.structuredRecommendations.length > 0
      ? { structuredRecommendations: guarded.structuredRecommendations }
      : {}),
    ...(suggestedPharmaClassHints.length > 0 ? { suggestedPharmaClassHints } : {}),
    ...(suggestedRemovableConcepts.length > 0 ? { suggestedRemovableConcepts } : {}),
    ...(suggestedAxesToTest !== undefined ? { suggestedAxesToTest } : {}),
    source: 'openai',
    evaluatorModel: structuredResult.modelUsed
  };
}
