/**
 * Moteur déterministe d'évaluation du risque de biais (RoB 2 ITT & ROBINS-I 7 domaines).
 *
 * - 100 % TypeScript pur, sans effet de bord ni dépendance externe.
 * - RoB 2 (Effect of assignment to intervention / ITT — Sterne et al. BMJ 2019) :
 *   22 questions de signalisation officielles + arbres de décision Cochrane exacts D1–D5.
 * - ROBINS-I structuré (études non randomisées / PECO) :
 *   7 domaines officiels + 17 questions de signalisation pivots + échelle 5 niveaux.
 * - Aucun nom de propriété contenant `token`, `key`, `secret` ou `password` (compatibilité `stripSensitiveKeys`).
 */

export type SignalingAnswer = 'Y' | 'PY' | 'PN' | 'N' | 'NI';
export type RobToolKind = 'rob2' | 'robins_i';
export type RobSourceType = 'abstract' | 'fulltext_pdf' | 'fulltext_pmc' | 'manual';
export type Rob2DomainRating = 'low' | 'moderate' | 'high';
export type RobinsIJudgment = 'low' | 'moderate' | 'serious' | 'critical' | 'ni';

export type Rob2DomainId = 'd1' | 'd2' | 'd3' | 'd4' | 'd5';
export type RobinsIDomainId = 'd1' | 'd2' | 'd3' | 'd4' | 'd5' | 'd6' | 'd7';

export interface SignalingQuestionResponse {
  readonly id: string;
  readonly answer: SignalingAnswer;
  readonly quote?: string;
  readonly page?: number | null;
  readonly locationLabel?: string;
  readonly manualOverride?: boolean;
}

export interface RobDomainOverride {
  readonly judgment: string;
  readonly reason?: string;
  readonly updatedAt?: string;
}

export interface StudyExtractedMatrixData {
  readonly sampleSize?: string;
  readonly populationSetting?: string;
  readonly interventionRegimen?: string;
  readonly comparatorRegimen?: string;
  readonly followUpDuration?: string;
  readonly primaryOutcomeResult?: string;
  readonly keyAdverseEvents?: string;
  readonly fundingAndCoi?: string;
  readonly pages?: Readonly<Partial<Record<string, number | null>>>;
  readonly sectionLabels?: Readonly<Partial<Record<string, string>>>;
}

export interface StudyPdfMetadata {
  readonly fileName: string;
  readonly pageCount: number;
  readonly sha256: string;
  readonly charCount: number;
  readonly truncated?: boolean;
  readonly extractedAt: string;
  readonly pmcid?: string;
  readonly imageOnlyTableCount?: number;
}

export interface RobinsIDomainRatings {
  readonly d1: RobinsIJudgment;
  readonly d2: RobinsIJudgment;
  readonly d3: RobinsIJudgment;
  readonly d4: RobinsIJudgment;
  readonly d5: RobinsIJudgment;
  readonly d6: RobinsIJudgment;
  readonly d7: RobinsIJudgment;
  readonly overall: RobinsIJudgment;
}

export interface SignalingQuestionDefinition {
  readonly id: string;
  readonly domain: Rob2DomainId | RobinsIDomainId;
  readonly labelFr: string;
  readonly labelEn: string;
}

export interface RobDomainDefinition {
  readonly id: Rob2DomainId | RobinsIDomainId;
  readonly shortLabelFr: string;
  readonly shortLabelEn: string;
  readonly fullLabelFr: string;
  readonly fullLabelEn: string;
}

export const ROB2_DOMAINS: readonly RobDomainDefinition[] = [
  {
    id: 'd1',
    shortLabelFr: 'D1 · Randomisation',
    shortLabelEn: 'D1 · Randomization',
    fullLabelFr: 'Biais lié au processus de randomisation',
    fullLabelEn: 'Bias arising from the randomization process'
  },
  {
    id: 'd2',
    shortLabelFr: 'D2 · Déviations (ITT)',
    shortLabelEn: 'D2 · Deviations (ITT)',
    fullLabelFr: 'Biais dû aux déviations par rapport aux interventions prévues (effet d\'assignation / ITT)',
    fullLabelEn: 'Bias due to deviations from intended interventions (effect of assignment / ITT)'
  },
  {
    id: 'd3',
    shortLabelFr: 'D3 · Données manquantes',
    shortLabelEn: 'D3 · Missing data',
    fullLabelFr: 'Biais dû aux données de résultat manquantes',
    fullLabelEn: 'Bias due to missing outcome data'
  },
  {
    id: 'd4',
    shortLabelFr: 'D4 · Mesure du critère',
    shortLabelEn: 'D4 · Outcome measurement',
    fullLabelFr: 'Biais dans la mesure du critère de jugement',
    fullLabelEn: 'Bias in measurement of the outcome'
  },
  {
    id: 'd5',
    shortLabelFr: 'D5 · Résultat rapporté',
    shortLabelEn: 'D5 · Reported result',
    fullLabelFr: 'Biais dans la sélection du résultat rapporté',
    fullLabelEn: 'Bias in selection of the reported result'
  }
];

/**
 * 22 questions de signalisation officielles Cochrane RoB 2 (Effect of assignment to intervention / ITT).
 */
export const ROB2_ITT_SIGNALING_QUESTIONS: readonly SignalingQuestionDefinition[] = [
  // D1 — Randomization process
  {
    id: '1.1',
    domain: 'd1',
    labelFr: 'La séquence d\'allocation était-elle aléatoire ?',
    labelEn: 'Was the allocation sequence random?'
  },
  {
    id: '1.2',
    domain: 'd1',
    labelFr: 'La séquence d\'allocation était-elle dissimulée jusqu\'à l\'inclusion et l\'assignation des participants ?',
    labelEn: 'Was the allocation sequence concealed until participants were enrolled and assigned to interventions?'
  },
  {
    id: '1.3',
    domain: 'd1',
    labelFr: 'Des différences initiales entre groupes suggèrent-elles un problème dans le processus de randomisation ?',
    labelEn: 'Did baseline differences between intervention groups suggest a problem with the randomization process?'
  },
  // D2 — Deviations from intended interventions (Effect of assignment / ITT)
  {
    id: '2.1',
    domain: 'd2',
    labelFr: 'Les participants connaissaient-ils leur intervention assignée durant l\'essai ?',
    labelEn: 'Were participants aware of their assigned intervention during the trial?'
  },
  {
    id: '2.2',
    domain: 'd2',
    labelFr: 'Les soignants et personnes délivrant les interventions connaissaient-ils l\'intervention assignée ?',
    labelEn: 'Were carers and people delivering the interventions aware of participants\' assigned intervention during the trial?'
  },
  {
    id: '2.3',
    domain: 'd2',
    labelFr: 'Des déviations par rapport à l\'intervention prévue sont-elles survenues du fait du contexte de l\'essai ?',
    labelEn: 'Were there deviations from the intended intervention that arose because of the trial context?'
  },
  {
    id: '2.4',
    domain: 'd2',
    labelFr: 'Ces déviations étaient-elles susceptibles d\'affecter le critère de jugement ?',
    labelEn: 'Were these deviations likely to have affected the outcome?'
  },
  {
    id: '2.5',
    domain: 'd2',
    labelFr: 'Ces déviations étaient-elles équilibrées entre les groupes ?',
    labelEn: 'Were these deviations from intended intervention balanced between groups?'
  },
  {
    id: '2.6',
    domain: 'd2',
    labelFr: 'Une analyse appropriée (ITT / mITT) a-t-elle été utilisée pour estimer l\'effet d\'assignation ?',
    labelEn: 'Was an appropriate analysis used to estimate the effect of assignment to intervention?'
  },
  {
    id: '2.7',
    domain: 'd2',
    labelFr: 'L\'absence d\'analyse dans le groupe randomisé pouvait-elle avoir un impact substantiel sur le résultat ?',
    labelEn: 'Was there potential for a substantial impact on the result of the failure to analyse participants in the group to which they were randomized?'
  },
  // D3 — Missing outcome data
  {
    id: '3.1',
    domain: 'd3',
    labelFr: 'Les données du critère de jugement étaient-elles disponibles pour tous (ou presque tous) les participants randomisés ?',
    labelEn: 'Were data for this outcome available for all, or nearly all, participants randomized?'
  },
  {
    id: '3.2',
    domain: 'd3',
    labelFr: 'Existe-t-il des preuves que le résultat n\'a pas été biaisé par les données manquantes ?',
    labelEn: 'Is there evidence that the result was not biased by missing outcome data?'
  },
  {
    id: '3.3',
    domain: 'd3',
    labelFr: 'L\'absence de données pouvait-elle dépendre de la valeur réelle du critère de jugement ?',
    labelEn: 'Could missingness in the outcome depend on its true value?'
  },
  {
    id: '3.4',
    domain: 'd3',
    labelFr: 'Est-il probable que l\'absence de données dépende de la valeur réelle du critère de jugement ?',
    labelEn: 'Is it likely that missingness in the outcome depended on its true value?'
  },
  // D4 — Measurement of the outcome
  {
    id: '4.1',
    domain: 'd4',
    labelFr: 'La méthode de mesure du critère de jugement était-elle inappropriée ?',
    labelEn: 'Was the method of measuring the outcome inappropriate?'
  },
  {
    id: '4.2',
    domain: 'd4',
    labelFr: 'La mesure ou l\'évaluation du critère de jugement pouvait-elle différer entre les groupes ?',
    labelEn: 'Could measurement or ascertainment of the outcome have differed between intervention groups?'
  },
  {
    id: '4.3',
    domain: 'd4',
    labelFr: 'Les évaluateurs du critère de jugement connaissaient-ils l\'intervention reçue par les participants ?',
    labelEn: 'Were outcome assessors aware of the intervention received by study participants?'
  },
  {
    id: '4.4',
    domain: 'd4',
    labelFr: 'L\'évaluation du critère de jugement pouvait-elle être influencée par la connaissance de l\'intervention reçue ?',
    labelEn: 'Could assessment of the outcome have been influenced by knowledge of intervention received?'
  },
  {
    id: '4.5',
    domain: 'd4',
    labelFr: 'Est-il probable que l\'évaluation du critère de jugement ait été influencée par la connaissance de l\'intervention ?',
    labelEn: 'Is it likely that assessment of the outcome was influenced by knowledge of intervention received?'
  },
  // D5 — Selection of the reported result
  {
    id: '5.1',
    domain: 'd5',
    labelFr: 'Les données ont-elles été analysées selon un plan d\'analyse pré-spécifié avant la levée d\'aveugle ?',
    labelEn: 'Were the data analysed in accordance with a pre-specified analysis plan finalized before unblinded outcome data were available?'
  },
  {
    id: '5.2',
    domain: 'd5',
    labelFr: 'Le résultat numérique rapporté est-il susceptible d\'avoir été sélectionné parmi plusieurs mesures éligibles du critère ?',
    labelEn: 'Is the numerical result likely to have been selected from multiple eligible outcome measurements within the outcome domain?'
  },
  {
    id: '5.3',
    domain: 'd5',
    labelFr: 'Le résultat numérique rapporté est-il susceptible d\'avoir été sélectionné parmi plusieurs analyses éligibles ?',
    labelEn: 'Is the numerical result likely to have been selected from multiple eligible analyses of the data?'
  }
];

export const ROBINS_I_DOMAINS: readonly RobDomainDefinition[] = [
  {
    id: 'd1',
    shortLabelFr: 'D1 · Confusion',
    shortLabelEn: 'D1 · Confounding',
    fullLabelFr: 'Biais dû aux facteurs de confusion',
    fullLabelEn: 'Bias due to confounding'
  },
  {
    id: 'd2',
    shortLabelFr: 'D2 · Sélection',
    shortLabelEn: 'D2 · Selection',
    fullLabelFr: 'Biais de sélection des participants dans l\'étude',
    fullLabelEn: 'Bias in selection of participants into the study'
  },
  {
    id: 'd3',
    shortLabelFr: 'D3 · Classification',
    shortLabelEn: 'D3 · Classification',
    fullLabelFr: 'Biais de classification des interventions ou expositions',
    fullLabelEn: 'Bias in classification of interventions or exposures'
  },
  {
    id: 'd4',
    shortLabelFr: 'D4 · Déviations',
    shortLabelEn: 'D4 · Deviations',
    fullLabelFr: 'Biais dû aux déviations par rapport aux interventions prévues',
    fullLabelEn: 'Bias due to deviations from intended interventions'
  },
  {
    id: 'd5',
    shortLabelFr: 'D5 · Données manquantes',
    shortLabelEn: 'D5 · Missing data',
    fullLabelFr: 'Biais dû aux données manquantes',
    fullLabelEn: 'Bias due to missing data'
  },
  {
    id: 'd6',
    shortLabelFr: 'D6 · Mesure du critère',
    shortLabelEn: 'D6 · Outcome measurement',
    fullLabelFr: 'Biais dans la mesure des critères de jugement',
    fullLabelEn: 'Bias in measurement of outcomes'
  },
  {
    id: 'd7',
    shortLabelFr: 'D7 · Résultat rapporté',
    shortLabelEn: 'D7 · Reported result',
    fullLabelFr: 'Biais dans la sélection du résultat rapporté',
    fullLabelEn: 'Bias in selection of the reported result'
  }
];

/**
 * 17 questions de signalisation pivots ROBINS-I couvrant les 7 domaines officiels.
 */
export const ROBINS_I_SIGNALING_QUESTIONS: readonly SignalingQuestionDefinition[] = [
  // D1 — Confounding
  {
    id: '1.1',
    domain: 'd1',
    labelFr: 'Existe-t-il un potentiel de confusion sur l\'effet de l\'intervention/exposition ?',
    labelEn: 'Is there potential for confounding of the effect of intervention/exposure in this study?'
  },
  {
    id: '1.2',
    domain: 'd1',
    labelFr: 'Une méthode d\'analyse appropriée a-t-elle contrôlé l\'ensemble des facteurs de confusion majeurs ?',
    labelEn: 'Did the authors use an appropriate analysis method that controlled for all important confounding domains?'
  },
  {
    id: '1.3',
    domain: 'd1',
    labelFr: 'Les facteurs de confusion majeurs ont-ils été mesurés de façon valide et fiable (sans ajustement post-intervention biaisé) ?',
    labelEn: 'Were important confounding domains measured validly and reliably without post-intervention distortion?'
  },
  // D2 — Selection of participants
  {
    id: '2.1',
    domain: 'd2',
    labelFr: 'La sélection des participants reposait-elle sur des caractéristiques observées après le début de l\'intervention/exposition ?',
    labelEn: 'Was selection of participants based on characteristics observed after the start of intervention/exposure?'
  },
  {
    id: '2.2',
    domain: 'd2',
    labelFr: 'Le début du suivi et le début de l\'intervention/exposition coïncidaient-ils pour la majorité des participants (absence de biais de temps immortel) ?',
    labelEn: 'Did start of follow-up and start of intervention/exposure coincide for most participants (no immortal time bias)?'
  },
  {
    id: '2.3',
    domain: 'd2',
    labelFr: 'En cas de biais de sélection potentiel, des techniques d\'ajustement appropriées ont-elles été appliquées ?',
    labelEn: 'Were appropriate adjustment techniques used to correct for potential selection bias?'
  },
  // D3 — Classification of interventions / exposures
  {
    id: '3.1',
    domain: 'd3',
    labelFr: 'Les groupes d\'intervention/exposition étaient-ils clairement définis et enregistrés au départ (sans recueil rétrospectif après événement) ?',
    labelEn: 'Were intervention/exposure groups clearly defined and recorded at start (not retrospectively after outcome)?'
  },
  {
    id: '3.2',
    domain: 'd3',
    labelFr: 'La classification de l\'intervention/exposition pouvait-elle être influencée par la connaissance ou le risque du critère de jugement ?',
    labelEn: 'Could classification of intervention/exposure status have been affected by knowledge or risk of the outcome?'
  },
  // D4 — Deviations from intended interventions
  {
    id: '4.1',
    domain: 'd4',
    labelFr: 'Y a-t-il eu des déviations par rapport à l\'intervention prévue au-delà de la pratique clinique habituelle ?',
    labelEn: 'Were there deviations from the intended intervention beyond what would be expected in usual practice?'
  },
  {
    id: '4.2',
    domain: 'd4',
    labelFr: 'Les co-interventions importantes étaient-elles équilibrées entre les groupes (ou contrôlées dans l\'analyse) ?',
    labelEn: 'Were important co-interventions balanced across groups or appropriately controlled in analysis?'
  },
  // D5 — Missing data
  {
    id: '5.1',
    domain: 'd5',
    labelFr: 'Les données de suivi/critère étaient-elles disponibles pour presque tous les participants, avec proportions comparables entre groupes ?',
    labelEn: 'Were outcome data available for nearly all participants with comparable missingness across groups?'
  },
  {
    id: '5.2',
    domain: 'd5',
    labelFr: 'Des participants ont-ils été exclus en raison de données manquantes sur l\'exposition ou des covariables clés ?',
    labelEn: 'Were participants excluded due to missing data on intervention/exposure status or key variables?'
  },
  {
    id: '5.3',
    domain: 'd5',
    labelFr: 'La robustesse des résultats aux données manquantes a-t-elle été démontrée (imputation multiple, analyses de sensibilité) ?',
    labelEn: 'Is there evidence that results were robust to missing data (e.g. multiple imputation or sensitivity analyses)?'
  },
  // D6 — Measurement of outcomes
  {
    id: '6.1',
    domain: 'd6',
    labelFr: 'La mesure du critère de jugement pouvait-elle être influencée par la connaissance de l\'intervention/exposition reçue ?',
    labelEn: 'Could the outcome measure have been influenced by knowledge of the intervention/exposure received?'
  },
  {
    id: '6.2',
    domain: 'd6',
    labelFr: 'Les méthodes de mesure du critère étaient-elles comparables entre groupes sans erreur systématique liée à l\'exposition ?',
    labelEn: 'Were methods of outcome assessment comparable across groups without systematic exposure-related error?'
  },
  // D7 — Selection of the reported result
  {
    id: '7.1',
    domain: 'd7',
    labelFr: 'L\'estimation rapportée est-elle exempte de sélection parmi plusieurs mesures ou analyses multiples ?',
    labelEn: 'Is the reported effect estimate unlikely to be selected from multiple outcome measurements or analyses?'
  },
  {
    id: '7.2',
    domain: 'd7',
    labelFr: 'L\'analyse est-elle cohérente avec un protocole pré-enregistré ou un plan d\'analyse statistique pré-spécifié ?',
    labelEn: 'Was the analysis consistent with a pre-registered protocol or pre-specified statistical analysis plan?'
  }
];

function isYes(a: SignalingAnswer): boolean {
  return a === 'Y' || a === 'PY';
}

function isNo(a: SignalingAnswer): boolean {
  return a === 'N' || a === 'PN';
}

function isNi(a: SignalingAnswer): boolean {
  return a === 'NI';
}

function normalizeAnswersMap(
  answers: readonly SignalingQuestionResponse[] | Readonly<Record<string, SignalingAnswer>>
): Readonly<Record<string, SignalingAnswer>> {
  const map: Record<string, SignalingAnswer> = {};
  if (Array.isArray(answers)) {
    for (const item of answers) {
      if (item && typeof item.id === 'string' && item.id.trim()) {
        map[item.id.trim()] = item.answer;
      }
    }
    return map;
  }
  const obj = answers as Readonly<Record<string, SignalingAnswer>>;
  for (const [id, ans] of Object.entries(obj)) {
    if (id.trim()) {
      map[id.trim()] = ans;
    }
  }
  return map;
}

function getAnswer(map: Readonly<Record<string, SignalingAnswer>>, id: string): SignalingAnswer {
  return map[id] ?? 'NI';
}

function parseRob2Override(override?: RobDomainOverride): Rob2DomainRating | null {
  if (!override) return null;
  const val = String(override.judgment || '').trim().toLowerCase();
  if (val === 'low' || val === 'moderate' || val === 'high') {
    return val;
  }
  return null;
}

function parseRobinsIOverride(override?: RobDomainOverride): RobinsIJudgment | null {
  if (!override) return null;
  const val = String(override.judgment || '').trim().toLowerCase();
  if (val === 'low' || val === 'moderate' || val === 'serious' || val === 'critical' || val === 'ni') {
    return val;
  }
  return null;
}

// ============================================================================
// ARBRES DE DÉCISION OFFICIELS COCHRANE RoB 2 (Effect of assignment / ITT)
// ============================================================================

export function computeRob2Domain1(map: Readonly<Record<string, SignalingAnswer>>): Rob2DomainRating {
  const q11 = getAnswer(map, '1.1');
  const q12 = getAnswer(map, '1.2');
  const q13 = getAnswer(map, '1.3');

  if (isNo(q12)) return 'high';
  if (isYes(q12)) {
    if ((isYes(q11) || isNi(q11)) && !isYes(q13)) {
      return 'low';
    }
    return 'moderate';
  }
  // q12 === 'NI'
  if (isYes(q13) || isNo(q11)) {
    return 'high';
  }
  return 'moderate';
}

export function computeRob2Domain2Itt(map: Readonly<Record<string, SignalingAnswer>>): Rob2DomainRating {
  const q21 = getAnswer(map, '2.1');
  const q22 = getAnswer(map, '2.2');
  const q23 = getAnswer(map, '2.3');
  const q24 = getAnswer(map, '2.4');
  const q25 = getAnswer(map, '2.5');
  const q26 = getAnswer(map, '2.6');
  const q27 = getAnswer(map, '2.7');

  // Part 1 : deviations arising because of trial context (2.1–2.5)
  let part1: Rob2DomainRating;
  if (isNo(q21) && isNo(q22)) {
    part1 = 'low';
  } else if (isNo(q23)) {
    part1 = 'low';
  } else if (isNi(q23)) {
    part1 = 'moderate';
  } else {
    // q23 is Y/PY
    if (isNo(q24)) {
      part1 = 'moderate';
    } else if (isYes(q25)) {
      part1 = 'moderate';
    } else {
      part1 = 'high';
    }
  }

  // Part 2 : appropriate analysis for effect of assignment (2.6–2.7)
  let part2: Rob2DomainRating;
  if (isYes(q26)) {
    part2 = 'low';
  } else if (isNo(q27)) {
    part2 = 'moderate';
  } else {
    part2 = 'high';
  }

  if (part1 === 'high' || part2 === 'high') return 'high';
  if (part1 === 'moderate' || part2 === 'moderate') return 'moderate';
  return 'low';
}

export function computeRob2Domain3(map: Readonly<Record<string, SignalingAnswer>>): Rob2DomainRating {
  const q31 = getAnswer(map, '3.1');
  const q32 = getAnswer(map, '3.2');
  const q33 = getAnswer(map, '3.3');
  const q34 = getAnswer(map, '3.4');

  if (isYes(q31)) return 'low';
  if (isYes(q32)) return 'low';
  if (isNo(q33)) return 'low';
  if (isNo(q34)) return 'moderate';
  // Évite la cascade de NI vers high lorsqu'aucune attrition problématique n'est documentée
  if (isNi(q31)) return 'moderate';
  if (isNi(q33) && !isYes(q34)) return 'moderate';
  return 'high';
}

export function computeRob2Domain4(map: Readonly<Record<string, SignalingAnswer>>): Rob2DomainRating {
  const q41 = getAnswer(map, '4.1');
  const q42 = getAnswer(map, '4.2');
  const q43 = getAnswer(map, '4.3');
  const q44 = getAnswer(map, '4.4');
  const q45 = getAnswer(map, '4.5');

  if (isYes(q41)) return 'high';
  if (isYes(q42)) return 'high';
  if (isNo(q43)) {
    return isNi(q42) ? 'moderate' : 'low';
  }
  if (isNo(q44)) {
    return isNi(q42) ? 'moderate' : 'low';
  }
  if (isNo(q45)) return 'moderate';
  return 'high';
}

export function computeRob2Domain5(map: Readonly<Record<string, SignalingAnswer>>): Rob2DomainRating {
  const q51 = getAnswer(map, '5.1');
  const q52 = getAnswer(map, '5.2');
  const q53 = getAnswer(map, '5.3');

  if (isYes(q52) || isYes(q53)) return 'high';
  if (isYes(q51) && isNo(q52) && isNo(q53)) return 'low';
  return 'moderate';
}

export interface Rob2ComputedEvaluation {
  readonly d1: Rob2DomainRating;
  readonly d2: Rob2DomainRating;
  readonly d3: Rob2DomainRating;
  readonly d4: Rob2DomainRating;
  readonly d5: Rob2DomainRating;
  readonly overall: Rob2DomainRating;
  readonly computedDomains: Readonly<Record<Rob2DomainId, Rob2DomainRating>>;
  readonly multipleSomeConcernsWarning: boolean;
}

export function evaluateRob2FromSignalingQuestions(
  answers: readonly SignalingQuestionResponse[] | Readonly<Record<string, SignalingAnswer>>,
  domainOverrides?: Readonly<Partial<Record<string, RobDomainOverride>>>
): Rob2ComputedEvaluation {
  const map = normalizeAnswersMap(answers);
  const computedDomains: Record<Rob2DomainId, Rob2DomainRating> = {
    d1: computeRob2Domain1(map),
    d2: computeRob2Domain2Itt(map),
    d3: computeRob2Domain3(map),
    d4: computeRob2Domain4(map),
    d5: computeRob2Domain5(map)
  };

  const d1 = parseRob2Override(domainOverrides?.d1) ?? computedDomains.d1;
  const d2 = parseRob2Override(domainOverrides?.d2) ?? computedDomains.d2;
  const d3 = parseRob2Override(domainOverrides?.d3) ?? computedDomains.d3;
  const d4 = parseRob2Override(domainOverrides?.d4) ?? computedDomains.d4;
  const d5 = parseRob2Override(domainOverrides?.d5) ?? computedDomains.d5;

  const domainList: readonly Rob2DomainRating[] = [d1, d2, d3, d4, d5];
  const hasHigh = domainList.includes('high');
  const moderateCount = domainList.filter((d) => d === 'moderate').length;
  const computedOverall: Rob2DomainRating = hasHigh
    ? 'high'
    : moderateCount > 0
      ? 'moderate'
      : 'low';
  const overall = parseRob2Override(domainOverrides?.overall) ?? computedOverall;
  const multipleSomeConcernsWarning = !hasHigh && moderateCount >= 3;

  return {
    d1,
    d2,
    d3,
    d4,
    d5,
    overall,
    computedDomains,
    multipleSomeConcernsWarning
  };
}

// ============================================================================
// ARBRES DE DÉCISION ROBINS-I STRUCTURÉS (7 DOMAINES, ÉCHELLE 5 NIVEAUX)
// ============================================================================

export function computeRobinsIDomain1(map: Readonly<Record<string, SignalingAnswer>>): RobinsIJudgment {
  const q11 = getAnswer(map, '1.1');
  const q12 = getAnswer(map, '1.2');
  const q13 = getAnswer(map, '1.3');

  if (isNo(q11)) return 'low';
  if (isNi(q11) && isNi(q12) && isNi(q13)) return 'ni';
  if (isYes(q11)) {
    // critical réservé à l'absence avérée de contrôle valide (1.2=N) ET mesure non fiable (1.3=N/PN)
    if (q12 === 'N' && isNo(q13)) return 'critical';
    if (isYes(q12) && isYes(q13)) return 'moderate';
    return 'serious';
  }
  // q11 === 'NI' (avec au moins 1.2 ou 1.3 renseigné)
  if (isNo(q12) || isNo(q13)) return 'serious';
  return 'moderate';
}

export function computeRobinsIDomain2(map: Readonly<Record<string, SignalingAnswer>>): RobinsIJudgment {
  const q21 = getAnswer(map, '2.1');
  const q22 = getAnswer(map, '2.2');
  const q23 = getAnswer(map, '2.3');

  if (isNo(q21) && isYes(q22)) return 'low';
  if (isNi(q21) && isNi(q22) && isNi(q23)) return 'ni';
  if (isYes(q21) && isNo(q22) && isNo(q23)) return 'critical';
  if (isYes(q21) || isNo(q22)) {
    return isYes(q23) ? 'moderate' : 'serious';
  }
  return 'moderate';
}

export function computeRobinsIDomain3(map: Readonly<Record<string, SignalingAnswer>>): RobinsIJudgment {
  const q31 = getAnswer(map, '3.1');
  const q32 = getAnswer(map, '3.2');

  if (isYes(q31) && isNo(q32)) return 'low';
  if (isNi(q31) && isNi(q32)) return 'ni';
  if (isNo(q31) && isYes(q32)) return 'critical';
  if (isNo(q31) || isYes(q32)) return 'serious';
  return 'moderate';
}

export function computeRobinsIDomain4(map: Readonly<Record<string, SignalingAnswer>>): RobinsIJudgment {
  const q41 = getAnswer(map, '4.1');
  const q42 = getAnswer(map, '4.2');

  if (isNo(q41) && isYes(q42)) return 'low';
  if (isNi(q41) && isNi(q42)) return 'ni';
  if (isYes(q41) && isNo(q42)) return 'critical';
  if (isYes(q41) || isNo(q42)) return 'serious';
  return 'moderate';
}

export function computeRobinsIDomain5(map: Readonly<Record<string, SignalingAnswer>>): RobinsIJudgment {
  const q51 = getAnswer(map, '5.1');
  const q52 = getAnswer(map, '5.2');
  const q53 = getAnswer(map, '5.3');

  if (isYes(q51) && isNo(q52)) return 'low';
  if (isNi(q51) && isNi(q52) && isNi(q53)) return 'ni';
  if (isNo(q51) && isYes(q52) && isNo(q53)) return 'critical';
  if (isNo(q51) || isYes(q52)) {
    return isYes(q53) ? 'moderate' : 'serious';
  }
  return 'moderate';
}

export function computeRobinsIDomain6(map: Readonly<Record<string, SignalingAnswer>>): RobinsIJudgment {
  const q61 = getAnswer(map, '6.1');
  const q62 = getAnswer(map, '6.2');

  if (isNo(q61) && isYes(q62)) return 'low';
  if (isNi(q61) && isNi(q62)) return 'ni';
  // critical réservé à une non-comparabilité manifeste et avérée (6.1=Y ET 6.2=N)
  if (q61 === 'Y' && q62 === 'N') return 'critical';
  if (isYes(q61) || isNo(q62)) return 'serious';
  return 'moderate';
}

export function computeRobinsIDomain7(map: Readonly<Record<string, SignalingAnswer>>): RobinsIJudgment {
  const q71 = getAnswer(map, '7.1');
  const q72 = getAnswer(map, '7.2');

  if (isYes(q71) && isYes(q72)) return 'low';
  if (isNi(q71) && isNi(q72)) return 'ni';
  if (isNo(q71) && isNo(q72)) return 'critical';
  if (isNo(q71)) return 'serious';
  if (isNo(q72) && isNi(q71)) return 'serious';
  return 'moderate';
}

/**
 * Agrégation globale officielle ROBINS-I :
 * `critical` > `serious` > `ni` (si >= 1 domaine `ni` sans `serious`/`critical`) > `moderate` > `low`.
 */
export function computeRobinsIOverallRating(
  domains: readonly RobinsIJudgment[]
): RobinsIJudgment {
  if (domains.length === 0) return 'ni';
  if (domains.includes('critical')) return 'critical';
  if (domains.includes('serious')) return 'serious';
  if (domains.includes('ni')) return 'ni';
  if (domains.includes('moderate')) return 'moderate';
  return 'low';
}

/**
 * Projeté rétrocompatible ROBINS-I -> échelle héritée `Rob2ArticleEvaluation.overall`.
 */
export function mapRobinsIToLegacyOverall(judgment: RobinsIJudgment): Rob2DomainRating {
  if (judgment === 'critical' || judgment === 'serious') return 'high';
  if (judgment === 'low') return 'low';
  return 'moderate';
}

export interface RobinsIComputedEvaluation extends RobinsIDomainRatings {
  readonly computedDomains: Readonly<Record<RobinsIDomainId, RobinsIJudgment>>;
  readonly legacyOverall: Rob2DomainRating;
}

export function evaluateRobinsIFromSignalingQuestions(
  answers: readonly SignalingQuestionResponse[] | Readonly<Record<string, SignalingAnswer>>,
  domainOverrides?: Readonly<Partial<Record<string, RobDomainOverride>>>
): RobinsIComputedEvaluation {
  const map = normalizeAnswersMap(answers);
  const computedDomains: Record<RobinsIDomainId, RobinsIJudgment> = {
    d1: computeRobinsIDomain1(map),
    d2: computeRobinsIDomain2(map),
    d3: computeRobinsIDomain3(map),
    d4: computeRobinsIDomain4(map),
    d5: computeRobinsIDomain5(map),
    d6: computeRobinsIDomain6(map),
    d7: computeRobinsIDomain7(map)
  };

  const d1 = parseRobinsIOverride(domainOverrides?.d1) ?? computedDomains.d1;
  const d2 = parseRobinsIOverride(domainOverrides?.d2) ?? computedDomains.d2;
  const d3 = parseRobinsIOverride(domainOverrides?.d3) ?? computedDomains.d3;
  const d4 = parseRobinsIOverride(domainOverrides?.d4) ?? computedDomains.d4;
  const d5 = parseRobinsIOverride(domainOverrides?.d5) ?? computedDomains.d5;
  const d6 = parseRobinsIOverride(domainOverrides?.d6) ?? computedDomains.d6;
  const d7 = parseRobinsIOverride(domainOverrides?.d7) ?? computedDomains.d7;

  const computedOverall = computeRobinsIOverallRating([d1, d2, d3, d4, d5, d6, d7]);
  const overall = parseRobinsIOverride(domainOverrides?.overall) ?? computedOverall;

  return {
    d1,
    d2,
    d3,
    d4,
    d5,
    d6,
    d7,
    overall,
    computedDomains,
    legacyOverall: mapRobinsIToLegacyOverall(overall)
  };
}
