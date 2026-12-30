/**
 * Service de persistance locale (IndexedDB natif) et d'export/import portable (.json)
 * pour la sauvegarde complète d'une revue systématique et l'auto-sauvegarde anti-F5.
 *
 * Conforme à GEMINI.md : zéro dépendance externe, typage TypeScript strict (zéro any),
 * aucune clé API ni identifiant sensible persisté ou exporté.
 */

import type { StructuredAxis, CompiledAxisInventory } from '../types/structuredQuery';
import {
  normalizeSearchStrategy,
  type PicoInputs,
  type PipelineSettings,
  type MappedBlock,
  type CritiqueReport
} from './multiAgentWorkflow';
import type { PubMedResponse } from './rustEngineService';
import type { ScreenedArticle } from './agentScreener';
import type { Rob2ArticleEvaluation } from './localAiService';
import type { ProsperoDraftRecord } from './prosperoService';
import {
  BibliographicSource,
  CANONICAL_SOURCE_ORDER,
  CanonicalStudyRecord,
  CorpusDeduplicationStats,
  SourceImportBatch,
  StudyIdentifiers,
  StudyRecordKind,
  buildCanonicalRecordId,
  extractFirstAuthorSurname,
  extractPubYear,
  inferRecordKindFromPubTypes,
  normalizeDoi,
  normalizeEmbaseId,
  normalizePmcId,
  normalizePmid,
  normalizeTitleForDedup,
  resolvePreferredUrl,
  sanitizeExternalUrl
} from './studyRecordTypes';

const DB_NAME = 'meshcraft_reviews_db';
const DB_VERSION = 1;
const STORE_NAME = 'reviews';
export const ACTIVE_DRAFT_ID = '__active_draft__';

export const MAX_IMPORT_FILE_SIZE_MB = 25;
export const MAX_IMPORT_FILE_SIZE_BYTES = MAX_IMPORT_FILE_SIZE_MB * 1024 * 1024;

export type ImportFileSizeCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly actualSizeMb: string;
      readonly maxSizeMb: number;
    };

/**
 * Vérifie que la taille d'un fichier importé (`.json`, `.ris`, `.nbib`, `.csv`, `.txt`)
 * respecte le plafond de sécurité avant tout chargement en mémoire via `file.text()`.
 */
export function validateImportFileSize(
  file: { readonly name: string; readonly size: number },
  maxBytes: number = MAX_IMPORT_FILE_SIZE_BYTES
): ImportFileSizeCheck {
  if (typeof file.size === 'number' && Number.isFinite(file.size) && file.size > maxBytes) {
    const actualSizeMb = (file.size / (1024 * 1024)).toFixed(1);
    const maxSizeMb = Math.round(maxBytes / (1024 * 1024));
    return {
      ok: false,
      fileName: file.name || 'fichier',
      actualSizeMb,
      maxSizeMb
    };
  }
  return { ok: true };
}

export type ReviewWizardStep = 1 | 2 | 3 | 4;

export interface SavedReviewSummary {
  readonly pubmedHits: number;
  readonly loadedArticlesCount: number;
  readonly screenedCount: number;
  readonly includedCount: number;
  readonly robAssessedCount: number;
}

export interface SavedReviewResultData {
  readonly mappedBlocks: MappedBlock[];
  readonly structuredAxes?: StructuredAxis[];
  readonly compiledInventory?: CompiledAxisInventory[];
  readonly pubmedQuery: string;
  readonly embaseQuery: string;
  readonly cochraneQuery: string;
  readonly lastCountedPubMedQuery?: string;
  readonly picoFingerprint?: string;
  readonly liveResult: PubMedResponse;
  readonly critiqueReport: CritiqueReport;
  readonly usedFallback?: boolean;
  readonly droppedComparatorReason?: 'passive_comparator' | 'unresolved_mesh';
}

export interface SavedReviewSnapshot {
  readonly schemaVersion: 1 | 2;
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly wizardStep: ReviewWizardStep;
  readonly summary: SavedReviewSummary;
  readonly picoInputs: PicoInputs;
  readonly rawClinicalQuestion?: string;
  readonly searchSettings: PipelineSettings;
  readonly resultData: SavedReviewResultData | null;
  readonly refinementCount: number;
  readonly screenedArticles: ScreenedArticle[];
  readonly robEvaluations: Record<string, Rob2ArticleEvaluation>;
  readonly importBatches?: readonly SourceImportBatch[];
  readonly deduplicationStats?: CorpusDeduplicationStats;
  readonly prosperoId?: string;
  readonly prosperoDraft?: ProsperoDraftRecord;
  readonly sourceReviewId?: string | null;
  readonly hasUnsavedNamedReviewChanges?: boolean;
}

export class StorageQuotaExceededError extends Error {
  readonly cause?: unknown;
  constructor(
    message = "Espace de stockage local saturé (quota IndexedDB dépassé). Exportez votre revue en .json ou supprimez d'anciennes sauvegardes.",
    cause?: unknown
  ) {
    super(message);
    this.name = 'StorageQuotaExceededError';
    this.cause = cause;
  }
}

export function isQuotaExceededError(err: unknown): boolean {
  if (err instanceof StorageQuotaExceededError) return true;
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { readonly name?: unknown; readonly code?: unknown };
  return (
    candidate.name === 'QuotaExceededError' ||
    candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    candidate.code === 22 ||
    candidate.code === 1014
  );
}

const SENSITIVE_KEY_PATTERN = /(api[_-]?key|password|passwd|secret|token|authorization|hetop_?pass|hetop_?user|credentials)/i;
const CANONICAL_RECORD_KEY_RE = /^(?:pmid|doi|cochrane|embase|registry|fp):/i;

const memoryStore = new Map<string, SavedReviewSnapshot>();

export function resetInMemoryReviewStoreForTests(): void {
  memoryStore.clear();
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openReviewsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open error'));
  });
}

function stripSensitiveKeys(value: unknown, parentKey?: string): unknown {
  if (Array.isArray(value)) {
    return value.map(item => stripSensitiveKeys(item));
  }
  const isRobDictionary = parentKey === 'robEvaluations';
  if (value instanceof Map) {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of value.entries()) {
      const keyStr = String(key);
      if (
        !isRobDictionary &&
        !CANONICAL_RECORD_KEY_RE.test(keyStr) &&
        SENSITIVE_KEY_PATTERN.test(keyStr)
      ) {
        continue;
      }
      clean[keyStr] = stripSensitiveKeys(val);
    }
    return clean;
  }
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (
        !isRobDictionary &&
        !CANONICAL_RECORD_KEY_RE.test(key) &&
        SENSITIVE_KEY_PATTERN.test(key)
      ) {
        continue;
      }
      clean[key] = stripSensitiveKeys(val, key);
    }
    return clean;
  }
  return value;
}

export function sanitizeSearchSettings(settings: PipelineSettings): PipelineSettings {
  const raw = settings as unknown as Record<string, unknown>;
  return {
    ...(typeof raw.approach === 'string' ? { approach: settings.approach } : {}),
    strategy: normalizeSearchStrategy(settings.strategy),
    qualifiers: Array.isArray(raw.qualifiers)
      ? raw.qualifiers.filter((q): q is string => typeof q === 'string')
      : undefined,
    filters: Array.isArray(raw.filters)
      ? raw.filters.filter((f): f is string => typeof f === 'string')
      : undefined,
    activePico: isPlainObject(raw.activePico)
      ? ({ ...settings.activePico } as PipelineSettings['activePico'])
      : undefined,
    screeningMode: settings.screeningMode,
    useTruncation: typeof raw.useTruncation === 'boolean' ? raw.useTruncation : undefined,
    noExplode: typeof raw.noExplode === 'boolean' ? raw.noExplode : undefined,
    ...(raw.excludeEmbaseConferenceAbstracts !== undefined
      ? { excludeEmbaseConferenceAbstracts: Boolean(raw.excludeEmbaseConferenceAbstracts) }
      : {}),
    dateRange: isPlainObject(raw.dateRange)
      ? ({ ...settings.dateRange } as PipelineSettings['dateRange'])
      : undefined,
    qualifications: isPlainObject(raw.qualifications)
      ? ({ ...settings.qualifications } as PipelineSettings['qualifications'])
      : undefined
  };
}

/**
 * Résout un identifiant unique à l'import JSON : si `importedId` existe déjà parmi `existingIds`,
 * génère un nouvel identifiant sans jamais écraser silencieusement la revue existante.
 */
export function resolveImportedReviewId(
  importedId: string,
  existingIds: readonly string[],
  nowMs: number = Date.now()
): { readonly id: string; readonly wasRenamed: boolean } {
  const cleanId = (importedId || '').trim();
  const existingSet = new Set(existingIds);
  if (cleanId && cleanId !== ACTIVE_DRAFT_ID && !existingSet.has(cleanId)) {
    return { id: cleanId, wasRenamed: false };
  }
  let candidate = `rev-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  let suffix = 1;
  while (existingSet.has(candidate)) {
    candidate = `rev-${nowMs}-${suffix}`;
    suffix += 1;
  }
  return { id: candidate, wasRenamed: Boolean(cleanId && existingSet.has(cleanId)) };
}

export function computeReviewSummary(
  resultData: SavedReviewResultData | null,
  screenedArticles: readonly ScreenedArticle[],
  robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
): SavedReviewSummary {
  const pubmedHits = resultData?.liveResult?.count ?? screenedArticles.length;
  const loadedArticlesCount = screenedArticles.length;
  let screenedCount = 0;
  let includedCount = 0;
  const includedArticleKeys = new Set<string>();

  for (const art of screenedArticles) {
    if (art.status === 'included' || art.status === 'maybe' || art.status === 'excluded') {
      screenedCount += 1;
    }
    if (art.status === 'included') {
      includedCount += 1;
      if (typeof art.id === 'string' && art.id.trim()) {
        includedArticleKeys.add(art.id.trim());
      }
      const normPmid = normalizePmid(art.identifiers?.pmid ?? art.pmid);
      if (normPmid) {
        includedArticleKeys.add(normPmid);
        includedArticleKeys.add(`pmid:${normPmid}`);
      }
    }
  }

  let robAssessedCount = 0;
  for (const [key, evaluation] of Object.entries(robEvaluations || {})) {
    if (!evaluation) continue;
    if (
      includedArticleKeys.has(key) ||
      (evaluation.recordId && includedArticleKeys.has(evaluation.recordId))
    ) {
      robAssessedCount += 1;
    }
  }

  return {
    pubmedHits,
    loadedArticlesCount,
    screenedCount,
    includedCount,
    robAssessedCount
  };
}

export function buildDefaultReviewTitle(pico: PicoInputs): string {
  const p = (pico.p || '').trim();
  const i = (pico.i || '').trim();
  if (p && i) return `${p} — ${i}`.slice(0, 96);
  if (p) return p.slice(0, 96);
  if (i) return i.slice(0, 96);
  return 'Revue systématique sans titre';
}

export function hasMeaningfulDraftContent(
  pico: PicoInputs,
  resultData: unknown
): boolean {
  if (resultData) return true;
  return Boolean(
    (pico.p || '').trim() ||
    (pico.i || '').trim() ||
    (pico.c || '').trim() ||
    (pico.o || '').trim() ||
    (pico.not || '').trim()
  );
}

/**
 * Hydrate de manière transparente une notice `v1.0.2` (ou partielle) vers le modèle canonique `CanonicalStudyRecord`
 * tout en préservant `pmid`, `robEvaluations` et l'ensemble des décisions existantes.
 */
export function hydrateLegacyScreenedArticle(raw: ScreenedArticle): CanonicalStudyRecord {
  const validSources = new Set<BibliographicSource>(CANONICAL_SOURCE_ORDER);
  const rawSources = Array.isArray(raw.sources)
    ? raw.sources.filter((s): s is BibliographicSource => validSources.has(s))
    : [];

  const normalizedPmid = normalizePmid(raw.identifiers?.pmid ?? raw.pmid);
  const normalizedPmcId = normalizePmcId(raw.identifiers?.pmcid);
  const normalizedDoi = normalizeDoi(raw.identifiers?.doi ?? raw.doi);
  const normalizedEmbaseId = normalizeEmbaseId(raw.identifiers?.embaseId ?? raw.identifiers?.embasePui);
  const cochraneId = raw.identifiers?.cochraneId?.trim() || undefined;
  const registryIds =
    Array.isArray(raw.identifiers?.registryIds) && raw.identifiers.registryIds.length > 0
      ? [...raw.identifiers.registryIds]
      : undefined;

  const identifiers: StudyIdentifiers = {
    ...(normalizedPmid ? { pmid: normalizedPmid } : {}),
    ...(normalizedPmcId ? { pmcid: normalizedPmcId } : {}),
    ...(normalizedDoi ? { doi: normalizedDoi } : {}),
    ...(normalizedEmbaseId ? { embaseId: normalizedEmbaseId } : {}),
    ...(raw.identifiers?.embasePui ? { embasePui: raw.identifiers.embasePui } : {}),
    ...(cochraneId ? { cochraneId } : {}),
    ...(registryIds ? { registryIds } : {})
  };

  const sources: BibliographicSource[] =
    rawSources.length > 0
      ? CANONICAL_SOURCE_ORDER.filter((s) => rawSources.includes(s))
      : ['pubmed'];

  const validKinds: readonly StudyRecordKind[] = ['article', 'review', 'trial_registry', 'other'];
  const recordKind: StudyRecordKind =
    raw.recordKind && validKinds.includes(raw.recordKind)
      ? raw.recordKind
      : inferRecordKindFromPubTypes(raw.publicationTypes, sources[0]);

  const title = typeof raw.title === 'string' ? raw.title : '';
  const authors = Array.isArray(raw.authors)
    ? (raw.authors as unknown[])
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) => entry.trim())
        .join(', ')
    : typeof raw.authors === 'string'
      ? raw.authors
      : '';
  const pubDate =
    typeof raw.pubDate === 'string'
      ? raw.pubDate
      : typeof raw.pubDate === 'number' && Number.isFinite(raw.pubDate)
        ? String(raw.pubDate)
        : '';

  const id =
    typeof raw.id === 'string' && raw.id.trim().length > 0
      ? raw.id.trim()
      : buildCanonicalRecordId(
          identifiers,
          normalizeTitleForDedup(title),
          extractFirstAuthorSurname(authors),
          extractPubYear(pubDate)
        );

  const pmid = normalizedPmid ?? (typeof raw.pmid === 'string' ? raw.pmid.trim() : '');
  const url =
    sanitizeExternalUrl(typeof raw.url === 'string' ? raw.url : '') ||
    resolvePreferredUrl(identifiers, pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : '');

  const validStatuses = new Set<ScreenedArticle['status']>(['included', 'maybe', 'excluded', 'pending']);
  const status: ScreenedArticle['status'] = validStatuses.has(raw.status) ? raw.status : 'pending';
  const volume = typeof raw.volume === 'string' && raw.volume.trim() ? raw.volume.trim() : undefined;
  const issue = typeof raw.issue === 'string' && raw.issue.trim() ? raw.issue.trim() : undefined;
  const startPage =
    typeof raw.startPage === 'string' && raw.startPage.trim() ? raw.startPage.trim() : undefined;
  const endPage =
    typeof raw.endPage === 'string' && raw.endPage.trim() ? raw.endPage.trim() : undefined;

  return {
    id,
    pmid,
    ...(normalizedDoi ? { doi: normalizedDoi } : {}),
    identifiers,
    sources,
    recordKind,
    title,
    authors,
    source: typeof raw.source === 'string' ? raw.source : '',
    pubDate,
    ...(volume ? { volume } : {}),
    ...(issue ? { issue } : {}),
    ...(startPage ? { startPage } : {}),
    ...(endPage ? { endPage } : {}),
    abstract: typeof raw.abstract === 'string' ? raw.abstract : '',
    meshHeadings: Array.isArray(raw.meshHeadings)
      ? raw.meshHeadings.filter((entry): entry is string => typeof entry === 'string')
      : [],
    publicationTypes: Array.isArray(raw.publicationTypes)
      ? raw.publicationTypes.filter((entry): entry is string => typeof entry === 'string')
      : [],
    ...(typeof raw.language === 'string' && raw.language.trim() ? { language: raw.language.trim() } : {}),
    url,
    status,
    ...(typeof raw.exclusionReason === 'string' && raw.exclusionReason.trim()
      ? { exclusionReason: raw.exclusionReason }
      : {}),
    ...(typeof raw.evidenceSnippet === 'string' && raw.evidenceSnippet.trim()
      ? { evidenceSnippet: raw.evidenceSnippet }
      : {}),
    ...(typeof raw.evaluatedBy === 'string' && raw.evaluatedBy.trim()
      ? { evaluatedBy: raw.evaluatedBy }
      : {}),
    ...(typeof raw.evaluatedModel === 'string' && raw.evaluatedModel.trim()
      ? { evaluatedModel: raw.evaluatedModel.trim() }
      : {})
  };
}

/**
 * Remappe les clés d'évaluations RoB 2 d'anciennes sauvegardes v1.0.2 (ex: "29773696")
 * vers la clé canonique `art.id` correspondante (ex: "pmid:29773696") sans laisser de clé orpheline.
 */
export function remapRobEvaluationsToCanonicalIds(
  rawRob: Readonly<Record<string, Rob2ArticleEvaluation>>,
  hydratedArticles: readonly CanonicalStudyRecord[]
): Record<string, Rob2ArticleEvaluation> {
  const validCanonicalIds = new Set<string>(hydratedArticles.map(a => a.id));
  const pmidToId = new Map<string, string>();
  for (const art of hydratedArticles) {
    const pmid = normalizePmid(art.identifiers.pmid ?? art.pmid);
    if (pmid && !pmidToId.has(pmid)) {
      pmidToId.set(pmid, art.id);
    }
  }

  const CANONICAL_PREFIX_RE = /^(?:pmid|doi|cochrane|embase|registry|fp):/i;
  const remapped: Record<string, Rob2ArticleEvaluation> = {};

  for (const [rawKey, evaluation] of Object.entries(rawRob || {})) {
    if (!evaluation || typeof evaluation !== 'object') continue;
    const cleanKey = rawKey.trim();
    let targetKey = cleanKey;

    if (!validCanonicalIds.has(cleanKey) && !CANONICAL_PREFIX_RE.test(cleanKey)) {
      const numericPmid = normalizePmid(cleanKey) ?? normalizePmid(evaluation.pmid);
      if (numericPmid) {
        targetKey = pmidToId.get(numericPmid) ?? `pmid:${numericPmid}`;
      }
    }

    remapped[targetKey] = {
      ...evaluation,
      recordId: targetKey
    };
  }

  return remapped;
}

function normalizeSnapshotForStorage(
  snapshot: SavedReviewSnapshot,
  options?: { readonly preserveUpdatedAt?: boolean }
): SavedReviewSnapshot {
  const cleanSettings = sanitizeSearchSettings(snapshot.searchSettings);
  const hydratedArticles = (snapshot.screenedArticles || []).map((art) =>
    hydrateLegacyScreenedArticle(art)
  );
  const remappedRob = remapRobEvaluationsToCanonicalIds(
    snapshot.robEvaluations || {},
    hydratedArticles
  );
  const summary = computeReviewSummary(
    snapshot.resultData,
    hydratedArticles,
    remappedRob
  );
  const cleanSnapshot: SavedReviewSnapshot = {
    schemaVersion: 2,
    id: snapshot.id,
    title: (snapshot.title || '').trim() || buildDefaultReviewTitle(snapshot.picoInputs),
    createdAt: Number.isFinite(snapshot.createdAt) ? snapshot.createdAt : Date.now(),
    updatedAt:
      options?.preserveUpdatedAt && Number.isFinite(snapshot.updatedAt)
        ? snapshot.updatedAt
        : Date.now(),
    wizardStep: snapshot.wizardStep,
    summary,
    picoInputs: {
      p: snapshot.picoInputs.p || '',
      i: snapshot.picoInputs.i || '',
      c: snapshot.picoInputs.c || '',
      o: snapshot.picoInputs.o || '',
      not: snapshot.picoInputs.not || ''
    },
    ...(snapshot.rawClinicalQuestion && snapshot.rawClinicalQuestion.trim()
      ? { rawClinicalQuestion: snapshot.rawClinicalQuestion.trim() }
      : {}),
    searchSettings: cleanSettings,
    resultData: snapshot.resultData,
    refinementCount: Number.isFinite(snapshot.refinementCount) ? snapshot.refinementCount : 0,
    screenedArticles: hydratedArticles,
    robEvaluations: remappedRob,
    ...(snapshot.importBatches && snapshot.importBatches.length > 0
      ? { importBatches: [...snapshot.importBatches] }
      : {}),
    ...(snapshot.deduplicationStats ? { deduplicationStats: snapshot.deduplicationStats } : {}),
    ...(snapshot.prosperoId && snapshot.prosperoId.trim()
      ? { prosperoId: snapshot.prosperoId.trim() }
      : {}),
    ...(snapshot.prosperoDraft ? { prosperoDraft: snapshot.prosperoDraft } : {}),
    ...(snapshot.sourceReviewId !== undefined ? { sourceReviewId: snapshot.sourceReviewId } : {}),
    ...(snapshot.hasUnsavedNamedReviewChanges !== undefined
      ? { hasUnsavedNamedReviewChanges: snapshot.hasUnsavedNamedReviewChanges }
      : {})
  };

  return stripSensitiveKeys(cleanSnapshot) as SavedReviewSnapshot;
}

async function putRecord(record: SavedReviewSnapshot): Promise<SavedReviewSnapshot> {
  const normalized = normalizeSnapshotForStorage(record);

  if (!hasIndexedDb()) {
    memoryStore.set(normalized.id, normalized);
    return normalized;
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openReviewsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write error'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      tx.objectStore(STORE_NAME).put(normalized);
    });
    return normalized;
  } catch (err: unknown) {
    if (isQuotaExceededError(err)) {
      throw err instanceof StorageQuotaExceededError
        ? err
        : new StorageQuotaExceededError(undefined, err);
    }
    if (normalized.id === ACTIVE_DRAFT_ID) {
      console.error(
        '[MeSHcraft Storage] Échec de persistance IndexedDB du brouillon actif (repli mémoire sans suppression du dernier brouillon valide sur disque) :',
        err
      );
    }
    memoryStore.set(normalized.id, normalized);
    return normalized;
  } finally {
    db?.close();
  }
}

async function getRecord(id: string): Promise<SavedReviewSnapshot | null> {
  if (!hasIndexedDb()) {
    const rec = memoryStore.get(id) ?? null;
    return rec && rec.schemaVersion === 1
      ? normalizeSnapshotForStorage(rec, { preserveUpdatedAt: true })
      : rec;
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openReviewsDb();
    const record = await new Promise<SavedReviewSnapshot | null>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB read error'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve((req.result as SavedReviewSnapshot | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB read error'));
    });
    if (record !== null && record !== undefined) {
      const isStructurallyValid =
        isPlainObject(record) &&
        isPlainObject(record.picoInputs) &&
        Array.isArray(record.screenedArticles);
      if (!isStructurallyValid) {
        if (id === ACTIVE_DRAFT_ID) {
          if (db) {
            db.close();
            db = null;
          }
          try {
            await deleteRecord(ACTIVE_DRAFT_ID);
          } catch {
            // Ignorer si IndexedDB reste inaccessible pendant le nettoyage
          }
        }
        return null;
      }
      if (record.schemaVersion === 1) {
        try {
          return normalizeSnapshotForStorage(record, { preserveUpdatedAt: true });
        } catch {
          if (id === ACTIVE_DRAFT_ID) {
            if (db) {
              db.close();
              db = null;
            }
            try {
              await deleteRecord(ACTIVE_DRAFT_ID);
            } catch {
              // Ignorer si IndexedDB reste inaccessible pendant le nettoyage
            }
          }
          return null;
        }
      }
    }
    return record;
  } catch {
    const rec = memoryStore.get(id) ?? null;
    return rec && rec.schemaVersion === 1
      ? normalizeSnapshotForStorage(rec, { preserveUpdatedAt: true })
      : rec;
  } finally {
    db?.close();
  }
}

async function deleteRecord(id: string): Promise<void> {
  if (!hasIndexedDb()) {
    memoryStore.delete(id);
    return;
  }

  let db: IDBDatabase | null = null;
  try {
    db = await openReviewsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete error'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      tx.objectStore(STORE_NAME).delete(id);
    });
  } catch {
    memoryStore.delete(id);
  } finally {
    db?.close();
  }
}

export async function listReviews(): Promise<SavedReviewSnapshot[]> {
  let allRecords: SavedReviewSnapshot[] = [];

  if (!hasIndexedDb()) {
    allRecords = Array.from(memoryStore.values());
  } else {
    let db: IDBDatabase | null = null;
    try {
      db = await openReviewsDb();
      allRecords = await new Promise<SavedReviewSnapshot[]>((resolve, reject) => {
        const tx = db!.transaction(STORE_NAME, 'readonly');
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB list error'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as SavedReviewSnapshot[]) || []);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB list error'));
      });
    } catch {
      allRecords = Array.from(memoryStore.values());
    } finally {
      db?.close();
    }
  }

  return allRecords
    .filter(item => item && item.id !== ACTIVE_DRAFT_ID)
    .map(item =>
      item.schemaVersion === 1
        ? normalizeSnapshotForStorage(item, { preserveUpdatedAt: true })
        : item
    )
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function saveReview(snapshot: SavedReviewSnapshot): Promise<SavedReviewSnapshot> {
  if (snapshot.id === ACTIVE_DRAFT_ID) {
    throw new Error('Reserved draft identifier cannot be saved as a named review.');
  }
  return putRecord(snapshot);
}

export async function deleteReview(id: string): Promise<void> {
  if (id === ACTIVE_DRAFT_ID) return;
  await deleteRecord(id);
}

export async function saveActiveDraft(
  snapshot: Omit<SavedReviewSnapshot, 'id'>
): Promise<SavedReviewSnapshot> {
  return putRecord({
    ...snapshot,
    id: ACTIVE_DRAFT_ID
  });
}

export async function loadActiveDraft(): Promise<SavedReviewSnapshot | null> {
  return getRecord(ACTIVE_DRAFT_ID);
}

export async function clearActiveDraft(): Promise<void> {
  await deleteRecord(ACTIVE_DRAFT_ID);
}

/**
 * Contrat abstrait de persistance des revues systématiques.
 * Permet de brancher un adaptateur distant (Cloudflare D1) sur la même surface d'appel
 * que l'implémentation IndexedDB locale.
 */
export interface ReviewStorageAdapter {
  readonly listReviews: () => Promise<SavedReviewSnapshot[]>;
  readonly getReview: (id: string) => Promise<SavedReviewSnapshot | null>;
  readonly saveReview: (snapshot: SavedReviewSnapshot) => Promise<SavedReviewSnapshot>;
  readonly deleteReview: (id: string) => Promise<void>;
  readonly saveActiveDraft: (snapshot: Omit<SavedReviewSnapshot, 'id'>) => Promise<SavedReviewSnapshot>;
  readonly loadActiveDraft: () => Promise<SavedReviewSnapshot | null>;
  readonly clearActiveDraft: () => Promise<void>;
}

export const defaultReviewStorageAdapter: ReviewStorageAdapter = {
  listReviews,
  getReview: (id: string) => getRecord(id),
  saveReview,
  deleteReview,
  saveActiveDraft,
  loadActiveDraft,
  clearActiveDraft
};

export function serializeReviewToJson(snapshot: SavedReviewSnapshot): string {
  const sanitized = normalizeSnapshotForStorage(snapshot);
  return JSON.stringify(sanitized, null, 2);
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export type ParseReviewJsonResult =
  | { readonly ok: true; readonly snapshot: SavedReviewSnapshot }
  | { readonly ok: false; readonly error: string };

export function parseAndValidateReviewJson(rawJson: string): ParseReviewJsonResult {
  if (!rawJson || !rawJson.trim()) {
    return { ok: false, error: 'Le fichier JSON est vide.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Fichier JSON mal formé : impossible de lire son contenu.' };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Format de fichier invalide : objet de revue attendu.' };
  }

  if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) {
    return {
      ok: false,
      error: `Version de schéma non prise en charge (attendu : 1 ou 2, reçu : ${String(parsed.schemaVersion)}).`
    };
  }

  if (!isPlainObject(parsed.picoInputs)) {
    return { ok: false, error: 'Champ PICO/PECO manquant ou invalide dans le fichier.' };
  }

  const picoRaw = parsed.picoInputs;
  if (
    typeof picoRaw.p !== 'string' ||
    typeof picoRaw.i !== 'string' ||
    typeof picoRaw.c !== 'string' ||
    typeof picoRaw.o !== 'string'
  ) {
    return { ok: false, error: 'Les champs P, I, C et O doivent être des chaînes de caractères.' };
  }

  const rawStep = parsed.wizardStep;
  const wizardStep: ReviewWizardStep =
    rawStep === 1 || rawStep === 2 || rawStep === 3 || rawStep === 4 ? rawStep : 1;

  if (!Array.isArray(parsed.screenedArticles)) {
    return { ok: false, error: 'Champ screenedArticles manquant ou invalide.' };
  }

  for (const item of parsed.screenedArticles) {
    if (
      !isPlainObject(item) ||
      typeof item.title !== 'string' ||
      (typeof item.id !== 'string' && typeof item.pmid !== 'string')
    ) {
      return { ok: false, error: 'Une notice dans screenedArticles est invalide ou corrompue.' };
    }
  }

  if (!isPlainObject(parsed.robEvaluations)) {
    return { ok: false, error: 'Champ robEvaluations manquant ou invalide.' };
  }

  const validPicoTypes = new Set<string>(['P', 'I', 'C', 'O', 'NOT']);
  const isStringArray = (val: unknown): val is string[] =>
    Array.isArray(val) && val.every((item) => typeof item === 'string');

  const isValidMappedBlock = (block: unknown): boolean => {
    if (!isPlainObject(block)) return false;
    if (typeof block.picoType !== 'string' || !validPicoTypes.has(block.picoType)) return false;
    if (
      typeof block.originalText !== 'string' ||
      typeof block.descriptor !== 'string' ||
      typeof block.meshId !== 'string'
    ) {
      return false;
    }
    if (block.descriptors !== undefined) {
      if (!Array.isArray(block.descriptors)) return false;
      for (const desc of block.descriptors) {
        if (
          !isPlainObject(desc) ||
          typeof desc.descriptor !== 'string' ||
          typeof desc.meshId !== 'string'
        ) {
          return false;
        }
      }
    }
    if (block.entryTerms !== undefined && !isStringArray(block.entryTerms)) return false;
    if (block.truncationTerms !== undefined && !isStringArray(block.truncationTerms)) return false;
    if (block.structuredAxis !== undefined && block.structuredAxis !== null) {
      const axis = block.structuredAxis;
      if (
        !isPlainObject(axis) ||
        typeof axis.picoType !== 'string' ||
        !validPicoTypes.has(axis.picoType) ||
        !Array.isArray(axis.groups)
      ) {
        return false;
      }
      for (const group of axis.groups) {
        if (
          !isPlainObject(group) ||
          typeof group.id !== 'string' ||
          typeof group.conceptEn !== 'string' ||
          !isStringArray(group.meshDescriptors) ||
          !isStringArray(group.freeTermsEn) ||
          !isStringArray(group.scrTerms)
        ) {
          return false;
        }
      }
    }
    return true;
  };

  let resultData: SavedReviewResultData | null = null;
  if (parsed.resultData !== null && parsed.resultData !== undefined) {
    if (
      !isPlainObject(parsed.resultData) ||
      typeof parsed.resultData.pubmedQuery !== 'string' ||
      !Array.isArray(parsed.resultData.mappedBlocks)
    ) {
      return { ok: false, error: 'Champ resultData invalide dans le fichier de revue.' };
    }
    if (
      parsed.resultData.embaseQuery !== undefined &&
      typeof parsed.resultData.embaseQuery !== 'string'
    ) {
      return { ok: false, error: 'Champ resultData.embaseQuery invalide dans le fichier de revue.' };
    }
    if (
      parsed.resultData.cochraneQuery !== undefined &&
      typeof parsed.resultData.cochraneQuery !== 'string'
    ) {
      return { ok: false, error: 'Champ resultData.cochraneQuery invalide dans le fichier de revue.' };
    }
    for (const block of parsed.resultData.mappedBlocks) {
      if (!isValidMappedBlock(block)) {
        return {
          ok: false,
          error: 'Un bloc de resultData.mappedBlocks est invalide ou corrompu dans le fichier de revue.'
        };
      }
    }
    if (
      'critiqueReport' in parsed.resultData &&
      parsed.resultData.critiqueReport !== undefined &&
      parsed.resultData.critiqueReport !== null
    ) {
      const rawCritique = parsed.resultData.critiqueReport;
      if (
        !isPlainObject(rawCritique) ||
        (rawCritique.observations !== undefined && !Array.isArray(rawCritique.observations)) ||
        (rawCritique.recommendations !== undefined && !Array.isArray(rawCritique.recommendations))
      ) {
        return {
          ok: false,
          error: 'Champ resultData.critiqueReport invalide ou corrompu dans le fichier de revue.'
        };
      }
    }
    if ('liveResult' in parsed.resultData && parsed.resultData.liveResult !== undefined && parsed.resultData.liveResult !== null) {
      const rawLive = parsed.resultData.liveResult;
      if (
        !isPlainObject(rawLive) ||
        typeof rawLive.count !== 'number' ||
        !Number.isFinite(rawLive.count) ||
        !Array.isArray(rawLive.articles) ||
        rawLive.articles.some(
          (art) => !isPlainObject(art) || typeof art.pmid !== 'string' || typeof art.title !== 'string'
        )
      ) {
        return {
          ok: false,
          error: 'Champ resultData.liveResult.articles invalide ou corrompu dans le fichier de revue.'
        };
      }
    }
    resultData = stripSensitiveKeys(parsed.resultData) as SavedReviewResultData;
  }

  if (parsed.searchSettings !== undefined && parsed.searchSettings !== null) {
    if (!isPlainObject(parsed.searchSettings)) {
      return { ok: false, error: 'Champ searchSettings invalide dans le fichier de revue.' };
    }
    if (
      parsed.searchSettings.filters !== undefined &&
      !isStringArray(parsed.searchSettings.filters)
    ) {
      return { ok: false, error: 'Champ searchSettings.filters invalide dans le fichier de revue.' };
    }
    if (
      parsed.searchSettings.qualifiers !== undefined &&
      !isStringArray(parsed.searchSettings.qualifiers)
    ) {
      return { ok: false, error: 'Champ searchSettings.qualifiers invalide dans le fichier de revue.' };
    }
  }

  const rawSettings = isPlainObject(parsed.searchSettings)
    ? (stripSensitiveKeys(parsed.searchSettings) as unknown as PipelineSettings)
    : ({ strategy: 'balanced' } as PipelineSettings);

  const picoInputs: PicoInputs = {
    p: picoRaw.p,
    i: picoRaw.i,
    c: picoRaw.c,
    o: picoRaw.o,
    not: typeof picoRaw.not === 'string' ? picoRaw.not : ''
  };

  const screenedArticles = (stripSensitiveKeys(parsed.screenedArticles) as ScreenedArticle[]).map(
    art => hydrateLegacyScreenedArticle(art)
  );
  const rawRobObj = stripSensitiveKeys(parsed.robEvaluations) as Record<string, unknown>;
  const robEvaluations: Record<string, Rob2ArticleEvaluation> = {};
  for (const [key, value] of Object.entries(rawRobObj)) {
    if (key.trim().length > 0 && isPlainObject(value)) {
      robEvaluations[key] = value as unknown as Rob2ArticleEvaluation;
    }
  }
  const validSourceSet = new Set<string>(CANONICAL_SOURCE_ORDER);
  const importBatches: SourceImportBatch[] | undefined = Array.isArray(parsed.importBatches)
    ? (stripSensitiveKeys(parsed.importBatches) as unknown[])
        .filter((entry): entry is Record<string, unknown> => {
          if (!isPlainObject(entry)) return false;
          const src = entry.source;
          const rawCount = entry.rawRecordCount;
          if (typeof src !== 'string' || !validSourceSet.has(src)) return false;
          if (typeof rawCount !== 'number' || !Number.isFinite(rawCount) || rawCount < 0) {
            return false;
          }
          if (
            entry.registryRecordCount !== undefined &&
            (typeof entry.registryRecordCount !== 'number' ||
              !Number.isFinite(entry.registryRecordCount) ||
              entry.registryRecordCount < 0)
          ) {
            return false;
          }
          return true;
        })
        .map((entry, idx) => ({
          ...(entry as unknown as SourceImportBatch),
          id:
            typeof entry.id === 'string' && entry.id.trim().length > 0
              ? entry.id.trim()
              : `batch-imported-${idx + 1}`,
          label:
            typeof entry.label === 'string' && entry.label.trim().length > 0
              ? entry.label.trim()
              : String(entry.source),
          rawRecordCount: Math.floor(entry.rawRecordCount as number),
          ...(typeof entry.registryRecordCount === 'number'
            ? { registryRecordCount: Math.floor(entry.registryRecordCount) }
            : {}),
          importedAt:
            typeof entry.importedAt === 'number' && Number.isFinite(entry.importedAt)
              ? entry.importedAt
              : Date.now()
        }))
    : undefined;

  let deduplicationStats: CorpusDeduplicationStats | undefined;
  if (parsed.deduplicationStats !== null && parsed.deduplicationStats !== undefined) {
    const rawStats = parsed.deduplicationStats;
    const rawBySource = isPlainObject(rawStats) ? rawStats.rawBySource : undefined;
    const validRawBySource =
      isPlainObject(rawBySource) &&
      CANONICAL_SOURCE_ORDER.every(
        (src) => typeof rawBySource[src] === 'number' && Number.isFinite(rawBySource[src]) && (rawBySource[src] as number) >= 0
      );
    const optionalNumericStatKeys = [
      'totalIdentifiedDatabases',
      'totalIdentifiedRegisters',
      'duplicatesRemovedIntraSource',
      'duplicatesRemovedInterSource',
      'pubmedUnloadedCount'
    ] as const;
    const validOptionalStats =
      isPlainObject(rawStats) &&
      optionalNumericStatKeys.every((key) => {
        const val = rawStats[key];
        return val === undefined || (typeof val === 'number' && Number.isFinite(val) && val >= 0);
      });
    if (
      !isPlainObject(rawStats) ||
      !validRawBySource ||
      !validOptionalStats ||
      typeof rawStats.totalIdentified !== 'number' ||
      !Number.isFinite(rawStats.totalIdentified) ||
      rawStats.totalIdentified < 0 ||
      typeof rawStats.duplicatesRemoved !== 'number' ||
      !Number.isFinite(rawStats.duplicatesRemoved) ||
      rawStats.duplicatesRemoved < 0 ||
      typeof rawStats.uniqueCorpusCount !== 'number' ||
      !Number.isFinite(rawStats.uniqueCorpusCount) ||
      rawStats.uniqueCorpusCount < 0
    ) {
      return {
        ok: false,
        error: 'Champ deduplicationStats.rawBySource invalide ou corrompu dans le fichier de revue.'
      };
    }
    deduplicationStats = stripSensitiveKeys(rawStats) as unknown as CorpusDeduplicationStats;
  }

  const prosperoId =
    typeof parsed.prosperoId === 'string' && parsed.prosperoId.trim()
      ? parsed.prosperoId.trim()
      : undefined;

  let prosperoDraft: ProsperoDraftRecord | undefined;
  if (parsed.prosperoDraft !== null && parsed.prosperoDraft !== undefined) {
    const rawDraft = parsed.prosperoDraft;
    const rawFields = isPlainObject(rawDraft) ? rawDraft.fields : undefined;
    const validTagArray = (v: unknown): boolean =>
      Array.isArray(v) && v.every((item) => typeof item === 'string');
    if (
      !isPlainObject(rawDraft) ||
      typeof rawDraft.sourceFingerprint !== 'string' ||
      !isPlainObject(rawFields) ||
      typeof rawFields.reviewTitle !== 'string' ||
      typeof rawFields.reviewObjectives !== 'string' ||
      typeof rawFields.populationInclusion !== 'string' ||
      typeof rawFields.mainOutcomes !== 'string' ||
      !validTagArray(rawFields.conditionTags) ||
      !validTagArray(rawFields.interventionTags) ||
      !validTagArray(rawFields.comparatorTags) ||
      !validTagArray(rawFields.topicTags)
    ) {
      return {
        ok: false,
        error: 'Champ prosperoDraft.fields invalide ou corrompu dans le fichier de revue.'
      };
    }
    prosperoDraft = stripSensitiveKeys(rawDraft) as unknown as ProsperoDraftRecord;
  }

  const rawClinicalQuestion =
    typeof parsed.rawClinicalQuestion === 'string' && parsed.rawClinicalQuestion.trim()
      ? parsed.rawClinicalQuestion.trim()
      : undefined;
  const now = Date.now();

  const rawId = typeof parsed.id === 'string' && parsed.id.trim() && parsed.id !== ACTIVE_DRAFT_ID
    ? parsed.id.trim()
    : `rev-${now}`;

  const title =
    typeof parsed.title === 'string' && parsed.title.trim()
      ? parsed.title.trim()
      : buildDefaultReviewTitle(picoInputs);

  const hasExplicitUpdatedAt =
    typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt);

  const snapshot = normalizeSnapshotForStorage(
    {
      schemaVersion: 2,
      id: rawId,
      title,
      createdAt: typeof parsed.createdAt === 'number' && Number.isFinite(parsed.createdAt) ? parsed.createdAt : now,
      updatedAt: hasExplicitUpdatedAt ? (parsed.updatedAt as number) : now,
      wizardStep,
      summary: computeReviewSummary(resultData, screenedArticles, robEvaluations),
      picoInputs,
      ...(rawClinicalQuestion ? { rawClinicalQuestion } : {}),
      searchSettings: sanitizeSearchSettings(rawSettings),
      resultData,
      refinementCount:
        typeof parsed.refinementCount === 'number' && Number.isFinite(parsed.refinementCount)
          ? parsed.refinementCount
          : 0,
      screenedArticles,
      robEvaluations,
      ...(importBatches ? { importBatches } : {}),
      ...(deduplicationStats ? { deduplicationStats } : {}),
      ...(prosperoId ? { prosperoId } : {}),
      ...(prosperoDraft ? { prosperoDraft } : {})
    },
    { preserveUpdatedAt: hasExplicitUpdatedAt }
  );

  return { ok: true, snapshot };
}
