/**
 * PUT /api/secrets/:provider
 * DELETE /api/secrets/:provider
 *
 * Enregistre (AES-256-GCM + AAD user_id:provider) ou supprime un secret de l'utilisateur courant.
 * Allowlist stricte : `openai` | `hetop` | `ncbi`.
 */

import { jsonResponse } from '../../_shared/auth';
import type { Env, PagesFunctionData } from '../../_shared/types';
import {
  MAX_SECRET_BYTES,
  VaultUnavailableError,
  deleteUserSecret,
  hasControlChars,
  isValidVaultProvider,
  upsertEncryptedUserSecret,
  utf8ByteLength
} from '../../_shared/vault';

function getProviderParam(params: Record<string, string | string[]>): string | undefined {
  const raw = params.provider;
  return Array.isArray(raw) ? raw[0] : raw;
}

export const onRequestPut: PagesFunction<Env, 'provider', PagesFunctionData> = async (context) => {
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

  let body: Record<string, unknown>;
  try {
    const parsed = (await context.request.json()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'invalid_json', message: 'Corps JSON attendu.' }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'JSON invalide.' }, 400);
  }

  let plaintextToEncrypt = '';

  if (provider === 'openai' || provider === 'ncbi') {
    const rawKey =
      typeof body.apiKey === 'string'
        ? body.apiKey
        : typeof body.secret === 'string'
          ? body.secret
          : '';
    const trimmed = rawKey.trim();
    if (!trimmed) {
      return jsonResponse(
        {
          error: 'invalid_secret',
          message: provider === 'ncbi' ? 'Clé API NCBI PubMed vide.' : 'Clé API OpenAI vide.'
        },
        400
      );
    }
    if (hasControlChars(trimmed)) {
      return jsonResponse(
        { error: 'invalid_secret', message: 'La clé API contient des caractères de contrôle interdits.' },
        400
      );
    }
    if (utf8ByteLength(trimmed) > MAX_SECRET_BYTES) {
      return jsonResponse(
        { error: 'invalid_secret', message: 'La clé API dépasse la taille maximale autorisée (512 octets).' },
        400
      );
    }
    plaintextToEncrypt = trimmed;
  } else {
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password.trim() : '';
    if (!username || !password) {
      return jsonResponse(
        { error: 'invalid_secret', message: 'Identifiant et mot de passe HeTOP requis.' },
        400
      );
    }
    if (hasControlChars(username) || hasControlChars(password)) {
      return jsonResponse(
        { error: 'invalid_secret', message: 'Les identifiants HeTOP contiennent des caractères de contrôle interdits.' },
        400
      );
    }
    const serialized = JSON.stringify({ username, password });
    if (utf8ByteLength(serialized) > MAX_SECRET_BYTES) {
      return jsonResponse(
        { error: 'invalid_secret', message: 'Les identifiants HeTOP dépassent la taille maximale autorisée (512 octets).' },
        400
      );
    }
    plaintextToEncrypt = serialized;
  }

  try {
    const saved = await upsertEncryptedUserSecret(db, context.env, {
      userId: user.id,
      provider,
      plaintext: plaintextToEncrypt
    });
    return jsonResponse(
      {
        provider,
        configured: true,
        isValidated: false,
        validatedAt: null,
        hint: saved.hint,
        updatedAt: saved.updatedAt
      },
      200
    );
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return jsonResponse(
        { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
        503
      );
    }
    return jsonResponse(
      { error: 'vault_error', message: 'Impossible d’enregistrer le secret pour le moment.' },
      500
    );
  }
};

export const onRequestDelete: PagesFunction<Env, 'provider', PagesFunctionData> = async (context) => {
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

  await deleteUserSecret(db, user.id, provider);
  return jsonResponse({ provider, configured: false, isValidated: false, validatedAt: null }, 200);
};
