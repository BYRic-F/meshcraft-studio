import {
  queryPubMedRust as queryPubMedLive,
  type CritiqueReport,
  type MeshDescriptorItem,
  type PicoAxisRoleRust
} from '../rustEngineService';
import type {
  StructuredAxis,
  CompiledAxisInventory,
  InnClassExpansionEntry,
  InnExpansionMeta
} from '../../types/structuredQuery';
import type { PreviousAuditContext, PicoSemanticQualifications } from '../localAiService';

export interface PicoInputs {
  p: string;
  i: string;
  c: string;
  o: string;
  not?: string;
}

export interface PipelineSettings {
  approach?: 'pico' | 'peco';
  strategy?: 'sensitive' | 'balanced' | 'specific';
  useTruncation?: boolean;
  noExplode?: boolean;
  excludeEmbaseConferenceAbstracts?: boolean;
  filters?: string[];
  qualifiers?: string[];
  screeningMode?: 'sample' | 'all';
  activePico?: {
    p: boolean;
    i: boolean;
    c: boolean;
    o: boolean;
    not: boolean;
  };
  qualifications?: PicoSemanticQualifications;
  previousAudit?: PreviousAuditContext;
  dateRange?: {
    enabled?: boolean;
    startYear?: number | string;
    endYear?: number | string;
    startDate?: string;
    endDate?: string;
  };
}

export interface MappedBlock {
  picoType: 'P' | 'I' | 'C' | 'O' | 'NOT';
  readonly active?: boolean;
  originalText: string;
  descriptor: string;
  meshId: string;
  descriptors: MeshDescriptorItem[];
  entryTerms: string[];
  readonly expandedInnTerms?: readonly string[];
  readonly innExpansionMeta?: InnExpansionMeta;
  readonly innExpansionsByClass?: Readonly<Record<string, InnClassExpansionEntry>>;
  readonly attachedPharmaClassKeys?: readonly string[];
  truncationTerms?: string[];
  selectedQualifiers?: string[];
  allowedSubheadings?: string[];
  axisRole?: PicoAxisRoleRust;
  impliedSubheadings?: string[];
  isPharmacologicalSubstance?: boolean;
  unresolvedMeshTerms?: readonly string[];
  readonly structuredAxis?: StructuredAxis;
  readonly descriptorMetadata?: Readonly<Record<string, MeshDescriptorItem>> | ReadonlyMap<string, MeshDescriptorItem>;
}

const VALID_RUST_AXIS_ROLES = new Set<PicoAxisRoleRust>([
  'pathology_outcome',
  'drug_inn_list',
  'therapeutic_class',
  'generic_intervention',
  'population',
  'comparator',
  'exclusion'
]);

export function normalizeToRustAxisRole(
  picoType: 'P' | 'I' | 'C' | 'O' | 'NOT',
  rawRole?: string
): PicoAxisRoleRust {
  if (rawRole && VALID_RUST_AXIS_ROLES.has(rawRole as PicoAxisRoleRust)) {
    return rawRole as PicoAxisRoleRust;
  }
  switch (picoType) {
    case 'O':
      return 'pathology_outcome';
    case 'P':
      return 'population';
    case 'C':
      return 'comparator';
    case 'NOT':
      return 'exclusion';
    default:
      return 'generic_intervention';
  }
}

export interface PipelineExecutionResult {
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly lastCountedPubMedQuery?: string;
  readonly picoFingerprint?: string;
  readonly mappedBlocks: MappedBlock[];
  readonly structuredAxes: StructuredAxis[];
  readonly compiledInventory: CompiledAxisInventory[];
  readonly droppedComparatorReason?: 'passive_comparator' | 'unresolved_mesh';
  readonly liveResult: Awaited<ReturnType<typeof queryPubMedLive>>;
  readonly usedFallback: boolean;
  readonly critiqueReport: CritiqueReport;
}

export interface LocalQuerySyncPayload {
  readonly mappedBlocks: MappedBlock[];
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly compiledInventory?: CompiledAxisInventory[];
}

export function normalizeSearchStrategy(
  strategy?: 'sensitive' | 'balanced' | 'specific' | string
): 'balanced' | 'specific' {
  return strategy === 'specific' ? 'specific' : 'balanced';
}

export function normalizeLegacyPicoFingerprint(
  fingerprint?: string
): string | undefined {
  if (!fingerprint) return fingerprint;
  return fingerprint.replace(/"strategy"\s*:\s*"sensitive"/g, '"strategy":"balanced"');
}

/**
 * Construit une copie complète et normalisée des paramètres de compilation pipeline
 * en préservant explicitement `approach` et toutes les options actives.
 */
export function buildEffectivePipelineSettings(settings?: PipelineSettings): PipelineSettings {
  return {
    ...(settings?.approach ? { approach: settings.approach } : {}),
    strategy: normalizeSearchStrategy(settings?.strategy),
    useTruncation: settings?.useTruncation ?? true,
    ...(settings?.noExplode !== undefined ? { noExplode: settings.noExplode } : {}),
    ...(settings?.excludeEmbaseConferenceAbstracts !== undefined
      ? { excludeEmbaseConferenceAbstracts: Boolean(settings.excludeEmbaseConferenceAbstracts) }
      : {}),
    ...(settings?.filters ? { filters: [...settings.filters] } : {}),
    ...(settings?.qualifiers ? { qualifiers: [...settings.qualifiers] } : {}),
    ...(settings?.dateRange ? { dateRange: { ...settings.dateRange } } : {}),
    ...(settings?.activePico ? { activePico: { ...settings.activePico } } : {}),
    ...(settings?.qualifications ? { qualifications: { ...settings.qualifications } } : {}),
    ...(settings?.screeningMode ? { screeningMode: settings.screeningMode } : {})
  };
}

/**
 * Calcule une empreinte déterministe du cadrage PICO/PECO et des paramètres de recherche
 * utilisés lors de la génération, afin de détecter toute désynchronisation Étape 1 → Étapes 2–4.
 */
export function computePicoGenerationFingerprint(
  picoInputs: PicoInputs,
  settings?: PipelineSettings
): string {
  const active = settings?.activePico;
  const normalizedActive = active
    ? {
        p: Boolean(active.p),
        i: Boolean(active.i),
        c: Boolean(active.c),
        o: Boolean(active.o),
        not: Boolean(active.not)
      }
    : { p: true, i: true, c: false, o: true, not: false };

  const normalizedFilters = Array.from(new Set((settings?.filters ?? []).map((f) => f.trim()))).sort();
  const normalizedQualifiers = Array.from(
    new Set((settings?.qualifiers ?? []).map((q) => q.trim()))
  ).sort();

  const dr = settings?.dateRange;
  const normalizedDateRange = {
    enabled: Boolean(dr?.enabled),
    startYear: String(dr?.startYear ?? '').trim(),
    endYear: String(dr?.endYear ?? '').trim(),
    startDate: (dr?.startDate || '').trim(),
    endDate: (dr?.endDate || '').trim()
  };

  return JSON.stringify({
    p: (picoInputs.p || '').trim(),
    i: (picoInputs.i || '').trim(),
    c: (picoInputs.c || '').trim(),
    o: (picoInputs.o || '').trim(),
    not: (picoInputs.not || '').trim(),
    activePico: normalizedActive,
    approach: settings?.approach ?? 'pico',
    strategy: normalizeSearchStrategy(settings?.strategy),
    useTruncation: settings?.useTruncation !== false,
    noExplode: Boolean(settings?.noExplode),
    filters: normalizedFilters,
    qualifiers: normalizedQualifiers,
    dateRange: normalizedDateRange
  });
}

/**
 * Indique si le résultat PubMed annonce des notices (`count > 0`) alors que l'échantillon
 * de titres (`articles`) est vide (ex. après invalidation locale ou restauration incomplète).
 */
export function hasMissingPubMedTitleSample(
  liveResult?: {
    readonly count?: number;
    readonly articles?: ReadonlyArray<unknown>;
  } | null
): boolean {
  return (liveResult?.count ?? 0) > 0 && (liveResult?.articles?.length ?? 0) === 0;
}

/**
 * Source de vérité unique pour savoir si le volume PubMed affiché est périmé par rapport
 * à l'équation PubMed actuellement active (ou privé de son échantillon de titres).
 */
export function isPubMedCountStaleForResult(
  resultData:
    | (Pick<PipelineExecutionResult, 'pubmedQuery' | 'lastCountedPubMedQuery'> & {
        readonly liveResult?: {
          readonly count?: number;
          readonly articles?: ReadonlyArray<unknown>;
        } | null;
      })
    | null
    | undefined
): boolean {
  if (!resultData) return false;
  const currentQuery = (resultData.pubmedQuery || '').trim();
  if (!currentQuery) return true;
  if (hasMissingPubMedTitleSample(resultData.liveResult)) {
    return true;
  }
  const countedQuery = (resultData.lastCountedPubMedQuery || '').trim();
  return currentQuery !== countedQuery;
}

/**
 * Détermine si un recalcul PubMed sur `normalizedNewQuery` invalide le corpus déjà chargé
 * en Étape 3. Préserve intégralement le corpus/RoB sur un aller-retour `Q1 -> Q2 -> Q1`
 * lorsque `hydratedQuery` correspond toujours exactement à `normalizedNewQuery`.
 */
export function shouldInvalidateScreeningForPubMedUpdate(params: {
  readonly lastCountedQuery: string;
  readonly hydratedQuery: string;
  readonly normalizedNewQuery: string;
}): boolean {
  const trimmedHydrated = params.hydratedQuery.trim();
  const trimmedNew = params.normalizedNewQuery.trim();
  if (trimmedHydrated.length > 0 && trimmedHydrated === trimmedNew) {
    return false;
  }
  return (
    params.lastCountedQuery.trim() !== trimmedNew ||
    (trimmedHydrated.length > 0 && trimmedHydrated !== trimmedNew)
  );
}

/**
 * Détermine si un commit d'affinage AST doit réinitialiser le corpus/RoB Étapes 3–4.
 * Un patch sans opération appliquée (`appliedOpsCount === 0`) ou sans changement effectif
 * de l'équation compilée (`queryChanged === false`) ne vide pas le corpus.
 */
export function shouldResetScreeningAfterPatchCommit(
  queryChanged?: boolean,
  appliedOpsCount?: number
): boolean {
  if (appliedOpsCount !== undefined && appliedOpsCount <= 0) {
    return false;
  }
  return queryChanged !== false;
}

export interface WizardStepAccessState {
  readonly hasResults: boolean;
  readonly isGenerating: boolean;
  readonly isPicoStale: boolean;
  readonly isPubMedCountStale: boolean;
  readonly isUpdatingQuery: boolean;
  readonly isRefiningAudit?: boolean;
  readonly currentStep?: 1 | 2 | 3 | 4;
}

/**
 * Règle canonique d'accessibilité des 4 étapes du parcours :
 * - Étape 1 : toujours accessible hors génération / affinage en cours.
 * - Étape 2 : accessible dès que des résultats existent et que le PICO n'est pas périmé.
 * - Étapes 3 et 4 : verrouillées tant que le volume PubMed est périmé (`isPubMedCountStale`)
 *   ou qu'un recomptage est en cours (`isUpdatingQuery`), sans jamais déclencher de recomptage silencieux.
 */
export function canAccessWizardStep(
  targetStep: 1 | 2 | 3 | 4,
  state: WizardStepAccessState
): boolean {
  if (state.isGenerating) {
    return targetStep === 1 && state.currentStep === 1;
  }
  if (state.isRefiningAudit) {
    return false;
  }
  if (targetStep === 1) {
    return true;
  }
  if (!state.hasResults || state.isPicoStale) {
    return false;
  }
  if (targetStep === 2) {
    return true;
  }
  return !state.isPubMedCountStale && !state.isUpdatingQuery;
}

/**
 * Source de vérité unique pour savoir si un `MappedBlock` est actif dans l'équation compilée.
 * L'absence de `active` vaut `true` (rétrocompatibilité D1/IndexedDB et tests existants).
 */
export function isMappedBlockActive(
  block: Pick<MappedBlock, 'active' | 'structuredAxis'>
): boolean {
  return block.active !== false && block.structuredAxis?.active !== false;
}

/**
 * Calcule la valeur de `loadedQueryRef` lors d'un changement de session de revue (`reviewSessionId`).
 * Réinitialise systématiquement à `''` lorsqu'aucun corpus hydraté n'est présent pour la nouvelle
 * session, afin qu'une nouvelle revue partageant la même `pubmedQuery` ne reste jamais bloquée
 * sur un corpus vide.
 */
export function resolveSessionLoadedQueryReset(
  hydratedForQuery?: string,
  loadedArticleCount = 0
): string {
  const trimmedHydrated = (hydratedForQuery || '').trim();
  if (trimmedHydrated && loadedArticleCount > 0) {
    return trimmedHydrated;
  }
  return '';
}

/**
 * Détermine si une génération lancée depuis l'Étape 1 correspond à une nouvelle revue
 * (`!isRefinementFallback`) et nettoie alors `previousAudit` pour éviter toute contamination
 * d'état d'une revue précédente.
 */
export function resolveFreshReviewSettings(
  settings: PipelineSettings,
  isRefinementFallback: boolean
): { readonly nextSettings: PipelineSettings; readonly shouldResetReviewIdentity: boolean } {
  if (isRefinementFallback) {
    return {
      nextSettings: settings,
      shouldResetReviewIdentity: false
    };
  }
  return {
    nextSettings: settings.previousAudit
      ? { ...settings, previousAudit: undefined }
      : settings,
    shouldResetReviewIdentity: true
  };
}

/**
 * Applique le rapport d'audit IA manuel (`handleRunManualAiAudit`) sur `resultData`
 * en préservant strictement les blocs MeSH, les équations 3 bases et le comptage PubMed actifs.
 */
export function applyManualAiAuditReportToResult(
  prev: PipelineExecutionResult,
  critiqueReport: CritiqueReport
): PipelineExecutionResult {
  return {
    ...prev,
    critiqueReport
  };
}

/**
 * Calcule une empreinte déterministe de l'équation PubMed courante et des paramètres
 * d'axes/filtres afin d'éviter de relancer en boucle `aiProposeQueryPatch` après un patch nul.
 */
export function computeRefinementStateFingerprint(
  pubmedQuery: string,
  settings: PipelineSettings
): string {
  const normalizedQuery = (pubmedQuery || '').trim().replace(/\s+/g, ' ');
  const activePico = settings.activePico || { p: true, i: true, c: false, o: true, not: false };
  const dateRange = settings.dateRange;
  return JSON.stringify({
    pubmedQuery: normalizedQuery,
    strategy: normalizeSearchStrategy(settings.strategy),
    useTruncation: settings.useTruncation !== false,
    noExplode: Boolean(settings.noExplode),
    filters: [...(settings.filters || [])].sort(),
    qualifiers: [...(settings.qualifiers || [])].sort(),
    activePico: {
      p: Boolean(activePico.p),
      i: Boolean(activePico.i),
      c: Boolean(activePico.c),
      o: Boolean(activePico.o),
      not: Boolean(activePico.not)
    },
    dateRange: dateRange?.enabled
      ? {
          enabled: true,
          startYear: String(dateRange.startYear ?? ''),
          endYear: String(dateRange.endYear ?? ''),
          startDate: dateRange.startDate || '',
          endDate: dateRange.endDate || ''
        }
      : { enabled: false }
  });
}

/**
 * Calcule la nouvelle valeur de `lastNoOpPatchFingerprint` après un commit d'affinage :
 * - si `queryChanged === false` (commit no-op après résolution NLM / fusion / compilation),
 *   verrouille immédiatement l'empreinte de l'état courant (« Stratégie stabilisée ») ;
 * - si `queryChanged === true`, réinitialise le verrou (`null`).
 */
export function resolvePostCommitNoOpFingerprint(params: {
  readonly queryChanged: boolean;
  readonly nextPubmedQuery: string;
  readonly nextSettings: PipelineSettings;
}): string | null {
  if (!params.queryChanged) {
    return computeRefinementStateFingerprint(params.nextPubmedQuery, params.nextSettings);
  }
  return null;
}

/**
 * Détermine si une relance manuelle de l'audit IA doit préserver la mémoire cumulative
 * (`previousAudit`) ou repartir d'un audit neuf (équation / filtre modifié manuellement).
 */
export function resolveManualAuditContext(params: {
  readonly isAiAuditStale: boolean;
  readonly currentFingerprint: string;
  readonly previousAudit?: PreviousAuditContext;
}): {
  readonly previousAuditToUse: PreviousAuditContext | undefined;
  readonly shouldResetPreviousAudit: boolean;
  readonly shouldResetNoOpFingerprint: boolean;
} {
  const canPreserve =
    !params.isAiAuditStale &&
    Boolean(params.previousAudit) &&
    Boolean(params.previousAudit?.lastAuditedFingerprint) &&
    params.currentFingerprint === params.previousAudit?.lastAuditedFingerprint;

  if (canPreserve) {
    return {
      previousAuditToUse: params.previousAudit,
      shouldResetPreviousAudit: false,
      shouldResetNoOpFingerprint: false
    };
  }

  return {
    previousAuditToUse: undefined,
    shouldResetPreviousAudit: Boolean(params.previousAudit),
    shouldResetNoOpFingerprint: true
  };
}

function lastDayOfMonthUtc(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseFlexiblePubmedDateParts(
  rawDate: string,
  bound: 'start' | 'end'
): { readonly year: number; readonly month: number; readonly day: number } | null {
  const trimmed = rawDate.trim();
  if (!trimmed) return null;

  if (/^\d{4}$/.test(trimmed)) {
    const year = Number.parseInt(trimmed, 10);
    return bound === 'end' ? { year, month: 12, day: 31 } : { year, month: 1, day: 1 };
  }

  const ymMatch = /^(\d{4})[/-](\d{1,2})$/.exec(trimmed);
  if (ymMatch) {
    const year = Number.parseInt(ymMatch[1], 10);
    const month = Number.parseInt(ymMatch[2], 10);
    if (month < 1 || month > 12) return null;
    const day = bound === 'end' ? lastDayOfMonthUtc(year, month) : 1;
    return { year, month, day };
  }

  const ymdMatch = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(trimmed);
  if (ymdMatch) {
    const year = Number.parseInt(ymdMatch[1], 10);
    const month = Number.parseInt(ymdMatch[2], 10);
    const day = Number.parseInt(ymdMatch[3], 10);
    if (month < 1 || month > 12) return null;
    const maxDay = lastDayOfMonthUtc(year, month);
    if (day < 1 || day > maxDay) return null;
    return { year, month, day };
  }

  const dmyMatch = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(trimmed);
  if (dmyMatch) {
    const day = Number.parseInt(dmyMatch[1], 10);
    const month = Number.parseInt(dmyMatch[2], 10);
    const year = Number.parseInt(dmyMatch[3], 10);
    if (month < 1 || month > 12) return null;
    const maxDay = lastDayOfMonthUtc(year, month);
    if (day < 1 || day > maxDay) return null;
    return { year, month, day };
  }

  return null;
}

export function toEmbaseDate(isoOrSlashDate: string, bound: 'start' | 'end' = 'start'): string {
  const parsed = parseFlexiblePubmedDateParts(isoOrSlashDate, bound);
  if (!parsed) {
    return '';
  }
  const dd = String(parsed.day).padStart(2, '0');
  const mm = String(parsed.month).padStart(2, '0');
  const yyyy = String(parsed.year).padStart(4, '0');
  return `${dd}-${mm}-${yyyy}`;
}

function formatYmdSlash(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

function normalizeStartBoundForSearch(rawStart: string): string {
  const parsed = parseFlexiblePubmedDateParts(rawStart, 'start');
  if (parsed) {
    return `${String(parsed.year).padStart(4, '0')}/${String(parsed.month).padStart(2, '0')}/${String(parsed.day).padStart(2, '0')}`;
  }
  const clean = rawStart.trim().replace(/-/g, '/');
  if (/^\d{4}$/.test(clean)) return `${clean}/01/01`;
  return clean;
}

function normalizeEndBoundForSearch(rawEnd: string): string {
  const parsed = parseFlexiblePubmedDateParts(rawEnd, 'end');
  if (parsed) {
    return `${String(parsed.year).padStart(4, '0')}/${String(parsed.month).padStart(2, '0')}/${String(parsed.day).padStart(2, '0')}`;
  }
  const clean = rawEnd.trim().replace(/-/g, '/');
  if (/^\d{4}$/.test(clean)) return `${clean}/12/31`;
  return clean;
}

export interface EffectiveDateBounds {
  readonly enabled: boolean;
  readonly isLast5Years: boolean;
  readonly pubmedStart: string | null;
  readonly pubmedEnd: string | null;
  readonly embaseStart: string | null;
  readonly embaseEnd: string | null;
  readonly prosperoStartLabel: string | null;
  readonly prosperoEndLabel: string | null;
  readonly prosperoSummary: string;
}

/**
 * Calcule de façon déterministe et partagée les bornes de dates effectives pour PubMed,
 * Embase.com et PROSPERO (sans aucune date codée en dur).
 */
export function resolveEffectiveDateBounds(
  dateRange?: PipelineSettings['dateRange'],
  filters?: readonly string[],
  referenceDate: Date = new Date()
): EffectiveDateBounds {
  const todayYmd = formatYmdSlash(referenceDate);

  if (dateRange?.enabled === true) {
    const rawStartDate = (dateRange.startDate || '').trim();
    const rawStartYear =
      dateRange.startYear !== undefined && String(dateRange.startYear).trim()
        ? String(dateRange.startYear).trim()
        : '';
    const rawEndDate = (dateRange.endDate || '').trim();
    const rawEndYear =
      dateRange.endYear !== undefined && String(dateRange.endYear).trim()
        ? String(dateRange.endYear).trim()
        : '';

    const searchStartInput = rawStartDate || rawStartYear;
    const searchEndInput = rawEndDate || rawEndYear;

    if (searchStartInput || searchEndInput) {
      const pubmedStart = searchStartInput
        ? normalizeStartBoundForSearch(searchStartInput)
        : '1800/01/01';
      const pubmedEnd = searchEndInput
        ? normalizeEndBoundForSearch(searchEndInput)
        : '3000/12/31';
      const embaseStart = toEmbaseDate(pubmedStart, 'start');
      const embaseEnd = searchEndInput
        ? toEmbaseDate(pubmedEnd, 'end')
        : toEmbaseDate(todayYmd, 'end');
      const prosperoStartLabel = searchStartInput || 'from inception';
      const prosperoEndLabel = searchEndInput || 'up to date of searching';

      return {
        enabled: true,
        isLast5Years: false,
        pubmedStart,
        pubmedEnd,
        embaseStart,
        embaseEnd,
        prosperoStartLabel,
        prosperoEndLabel,
        prosperoSummary: `Date restrictions applied: start = ${prosperoStartLabel}; end = ${prosperoEndLabel}`
      };
    }
  }

  if (filters?.includes('last5')) {
    const fiveYearsAgo = new Date(referenceDate.getTime());
    fiveYearsAgo.setUTCFullYear(fiveYearsAgo.getUTCFullYear() - 5);
    const fiveYearsAgoYmd = formatYmdSlash(fiveYearsAgo);

    return {
      enabled: true,
      isLast5Years: true,
      pubmedStart: fiveYearsAgoYmd,
      pubmedEnd: todayYmd,
      embaseStart: toEmbaseDate(fiveYearsAgoYmd),
      embaseEnd: toEmbaseDate(todayYmd),
      prosperoStartLabel: 'last 5 years',
      prosperoEndLabel: 'up to date of searching',
      prosperoSummary: 'Date restrictions applied: last 5 years'
    };
  }

  return {
    enabled: false,
    isLast5Years: false,
    pubmedStart: null,
    pubmedEnd: null,
    embaseStart: null,
    embaseEnd: null,
    prosperoStartLabel: null,
    prosperoEndLabel: null,
    prosperoSummary: 'There are no search date restrictions'
  };
}
