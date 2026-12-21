/**
 * GET /api/secrets
 * Retourne uniquement les métadonnées masquées (configured, hint, updatedAt) des secrets
 * de l'utilisateur authentifié et approuvé. Zéro sortie de valeur déchiffrée.
 */

import { jsonResponse } from '../../_shared/auth';
import type { Env, PagesFunctionData } from '../../_shared/types';
import {
  VaultDecryptError,
  VaultUnavailableError,
  buildProviderSecretHint,
  decryptSecret,
  importVaultMasterKey,
  listUserSecretRows
} from '../../_shared/vault';

interface SecretMetadataDto {
  readonly configured: boolean;
  readonly isValidated: boolean;
  readonly validatedAt: string | null;
  readonly hint: string | null;
  readonly updatedAt: number | null;
}

const EMPTY_METADATA: SecretMetadataDto = {
  configured: false,
  isValidated: false,
  validatedAt: null,
  hint: null,
  updatedAt: null
};

export const onRequestGet: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const user = context.data.user;
  const db = context.env.DB;
  if (!db) {
    return jsonResponse({ error: 'service_unavailable', message: 'Base D1 indisponible.' }, 503);
  }
  if (!user || user.status !== 'approved') {
    return jsonResponse({ error: 'session_invalid', message: 'Authentification requise.' }, 401);
  }

  let masterKey: CryptoKey;
  try {
    masterKey = await importVaultMasterKey(context.env);
  } catch (err: unknown) {
    if (err instanceof VaultUnavailableError) {
      return jsonResponse(
        { error: 'vault_unavailable', message: 'Le coffre-fort de secrets serveur est indisponible.' },
        503
      );
    }
    throw err;
  }

  const rows = await listUserSecretRows(db, user.id);
  let openai: SecretMetadataDto = { ...EMPTY_METADATA };
  let hetop: SecretMetadataDto = { ...EMPTY_METADATA };
  let ncbi: SecretMetadataDto = { ...EMPTY_METADATA };

  for (const row of rows) {
    if (row.provider !== 'openai' && row.provider !== 'hetop' && row.provider !== 'ncbi') {
      continue;
    }
    try {
      const plaintext = await decryptSecret(masterKey, {
        userId: user.id,
        provider: row.provider,
        ciphertextB64: row.ciphertext_b64,
        ivB64: row.iv_b64
      });
      const validatedAt =
        typeof row.validated_at === 'string' && row.validated_at.trim().length > 0
          ? row.validated_at.trim()
          : null;
      const meta: SecretMetadataDto = {
        configured: true,
        isValidated: validatedAt !== null,
        validatedAt,
        hint: buildProviderSecretHint(row.provider, plaintext),
        updatedAt: Number(row.updated_at)
      };
      if (row.provider === 'openai') {
        openai = meta;
      } else if (row.provider === 'hetop') {
        hetop = meta;
      } else {
        ncbi = meta;
      }
    } catch (err: unknown) {
      if (err instanceof VaultDecryptError) {
        // En cas de secret illisible/corrompu, ne jamais exposer de détail cryptographique
        const degraded: SecretMetadataDto = {
          configured: false,
          isValidated: false,
          validatedAt: null,
          hint: null,
          updatedAt: null
        };
        if (row.provider === 'openai') {
          openai = degraded;
        } else if (row.provider === 'hetop') {
          hetop = degraded;
        } else {
          ncbi = degraded;
        }
      }
    }
  }

  return jsonResponse({ openai, hetop, ncbi }, 200);
};
