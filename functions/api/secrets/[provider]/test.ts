/**
 * POST /api/secrets/:provider/test
 *
 * Teste un secret déjà enregistré dans le coffre serveur de l'utilisateur courant
 * (ou une valeur temporaire fournie dans le corps, immédiatement oubliée après test).
 * URLs upstream strictement codées en dur (zéro SSRF) ; zéro fuite de secret dans les réponses.
 */

import { jsonResponse } from '../../../_shared/auth';
import type { Env, PagesFunctionData } from '../../../_shared/types';
import {
  MAX_SECRET_BYTES,
  VaultDecryptError,
  VaultUnavailableError,
  encodeBasicAuthUtf8,
  hasControlChars,
  importVaultMasterKey,
  isValidVaultProvider,
  loadDecryptedUserSecret,
  markUserSecretValidated,
  parseHetopSecretPayload,
  redactSecretFromText,
  utf8ByteLength
} from '../../../_shared/vault';

const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
const HETOP_TEST_URL = 'https://www.hetop.eu/CISMeFhetopservice/REST/searchConcepts/asthme/fr/*';
const NCBI_EINFO_URL = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/einfo.fcgi';
const UPSTREAM_TEST_TIMEOUT_MS = 10_000;

function getProviderParam(params: Record<string, string | string[]>): string | undefined {
  const raw = params.provider;
  return Array.isArray(raw) ? raw[0] : raw;
}

export const onRequestPost: PagesFunction<Env, 'provider', PagesFunctionData> = async (context) => {
  const user = context.data.user;
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ error: 'service_unavailable', message: 'Base D1 indisponible.' }, 503);
  }
  if (!user || user.status !== 'approved') {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  const provider = getProviderParam(context.params);
  if (!isValidVaultProvider(provider)) {
    return jsonResponse(
      { error: 'invalid_provider', message: 'Fournisseur de secret non autorisé.' },
      400
    );
  }

  // Vérification fail-closed de VAULT_MASTER_KEY dès l'entrée
  try {
    await importVaultMasterKey(context.env);
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return jsonResponse(
        { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
        503
      );
    }
    throw err;
  }

  let body: Record<string, unknown> = {};
  const rawBodyText = await context.request.text();
  if (rawBodyText.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawBodyText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResponse({ error: 'invalid_json', message: 'Corps JSON attendu.' }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'invalid_json', message: 'JSON invalide.' }, 400);
    }
  }

  const startMs = Date.now();

  if (provider === 'openai') {
    let apiKeyToTest = '';
    let usingStoredSecret = false;
    const tempKey =
      typeof body.apiKey === 'string'
        ? body.apiKey.trim()
        : typeof body.secret === 'string'
          ? body.secret.trim()
          : '';

    if (tempKey) {
      if (hasControlChars(tempKey) || utf8ByteLength(tempKey) > MAX_SECRET_BYTES) {
        return jsonResponse(
          { error: 'invalid_secret', message: 'Format de clé API OpenAI invalide.' },
          400
        );
      }
      apiKeyToTest = tempKey;
    } else {
      usingStoredSecret = true;
      try {
        const stored = await loadDecryptedUserSecret(db, context.env, user.id, 'openai');
        if (!stored) {
          return jsonResponse(
            {
              ok: false,
              code: 'not_configured',
              latencyMs: 0,
              message: 'Aucune clé API OpenAI enregistrée.'
            },
            200
          );
        }
        apiKeyToTest = stored.plaintext;
      } catch (err: unknown) {
        if (err instanceof VaultUnavailableError) {
          return jsonResponse(
            { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
            503
          );
        }
        if (err instanceof VaultDecryptError) {
          await markUserSecretValidated(db, user.id, 'openai', false);
          return jsonResponse(
            {
              ok: false,
              code: 'upstream_error',
              latencyMs: 0,
              message: 'Impossible de lire la clé enregistrée. Veuillez l’enregistrer à nouveau.'
            },
            200
          );
        }
        throw err;
      }
    }

    try {
      const upstreamRes = await fetch(OPENAI_MODELS_URL, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKeyToTest}`,
          Accept: 'application/json'
        },
        signal: AbortSignal.timeout(UPSTREAM_TEST_TIMEOUT_MS)
      });
      const latencyMs = Math.max(1, Date.now() - startMs);

      if (upstreamRes.ok) {
        if (usingStoredSecret) {
          await markUserSecretValidated(db, user.id, 'openai', true);
        }
        return jsonResponse(
          {
            ok: true,
            latencyMs,
            httpStatus: upstreamRes.status,
            message: `Connecté à OpenAI (${latencyMs} ms)`
          },
          200
        );
      }

      if (usingStoredSecret) {
        await markUserSecretValidated(db, user.id, 'openai', false);
      }

      if (upstreamRes.status === 401 || upstreamRes.status === 403) {
        return jsonResponse(
          {
            ok: false,
            code: 'invalid_key',
            latencyMs,
            httpStatus: upstreamRes.status,
            message: `Clé API OpenAI invalide ou refusée (HTTP ${upstreamRes.status}).`
          },
          200
        );
      }

      if (upstreamRes.status === 429) {
        return jsonResponse(
          {
            ok: false,
            code: 'rate_limited',
            latencyMs,
            httpStatus: 429,
            message: 'Quota ou limite de requêtes atteinte sur OpenAI (HTTP 429).'
          },
          200
        );
      }

      return jsonResponse(
        {
          ok: false,
          code: 'upstream_error',
          latencyMs,
          httpStatus: upstreamRes.status,
          message: `Serveur OpenAI indisponible (HTTP ${upstreamRes.status}).`
        },
        200
      );
    } catch (err: unknown) {
      if (usingStoredSecret) {
        await markUserSecretValidated(db, user.id, 'openai', false);
      }
      const latencyMs = Math.max(1, Date.now() - startMs);
      const raw = redactSecretFromText(
        err instanceof Error ? err.message : String(err),
        [apiKeyToTest]
      ).toLowerCase();
      const message =
        raw.includes('timeout') || raw.includes('timed out') || raw.includes('aborted')
          ? 'Le serveur OpenAI a mis trop de temps à répondre (délai dépassé).'
          : 'Impossible de joindre le serveur OpenAI.';
      return jsonResponse(
        {
          ok: false,
          code: 'upstream_error',
          latencyMs,
          message
        },
        200
      );
    }
  }

  if (provider === 'ncbi') {
    let ncbiKeyToTest = '';
    let usingStoredSecret = false;
    const tempKey =
      typeof body.apiKey === 'string'
        ? body.apiKey.trim()
        : typeof body.secret === 'string'
          ? body.secret.trim()
          : '';

    if (tempKey) {
      if (hasControlChars(tempKey) || utf8ByteLength(tempKey) > MAX_SECRET_BYTES) {
        return jsonResponse(
          { error: 'invalid_secret', message: 'Format de clé API NCBI invalide.' },
          400
        );
      }
      ncbiKeyToTest = tempKey;
    } else {
      usingStoredSecret = true;
      try {
        const stored = await loadDecryptedUserSecret(db, context.env, user.id, 'ncbi');
        if (!stored) {
          return jsonResponse(
            {
              ok: false,
              code: 'not_configured',
              latencyMs: 0,
              message: 'Aucune clé API NCBI PubMed enregistrée.'
            },
            200
          );
        }
        ncbiKeyToTest = stored.plaintext;
      } catch (err: unknown) {
        if (err instanceof VaultUnavailableError) {
          return jsonResponse(
            { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
            503
          );
        }
        if (err instanceof VaultDecryptError) {
          await markUserSecretValidated(db, user.id, 'ncbi', false);
          return jsonResponse(
            {
              ok: false,
              code: 'upstream_error',
              latencyMs: 0,
              message: 'Impossible de lire la clé NCBI enregistrée. Veuillez l’enregistrer à nouveau.'
            },
            200
          );
        }
        throw err;
      }
    }

    try {
      const targetUrl = `${NCBI_EINFO_URL}?retmode=json&api_key=${encodeURIComponent(ncbiKeyToTest)}`;
      const upstreamRes = await fetch(targetUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(UPSTREAM_TEST_TIMEOUT_MS)
      });
      const latencyMs = Math.max(1, Date.now() - startMs);

      if (upstreamRes.ok) {
        if (usingStoredSecret) {
          await markUserSecretValidated(db, user.id, 'ncbi', true);
        }
        return jsonResponse(
          {
            ok: true,
            latencyMs,
            httpStatus: upstreamRes.status,
            message: `Connecté · NCBI PubMed (${latencyMs} ms)`
          },
          200
        );
      }

      if (usingStoredSecret) {
        await markUserSecretValidated(db, user.id, 'ncbi', false);
      }

      if (upstreamRes.status === 400 || upstreamRes.status === 401 || upstreamRes.status === 403) {
        return jsonResponse(
          {
            ok: false,
            code: 'invalid_key',
            latencyMs,
            httpStatus: upstreamRes.status,
            message: `Clé API NCBI invalide ou refusée (HTTP ${upstreamRes.status}).`
          },
          200
        );
      }

      if (upstreamRes.status === 429) {
        return jsonResponse(
          {
            ok: false,
            code: 'rate_limited',
            latencyMs,
            httpStatus: 429,
            message: 'Limite de requêtes NCBI atteinte (HTTP 429).'
          },
          200
        );
      }

      return jsonResponse(
        {
          ok: false,
          code: 'upstream_error',
          latencyMs,
          httpStatus: upstreamRes.status,
          message: `Serveur NCBI temporairement indisponible (HTTP ${upstreamRes.status}).`
        },
        200
      );
    } catch (err: unknown) {
      if (usingStoredSecret) {
        await markUserSecretValidated(db, user.id, 'ncbi', false);
      }
      const latencyMs = Math.max(1, Date.now() - startMs);
      const raw = redactSecretFromText(
        err instanceof Error ? err.message : String(err),
        [ncbiKeyToTest, encodeURIComponent(ncbiKeyToTest)]
      ).toLowerCase();
      const message =
        raw.includes('timeout') || raw.includes('timed out') || raw.includes('aborted')
          ? 'Le serveur NCBI a mis trop de temps à répondre (délai dépassé).'
          : 'Impossible de joindre le serveur NCBI PubMed.';
      return jsonResponse(
        {
          ok: false,
          code: 'upstream_error',
          latencyMs,
          message
        },
        200
      );
    }
  }

  // Provider === 'hetop'
  let usernameToTest = '';
  let passwordToTest = '';
  let usingStoredSecret = false;
  const tempUser = typeof body.username === 'string' ? body.username.trim() : '';
  const tempPass = typeof body.password === 'string' ? body.password.trim() : '';

  if (tempUser || tempPass) {
    if (
      !tempUser ||
      !tempPass ||
      hasControlChars(tempUser) ||
      hasControlChars(tempPass) ||
      utf8ByteLength(JSON.stringify({ username: tempUser, password: tempPass })) > MAX_SECRET_BYTES
    ) {
      return jsonResponse(
        { error: 'invalid_secret', message: 'Identifiants HeTOP invalides.' },
        400
      );
    }
    usernameToTest = tempUser;
    passwordToTest = tempPass;
  } else {
    usingStoredSecret = true;
    try {
      const stored = await loadDecryptedUserSecret(db, context.env, user.id, 'hetop');
      const parsed = stored ? parseHetopSecretPayload(stored.plaintext) : null;
      if (!parsed) {
        return jsonResponse(
          {
            ok: false,
            code: 'not_configured',
            latencyMs: 0,
            message: 'Aucun identifiant HeTOP enregistré.'
          },
          200
        );
      }
      usernameToTest = parsed.username;
      passwordToTest = parsed.password;
    } catch (err: unknown) {
      if (err instanceof VaultUnavailableError) {
        return jsonResponse(
          { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
          503
        );
      }
      if (err instanceof VaultDecryptError) {
        await markUserSecretValidated(db, user.id, 'hetop', false);
        return jsonResponse(
          {
            ok: false,
            code: 'upstream_error',
            latencyMs: 0,
            message: 'Impossible de lire les identifiants HeTOP enregistrés.'
          },
          200
        );
      }
      throw err;
    }
  }

  const basicHeader = encodeBasicAuthUtf8(usernameToTest, passwordToTest);
  try {
    const upstreamRes = await fetch(HETOP_TEST_URL, {
      method: 'GET',
      headers: {
        Authorization: basicHeader,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(UPSTREAM_TEST_TIMEOUT_MS)
    });
    const latencyMs = Math.max(1, Date.now() - startMs);

    if (upstreamRes.ok) {
      if (usingStoredSecret) {
        await markUserSecretValidated(db, user.id, 'hetop', true);
      }
      const data = (await upstreamRes.json().catch(() => null)) as {
        totalResults?: number | string;
      } | null;
      return jsonResponse(
        {
          ok: true,
          latencyMs,
          httpStatus: upstreamRes.status,
          message: `Connexion réussie au serveur CISMeF HeTOP (${data?.totalResults ?? 'Concepts'} indexés).`
        },
        200
      );
    }

    if (usingStoredSecret) {
      await markUserSecretValidated(db, user.id, 'hetop', false);
    }

    if (upstreamRes.status === 401 || upstreamRes.status === 403) {
      return jsonResponse(
        {
          ok: false,
          code: 'invalid_key',
          latencyMs,
          httpStatus: upstreamRes.status,
          message: 'Identifiants HeTOP invalides (Erreur 401 Unauthorized).'
        },
        200
      );
    }

    if (upstreamRes.status === 429) {
      return jsonResponse(
        {
          ok: false,
          code: 'rate_limited',
          latencyMs,
          httpStatus: 429,
          message: 'Limite de requêtes atteinte sur le serveur HeTOP (HTTP 429).'
        },
        200
      );
    }

    return jsonResponse(
      {
        ok: false,
        code: 'upstream_error',
        latencyMs,
        httpStatus: upstreamRes.status,
        message: `Réponse serveur HeTOP : HTTP ${upstreamRes.status}`
      },
      200
    );
  } catch (err: unknown) {
    if (usingStoredSecret) {
      await markUserSecretValidated(db, user.id, 'hetop', false);
    }
    const latencyMs = Math.max(1, Date.now() - startMs);
    const raw = redactSecretFromText(
      err instanceof Error ? err.message : String(err),
      [passwordToTest, basicHeader]
    ).toLowerCase();
    const message =
      raw.includes('timeout') || raw.includes('timed out') || raw.includes('aborted')
        ? 'Le serveur HeTOP a mis trop de temps à répondre (délai dépassé).'
        : 'Impossible de joindre le serveur HeTOP.';
    return jsonResponse(
      {
        ok: false,
        code: 'upstream_error',
        latencyMs,
        message
      },
      200
    );
  }
};
