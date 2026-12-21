/**
 * Mise à jour des préférences utilisateur (`PUT /api/preferences`).
 * Protégée par `_middleware.ts` (session valide + `status === 'approved'`).
 * Valide strictement `locale`, `fastModel` (`batchSafe === true`) et `reasoningModel`
 * contre le registre central `src/config/models.json`.
 */

import rawModelsConfig from '../../src/config/models.json';
import { jsonResponse } from '../_shared/auth';
import type { Env, LocalePreference, PagesFunctionData } from '../_shared/types';

interface ModelEntry {
  readonly batchSafe?: boolean;
}

const MODELS_MAP = rawModelsConfig.models as Readonly<Record<string, ModelEntry>>;

interface PreferencesPatchBody {
  readonly locale?: unknown;
  readonly fastModel?: unknown;
  readonly reasoningModel?: unknown;
}

export const onRequestPut: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const { request, env, data } = context;
  const user = data.user;
  if (!user || !env.DB) {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  let body: PreferencesPatchBody;
  try {
    body = (await request.json()) as PreferencesPatchBody;
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'Corps JSON invalide.' }, 400);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: 'invalid_payload', message: 'Objet JSON attendu.' }, 400);
  }

  let nextLocale: LocalePreference = user.locale;
  if (body.locale !== undefined) {
    if (body.locale !== 'fr' && body.locale !== 'en') {
      return jsonResponse({ error: 'invalid_locale', message: 'Langue non prise en charge (fr ou en).' }, 400);
    }
    nextLocale = body.locale;
  }

  let nextFastModel: string | null = user.fastModel;
  if (body.fastModel !== undefined) {
    if (body.fastModel === null || body.fastModel === '') {
      nextFastModel = null;
    } else if (typeof body.fastModel === 'string') {
      const candidate = body.fastModel.trim();
      const entry = MODELS_MAP[candidate];
      if (!entry || entry.batchSafe !== true) {
        return jsonResponse(
          {
            error: 'invalid_fast_model',
            message: 'Le modèle rapide/batch doit être un modèle autorisé compatible batchSafe.'
          },
          400
        );
      }
      nextFastModel = candidate;
    } else {
      return jsonResponse({ error: 'invalid_fast_model', message: 'Type invalide pour fastModel.' }, 400);
    }
  }

  let nextReasoningModel: string | null = user.reasoningModel;
  if (body.reasoningModel !== undefined) {
    if (body.reasoningModel === null || body.reasoningModel === '') {
      nextReasoningModel = null;
    } else if (typeof body.reasoningModel === 'string') {
      const candidate = body.reasoningModel.trim();
      if (!MODELS_MAP[candidate]) {
        return jsonResponse(
          {
            error: 'invalid_reasoning_model',
            message: 'Le modèle d’analyse sélectionné ne figure pas dans la liste blanche officielle.'
          },
          400
        );
      }
      nextReasoningModel = candidate;
    } else {
      return jsonResponse(
        { error: 'invalid_reasoning_model', message: 'Type invalide pour reasoningModel.' },
        400
      );
    }
  }

  const now = Date.now();
  await env.DB.prepare(
    `UPDATE users
        SET locale = ?1,
            fast_model = ?2,
            reasoning_model = ?3,
            updated_at = ?4
      WHERE id = ?5`
  )
    .bind(nextLocale, nextFastModel, nextReasoningModel, now, user.id)
    .run();

  return jsonResponse({
    ok: true,
    preferences: {
      locale: nextLocale,
      fastModel: nextFastModel,
      reasoningModel: nextReasoningModel
    }
  });
};
