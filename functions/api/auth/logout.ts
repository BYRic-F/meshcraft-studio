/**
 * Déconnexion sécurisée (`POST /api/auth/logout`).
 * Supprime la session courante en D1 et efface immédiatement le cookie de session.
 */

import {
  buildClearCookieHeader,
  getSessionCookieName,
  isHttpsRequest,
  jsonResponse
} from '../../_shared/auth';
import type { Env, PagesFunctionData } from '../../_shared/types';

export const onRequestPost: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const { request, env, data } = context;
  const isHttps = isHttpsRequest(request);

  if (env.DB && data.sessionIdHash) {
    await env.DB.prepare(`DELETE FROM sessions WHERE id_hash = ?1`)
      .bind(data.sessionIdHash)
      .run();
  }

  const clearCookie = buildClearCookieHeader({
    name: getSessionCookieName(isHttps),
    path: '/',
    isHttps
  });

  return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearCookie });
};
