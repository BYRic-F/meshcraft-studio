/**
 * État d'authentification et préférences de l'utilisateur courant (`GET /api/auth/me`).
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

  return jsonResponse({
    authenticated: true,
    availableProviders,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      status: user.status,
      statusNote: user.statusNote
    },
    preferences: {
      locale: user.locale,
      fastModel: user.fastModel,
      reasoningModel: user.reasoningModel
    }
  });
};
