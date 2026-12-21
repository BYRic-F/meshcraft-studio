/**
 * Lecture paginée déterministe et synchronisation en delta des notices (`GET` / `PATCH /api/reviews/:id/articles`).
 */

import { jsonResponse } from '../../../_shared/auth';
import {
  D1_BATCH_CHUNK_SIZE,
  MAX_RECORD_ITEM_BYTES,
  assertReviewOwnership,
  executeInBatches,
  isPlainObject,
  isValidPosition,
  isValidRecordId,
  isValidReviewId,
  safeJsonParse,
  stripSensitiveKeys,
  utf8ByteLength
} from '../../../_shared/reviews';
import type { Env, PagesFunctionData } from '../../../_shared/types';

interface ArticleRow {
  readonly record_id: string;
  readonly position: number;
  readonly status: string;
  readonly record_json: string;
  readonly updated_at: number;
}

const VALID_ARTICLE_STATUSES = new Set(['pending', 'included', 'maybe', 'excluded', 'error']);

function parseNonNegativeInt(raw: string | null, fallback: number): number | null {
  if (raw === null || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export const onRequestGet: PagesFunction<Env, 'id', PagesFunctionData> = async (context) => {
  const { request, env, params, data } = context;
  const user = data.user;
  if (!env.DB || !user) {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  const reviewId = typeof params.id === 'string' ? params.id : '';
  if (!isValidReviewId(reviewId)) {
    return jsonResponse({ error: 'invalid_review_id', message: 'Identifiant de revue invalide.' }, 400);
  }

  if (!(await assertReviewOwnership(env.DB, user.id, reviewId))) {
    return jsonResponse({ error: 'review_not_found', message: 'Revue introuvable.' }, 404);
  }

  const url = new URL(request.url);
  const offset = parseNonNegativeInt(url.searchParams.get('offset'), 0);
  const rawLimit = parseNonNegativeInt(url.searchParams.get('limit'), 500);

  if (offset === null || rawLimit === null || rawLimit < 1 || rawLimit > 1000) {
    return jsonResponse(
      { error: 'invalid_pagination', message: 'Paramètres de pagination invalides (offset >= 0, 1 <= limit <= 1000).' },
      400
    );
  }

  const [countRow, listRes] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS total FROM review_articles WHERE user_id = ?1 AND review_id = ?2`
    )
      .bind(user.id, reviewId)
      .first<{ readonly total: number }>(),
    env.DB.prepare(
      `SELECT record_id, position, status, record_json, updated_at
         FROM review_articles
        WHERE user_id = ?1 AND review_id = ?2
        ORDER BY position ASC, record_id ASC
        LIMIT ?3 OFFSET ?4`
    )
      .bind(user.id, reviewId, rawLimit, offset)
      .all<ArticleRow>()
  ]);

  const total = countRow?.total ?? 0;
  const rows = listRes.results ?? [];
  const items = rows.map((row) => ({
    recordId: row.record_id,
    position: row.position,
    status: row.status,
    record: safeJsonParse(row.record_json, {}),
    updatedAt: row.updated_at
  }));

  return jsonResponse({
    items,
    total,
    offset,
    limit: rawLimit,
    hasMore: offset + items.length < total
  });
};

export const onRequestPatch: PagesFunction<Env, 'id', PagesFunctionData> = async (context) => {
  const { request, env, params, data } = context;
  const user = data.user;
  if (!env.DB || !user) {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  const reviewId = typeof params.id === 'string' ? params.id : '';
  if (!isValidReviewId(reviewId)) {
    return jsonResponse({ error: 'invalid_review_id', message: 'Identifiant de revue invalide.' }, 400);
  }

  if (!(await assertReviewOwnership(env.DB, user.id, reviewId))) {
    return jsonResponse({ error: 'review_not_found', message: 'Revue introuvable.' }, 404);
  }

  let body: { readonly upserts?: unknown; readonly deletedIds?: unknown };
  try {
    body = (await request.json()) as { readonly upserts?: unknown; readonly deletedIds?: unknown };
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'Corps JSON mal formé.' }, 400);
  }

  if (!isPlainObject(body)) {
    return jsonResponse({ error: 'invalid_payload', message: 'Objet JSON attendu.' }, 400);
  }

  const rawUpserts = body.upserts === undefined ? [] : body.upserts;
  const rawDeletes = body.deletedIds === undefined ? [] : body.deletedIds;

  if (!Array.isArray(rawUpserts) || !Array.isArray(rawDeletes)) {
    return jsonResponse(
      { error: 'invalid_payload', message: 'upserts et deletedIds doivent être des tableaux.' },
      400
    );
  }

  // No-op strict si delta vide (0 écriture D1)
  if (rawUpserts.length === 0 && rawDeletes.length === 0) {
    return jsonResponse({ upserts: 0, deletes: 0 });
  }

  const now = Date.now();
  const statements: D1PreparedStatement[] = [];

  for (const item of rawUpserts) {
    if (!isPlainObject(item)) {
      return jsonResponse({ error: 'invalid_article_upsert', message: 'Entrée upsert invalide.' }, 400);
    }
    const { recordId, position, status, record } = item;
    if (!isValidRecordId(recordId)) {
      return jsonResponse({ error: 'invalid_record_id', message: 'recordId invalide.' }, 400);
    }
    if (!isValidPosition(position)) {
      return jsonResponse({ error: 'invalid_position', message: 'position doit être un entier >= 0.' }, 400);
    }
    if (!isPlainObject(record)) {
      return jsonResponse({ error: 'invalid_record', message: 'Objet record requis.' }, 400);
    }
    const normalizedStatus =
      typeof status === 'string' && VALID_ARTICLE_STATUSES.has(status)
        ? status
        : typeof record.status === 'string' && VALID_ARTICLE_STATUSES.has(record.status)
          ? record.status
          : 'pending';

    const cleanRecord = stripSensitiveKeys(record);
    const recordJson = JSON.stringify(cleanRecord);
    const recordBytes = utf8ByteLength(recordJson);
    if (recordBytes > MAX_RECORD_ITEM_BYTES) {
      return jsonResponse(
        {
          error: 'payload_too_large',
          message: `La notice ${recordId} dépasse la taille maximale autorisée de 200 Ko.`,
          maxBytes: MAX_RECORD_ITEM_BYTES,
          actualBytes: recordBytes
        },
        413
      );
    }

    statements.push(
      env.DB.prepare(
        `INSERT INTO review_articles (
           user_id, review_id, record_id, position, status, record_json, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(user_id, review_id, record_id) DO UPDATE SET
           position = excluded.position,
           status = excluded.status,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`
      ).bind(user.id, reviewId, recordId, position, normalizedStatus, recordJson, now)
    );
  }

  for (const deletedId of rawDeletes) {
    if (!isValidRecordId(deletedId)) {
      return jsonResponse({ error: 'invalid_record_id', message: 'recordId de suppression invalide.' }, 400);
    }
    statements.push(
      env.DB.prepare(
        `DELETE FROM review_articles WHERE user_id = ?1 AND review_id = ?2 AND record_id = ?3`
      ).bind(user.id, reviewId, deletedId)
    );
  }

  statements.push(
    env.DB.prepare(
      `UPDATE reviews SET updated_at = ?1 WHERE user_id = ?2 AND id = ?3`
    ).bind(now, user.id, reviewId)
  );

  await executeInBatches(env.DB, statements, D1_BATCH_CHUNK_SIZE);

  return jsonResponse({
    upserts: rawUpserts.length,
    deletes: rawDeletes.length,
    updatedAt: now
  });
};
