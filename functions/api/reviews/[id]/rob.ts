/**
 * Lecture et synchronisation en delta des évaluations RoB (`GET` / `PATCH /api/reviews/:id/rob`).
 */

import { jsonResponse } from '../../../_shared/auth';
import {
  D1_BATCH_CHUNK_SIZE,
  MAX_RECORD_ITEM_BYTES,
  assertReviewOwnership,
  executeInBatches,
  isPlainObject,
  isValidRecordId,
  isValidReviewId,
  safeJsonParse,
  stripSensitiveKeys,
  utf8ByteLength
} from '../../../_shared/reviews';
import type { Env, PagesFunctionData } from '../../../_shared/types';

interface RobRow {
  readonly record_id: string;
  readonly evaluation_json: string;
  readonly updated_at: number;
}

export const onRequestGet: PagesFunction<Env, 'id', PagesFunctionData> = async (context) => {
  const { env, params, data } = context;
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

  const result = await env.DB.prepare(
    `SELECT record_id, evaluation_json, updated_at
       FROM review_rob_evaluations
      WHERE user_id = ?1 AND review_id = ?2
      ORDER BY record_id ASC`
  )
    .bind(user.id, reviewId)
    .all<RobRow>();

  const items = (result.results ?? []).map((row) => ({
    recordId: row.record_id,
    evaluation: safeJsonParse(row.evaluation_json, {}),
    updatedAt: row.updated_at
  }));

  return jsonResponse({ items });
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
      return jsonResponse({ error: 'invalid_rob_upsert', message: 'Entrée upsert RoB invalide.' }, 400);
    }
    const { recordId, evaluation } = item;
    if (!isValidRecordId(recordId)) {
      return jsonResponse({ error: 'invalid_record_id', message: 'recordId invalide.' }, 400);
    }
    if (!isPlainObject(evaluation)) {
      return jsonResponse({ error: 'invalid_evaluation', message: 'Objet evaluation requis.' }, 400);
    }

    const cleanEvaluation = stripSensitiveKeys(evaluation);
    const evaluationJson = JSON.stringify(cleanEvaluation);
    const evalBytes = utf8ByteLength(evaluationJson);
    if (evalBytes > MAX_RECORD_ITEM_BYTES) {
      return jsonResponse(
        {
          error: 'payload_too_large',
          message: `L'évaluation RoB ${recordId} dépasse la taille maximale autorisée de 200 Ko.`,
          maxBytes: MAX_RECORD_ITEM_BYTES,
          actualBytes: evalBytes
        },
        413
      );
    }

    statements.push(
      env.DB.prepare(
        `INSERT INTO review_rob_evaluations (
           user_id, review_id, record_id, evaluation_json, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(user_id, review_id, record_id) DO UPDATE SET
           evaluation_json = excluded.evaluation_json,
           updated_at = excluded.updated_at`
      ).bind(user.id, reviewId, recordId, evaluationJson, now)
    );
  }

  for (const deletedId of rawDeletes) {
    if (!isValidRecordId(deletedId)) {
      return jsonResponse({ error: 'invalid_record_id', message: 'recordId de suppression invalide.' }, 400);
    }
    statements.push(
      env.DB.prepare(
        `DELETE FROM review_rob_evaluations WHERE user_id = ?1 AND review_id = ?2 AND record_id = ?3`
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
