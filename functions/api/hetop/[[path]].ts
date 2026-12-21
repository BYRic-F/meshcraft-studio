/**
 * Cloudflare Pages Function — Relais HTTPS / CORS pour l'API officielle HeTOP (CHU de Rouen / CISMeF).
 * Intercepte `/api/hetop/*` et relaie vers `https://www.hetop.eu/CISMeFhetopservice/REST/*`.
 *
 * Lot 3 (zéro-egress) :
 * - Conserve toutes les règles strictes d'origine, chemin et query string anti-SSRF.
 * - N'accepte plus aucun header `Authorization` en provenance du navigateur.
 * - Injecte côté serveur les identifiants Basic Auth déchiffrés depuis `user_secrets` (`provider = 'hetop'`)
 *   pour l'utilisateur authentifié et approuvé (`context.data.user.id`).
 */

import type { Env, PagesFunctionData } from '../../_shared/types';
import {
  VaultDecryptError,
  VaultUnavailableError,
  encodeBasicAuthUtf8,
  importVaultMasterKey,
  loadDecryptedUserSecret,
  parseHetopSecretPayload,
  redactSecretFromText
} from '../../_shared/vault';

const HETOP_UPSTREAM_BASE = 'https://www.hetop.eu/CISMeFhetopservice/REST';
const ALLOWED_HETOP_PATH_REGEX = /^searchConcepts\/[^/?#]+\/fr\/\*$/;
const LOCAL_DEV_ORIGIN_REGEX = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;
const ENCODED_CONTROL_CHAR_REGEX = /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Allowlist stricte des paramètres de requête acceptés par l'API REST HeTOP (`searchConcepts`).
 * Tout paramètre inconnu ou contenant des caractères de contrôle est rejeté (HTTP 400).
 */
const ALLOWED_HETOP_QUERY_PARAMS: Readonly<Record<string, RegExp>> = {
  max: /^\d{1,3}$/,
  nb: /^\d{1,3}$/,
  start: /^\d{1,5}$/,
  terminology: /^[A-Za-z0-9_-]{1,32}$/,
  lang: /^[a-z]{2,5}$/i,
  format: /^json$/i
};

export interface CloudflarePagesContext {
  readonly request: Request;
  readonly params: {
    readonly path?: string | readonly string[];
  };
  readonly env?: Env;
  readonly data?: PagesFunctionData;
}

export interface OriginValidationResult {
  readonly allowed: boolean;
  readonly corsOrigin: string;
}

export type HetopSearchValidationResult =
  | { readonly ok: true; readonly search: string }
  | { readonly ok: false; readonly error: string };

function parseConfiguredOrigins(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      try {
        return new URL(entry).origin;
      } catch {
        return '';
      }
    })
    .filter(Boolean);
}

export function validateHetopOrigin(
  request: Request,
  env?: { readonly ALLOWED_ORIGIN?: string }
): OriginValidationResult {
  const requestUrlOrigin = new URL(request.url).origin;
  const configuredOrigins = parseConfiguredOrigins(env?.ALLOWED_ORIGIN);
  const allowedOrigins = new Set<string>(
    configuredOrigins.length > 0 ? configuredOrigins : [requestUrlOrigin]
  );
  const primaryOrigin = configuredOrigins[0] ?? requestUrlOrigin;
  const reqOrigin = request.headers.get('Origin')?.trim();

  // Requête same-origin sans en-tête Origin (ex. GET direct navigateur / SSR) : autorisée
  if (!reqOrigin) {
    return { allowed: true, corsOrigin: primaryOrigin };
  }

  let normalizedReqOrigin = '';
  try {
    normalizedReqOrigin = new URL(reqOrigin).origin;
  } catch {
    return { allowed: false, corsOrigin: primaryOrigin };
  }

  if (allowedOrigins.has(normalizedReqOrigin)) {
    return { allowed: true, corsOrigin: normalizedReqOrigin };
  }

  // En développement local (localhost / 127.0.0.1), autoriser le front dev local (ex. Vite :5173 -> Pages :8788)
  if (LOCAL_DEV_ORIGIN_REGEX.test(requestUrlOrigin) && LOCAL_DEV_ORIGIN_REGEX.test(normalizedReqOrigin)) {
    return { allowed: true, corsOrigin: normalizedReqOrigin };
  }

  return { allowed: false, corsOrigin: primaryOrigin };
}

function buildSecurityHeaders(allowedOrigin: string, includeJsonContentType = true): Headers {
  const headers = new Headers();
  headers.set('Access-Control-Allow-Origin', allowedOrigin);
  headers.set('Vary', 'Origin');
  headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  if (includeJsonContentType) {
    headers.set('Content-Type', 'application/json; charset=UTF-8');
  }
  return headers;
}

export function normalizeAndValidateHetopPath(
  pathParam: string | readonly string[] | undefined
): string | null {
  const segments = Array.isArray(pathParam)
    ? pathParam
    : typeof pathParam === 'string' && pathParam.length > 0
      ? [pathParam]
      : [];
  const joinedPath = segments.join('/').replace(/^\/+/, '');
  if (!joinedPath) return null;
  if (
    hasControlChar(joinedPath) ||
    ENCODED_CONTROL_CHAR_REGEX.test(joinedPath) ||
    joinedPath.includes('..') ||
    joinedPath.includes('\\') ||
    joinedPath.includes('?') ||
    joinedPath.includes('#') ||
    /%2e/i.test(joinedPath) ||
    /%2f/i.test(joinedPath) ||
    /%5c/i.test(joinedPath) ||
    /%3f/i.test(joinedPath) ||
    /%23/i.test(joinedPath)
  ) {
    return null;
  }
  if (!ALLOWED_HETOP_PATH_REGEX.test(joinedPath)) {
    return null;
  }
  return joinedPath;
}

export function sanitizeAndValidateHetopSearch(rawSearch: string): HetopSearchValidationResult {
  if (!rawSearch || rawSearch === '?') {
    return { ok: true, search: '' };
  }
  if (hasControlChar(rawSearch) || ENCODED_CONTROL_CHAR_REGEX.test(rawSearch)) {
    return { ok: false, error: 'Invalid control characters in HeTOP query string' };
  }

  const parsed = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch);
  const filtered = new URLSearchParams();

  for (const [key, value] of parsed.entries()) {
    const valuePattern = ALLOWED_HETOP_QUERY_PARAMS[key];
    if (!valuePattern) {
      return { ok: false, error: `Unsupported HeTOP query parameter: ${key}` };
    }
    if (hasControlChar(value) || !valuePattern.test(value)) {
      return { ok: false, error: `Invalid value for HeTOP query parameter: ${key}` };
    }
    filtered.set(key, value);
  }

  const encoded = filtered.toString();
  return { ok: true, search: encoded ? `?${encoded}` : '' };
}

export function buildHetopUpstreamUrl(
  pathParam: string | readonly string[] | undefined,
  search: string
): string {
  const validPath = normalizeAndValidateHetopPath(pathParam);
  if (!validPath) {
    throw new Error('Invalid HeTOP path');
  }
  const validatedSearch = sanitizeAndValidateHetopSearch(search || '');
  if (!validatedSearch.ok) {
    throw new Error(validatedSearch.error);
  }
  return `${HETOP_UPSTREAM_BASE}/${validPath}${validatedSearch.search}`;
}

export async function onRequest(context: CloudflarePagesContext): Promise<Response> {
  const { request, params, env, data } = context;
  const method = request.method.toUpperCase();
  const originCheck = validateHetopOrigin(request, env);

  if (!originCheck.allowed) {
    return new Response(JSON.stringify({ error: 'Forbidden origin' }), {
      status: 403,
      headers: buildSecurityHeaders(originCheck.corsOrigin, true)
    });
  }

  const allowedOrigin = originCheck.corsOrigin;

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: buildSecurityHeaders(allowedOrigin, false)
    });
  }

  if (method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405,
      headers: buildSecurityHeaders(allowedOrigin, true)
    });
  }

  const validPath = normalizeAndValidateHetopPath(params?.path);
  if (!validPath) {
    return new Response(JSON.stringify({ error: 'Invalid HeTOP endpoint path' }), {
      status: 400,
      headers: buildSecurityHeaders(allowedOrigin, true)
    });
  }

  const incomingUrl = new URL(request.url);
  const validatedSearch = sanitizeAndValidateHetopSearch(incomingUrl.search || '');
  if (!validatedSearch.ok) {
    return new Response(JSON.stringify({ error: 'Invalid HeTOP query parameters' }), {
      status: 400,
      headers: buildSecurityHeaders(allowedOrigin, true)
    });
  }

  // Exige utilisateur authentifié/approuvé (déjà garanti par _middleware.ts) + coffre serveur disponible
  const user = data?.user;
  if (!user || user.status !== 'approved') {
    return new Response(JSON.stringify({ error: 'session_invalid' }), {
      status: 401,
      headers: buildSecurityHeaders(allowedOrigin, true)
    });
  }

  if (!env?.DB) {
    return new Response(JSON.stringify({ error: 'service_unavailable' }), {
      status: 503,
      headers: buildSecurityHeaders(allowedOrigin, true)
    });
  }

  try {
    await importVaultMasterKey(env);
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return new Response(JSON.stringify({ error: 'vault_unavailable' }), {
        status: 503,
        headers: buildSecurityHeaders(allowedOrigin, true)
      });
    }
    throw err;
  }

  // Déchiffre les identifiants HeTOP côté serveur (tout header Authorization client est ignoré)
  let basicHeader = '';
  let hetopPassword = '';
  try {
    const secret = await loadDecryptedUserSecret(env.DB, env, user.id, 'hetop');
    const parsed = secret ? parseHetopSecretPayload(secret.plaintext) : null;
    if (!parsed) {
      return new Response(
        JSON.stringify({
          error: 'hetop_key_not_configured',
          message: 'Identifiants HeTOP non configurés pour votre compte.'
        }),
        {
          status: 422,
          headers: buildSecurityHeaders(allowedOrigin, true)
        }
      );
    }
    hetopPassword = parsed.password;
    basicHeader = encodeBasicAuthUtf8(parsed.username, parsed.password);
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return new Response(JSON.stringify({ error: 'vault_unavailable' }), {
        status: 503,
        headers: buildSecurityHeaders(allowedOrigin, true)
      });
    }
    if (err instanceof VaultDecryptError) {
      return new Response(JSON.stringify({ error: 'vault_decrypt_failed' }), {
        status: 503,
        headers: buildSecurityHeaders(allowedOrigin, true)
      });
    }
    throw err;
  }

  const targetUrl = `${HETOP_UPSTREAM_BASE}/${validPath}${validatedSearch.search}`;

  const forwardHeaders = new Headers();
  forwardHeaders.set('Authorization', basicHeader);
  forwardHeaders.set('Accept', 'application/json');

  try {
    const upstreamRes = await fetch(targetUrl, {
      method: 'GET',
      headers: forwardHeaders,
      signal: AbortSignal.timeout(8000)
    });

    const responseHeaders = buildSecurityHeaders(allowedOrigin, true);

    if (upstreamRes.ok) {
      return new Response(upstreamRes.body, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: responseHeaders
      });
    }

    const rawErrText = await upstreamRes.text().catch(() => '');
    const safeErrText = redactSecretFromText(rawErrText, [hetopPassword, basicHeader]);
    return new Response(safeErrText || JSON.stringify({ error: `HeTOP HTTP ${upstreamRes.status}` }), {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: responseHeaders
    });
  } catch {
    return new Response(
      JSON.stringify({ error: 'HeTOP upstream server unreachable' }),
      {
        status: 502,
        headers: buildSecurityHeaders(allowedOrigin, true)
      }
    );
  }
}
