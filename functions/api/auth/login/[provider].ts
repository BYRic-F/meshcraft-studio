/**
 * Démarrage du flux OAuth2 PKCE (`GET /api/auth/login/:provider`).
 * Génère `state` + `code_verifier`, pose un cookie temporaire HttpOnly SameSite=Lax (10 min)
 * et redirige en 302 vers Google ou GitHub.
 */

import {
  OAUTH_COOKIE_TTL_SECONDS,
  base64UrlEncode,
  buildSetCookieHeader,
  computePkceChallengeS256,
  generateRandomToken,
  getAvailableOAuthProviders,
  getOAuthCookieName,
  isHttpsRequest,
  isValidOAuthProvider,
  resolveCanonicalOrigin
} from '../../../_shared/auth';
import type { Env, PagesFunctionData } from '../../../_shared/types';

export const onRequestGet: PagesFunction<Env, 'provider', PagesFunctionData> = async (context) => {
  const { request, env, params } = context;
  const origin = resolveCanonicalOrigin(request, env);
  const rawProvider = typeof params.provider === 'string' ? params.provider.trim().toLowerCase() : '';

  if (!isValidOAuthProvider(rawProvider) || !getAvailableOAuthProviders(env).includes(rawProvider)) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: `${origin}/?auth_error=provider_unavailable`,
        'Cache-Control': 'no-store'
      }
    });
  }

  const state = generateRandomToken(24);
  const codeVerifier = generateRandomToken(32);
  const codeChallenge = await computePkceChallengeS256(codeVerifier);
  const redirectUri = `${origin}/api/auth/callback/${rawProvider}`;

  const cookiePayload = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify({ provider: rawProvider, state, codeVerifier }))
  );

  const isHttps = isHttpsRequest(request);
  const oauthCookie = buildSetCookieHeader({
    name: getOAuthCookieName(isHttps),
    value: cookiePayload,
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
  } else {
    const query = new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID!.trim(),
      redirect_uri: redirectUri,
      scope: 'read:user user:email',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256'
    });
    authorizeUrl = `https://github.com/login/oauth/authorize?${query.toString()}`;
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
