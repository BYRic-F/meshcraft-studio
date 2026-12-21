/**
 * Liste légère des revues de l'utilisateur connecté (`GET /api/reviews`).
 * Ne charge jamais `protocol_json` ni `review_articles` ; exclut `__active_draft__` par défaut.
 */

import { jsonResponse } from '../../_shared/auth';
import { ACTIVE_DRAFT_ID, safeJsonParse } from '../../_shared/reviews';
import type { Env, PagesFunctionData } from '../../_shared/types';

interface ReviewListRow {
  readonly id: string;
  readonly schema_version: number;
  readonly title: string;
  readonly wizard_step: number;
  readonly summary_json: string;
  readonly created_at: number;
  readonly updated_at: number;
}

export const onRequestGet: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const { request, env, data } = context;
  const user = data.user;
  if (!env.DB || !user) {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  const url = new URL(request.url);
  const includeDraft = url.searchParams.get('includeDraft') === '1';

  const stmt = includeDraft
    ? env.DB.prepare(
        `SELECT id, schema_version, title, wizard_step, summary_json, created_at, updated_at
           FROM reviews
          WHERE user_id = ?1
          ORDER BY updated_at DESC`
      ).bind(user.id)
    : env.DB.prepare(
        `SELECT id, schema_version, title, wizard_step, summary_json, created_at, updated_at
           FROM reviews
          WHERE user_id = ?1 AND id != ?2
          ORDER BY updated_at DESC`
      ).bind(user.id, ACTIVE_DRAFT_ID);

  const result = await stmt.all<ReviewListRow>();
  const rows = result.results ?? [];

  const reviews = rows.map((row) => ({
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
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));

  return jsonResponse({ reviews });
};
