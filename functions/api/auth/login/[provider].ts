/**
 * Démarrage du flux OAuth2 PKCE (`GET /api/auth/login/:provider`).
 * Supporte `intent=login` (défaut) et `intent=link` (liaison de compte pour utilisateur approuvé).
 * Pose un cookie temporaire signé HMAC-SHA256 HttpOnly SameSite=Lax (10 min)
 * et redirige en 302 vers Google, Microsoft Entra ID ou ORCID.
 */

import {
  OAUTH_COOKIE_TTL_SECONDS,
  buildSetCookieHeader,
  computePkceChallengeS256,
  generateRandomToken,
  getAvailableOAuthProviders,
  getOAuthCookieName,
  getOAuthCookieSigningSecret,
  isHttpsRequest,
  isValidOAuthProvider,
  loadSessionFromRequest,
  resolveCanonicalOrigin,
  signOAuthStateCookie
} from '../../../_shared/auth';
import type { Env, PagesFunctionData } from '../../../_shared/types';

export const onRequestGet: PagesFunction<Env, 'provider', PagesFunctionData> = async (context) => {
  const { request, env, params } = context;
  const origin = resolveCanonicalOrigin(request, env);
  const rawProvider = typeof params.provider === 'string' ? params.provider.trim().toLowerCase() : '';
  const incomingUrl = new URL(request.url);
  const rawIntent = (incomingUrl.searchParams.get('intent') || 'login').trim().toLowerCase();
  const intent: 'login' | 'link' = rawIntent === 'link' ? 'link' : 'login';

  if (!isValidOAuthProvider(rawProvider) || !getAvailableOAuthProviders(env).includes(rawProvider)) {
    const redirectTarget =
      intent === 'link'
        ? `${origin}/?link_error=provider_unavailable&provider=${encodeURIComponent(rawProvider)}`
        : `${origin}/?auth_error=provider_unavailable`;
    return new Response(null, {
      status: 302,
      headers: {
        Location: redirectTarget,
        'Cache-Control': 'no-store'
      }
    });
  }

  let linkUserId: string | undefined;
  if (intent === 'link') {
    if (!env.DB) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${origin}/?link_error=service_unavailable&provider=${encodeURIComponent(rawProvider)}`,
          'Cache-Control': 'no-store'
        }
      });
    }
    const session = await loadSessionFromRequest(env.DB, request);
    if (!session || session.user.status !== 'approved') {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${origin}/?link_error=auth_required&provider=${encodeURIComponent(rawProvider)}`,
          'Cache-Control': 'no-store'
        }
      });
    }
    linkUserId = session.user.id;
  }

  const state = generateRandomToken(24);
  const codeVerifier = generateRandomToken(32);
  const codeChallenge = await computePkceChallengeS256(codeVerifier);
  const redirectUri = `${origin}/api/auth/callback/${rawProvider}`;

  const cookieValue = await signOAuthStateCookie(
    {
      provider: rawProvider,
      state,
      codeVerifier,
      intent,
      ...(linkUserId ? { linkUserId } : {})
    },
    getOAuthCookieSigningSecret(env, rawProvider)
  );

  const isHttps = isHttpsRequest(request);
  const oauthCookie = buildSetCookieHeader({
    name: getOAuthCookieName(isHttps),
    value: cookieValue,
    path: '/api/auth',
    maxAgeSeconds: OAUTH_COOKIE_TTL_SECONDS,
    isHttps,
    sameSite: 'Lax'
  });

  let authorizeUrl: string;
  if (rawProvider === 'google') {
    const query = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!.trim(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account'
    });
    authorizeUrl = `https://accounts.google.com/o/oauth2/v2/auth?${query.toString()}`;
  } else if (rawProvider === 'microsoft') {
    const query = new URLSearchParams({
      client_id: env.MICROSOFT_CLIENT_ID!.trim(),
      redirect_uri: redirectUri,
      response_type: 'code',
      response_mode: 'query',
      scope: 'openid profile email',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account'
    });
    authorizeUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${query.toString()}`;
  } else {
    const query = new URLSearchParams({
      client_id: env.ORCID_CLIENT_ID!.trim(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: '/authenticate',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256'
    });
    authorizeUrl = `https://orcid.org/oauth/authorize?${query.toString()}`;
  }

  return new Response(null, {
    status: 302,
    headers: {
      Location: authorizeUrl,
      'Set-Cookie': oauthCookie,
      'Cache-Control': 'no-store'
    }
  });
};
