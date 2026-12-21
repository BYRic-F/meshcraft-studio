/**
 * Utilitaires cryptographiques, cookies, CSRF (Origin) et sessions D1 pour Cloudflare Pages Functions.
 * Utilise exclusivement Web Crypto API (zéro dépendance externe).
 */

import type {
  AuthErrorCode,
  AuthenticatedUser,
  Env,
  LocalePreference,
  OAuthProvider,
  UserDbRow,
  UserIdentityDbRow,
  UserIdentityRecord
} from './types';

export interface OAuthStateCookiePayload {
  readonly provider: OAuthProvider;
  readonly state: string;
  readonly codeVerifier: string;
  readonly intent: 'login' | 'link';
  readonly linkUserId?: string;
  readonly exp?: number;
}

export type OAuthCookieFailureReason =
  | 'malformed_cookie'
  | 'invalid_signature'
  | 'expired'
  | 'invalid_payload';

export type OAuthCookieVerifyResult =
  | { readonly ok: true; readonly payload: OAuthStateCookiePayload }
  | { readonly ok: false; readonly reason: OAuthCookieFailureReason };

export const AUTH_ERROR_HEADER = 'X-MeSHcraft-Auth-Error';
export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 jours
export const OAUTH_COOKIE_TTL_SECONDS = 10 * 60; // 10 minutes

const LOCAL_DEV_ORIGIN_REGEX = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(input: string): Uint8Array | null {
  try {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function generateRandomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function computePkceChallengeS256(codeVerifier: string): Promise<string> {
  const data = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(new Uint8Array(digest));
}

export function timingSafeEqual(a: string, b: string): boolean {
  const bytesA = new TextEncoder().encode(a);
  const bytesB = new TextEncoder().encode(b);
  if (bytesA.length !== bytesB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

export function isHttpsRequest(request: Request): boolean {
  try {
    const forwardedProto = request.headers
      .get('X-Forwarded-Proto')
      ?.split(',')[0]
      ?.trim()
      .toLowerCase();
    if (forwardedProto === 'https') {
      return true;
    }
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Nom du cookie de session : préfixe `__Host-` uniquement en HTTPS (avec `Path=/`),
 * repli sans préfixe sur HTTP local (`http://127.0.0.1:8788`).
 */
export function getSessionCookieName(isHttps: boolean): string {
  return isHttps ? '__Host-mc_session' : 'mc_session';
}

/**
 * Nom du cookie temporaire OAuth (`Path=/`, `HttpOnly; SameSite=Lax`) :
 * `__Secure-` sur HTTPS, sans préfixe sur HTTP local (`http://127.0.0.1:8788`).
 */
export function getOAuthCookieName(isHttps: boolean): string {
  return isHttps ? '__Secure-mc_oauth' : 'mc_oauth';
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

export function buildSetCookieHeader(params: {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  readonly maxAgeSeconds: number;
  readonly isHttps: boolean;
  readonly sameSite?: 'Lax' | 'Strict';
}): string {
  const attrs = [
    `${params.name}=${params.value}`,
    `Path=${params.path}`,
    `Max-Age=${Math.max(0, Math.floor(params.maxAgeSeconds))}`,
    'HttpOnly',
    `SameSite=${params.sameSite ?? 'Lax'}`
  ];
  if (params.isHttps) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function buildClearCookieHeader(params: {
  readonly name: string;
  readonly path: string;
  readonly isHttps: boolean;
}): string {
  return buildSetCookieHeader({
    name: params.name,
    value: '',
    path: params.path,
    maxAgeSeconds: 0,
    isHttps: params.isHttps,
    sameSite: 'Lax'
  });
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function parseAdminEmails(raw?: string): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const cleaned = normalizeEmail(part);
    if (cleaned && cleaned.includes('@')) {
      set.add(cleaned);
    }
  }
  return set;
}

export function isRootAdminEmail(email: string | null | undefined, env: Env): boolean {
  if (!email) return false;
  const admins = parseAdminEmails(env.ADMIN_EMAILS);
  return admins.has(normalizeEmail(email));
}

export function getAvailableOAuthProviders(env: Env): OAuthProvider[] {
  const providers: OAuthProvider[] = [];
  if (env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim()) {
    providers.push('google');
  }
  if (env.MICROSOFT_CLIENT_ID?.trim() && env.MICROSOFT_CLIENT_SECRET?.trim()) {
    providers.push('microsoft');
  }
  if (env.ORCID_CLIENT_ID?.trim() && env.ORCID_CLIENT_SECRET?.trim()) {
    providers.push('orcid');
  }
  return providers;
}

export function isValidOAuthProvider(value: string | undefined): value is OAuthProvider {
  return value === 'google' || value === 'microsoft' || value === 'orcid';
}

export function getOAuthCookieSigningSecret(env: Env, provider: OAuthProvider): string {
  const vaultKey = env.VAULT_MASTER_KEY?.trim();
  if (vaultKey) return vaultKey;
  if (provider === 'google' && env.GOOGLE_CLIENT_SECRET?.trim()) {
    return env.GOOGLE_CLIENT_SECRET.trim();
  }
  if (provider === 'microsoft' && env.MICROSOFT_CLIENT_SECRET?.trim()) {
    return env.MICROSOFT_CLIENT_SECRET.trim();
  }
  if (provider === 'orcid' && env.ORCID_CLIENT_SECRET?.trim()) {
    return env.ORCID_CLIENT_SECRET.trim();
  }
  return 'meshcraft-oauth-state-fallback';
}

async function computeHmacSha256Base64Url(data: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return base64UrlEncode(new Uint8Array(sig));
}

export async function signOAuthStateCookie(
  payload: OAuthStateCookiePayload,
  secret: string
): Promise<string> {
  const payloadWithExp: OAuthStateCookiePayload = {
    ...payload,
    exp: payload.exp ?? Date.now() + OAUTH_COOKIE_TTL_SECONDS * 1000
  };
  const payloadB64 = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payloadWithExp)));
  const sigB64 = await computeHmacSha256Base64Url(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

export async function verifyOAuthStateCookieDetailed(
  rawCookie: string,
  secret: string,
  nowMs = Date.now()
): Promise<OAuthCookieVerifyResult> {
  const dotIdx = rawCookie.indexOf('.');
  if (dotIdx <= 0 || dotIdx === rawCookie.length - 1) {
    return { ok: false, reason: 'malformed_cookie' };
  }
  const payloadB64 = rawCookie.slice(0, dotIdx);
  const sigB64 = rawCookie.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) {
    return { ok: false, reason: 'malformed_cookie' };
  }

  const expectedSig = await computeHmacSha256Base64Url(payloadB64, secret);
  if (!timingSafeEqual(sigB64, expectedSig)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const decodedBytes = base64UrlDecode(payloadB64);
  if (!decodedBytes) {
    return { ok: false, reason: 'malformed_cookie' };
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(decodedBytes)) as Partial<OAuthStateCookiePayload>;
    if (
      !isValidOAuthProvider(parsed.provider) ||
      typeof parsed.state !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      parsed.codeVerifier.length < 16 ||
      (parsed.intent !== 'login' && parsed.intent !== 'link')
    ) {
      return { ok: false, reason: 'invalid_payload' };
    }
    if (parsed.intent === 'link' && (typeof parsed.linkUserId !== 'string' || !parsed.linkUserId.trim())) {
      return { ok: false, reason: 'invalid_payload' };
    }
    if (typeof parsed.exp === 'number' && Number.isFinite(parsed.exp) && parsed.exp <= nowMs) {
      return { ok: false, reason: 'expired' };
    }
    return {
      ok: true,
      payload: {
        provider: parsed.provider,
        state: parsed.state,
        codeVerifier: parsed.codeVerifier,
        intent: parsed.intent,
        ...(parsed.linkUserId ? { linkUserId: parsed.linkUserId } : {}),
        ...(typeof parsed.exp === 'number' && Number.isFinite(parsed.exp) ? { exp: parsed.exp } : {})
      }
    };
  } catch {
    return { ok: false, reason: 'malformed_cookie' };
  }
}

export async function verifyOAuthStateCookie(
  rawCookie: string,
  secret: string
): Promise<OAuthStateCookiePayload | null> {
  const result = await verifyOAuthStateCookieDetailed(rawCookie, secret);
  return result.ok ? result.payload : null;
}

export async function listUserIdentities(
  db: D1Database,
  userId: string
): Promise<UserIdentityRecord[]> {
  const result = await db
    .prepare(
      `SELECT provider, email, display_name, created_at
         FROM user_identities
        WHERE user_id = ?1
        ORDER BY created_at ASC`
    )
    .bind(userId)
    .all<Pick<UserIdentityDbRow, 'provider' | 'email' | 'display_name' | 'created_at'>>();

  const rows = result.results ?? [];
  return rows
    .filter((row) => isValidOAuthProvider(row.provider))
    .map((row) => ({
      provider: row.provider,
      email: row.email ?? null,
      displayName: row.display_name ?? null,
      createdAt: row.created_at
    }));
}

function parseOriginsList(raw?: string): string[] {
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

export function resolveCanonicalOrigin(request: Request, env: Env): string {
  const configured = parseOriginsList(env.APP_ORIGIN);
  if (configured.length > 0) {
    return configured[0];
  }
  return new URL(request.url).origin;
}

export function isMutatingMethod(method: string): boolean {
  return MUTATING_METHODS.has(method.toUpperCase());
}

/**
 * Protection CSRF stricte basée exclusivement sur le header `Origin`
 * (jamais `Referer`, absent à cause de `Referrer-Policy: no-referrer`).
 */
export function isAllowedMutatingOrigin(request: Request, env: Env): boolean {
  const reqOriginHeader = request.headers.get('Origin')?.trim();
  if (!reqOriginHeader) {
    return false;
  }
  let normalizedOrigin = '';
  try {
    normalizedOrigin = new URL(reqOriginHeader).origin;
  } catch {
    return false;
  }

  const requestUrlOrigin = new URL(request.url).origin;
  const allowedOrigins = new Set<string>([
    requestUrlOrigin,
    ...parseOriginsList(env.APP_ORIGIN),
    ...parseOriginsList(env.ALLOWED_ORIGIN)
  ]);

  if (allowedOrigins.has(normalizedOrigin)) {
    return true;
  }

  if (
    LOCAL_DEV_ORIGIN_REGEX.test(requestUrlOrigin) &&
    LOCAL_DEV_ORIGIN_REGEX.test(normalizedOrigin)
  ) {
    return true;
  }

  return false;
}

export function mapDbRowToAuthenticatedUser(row: UserDbRow): AuthenticatedUser {
  const locale: LocalePreference = row.locale === 'en' ? 'en' : 'fr';
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    statusNote: row.status_note ?? null,
    requestNote: row.request_note ?? null,
    locale,
    fastModel: row.fast_model ?? null,
    reasoningModel: row.reasoning_model ?? null
  };
}

export async function loadSessionFromRequest(
  db: D1Database,
  request: Request
): Promise<{ readonly user: AuthenticatedUser; readonly sessionIdHash: string } | null> {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const isHttps = isHttpsRequest(request);
  const rawToken =
    cookies[getSessionCookieName(isHttps)] ||
    cookies[getSessionCookieName(!isHttps)];

  if (!rawToken || rawToken.length < 16) {
    return null;
  }

  const sessionIdHash = await sha256Hex(rawToken);
  const nowMs = Date.now();

  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.display_name, u.role, u.status, u.approved_by, u.approved_at,
              u.revoked_by, u.revoked_at, u.status_note, u.request_note, u.locale, u.fast_model, u.reasoning_model,
              u.created_at, u.updated_at
         FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
        WHERE s.id_hash = ?1 AND s.expires_at > ?2
        LIMIT 1`
    )
    .bind(sessionIdHash, nowMs)
    .first<UserDbRow>();

  if (!row) {
    return null;
  }

  return {
    user: mapDbRowToAuthenticatedUser(row),
    sessionIdHash
  };
}

export function jsonResponse(
  payload: unknown,
  status = 200,
  extraHeaders?: Record<string, string | readonly string[]>
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=UTF-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(key, item);
        }
      } else {
        headers.set(key, value as string);
      }
    }
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

export function authErrorResponse(
  status: 401 | 403,
  code: AuthErrorCode,
  message: string
): Response {
  return jsonResponse(
    { error: code, message },
    status,
    { [AUTH_ERROR_HEADER]: code }
  );
}
