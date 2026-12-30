/**
 * Déliaison d'un fournisseur OAuth (`DELETE /api/auth/identities/:provider`).
 * Protégée par `_middleware.ts` (`status === 'approved'` + vérification CSRF `Origin`).
 *
 * Garde-fou anti-lockout : interdit de délier la dernière identité active du compte.
 */

import { isValidOAuthProvider, jsonResponse, listUserIdentities } from '../../../_shared/auth';
import type { Env, PagesFunctionData } from '../../../_shared/types';

export const onRequestDelete: PagesFunction<Env, 'provider', PagesFunctionData> = async (context) => {
  const { env, params, data } = context;
  const user = data.user;

  if (!env.DB || !user || user.status !== 'approved') {
    return jsonResponse({ error: 'unauthorized', message: 'Session approuvée requise.' }, 401);
  }

  const rawProvider = typeof params.provider === 'string' ? params.provider.trim().toLowerCase() : '';
  if (!isValidOAuthProvider(rawProvider)) {
    return jsonResponse(
      { error: 'invalid_provider', message: 'Fournisseur OAuth non supporté.' },
      400
    );
  }

  const currentIdentities = await listUserIdentities(env.DB, user.id);
  const matching = currentIdentities.filter((item) => item.provider === rawProvider);
  if (matching.length === 0) {
    return jsonResponse(
      { error: 'identity_not_found', message: 'Ce fournisseur n’est pas lié à votre compte.' },
      404
    );
  }

  const remainingCount = currentIdentities.length - matching.length;
  if (remainingCount < 1) {
    return jsonResponse(
      {
        error: 'cannot_unlink_last_identity',
        message: 'Impossible de délier votre dernière méthode de connexion.'
      },
      400
    );
  }

  const deleteResult = await env.DB.prepare(
    `DELETE FROM user_identities
      WHERE user_id = ?1
        AND provider = ?2
        AND (SELECT COUNT(*) FROM user_identities WHERE user_id = ?1 AND provider != ?2) >= 1`
  )
    .bind(user.id, rawProvider)
    .run();

  const deletedRows = Number(deleteResult?.meta?.changes ?? 0);
  if (deletedRows === 0) {
    const refreshedIdentities = await listUserIdentities(env.DB, user.id);
    const stillHasProvider = refreshedIdentities.some((item) => item.provider === rawProvider);
    if (!stillHasProvider) {
      return jsonResponse(
        { error: 'identity_not_found', message: 'Ce fournisseur n’est pas lié à votre compte.' },
        404
      );
    }
    return jsonResponse(
      {
        error: 'cannot_unlink_last_identity',
        message: 'Impossible de délier votre dernière méthode de connexion.'
      },
      400
    );
  }

  const updatedIdentities = await listUserIdentities(env.DB, user.id);

  return jsonResponse({
    ok: true,
    identities: updatedIdentities
  });
};
