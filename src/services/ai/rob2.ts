import {
  type StudyIdentifiers,
  type StudyRecordKind,
  type TrialRegistryCheckInput,
  formatPrimaryIdentifierLabel,
  getArticleKey,
  isTrialRegistryOrProtocolRecord
} from '../studyRecordTypes';
import {
  buildRoleModelCascade,
  getRoleModelConfig
} from '../modelRegistry';
import { getAiConfig } from '../aiConfigService';
import {
  type OpenAiJsonSchemaSpec,
  OpenAiAuthError,
  OpenAiFatalRequestError,
  OpenAiParseError,
  callOpenAiStructured
} from '../openAiClient';
import { isOpenAiSecretConfigured } from '../secretsService';
import {
  PROTOCOL_REGISTRY_MENTION_RE,
  Rob2JsonParseError,
  UNTRUSTED_RECORDS_SECURITY_DIRECTIVE,
  buildPromptCacheKey,
  buildUntrustedRecordsBlock,
  compressAbstractForLlm,
  createAbortError,
  extractJsonFromLlmResponse,
  isExternalAbortError,
  mapErrorToUserMessage,
  truncateUntrustedText
} from './shared';

import {
  type RobDomainOverride,
  type RobSourceType,
  type RobToolKind,
  type RobinsIDomainRatings,
  type RobinsIJudgment,
  type SignalingAnswer,
  type SignalingQuestionResponse,
  type StudyExtractedMatrixData,
  type StudyPdfMetadata
} from '../robDecisionEngine';

export type {
  RobDomainOverride,
  RobSourceType,
  RobToolKind,
  RobinsIDomainRatings,
  RobinsIJudgment,
  SignalingAnswer,
  SignalingQuestionResponse,
  StudyExtractedMatrixData,
  StudyPdfMetadata
};

const ROB2_JSON_SCHEMA: OpenAiJsonSchemaSpec = {
  name: 'batch_rob2_evaluations',
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            pmid: { type: 'string' },
            studyDesign: { type: 'string', enum: ['rct', 'observational', 'review', 'other'] },
            d1: { type: 'string', enum: ['low', 'moderate', 'high'] },
            d2: { type: 'string', enum: ['low', 'moderate', 'high'] },
            d3: { type: 'string', enum: ['low', 'moderate', 'high'] },
            d4: { type: 'string', enum: ['low', 'moderate', 'high'] },
            d5: { type: 'string', enum: ['low', 'moderate', 'high'] },
            justification: { type: 'string' }
          },
          required: ['pmid', 'studyDesign', 'd1', 'd2', 'd3', 'd4', 'd5', 'justification']
        }
      }
    },
    required: ['results']
  }
};

export type StudyDesignType = 'rct' | 'observational' | 'review' | 'trial_registry' | 'other';

export type Rob2Judgment = 'low' | 'moderate' | 'high' | 'na';

export interface Rob2ArticleEvaluation {
  recordId?: string;
  pmid: string;
  d1: Rob2Judgment;
  d2: Rob2Judgment;
  d3: Rob2Judgment;
  d4: Rob2Judgment;
  d5: Rob2Judgment;
  overall: Rob2Judgment;
  studyDesign?: StudyDesignType;
  justification?: string;
  evaluatedBy?: string;
  tool?: RobToolKind;
  sourceType?: RobSourceType;
  rob2Variant?: 'assignment_itt';
  signalingQuestions?: SignalingQuestionResponse[];
  robinsI?: RobinsIDomainRatings;
  domainOverrides?: Partial<Record<string, RobDomainOverride>>;
  extractedData?: StudyExtractedMatrixData;
  pdfMeta?: StudyPdfMetadata;
}

/**
 * Infère le schéma d'étude (ECR, étude observationnelle, revue systématique, registre/protocole ou autre)
 */
export function inferStudyDesignFromText(
  title: string,
  abstract: string = '',
  publicationTypes?: readonly string[],
  recordKind?: StudyRecordKind,
  recordMeta?: TrialRegistryCheckInput & { readonly evidenceSnippet?: string }
): StudyDesignType {
  if (
    recordKind === 'trial_registry' ||
    isTrialRegistryOrProtocolRecord({
      ...recordMeta,
      title: recordMeta?.title ?? title,
      recordKind: recordKind ?? recordMeta?.recordKind,
      publicationTypes: publicationTypes ?? recordMeta?.publicationTypes
    })
  ) {
    return 'trial_registry';
  }

  const titleLower = title.toLowerCase();
  const titleAndAbstract = `${title} ${abstract}`.toLowerCase();
  const combinedWithSnippet = `${title} ${abstract} ${recordMeta?.evidenceSnippet || ''}`.toLowerCase();
  const systematicReviewRe =
    /\b(?:systematic\s+review|meta-analysis|meta\s+analysis|umbrella\s+review|scoping\s+review|prospero)\b/;
  const isSystematicReviewTitle = systematicReviewRe.test(titleLower);
  const isSystematicReviewText = systematicReviewRe.test(titleAndAbstract);
  const hasExplicitNonRandomized = /\b(?:non[\s-]+randomi[sz]ed|unrandomi[sz]ed)\b/.test(combinedWithSnippet);
  const hasRandomizedTextMarker =
    !hasExplicitNonRandomized &&
    /\b(?:randomi[sz]ed|double-blind|single-blind|placebo-controlled|crossover\s+trial|rct)\b/.test(titleAndAbstract);

  const normalizedTypes = new Set(
    (publicationTypes ?? []).map(pt => pt.trim().toLowerCase()).filter(Boolean)
  );

  if (normalizedTypes.size > 0) {
    if (
      normalizedTypes.has('trial registry record') ||
      normalizedTypes.has('clinical trial protocol') ||
      normalizedTypes.has('study protocol')
    ) {
      return 'trial_registry';
    }

    if (
      normalizedTypes.has('systematic review') ||
      normalizedTypes.has('meta-analysis') ||
      normalizedTypes.has('network meta-analysis')
    ) {
      return 'review';
    }

    if (
      normalizedTypes.has('randomized controlled trial') ||
      normalizedTypes.has('controlled clinical trial') ||
      normalizedTypes.has('pragmatic clinical trial')
    ) {
      return 'rct';
    }

    if (
      normalizedTypes.has('clinical trial') ||
      normalizedTypes.has('clinical trial, phase iii') ||
      normalizedTypes.has('clinical trial, phase iv')
    ) {
      return hasRandomizedTextMarker ? 'rct' : 'observational';
    }

    if (
      normalizedTypes.has('observational study') ||
      normalizedTypes.has('cohort studies') ||
      normalizedTypes.has('comparative study') ||
      normalizedTypes.has('multicenter study') ||
      normalizedTypes.has('clinical trial, phase ii') ||
      normalizedTypes.has('clinical trial, phase i') ||
      normalizedTypes.has('clinical trial, phase i/ii')
    ) {
      return 'observational';
    }

    if (isSystematicReviewTitle) {
      return 'review';
    }

    if (
      normalizedTypes.has('practice guideline') ||
      normalizedTypes.has('guideline') ||
      normalizedTypes.has('consensus development conference') ||
      normalizedTypes.has('case reports') ||
      normalizedTypes.has('editorial') ||
      normalizedTypes.has('letter') ||
      normalizedTypes.has('comment') ||
      normalizedTypes.has('review')
    ) {
      return 'other';
    }
  }

  if (isSystematicReviewTitle) {
    return 'review';
  }
  if (hasRandomizedTextMarker) {
    return 'rct';
  }
  if (
    /\b(?:cohort|retrospective(?:\s+review)?|prospective|case[\s-]control|cross[\s-]sectional|observational|registry|real[\s-]world|propensity[\s-](?:score|matched|weighted)|inverse\s+probability|population[\s-]based|nationwide|claims\s+database|health\s+insurance|electronic\s+health\s+record|medical\s+records?|chart\s+review|consecutive\s+patients|multicent(?:er|re)|case[\s-]series|pharmacovigilance|post[\s-]hoc|follow[\s-]up\s+(?:study|analysis)|phase\s*(?:ii|2|i\/ii|1\/2)\b|feasibility|pilot\s+study|single[\s-]arm|open[\s-]label|non[\s-]randomi[sz]ed|longitudinal|quasi[\s-]experimental|clinical\s+trial)\b/.test(
      combinedWithSnippet
    )
  ) {
    return 'observational';
  }
  if (isSystematicReviewText) {
    return 'review';
  }
  if (
    /\b(?:narrative\s+review|literature\s+review|state\s+of\s+the\s+art|clinical\s+seminar|editorial|commentary|letter\s+to\s+the\s+editor|guidelines?|consensus\s+(?:statement|recommendations?)|case\s+report)\b/.test(
      titleAndAbstract
    )
  ) {
    return 'other';
  }
  const hasClinicalPrimaryDataSignal =
    normalizedTypes.has('journal article') ||
    /\b(?:patients?|participants?|subjects?|enrolled|outcomes?|incidence|hazard\s+ratio|odds\s+ratio|relative\s+risk|mortality|hospitali[sz]ation)\b/.test(
      titleAndAbstract
    );
  if (hasClinicalPrimaryDataSignal) {
    return 'observational';
  }
  return 'other';
}

/**
 * Applique l'algorithme officiel Cochrane RoB 2 pour calculer le jugement global à partir des 5 domaines
 */
export function computeCochraneOverallRating(
  d1: Rob2Judgment,
  d2: Rob2Judgment,
  d3: Rob2Judgment,
  d4: Rob2Judgment,
  d5: Rob2Judgment
): Rob2Judgment {
  const domains: readonly Rob2Judgment[] = [d1, d2, d3, d4, d5];
  const applicable = domains.filter((d): d is 'low' | 'moderate' | 'high' => d !== 'na');
  if (applicable.length === 0) return 'na';
  if (applicable.includes('high')) return 'high';
  if (applicable.includes('moderate')) return 'moderate';
  return 'low';
}

/**
 * Sélectionne strictement les études éligibles non encore évaluées pour le pré-repérage des biais
 */
export function selectUnassessedRobBatch<
  T extends {
    readonly id?: string;
    readonly pmid: string;
    readonly doi?: string;
    readonly url?: string;
    readonly source?: string;
    readonly identifiers?: StudyIdentifiers;
    readonly recordKind?: StudyRecordKind;
    readonly title: string;
    readonly abstract: string;
    readonly publicationTypes?: readonly string[];
  }
>(
  articles: readonly T[],
  existingEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>,
  limit?: number
): T[] {
  const eligible = (articles || []).filter(art => {
    const key = getArticleKey(art);
    if (existingEvaluations[key] || (art.pmid && existingEvaluations[art.pmid])) return false;
    const design = inferStudyDesignFromText(
      art.title,
      art.abstract,
      art.publicationTypes,
      art.recordKind,
      art
    );
    return design !== 'other' && design !== 'trial_registry' && design !== 'review';
  });
  if (typeof limit === 'number' && limit > 0) {
    return eligible.slice(0, limit);
  }
  return eligible;
}

export interface Rob2EvaluationContext {
  readonly approach?: 'pico' | 'peco';
  readonly pico?: {
    readonly p?: string;
    readonly i?: string;
    readonly c?: string;
    readonly o?: string;
  };
}

/**
 * Détecte si une notice est dépourvue de résumé exploitable pour une évaluation IA du risque de biais.
 */
export function hasMissingOrShortAbstractForRob(abstractText?: string): boolean {
  if (!abstractText) return true;
  const clean = abstractText.trim();
  if (clean.length < 25) return true;
  if (/aucun r[ée]sum[ée] disponible|no abstract available/i.test(clean)) return true;
  return false;
}

/**
 * Vérifie de manière déterministe la présence d'un identifiant de protocole ou registre prospectif
 * (NCT, ISRCTN, EUCTR, PROSPERO/CRD, ACTRN, ChiCTR, DRKS, JPRN, UMIN, RBR-) dans les identifiants ou le texte.
 */
export function hasProtocolOrRegistryIdentifier(article: {
  readonly identifiers?: StudyIdentifiers;
  readonly title?: string;
  readonly abstract?: string;
}): boolean {
  if (article.identifiers?.registryIds && article.identifiers.registryIds.length > 0) {
    return true;
  }
  const combined = `${article.title || ''} ${article.abstract || ''}`;
  PROTOCOL_REGISTRY_MENTION_RE.lastIndex = 0;
  return PROTOCOL_REGISTRY_MENTION_RE.test(combined);
}

function buildRobContextPromptSection(robContext?: Rob2EvaluationContext): {
  readonly section: string;
  readonly fingerprint: string;
} {
  if (!robContext) return { section: '', fingerprint: '' };
  const approach = robContext.approach;
  const p = (robContext.pico?.p || '').trim();
  const i = (robContext.pico?.i || '').trim();
  const c = (robContext.pico?.c || '').trim();
  const o = (robContext.pico?.o || '').trim();

  const lines: string[] = [];
  if (approach) {
    lines.push(
      `- Cadre méthodologique de la revue : ${
        approach === 'peco'
          ? 'PECO (Étude observationnelle / Exposition)'
          : 'PICO (Étude interventionnelle)'
      }`
    );
  }
  if (p) lines.push(`- Population cible (P) : ${JSON.stringify(p)}`);
  if (i) lines.push(`- Intervention / Exposition cible (I/E) : ${JSON.stringify(i)}`);
  if (c) lines.push(`- Comparateur (C) : ${JSON.stringify(c)}`);
  if (o) {
    lines.push(
      `- Critère de jugement cible (O) : ${JSON.stringify(o)}`,
      `  -> DIRECTIVE COCHRANE OUTCOME-SPECIFIC : évaluer impérativement D3 (données manquantes), D4 (mesure du critère : objectif comme mortalité/hospitalisation vs subjectif/auto-déclaré en ouvert) et D5 (sélection du résultat rapporté) spécifiquement par rapport à ce critère de jugement cible (O).`
    );
  }

  if (lines.length === 0) return { section: '', fingerprint: '' };
  const fingerprint = [approach || '', p.toLowerCase(), i.toLowerCase(), c.toLowerCase(), o.toLowerCase()].join('|');
  return {
    section: `\n\nCONTEXTE CLINIQUE DE LA REVUE (PICO/PECO) :\n${lines.join('\n')}`,
    fingerprint
  };
}

/**
 * Pré-évaluation par lots (Batch) du risque de biais Cochrane RoB 2 / ROBINS-I.
 * Routée strictement sur le tier 'batch' mini (aucune escalade vers gpt-4.1 ou gpt-4o).
 */
export async function aiEvaluateBatchRoB2(
  articles: ReadonlyArray<{
    readonly id?: string;
    readonly pmid: string;
    readonly doi?: string;
    readonly url?: string;
    readonly source?: string;
    readonly identifiers?: StudyIdentifiers;
    readonly recordKind?: StudyRecordKind;
    readonly title: string;
    readonly abstract: string;
    readonly publicationTypes?: readonly string[];
  }>,
  abortSignal?: AbortSignal,
  robContext?: Rob2EvaluationContext
): Promise<Map<string, Rob2ArticleEvaluation>> {
  if (abortSignal?.aborted) {
    throw createAbortError();
  }

  const resultMap = new Map<string, Rob2ArticleEvaluation>();
  if (!articles || articles.length === 0) return resultMap;

  const aiConfig = getAiConfig();
  if (!isOpenAiSecretConfigured()) {
    throw new Error(mapErrorToUserMessage('Clé API OpenAI non configurée.'));
  }

  const robRoleConfig = getRoleModelConfig('rob_batch');
  const { primary: safeBatchPrimary, fallbacks: safeBatchFallbacks } = buildRoleModelCascade(
    'rob_batch',
    aiConfig.fastModel
  );
  const evaluatedBy = `OpenAI · ${safeBatchPrimary}`;

const ROB2_STATIC_SYSTEM_PROMPT = `Tu es un médecin méthodologiste expert de la collaboration Cochrane spécialisé dans l'évaluation critique du risque de biais (outils RoB 2 pour les essais contrôlés randomisés, ROBINS-I pour les études non randomisées d'intervention/exposition, AMSTAR 2 pour les revues systématiques).
Tu pré-évalues le risque de biais à partir du titre, du résumé et des types de publication avec une rigueur méthodologique absolue.

PRINCIPES FONDAMENTAUX DE PRUDENCE SUR RÉSUMÉ :
1. INTERDICTION STRICTE D'INVENTER UN FAIBLE RISQUE ("low") SANS PREUVE TEXTUELLE EXPLICITE :
   - Au stade du titre/résumé, de nombreux détails protocolaires (dissimulation d'allocation, protocole d'analyse pré-spécifié, attrition exacte par bras, aveugle des évaluateurs) peuvent ne pas être rapportés.
   - Si un domaine n'est PAS explicitement et factuellement documenté dans le résumé fourni, tu DOIS impérativement le coter "moderate" (préoccupations modérées / information insuffisante à vérifier sur texte intégral) et JAMAIS "low".
   - Ne présume jamais qu'une étude décrite simplement comme "randomized" ou "cohort" présente un faible risque de biais sur D1 ou D5 sans mention explicite des garanties requises.

CRITÈRES DÉTAILLÉS DE COTATION PAR DOMAINE (VALEURS AUTORISÉES : "low", "moderate", "high") :
- Domaine D1 — Processus de randomisation ou biais de confusion (Randomization / Confounding) :
  * "low" : UNIQUEMENT si la méthode de génération de séquence aléatoire ET la dissimulation d'allocation sont toutes deux explicitement décrites dans le résumé (ou, pour une étude observationnelle bien ajustée, un appariement/score de propension/ajustement multivarié clairement documenté sur les facteurs de confusion majeurs). Si la méthode de génération de séquence ou la dissimulation d'allocation manque dans le résumé, INTERDICTION de coter "low" -> coter impérativement "moderate".
  * "moderate" : essai décrit comme randomisé sans description explicite conjointe de la méthode de génération de séquence et de la dissimulation d'allocation, ou étude observationnelle avec ajustement partiel ou non précisé.
  * "high" : assignation non randomisée à haut risque de biais d'indication sans ajustement, étude rétrospective purement descriptive à visée comparative ou déséquilibre basal manifeste.
- Domaine D2 — Déviations par rapport aux interventions prévues / Insu des participants et soignants :
  * "low" : UNIQUEMENT si un double insu (double-blind / double-masked) ou triple insu est explicitement mentionné, ou s'il s'agit d'une exposition objective/registre pharmacologique sans risque de co-intervention différentielle.
  * "moderate" : essai ouvert sans preuve d'adhérence, ou niveau d'aveugle non mentionné dans le résumé.
  * "high" : essai ouvert avec cross-over important, non-adhérence élevée ou déviations majeures affectant l'effet estimé.
- Domaine D3 — Données de résultat manquantes / Attrition (Missing outcome data) :
  * "low" : UNIQUEMENT si une analyse en intention de traiter (ITT) et/ou un taux d'attrition faible (< 10 %) ou un suivi complet est explicitement rapporté dans le résumé.
  * "moderate" : taux de perdus de vue, d'attrition ou méthode de gestion des données manquantes non précisés dans le résumé.
  * "high" : attrition élevée (>= 20 %), déséquilibre notable de perdus de vue entre bras, ou analyse strictement per-protocol excluant de nombreux patients randomisés.
- Domaine D4 — Mesure du critère de jugement (Measurement of the outcome) :
  * "low" : critère clinique objectif robuste (mortalité toutes causes, événement biologique/hospitalisation objectivée) OU évaluation du critère explicitement réalisée en aveugle (blinded outcome assessment / adjudication indépendante).
  * "moderate" : critère clinique ou score potentiellement sensible à l'observateur sans précision sur l'insu de l'évaluateur.
  * "high" : critère purement subjectif auto-déclaré en ouvert sans adjudication ni aveugle.
- Domaine D5 — Sélection du résultat rapporté (Selection of the reported result) :
  * "low" : UNIQUEMENT si un identifiant d'enregistrement prospectif de protocole (NCT..., ISRCTN..., EudraCT..., CTIS..., PROSPERO CRD..., UMIN...) ou un plan d'analyse statistique pré-spécifié est explicitement cité.
  * "moderate" : aucun numéro d'enregistrement ni protocole pré-enregistré mentionné dans le résumé.
  * "high" : discordance explicite ou changement suspecté de critère de jugement principal / analyse en sous-groupe post-hoc présentée comme critère principal.

CLASSIFICATION DU PLAN D'ÉTUDE ("studyDesign") :
- Valeurs autorisées : "rct", "observational", "review", "other".
- Identifier "rct" pour tout essai contrôlé randomisé ; "observational" pour cohorte rétrospective ou prospective, cas-témoins, transversale, pharmacovigilance, essai phase II / I-II non randomisé, étude monobras/ouverte, étude de faisabilité/pilote ou quasi-expérimentale (grille ROBINS-I / JBI) ; "review" pour revue systématique / méta-analyse.
- Réserver strictement "other" aux revues narratives, éditoriaux, lettres, commentaires ou recommandations cliniques (ne JAMAIS classer en "other" un essai phase II, une étude de faisabilité ou une cohorte rétrospective).

EXIGENCE DE JUSTIFICATION & CONTRAT DE SORTIE JSON :
- Dans "justification", rédige exactement 1 phrase concise en français académique strict (utiliser le terme exact « dissimulation d'allocation » exclusivement pour les ECR "rct" / RoB 2, sans anglicismes ni adjectifs familiers) citant exclusivement les éléments factuels présents dans le résumé (ou précisant les domaines non documentés).
- Adaptation lexicale obligatoire pour les études observationnelles ("studyDesign": "observational", grilles ROBINS-I / JBI) : INTERDICTION stricte d'employer le vocabulaire propre aux ECR (« dissimulation d'allocation », « génération de séquence », « randomisation », « insu des participants ») ; utiliser exclusivement le vocabulaire observationnel adapté (facteurs de confusion, biais de sélection, classification/mesure de l'exposition et du critère de jugement, pertes de suivi / données manquantes).
- Recopie exactement l'"idLot" ("1", "2", ...) dans le champ "pmid" de chaque objet de résultat.
- Réponds EXCLUSIVEMENT en JSON valide conforme au schéma { "results": [ { "pmid": "1", "studyDesign": "rct", "d1": "moderate", "d2": "moderate", "d3": "moderate", "d4": "low", "d5": "moderate", "justification": "..." } ] }.

${UNTRUSTED_RECORDS_SECURITY_DIRECTIVE}`;

  const { section: robContextSection, fingerprint: robContextFp } = buildRobContextPromptSection(robContext);
  const fullSystemPrompt = `${ROB2_STATIC_SYSTEM_PROMPT}${robContextSection}`;
  const robPromptCacheKey = robContextFp
    ? buildPromptCacheKey('meshcraft:rob2:v2', robContextFp)
    : 'meshcraft:rob2:v2';

  const untrustedPayload = {
    studies: articles.map((art, idx) => ({
      idLot: String(idx + 1),
      referenceLabel: formatPrimaryIdentifierLabel(art),
      title: truncateUntrustedText(art.title, 250),
      abstract: truncateUntrustedText(compressAbstractForLlm(art.abstract || '', 3000), 3200),
      publicationTypes: (art.publicationTypes || []).slice(0, 5).map((pt) => truncateUntrustedText(pt, 80))
    }))
  };

  const prompt = `Pré-évalue le risque de biais des études ci-dessous. Recopie exactement chaque "idLot" ("1".."${articles.length}") dans le champ "pmid" du JSON.

${buildUntrustedRecordsBlock(untrustedPayload)}`;

  let parsed: unknown;
  let finalModelUsed: string = safeBatchPrimary;
  try {
    const structuredResult = await callOpenAiStructured<unknown>(
      {
        model: safeBatchPrimary,
        fallbackModels: safeBatchFallbacks,
        systemPrompt: fullSystemPrompt,
        prompt,
        jsonSchema: ROB2_JSON_SCHEMA,
        reasoningEffort: robRoleConfig.reasoningEffort,
        maxCompletionTokens: robRoleConfig.maxCompletionTokens,
        timeoutMs: robRoleConfig.timeoutMs,
        promptCacheKey: robPromptCacheKey,
        role: 'rob_batch',
        abortSignal
      },
      (raw) => extractJsonFromLlmResponse<unknown>(raw)
    );
    parsed = structuredResult.data;
    finalModelUsed = structuredResult.modelUsed;
  } catch (err: unknown) {
    if (isExternalAbortError(err, abortSignal)) {
      throw createAbortError();
    }
    if (err instanceof OpenAiAuthError) {
      throw new OpenAiAuthError(mapErrorToUserMessage(err));
    }
    if (err instanceof OpenAiFatalRequestError) {
      throw new OpenAiFatalRequestError(mapErrorToUserMessage(err), err.status);
    }
    if (err instanceof OpenAiParseError) {
      if (!err.rawText || !err.rawText.trim()) {
        throw new Rob2JsonParseError("Le modèle IA a renvoyé une réponse vide lors de l'évaluation du risque de biais.");
      }
      throw new Rob2JsonParseError("La réponse du modèle IA n'a pas pu être interprétée comme un JSON RoB 2 valide.");
    }
    throw new Error(mapErrorToUserMessage(err));
  }

  if (abortSignal?.aborted) {
    throw createAbortError();
  }

  const resolvedEvaluatedBy = finalModelUsed ? `OpenAI · ${finalModelUsed}` : evaluatedBy;
  const validRatings = ['low', 'moderate', 'high'];
  const safeRating = (val: unknown): 'low' | 'moderate' | 'high' => {
    const normalized = String(val || '').toLowerCase().trim();
    return validRatings.includes(normalized) ? (normalized as 'low' | 'moderate' | 'high') : 'moderate';
  };
  const safeDesign = (val: unknown, fallback: StudyDesignType): StudyDesignType => {
    const normalized = String(val || '').toLowerCase().trim();
    return ['rct', 'observational', 'review', 'trial_registry', 'other'].includes(normalized)
      ? (normalized as StudyDesignType)
      : fallback;
  };

  let items: Array<Record<string, unknown>> = [];
  if (Array.isArray(parsed)) {
    items = parsed as Array<Record<string, unknown>>;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.results)) items = obj.results as Array<Record<string, unknown>>;
    else if (Array.isArray(obj.evaluations)) items = obj.evaluations as Array<Record<string, unknown>>;
    else if (Array.isArray(obj.studies)) items = obj.studies as Array<Record<string, unknown>>;
    else if ('d1' in obj) items = [obj];
  }

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const rawKey = String(item?.pmid ?? item?.recordId ?? '').trim();

    let matchedArticle = articles.find(
      (a) => getArticleKey(a) === rawKey || (Boolean(a.id) && a.id === rawKey)
    );

    if (!matchedArticle && /^\d{1,3}$/.test(rawKey)) {
      const batchIdx = Number.parseInt(rawKey, 10) - 1;
      if (batchIdx >= 0 && batchIdx < articles.length) {
        matchedArticle = articles[batchIdx];
      }
    }

    if (!matchedArticle) {
      matchedArticle = articles.find((a) => Boolean(a.pmid) && a.pmid.trim() === rawKey);
    }

    if (!matchedArticle) continue;
    const recordKey = getArticleKey(matchedArticle);
    const mapKey = matchedArticle.id?.trim() || matchedArticle.pmid?.trim() || recordKey;
    const pmid = matchedArticle.pmid?.trim() || '';
    const fallbackDesign = inferStudyDesignFromText(
      matchedArticle.title || '',
      matchedArticle.abstract || '',
      matchedArticle.publicationTypes,
      matchedArticle.recordKind,
      matchedArticle
    );

    const d1 = safeRating(item.d1);
    const d2 = safeRating(item.d2);
    const d3 = safeRating(item.d3);
    const d4 = safeRating(item.d4);
    const d5Raw = safeRating(item.d5);
    // Garde-fou déterministe D5 : un "low" sur la sélection du résultat rapporté requiert un identifiant de protocole/registre
    const d5Downgraded = d5Raw === 'low' && !hasProtocolOrRegistryIdentifier(matchedArticle);
    const d5: 'low' | 'moderate' | 'high' = d5Downgraded ? 'moderate' : d5Raw;
    const overall = computeCochraneOverallRating(d1, d2, d3, d4, d5);

    const baseJustification =
      typeof item.justification === 'string' && item.justification.trim().length > 0
        ? item.justification.trim()
        : "Pré-évaluation sur résumé (domaines non documentés cotés 'Modéré' à vérifier sur texte intégral)";
    const isEnglishJustification =
      /\b(?:the|and|with|not\s+reported|randomized|blinding|abstract)\b/i.test(baseJustification) &&
      !/[àâäçéèêëîïôöùûü]/i.test(baseJustification);
    const d5DowngradeNote = isEnglishJustification
      ? " [D5 guardrail: downgraded to 'Moderate' because no protocol/registry identifier was detected in the abstract.]"
      : " [Garde-fou D5 : reclassé en « Modéré » faute d'identifiant de protocole/registre détecté dans le résumé.]";
    const rawJustification = d5Downgraded
      ? `${baseJustification}${d5DowngradeNote}`
      : baseJustification;

    const resolvedDesign = safeDesign(item.studyDesign, fallbackDesign);
    const resolvedTool: RobToolKind | undefined =
      resolvedDesign === 'rct'
        ? 'rob2'
        : resolvedDesign === 'observational'
          ? 'robins_i'
          : undefined;

    resultMap.set(mapKey, {
      recordId: recordKey,
      pmid,
      d1,
      d2,
      d3,
      d4,
      d5,
      overall,
      studyDesign: resolvedDesign,
      justification: rawJustification,
      evaluatedBy: resolvedEvaluatedBy,
      sourceType: 'abstract',
      ...(resolvedTool ? { tool: resolvedTool } : {})
    });
  }

  if (resultMap.size === 0) {
    throw new Rob2JsonParseError("La réponse du modèle IA n'a pas pu être interprétée comme un JSON RoB 2 valide.");
  }

  return resultMap;
}

export interface Rob2BatchArticleInput {
  readonly id?: string;
  readonly pmid: string;
  readonly doi?: string;
  readonly url?: string;
  readonly source?: string;
  readonly identifiers?: StudyIdentifiers;
  readonly recordKind?: StudyRecordKind;
  readonly title: string;
  readonly abstract: string;
  readonly publicationTypes?: readonly string[];
}

export interface Rob2IsolatedEvaluationOutcome {
  readonly results: Map<string, Rob2ArticleEvaluation>;
  readonly completedCount: number;
  readonly failedBatches: number;
  readonly failedArticleKeys: readonly string[];
  readonly aborted: boolean;
}

export function isFatalAuthErrorMessage(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const isFatalQuotaOrAuthClass =
    err instanceof OpenAiAuthError ||
    (err instanceof OpenAiFatalRequestError &&
      (err.status === 401 || err.status === 403 || err.status === 422 || err.status === 429));
  return (
    isFatalQuotaOrAuthClass ||
    msg.includes('clé api') ||
    msg.includes('api key') ||
    msg.includes('session expir') ||
    msg.includes('session_invalid') ||
    msg.includes('accès non autorisé') ||
    msg.includes('unauthorized access') ||
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('model_not_found') ||
    msg.includes('has been deprecated') ||
    msg.includes('does not exist') ||
    msg.includes('modèle introuvable') ||
    msg.includes('modèle openai') ||
    /\bopenai\s*\(\s*404\s*\)|\bhttp\s*404\b|\b404\b.*(?:model|mod[eè]le|not[_\s]found|deprecat)/i.test(msg) ||
    msg.includes('insufficient_quota') ||
    msg.includes('quota exceeded') ||
    msg.includes('exceeded your current quota') ||
    msg.includes('quota openai') ||
    msg.includes('crédit openai') ||
    msg.includes('crédit atteinte') ||
    msg.includes('credit limit') ||
    msg.includes('solde prépayé') ||
    msg.includes('prepaid balance') ||
    msg.includes('billing')
  );
}

/**
 * Exécute l'évaluation RoB 2 par lots isolés (CONCURRENCY = 2) avec :
 * - garde-fou local sans appel LLM pour les notices sans résumé (< 25 car.) ;
 * - bissection automatique en cas d'erreur de parsing JSON (`Rob2JsonParseError`) ;
 * - relance ciblée en cas d'omissions partielles dans un lot JSON par ailleurs valide.
 */
/**
 * Construit une évaluation déterministe sans appel LLM pour les formats non éligibles à la grille RoB 2
 * (revues systématiques / méta-analyses relevant d'AMSTAR 2, revues narratives/éditoriaux `other` et registres d'essais).
 */
export function buildDeterministicNonRob2Evaluation(
  art: Rob2BatchArticleInput
): Rob2ArticleEvaluation | null {
  const inferredDesign = inferStudyDesignFromText(
    art.title || '',
    art.abstract || '',
    art.publicationTypes,
    art.recordKind,
    art
  );
  if (
    inferredDesign !== 'review' &&
    inferredDesign !== 'other' &&
    inferredDesign !== 'trial_registry'
  ) {
    return null;
  }

  const recordKey = getArticleKey(art);
  const pmid = art.pmid?.trim() || '';
  const justification =
    inferredDesign === 'review'
      ? "Revue systématique / méta-analyse détectée : grille RoB 2 (essais randomisés) non applicable — évaluation requise via AMSTAR 2 sur texte intégral."
      : inferredDesign === 'trial_registry'
        ? "Registre ou protocole d'essai sans résultats publiés : hors grille d'évaluation des biais RoB 2 (N/A)."
        : "Format hors grille RoB 2 (revue narrative, éditorial, recommandation ou autre) : non éligible au pré-repérage RoB 2 (N/A).";

  return {
    recordId: recordKey,
    pmid,
    d1: 'na',
    d2: 'na',
    d3: 'na',
    d4: 'na',
    d5: 'na',
    overall: 'na',
    studyDesign: inferredDesign,
    justification,
    evaluatedBy: 'Garde-fou local (Hors grille RoB 2)'
  };
}

export async function runRoB2BatchEvaluationIsolated(
  articles: readonly Rob2BatchArticleInput[],
  options?: {
    readonly batchSize?: number;
    readonly concurrency?: number;
    readonly abortSignal?: AbortSignal;
    readonly robContext?: Rob2EvaluationContext;
    readonly onBatchComplete?: (batchResults: Map<string, Rob2ArticleEvaluation>) => void;
    readonly onProgress?: (processedCount: number, totalCount: number) => void;
  }
): Promise<Rob2IsolatedEvaluationOutcome> {
  const results = new Map<string, Rob2ArticleEvaluation>();
  const failedArticleKeys: string[] = [];
  let failedBatches = 0;
  let processedCount = 0;
  let aborted = false;
  let fatalError: unknown = null;

  if (!articles || articles.length === 0) {
    return { results, completedCount: 0, failedBatches: 0, failedArticleKeys, aborted: false };
  }

  const batchSize = Math.max(1, Math.min(20, options?.batchSize ?? 20));
  const concurrency = Math.max(1, Math.min(2, options?.concurrency ?? 2));
  const abortSignal = options?.abortSignal;
  const totalCount = articles.length;

  // 1. Court-circuit local déterministe :
  //    - types d'études hors grille RoB 2 (`review`, `other`, `trial_registry`) : 0 appel LLM
  //    - notices sans résumé exploitable (< 25 car.) : 0 appel LLM
  const withAbstractArticles: Rob2BatchArticleInput[] = [];
  const localGuardrailMap = new Map<string, Rob2ArticleEvaluation>();

  for (const art of articles) {
    const recordKey = getArticleKey(art);
    const mapKey = art.id?.trim() || art.pmid?.trim() || recordKey;
    const nonRob2Eval = buildDeterministicNonRob2Evaluation(art);
    if (nonRob2Eval) {
      results.set(mapKey, nonRob2Eval);
      localGuardrailMap.set(mapKey, nonRob2Eval);
      processedCount += 1;
      continue;
    }

    if (hasMissingOrShortAbstractForRob(art.abstract)) {
      const pmid = art.pmid?.trim() || '';
      const inferredDesign = inferStudyDesignFromText(
        art.title || '',
        art.abstract || '',
        art.publicationTypes,
        art.recordKind,
        art
      );
      const inferredTool: RobToolKind | undefined =
        inferredDesign === 'rct'
          ? 'rob2'
          : inferredDesign === 'observational'
            ? 'robins_i'
            : undefined;
      const evalEntry: Rob2ArticleEvaluation = {
        recordId: recordKey,
        pmid,
        d1: 'moderate',
        d2: 'moderate',
        d3: 'moderate',
        d4: 'moderate',
        d5: 'moderate',
        overall: 'moderate',
        studyDesign: inferredDesign,
        justification:
          "Résumé absent ou insuffisant dans la notice : domaines cotés 'Modéré' par précaution (évaluation définitive requise sur texte intégral).",
        evaluatedBy: 'Garde-fou local (Cochrane)',
        sourceType: 'abstract',
        ...(inferredTool ? { tool: inferredTool } : {})
      };
      results.set(mapKey, evalEntry);
      localGuardrailMap.set(mapKey, evalEntry);
      processedCount += 1;
    } else {
      withAbstractArticles.push(art);
    }
  }

  if (localGuardrailMap.size > 0) {
    options?.onBatchComplete?.(localGuardrailMap);
    options?.onProgress?.(Math.min(processedCount, totalCount), totalCount);
  }

  if (withAbstractArticles.length === 0) {
    return {
      results,
      completedCount: results.size,
      failedBatches: 0,
      failedArticleKeys: [],
      aborted: Boolean(abortSignal?.aborted)
    };
  }

  const chunks: Array<Rob2BatchArticleInput[]> = [];
  for (let i = 0; i < withAbstractArticles.length; i += batchSize) {
    chunks.push(withAbstractArticles.slice(i, i + batchSize));
  }

  let nextChunkIndex = 0;

  const evaluateChunkWithIsolation = async (
    chunk: Rob2BatchArticleInput[],
    allowMissingRetry = true,
    allowBisection = true
  ): Promise<void> => {
    if (abortSignal?.aborted) {
      aborted = true;
      throw createAbortError();
    }

    try {
      const batchMap = await aiEvaluateBatchRoB2(chunk, abortSignal, options?.robContext);
      if (abortSignal?.aborted) {
        aborted = true;
        throw createAbortError();
      }
      if (batchMap && batchMap.size > 0) {
        for (const [k, v] of batchMap.entries()) {
          results.set(k, v);
        }
        options?.onBatchComplete?.(batchMap);
      }

      const missingArticles = chunk.filter((art) => {
        const recordKey = getArticleKey(art);
        const mapKey = art.id?.trim() || art.pmid?.trim() || recordKey;
        const pmid = art.pmid?.trim();
        return !(
          batchMap.has(mapKey) ||
          batchMap.has(recordKey) ||
          (pmid ? batchMap.has(pmid) : false)
        );
      });

      const resolvedInChunk = chunk.length - missingArticles.length;
      if (resolvedInChunk > 0) {
        processedCount += resolvedInChunk;
        options?.onProgress?.(Math.min(processedCount, totalCount), totalCount);
      }

      if (missingArticles.length > 0 && !abortSignal?.aborted) {
        if (allowMissingRetry && missingArticles.length < chunk.length) {
          await evaluateChunkWithIsolation(missingArticles, false);
        } else {
          failedBatches += 1;
          for (const art of missingArticles) {
            failedArticleKeys.push(getArticleKey(art));
          }
          processedCount += missingArticles.length;
          options?.onProgress?.(Math.min(processedCount, totalCount), totalCount);
        }
      }
    } catch (err: unknown) {
      if (isExternalAbortError(err, abortSignal)) {
        aborted = true;
        throw err;
      }
      if (isFatalAuthErrorMessage(err)) {
        fatalError = err;
        throw err;
      }
      if (err instanceof Rob2JsonParseError && allowBisection && chunk.length > 2) {
        const mid = Math.ceil(chunk.length / 2);
        await evaluateChunkWithIsolation(chunk.slice(0, mid), allowMissingRetry, false);
        await evaluateChunkWithIsolation(chunk.slice(mid), allowMissingRetry, false);
        return;
      }
      failedBatches += 1;
      for (const art of chunk) {
        failedArticleKeys.push(getArticleKey(art));
      }
      processedCount += chunk.length;
      options?.onProgress?.(Math.min(processedCount, totalCount), totalCount);
      console.warn('[MeSHcraft RoB 2] Lot isolé en échec:', mapErrorToUserMessage(err));
    }
  };

  const worker = async (): Promise<void> => {
    while (nextChunkIndex < chunks.length) {
      if (abortSignal?.aborted || fatalError !== null) {
        if (abortSignal?.aborted) {
          aborted = true;
        }
        return;
      }
      const idx = nextChunkIndex++;
      if (idx >= chunks.length) break;
      await evaluateChunkWithIsolation(chunks[idx]);
    }
  };

  // Warm-up cache 30 min sur le lot 0 avant de lancer la concurrence sur les lots suivants
  if (chunks.length >= 2 && concurrency > 1) {
    if (abortSignal?.aborted) {
      aborted = true;
      return {
        results,
        completedCount: results.size,
        failedBatches,
        failedArticleKeys,
        aborted: true
      };
    }
    nextChunkIndex = 1;
    await evaluateChunkWithIsolation(chunks[0]);
    if (abortSignal?.aborted || fatalError !== null) {
      if (abortSignal?.aborted) {
        aborted = true;
      }
      return {
        results,
        completedCount: results.size,
        failedBatches,
        failedArticleKeys,
        aborted: aborted || Boolean(abortSignal?.aborted)
      };
    }
  }

  const remainingChunks = chunks.length - nextChunkIndex;
  const workerCount = Math.min(concurrency, Math.max(0, remainingChunks));
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  return {
    results,
    completedCount: results.size,
    failedBatches,
    failedArticleKeys,
    aborted: aborted || Boolean(abortSignal?.aborted)
  };
}
