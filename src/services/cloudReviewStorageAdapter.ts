/**
 * Adaptateur de persistance Cloud D1 + cache IndexedDB scopé par `userId`.
 *
 * Garanties d'architecture (Lot 2) :
 * - Aucun mode invité : la base IndexedDB `meshcraft_reviews_db_${userId}` n'est ouverte
 *   qu'après authentification et approbation (`status === 'approved'`).
 * - Purge fiable (`onblocked`-safe) de toutes les bases locales au logout, au changement
 *   d'utilisateur ou sur invalidation serveur (`X-MeSHcraft-Auth-Error`).
 * - Synchronisation delta stricte via `reviewSyncTracker` : `PUT` protocole d'abord,
 *   puis `PATCH` articles & RoB découpés en paquets (<= 100 ops ET <= 1 Mo),
 *   avec commit uniquement après HTTP 2xx.
 * - File séquentielle single-flight + coalescing par `reviewId`, annulation immédiate sur
 *   `deleteReview`, et garde anti-race (`sessionEpoch` + `AbortController`).
 */

import {
  ACTIVE_DRAFT_ID,
  buildDefaultReviewTitle,
  computeReviewSummary,
  hydrateLegacyScreenedArticle,
  isQuotaExceededError,
  remapRobEvaluationsToCanonicalIds,
  sanitizeSearchSettings,
  StorageQuotaExceededError,
  type ReviewStorageAdapter,
  type ReviewWizardStep,
  type SavedReviewResultData,
  type SavedReviewSnapshot,
  type SavedReviewSummary
} from './reviewStorageService';
import {
  createReviewSyncTracker,
  fnv1a64Hex,
  type ReviewSyncTracker,
  type SyncedArticleUpsert,
  type SyncedRobUpsert
} from './reviewSyncTracker';
import {
  AUTH_ERROR_HEADER,
  inspectResponseForAuthInvalidation
} from './authService';
import { broadcastCrossTabEvent } from './crossTabSync';
import type { CanonicalStudyRecord, CorpusDeduplicationStats, SourceImportBatch } from './studyRecordTypes';
import type { PicoInputs, PipelineSettings } from './multiAgentWorkflow';
import type { Rob2ArticleEvaluation } from './localAiService';
import type { ProsperoDraftRecord } from './prosperoService';

export const LEGACY_UNSCOPED_DB_NAME = 'meshcraft_reviews_db';
export const SCOPED_DB_PREFIX = 'meshcraft_reviews_db_';
const IDB_VERSION = 1;
const IDB_STORE_NAME = 'reviews';

const MAX_PATCH_OPS_PER_REQUEST = 100;
const MAX_PATCH_BODY_BYTES = 1_000_000; // 1 Mo UTF-8 par requête PATCH
const ARTICLES_PAGE_LIMIT = 500;
const DEFAULT_DRAFT_CLOUD_DEBOUNCE_MS = 3_000;

const textEncoder = new TextEncoder();

function utf8ByteLength(str: string): number {
  return textEncoder.encode(str).byteLength;
}

export type CloudSyncStatus = 'synced' | 'syncing' | 'offline' | 'error';
export type CloudSyncErrorReason = 'payload_too_large' | 'network' | 'server';

export interface CloudSyncState {
  readonly status: CloudSyncStatus;
  readonly reason?: CloudSyncErrorReason;
  readonly lastSyncedAt?: number;
}

export interface CloudReviewStorageAdapterOptions {
  readonly userId: string;
  readonly onSyncStateChange?: (state: CloudSyncState) => void;
  readonly onAuthError?: (errorCode: string) => void;
  readonly draftCloudDebounceMs?: number;
}

export interface CloudReviewStorageAdapter extends ReviewStorageAdapter {
  readonly userId: string;
  readonly saveActiveDraftImmediate: (
    snapshot: Omit<SavedReviewSnapshot, 'id'>
  ) => Promise<SavedReviewSnapshot>;
  readonly cancelPendingDraftSync: () => void;
  readonly flushPendingSync: () => Promise<void>;
  readonly retryPendingSync: () => Promise<void>;
  readonly hasPendingSync: () => boolean;
  readonly getSyncState: () => CloudSyncState;
  readonly dispose: () => void;
}

export class CloudAuthInvalidatedError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Session invalidée (${code})`);
    this.name = 'CloudAuthInvalidatedError';
    this.code = code;
  }
}

export class CloudPayloadTooLargeError extends Error {
  constructor(message = 'Le volume de la revue dépasse la limite autorisée par le serveur.') {
    super(message);
    this.name = 'CloudPayloadTooLargeError';
  }
}

// Registre global des handles IDB ouverts et noms connus pour garantir close() avant deleteDatabase()
const openHandlesByDbName = new Map<string, Set<IDBDatabase>>();
const knownScopedDbNames = new Set<string>();
const memoryFallbackByDbName = new Map<string, Map<string, SavedReviewSnapshot>>();

export interface LocalDraftSyncMeta {
  readonly dirty: boolean;
  readonly lastKnownCloudUpdatedAt: number | null;
}

const DRAFT_SYNC_META_STORAGE_PREFIX = 'meshcraft_draft_sync_meta_v1:';
const memoryDraftSyncMetaByUser = new Map<string, LocalDraftSyncMeta>();

function safeMetaLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as unknown as { localStorage?: Storage }).localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function readLocalDraftSyncMeta(userId: string): LocalDraftSyncMeta | null {
  const storage = safeMetaLocalStorage();
  if (storage) {
    try {
      const raw = storage.getItem(`${DRAFT_SYNC_META_STORAGE_PREFIX}${userId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalDraftSyncMeta>;
        if (typeof parsed.dirty === 'boolean') {
          const lastCloud =
            typeof parsed.lastKnownCloudUpdatedAt === 'number' &&
            Number.isFinite(parsed.lastKnownCloudUpdatedAt)
              ? parsed.lastKnownCloudUpdatedAt
              : null;
          const meta: LocalDraftSyncMeta = {
            dirty: parsed.dirty,
            lastKnownCloudUpdatedAt: lastCloud
          };
          memoryDraftSyncMetaByUser.set(userId, meta);
          return meta;
        }
      }
    } catch {
      // Fallback mémoire ci-dessous
    }
  }
  return memoryDraftSyncMetaByUser.get(userId) ?? null;
}

export function writeLocalDraftSyncMeta(userId: string, meta: LocalDraftSyncMeta): void {
  memoryDraftSyncMetaByUser.set(userId, meta);
  const storage = safeMetaLocalStorage();
  if (storage) {
    try {
      storage.setItem(`${DRAFT_SYNC_META_STORAGE_PREFIX}${userId}`, JSON.stringify(meta));
    } catch {
      // Quota / navigation privée : fallback mémoire déjà mis à jour
    }
  }
}

export function clearLocalDraftSyncMeta(userId: string): void {
  memoryDraftSyncMetaByUser.delete(userId);
  const storage = safeMetaLocalStorage();
  if (storage) {
    try {
      storage.removeItem(`${DRAFT_SYNC_META_STORAGE_PREFIX}${userId}`);
    } catch {
      // no-op
    }
  }
}

/**
 * Met à jour `lastKnownCloudUpdatedAt` de façon strictement monotone (ne recule jamais
 * si un horodatage serveur plus récent est déjà enregistré) tout en contrôlant `dirty`.
 */
function recordLocalDraftCloudWatermark(
  userId: string,
  serverUpdatedAt: number | null,
  dirty: boolean,
  fallbackUpdatedAt: number | null = null
): void {
  const prevMeta = readLocalDraftSyncMeta(userId);
  const prevTs =
    typeof prevMeta?.lastKnownCloudUpdatedAt === 'number' &&
    Number.isFinite(prevMeta.lastKnownCloudUpdatedAt)
      ? prevMeta.lastKnownCloudUpdatedAt
      : null;
  let nextTs = prevTs;
  if (typeof serverUpdatedAt === 'number' && Number.isFinite(serverUpdatedAt)) {
    nextTs = nextTs !== null ? Math.max(nextTs, serverUpdatedAt) : serverUpdatedAt;
  } else if (
    nextTs === null &&
    typeof fallbackUpdatedAt === 'number' &&
    Number.isFinite(fallbackUpdatedAt)
  ) {
    nextTs = fallbackUpdatedAt;
  }
  writeLocalDraftSyncMeta(userId, {
    dirty,
    lastKnownCloudUpdatedAt: nextTs
  });
}

/**
 * Décision pure de résolution brouillon local vs cloud sans comparaison d'horloges client/serveur.
 * Préfère `localDraft` uniquement lorsque des modifications locales non synchronisées (`dirty === true`)
 * reposent sur une version serveur connue qui n'a pas été dépassée par un autre appareil.
 */
export function shouldPreferLocalDraftOverCloud(params: {
  readonly meta: LocalDraftSyncMeta | null;
  readonly cloudUpdatedAt: number;
}): boolean {
  const { meta, cloudUpdatedAt } = params;
  if (!meta || !meta.dirty) {
    return false;
  }
  if (meta.lastKnownCloudUpdatedAt === null) {
    return true;
  }
  return cloudUpdatedAt <= meta.lastKnownCloudUpdatedAt;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

export function getScopedDbName(userId: string): string {
  return `${SCOPED_DB_PREFIX}${userId}`;
}

function trackOpenHandle(dbName: string, db: IDBDatabase): void {
  knownScopedDbNames.add(dbName);
  let set = openHandlesByDbName.get(dbName);
  if (!set) {
    set = new Set<IDBDatabase>();
    openHandlesByDbName.set(dbName, set);
  }
  set.add(db);
}

function untrackHandle(dbName: string, db: IDBDatabase): void {
  const set = openHandlesByDbName.get(dbName);
  if (set) {
    set.delete(db);
    if (set.size === 0) {
      openHandlesByDbName.delete(dbName);
    }
  }
}

function closeAllHandlesForDb(dbName: string): void {
  const set = openHandlesByDbName.get(dbName);
  if (!set) return;
  for (const db of Array.from(set)) {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
  }
  openHandlesByDbName.delete(dbName);
}

function deleteIndexedDatabaseSafe(dbName: string): Promise<void> {
  closeAllHandlesForDb(dbName);
  memoryFallbackByDbName.delete(dbName);
  knownScopedDbNames.delete(dbName);

  if (!hasIndexedDb()) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const guardTimer = setTimeout(finish, 1500);
    try {
      const req = indexedDB.deleteDatabase(dbName);
      req.onsuccess = () => {
        clearTimeout(guardTimer);
        finish();
      };
      req.onerror = () => {
        clearTimeout(guardTimer);
        finish();
      };
      req.onblocked = () => {
        closeAllHandlesForDb(dbName);
      };
    } catch {
      clearTimeout(guardTimer);
      finish();
    }
  });
}

/**
 * Ferme tous les handles ouverts concernés puis supprime les bases IndexedDB locales
 * (`meshcraft_reviews_db` et `meshcraft_reviews_db_*`), à l'exception éventuelle de `exceptUserId`.
 */
export async function purgeLocalReviewDatabases(exceptUserId?: string): Promise<void> {
  const keepName = exceptUserId ? getScopedDbName(exceptUserId) : null;
  const targets = new Set<string>();

  if (LEGACY_UNSCOPED_DB_NAME !== keepName) {
    targets.add(LEGACY_UNSCOPED_DB_NAME);
  }
  for (const known of Array.from(knownScopedDbNames)) {
    if (known !== keepName && (known === LEGACY_UNSCOPED_DB_NAME || known.startsWith(SCOPED_DB_PREFIX))) {
      targets.add(known);
    }
  }
  for (const memName of Array.from(memoryFallbackByDbName.keys())) {
    if (memName !== keepName) {
      targets.add(memName);
    }
  }
  for (const handleName of Array.from(openHandlesByDbName.keys())) {
    if (handleName !== keepName) {
      targets.add(handleName);
    }
  }

  if (hasIndexedDb() && typeof indexedDB.databases === 'function') {
    try {
      const dbs = await indexedDB.databases();
      for (const entry of dbs) {
        const name = entry?.name;
        if (
          typeof name === 'string' &&
          name !== keepName &&
          (name === LEGACY_UNSCOPED_DB_NAME || name.startsWith(SCOPED_DB_PREFIX))
        ) {
          targets.add(name);
        }
      }
    } catch {
      // Fallback sur la liste connue si indexedDB.databases() échoue
    }
  }

  await Promise.all(Array.from(targets).map((name) => deleteIndexedDatabaseSafe(name)));
}

function getMemoryFallbackStore(dbName: string): Map<string, SavedReviewSnapshot> {
  let store = memoryFallbackByDbName.get(dbName);
  if (!store) {
    store = new Map<string, SavedReviewSnapshot>();
    memoryFallbackByDbName.set(dbName, store);
  }
  return store;
}

function openScopedDb(dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
        db.createObjectStore(IDB_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      trackOpenHandle(dbName, db);
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        untrackHandle(dbName, db);
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open error'));
  });
}

async function idbPutRecord(dbName: string, snapshot: SavedReviewSnapshot): Promise<void> {
  if (!hasIndexedDb()) {
    getMemoryFallbackStore(dbName).set(snapshot.id, snapshot);
    return;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openScopedDb(dbName);
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(IDB_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write error'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      tx.objectStore(IDB_STORE_NAME).put(snapshot);
    });
  } catch (err: unknown) {
    if (isQuotaExceededError(err)) {
      throw err instanceof StorageQuotaExceededError
        ? err
        : new StorageQuotaExceededError(undefined, err);
    }
    getMemoryFallbackStore(dbName).set(snapshot.id, snapshot);
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
      untrackHandle(dbName, db);
    }
  }
}

async function idbGetRecord(dbName: string, id: string): Promise<SavedReviewSnapshot | null> {
  if (!hasIndexedDb()) {
    return getMemoryFallbackStore(dbName).get(id) ?? null;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openScopedDb(dbName);
    return await new Promise<SavedReviewSnapshot | null>((resolve, reject) => {
      const tx = db!.transaction(IDB_STORE_NAME, 'readonly');
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB read error'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore(IDB_STORE_NAME).get(id);
      req.onsuccess = () => resolve((req.result as SavedReviewSnapshot | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB read error'));
    });
  } catch {
    return getMemoryFallbackStore(dbName).get(id) ?? null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
      untrackHandle(dbName, db);
    }
  }
}

async function idbDeleteRecord(dbName: string, id: string): Promise<void> {
  getMemoryFallbackStore(dbName).delete(id);
  if (!hasIndexedDb()) return;
  let db: IDBDatabase | null = null;
  try {
    db = await openScopedDb(dbName);
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(IDB_STORE_NAME, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete error'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      tx.objectStore(IDB_STORE_NAME).delete(id);
    });
  } catch {
    // ignore
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
      untrackHandle(dbName, db);
    }
  }
}

async function idbListAllRecords(dbName: string): Promise<SavedReviewSnapshot[]> {
  if (!hasIndexedDb()) {
    return Array.from(getMemoryFallbackStore(dbName).values());
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openScopedDb(dbName);
    return await new Promise<SavedReviewSnapshot[]>((resolve, reject) => {
      const tx = db!.transaction(IDB_STORE_NAME, 'readonly');
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB list error'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      const req = tx.objectStore(IDB_STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as SavedReviewSnapshot[]) || []);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB list error'));
    });
  } catch {
    return Array.from(getMemoryFallbackStore(dbName).values());
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
      untrackHandle(dbName, db);
    }
  }
}

interface ReviewProtocolPayload {
  readonly picoInputs: PicoInputs;
  readonly rawClinicalQuestion?: string;
  readonly searchSettings: PipelineSettings;
  readonly resultData: SavedReviewResultData | null;
  readonly refinementCount: number;
  readonly importBatches?: readonly SourceImportBatch[];
  readonly deduplicationStats?: CorpusDeduplicationStats;
  readonly prosperoId?: string;
  readonly prosperoDraft?: ProsperoDraftRecord;
  readonly sourceReviewId?: string | null;
  readonly hasUnsavedNamedReviewChanges?: boolean;
}

interface CloudReviewListItemDto {
  readonly id: string;
  readonly schemaVersion: 1 | 2;
  readonly title: string;
  readonly wizardStep: ReviewWizardStep;
  readonly summary: SavedReviewSummary;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface CloudReviewDetailDto extends CloudReviewListItemDto {
  readonly protocol: Partial<ReviewProtocolPayload>;
  readonly articleCount: number;
  readonly robCount: number;
  readonly robEvaluations?: Record<string, Rob2ArticleEvaluation>;
}

interface CloudArticlesPageDto {
  readonly items: readonly {
    readonly recordId: string;
    readonly position: number;
    readonly status: string;
    readonly record: CanonicalStudyRecord;
  }[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
}

interface CloudRobListDto {
  readonly items: readonly {
    readonly recordId: string;
    readonly evaluation: Rob2ArticleEvaluation;
  }[];
}

type NormalizedSavedReviewSnapshot = SavedReviewSnapshot & {
  readonly screenedArticles: CanonicalStudyRecord[];
};

function normalizeSnapshotClean(
  snapshot: SavedReviewSnapshot,
  preserveUpdatedAt = false
): NormalizedSavedReviewSnapshot {
  const cleanSettings = sanitizeSearchSettings(snapshot.searchSettings);
  const hydratedArticles = (snapshot.screenedArticles || []).map((art) =>
    hydrateLegacyScreenedArticle(art)
  );
  const remappedRob = remapRobEvaluationsToCanonicalIds(
    snapshot.robEvaluations || {},
    hydratedArticles
  );
  const summary = computeReviewSummary(snapshot.resultData, hydratedArticles, remappedRob);
  const now = Date.now();

  return {
    schemaVersion: 2,
    id: snapshot.id,
    title: (snapshot.title || '').trim() || buildDefaultReviewTitle(snapshot.picoInputs),
    createdAt: Number.isFinite(snapshot.createdAt) ? snapshot.createdAt : now,
    updatedAt:
      preserveUpdatedAt && Number.isFinite(snapshot.updatedAt) ? snapshot.updatedAt : now,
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
}

function extractProtocolPayload(snapshot: SavedReviewSnapshot): ReviewProtocolPayload {
  return {
    picoInputs: snapshot.picoInputs,
    ...(snapshot.rawClinicalQuestion ? { rawClinicalQuestion: snapshot.rawClinicalQuestion } : {}),
    searchSettings: snapshot.searchSettings,
    resultData: snapshot.resultData,
    refinementCount: snapshot.refinementCount,
    ...(snapshot.importBatches && snapshot.importBatches.length > 0
      ? { importBatches: snapshot.importBatches }
      : {}),
    ...(snapshot.deduplicationStats ? { deduplicationStats: snapshot.deduplicationStats } : {}),
    ...(snapshot.prosperoId ? { prosperoId: snapshot.prosperoId } : {}),
    ...(snapshot.prosperoDraft ? { prosperoDraft: snapshot.prosperoDraft } : {}),
    ...(snapshot.sourceReviewId !== undefined ? { sourceReviewId: snapshot.sourceReviewId } : {}),
    ...(snapshot.hasUnsavedNamedReviewChanges !== undefined
      ? { hasUnsavedNamedReviewChanges: snapshot.hasUnsavedNamedReviewChanges }
      : {})
  };
}

function computeProtocolDigest(snapshot: SavedReviewSnapshot): string {
  const protocol = extractProtocolPayload(snapshot);
  return fnv1a64Hex(
    JSON.stringify({
      schemaVersion: snapshot.schemaVersion,
      title: snapshot.title,
      wizardStep: snapshot.wizardStep,
      summary: snapshot.summary,
      protocol
    })
  );
}

function buildLightweightSnapshotFromListItem(item: CloudReviewListItemDto): SavedReviewSnapshot {
  return {
    schemaVersion: item.schemaVersion,
    id: item.id,
    title: item.title,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    wizardStep: item.wizardStep,
    summary: item.summary,
    picoInputs: { p: '', i: '', c: '', o: '', not: '' },
    searchSettings: { strategy: 'balanced' },
    resultData: null,
    refinementCount: 0,
    screenedArticles: [],
    robEvaluations: {}
  };
}

interface PatchChunk<TUpsert> {
  readonly upserts: readonly TUpsert[];
  readonly deletedIds: readonly string[];
}

/**
 * Découpe un delta `{ upserts, deletedIds }` en paquets respectant simultanément :
 * - `upserts.length + deletedIds.length <= MAX_PATCH_OPS_PER_REQUEST` (100)
 * - `utf8ByteLength(JSON.stringify(chunk)) <= MAX_PATCH_BODY_BYTES` (1 Mo)
 */
export function chunkDeltaOperations<TUpsert>(
  upserts: readonly TUpsert[],
  deletedIds: readonly string[],
  maxOps = MAX_PATCH_OPS_PER_REQUEST,
  maxBytes = MAX_PATCH_BODY_BYTES
): PatchChunk<TUpsert>[] {
  const chunks: PatchChunk<TUpsert>[] = [];
  let currentUpserts: TUpsert[] = [];
  let currentDeletes: string[] = [];
  let currentBytes = 32; // enveloppe JSON {"upserts":[],"deletedIds":[]}

  const flush = () => {
    if (currentUpserts.length > 0 || currentDeletes.length > 0) {
      chunks.push({ upserts: currentUpserts, deletedIds: currentDeletes });
      currentUpserts = [];
      currentDeletes = [];
      currentBytes = 32;
    }
  };

  for (const item of upserts) {
    const itemBytes = utf8ByteLength(JSON.stringify(item)) + 1;
    const count = currentUpserts.length + currentDeletes.length;
    if (count > 0 && (count >= maxOps || currentBytes + itemBytes > maxBytes)) {
      flush();
    }
    currentUpserts.push(item);
    currentBytes += itemBytes;
  }

  for (const id of deletedIds) {
    const idBytes = utf8ByteLength(JSON.stringify(id)) + 1;
    const count = currentUpserts.length + currentDeletes.length;
    if (count > 0 && (count >= maxOps || currentBytes + idBytes > maxBytes)) {
      flush();
    }
    currentDeletes.push(id);
    currentBytes += idBytes;
  }

  flush();
  return chunks;
}

export function createCloudReviewStorageAdapter(
  options: CloudReviewStorageAdapterOptions
): CloudReviewStorageAdapter {
  const { userId, onSyncStateChange, onAuthError } = options;
  const draftDebounceMs = options.draftCloudDebounceMs ?? DEFAULT_DRAFT_CLOUD_DEBOUNCE_MS;
  const dbName = getScopedDbName(userId);
  knownScopedDbNames.add(dbName);

  let disposed = false;
  const abortController = new AbortController();
  let syncState: CloudSyncState = { status: 'synced' };

  const trackersByReview = new Map<string, ReviewSyncTracker>();
  const seededTrackerReviewIds = new Set<string>();
  const protocolDigestsByReview = new Map<string, string>();
  const remoteKnownReviewIds = new Set<string>();
  const deletedReviewIds = new Set<string>();
  const syncVersionByReview = new Map<string, number>();

  const inFlightByReview = new Map<string, Promise<void>>();
  const queuedSnapshotByReview = new Map<string, SavedReviewSnapshot>();
  const lastUnsyncedByReview = new Map<string, SavedReviewSnapshot>();

  let draftDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingDebouncedDraft: SavedReviewSnapshot | null = null;

  const isStale = (): boolean => disposed || abortController.signal.aborted;

  const setSyncState = (next: CloudSyncState): void => {
    if (isStale()) return;
    syncState = next;
    onSyncStateChange?.(next);
  };

  const getOrCreateTracker = (reviewId: string): ReviewSyncTracker => {
    let tracker = trackersByReview.get(reviewId);
    if (!tracker) {
      tracker = createReviewSyncTracker();
      trackersByReview.set(reviewId, tracker);
    }
    return tracker;
  };

  const clearDraftDebounce = (): void => {
    if (draftDebounceTimer !== null) {
      clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
  };

  const cancelPendingDraftSync = (): void => {
    clearDraftDebounce();
    pendingDebouncedDraft = null;
    queuedSnapshotByReview.delete(ACTIVE_DRAFT_ID);
    lastUnsyncedByReview.delete(ACTIVE_DRAFT_ID);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearDraftDebounce();
    pendingDebouncedDraft = null;
    queuedSnapshotByReview.clear();
    lastUnsyncedByReview.clear();
    abortController.abort();
    for (const tracker of trackersByReview.values()) {
      tracker.reset();
    }
    trackersByReview.clear();
    seededTrackerReviewIds.clear();
    protocolDigestsByReview.clear();
    remoteKnownReviewIds.clear();
    closeAllHandlesForDb(dbName);
  };

  const handleAuthInvalidation = async (errorCode: string): Promise<never> => {
    dispose();
    // Sur `session_invalid` (401), conserver `meshcraft_reviews_db_${userId}` pour ne pas perdre
    // le travail local non synchronisé avant reconnexion. Purger uniquement sur révocation/rejet.
    if (errorCode !== 'session_invalid') {
      clearLocalDraftSyncMeta(userId);
      await purgeLocalReviewDatabases();
    }
    onAuthError?.(errorCode);
    throw new CloudAuthInvalidatedError(errorCode);
  };

  const apiFetch = async (
    url: string,
    init: RequestInit
  ): Promise<Response> => {
    if (isStale()) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const res = await fetch(url, {
      ...init,
      credentials: 'same-origin',
      signal: abortController.signal
    });
    const authErrCode = res.headers.get(AUTH_ERROR_HEADER)?.trim() || null;
    if (authErrCode && (res.status === 401 || res.status === 403)) {
      inspectResponseForAuthInvalidation(res);
      await handleAuthInvalidation(authErrCode);
    }
    if (isStale()) {
      throw new DOMException('Aborted', 'AbortError');
    }
    return res;
  };

  const executeSingleCloudSync = async (
    rawSnapshot: SavedReviewSnapshot,
    versionAtStart: number
  ): Promise<void> => {
    const snapshot = normalizeSnapshotClean(rawSnapshot, true);
    const reviewId = snapshot.id;
    const isReviewStale = (): boolean =>
      isStale() ||
      deletedReviewIds.has(reviewId) ||
      (syncVersionByReview.get(reviewId) ?? 0) !== versionAtStart;

    if (isReviewStale()) return;

    // P0-5 : si la revue existe déjà en D1 (ex. connue après F5 via listReviews/loadActiveDraft)
    // mais que son tracker n'a pas encore été ensemencé dans cette session, hydrater le tracker
    // depuis D1 avant le calcul du delta pour garantir la suppression des articles/RoB retirés.
    if (remoteKnownReviewIds.has(reviewId) && !seededTrackerReviewIds.has(reviewId)) {
      const seededFromCloud = await fetchFullReviewFromCloud(reviewId, { persistToIdb: false });
      if (isReviewStale()) return;
      if (!seededFromCloud) {
        remoteKnownReviewIds.delete(reviewId);
        seededTrackerReviewIds.add(reviewId);
      }
    }

    const tracker = getOrCreateTracker(reviewId);
    const protocolDigest = computeProtocolDigest(snapshot);
    const articleDelta = tracker.computeArticleDelta(snapshot.screenedArticles);
    const robDelta = tracker.computeRobDelta(snapshot.robEvaluations);
    const needsProtocolPut =
      !remoteKnownReviewIds.has(reviewId) ||
      protocolDigestsByReview.get(reviewId) !== protocolDigest;

    if (!needsProtocolPut && !articleDelta.hasChanges && !robDelta.hasChanges) {
      lastUnsyncedByReview.delete(reviewId);
      if (reviewId === ACTIVE_DRAFT_ID) {
        const existingMeta = readLocalDraftSyncMeta(userId);
        writeLocalDraftSyncMeta(userId, {
          dirty: false,
          lastKnownCloudUpdatedAt: existingMeta?.lastKnownCloudUpdatedAt ?? snapshot.updatedAt
        });
      }
      setSyncState({ status: 'synced', lastSyncedAt: syncState.lastSyncedAt ?? Date.now() });
      return;
    }

    setSyncState({ status: 'syncing', lastSyncedAt: syncState.lastSyncedAt });

    try {
      let syncedServerUpdatedAt: number | null = null;

      // 1. PUT protocole/résumé OBLIGATOIREMENT en premier
      if (needsProtocolPut) {
        const putRes = await apiFetch(`/api/reviews/${encodeURIComponent(reviewId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            schemaVersion: snapshot.schemaVersion,
            title: snapshot.title,
            wizardStep: snapshot.wizardStep,
            summary: snapshot.summary,
            protocol: extractProtocolPayload(snapshot),
            createdAt: snapshot.createdAt
          })
        });

        if (isReviewStale()) return;

        if (putRes.status === 413) {
          lastUnsyncedByReview.set(reviewId, snapshot);
          setSyncState({ status: 'error', reason: 'payload_too_large', lastSyncedAt: syncState.lastSyncedAt });
          throw new CloudPayloadTooLargeError();
        }
        if (!putRes.ok) {
          lastUnsyncedByReview.set(reviewId, snapshot);
          setSyncState({ status: 'error', reason: 'server', lastSyncedAt: syncState.lastSyncedAt });
          throw new Error(`PUT /api/reviews/${reviewId} failed (${putRes.status})`);
        }

        const putBody = (await putRes.json().catch(() => null)) as { updatedAt?: unknown } | null;
        if (typeof putBody?.updatedAt === 'number' && Number.isFinite(putBody.updatedAt)) {
          syncedServerUpdatedAt =
            syncedServerUpdatedAt !== null
              ? Math.max(syncedServerUpdatedAt, putBody.updatedAt)
              : putBody.updatedAt;
          if (reviewId === ACTIVE_DRAFT_ID) {
            recordLocalDraftCloudWatermark(userId, syncedServerUpdatedAt, true);
          }
        }

        remoteKnownReviewIds.add(reviewId);
        seededTrackerReviewIds.add(reviewId);
        protocolDigestsByReview.set(reviewId, protocolDigest);
      }

      // 2. PATCH delta articles découpé en paquets <= 100 ops ET <= 1 Mo
      if (articleDelta.hasChanges) {
        const articleChunks = chunkDeltaOperations<SyncedArticleUpsert>(
          articleDelta.upserts,
          articleDelta.deletedIds
        );
        for (const chunk of articleChunks) {
          if (isReviewStale()) return;
          const patchRes = await apiFetch(`/api/reviews/${encodeURIComponent(reviewId)}/articles`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              upserts: chunk.upserts,
              deletedIds: chunk.deletedIds
            })
          });
          if (isReviewStale()) return;
          if (patchRes.status === 413) {
            lastUnsyncedByReview.set(reviewId, snapshot);
            setSyncState({ status: 'error', reason: 'payload_too_large', lastSyncedAt: syncState.lastSyncedAt });
            throw new CloudPayloadTooLargeError();
          }
          if (!patchRes.ok) {
            lastUnsyncedByReview.set(reviewId, snapshot);
            setSyncState({ status: 'error', reason: 'server', lastSyncedAt: syncState.lastSyncedAt });
            throw new Error(`PATCH /api/reviews/${reviewId}/articles failed (${patchRes.status})`);
          }
          const patchBody = (await patchRes.json().catch(() => null)) as { updatedAt?: unknown } | null;
          if (typeof patchBody?.updatedAt === 'number' && Number.isFinite(patchBody.updatedAt)) {
            syncedServerUpdatedAt =
              syncedServerUpdatedAt !== null
                ? Math.max(syncedServerUpdatedAt, patchBody.updatedAt)
                : patchBody.updatedAt;
            if (reviewId === ACTIVE_DRAFT_ID) {
              recordLocalDraftCloudWatermark(userId, syncedServerUpdatedAt, true);
            }
          }
        }
        if (isReviewStale()) return;
        tracker.commitArticles(snapshot.screenedArticles);
      }

      // 3. PATCH delta RoB découpé en paquets <= 100 ops ET <= 1 Mo
      if (robDelta.hasChanges) {
        const robChunks = chunkDeltaOperations<SyncedRobUpsert>(
          robDelta.upserts,
          robDelta.deletedIds
        );
        for (const chunk of robChunks) {
          if (isReviewStale()) return;
          const patchRes = await apiFetch(`/api/reviews/${encodeURIComponent(reviewId)}/rob`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              upserts: chunk.upserts,
              deletedIds: chunk.deletedIds
            })
          });
          if (isReviewStale()) return;
          if (patchRes.status === 413) {
            lastUnsyncedByReview.set(reviewId, snapshot);
            setSyncState({ status: 'error', reason: 'payload_too_large', lastSyncedAt: syncState.lastSyncedAt });
            throw new CloudPayloadTooLargeError();
          }
          if (!patchRes.ok) {
            lastUnsyncedByReview.set(reviewId, snapshot);
            setSyncState({ status: 'error', reason: 'server', lastSyncedAt: syncState.lastSyncedAt });
            throw new Error(`PATCH /api/reviews/${reviewId}/rob failed (${patchRes.status})`);
          }
          const patchBody = (await patchRes.json().catch(() => null)) as { updatedAt?: unknown } | null;
          if (typeof patchBody?.updatedAt === 'number' && Number.isFinite(patchBody.updatedAt)) {
            syncedServerUpdatedAt =
              syncedServerUpdatedAt !== null
                ? Math.max(syncedServerUpdatedAt, patchBody.updatedAt)
                : patchBody.updatedAt;
            if (reviewId === ACTIVE_DRAFT_ID) {
              recordLocalDraftCloudWatermark(userId, syncedServerUpdatedAt, true);
            }
          }
        }
        if (isReviewStale()) return;
        tracker.commitRob(snapshot.robEvaluations);
      }

      if (isReviewStale()) return;
      lastUnsyncedByReview.delete(reviewId);
      const syncedAtNow = Date.now();
      if (reviewId === ACTIVE_DRAFT_ID) {
        recordLocalDraftCloudWatermark(userId, syncedServerUpdatedAt, false, syncedAtNow);
      }
      broadcastCrossTabEvent({
        type: 'review_saved',
        userId,
        reviewId,
        updatedAt: syncedServerUpdatedAt ?? syncedAtNow
      });
      setSyncState({ status: 'synced', lastSyncedAt: syncedAtNow });
    } catch (err: unknown) {
      if (err instanceof CloudAuthInvalidatedError) {
        throw err;
      }
      if (isReviewStale() || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      if (err instanceof CloudPayloadTooLargeError) {
        throw err;
      }
      lastUnsyncedByReview.set(reviewId, snapshot);
      const isNetworkErr =
        err instanceof TypeError ||
        (err instanceof Error && /failed to fetch|network|offline|load failed/i.test(err.message));
      setSyncState({
        status: isNetworkErr ? 'offline' : 'error',
        reason: isNetworkErr ? 'network' : 'server',
        lastSyncedAt: syncState.lastSyncedAt
      });
      throw err;
    }
  };

  /**
   * File séquentielle single-flight + coalescing par `reviewId`.
   */
  const enqueueCloudSync = (snapshot: SavedReviewSnapshot): Promise<void> => {
    const reviewId = snapshot.id;
    deletedReviewIds.delete(reviewId);
    queuedSnapshotByReview.set(reviewId, snapshot);

    const existing = inFlightByReview.get(reviewId);
    if (existing) {
      return existing;
    }

    let runner: Promise<void> | null = null;
    runner = (async () => {
      try {
        while (!isStale() && !deletedReviewIds.has(reviewId)) {
          const nextSnap = queuedSnapshotByReview.get(reviewId);
          if (!nextSnap) break;
          queuedSnapshotByReview.delete(reviewId);
          const version = syncVersionByReview.get(reviewId) ?? 0;
          await executeSingleCloudSync(nextSnap, version);
        }
      } finally {
        if (inFlightByReview.get(reviewId) === runner) {
          inFlightByReview.delete(reviewId);
        }
      }
    })();

    inFlightByReview.set(reviewId, runner);
    return runner;
  };

  const fetchFullReviewFromCloud = async (
    id: string,
    opts?: { readonly persistToIdb?: boolean }
  ): Promise<SavedReviewSnapshot | null> => {
    const detailRes = await apiFetch(
      `/api/reviews/${encodeURIComponent(id)}?includeRob=1`,
      { method: 'GET', headers: { Accept: 'application/json' } }
    );
    if (detailRes.status === 404) {
      return null;
    }
    if (!detailRes.ok) {
      throw new Error(`GET /api/reviews/${id} failed (${detailRes.status})`);
    }

    const detail = (await detailRes.json()) as CloudReviewDetailDto;
    if (isStale()) return null;

    // Pagination complète des articles par pages de 500
    const allArticles: CanonicalStudyRecord[] = [];
    let offset = 0;
    let hasMore = detail.articleCount > 0;
    while (hasMore) {
      const pageRes = await apiFetch(
        `/api/reviews/${encodeURIComponent(id)}/articles?offset=${offset}&limit=${ARTICLES_PAGE_LIMIT}`,
        { method: 'GET', headers: { Accept: 'application/json' } }
      );
      if (!pageRes.ok) {
        throw new Error(`GET /api/reviews/${id}/articles failed (${pageRes.status})`);
      }
      const page = (await pageRes.json()) as CloudArticlesPageDto;
      if (isStale()) return null;
      for (const item of page.items) {
        allArticles.push(hydrateLegacyScreenedArticle(item.record));
      }
      offset += page.items.length;
      hasMore = page.hasMore && page.items.length > 0;
    }

    // Fallback si robEvaluations n'a pas été inclus dans detail
    let robMap: Record<string, Rob2ArticleEvaluation> = detail.robEvaluations ?? {};
    if (!detail.robEvaluations && detail.robCount > 0) {
      const robRes = await apiFetch(`/api/reviews/${encodeURIComponent(id)}/rob`, {
        method: 'GET',
        headers: { Accept: 'application/json' }
      });
      if (robRes.ok) {
        const robList = (await robRes.json()) as CloudRobListDto;
        robMap = {};
        for (const item of robList.items) {
          robMap[item.recordId] = item.evaluation;
        }
      }
    }

    if (isStale()) return null;

    const proto = detail.protocol || {};
    const snapshot = normalizeSnapshotClean(
      {
        schemaVersion: detail.schemaVersion,
        id: detail.id,
        title: detail.title,
        createdAt: detail.createdAt,
        updatedAt: detail.updatedAt,
        wizardStep: detail.wizardStep,
        summary: detail.summary,
        picoInputs: proto.picoInputs ?? { p: '', i: '', c: '', o: '', not: '' },
        ...(proto.rawClinicalQuestion ? { rawClinicalQuestion: proto.rawClinicalQuestion } : {}),
        searchSettings: proto.searchSettings ?? { strategy: 'balanced' },
        resultData: proto.resultData ?? null,
        refinementCount: proto.refinementCount ?? 0,
        screenedArticles: allArticles,
        robEvaluations: robMap,
        ...(proto.importBatches ? { importBatches: proto.importBatches } : {}),
        ...(proto.deduplicationStats ? { deduplicationStats: proto.deduplicationStats } : {}),
        ...(proto.prosperoId ? { prosperoId: proto.prosperoId } : {}),
        ...(proto.prosperoDraft ? { prosperoDraft: proto.prosperoDraft } : {}),
        ...(proto.sourceReviewId !== undefined ? { sourceReviewId: proto.sourceReviewId } : {}),
        ...(proto.hasUnsavedNamedReviewChanges !== undefined
          ? { hasUnsavedNamedReviewChanges: proto.hasUnsavedNamedReviewChanges }
          : {})
      },
      true
    );

    if (isStale()) return null;

    // Hydrate le tracker avec l'état exact présent en D1 (évite toute réécriture inutile)
    remoteKnownReviewIds.add(id);
    seededTrackerReviewIds.add(id);
    if (snapshot.sourceReviewId && snapshot.sourceReviewId !== ACTIVE_DRAFT_ID) {
      remoteKnownReviewIds.add(snapshot.sourceReviewId);
    }
    protocolDigestsByReview.set(id, computeProtocolDigest(snapshot));
    getOrCreateTracker(id).seed(snapshot.screenedArticles, snapshot.robEvaluations);

    if (opts?.persistToIdb !== false) {
      await idbPutRecord(dbName, snapshot);
    }
    return snapshot;
  };

  const listReviews = async (): Promise<SavedReviewSnapshot[]> => {
    if (isStale()) return [];
    try {
      const res = await apiFetch('/api/reviews', {
        method: 'GET',
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) {
        throw new Error(`GET /api/reviews failed (${res.status})`);
      }
      const data = (await res.json()) as { readonly reviews?: readonly CloudReviewListItemDto[] };
      if (isStale()) return [];
      const remoteItems = data.reviews ?? [];
      const localRecords = await idbListAllRecords(dbName);
      if (isStale()) return [];
      const localById = new Map(localRecords.map((r) => [r.id, r]));

      const merged: SavedReviewSnapshot[] = [];
      for (const item of remoteItems) {
        remoteKnownReviewIds.add(item.id);
        const cached = localById.get(item.id);
        if (cached && cached.updatedAt >= item.updatedAt) {
          merged.push({ ...cached, title: item.title, wizardStep: item.wizardStep, summary: item.summary });
        } else {
          merged.push(buildLightweightSnapshotFromListItem(item));
        }
      }
      setSyncState({ status: 'synced', lastSyncedAt: syncState.lastSyncedAt ?? Date.now() });
      return merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch (err: unknown) {
      if (err instanceof CloudAuthInvalidatedError) {
        throw err;
      }
      if (isStale()) return [];
      setSyncState({ status: 'offline', reason: 'network', lastSyncedAt: syncState.lastSyncedAt });
      const cached = await idbListAllRecords(dbName);
      return cached
        .filter((r) => r && r.id !== ACTIVE_DRAFT_ID)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
  };

  const getReview = async (id: string): Promise<SavedReviewSnapshot | null> => {
    if (isStale()) return null;
    try {
      const remote = await fetchFullReviewFromCloud(id);
      if (isStale()) return null;
      if (remote) {
        setSyncState({ status: 'synced', lastSyncedAt: Date.now() });
        return remote;
      }
      return null;
    } catch (err: unknown) {
      if (err instanceof CloudAuthInvalidatedError) {
        throw err;
      }
      if (isStale()) return null;
      setSyncState({ status: 'offline', reason: 'network', lastSyncedAt: syncState.lastSyncedAt });
      return idbGetRecord(dbName, id);
    }
  };

  const saveReview = async (snapshot: SavedReviewSnapshot): Promise<SavedReviewSnapshot> => {
    if (snapshot.id === ACTIVE_DRAFT_ID) {
      throw new Error('Reserved draft identifier cannot be saved as a named review.');
    }
    if (isStale()) return snapshot;
    const normalized = normalizeSnapshotClean(snapshot, false);
    await idbPutRecord(dbName, normalized);
    if (isStale()) return normalized;
    await enqueueCloudSync(normalized);
    return normalized;
  };

  const deleteReview = async (id: string): Promise<void> => {
    if (id === ACTIVE_DRAFT_ID) return;
    if (isStale()) return;

    deletedReviewIds.add(id);
    syncVersionByReview.set(id, (syncVersionByReview.get(id) ?? 0) + 1);
    queuedSnapshotByReview.delete(id);
    lastUnsyncedByReview.delete(id);

    const existingInFlight = inFlightByReview.get(id);
    if (existingInFlight) {
      try {
        await existingInFlight;
      } catch {
        // ignore in-flight failure for a review being deleted
      }
    }

    await idbDeleteRecord(dbName, id);
    trackersByReview.delete(id);
    seededTrackerReviewIds.delete(id);
    protocolDigestsByReview.delete(id);
    remoteKnownReviewIds.delete(id);

    if (isStale()) return;

    try {
      const res = await apiFetch(`/api/reviews/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' }
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`DELETE /api/reviews/${id} failed (${res.status})`);
      }
      setSyncState({ status: 'synced', lastSyncedAt: Date.now() });
    } catch (err: unknown) {
      if (err instanceof CloudAuthInvalidatedError) {
        throw err;
      }
      if (isStale()) return;
      setSyncState({ status: 'offline', reason: 'network', lastSyncedAt: syncState.lastSyncedAt });
      throw err;
    }
  };

  const saveActiveDraftLocal = async (
    snapshot: Omit<SavedReviewSnapshot, 'id'>
  ): Promise<SavedReviewSnapshot> => {
    const normalized = normalizeSnapshotClean({ ...snapshot, id: ACTIVE_DRAFT_ID }, false);
    if (isStale()) return normalized;
    await idbPutRecord(dbName, normalized);
    const prevMeta = readLocalDraftSyncMeta(userId);
    writeLocalDraftSyncMeta(userId, {
      dirty: true,
      lastKnownCloudUpdatedAt: prevMeta?.lastKnownCloudUpdatedAt ?? null
    });
    return normalized;
  };

  const saveActiveDraft = async (
    snapshot: Omit<SavedReviewSnapshot, 'id'>
  ): Promise<SavedReviewSnapshot> => {
    const normalized = await saveActiveDraftLocal(snapshot);
    if (isStale()) return normalized;
    deletedReviewIds.delete(ACTIVE_DRAFT_ID);
    pendingDebouncedDraft = normalized;
    lastUnsyncedByReview.set(ACTIVE_DRAFT_ID, normalized);
    setSyncState({ status: 'syncing', lastSyncedAt: syncState.lastSyncedAt });
    clearDraftDebounce();
    draftDebounceTimer = setTimeout(() => {
      draftDebounceTimer = null;
      const toSync = pendingDebouncedDraft;
      pendingDebouncedDraft = null;
      if (toSync && !isStale() && !deletedReviewIds.has(ACTIVE_DRAFT_ID)) {
        void enqueueCloudSync(toSync).catch(() => {});
      }
    }, draftDebounceMs);
    return normalized;
  };

  const saveActiveDraftImmediate = async (
    snapshot: Omit<SavedReviewSnapshot, 'id'>
  ): Promise<SavedReviewSnapshot> => {
    // Nettoyer synchroniquement le timer/brouillon en attente AVANT l'await IDB
    // pour éviter tout double envoi concurrent lors d'un flush.
    clearDraftDebounce();
    pendingDebouncedDraft = null;
    if (!isStale()) {
      setSyncState({ status: 'syncing', lastSyncedAt: syncState.lastSyncedAt });
    }
    const normalized = await saveActiveDraftLocal(snapshot);
    if (isStale()) return normalized;
    deletedReviewIds.delete(ACTIVE_DRAFT_ID);
    await enqueueCloudSync(normalized).catch(() => {});
    return normalized;
  };

  const loadActiveDraft = async (): Promise<SavedReviewSnapshot | null> => {
    if (isStale()) return null;
    const localDraft = await idbGetRecord(dbName, ACTIVE_DRAFT_ID);
    if (isStale()) return null;

    let cloudDraft: SavedReviewSnapshot | null = null;
    let cloudReachable = true;
    try {
      cloudDraft = await fetchFullReviewFromCloud(ACTIVE_DRAFT_ID);
    } catch (err: unknown) {
      if (err instanceof CloudAuthInvalidatedError) {
        throw err;
      }
      cloudReachable = false;
      if (!isStale()) {
        setSyncState({ status: 'offline', reason: 'network', lastSyncedAt: syncState.lastSyncedAt });
      }
    }

    if (isStale()) return null;

    if (localDraft?.sourceReviewId && localDraft.sourceReviewId !== ACTIVE_DRAFT_ID) {
      remoteKnownReviewIds.add(localDraft.sourceReviewId);
    }

    if (localDraft && cloudDraft) {
      const localMeta = readLocalDraftSyncMeta(userId);
      if (
        shouldPreferLocalDraftOverCloud({
          meta: localMeta,
          cloudUpdatedAt: cloudDraft.updatedAt
        })
      ) {
        // Brouillon local marqué `dirty` (modifications locales non synchronisées reposant
        // sur la même version serveur ou plus récente) : tracker déjà initialisé depuis cloudDraft.
        await idbPutRecord(dbName, localDraft);
        lastUnsyncedByReview.set(ACTIVE_DRAFT_ID, localDraft);
        if (cloudReachable) {
          void enqueueCloudSync(localDraft).catch(() => {});
        }
        return localDraft;
      }
      writeLocalDraftSyncMeta(userId, {
        dirty: false,
        lastKnownCloudUpdatedAt: cloudDraft.updatedAt
      });
      return cloudDraft;
    }

    if (cloudDraft) {
      writeLocalDraftSyncMeta(userId, {
        dirty: false,
        lastKnownCloudUpdatedAt: cloudDraft.updatedAt
      });
      return cloudDraft;
    }

    if (localDraft) {
      lastUnsyncedByReview.set(ACTIVE_DRAFT_ID, localDraft);
      if (cloudReachable) {
        void enqueueCloudSync(localDraft).catch(() => {});
      }
      return localDraft;
    }

    return null;
  };

  const clearActiveDraft = async (): Promise<void> => {
    if (isStale()) return;
    clearDraftDebounce();
    pendingDebouncedDraft = null;
    deletedReviewIds.add(ACTIVE_DRAFT_ID);
    syncVersionByReview.set(ACTIVE_DRAFT_ID, (syncVersionByReview.get(ACTIVE_DRAFT_ID) ?? 0) + 1);
    queuedSnapshotByReview.delete(ACTIVE_DRAFT_ID);
    lastUnsyncedByReview.delete(ACTIVE_DRAFT_ID);

    await idbDeleteRecord(dbName, ACTIVE_DRAFT_ID);
    clearLocalDraftSyncMeta(userId);
    trackersByReview.delete(ACTIVE_DRAFT_ID);
    seededTrackerReviewIds.delete(ACTIVE_DRAFT_ID);
    protocolDigestsByReview.delete(ACTIVE_DRAFT_ID);
    remoteKnownReviewIds.delete(ACTIVE_DRAFT_ID);

    if (isStale()) return;
    try {
      const res = await apiFetch(`/api/reviews/${encodeURIComponent(ACTIVE_DRAFT_ID)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' }
      });
      if (!res.ok && res.status !== 404) {
        setSyncState({ status: 'offline', reason: 'network', lastSyncedAt: syncState.lastSyncedAt });
      }
    } catch (err: unknown) {
      if (err instanceof CloudAuthInvalidatedError) {
        throw err;
      }
    }
  };

  const flushPendingSyncInternal = async (rethrowOnError: boolean): Promise<boolean> => {
    if (isStale()) return false;
    clearDraftDebounce();
    let hadPending = false;
    if (pendingDebouncedDraft && !deletedReviewIds.has(ACTIVE_DRAFT_ID)) {
      hadPending = true;
      const draft = pendingDebouncedDraft;
      pendingDebouncedDraft = null;
      if (rethrowOnError) {
        await enqueueCloudSync(draft);
      } else {
        await enqueueCloudSync(draft).catch(() => {});
      }
    }
    const unsynced = Array.from(lastUnsyncedByReview.values());
    for (const snap of unsynced) {
      if (isStale() || deletedReviewIds.has(snap.id)) continue;
      hadPending = true;
      if (rethrowOnError) {
        await enqueueCloudSync(snap);
      } else {
        await enqueueCloudSync(snap).catch(() => {});
      }
    }
    return hadPending;
  };

  const flushPendingSync = async (): Promise<void> => {
    await flushPendingSyncInternal(false);
  };

  const retryPendingSync = async (): Promise<void> => {
    if (isStale()) return;
    const hadPending = await flushPendingSyncInternal(true);
    if (!hadPending && (syncState.status === 'offline' || syncState.status === 'error')) {
      // Vérifie la connectivité si aucune revue n'était en attente
      await listReviews();
    }
  };

  const hasPendingSync = (): boolean =>
    !isStale() &&
    (draftDebounceTimer !== null ||
      pendingDebouncedDraft !== null ||
      inFlightByReview.size > 0 ||
      queuedSnapshotByReview.size > 0 ||
      lastUnsyncedByReview.size > 0);

  return {
    userId,
    listReviews,
    getReview,
    saveReview,
    deleteReview,
    saveActiveDraft,
    saveActiveDraftImmediate,
    cancelPendingDraftSync,
    loadActiveDraft,
    clearActiveDraft,
    flushPendingSync,
    retryPendingSync,
    hasPendingSync,
    getSyncState: () => syncState,
    dispose
  };
}

/**
 * Persiste directement un brouillon local dans `meshcraft_reviews_db_${userId}` (marqué `dirty: true`),
 * utilisable même après `adapter.dispose()` lors d'une expiration de session (`session_invalid`)
 * afin de préserver intégralement le travail non synchronisé avant démontage.
 */
export async function persistLocalDraftSnapshot(
  userId: string,
  snapshot: Omit<SavedReviewSnapshot, 'id'>
): Promise<void> {
  const cleanUserId = (userId || '').trim();
  if (!cleanUserId) return;
  const dbName = getScopedDbName(cleanUserId);
  knownScopedDbNames.add(dbName);
  const normalized = normalizeSnapshotClean({ ...snapshot, id: ACTIVE_DRAFT_ID }, false);
  await idbPutRecord(dbName, normalized);
  const prevMeta = readLocalDraftSyncMeta(cleanUserId);
  writeLocalDraftSyncMeta(cleanUserId, {
    dirty: true,
    lastKnownCloudUpdatedAt: prevMeta?.lastKnownCloudUpdatedAt ?? null
  });
}
