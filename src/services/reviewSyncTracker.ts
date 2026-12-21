/**
 * Suivi déterministe des deltas de synchronisation pour les revues systématiques (D1).
 *
 * Calcule uniquement les notices (`CanonicalStudyRecord`) et évaluations RoB (`Rob2ArticleEvaluation`)
 * ajoutées, modifiées, déplacées (`position`) ou supprimées depuis la dernière synchronisation validée,
 * afin de préserver strictement le quota d'écritures Cloudflare D1 (100 000 row writes/jour).
 */

import type { CanonicalStudyRecord } from './studyRecordTypes';
import type { Rob2ArticleEvaluation } from './localAiService';

const FNV64_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV64_PRIME = 0x100000001b3n;
const FNV64_MASK = 0xffffffffffffffffn;

/**
 * Sérialisation JSON canonique (clés d'objets triées récursivement) afin qu'un objet
 * avec les mêmes champs dans un ordre de clés différent produise la même empreinte.
 */
function canonicalJsonStringify(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const val = obj[key];
    if (val === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalJsonStringify(val)}`);
  }
  return `{${entries.join(',')}}`;
}

/**
 * Empreinte déterministe FNV-1a 64 bits (hexadécimal sur 16 caractères) sur une chaîne UTF-16.
 */
export function fnv1a64Hex(input: string): string {
  let hash = FNV64_OFFSET_BASIS;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    hash ^= BigInt(code & 0xff);
    hash = (hash * FNV64_PRIME) & FNV64_MASK;
    if (code > 0xff) {
      hash ^= BigInt((code >>> 8) & 0xff);
      hash = (hash * FNV64_PRIME) & FNV64_MASK;
    }
  }
  return hash.toString(16).padStart(16, '0');
}

export function computeArticleSyncDigest(
  article: CanonicalStudyRecord,
  position: number
): string {
  return fnv1a64Hex(`${position}|${canonicalJsonStringify(article)}`);
}

export function computeRobSyncDigest(evaluation: Rob2ArticleEvaluation): string {
  return fnv1a64Hex(canonicalJsonStringify(evaluation));
}

export interface SyncedArticleUpsert {
  readonly recordId: string;
  readonly position: number;
  readonly status: CanonicalStudyRecord['status'];
  readonly record: CanonicalStudyRecord;
}

export interface ArticleSyncDelta {
  readonly upserts: readonly SyncedArticleUpsert[];
  readonly deletedIds: readonly string[];
  readonly hasChanges: boolean;
}

export interface SyncedRobUpsert {
  readonly recordId: string;
  readonly evaluation: Rob2ArticleEvaluation;
}

export interface RobSyncDelta {
  readonly upserts: readonly SyncedRobUpsert[];
  readonly deletedIds: readonly string[];
  readonly hasChanges: boolean;
}

export interface ReviewSyncTracker {
  readonly seed: (
    articles: readonly CanonicalStudyRecord[],
    robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
  ) => void;
  readonly computeArticleDelta: (articles: readonly CanonicalStudyRecord[]) => ArticleSyncDelta;
  readonly commitArticles: (articles: readonly CanonicalStudyRecord[]) => void;
  readonly computeRobDelta: (
    robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
  ) => RobSyncDelta;
  readonly commitRob: (
    robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
  ) => void;
  readonly reset: () => void;
  readonly getTrackedCounts: () => { readonly articles: number; readonly rob: number };
}

/**
 * Crée un tracker d'état de synchronisation en delta pour une revue active.
 * Sépare explicitement `compute*Delta` (lecture pure) et `commit*` (appelé après accusé D1)
 * afin qu'un échec réseau ne fasse jamais perdre les modifications en attente.
 */
export function createReviewSyncTracker(): ReviewSyncTracker {
  const syncedArticleDigests = new Map<string, string>();
  const syncedRobDigests = new Map<string, string>();

  const commitArticles = (articles: readonly CanonicalStudyRecord[]): void => {
    syncedArticleDigests.clear();
    for (let position = 0; position < articles.length; position++) {
      const article = articles[position];
      syncedArticleDigests.set(article.id, computeArticleSyncDigest(article, position));
    }
  };

  const commitRob = (
    robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
  ): void => {
    syncedRobDigests.clear();
    for (const [recordId, evaluation] of Object.entries(robEvaluations)) {
      if (!evaluation) continue;
      syncedRobDigests.set(recordId, computeRobSyncDigest(evaluation));
    }
  };

  const seed = (
    articles: readonly CanonicalStudyRecord[],
    robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
  ): void => {
    commitArticles(articles);
    commitRob(robEvaluations);
  };

  const computeArticleDelta = (
    articles: readonly CanonicalStudyRecord[]
  ): ArticleSyncDelta => {
    const upserts: SyncedArticleUpsert[] = [];
    const seenIds = new Set<string>();

    for (let position = 0; position < articles.length; position++) {
      const article = articles[position];
      const recordId = article.id;
      seenIds.add(recordId);
      const nextDigest = computeArticleSyncDigest(article, position);
      if (syncedArticleDigests.get(recordId) !== nextDigest) {
        upserts.push({
          recordId,
          position,
          status: article.status,
          record: article
        });
      }
    }

    const deletedIds: string[] = [];
    for (const existingId of syncedArticleDigests.keys()) {
      if (!seenIds.has(existingId)) {
        deletedIds.push(existingId);
      }
    }

    return {
      upserts,
      deletedIds,
      hasChanges: upserts.length > 0 || deletedIds.length > 0
    };
  };

  const computeRobDelta = (
    robEvaluations: Readonly<Record<string, Rob2ArticleEvaluation>>
  ): RobSyncDelta => {
    const upserts: SyncedRobUpsert[] = [];
    const seenIds = new Set<string>();

    for (const [recordId, evaluation] of Object.entries(robEvaluations)) {
      if (!evaluation) continue;
      seenIds.add(recordId);
      const nextDigest = computeRobSyncDigest(evaluation);
      if (syncedRobDigests.get(recordId) !== nextDigest) {
        upserts.push({ recordId, evaluation });
      }
    }

    const deletedIds: string[] = [];
    for (const existingId of syncedRobDigests.keys()) {
      if (!seenIds.has(existingId)) {
        deletedIds.push(existingId);
      }
    }

    return {
      upserts,
      deletedIds,
      hasChanges: upserts.length > 0 || deletedIds.length > 0
    };
  };

  const reset = (): void => {
    syncedArticleDigests.clear();
    syncedRobDigests.clear();
  };

  const getTrackedCounts = (): { readonly articles: number; readonly rob: number } => ({
    articles: syncedArticleDigests.size,
    rob: syncedRobDigests.size
  });

  return {
    seed,
    computeArticleDelta,
    commitArticles,
    computeRobDelta,
    commitRob,
    reset,
    getTrackedCounts
  };
}
