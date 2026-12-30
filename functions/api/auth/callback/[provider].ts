/**
 * Retour OAuth2 PKCE multi-providers (`GET /api/auth/callback/:provider`).
 *
 * Garanties de sécurité :
 * - Validation HMAC-SHA256 du cookie temporaire PKCE/state + `timingSafeEqual` (consommé immédiatement).
 * - Mode `login` :
 *   1. Match direct `(provider, provider_sub)` dans `user_identities` -> connexion du `user_id`.
 *   2. Sinon, si `email` vérifié (`emailVerified === true`) correspond à un `users.email` existant -> rattachement automatique.
 *   3. Sinon, création d'un nouvel utilisateur (`status = 'pending'`, sauf `ADMIN_EMAILS` avec email vérifié) + identité.
 *      (ORCID crée un utilisateur `pending` avec `email = NULL`.)
 * - Mode `link` (`intent=link`) :
 *   - Vérifie que la session active correspond exactement à `linkUserId` et `status === 'approved'`.
 *   - Refuse proprement (`identity_already_linked`) si `(provider, provider_sub)` appartient déjà à un autre compte.
 */

import {
  SESSION_TTL_SECONDS,
  base64UrlDecode,
  buildClearCookieHeader,
  buildSetCookieHeader,
  generateRandomToken,
  getAvailableOAuthProviders,
  getOAuthCookieName,
  getOAuthCookieSigningSecret,
  getSessionCookieName,
  isHttpsRequest,
  isRootAdminEmail,
  isValidOAuthProvider,
  loadSessionFromRequest,
  normalizeEmail,
  parseCookies,
  resolveCanonicalOrigin,
  sha256Hex,
  timingSafeEqual,
  verifyOAuthStateCookieDetailed
} from '../../../_shared/auth';
import { sendAdminPendingUserAlert } from '../../../_shared/email';
import type { Env, OAuthProvider, PagesFunctionData, UserDbRow } from '../../../_shared/types';

interface OAuthIdentityProfile {
  readonly providerSub: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly displayName: string;
}

type ProfileExchangeOutcome =
  | { readonly ok: true; readonly profile: OAuthIdentityProfile }
  | { readonly ok: false; readonly error: string };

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
      path: '/',
      isHttps
    })
  );
  for (const cookie of extraCookies) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(null, { status: 302, headers });
}

function decodeJwtPayload(jwtToken: string | undefined): Record<string, unknown> | null {
  if (!jwtToken || typeof jwtToken !== 'string') return null;
  const parts = jwtToken.split('.');
  if (parts.length < 2) return null;
  const decoded = base64UrlDecode(parts[1]);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(decoded)) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function exchangeGoogleProfile(params: {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret: string;
}): Promise<ProfileExchangeOutcome> {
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
      providerSub: String(userInfo.sub).trim(),
      email,
      emailVerified: true,
      displayName
    }
  };
}

async function exchangeMicrosoftProfile(params: {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret: string;
}): Promise<ProfileExchangeOutcome> {
  const tokenRes = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      code_verifier: params.codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: params.redirectUri,
      scope: 'openid profile email'
    }).toString(),
    signal: AbortSignal.timeout(10000)
  });

  if (!tokenRes.ok) {
    return { ok: false, error: 'token_exchange_failed' };
  }

  const tokenData = (await tokenRes.json().catch(() => null)) as {
    access_token?: string;
    id_token?: string;
  } | null;
  if (!tokenData?.access_token && !tokenData?.id_token) {
    return { ok: false, error: 'token_exchange_failed' };
  }

  const idClaims = decodeJwtPayload(tokenData.id_token);

  let userInfo: Record<string, unknown> | null = null;
  if (tokenData.access_token && (!idClaims?.sub || !idClaims?.email || !idClaims?.name)) {
    const profileRes = await fetch('https://graph.microsoft.com/oidc/userinfo', {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000)
    }).catch(() => null);
    if (profileRes?.ok) {
      const parsed = (await profileRes.json().catch(() => null)) as unknown;
      if (parsed && typeof parsed === 'object') {
        userInfo = parsed as Record<string, unknown>;
      }
    }
  }

  const rawSub =
    (typeof idClaims?.sub === 'string' && idClaims.sub) ||
    (typeof userInfo?.sub === 'string' && userInfo.sub) ||
    (typeof idClaims?.oid === 'string' && idClaims.oid) ||
    '';
  const providerSub = rawSub.trim();
  if (!providerSub) {
    return { ok: false, error: 'profile_fetch_failed' };
  }

  const idEmail =
    typeof idClaims?.email === 'string' && idClaims.email.includes('@')
      ? normalizeEmail(idClaims.email)
      : null;
  const idEmailVerified = Boolean(
    idEmail &&
      (idClaims?.email_verified === true ||
        idClaims?.xms_edov === true ||
        idClaims?.xms_edov === 1 ||
        idClaims?.xms_edov === '1')
  );

  const userInfoEmail =
    typeof userInfo?.email === 'string' && userInfo.email.includes('@')
      ? normalizeEmail(userInfo.email)
      : null;
  const userInfoEmailVerified = Boolean(
    userInfoEmail && userInfo?.email_verified === true
  );

  const preferredUsername =
    typeof idClaims?.preferred_username === 'string' && idClaims.preferred_username.includes('@')
      ? normalizeEmail(idClaims.preferred_username)
      : null;

  let email: string | null = null;
  let emailVerified = false;
  if (idEmail && idEmailVerified) {
    email = idEmail;
    emailVerified = true;
  } else if (userInfoEmail && userInfoEmailVerified) {
    email = userInfoEmail;
    emailVerified = true;
  } else if (idEmail) {
    email = idEmail;
  } else if (userInfoEmail) {
    email = userInfoEmail;
  } else if (preferredUsername) {
    email = preferredUsername;
  }

  const rawName =
    (typeof idClaims?.name === 'string' && idClaims.name) ||
    (typeof userInfo?.name === 'string' && userInfo.name) ||
    (email ? email.split('@')[0] : '') ||
    'Utilisateur Microsoft';
  const displayName = rawName.trim().slice(0, 100);

  return {
    ok: true,
    profile: {
      providerSub,
      email,
      emailVerified,
      displayName
    }
  };
}

async function exchangeOrcidProfile(params: {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret: string;
}): Promise<ProfileExchangeOutcome> {
  const tokenRes = await fetch('https://orcid.org/oauth/token', {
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

  const tokenData = (await tokenRes.json().catch(() => null)) as {
    orcid?: string;
    name?: string | null;
  } | null;

  const orcid = typeof tokenData?.orcid === 'string' ? tokenData.orcid.trim() : '';
  if (!orcid) {
    return { ok: false, error: 'profile_fetch_failed' };
  }

  const rawName =
    typeof tokenData?.name === 'string' && tokenData.name.trim().length > 0
      ? tokenData.name.trim()
      : `ORCID ${orcid}`;

  return {
    ok: true,
    profile: {
      providerSub: orcid,
      email: null,
      emailVerified: false,
      displayName: rawName.slice(0, 100)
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

  // Validation cryptographique stricte (HMAC-SHA256) du cookie temporaire PKCE/state
  const incomingUrl = new URL(request.url);
  const callbackOrigin = incomingUrl.origin;
  const cookies = parseCookies(request.headers.get('Cookie'));
  const rawOAuthCookie = cookies[getOAuthCookieName(isHttps)];
  const cookieVerification = rawOAuthCookie
    ? await verifyOAuthStateCookieDetailed(rawOAuthCookie, getOAuthCookieSigningSecret(env, provider))
    : null;
  const parsedCookie = cookieVerification?.ok ? cookieVerification.payload : null;

  const isLinkIntent = parsedCookie?.intent === 'link';
  const buildErrorRedirect = (code: string): string =>
    isLinkIntent
      ? `${origin}/?link_error=${encodeURIComponent(code)}&provider=${encodeURIComponent(provider)}`
      : `${origin}/?auth_error=${encodeURIComponent(code)}`;

  if (incomingUrl.searchParams.get('error')) {
    return redirectWithClearedOAuthCookie(buildErrorRedirect('oauth_denied'), isHttps);
  }

  const code = incomingUrl.searchParams.get('code')?.trim() || '';
  const state = incomingUrl.searchParams.get('state')?.trim() || '';

  let invalidStateReason: string | null = null;
  if (!code) {
    invalidStateReason = 'missing_code';
  } else if (!state) {
    invalidStateReason = 'missing_state';
  } else if (!rawOAuthCookie) {
    invalidStateReason = 'missing_cookie';
  } else if (!cookieVerification?.ok) {
    invalidStateReason = cookieVerification?.reason ?? 'invalid_cookie';
  } else if (parsedCookie!.provider !== provider) {
    invalidStateReason = 'provider_mismatch';
  } else if (!timingSafeEqual(state, parsedCookie!.state)) {
    invalidStateReason = 'state_mismatch';
  }

  if (invalidStateReason || !parsedCookie) {
    console.warn('[auth-callback] invalid state:', invalidStateReason ?? 'unknown', {
      provider,
      host: incomingUrl.host,
      isHttps
    });
    return redirectWithClearedOAuthCookie(buildErrorRedirect('invalid_state'), isHttps);
  }

  const redirectUri = `${callbackOrigin}/api/auth/callback/${provider}`;

  let profileOutcome: ProfileExchangeOutcome;
  try {
    if (provider === 'google') {
      profileOutcome = await exchangeGoogleProfile({
        code,
        codeVerifier: parsedCookie.codeVerifier,
        redirectUri,
        clientId: env.GOOGLE_CLIENT_ID!.trim(),
        clientSecret: env.GOOGLE_CLIENT_SECRET!.trim()
      });
    } else if (provider === 'microsoft') {
      profileOutcome = await exchangeMicrosoftProfile({
        code,
        codeVerifier: parsedCookie.codeVerifier,
        redirectUri,
        clientId: env.MICROSOFT_CLIENT_ID!.trim(),
        clientSecret: env.MICROSOFT_CLIENT_SECRET!.trim()
      });
    } else {
      profileOutcome = await exchangeOrcidProfile({
        code,
        codeVerifier: parsedCookie.codeVerifier,
        redirectUri,
        clientId: env.ORCID_CLIENT_ID!.trim(),
        clientSecret: env.ORCID_CLIENT_SECRET!.trim()
      });
    }
  } catch {
    return redirectWithClearedOAuthCookie(buildErrorRedirect('oauth_exchange_failed'), isHttps);
  }

  if (!profileOutcome.ok) {
    return redirectWithClearedOAuthCookie(buildErrorRedirect(profileOutcome.error), isHttps);
  }

  const { providerSub, email, emailVerified, displayName } = profileOutcome.profile;
  const now = Date.now();
  const createdAtIso = new Date(now).toISOString();

  // =========================================================================
  // MODE LIAISON (`intent=link`) — rattachement à l'utilisateur courant approuvé
  // =========================================================================
  if (parsedCookie.intent === 'link') {
    const activeSession = await loadSessionFromRequest(env.DB, request);
    if (
      !activeSession ||
      activeSession.user.status !== 'approved' ||
      activeSession.user.id !== parsedCookie.linkUserId
    ) {
      return redirectWithClearedOAuthCookie(
        `${origin}/?link_error=session_mismatch&provider=${encodeURIComponent(provider)}`,
        isHttps
      );
    }

    const existingIdentity = await env.DB.prepare(
      `SELECT id, user_id FROM user_identities WHERE provider = ?1 AND provider_sub = ?2 LIMIT 1`
    )
      .bind(provider, providerSub)
      .first<{ readonly id: string; readonly user_id: string }>();

    if (existingIdentity) {
      if (existingIdentity.user_id !== activeSession.user.id) {
        return redirectWithClearedOAuthCookie(
          `${origin}/?link_error=identity_already_linked&provider=${encodeURIComponent(provider)}`,
          isHttps
        );
      }
      // Identité déjà liée au même compte -> succès idempotent
      return redirectWithClearedOAuthCookie(
        `${origin}/?linked=${encodeURIComponent(provider)}`,
        isHttps
      );
    }

    const sameProviderForUser = await env.DB.prepare(
      `SELECT id FROM user_identities WHERE user_id = ?1 AND provider = ?2 LIMIT 1`
    )
      .bind(activeSession.user.id, provider)
      .first<{ readonly id: string }>();

    if (sameProviderForUser) {
      return redirectWithClearedOAuthCookie(
        `${origin}/?link_error=provider_already_linked&provider=${encodeURIComponent(provider)}`,
        isHttps
      );
    }

    const identityId = crypto.randomUUID();
    const verifiedLinkedEmail = emailVerified ? email : null;
    await env.DB.prepare(
      `INSERT INTO user_identities (id, user_id, provider, provider_sub, email, display_name, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
    )
      .bind(identityId, activeSession.user.id, provider, providerSub, verifiedLinkedEmail, displayName, createdAtIso)
      .run();

    // Si le compte courant n'avait pas d'email (ex. inscrit via ORCID) et que le provider lié
    // fournit un email vérifié non utilisé ailleurs, on complète proprement users.email.
    if (activeSession.user.email === null && email && emailVerified) {
      const emailTaken = await env.DB.prepare(
        `SELECT id FROM users WHERE email = ?1 LIMIT 1`
      )
        .bind(email)
        .first<{ readonly id: string }>();
      if (!emailTaken) {
        await env.DB.prepare(
          `UPDATE users SET email = ?1, updated_at = ?2 WHERE id = ?3 AND email IS NULL`
        )
          .bind(email, now, activeSession.user.id)
          .run();
      }
    }

    return redirectWithClearedOAuthCookie(
      `${origin}/?linked=${encodeURIComponent(provider)}`,
      isHttps
    );
  }

  // =========================================================================
  // MODE CONNEXION (`intent=login`)
  // =========================================================================
  const rootAdmin = Boolean(email && emailVerified && isRootAdminEmail(email, env));

  // 1. Recherche directe dans user_identities par (provider, provider_sub)
  const existingIdentity = await env.DB.prepare(
    `SELECT user_id FROM user_identities WHERE provider = ?1 AND provider_sub = ?2 LIMIT 1`
  )
    .bind(provider, providerSub)
    .first<{ readonly user_id: string }>();

  let userId: string;

  if (existingIdentity?.user_id) {
    userId = existingIdentity.user_id;
    const existingUser = await env.DB.prepare(
      `SELECT id, email, display_name, role, status, approved_by, approved_at,
              revoked_by, revoked_at, status_note, request_note, locale, fast_model, reasoning_model,
              created_at, updated_at
         FROM users WHERE id = ?1 LIMIT 1`
    )
      .bind(userId)
      .first<UserDbRow>();

    if (!existingUser) {
      return redirectWithClearedOAuthCookie(`${origin}/?auth_error=account_not_found`, isHttps);
    }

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
    // 2. Si un email est fourni, vérifier l'existence d'un compte avec cet email
    const matchedUserByEmail = email
      ? await env.DB.prepare(
          `SELECT id, email, display_name, role, status, approved_by, approved_at,
                  revoked_by, revoked_at, status_note, request_note, locale, fast_model, reasoning_model,
                  created_at, updated_at
             FROM users WHERE email = ?1 LIMIT 1`
        )
          .bind(email)
          .first<UserDbRow>()
      : null;

    if (matchedUserByEmail) {
      if (!emailVerified) {
        // Interdit toute fusion automatique sans email_verified === true
        return redirectWithClearedOAuthCookie(`${origin}/?auth_error=unverified_email`, isHttps);
      }

      // Rattachement automatique de la nouvelle identité au compte existant
      userId = matchedUserByEmail.id;
      const identityId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO user_identities (id, user_id, provider, provider_sub, email, display_name, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
      )
        .bind(identityId, userId, provider, providerSub, email, displayName, createdAtIso)
        .run();

      if (rootAdmin && (matchedUserByEmail.role !== 'admin' || matchedUserByEmail.status !== 'approved')) {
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
      // 3. Création atomique d'un nouvel utilisateur (`pending` par défaut, email persisté uniquement si vérifié) + identité
      userId = crypto.randomUUID();
      const identityId = crypto.randomUUID();
      const initialRole = rootAdmin ? 'admin' : 'user';
      const initialStatus = rootAdmin ? 'approved' : 'pending';
      const approvedAt = rootAdmin ? now : null;
      const verifiedUserEmail = emailVerified ? email : null;

      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO users (
             id, email, display_name, role, status, approved_at, locale, created_at, updated_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'fr', ?7, ?7)`
        ).bind(userId, verifiedUserEmail, displayName, initialRole, initialStatus, approvedAt, now),
        env.DB.prepare(
          `INSERT INTO user_identities (id, user_id, provider, provider_sub, email, display_name, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
        ).bind(identityId, userId, provider, providerSub, verifiedUserEmail, displayName, createdAtIso)
      ]);

      if (initialStatus === 'pending') {
        // Exécution awaited avec timeout borné (4 s) et try/catch interne pour garantir
        // que la requête Brevo parte bien avant l'arrêt de l'isolate Cloudflare Pages
        // (contrairement à un waitUntil susceptible d'être interrompu après le 302).
        await sendAdminPendingUserAlert(
          env,
          env.DB,
          {
            id: userId,
            displayName,
            email: verifiedUserEmail,
            createdAtIso
          },
          provider,
          origin
        );
      }
    }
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
