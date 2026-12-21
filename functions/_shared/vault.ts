/**
 * Coffre-fort cryptographique serveur AES-256-GCM (Web Crypto API) — hors routage Pages.
 *
 * Garanties de sécurité :
 * - Fail-closed : `env.VAULT_MASTER_KEY` doit décoder en exactement 32 octets (256 bits) ;
 *   toute absence ou taille invalide lève `VaultUnavailableError` (-> HTTP 503 `vault_unavailable`).
 * - IV aléatoire frais de 12 octets généré à chaque chiffrement (`crypto.getRandomValues`).
 * - AAD déterministe `meshcraft:vault:v1:${userId}:${provider}` empêchant toute transplantation
 *   d'un chiffré d'un utilisateur ou d'un fournisseur vers un autre.
 * - Zéro sortie de secret : `buildSecretHint` expose au maximum 4 caractères finaux si longueur >= 12,
 *   et `redactSecretFromText` expurge toute fuite potentielle dans les erreurs upstream.
 */

import type { Env } from './types';

export type VaultProvider = 'openai' | 'hetop' | 'ncbi';

export const VAULT_KEY_VERSION = 1;
export const MAX_SECRET_BYTES = 512;
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_MIN_BYTES = 16;
const MASTER_KEY_BYTES = 32;

export interface EncryptedSecretPayload {
  readonly ciphertextB64: string;
  readonly ivB64: string;
  readonly keyVersion: number;
}

export interface UserSecretDbRow {
  readonly user_id: string;
  readonly provider: VaultProvider;
  readonly ciphertext_b64: string;
  readonly iv_b64: string;
  readonly key_version: number;
  readonly updated_at: number;
  readonly validated_at?: string | null;
}

export interface HetopSecretValue {
  readonly username: string;
  readonly password: string;
}

export class VaultUnavailableError extends Error {
  constructor(message = 'Coffre-fort de secrets indisponible (VAULT_MASTER_KEY absente ou invalide).') {
    super(message);
    this.name = 'VaultUnavailableError';
  }
}

export class VaultDecryptError extends Error {
  constructor(message = 'Impossible de déchiffrer le secret stocké.') {
    super(message);
    this.name = 'VaultDecryptError';
  }
}

export function isValidVaultProvider(value: string | undefined): value is VaultProvider {
  return value === 'openai' || value === 'hetop' || value === 'ncbi';
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeBase64Strict(raw: string): Uint8Array | null {
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;
  try {
    const padLen = (4 - (cleaned.length % 4)) % 4;
    const binary = atob(cleaned + '='.repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function buildVaultAad(userId: string, provider: VaultProvider): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(`meshcraft:vault:v1:${userId}:${provider}`);
  const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  out.set(encoded);
  return out;
}

function toArrayBufferCopy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

export async function importVaultMasterKey(
  env?: Pick<Env, 'VAULT_MASTER_KEY'>
): Promise<CryptoKey> {
  const raw = env?.VAULT_MASTER_KEY?.trim();
  if (!raw) {
    throw new VaultUnavailableError();
  }
  const keyBytes = decodeBase64Strict(raw);
  if (!keyBytes || keyBytes.byteLength !== MASTER_KEY_BYTES) {
    throw new VaultUnavailableError();
  }
  try {
    return await crypto.subtle.importKey(
      'raw',
      toArrayBufferCopy(keyBytes),
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  } catch {
    throw new VaultUnavailableError();
  }
}

export async function encryptSecret(
  masterKey: CryptoKey,
  params: {
    readonly userId: string;
    readonly provider: VaultProvider;
    readonly plaintext: string;
  }
): Promise<EncryptedSecretPayload> {
  const iv = new Uint8Array(new ArrayBuffer(AES_GCM_IV_BYTES));
  crypto.getRandomValues(iv);
  const additionalData = buildVaultAad(params.userId, params.provider);
  const plaintextBytes = toArrayBufferCopy(new TextEncoder().encode(params.plaintext));

  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData },
    masterKey,
    plaintextBytes
  );

  return {
    ciphertextB64: bytesToBase64(new Uint8Array(encryptedBuffer)),
    ivB64: bytesToBase64(iv),
    keyVersion: VAULT_KEY_VERSION
  };
}

export async function decryptSecret(
  masterKey: CryptoKey,
  params: {
    readonly userId: string;
    readonly provider: VaultProvider;
    readonly ciphertextB64: string;
    readonly ivB64: string;
  }
): Promise<string> {
  const iv = decodeBase64Strict(params.ivB64);
  const ciphertext = decodeBase64Strict(params.ciphertextB64);
  if (
    !iv ||
    iv.byteLength !== AES_GCM_IV_BYTES ||
    !ciphertext ||
    ciphertext.byteLength < AES_GCM_TAG_MIN_BYTES
  ) {
    throw new VaultDecryptError();
  }
  const additionalData = buildVaultAad(params.userId, params.provider);
  try {
    const decryptedBuffer = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBufferCopy(iv),
        additionalData
      },
      masterKey,
      toArrayBufferCopy(ciphertext)
    );
    return new TextDecoder().decode(decryptedBuffer);
  } catch {
    throw new VaultDecryptError();
  }
}

/**
 * Retourne un indice masqué non sensible : au maximum les 4 derniers caractères si longueur >= 12,
 * sinon simplement `••••`.
 */
export function buildSecretHint(secret: string): string {
  const trimmed = (secret || '').trim();
  if (trimmed.length >= 12) {
    return `••••${trimmed.slice(-4)}`;
  }
  return '••••';
}

export function parseHetopSecretPayload(plaintext: string): HetopSecretValue | null {
  try {
    const parsed = JSON.parse(plaintext) as Partial<HetopSecretValue> | null;
    if (
      parsed &&
      typeof parsed.username === 'string' &&
      typeof parsed.password === 'string' &&
      parsed.username.trim().length > 0 &&
      parsed.password.trim().length > 0
    ) {
      return {
        username: parsed.username.trim(),
        password: parsed.password.trim()
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function buildProviderSecretHint(provider: VaultProvider, plaintext: string): string {
  if (provider === 'hetop') {
    const parsed = parseHetopSecretPayload(plaintext);
    // Ne jamais utiliser le mot de passe pour construire l'indice
    return parsed ? buildSecretHint(parsed.username) : '••••';
  }
  return buildSecretHint(plaintext);
}

/**
 * Encode des identifiants Basic Auth en UTF-8 avant conversion Base64 (côté serveur uniquement).
 */
export function encodeBasicAuthUtf8(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  return `Basic ${bytesToBase64(bytes)}`;
}

/**
 * Assainit tout texte d'erreur pour garantir qu'aucun secret en clair ou motif d'authentification
 * ne puisse jamais être renvoyé au navigateur.
 */
export function redactSecretFromText(
  rawText: string,
  knownSecrets?: readonly (string | null | undefined)[]
): string {
  if (!rawText) return '';
  let sanitized = rawText;

  if (knownSecrets && knownSecrets.length > 0) {
    for (const candidate of knownSecrets) {
      const value = typeof candidate === 'string' ? candidate.trim() : '';
      if (value.length >= 4) {
        sanitized = sanitized.split(value).join('[REDACTED]');
      }
    }
  }

  return sanitized
    .replace(/\bsk-[0-9A-Za-z_-]{6,}\b/gi, '[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
    .replace(/([?&](?:api_)?key=)[^&\s"'`]+/gi, '$1[REDACTED]');
}

export async function listUserSecretRows(
  db: D1Database,
  userId: string
): Promise<readonly UserSecretDbRow[]> {
  const result = await db
    .prepare(
      `SELECT user_id, provider, ciphertext_b64, iv_b64, key_version, updated_at, validated_at
         FROM user_secrets
        WHERE user_id = ?1`
    )
    .bind(userId)
    .all<UserSecretDbRow>();
  return result.results ?? [];
}

export async function loadDecryptedUserSecret(
  db: D1Database,
  env: Pick<Env, 'VAULT_MASTER_KEY'>,
  userId: string,
  provider: VaultProvider
): Promise<{ readonly plaintext: string; readonly updatedAt: number; readonly keyVersion: number } | null> {
  const masterKey = await importVaultMasterKey(env);
  const row = await db
    .prepare(
      `SELECT user_id, provider, ciphertext_b64, iv_b64, key_version, updated_at
         FROM user_secrets
        WHERE user_id = ?1 AND provider = ?2
        LIMIT 1`
    )
    .bind(userId, provider)
    .first<UserSecretDbRow>();

  if (!row) {
    return null;
  }

  const plaintext = await decryptSecret(masterKey, {
    userId,
    provider,
    ciphertextB64: row.ciphertext_b64,
    ivB64: row.iv_b64
  });

  return {
    plaintext,
    updatedAt: Number(row.updated_at),
    keyVersion: Number(row.key_version)
  };
}

export async function upsertEncryptedUserSecret(
  db: D1Database,
  env: Pick<Env, 'VAULT_MASTER_KEY'>,
  params: {
    readonly userId: string;
    readonly provider: VaultProvider;
    readonly plaintext: string;
  }
): Promise<{ readonly hint: string; readonly updatedAt: number; readonly keyVersion: number }> {
  const masterKey = await importVaultMasterKey(env);
  const encrypted = await encryptSecret(masterKey, params);
  const updatedAt = Date.now();

  await db
    .prepare(
      `INSERT INTO user_secrets (user_id, provider, ciphertext_b64, iv_b64, key_version, updated_at, validated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)
       ON CONFLICT(user_id, provider) DO UPDATE SET
         ciphertext_b64 = excluded.ciphertext_b64,
         iv_b64 = excluded.iv_b64,
         key_version = excluded.key_version,
         updated_at = excluded.updated_at,
         validated_at = NULL`
    )
    .bind(
      params.userId,
      params.provider,
      encrypted.ciphertextB64,
      encrypted.ivB64,
      encrypted.keyVersion,
      updatedAt
    )
    .run();

  return {
    hint: buildProviderSecretHint(params.provider, params.plaintext),
    updatedAt,
    keyVersion: encrypted.keyVersion
  };
}

export async function markUserSecretValidated(
  db: D1Database,
  userId: string,
  provider: VaultProvider,
  isValid: boolean
): Promise<void> {
  if (isValid) {
    await db
      .prepare(
        `UPDATE user_secrets
            SET validated_at = CURRENT_TIMESTAMP
          WHERE user_id = ?1 AND provider = ?2`
      )
      .bind(userId, provider)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE user_secrets
            SET validated_at = NULL
          WHERE user_id = ?1 AND provider = ?2`
      )
      .bind(userId, provider)
      .run();
  }
}

export async function deleteUserSecret(
  db: D1Database,
  userId: string,
  provider: VaultProvider
): Promise<void> {
  await db
    .prepare(`DELETE FROM user_secrets WHERE user_id = ?1 AND provider = ?2`)
    .bind(userId, provider)
    .run();
}
