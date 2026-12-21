/**
 * Retour OAuth2 PKCE (`GET /api/auth/callback/:provider`).
 *
 * Garanties de sécurité :
 * - Validation stricte `state` + `code_verifier` (cookie temporaire consommé immédiatement).
 * - Email vérifié obligatoire (Google `email_verified === true` ; GitHub `/user/emails` `primary && verified`).
 * - Zéro fusion silencieuse multi-providers sur collision d'email (`provider_conflict`).
 * - Bootstrap administrateurs via `env.ADMIN_EMAILS` (jamais côté client).
 * - Création de session serveur D1 (14 jours) + cookie `HttpOnly; SameSite=Lax`.
 */

import {
  SESSION_TTL_SECONDS,
  base64UrlDecode,
  buildClearCookieHeader,
  buildSetCookieHeader,
  generateRandomToken,
  getAvailableOAuthProviders,
  getOAuthCookieName,
  getSessionCookieName,
  isHttpsRequest,
  isRootAdminEmail,
  isValidOAuthProvider,
  normalizeEmail,
  parseCookies,
  resolveCanonicalOrigin,
  sha256Hex,
  timingSafeEqual
} from '../../../_shared/auth';
import type { Env, OAuthProvider, PagesFunctionData, UserDbRow } from '../../../_shared/types';

interface OAuthCookiePayload {
  readonly provider?: string;
  readonly state?: string;
  readonly codeVerifier?: string;
}

interface VerifiedOAuthProfile {
  readonly providerUserId: string;
  readonly email: string;
  readonly displayName: string;
}

function redirectWithClearedOAuthCookie(
  location: string,
  isHttps: boolean,
  extraCookies: readonly string[] = []
): Response {
  const headers = new Headers({
    Location: location,
    'Cache-Control': 'no-store'
  });
  headers.append(
    'Set-Cookie',
    buildClearCookieHeader({
      name: getOAuthCookieName(isHttps),
      path: '/api/auth',
      isHttps
    })
  );
  for (const cookie of extraCookies) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(null, { status: 302, headers });
}

async function exchangeGoogleProfile(params: {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret: string;
}): Promise<{ readonly ok: true; readonly profile: VerifiedOAuthProfile } | { readonly ok: false; readonly error: string }> {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      code_verifier: params.codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: params.redirectUri
    }).toString(),
    signal: AbortSignal.timeout(10000)
  });

  if (!tokenRes.ok) {
    return { ok: false, error: 'token_exchange_failed' };
  }

  const tokenData = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null;
  if (!tokenData?.access_token) {
    return { ok: false, error: 'token_exchange_failed' };
  }

  const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    method: 'GET',
    headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(10000)
  });

  if (!profileRes.ok) {
    return { ok: false, error: 'profile_fetch_failed' };
  }

  const userInfo = (await profileRes.json().catch(() => null)) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  } | null;

  if (!userInfo?.sub || !userInfo.email || userInfo.email_verified !== true) {
    return { ok: false, error: 'unverified_email' };
  }

  const email = normalizeEmail(userInfo.email);
  const displayName = (userInfo.name || email.split('@')[0] || 'Utilisateur').trim().slice(0, 100);
  return {
    ok: true,
    profile: {
      providerUserId: String(userInfo.sub).trim(),
      email,
      displayName
    }
  };
}

async function exchangeGitHubProfile(params: {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret: string;
}): Promise<{ readonly ok: true; readonly profile: VerifiedOAuthProfile } | { readonly ok: false; readonly error: string }> {
  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'MeSHcraft-Studio'
    },
    body: JSON.stringify({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      code_verifier: params.codeVerifier,
      redirect_uri: params.redirectUri
    }),
    signal: AbortSignal.timeout(10000)
  });

  if (!tokenRes.ok) {
    return { ok: false, error: 'token_exchange_failed' };
  }

  const tokenData = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null;
  if (!tokenData?.access_token) {
    return { ok: false, error: 'token_exchange_failed' };
  }

  const ghHeaders = {
    Authorization: `Bearer ${tokenData.access_token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'MeSHcraft-Studio'
  };

  const [userRes, emailsRes] = await Promise.all([
    fetch('https://api.github.com/user', { headers: ghHeaders, signal: AbortSignal.timeout(10000) }),
    fetch('https://api.github.com/user/emails', { headers: ghHeaders, signal: AbortSignal.timeout(10000) })
  ]);

  if (!userRes.ok || !emailsRes.ok) {
    return { ok: false, error: 'profile_fetch_failed' };
  }

  const ghUser = (await userRes.json().catch(() => null)) as {
    id?: number | string;
    name?: string | null;
    login?: string | null;
  } | null;
  const ghEmails = (await emailsRes.json().catch(() => null)) as Array<{
    email?: string;
    primary?: boolean;
    verified?: boolean;
  }> | null;

  if (!ghUser || ghUser.id === undefined || ghUser.id === null || !Array.isArray(ghEmails)) {
    return { ok: false, error: 'profile_fetch_failed' };
  }

  const primaryVerified = ghEmails.find(
    (entry) => entry && entry.primary === true && entry.verified === true && typeof entry.email === 'string' && entry.email.includes('@')
  );
  if (!primaryVerified?.email) {
    return { ok: false, error: 'unverified_email' };
  }

  const email = normalizeEmail(primaryVerified.email);
  const displayName = (ghUser.name || ghUser.login || email.split('@')[0] || 'Utilisateur')
    .trim()
    .slice(0, 100);

  return {
    ok: true,
    profile: {
      providerUserId: String(ghUser.id).trim(),
      email,
      displayName
    }
  };
}

export const onRequestGet: PagesFunction<Env, 'provider', PagesFunctionData> = async (context) => {
  const { request, env, params } = context;
  const isHttps = isHttpsRequest(request);
  const origin = resolveCanonicalOrigin(request, env);

  if (!env.DB) {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=service_unavailable`, isHttps);
  }

  const rawProvider = typeof params.provider === 'string' ? params.provider.trim().toLowerCase() : '';
  if (!isValidOAuthProvider(rawProvider) || !getAvailableOAuthProviders(env).includes(rawProvider)) {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=provider_unavailable`, isHttps);
  }
  const provider: OAuthProvider = rawProvider;

  const incomingUrl = new URL(request.url);
  if (incomingUrl.searchParams.get('error')) {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=oauth_denied`, isHttps);
  }

  const code = incomingUrl.searchParams.get('code')?.trim() || '';
  const state = incomingUrl.searchParams.get('state')?.trim() || '';
  if (!code || !state) {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=invalid_state`, isHttps);
  }

  // Validation stricte du cookie PKCE/state
  const cookies = parseCookies(request.headers.get('Cookie'));
  const rawOAuthCookie = cookies[getOAuthCookieName(isHttps)];
  if (!rawOAuthCookie) {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=invalid_state`, isHttps);
  }

  const decodedBytes = base64UrlDecode(rawOAuthCookie);
  if (!decodedBytes) {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=invalid_state`, isHttps);
  }

  let parsedCookie: OAuthCookiePayload | null = null;
  try {
    parsedCookie = JSON.parse(new TextDecoder().decode(decodedBytes)) as OAuthCookiePayload;
  } catch {
    parsedCookie = null;
  }

  if (
    !parsedCookie ||
    parsedCookie.provider !== provider ||
    typeof parsedCookie.state !== 'string' ||
    typeof parsedCookie.codeVerifier !== 'string' ||
    parsedCookie.codeVerifier.length < 16 ||
    !timingSafeEqual(state, parsedCookie.state)
  ) {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=invalid_state`, isHttps);
  }

  const redirectUri = `${origin}/api/auth/callback/${provider}`;

  let profileOutcome:
    | { readonly ok: true; readonly profile: VerifiedOAuthProfile }
    | { readonly ok: false; readonly error: string };

  try {
    profileOutcome =
      provider === 'google'
        ? await exchangeGoogleProfile({
            code,
            codeVerifier: parsedCookie.codeVerifier,
            redirectUri,
            clientId: env.GOOGLE_CLIENT_ID!.trim(),
            clientSecret: env.GOOGLE_CLIENT_SECRET!.trim()
          })
        : await exchangeGitHubProfile({
            code,
            codeVerifier: parsedCookie.codeVerifier,
            redirectUri,
            clientId: env.GITHUB_CLIENT_ID!.trim(),
            clientSecret: env.GITHUB_CLIENT_SECRET!.trim()
          });
  } catch {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=oauth_exchange_failed`, isHttps);
  }

  if (!profileOutcome.ok) {
    return redirectWithClearedOAuthCookie(`${origin}/?auth_error=${encodeURIComponent(profileOutcome.error)}`, isHttps);
  }

  const { providerUserId, email, displayName } = profileOutcome.profile;
  const now = Date.now();
  const rootAdmin = isRootAdminEmail(email, env);

  // 1. Recherche directe par compte OAuth déjà lié
  const existingLink = await env.DB.prepare(
    `SELECT user_id FROM oauth_accounts WHERE provider = ?1 AND provider_user_id = ?2 LIMIT 1`
  )
    .bind(provider, providerUserId)
    .first<{ readonly user_id: string }>();

  let userId: string;

  if (existingLink?.user_id) {
    userId = existingLink.user_id;
    const existingUser = await env.DB.prepare(
      `SELECT id, email, display_name, role, status, approved_by, approved_at,
              revoked_by, revoked_at, status_note, locale, fast_model, reasoning_model,
              created_at, updated_at
         FROM users WHERE id = ?1 LIMIT 1`
    )
      .bind(userId)
      .first<UserDbRow>();

    if (!existingUser) {
      return redirectWithClearedOAuthCookie(`${origin}/?auth_error=account_not_found`, isHttps);
    }

    // Bootstrap / maintien automatique des administrateurs racines définis dans ADMIN_EMAILS
    if (rootAdmin && (existingUser.role !== 'admin' || existingUser.status !== 'approved')) {
      await env.DB.prepare(
        `UPDATE users
            SET role = 'admin',
                status = 'approved',
                approved_at = COALESCE(approved_at, ?1),
                revoked_by = NULL,
                revoked_at = NULL,
                updated_at = ?1
          WHERE id = ?2`
      )
        .bind(now, userId)
        .run();
    }
  } else {
    // 2. Vérifier s'il existe déjà un compte avec cet email normalisé sous un autre provider
    const collidingUser = await env.DB.prepare(
      `SELECT id FROM users WHERE email = ?1 LIMIT 1`
    )
      .bind(email)
      .first<{ readonly id: string }>();

    if (collidingUser?.id) {
      const existingProviderRow = await env.DB.prepare(
        `SELECT provider FROM oauth_accounts WHERE user_id = ?1 LIMIT 1`
      )
        .bind(collidingUser.id)
        .first<{ readonly provider: string }>();
      const expected = existingProviderRow?.provider || 'other';
      return redirectWithClearedOAuthCookie(
        `${origin}/?auth_error=provider_conflict&expected=${encodeURIComponent(expected)}`,
        isHttps
      );
    }

    // 3. Création atomique d'un nouvel utilisateur + lien OAuth
    userId = crypto.randomUUID();
    const initialRole = rootAdmin ? 'admin' : 'user';
    const initialStatus = rootAdmin ? 'approved' : 'pending';
    const approvedAt = rootAdmin ? now : null;

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (
           id, email, display_name, role, status, approved_at, locale, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'fr', ?7, ?7)`
      ).bind(userId, email, displayName, initialRole, initialStatus, approvedAt, now),
      env.DB.prepare(
        `INSERT INTO oauth_accounts (provider, provider_user_id, user_id, created_at)
         VALUES (?1, ?2, ?3, ?4)`
      ).bind(provider, providerUserId, userId, now)
    ]);
  }

  // 4. Création d'une session D1 (14 jours) + cookie HttpOnly SameSite=Lax
  const rawSessionToken = generateRandomToken(32);
  const sessionIdHash = await sha256Hex(rawSessionToken);
  const expiresAt = now + SESSION_TTL_SECONDS * 1000;

  await env.DB.prepare(
    `INSERT INTO sessions (id_hash, user_id, expires_at, created_at)
     VALUES (?1, ?2, ?3, ?4)`
  )
    .bind(sessionIdHash, userId, expiresAt, now)
    .run();

  const sessionCookie = buildSetCookieHeader({
    name: getSessionCookieName(isHttps),
    value: rawSessionToken,
    path: '/',
    maxAgeSeconds: SESSION_TTL_SECONDS,
    isHttps,
    sameSite: 'Lax'
  });

  return redirectWithClearedOAuthCookie(`${origin}/`, isHttps, [sessionCookie]);
};
