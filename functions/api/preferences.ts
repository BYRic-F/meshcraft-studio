/**
 * Mise à jour des préférences utilisateur (`PUT /api/preferences`).
 * Protégée par `_middleware.ts` (session valide + `status === 'approved'`).
 * Met uniquement à jour `locale` ; les modèles IA sont strictement verrouillés sur
 * `src/config/models.json` (`fast_model` et `reasoning_model` sont ignorés en écriture
 * et forcés à `NULL` sans migration D1).
 */

import { jsonResponse } from '../_shared/auth';
import type { Env, LocalePreference, PagesFunctionData } from '../_shared/types';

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

  const now = Date.now();
  await env.DB.prepare(
    `UPDATE users
        SET locale = ?1,
            fast_model = ?2,
            reasoning_model = ?3,
            updated_at = ?4
      WHERE id = ?5`
  )
    .bind(nextLocale, null, null, now, user.id)
    .run();

  return jsonResponse({
    ok: true,
    preferences: {
      locale: nextLocale,
      fastModel: null,
      reasoningModel: null
    }
  });
};
