/**
 * Cloudflare Pages Function — Relais HTTPS / CORS pour l'API officielle HeTOP (CHU de Rouen / CISMeF).
 * Intercepte `/api/hetop/*` en production sur Cloudflare Pages (en remplacement du `server.proxy` Vite local)
 * et relaie vers `https://www.hetop.eu/CISMeFhetopservice/REST/*`.
 */

const HETOP_UPSTREAM_BASE = 'https://www.hetop.eu/CISMeFhetopservice/REST';
const ALLOWED_HETOP_PATH_REGEX = /^searchConcepts\/[^/]+\/fr\/\*$/;

export interface CloudflarePagesContext {
  readonly request: Request;
  readonly params: {
    readonly path?: string | readonly string[];
  };
  readonly env?: {
    readonly ALLOWED_ORIGIN?: string;
  };
}

function resolveAllowedOrigin(request: Request, env?: { readonly ALLOWED_ORIGIN?: string }): string {
  const configuredOrigin = env?.ALLOWED_ORIGIN?.trim();
  const requestUrlOrigin = new URL(request.url).origin;
  const allowedOrigin = configuredOrigin || requestUrlOrigin;
  const reqOrigin = request.headers.get('Origin');
  if (reqOrigin && reqOrigin !== allowedOrigin) {
    return allowedOrigin;
  }
  return allowedOrigin;
}

function buildSecurityHeaders(allowedOrigin: string, includeJsonContentType = true): Headers {
  const headers = new Headers();
  headers.set('Access-Control-Allow-Origin', allowedOrigin);
  headers.set('Vary', 'Origin');
  headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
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
    joinedPath.includes('..') ||
    joinedPath.includes('\\') ||
    /%2e/i.test(joinedPath) ||
    /%2f/i.test(joinedPath) ||
    /%5c/i.test(joinedPath)
  ) {
    return null;
  }
  if (!ALLOWED_HETOP_PATH_REGEX.test(joinedPath)) {
    return null;
  }
  return joinedPath;
}

export function buildHetopUpstreamUrl(
  pathParam: string | readonly string[] | undefined,
  search: string
): string {
  const validPath = normalizeAndValidateHetopPath(pathParam);
  if (!validPath) {
    throw new Error('Invalid HeTOP path');
  }
  return `${HETOP_UPSTREAM_BASE}/${validPath}${search || ''}`;
}

export async function onRequest(context: CloudflarePagesContext): Promise<Response> {
  const { request, params, env } = context;
  const method = request.method.toUpperCase();
  const allowedOrigin = resolveAllowedOrigin(request, env);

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

  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    return new Response(JSON.stringify({ error: 'Missing or invalid Basic Authorization header' }), {
      status: 401,
      headers: buildSecurityHeaders(allowedOrigin, true)
    });
  }

  const incomingUrl = new URL(request.url);
  const targetUrl = `${HETOP_UPSTREAM_BASE}/${validPath}${incomingUrl.search || ''}`;

  const forwardHeaders = new Headers();
  forwardHeaders.set('Authorization', authHeader);
  forwardHeaders.set('Accept', 'application/json');

  try {
    const upstreamRes = await fetch(targetUrl, {
      method: 'GET',
      headers: forwardHeaders,
      signal: AbortSignal.timeout(8000)
    });

    const responseHeaders = buildSecurityHeaders(allowedOrigin, true);

    return new Response(upstreamRes.body, {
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
