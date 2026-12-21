/**
 * État d'authentification et préférences de l'utilisateur courant (`GET /api/auth/me`).
 * Expose `pendingUsersCount` exclusivement aux administrateurs (`role === 'admin'`).
 */

import { getAvailableOAuthProviders, jsonResponse } from '../../_shared/auth';
import type { Env, PagesFunctionData } from '../../_shared/types';

export const onRequestGet: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const { env, data } = context;
  const availableProviders = getAvailableOAuthProviders(env);
  const user = data.user ?? null;

  if (!user) {
    return jsonResponse({
      authenticated: false,
      availableProviders
    });
  }

  let pendingUsersCount: number | undefined;
  if (user.role === 'admin' && env.DB) {
    const countRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM users WHERE status = 'pending'`
    ).first<{ readonly cnt: number }>();
    pendingUsersCount = Number(countRow?.cnt ?? 0);
  }

  return jsonResponse({
    authenticated: true,
    availableProviders,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      status: user.status,
      statusNote: user.statusNote,
      requestNote: user.requestNote ?? null
    },
    preferences: {
      locale: user.locale,
      fastModel: user.fastModel,
      reasoningModel: user.reasoningModel
    },
    ...(pendingUsersCount !== undefined ? { pendingUsersCount } : {})
  });
};
