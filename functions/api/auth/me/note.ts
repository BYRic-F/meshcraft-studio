/**
 * Mise à jour de la note contextuelle d'identification pour un compte en attente (`PATCH /api/auth/me/note`).
 *
 * - Protégée par `_middleware.ts` (session valide + CSRF `Origin`).
 * - Accessible exclusivement aux utilisateurs dont `status === 'pending'` (`403` sinon).
 * - Valide la note : trimmée, <= 300 caractères (`400` au-delà ; chaîne vide autorisée pour effacer).
 */

import { jsonResponse } from '../../../_shared/auth';
import type { Env, PagesFunctionData } from '../../../_shared/types';

const MAX_REQUEST_NOTE_LENGTH = 300;

export const onRequestPatch: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const { request, env, data } = context;
  const user = data.user;

  if (!env.DB) {
    return jsonResponse({ error: 'service_unavailable', message: 'Base D1 indisponible.' }, 503);
  }
  if (!user) {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }
  if (user.status !== 'pending') {
    return jsonResponse(
      {
        error: 'pending_status_required',
        message: 'La note de demande d’accès ne peut être modifiée que pour un compte en attente de validation.'
      },
      403
    );
  }

  let body: { readonly note?: unknown };
  try {
    const parsed = (await request.json()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'invalid_json', message: 'Corps JSON attendu.' }, 400);
    }
    body = parsed as { readonly note?: unknown };
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'Corps JSON invalide.' }, 400);
  }

  if (typeof body.note !== 'string') {
    return jsonResponse(
      { error: 'invalid_note', message: 'Le champ note doit être une chaîne de caractères.' },
      400
    );
  }

  const trimmed = body.note.trim();
  if (trimmed.length > MAX_REQUEST_NOTE_LENGTH) {
    return jsonResponse(
      {
        error: 'note_too_long',
        message: `La note ne doit pas dépasser ${MAX_REQUEST_NOTE_LENGTH} caractères.`
      },
      400
    );
  }

  const storedNote = trimmed.length > 0 ? trimmed : null;
  const now = Date.now();

  await env.DB.prepare(
    `UPDATE users
        SET request_note = ?1,
            updated_at = ?2
      WHERE id = ?3 AND status = 'pending'`
  )
    .bind(storedNote, now, user.id)
    .run();

  return jsonResponse({
    ok: true,
    requestNote: storedNote
  });
};
