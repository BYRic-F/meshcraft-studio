/**
 * Lecture, upsert protocole et suppression d'une revue (`GET` / `PUT` / `DELETE /api/reviews/:id`).
 *
 * Invariant critique : utilise exclusivement `INSERT ... ON CONFLICT(user_id, id) DO UPDATE SET ...`
 * (JAMAIS `INSERT OR REPLACE`, qui déclencherait `ON DELETE CASCADE` sur `review_articles` et `review_rob_evaluations`).
 */

import { jsonResponse } from '../../_shared/auth';
import {
  MAX_PROTOCOL_SUMMARY_BYTES,
  isPlainObject,
  isValidReviewId,
  safeJsonParse,
  stripSensitiveKeys,
  utf8ByteLength
} from '../../_shared/reviews';
import type { Env, PagesFunctionData } from '../../_shared/types';

interface ReviewDetailRow {
  readonly id: string;
  readonly schema_version: number;
  readonly title: string;
  readonly wizard_step: number;
  readonly summary_json: string;
  readonly protocol_json: string;
  readonly created_at: number;
  readonly updated_at: number;
}

interface RobRow {
  readonly record_id: string;
  readonly evaluation_json: string;
}

interface PutReviewBody {
  readonly schemaVersion?: unknown;
  readonly title?: unknown;
  readonly wizardStep?: unknown;
  readonly summary?: unknown;
  readonly protocol?: unknown;
  readonly createdAt?: unknown;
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

  const row = await env.DB.prepare(
    `SELECT id, schema_version, title, wizard_step, summary_json, protocol_json, created_at, updated_at
       FROM reviews
      WHERE user_id = ?1 AND id = ?2
      LIMIT 1`
  )
    .bind(user.id, reviewId)
    .first<ReviewDetailRow>();

  if (!row) {
    return jsonResponse({ error: 'review_not_found', message: 'Revue introuvable.' }, 404);
  }

  const [articleCountRow, robCountRow] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM review_articles WHERE user_id = ?1 AND review_id = ?2`
    )
      .bind(user.id, reviewId)
      .first<{ readonly cnt: number }>(),
    env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM review_rob_evaluations WHERE user_id = ?1 AND review_id = ?2`
    )
      .bind(user.id, reviewId)
      .first<{ readonly cnt: number }>()
  ]);

  const includeRob = new URL(request.url).searchParams.get('includeRob') === '1';
  let robEvaluations: Record<string, unknown> | undefined;

  if (includeRob) {
    const robResult = await env.DB.prepare(
      `SELECT record_id, evaluation_json
         FROM review_rob_evaluations
        WHERE user_id = ?1 AND review_id = ?2
        ORDER BY record_id ASC`
    )
      .bind(user.id, reviewId)
      .all<RobRow>();
    robEvaluations = {};
    for (const robRow of robResult.results ?? []) {
      const parsed = safeJsonParse<Record<string, unknown> | null>(robRow.evaluation_json, null);
      if (parsed) {
        robEvaluations[robRow.record_id] = parsed;
      }
    }
  }

  return jsonResponse({
    id: row.id,
    schemaVersion: row.schema_version === 1 ? 1 : 2,
    title: row.title,
    wizardStep: row.wizard_step,
    summary: safeJsonParse(row.summary_json, {
      pubmedHits: 0,
      loadedArticlesCount: 0,
      screenedCount: 0,
      includedCount: 0,
      robAssessedCount: 0
    }),
    protocol: safeJsonParse(row.protocol_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    articleCount: articleCountRow?.cnt ?? 0,
    robCount: robCountRow?.cnt ?? 0,
    ...(robEvaluations !== undefined ? { robEvaluations } : {})
  });
};

export const onRequestPut: PagesFunction<Env, 'id', PagesFunctionData> = async (context) => {
  const { request, env, params, data } = context;
  const user = data.user;
  if (!env.DB || !user) {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  const reviewId = typeof params.id === 'string' ? params.id : '';
  if (!isValidReviewId(reviewId)) {
    return jsonResponse({ error: 'invalid_review_id', message: 'Identifiant de revue invalide.' }, 400);
  }

  let body: PutReviewBody;
  try {
    body = (await request.json()) as PutReviewBody;
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'Corps JSON mal formé.' }, 400);
  }

  if (!isPlainObject(body)) {
    return jsonResponse({ error: 'invalid_payload', message: 'Objet JSON attendu.' }, 400);
  }

  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
  if (!title) {
    return jsonResponse({ error: 'invalid_title', message: 'Titre de revue requis.' }, 400);
  }

  const rawStep = body.wizardStep;
  const wizardStep =
    rawStep === 1 || rawStep === 2 || rawStep === 3 || rawStep === 4 ? rawStep : null;
  if (wizardStep === null) {
    return jsonResponse({ error: 'invalid_wizard_step', message: 'Étape wizard invalide (1 à 4).' }, 400);
  }

  if (!isPlainObject(body.summary) || !isPlainObject(body.protocol)) {
    return jsonResponse(
      { error: 'invalid_payload', message: 'Les objets summary et protocol sont requis.' },
      400
    );
  }

  // Strip défensif : aucun corpus ni évaluation RoB ne doit jamais être dupliqué dans protocol_json
  const protocolWithoutCorpus: Record<string, unknown> = { ...body.protocol };
  delete protocolWithoutCorpus.screenedArticles;
  delete protocolWithoutCorpus.robEvaluations;

  const cleanSummary = stripSensitiveKeys(body.summary);
  const cleanProtocol = stripSensitiveKeys(protocolWithoutCorpus);

  const summaryJson = JSON.stringify(cleanSummary);
  const protocolJson = JSON.stringify(cleanProtocol);
  const totalBytes = utf8ByteLength(summaryJson) + utf8ByteLength(protocolJson);

  if (totalBytes > MAX_PROTOCOL_SUMMARY_BYTES) {
    return jsonResponse(
      {
        error: 'payload_too_large',
        message: 'Le protocole de revue dépasse la limite de 1,5 Mo autorisée par ligne D1.',
        maxBytes: MAX_PROTOCOL_SUMMARY_BYTES,
        actualBytes: totalBytes
      },
      413
    );
  }

  const schemaVersion = body.schemaVersion === 1 ? 1 : 2;
  const now = Date.now();
  const createdAt =
    typeof body.createdAt === 'number' && Number.isFinite(body.createdAt) && body.createdAt > 0
      ? Math.floor(body.createdAt)
      : now;

  // UPSERT sûr : ON CONFLICT DO UPDATE (jamais INSERT OR REPLACE) préserve created_at et les tables enfants
  await env.DB.prepare(
    `INSERT INTO reviews (
       id, user_id, schema_version, title, wizard_step, summary_json, protocol_json, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT(user_id, id) DO UPDATE SET
       schema_version = excluded.schema_version,
       title = excluded.title,
       wizard_step = excluded.wizard_step,
       summary_json = excluded.summary_json,
       protocol_json = excluded.protocol_json,
       updated_at = excluded.updated_at`
  )
    .bind(
      reviewId,
      user.id,
      schemaVersion,
      title,
      wizardStep,
      summaryJson,
      protocolJson,
      createdAt,
      now
    )
    .run();

  return jsonResponse({ id: reviewId, updatedAt: now });
};

export const onRequestDelete: PagesFunction<Env, 'id', PagesFunctionData> = async (context) => {
  const { env, params, data } = context;
  const user = data.user;
  if (!env.DB || !user) {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  const reviewId = typeof params.id === 'string' ? params.id : '';
  if (!isValidReviewId(reviewId)) {
    return jsonResponse({ error: 'invalid_review_id', message: 'Identifiant de revue invalide.' }, 400);
  }

  const delRes = await env.DB.prepare(
    `DELETE FROM reviews WHERE user_id = ?1 AND id = ?2`
  )
    .bind(user.id, reviewId)
    .run();

  const changes = typeof delRes.meta?.changes === 'number' ? delRes.meta.changes : 0;
  if (changes === 0) {
    return jsonResponse({ error: 'review_not_found', message: 'Revue introuvable.' }, 404);
  }

  return jsonResponse({ deleted: true, id: reviewId });
};
