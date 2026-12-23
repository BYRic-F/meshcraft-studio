import type { CompiledAxisInventory, StructuredAxis } from '../../types/structuredQuery';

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
