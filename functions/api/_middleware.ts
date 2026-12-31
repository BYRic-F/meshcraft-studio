/**
 * Middleware global Cloudflare Pages Functions pour `/api/*`.
 *
 * Règles de sécurité (fail-closed) & observabilité légère :
 * - Rejet 503 si `env.DB` est absent.
 * - Protection CSRF stricte par validation du header `Origin` sur toute méthode mutante.
 * - Allowlist publique limitée à `GET /api/auth/login/:provider` et `GET /api/auth/callback/:provider`.
 * - Allowlist session (même `pending`/`rejected`/`revoked`) limitée à `GET /api/auth/me`, `POST /api/auth/logout`
 *   et `PATCH /api/auth/me/note`.
 * - Toutes les autres routes `/api/*` exigent session valide (`401`) + `status === 'approved'` (`403`),
 *   et `/api/admin/*` exige en plus `role === 'admin'` (`403`).
 * - Corrélation `X-Request-Id` sur chaque réponse et log JSON structuré sans PII sur `status >= 500`,
 *   `status === 429` ou exception non capturée.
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

export const REQUEST_ID_HEADER = 'X-Request-Id';

function generateRequestId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().slice(0, 8);
    }
  } catch {
    // fallback below
  }
  return Math.random().toString(36).slice(2, 10).padEnd(8, '0');
}

function sanitizeErrorMessageForLog(raw: string): string {
  return raw
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '[REDACTED_AUTH]')
    .replace(/(api[_-]?key|token|secret|password)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function attachRequestIdHeader(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set(REQUEST_ID_HEADER, requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function emitApiErrorLog(payload: {
  readonly event: 'api_unhandled_error' | 'api_error_response';
  readonly request_id: string;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly latency_ms: number;
  readonly error_name?: string;
  readonly error_message?: string;
}): void {
  console.error(JSON.stringify(payload));
}

export const onRequest: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const { request, env, next } = context;
  const requestId = generateRequestId();
  const startMs = Date.now();
  const method = request.method.toUpperCase();
  let pathname = '/api';
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    pathname = '/api';
  }

  const finalize = (res: Response): Response => {
    const latencyMs = Math.max(0, Date.now() - startMs);
    if (res.status >= 500 || res.status === 429) {
      emitApiErrorLog({
        event: 'api_error_response',
        request_id: requestId,
        method,
        path: pathname,
        status: res.status,
        latency_ms: latencyMs
      });
    }
    return attachRequestIdHeader(res, requestId);
  };

  try {
    // Fail-closed strict : aucune route /api/* n'opère sans base D1 disponible
    if (!env?.DB) {
      return finalize(
        jsonResponse(
          { error: 'service_unavailable', message: 'Base de données D1 non configurée.', requestId },
          503
        )
      );
    }

    // Protection CSRF basée uniquement sur le header Origin pour toute méthode mutante
    if (isMutatingMethod(method) && !isAllowedMutatingOrigin(request, env)) {
      return finalize(authErrorResponse(403, 'forbidden_origin', 'Origine de requête non autorisée.'));
    }

    // Allowlist publique : démarrage et retour OAuth2 uniquement (GET)
    if (method === 'GET' && PUBLIC_AUTH_GET_PATH_REGEX.test(pathname)) {
      return finalize(await next());
    }

    const session = await loadSessionFromRequest(env.DB, request);
    context.data.user = session?.user ?? null;
    context.data.sessionIdHash = session?.sessionIdHash ?? null;

    // Allowlist session (accessible même sans session ou en statut pending/rejected/revoked)
    if (
      (method === 'GET' && pathname === '/api/auth/me') ||
      (method === 'POST' && pathname === '/api/auth/logout')
    ) {
      return finalize(await next());
    }

    // Toutes les autres routes /api/* exigent une session valide
    if (!session) {
      return finalize(authErrorResponse(401, 'session_invalid', 'Authentification requise.'));
    }

    // Note contextuelle de demande d'accès : authentifiée, réservée aux comptes pending (contrôlé dans le handler)
    if (method === 'PATCH' && pathname === '/api/auth/me/note') {
      return finalize(await next());
    }

    // Exiger une approbation explicite par un administrateur
    if (session.user.status !== 'approved') {
      const statusCode: AuthErrorCode =
        session.user.status === 'rejected'
          ? 'account_rejected'
          : session.user.status === 'revoked'
            ? 'account_revoked'
            : 'account_pending';
      return finalize(
        authErrorResponse(
          403,
          statusCode,
          'Accès non autorisé : votre compte doit être approuvé par un administrateur.'
        )
      );
    }

    // Routes d'administration réservées aux administrateurs approuvés
    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
      if (session.user.role !== 'admin') {
        return finalize(authErrorResponse(403, 'admin_required', 'Droits administrateur requis.'));
      }
    }

    return finalize(await next());
  } catch (err: unknown) {
    const latencyMs = Math.max(0, Date.now() - startMs);
    const errorName = err instanceof Error ? err.name : 'UnknownError';
    const rawMessage = err instanceof Error ? err.message : String(err ?? '');
    emitApiErrorLog({
      event: 'api_unhandled_error',
      request_id: requestId,
      method,
      path: pathname,
      status: 500,
      latency_ms: latencyMs,
      error_name: errorName.slice(0, 64),
      error_message: sanitizeErrorMessageForLog(rawMessage)
    });
    return attachRequestIdHeader(
      jsonResponse(
        {
          error: 'internal_error',
          message: 'Une erreur interne est survenue sur le serveur.',
          requestId
        },
        500
      ),
      requestId
    );
  }
};
