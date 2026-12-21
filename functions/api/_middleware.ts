/**
 * Middleware global Cloudflare Pages Functions pour `/api/*`.
 *
 * Règles de sécurité (fail-closed) :
 * - Rejet 503 si `env.DB` est absent.
 * - Protection CSRF stricte par validation du header `Origin` sur toute méthode mutante.
 * - Allowlist publique limitée à `GET /api/auth/login/:provider` et `GET /api/auth/callback/:provider`.
 * - Allowlist session (même `pending`/`rejected`/`revoked`) limitée à `GET /api/auth/me` et `POST /api/auth/logout`.
 * - Toutes les autres routes `/api/*` exigent session valide (`401`) + `status === 'approved'` (`403`),
 *   et `/api/admin/*` exige en plus `role === 'admin'` (`403`).
 */

import {
  authErrorResponse,
  isAllowedMutatingOrigin,
  isMutatingMethod,
  jsonResponse,
  loadSessionFromRequest
} from '../_shared/auth';
import type { AuthErrorCode, Env, PagesFunctionData } from '../_shared/types';

const PUBLIC_AUTH_GET_PATH_REGEX = /^\/api\/auth\/(?:login|callback)\/[^/]+$/;

export const onRequest: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const { request, env, next } = context;

  // Fail-closed strict : aucune route /api/* n'opère sans base D1 disponible
  if (!env?.DB) {
    return jsonResponse(
      { error: 'service_unavailable', message: 'Base de données D1 non configurée.' },
      503
    );
  }

  const method = request.method.toUpperCase();
  const pathname = new URL(request.url).pathname;

  // Protection CSRF basée uniquement sur le header Origin pour toute méthode mutante
  if (isMutatingMethod(method) && !isAllowedMutatingOrigin(request, env)) {
    return authErrorResponse(403, 'forbidden_origin', 'Origine de requête non autorisée.');
  }

  // Allowlist publique : démarrage et retour OAuth2 uniquement (GET)
  if (method === 'GET' && PUBLIC_AUTH_GET_PATH_REGEX.test(pathname)) {
    return next();
  }

  const session = await loadSessionFromRequest(env.DB, request);
  context.data.user = session?.user ?? null;
  context.data.sessionIdHash = session?.sessionIdHash ?? null;

  // Allowlist session (accessible même sans session ou en statut pending/rejected/revoked)
  if (
    (method === 'GET' && pathname === '/api/auth/me') ||
    (method === 'POST' && pathname === '/api/auth/logout')
  ) {
    return next();
  }

  // Toutes les autres routes /api/* exigent une session valide
  if (!session) {
    return authErrorResponse(401, 'session_invalid', 'Authentification requise.');
  }

  // Note contextuelle de demande d'accès : authentifiée, réservée aux comptes pending (contrôlé dans le handler)
  if (method === 'PATCH' && pathname === '/api/auth/me/note') {
    return next();
  }

  // Exiger une approbation explicite par un administrateur
  if (session.user.status !== 'approved') {
    const statusCode: AuthErrorCode =
      session.user.status === 'rejected'
        ? 'account_rejected'
        : session.user.status === 'revoked'
          ? 'account_revoked'
          : 'account_pending';
    return authErrorResponse(
      403,
      statusCode,
      'Accès non autorisé : votre compte doit être approuvé par un administrateur.'
    );
  }

  // Routes d'administration réservées aux administrateurs approuvés
  if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
    if (session.user.role !== 'admin') {
      return authErrorResponse(403, 'admin_required', 'Droits administrateur requis.');
    }
  }

  return next();
};
