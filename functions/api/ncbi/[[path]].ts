/**
 * Cloudflare Pages Function — Relais serveur zéro-egress pour NCBI Entrez E-Utilities.
 *
 * Intercepte `/api/ncbi/*` et relaie exclusivement vers `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/<endpoint>`.
 * - Protégé par `functions/api/_middleware.ts` (`status === 'approved'` + CSRF `Origin` sur POST).
 * - Fail-closed `503 vault_unavailable` si `VAULT_MASTER_KEY` absente/invalide.
 * - Allowlist stricte des endpoints : `esearch.fcgi`, `esummary.fcgi`, `efetch.fcgi`, `einfo.fcgi`, `elink.fcgi`.
 * - Supprime tout `api_key` éventuellement envoyé par le navigateur, déchiffre la clé `ncbi` de
 *   `context.data.user.id` depuis `user_secrets` (`422 ncbi_key_not_configured` si absente), puis
 *   injecte `api_key` exclusivement côté serveur.
 * - Assainit toute erreur via `redactSecretFromText` (jamais d'URL contenant `api_key` renvoyée).
 */

import { jsonResponse } from '../../_shared/auth';
import type { Env, PagesFunctionData } from '../../_shared/types';
import {
  VaultDecryptError,
  VaultUnavailableError,
  hasControlChars,
  importVaultMasterKey,
  loadDecryptedUserSecret,
  redactSecretFromText,
  utf8ByteLength
} from '../../_shared/vault';

const NCBI_UPSTREAM_BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const ALLOWED_NCBI_ENDPOINTS = new Set<string>([
  'esearch.fcgi',
  'esummary.fcgi',
  'efetch.fcgi',
  'einfo.fcgi',
  'elink.fcgi'
]);
const ENCODED_CONTROL_CHAR_REGEX = /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i;
const MAX_NCBI_POST_BYTES = 2 * 1024 * 1024; // 2 Mo
const NCBI_UPSTREAM_TIMEOUT_MS = 15_000;

export function normalizeAndValidateNcbiEndpoint(
  pathParam: string | readonly string[] | undefined
): string | null {
  const segments = Array.isArray(pathParam)
    ? pathParam
    : typeof pathParam === 'string' && pathParam.length > 0
      ? [pathParam]
      : [];
  if (segments.length !== 1) {
    return null;
  }
  const segment = segments[0];
  if (
    !segment ||
    hasControlChars(segment) ||
    ENCODED_CONTROL_CHAR_REGEX.test(segment) ||
    segment.includes('..') ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('?') ||
    segment.includes('#') ||
    /%2e|%2f|%5c|%3f|%23/i.test(segment)
  ) {
    return null;
  }
  if (!ALLOWED_NCBI_ENDPOINTS.has(segment)) {
    return null;
  }
  return segment;
}

function stripClientApiKeyParams(params: URLSearchParams): URLSearchParams {
  const cleaned = new URLSearchParams();
  for (const [key, value] of params.entries()) {
    if (key.toLowerCase() === 'api_key') {
      continue;
    }
    cleaned.append(key, value);
  }
  return cleaned;
}

export const onRequest: PagesFunction<Env, 'path', PagesFunctionData> = async (context) => {
  const { request, params, env, data } = context;
  const method = request.method.toUpperCase();

  if (method !== 'GET' && method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed', message: 'Méthode non autorisée.' }, 405);
  }

  const endpoint = normalizeAndValidateNcbiEndpoint(params?.path);
  if (!endpoint) {
    return jsonResponse(
      { error: 'invalid_ncbi_endpoint', message: 'Endpoint NCBI Entrez non autorisé.' },
      400
    );
  }

  const user = data?.user;
  if (!user || user.status !== 'approved') {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  if (!env?.DB) {
    return jsonResponse({ error: 'service_unavailable', message: 'Base D1 indisponible.' }, 503);
  }

  // Fail-closed strict si VAULT_MASTER_KEY absente ou invalide
  try {
    await importVaultMasterKey(env);
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return jsonResponse(
        { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
        503
      );
    }
    throw err;
  }

  // Déchiffrement de la clé NCBI de l'utilisateur courant
  let decryptedKey = '';
  try {
    const secret = await loadDecryptedUserSecret(env.DB, env, user.id, 'ncbi');
    if (!secret || !secret.plaintext.trim()) {
      return jsonResponse(
        {
          error: 'ncbi_key_not_configured',
          message: 'Clé API NCBI PubMed non configurée pour votre compte.'
        },
        422
      );
    }
    decryptedKey = secret.plaintext.trim();
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return jsonResponse(
        { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
        503
      );
    }
    if (err instanceof VaultDecryptError) {
      return jsonResponse(
        { error: 'vault_decrypt_failed', message: 'Impossible de déchiffrer la clé API NCBI.' },
        503
      );
    }
    throw err;
  }

  const incomingUrl = new URL(request.url);
  const cleanedSearchParams = stripClientApiKeyParams(incomingUrl.searchParams);

  let targetUrl = `${NCBI_UPSTREAM_BASE}/${endpoint}`;
  let upstreamInit: RequestInit;

  if (method === 'GET') {
    cleanedSearchParams.set('api_key', decryptedKey);
    targetUrl = `${NCBI_UPSTREAM_BASE}/${endpoint}?${cleanedSearchParams.toString()}`;
    upstreamInit = {
      method: 'GET',
      headers: { Accept: request.headers.get('Accept') || 'application/json, application/xml, text/xml' },
      signal: AbortSignal.timeout(NCBI_UPSTREAM_TIMEOUT_MS)
    };
  } else {
    const contentLengthHeader = request.headers.get('Content-Length');
    if (contentLengthHeader) {
      const declared = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declared) && declared > MAX_NCBI_POST_BYTES) {
        return jsonResponse(
          { error: 'payload_too_large', message: 'Corps de requête NCBI trop volumineux.' },
          413
        );
      }
    }
    const rawBody = await request.text();
    if (utf8ByteLength(rawBody) > MAX_NCBI_POST_BYTES) {
      return jsonResponse(
        { error: 'payload_too_large', message: 'Corps de requête NCBI trop volumineux.' },
        413
      );
    }

    const bodyParams = stripClientApiKeyParams(new URLSearchParams(rawBody));
    for (const [k, v] of cleanedSearchParams.entries()) {
      if (!bodyParams.has(k)) {
        bodyParams.append(k, v);
      }
    }
    bodyParams.set('api_key', decryptedKey);

    upstreamInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: request.headers.get('Accept') || 'application/json, application/xml, text/xml'
      },
      body: bodyParams.toString(),
      signal: AbortSignal.timeout(NCBI_UPSTREAM_TIMEOUT_MS)
    };
  }

  const encodedKey = encodeURIComponent(decryptedKey);

  try {
    const upstreamRes = await fetch(targetUrl, upstreamInit);
    const upstreamContentType =
      upstreamRes.headers.get('Content-Type') || 'application/json; charset=UTF-8';

    const responseHeaders = new Headers({
      'Content-Type': upstreamContentType,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    const retryAfter = upstreamRes.headers.get('Retry-After');
    if (retryAfter) {
      responseHeaders.set('Retry-After', retryAfter);
    }

    if (upstreamRes.ok) {
      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: responseHeaders
      });
    }

    const rawErrText = await upstreamRes.text().catch(() => '');
    const safeErrText = redactSecretFromText(rawErrText, [decryptedKey, encodedKey]);
    return new Response(
      safeErrText || JSON.stringify({ error: `NCBI upstream HTTP ${upstreamRes.status}` }),
      {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: responseHeaders
      }
    );
  } catch (err: unknown) {
    const rawMsg = redactSecretFromText(
      err instanceof Error ? err.message : String(err),
      [decryptedKey, encodedKey]
    ).toLowerCase();
    const isTimeout =
      (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) ||
      rawMsg.includes('timeout') ||
      rawMsg.includes('timed out') ||
      rawMsg.includes('aborted');
    return jsonResponse(
      {
        error: isTimeout ? 'upstream_timeout' : 'upstream_error',
        message: isTimeout
          ? 'Le serveur NCBI a mis trop de temps à répondre (délai dépassé).'
          : 'Impossible de joindre le serveur NCBI PubMed.'
      },
      isTimeout ? 504 : 502
    );
  }
};
