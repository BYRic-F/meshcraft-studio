import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest as middlewareOnRequest } from '../../functions/api/_middleware';
import { onRequestGet as secretsGet } from '../../functions/api/secrets/index';
import {
  onRequestPut as secretPut,
  onRequestDelete as secretDelete
} from '../../functions/api/secrets/[provider]';
import { onRequestPost as secretTestPost } from '../../functions/api/secrets/[provider]/test';
import { onRequestPost as aiChatPost } from '../../functions/api/ai/chat';
import { onRequest as hetopProxyOnRequest } from '../../functions/api/hetop/[[path]]';
import { onRequest as ncbiProxyOnRequest } from '../../functions/api/ncbi/[[path]]';
import {
  VaultDecryptError,
  VaultUnavailableError,
  buildSecretHint,
  bytesToBase64,
  decodeBase64Strict,
  decryptSecret,
  encryptSecret,
  importVaultMasterKey,
  redactSecretFromText
} from '../../functions/_shared/vault';
import { sha256Hex } from '../../functions/_shared/auth';
import type { Env, PagesFunctionData, UserDbRow } from '../../functions/_shared/types';
import {
  callOpenAiStructured,
  testOpenAiConnection,
  DEFAULT_FAST_MODEL
} from '../../src/services/openAiClient';
import {
  areAllRequiredSecretsValidated,
  buildMaskedSecretPlaceholder,
  purgeLegacyClientSecrets,
  resetCachedSecretsStatus,
  runInitialSetupValidation,
  setCachedSecretsStatus,
  type SecretProvider
} from '../../src/services/secretsService';
import {
  resetHetopCircuitBreaker,
  searchHetopMesh,
  testHetopConnection
} from '../../src/services/hetopService';
import {
  getNcbiApiKey,
  setNcbiApiKey,
  testNcbiConnection,
  queryPubMedLive
} from '../../src/services/pubmedApi';

// Clé maître de test 32 octets exacts (256 bits)
const TEST_MASTER_KEY_BYTES = new Uint8Array(32).map((_, idx) => (idx * 7 + 11) % 256);
const TEST_MASTER_KEY_B64 = bytesToBase64(TEST_MASTER_KEY_BYTES);

interface MockSecretRow {
  user_id: string;
  provider: 'openai' | 'hetop' | 'ncbi';
  ciphertext_b64: string;
  iv_b64: string;
  key_version: number;
  updated_at: number;
  validated_at: string | null;
}

interface MockD1State {
  users: Map<string, UserDbRow>;
  sessions: Map<string, { id_hash: string; user_id: string; expires_at: number }>;
  secrets: Map<string, MockSecretRow>;
}

function createVaultMockD1(): { db: D1Database; state: MockD1State } {
  const state: MockD1State = {
    users: new Map(),
    sessions: new Map(),
    secrets: new Map()
  };

  const db = {
    prepare(sql: string) {
      let bound: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args;
          return stmt;
        },
        async first<T = unknown>(): Promise<T | null> {
          if (/FROM\s+sessions\s+s\s+INNER\s+JOIN\s+users/i.test(sql)) {
            const [idHash, nowMs] = bound as [string, number];
            const sess = state.sessions.get(idHash);
            if (!sess || sess.expires_at <= nowMs) return null;
            const user = state.users.get(sess.user_id);
            return (user ?? null) as T | null;
          }
          if (/FROM\s+user_secrets\s+WHERE\s+user_id\s*=\s*\?1\s+AND\s+provider\s*=\s*\?2/i.test(sql)) {
            const [userId, provider] = bound as [string, string];
            return (state.secrets.get(`${userId}::${provider}`) ?? null) as T | null;
          }
          throw new Error(`Unsupported first SQL in mock: ${sql}`);
        },
        async all<T = unknown>(): Promise<D1Result<T>> {
          if (/FROM\s+user_secrets\s+WHERE\s+user_id\s*=\s*\?1/i.test(sql)) {
            const [userId] = bound as [string];
            const rows = Array.from(state.secrets.values()).filter((r) => r.user_id === userId);
            return { results: rows as unknown as T[], success: true, meta: {} } as D1Result<T>;
          }
          throw new Error(`Unsupported all SQL in mock: ${sql}`);
        },
        async run(): Promise<D1Result> {
          if (/INSERT\s+OR\s+REPLACE/i.test(sql)) {
            throw new Error('Forbidden INSERT OR REPLACE on user_secrets');
          }
          if (/INSERT\s+INTO\s+user_secrets/i.test(sql)) {
            const [userId, provider, ciphertext_b64, iv_b64, key_version, updated_at] = bound as [
              string,
              'openai' | 'hetop' | 'ncbi',
              string,
              string,
              number,
              number
            ];
            state.secrets.set(`${userId}::${provider}`, {
              user_id: userId,
              provider,
              ciphertext_b64,
              iv_b64,
              key_version,
              updated_at,
              validated_at: null
            });
            return { success: true, meta: { changes: 1 } } as D1Result;
          }
          if (/UPDATE\s+user_secrets\s+SET\s+validated_at\s*=\s*CURRENT_TIMESTAMP/i.test(sql)) {
            const [userId, provider] = bound as [string, string];
            const existing = state.secrets.get(`${userId}::${provider}`);
            if (existing) {
              existing.validated_at = new Date().toISOString();
              return { success: true, meta: { changes: 1 } } as D1Result;
            }
            return { success: true, meta: { changes: 0 } } as D1Result;
          }
          if (/UPDATE\s+user_secrets\s+SET\s+validated_at\s*=\s*NULL/i.test(sql)) {
            const [userId, provider] = bound as [string, string];
            const existing = state.secrets.get(`${userId}::${provider}`);
            if (existing) {
              existing.validated_at = null;
              return { success: true, meta: { changes: 1 } } as D1Result;
            }
            return { success: true, meta: { changes: 0 } } as D1Result;
          }
          if (/DELETE\s+FROM\s+user_secrets\s+WHERE\s+user_id\s*=\s*\?1\s+AND\s+provider\s*=\s*\?2/i.test(sql)) {
            const [userId, provider] = bound as [string, string];
            const existed = state.secrets.delete(`${userId}::${provider}`);
            return { success: true, meta: { changes: existed ? 1 : 0 } } as D1Result;
          }
          throw new Error(`Unsupported run SQL in mock: ${sql}`);
        }
      };
      return stmt;
    }
  } as unknown as D1Database;

  return { db, state };
}

async function seedApprovedUser(state: MockD1State, id: string, email: string): Promise<string> {
  const now = Date.now();
  state.users.set(id, {
    id,
    email,
    display_name: id,
    role: 'user',
    status: 'approved',
    approved_by: null,
    approved_at: now,
    revoked_by: null,
    revoked_at: null,
    status_note: null,
    locale: 'fr',
    fast_model: null,
    reasoning_model: null,
    created_at: now,
    updated_at: now
  });
  const rawToken = `tok_${id}_${'x'.repeat(24)}`;
  const idHash = await sha256Hex(rawToken);
  state.sessions.set(idHash, { id_hash: idHash, user_id: id, expires_at: now + 3_600_000 });
  return rawToken;
}

async function dispatchVaultRequest(
  db: D1Database,
  request: Request,
  vaultMasterKey: string | null = TEST_MASTER_KEY_B64
): Promise<Response> {
  const env: Env = {
    DB: db,
    APP_ORIGIN: 'https://meshcraft.pages.dev',
    ALLOWED_ORIGIN: 'https://meshcraft.pages.dev',
    ...(vaultMasterKey !== null ? { VAULT_MASTER_KEY: vaultMasterKey } : {})
  };
  const data: PagesFunctionData = {};
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  const next = async (): Promise<Response> => {
    if (url.pathname === '/api/secrets' && method === 'GET') {
      return secretsGet({ request, env, params: {}, data } as unknown as Parameters<typeof secretsGet>[0]);
    }
    const secretProviderMatch = url.pathname.match(/^\/api\/secrets\/([^/]+)$/);
    if (secretProviderMatch) {
      const provider = decodeURIComponent(secretProviderMatch[1]);
      if (method === 'PUT') {
        return secretPut({
          request,
          env,
          params: { provider },
          data
        } as unknown as Parameters<typeof secretPut>[0]);
      }
      if (method === 'DELETE') {
        return secretDelete({
          request,
          env,
          params: { provider },
          data
        } as unknown as Parameters<typeof secretDelete>[0]);
      }
    }
    const secretTestMatch = url.pathname.match(/^\/api\/secrets\/([^/]+)\/test$/);
    if (secretTestMatch && method === 'POST') {
      const provider = decodeURIComponent(secretTestMatch[1]);
      return secretTestPost({
        request,
        env,
        params: { provider },
        data
      } as unknown as Parameters<typeof secretTestPost>[0]);
    }
    if (url.pathname === '/api/ai/chat' && method === 'POST') {
      return aiChatPost({ request, env, params: {}, data } as unknown as Parameters<typeof aiChatPost>[0]);
    }
    if (url.pathname.startsWith('/api/hetop/')) {
      const subPath = url.pathname.slice('/api/hetop/'.length);
      return hetopProxyOnRequest({
        request,
        env,
        params: { path: subPath.split('/') },
        data
      });
    }
    if (url.pathname.startsWith('/api/ncbi/')) {
      const subPath = url.pathname.slice('/api/ncbi/'.length);
      return ncbiProxyOnRequest({
        request,
        env,
        params: { path: subPath.split('/') },
        data
      } as unknown as Parameters<typeof ncbiProxyOnRequest>[0]);
    }
    return new Response('Not Found', { status: 404 });
  };

  return middlewareOnRequest({
    request,
    env,
    params: {},
    data,
    next
  } as unknown as Parameters<typeof middlewareOnRequest>[0]);
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

describe('Lot 3 — Coffre AES-256-GCM, Routes /api/secrets/*, Proxy /api/ai/chat & Zéro-Egress', () => {
  afterEach(() => {
    resetCachedSecretsStatus();
    resetHetopCircuitBreaker();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('1. Cryptographie AES-256-GCM (IV frais, AAD strict, intégrité & fail-closed)', () => {
    it('round-trip fidèle, IV/ciphertext uniques à chaque chiffrement, et indices masqués <= 4 chars', async () => {
      const key = await importVaultMasterKey({ VAULT_MASTER_KEY: TEST_MASTER_KEY_B64 });
      const plaintext = 'sk-proj-RealClinicalSecretKey-9876543210-ABCD';

      const enc1 = await encryptSecret(key, { userId: 'user-a', provider: 'openai', plaintext });
      const enc2 = await encryptSecret(key, { userId: 'user-a', provider: 'openai', plaintext });

      expect(enc1.keyVersion).toBe(1);
      expect(enc1.ivB64).not.toBe(enc2.ivB64);
      expect(enc1.ciphertextB64).not.toBe(enc2.ciphertextB64);
      expect(decodeBase64Strict(enc1.ivB64)?.byteLength).toBe(12);

      const dec1 = await decryptSecret(key, {
        userId: 'user-a',
        provider: 'openai',
        ciphertextB64: enc1.ciphertextB64,
        ivB64: enc1.ivB64
      });
      const dec2 = await decryptSecret(key, {
        userId: 'user-a',
        provider: 'openai',
        ciphertextB64: enc2.ciphertextB64,
        ivB64: enc2.ivB64
      });
      expect(dec1).toBe(plaintext);
      expect(dec2).toBe(plaintext);

      expect(buildSecretHint(plaintext)).toBe('••••ABCD');
      expect(buildSecretHint('short-key')).toBe('••••');
    });

    it('rejette toute transplantation AAD (userA -> userB ou openai -> hetop) et toute altération d octet', async () => {
      const key = await importVaultMasterKey({ VAULT_MASTER_KEY: TEST_MASTER_KEY_B64 });
      const enc = await encryptSecret(key, {
        userId: 'user-a',
        provider: 'openai',
        plaintext: 'sk-proj-BoundToUserAOnly-123456'
      });

      // Autre utilisateur
      await expect(
        decryptSecret(key, {
          userId: 'user-b',
          provider: 'openai',
          ciphertextB64: enc.ciphertextB64,
          ivB64: enc.ivB64
        })
      ).rejects.toBeInstanceOf(VaultDecryptError);

      // Autre fournisseur
      await expect(
        decryptSecret(key, {
          userId: 'user-a',
          provider: 'hetop',
          ciphertextB64: enc.ciphertextB64,
          ivB64: enc.ivB64
        })
      ).rejects.toBeInstanceOf(VaultDecryptError);

      // Altération d'un octet du ciphertext
      const ctBytes = decodeBase64Strict(enc.ciphertextB64)!;
      ctBytes[0] ^= 0xff;
      await expect(
        decryptSecret(key, {
          userId: 'user-a',
          provider: 'openai',
          ciphertextB64: bytesToBase64(ctBytes),
          ivB64: enc.ivB64
        })
      ).rejects.toBeInstanceOf(VaultDecryptError);

      // Altération d'un octet de l'IV
      const ivBytes = decodeBase64Strict(enc.ivB64)!;
      ivBytes[3] ^= 0x01;
      await expect(
        decryptSecret(key, {
          userId: 'user-a',
          provider: 'openai',
          ciphertextB64: enc.ciphertextB64,
          ivB64: bytesToBase64(ivBytes)
        })
      ).rejects.toBeInstanceOf(VaultDecryptError);
    });

    it('fail-closed 503 vault_unavailable si VAULT_MASTER_KEY est absente ou de mauvaise longueur', async () => {
      await expect(importVaultMasterKey({})).rejects.toBeInstanceOf(VaultUnavailableError);
      await expect(
        importVaultMasterKey({ VAULT_MASTER_KEY: bytesToBase64(new Uint8Array(16)) })
      ).rejects.toBeInstanceOf(VaultUnavailableError);
      await expect(
        importVaultMasterKey({ VAULT_MASTER_KEY: 'not-valid-base64!!!' })
      ).rejects.toBeInstanceOf(VaultUnavailableError);

      const { db, state } = createVaultMockD1();
      const token = await seedApprovedUser(state, 'user-fc', 'fc@chu.fr');

      const getRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${token}` }
        }),
        null
      );
      expect(getRes.status).toBe(503);
      expect(((await getRes.json()) as { error: string }).error).toBe('vault_unavailable');

      const putRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: 'sk-proj-TestFailClosed-123456' })
        }),
        bytesToBase64(new Uint8Array(16))
      );
      expect(putRes.status).toBe(503);
      expect(((await putRes.json()) as { error: string }).error).toBe('vault_unavailable');
    });
  });

  describe('2. Routes /api/secrets/* — zéro egress, isolation inter-utilisateurs & validation', () => {
    it('enregistre sans jamais réexposer le secret en clair, isole userA et userB, et valide strictement', async () => {
      const { db, state } = createVaultMockD1();
      const tokenA = await seedApprovedUser(state, 'user-a', 'a@chu.fr');
      const tokenB = await seedApprovedUser(state, 'user-b', 'b@chu.fr');
      const secretA = 'sk-proj-SuperSecretKeyUserA-Z9Y8';

      // Validation : provider inconnu -> 400
      const badProviderRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/anthropic', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: 'sk-ant-1234567890' })
        })
      );
      expect(badProviderRes.status).toBe(400);

      // Validation : clé vide -> 400
      const emptyKeyRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: '   ' })
        })
      );
      expect(emptyKeyRes.status).toBe(400);

      // Validation : clé > 512 octets -> 400
      const oversizedRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: 'sk-' + 'a'.repeat(520) })
        })
      );
      expect(oversizedRes.status).toBe(400);

      // Validation : caractère de contrôle -> 400
      const ctrlRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: 'sk-proj-bad\nheader' })
        })
      );
      expect(ctrlRes.status).toBe(400);

      // PUT valide par userA
      const putRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: `  ${secretA}  ` })
        })
      );
      expect(putRes.status).toBe(200);
      const putText = await putRes.text();
      expect(putText).not.toContain(secretA);
      expect(putText).not.toContain('SuperSecretKey');
      const putJson = JSON.parse(putText) as { configured: boolean; hint: string; updatedAt: number };
      expect(putJson.configured).toBe(true);
      expect(putJson.hint).toBe('••••Z9Y8');
      expect(typeof putJson.updatedAt).toBe('number');

      // Vérifie que la base D1 ne contient que du chiffré (aucun plaintext)
      const storedRow = state.secrets.get('user-a::openai');
      expect(storedRow).toBeDefined();
      expect(storedRow?.ciphertext_b64).not.toContain(secretA);

      // GET /api/secrets pour userA : zéro fuite dans corps ou headers
      const getARes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(getARes.status).toBe(200);
      const getAText = await getARes.text();
      expect(getAText).not.toContain(secretA);
      expect(JSON.stringify(Array.from(getARes.headers.entries()))).not.toContain(secretA);
      const getAJson = JSON.parse(getAText) as {
        openai: { configured: boolean; hint: string | null };
        hetop: { configured: boolean; hint: string | null };
      };
      expect(getAJson.openai.configured).toBe(true);
      expect(getAJson.openai.hint).toBe('••••Z9Y8');
      expect(getAJson.hetop.configured).toBe(false);

      // Isolation : userB voit configured: false
      const getBRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenB}` }
        })
      );
      expect(getBRes.status).toBe(200);
      const getBJson = (await getBRes.json()) as { openai: { configured: boolean } };
      expect(getBJson.openai.configured).toBe(false);

      // DELETE de userB n'efface pas la clé de userA
      const delBRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'DELETE',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenB}`
          }
        })
      );
      expect(delBRes.status).toBe(200);
      expect(state.secrets.has('user-a::openai')).toBe(true);
    });
  });

  describe('3. Proxy /api/ai/chat, /api/secrets/:provider/test & injection serveur HeTOP', () => {
    it('déchiffre la clé userA, valide le modèle contre models.json, bloque sans clé (422) et masque toute fuite upstream', async () => {
      const { db, state } = createVaultMockD1();
      const tokenA = await seedApprovedUser(state, 'user-ai', 'ai@chu.fr');
      const secretKey = 'sk-proj-ProxyLiveKey-77889900';

      const upstreamSpy = vi.fn();
      vi.stubGlobal('fetch', upstreamSpy);

      // 1. Sans clé enregistrée -> 422 openai_key_not_configured (0 appel upstream)
      const noKeyRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: DEFAULT_FAST_MODEL,
            messages: [{ role: 'user', content: 'Hello' }]
          })
        })
      );
      expect(noKeyRes.status).toBe(422);
      expect(((await noKeyRes.json()) as { error: string }).error).toBe('openai_key_not_configured');
      expect(upstreamSpy).not.toHaveBeenCalled();

      // Enregistrement de la clé OpenAI pour userA
      await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: secretKey })
        })
      );

      // 2. Modèle non autorisé -> 400 invalid_model (0 appel upstream)
      const badModelRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: 'gpt-99-unauthorized',
            messages: [{ role: 'user', content: 'Hello' }]
          })
        })
      );
      expect(badModelRes.status).toBe(400);
      expect(((await badModelRes.json()) as { error: string }).error).toBe('invalid_model');
      expect(upstreamSpy).not.toHaveBeenCalled();

      // 3. Appel valide -> déchiffre et appelle https://api.openai.com/v1/chat/completions avec Authorization
      upstreamSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe('https://api.openai.com/v1/chat/completions');
        const hdrs = new Headers(init?.headers);
        expect(hdrs.get('Authorization')).toBe(`Bearer ${secretKey}`);
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"ok":true}' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const okChatRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: DEFAULT_FAST_MODEL,
            messages: [{ role: 'user', content: 'Extract PICO' }]
          })
        })
      );
      expect(okChatRes.status).toBe(200);
      const okChatJson = (await okChatRes.json()) as { choices: Array<{ message: { content: string } }> };
      expect(okChatJson.choices[0].message.content).toBe('{"ok":true}');

      // 4. Erreur upstream contenant accidentellement la clé en clair -> masquée avant renvoi
      upstreamSpy.mockImplementationOnce(async () => {
        return new Response(
          JSON.stringify({
            error: {
              code: 'invalid_api_key',
              message: `Incorrect API key provided: ${secretKey}. Contact support.`
            }
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const leakErrRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: DEFAULT_FAST_MODEL,
            messages: [{ role: 'user', content: 'Probe' }]
          })
        })
      );
      expect(leakErrRes.status).toBe(401);
      const leakErrText = await leakErrRes.text();
      expect(leakErrText).not.toContain(secretKey);
      expect(leakErrText).toContain('[REDACTED]');

      // 5. POST /api/secrets/openai/test sur la clé sauvegardée sans jamais la révéler
      upstreamSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe('https://api.openai.com/v1/models');
        const hdrs = new Headers(init?.headers);
        expect(hdrs.get('Authorization')).toBe(`Bearer ${secretKey}`);
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      });

      const testSavedRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai/test', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`
          }
        })
      );
      expect(testSavedRes.status).toBe(200);
      const testSavedText = await testSavedRes.text();
      expect(testSavedText).not.toContain(secretKey);
      expect((JSON.parse(testSavedText) as { ok: boolean }).ok).toBe(true);

      // Vérifie également redactSecretFromText directement
      expect(redactSecretFromText(`Error with ${secretKey} and Bearer tok12345678`, [secretKey])).not.toContain(
        secretKey
      );
    });

    it('injecte les identifiants HeTOP déchiffrés côté serveur sur /api/hetop/* (et renvoie 422 si non configuré)', async () => {
      const { db, state } = createVaultMockD1();
      const tokenA = await seedApprovedUser(state, 'user-hetop', 'hetop@chu.fr');

      const upstreamSpy = vi.fn();
      vi.stubGlobal('fetch', upstreamSpy);

      // 1. Sans secret HeTOP en base -> 422 hetop_key_not_configured même si le client forge un header Authorization
      const missingRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*', {
          method: 'GET',
          headers: {
            Cookie: `__Host-mc_session=${tokenA}`,
            Authorization: 'Basic ZmFrZTpmYWtl'
          }
        })
      );
      expect(missingRes.status).toBe(422);
      expect(((await missingRes.json()) as { error: string }).error).toBe('hetop_key_not_configured');
      expect(upstreamSpy).not.toHaveBeenCalled();

      // 2. Enregistrement HeTOP via PUT /api/secrets/hetop
      const putHetop = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/hetop', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ username: 'medecin@chu-rouen.fr', password: 'SecretHetopPassword!' })
        })
      );
      expect(putHetop.status).toBe(200);
      const putHetopText = await putHetop.text();
      expect(putHetopText).not.toContain('SecretHetopPassword!');

      // 3. Requête /api/hetop/* sans aucun header Authorization côté client -> Basic Auth injecté côté serveur
      upstreamSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe(
          'https://www.hetop.eu/CISMeFhetopservice/REST/searchConcepts/asthme/fr/*?nb=5'
        );
        const hdrs = new Headers(init?.headers);
        const auth = hdrs.get('Authorization') || '';
        expect(auth.startsWith('Basic ')).toBe(true);
        const decoded = new TextDecoder().decode(
          Uint8Array.from(atob(auth.slice(6)), (c) => c.charCodeAt(0))
        );
        expect(decoded).toBe('medecin@chu-rouen.fr:SecretHetopPassword!');
        return new Response(JSON.stringify({ totalResults: 1, concepts: [] }), { status: 200 });
      });

      const okHetop = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*?nb=5', {
          method: 'GET',
          headers: {
            Cookie: `__Host-mc_session=${tokenA}`
          }
        })
      );
      expect(okHetop.status).toBe(200);
      expect(upstreamSpy).toHaveBeenCalledTimes(1);
    });

    it('gère /api/secrets/ncbi (PUT/GET/DELETE/POST test) sans egress et relaie /api/ncbi/* avec anti-SSRF, injection api_key serveur, 422 et redaction', async () => {
      const { db, state } = createVaultMockD1();
      const tokenA = await seedApprovedUser(state, 'user-ncbi-a', 'ncbi-a@chu.fr');
      const tokenB = await seedApprovedUser(state, 'user-ncbi-b', 'ncbi-b@chu.fr');
      const ncbiSecret = 'ncbi_secret_key_9988776655_XY9Z';

      const upstreamSpy = vi.fn();
      vi.stubGlobal('fetch', upstreamSpy);

      // 1. Chemin hors allowlist / traversal -> 400 (0 appel upstream)
      const badEndpointRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/admin.fcgi?db=pubmed', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(badEndpointRes.status).toBe(400);

      const traversalRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi/extra', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(traversalRes.status).toBe(400);
      expect(upstreamSpy).not.toHaveBeenCalled();

      // 2. Sans clé NCBI configurée -> 422 ncbi_key_not_configured (0 appel upstream)
      const missingRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi?db=pubmed&term=asthma&api_key=client_spoof', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(missingRes.status).toBe(422);
      expect(((await missingRes.json()) as { error: string }).error).toBe('ncbi_key_not_configured');
      expect(upstreamSpy).not.toHaveBeenCalled();

      // 3. PUT /api/secrets/ncbi par userA -> zéro egress + isolation userB
      const putNcbiRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/ncbi', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: `  ${ncbiSecret}  ` })
        })
      );
      expect(putNcbiRes.status).toBe(200);
      const putText = await putNcbiRes.text();
      expect(putText).not.toContain(ncbiSecret);
      expect((JSON.parse(putText) as { hint: string; configured: boolean }).hint).toBe('••••XY9Z');

      const getARes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      const getAText = await getARes.text();
      expect(getAText).not.toContain(ncbiSecret);
      const getAJson = JSON.parse(getAText) as { ncbi: { configured: boolean; hint: string } };
      expect(getAJson.ncbi.configured).toBe(true);
      expect(getAJson.ncbi.hint).toBe('••••XY9Z');

      const getBRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenB}` }
        })
      );
      const getBJson = (await getBRes.json()) as { ncbi: { configured: boolean } };
      expect(getBJson.ncbi.configured).toBe(false);

      // 4. POST /api/secrets/ncbi/test utilise la clé stockée sans la révéler
      upstreamSpy.mockImplementationOnce(async (input: RequestInfo | URL) => {
        const url = String(input);
        expect(url).toBe(
          `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/einfo.fcgi?retmode=json&api_key=${encodeURIComponent(ncbiSecret)}`
        );
        return new Response(JSON.stringify({ einforesult: { dblist: ['pubmed'] } }), { status: 200 });
      });

      const testNcbiRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/ncbi/test', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`
          }
        })
      );
      expect(testNcbiRes.status).toBe(200);
      const testNcbiText = await testNcbiRes.text();
      expect(testNcbiText).not.toContain(ncbiSecret);
      expect((JSON.parse(testNcbiText) as { ok: boolean }).ok).toBe(true);

      // 5. Relais /api/ncbi/esearch.fcgi : strippe api_key client et injecte api_key serveur
      upstreamSpy.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        expect(url).toBe('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi');
        expect(init?.method).toBe('POST');
        const bodyParams = new URLSearchParams(String(init?.body ?? ''));
        expect(bodyParams.get('db')).toBe('pubmed');
        expect(bodyParams.get('api_key')).toBe(ncbiSecret);
        return new Response(JSON.stringify({ esearchresult: { count: '42', idlist: ['123'] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      });

      const postNcbiRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: 'db=pubmed&term=asthma&retmode=json&api_key=spoofed_by_browser'
        })
      );
      expect(postNcbiRes.status).toBe(200);
      expect(postNcbiRes.headers.get('Cache-Control')).toBe('no-store');
      const postJson = (await postNcbiRes.json()) as { esearchresult: { count: string } };
      expect(postJson.esearchresult.count).toBe('42');

      // 6. Erreur upstream contenant api_key -> masquée par redactSecretFromText
      upstreamSpy.mockImplementationOnce(async () => {
        return new Response(
          `Upstream error on https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?api_key=${ncbiSecret}`,
          { status: 500, headers: { 'Content-Type': 'text/plain' } }
        );
      });

      const errNcbiRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi?db=pubmed&term=asthma', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(errNcbiRes.status).toBe(500);
      const errNcbiText = await errNcbiRes.text();
      expect(errNcbiText).not.toContain(ncbiSecret);
      expect(errNcbiText).toContain('[REDACTED]');

      // 7. DELETE par userB n'affecte pas userA, DELETE par userA supprime proprement
      await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/ncbi', {
          method: 'DELETE',
          headers: { Origin: 'https://meshcraft.pages.dev', Cookie: `__Host-mc_session=${tokenB}` }
        })
      );
      expect(state.secrets.has('user-ncbi-a::ncbi')).toBe(true);

      const delARes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/ncbi', {
          method: 'DELETE',
          headers: { Origin: 'https://meshcraft.pages.dev', Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(delARes.status).toBe(200);
      expect(state.secrets.has('user-ncbi-a::ncbi')).toBe(false);
    });
  });

  describe('4. Nettoyage client & zéro header Authorization / appel direct api.openai.com côté navigateur', () => {
    it('purgeLegacyClientSecrets efface les anciennes clés OpenAI/HeTOP/NCBI de localStorage et sessionStorage', () => {
      const memLocal = createMemoryStorage();
      const memSession = createMemoryStorage();
      vi.stubGlobal('localStorage', memLocal);
      vi.stubGlobal('sessionStorage', memSession);

      memLocal.setItem('meshcraft_ai_config', JSON.stringify({ apiKey: 'sk-old-local-1234' }));
      memLocal.setItem('meshcraft_hetop_creds', JSON.stringify({ username: 'u', password: 'p' }));
      memLocal.setItem('meshcraft_ncbi_api_key', 'old_ncbi_local_key');
      memSession.setItem('meshcraft_ai_config', JSON.stringify({ apiKey: 'sk-old-session-5678' }));
      memSession.setItem('meshcraft_hetop_creds', JSON.stringify({ username: 'u', password: 'p' }));
      memSession.setItem('meshcraft_ncbi_api_key', 'old_ncbi_session_key');

      purgeLegacyClientSecrets();

      expect(memLocal.getItem('meshcraft_ai_config')).toBeNull();
      expect(memLocal.getItem('meshcraft_hetop_creds')).toBeNull();
      expect(memLocal.getItem('meshcraft_ncbi_api_key')).toBeNull();
      expect(memSession.getItem('meshcraft_ai_config')).toBeNull();
      expect(memSession.getItem('meshcraft_hetop_creds')).toBeNull();
      expect(memSession.getItem('meshcraft_ncbi_api_key')).toBeNull();

      // setNcbiApiKey ne stocke jamais la clé dans sessionStorage/localStorage et getNcbiApiKey retourne null
      setNcbiApiKey('ncbi_should_never_be_stored_1234');
      expect(getNcbiApiKey()).toBeNull();
      expect(memSession.getItem('meshcraft_ncbi_api_key')).toBeNull();
      expect(memLocal.getItem('meshcraft_ncbi_api_key')).toBeNull();
    });

    it('aucune requête client OpenAI, NCBI ou HeTOP n émet de header Authorization ni d appel direct vers api.openai.com / eutils.ncbi.nlm.nih.gov', async () => {
      const recordedCalls: Array<{ url: string; authHeader: string | null; credentials?: RequestCredentials }> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const hdrs = new Headers(init?.headers);
          recordedCalls.push({
            url,
            authHeader: hdrs.get('Authorization'),
            credentials: init?.credentials
          });
          if (url === '/api/ai/chat') {
            return new Response(
              JSON.stringify({
                choices: [{ message: { content: JSON.stringify({ ok: true }) } }]
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (
            url === '/api/secrets/openai/test' ||
            url === '/api/secrets/hetop/test' ||
            url === '/api/secrets/ncbi/test'
          ) {
            return new Response(JSON.stringify({ ok: true, latencyMs: 12, message: 'OK' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          if (url.startsWith('/api/hetop/')) {
            return new Response(
              JSON.stringify({
                totalResults: 1,
                concepts: [{ terminology: 'MeSH', code: 'D001249', preferredLabelEn: 'Asthma' }]
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.startsWith('/api/ncbi/esearch.fcgi')) {
            return new Response(
              JSON.stringify({ esearchresult: { count: '0', idlist: [] } }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response('{}', { status: 404 });
        })
      );

      setCachedSecretsStatus({
        openai: { configured: true, isValidated: true, validatedAt: '2026-04-01T00:00:00Z', hint: '••••1234', updatedAt: Date.now() },
        hetop: { configured: true, isValidated: true, validatedAt: '2026-04-01T00:00:00Z', hint: '••••', updatedAt: Date.now() },
        ncbi: { configured: true, isValidated: true, validatedAt: '2026-04-01T00:00:00Z', hint: '••••5678', updatedAt: Date.now() }
      });

      const chatRes = await callOpenAiStructured<{ ok: boolean }>({
        model: DEFAULT_FAST_MODEL,
        prompt: 'Test proxy',
        jsonSchema: {
          name: 'probe',
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { ok: { type: 'boolean' } },
            required: ['ok']
          }
        }
      });
      expect(chatRes.data.ok).toBe(true);

      const connRes = await testOpenAiConnection(undefined, DEFAULT_FAST_MODEL);
      expect(connRes.ok).toBe(true);

      const hetopMesh = await searchHetopMesh('asthme');
      expect(hetopMesh?.meshId).toBe('D001249');

      const hetopConn = await testHetopConnection();
      expect(hetopConn.success).toBe(true);

      const ncbiConn = await testNcbiConnection();
      expect(ncbiConn.ok).toBe(true);

      const livePubmed = await queryPubMedLive('"Asthma"[Mesh]', { maxResults: 5 });
      expect(livePubmed.count).toBe(0);

      expect(recordedCalls.length).toBe(6);
      for (const call of recordedCalls) {
        expect(call.url).not.toContain('api.openai.com');
        expect(call.url).not.toContain('eutils.ncbi.nlm.nih.gov');
        expect(call.url).not.toContain('api_key=');
        expect(call.url.startsWith('/api/')).toBe(true);
        expect(call.authHeader).toBeNull();
        expect(call.credentials).toBe('same-origin');
      }
    });
  });

  describe('5. Persistance validated_at en D1, masquage automatique & validation bloquante', () => {
    it('remet validated_at à NULL sur PUT, le renseigne sur test stocké réussi, le remet à NULL sur échec et ignore les tests temporaires', async () => {
      const { db, state } = createVaultMockD1();
      const token = await seedApprovedUser(state, 'user-val', 'val@chu.fr');

      const upstreamSpy = vi.fn();
      vi.stubGlobal('fetch', upstreamSpy);

      const authMutHeaders = {
        Origin: 'https://meshcraft.pages.dev',
        Cookie: `__Host-mc_session=${token}`,
        'Content-Type': 'application/json'
      };

      // 1. Sauvegarde des 3 clés -> toutes non validées initialement
      await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'PUT',
          headers: authMutHeaders,
          body: JSON.stringify({ apiKey: 'sk-proj-ValidTestKey-1234567890' })
        })
      );
      await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/ncbi', {
          method: 'PUT',
          headers: authMutHeaders,
          body: JSON.stringify({ apiKey: 'ncbi_valid_key_12345678' })
        })
      );
      await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/hetop', {
          method: 'PUT',
          headers: authMutHeaders,
          body: JSON.stringify({ username: 'chu_user', password: 'chu_password_123' })
        })
      );

      const initialStatus = (await (
        await dispatchVaultRequest(
          db,
          new Request('https://meshcraft.pages.dev/api/secrets', {
            method: 'GET',
            headers: { Cookie: `__Host-mc_session=${token}` }
          })
        )
      ).json()) as {
        openai: { configured: boolean; isValidated: boolean; validatedAt: string | null };
        ncbi: { configured: boolean; isValidated: boolean; validatedAt: string | null };
        hetop: { configured: boolean; isValidated: boolean; validatedAt: string | null };
      };

      expect(initialStatus.openai).toMatchObject({ configured: true, isValidated: false, validatedAt: null });
      expect(initialStatus.ncbi).toMatchObject({ configured: true, isValidated: false, validatedAt: null });
      expect(initialStatus.hetop).toMatchObject({ configured: true, isValidated: false, validatedAt: null });

      // 2. Test avec clé temporaire -> ne doit PAS marquer la clé stockée comme validée
      upstreamSpy.mockResolvedValueOnce(new Response(JSON.stringify({ id: DEFAULT_FAST_MODEL }), { status: 200 }));
      const tempTestRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai/test', {
          method: 'POST',
          headers: authMutHeaders,
          body: JSON.stringify({ apiKey: 'sk-proj-TempOnly-9999999999' })
        })
      );
      expect(tempTestRes.status).toBe(200);
      expect(state.secrets.get('user-val::openai')?.validated_at).toBeNull();

      // 3. Test des 3 clés stockées -> 200 => validated_at renseigné sur les 3
      upstreamSpy
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: DEFAULT_FAST_MODEL }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ einforesult: { dblist: ['pubmed'] } }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ totalResults: 1, concepts: [] }), { status: 200 }));

      for (const provider of ['openai', 'ncbi', 'hetop'] as const) {
        const res = await dispatchVaultRequest(
          db,
          new Request(`https://meshcraft.pages.dev/api/secrets/${provider}/test`, {
            method: 'POST',
            headers: { Origin: 'https://meshcraft.pages.dev', Cookie: `__Host-mc_session=${token}` }
          })
        );
        expect(res.status).toBe(200);
        expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
      }

      const validatedStatus = (await (
        await dispatchVaultRequest(
          db,
          new Request('https://meshcraft.pages.dev/api/secrets', {
            method: 'GET',
            headers: { Cookie: `__Host-mc_session=${token}` }
          })
        )
      ).json()) as {
        openai: { configured: boolean; isValidated: boolean; validatedAt: string | null };
        ncbi: { configured: boolean; isValidated: boolean; validatedAt: string | null };
        hetop: { configured: boolean; isValidated: boolean; validatedAt: string | null };
      };

      expect(validatedStatus.openai.isValidated).toBe(true);
      expect(validatedStatus.openai.validatedAt).toBeTruthy();
      expect(validatedStatus.ncbi.isValidated).toBe(true);
      expect(validatedStatus.ncbi.validatedAt).toBeTruthy();
      expect(validatedStatus.hetop.isValidated).toBe(true);
      expect(validatedStatus.hetop.validatedAt).toBeTruthy();

      // 4a. Panne transitoire (429 / 503 / timeout) sur clés stockées déjà validées -> NE DOIT PAS effacer validated_at
      upstreamSpy.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Rate limited' } }), { status: 429 })
      );
      const rateLimitOpenAiRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai/test', {
          method: 'POST',
          headers: { Origin: 'https://meshcraft.pages.dev', Cookie: `__Host-mc_session=${token}` }
        })
      );
      expect(rateLimitOpenAiRes.status).toBe(200);
      expect(((await rateLimitOpenAiRes.json()) as { ok: boolean; code: string }).code).toBe('rate_limited');
      expect(state.secrets.get('user-val::openai')?.validated_at).toBeTruthy();

      upstreamSpy.mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));
      const unavailableNcbiRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/ncbi/test', {
          method: 'POST',
          headers: { Origin: 'https://meshcraft.pages.dev', Cookie: `__Host-mc_session=${token}` }
        })
      );
      expect(unavailableNcbiRes.status).toBe(200);
      expect(((await unavailableNcbiRes.json()) as { ok: boolean; code: string }).code).toBe('upstream_error');
      expect(state.secrets.get('user-val::ncbi')?.validated_at).toBeTruthy();

      upstreamSpy.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
      const timeoutHetopRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/hetop/test', {
          method: 'POST',
          headers: { Origin: 'https://meshcraft.pages.dev', Cookie: `__Host-mc_session=${token}` }
        })
      );
      expect(timeoutHetopRes.status).toBe(200);
      expect(((await timeoutHetopRes.json()) as { ok: boolean; code: string }).code).toBe('upstream_error');
      expect(state.secrets.get('user-val::hetop')?.validated_at).toBeTruthy();

      // 4b. Échec d'un test stocké (401 OpenAI) -> remet validated_at à NULL
      upstreamSpy.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 }));
      const failOpenAiRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai/test', {
          method: 'POST',
          headers: { Origin: 'https://meshcraft.pages.dev', Cookie: `__Host-mc_session=${token}` }
        })
      );
      expect(failOpenAiRes.status).toBe(200);
      expect(((await failOpenAiRes.json()) as { ok: boolean }).ok).toBe(false);
      expect(state.secrets.get('user-val::openai')?.validated_at).toBeNull();

      // 5. Modification (re-PUT) d'une clé NCBI déjà validée -> remet validated_at à NULL
      await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/ncbi', {
          method: 'PUT',
          headers: authMutHeaders,
          body: JSON.stringify({ apiKey: 'ncbi_rotated_key_87654321' })
        })
      );
      expect(state.secrets.get('user-val::ncbi')?.validated_at).toBeNull();
      expect(state.secrets.get('user-val::hetop')?.validated_at).toBeTruthy();
    });

    it('areAllRequiredSecretsValidated masque la Configuration initiale uniquement si les 3 clés sont configurées ET validées', () => {
      const valid = {
        configured: true,
        isValidated: true,
        validatedAt: '2026-04-01T10:00:00Z',
        hint: '••••1234',
        updatedAt: 1700000000000
      };
      const unvalidated = {
        configured: true,
        isValidated: false,
        validatedAt: null,
        hint: '••••1234',
        updatedAt: 1700000000000
      };
      const missing = {
        configured: false,
        isValidated: false,
        validatedAt: null,
        hint: null,
        updatedAt: null
      };

      expect(areAllRequiredSecretsValidated(null)).toBe(false);
      expect(areAllRequiredSecretsValidated({ openai: valid, ncbi: valid, hetop: valid })).toBe(true);
      expect(areAllRequiredSecretsValidated({ openai: unvalidated, ncbi: valid, hetop: valid })).toBe(false);
      expect(areAllRequiredSecretsValidated({ openai: valid, ncbi: unvalidated, hetop: valid })).toBe(false);
      expect(areAllRequiredSecretsValidated({ openai: valid, ncbi: valid, hetop: missing })).toBe(false);
    });

    it('runInitialSetupValidation enregistre les clés saisies, teste les 3 providers et bloque si au moins un test échoue', async () => {
      const savedProviders: SecretProvider[] = [];
      const testingTrace: Array<{ provider: SecretProvider; testing: boolean }> = [];

      // Cas 1 : 3/3 passent -> allPassed = true
      const passRes = await runInitialSetupValidation({
        openaiKeyInput: '  sk-proj-new-openai-12345  ',
        ncbiKeyInput: '  ncbi-new-12345  ',
        hetopUserInput: '  doc_user  ',
        hetopPassInput: '  doc_pass  ',
        saveOpenAi: async (key) => {
          expect(key).toBe('sk-proj-new-openai-12345');
        },
        saveNcbi: async (key) => {
          expect(key).toBe('ncbi-new-12345');
        },
        saveHetop: async (u, p) => {
          expect(u).toBe('doc_user');
          expect(p).toBe('doc_pass');
        },
        onSavedProvider: (p) => savedProviders.push(p),
        onTestingChange: (provider, testing) => testingTrace.push({ provider, testing }),
        testOpenAi: async () => ({ ok: true, message: 'OpenAI OK' }),
        testNcbi: async () => ({ ok: true, message: 'NCBI OK' }),
        testHetop: async () => ({ ok: true, message: 'HeTOP OK' })
      });

      expect(passRes.allPassed).toBe(true);
      expect(passRes.failedProviders).toEqual([]);
      expect(savedProviders).toEqual(['openai', 'ncbi', 'hetop']);
      expect(testingTrace.filter((e) => e.testing).map((e) => e.provider).sort()).toEqual([
        'hetop',
        'ncbi',
        'openai'
      ]);
      expect(testingTrace.filter((e) => !e.testing).map((e) => e.provider).sort()).toEqual([
        'hetop',
        'ncbi',
        'openai'
      ]);

      // Cas 2 : NCBI échoue (401) + HeTOP lève une erreur -> allPassed = false (entrée bloquée)
      const failRes = await runInitialSetupValidation({
        openaiKeyInput: '',
        ncbiKeyInput: '',
        hetopUserInput: '',
        hetopPassInput: '',
        saveOpenAi: async () => {
          throw new Error('should not save empty openai');
        },
        saveNcbi: async () => {
          throw new Error('should not save empty ncbi');
        },
        saveHetop: async () => {
          throw new Error('should not save empty hetop');
        },
        testOpenAi: async () => ({ ok: true, message: 'OpenAI OK' }),
        testNcbi: async () => ({ ok: false, message: 'Clé API NCBI invalide (HTTP 400).' }),
        testHetop: async () => {
          throw new Error('Identifiants HeTOP refusés (HTTP 401).');
        }
      });

      expect(failRes.allPassed).toBe(false);
      expect(failRes.failedProviders).toEqual(['ncbi', 'hetop']);
      expect(failRes.openai.ok).toBe(true);
      expect(failRes.ncbi).toEqual({ ok: false, message: 'Clé API NCBI invalide (HTTP 400).' });
      expect(failRes.hetop).toEqual({ ok: false, message: 'Identifiants HeTOP refusés (HTTP 401).' });
    });

    it('buildMaskedSecretPlaceholder génère un masque visuel lisible et Valider n écrase jamais les secrets existants si les champs restent vides', async () => {
      expect(buildMaskedSecretPlaceholder('••••8409')).toBe('••••••••••••8409');
      expect(buildMaskedSecretPlaceholder('••••e.fr')).toBe('••••••••••••e.fr');
      expect(buildMaskedSecretPlaceholder('••••')).toBe('••••••••••••••••');
      expect(buildMaskedSecretPlaceholder(null)).toBe('••••••••••••••••');

      const saveOpenAiSpy = vi.fn(async () => {});
      const saveNcbiSpy = vi.fn(async () => {});
      const saveHetopSpy = vi.fn(async () => {});

      const res = await runInitialSetupValidation({
        openaiKeyInput: '',
        ncbiKeyInput: '   ',
        hetopUserInput: '',
        hetopPassInput: '',
        saveOpenAi: saveOpenAiSpy,
        saveNcbi: saveNcbiSpy,
        saveHetop: saveHetopSpy,
        testOpenAi: async () => ({ ok: true, message: 'OpenAI OK' }),
        testNcbi: async () => ({ ok: true, message: 'NCBI OK' }),
        testHetop: async () => ({ ok: true, message: 'HeTOP OK' })
      });

      expect(res.allPassed).toBe(true);
      expect(saveOpenAiSpy).not.toHaveBeenCalled();
      expect(saveNcbiSpy).not.toHaveBeenCalled();
      expect(saveHetopSpy).not.toHaveBeenCalled();
    });
  });

  describe('4. Lot 1 Pré-testeurs — Résilience & zéro-fuite des proxys serveur (413, 429 Retry-After, 502, 503 vault, 504 timeout, Basic HeTOP)', () => {
    it('/api/ai/chat : gère 413 payload_too_large, 429 + Retry-After redacted, 502/504 upstream et 503 vault_decrypt_failed', async () => {
      const { db, state } = createVaultMockD1();
      const tokenA = await seedApprovedUser(state, 'user-proxy-ai', 'proxy-ai@chu.fr');
      const openAiSecret = 'sk-proj-ProxyLeakTestSecret998877665544';

      const putRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/openai', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: openAiSecret })
        })
      );
      expect(putRes.status).toBe(200);

      // 1. 413 payload_too_large (via Content-Length > 2 Mo)
      const res413 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json',
            'Content-Length': String(3 * 1024 * 1024)
          },
          body: JSON.stringify({ model: DEFAULT_FAST_MODEL, messages: [{ role: 'user', content: 'hi' }] })
        })
      );
      expect(res413.status).toBe(413);
      expect((await res413.json()) as { error: string }).toMatchObject({ error: 'payload_too_large' });

      // 2. 429 avec Retry-After et redaction stricte de la clé OpenAI dans l'erreur upstream
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              error: {
                message: `Rate limit exceeded for key ${openAiSecret}`,
                code: 'rate_limit_exceeded'
              }
            }),
            { status: 429, headers: { 'Retry-After': '17' } }
          )
        )
      );
      const res429 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ model: DEFAULT_FAST_MODEL, messages: [{ role: 'user', content: 'hi' }] })
        })
      );
      expect(res429.status).toBe(429);
      expect(res429.headers.get('Retry-After')).toBe('17');
      const body429Text = await res429.text();
      expect(body429Text).not.toContain(openAiSecret);
      expect(body429Text).toContain('[REDACTED]');

      // 3. 502 sur erreur upstream 503 OpenAI
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(`Upstream overload with ${openAiSecret}`, { status: 503 }))
      );
      const res502 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ model: DEFAULT_FAST_MODEL, messages: [{ role: 'user', content: 'hi' }] })
        })
      );
      expect(res502.status).toBe(502);
      expect(await res502.text()).not.toContain(openAiSecret);

      // 4. 504 upstream_timeout sur DOMException TimeoutError
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new DOMException('The operation timed out.', 'TimeoutError');
        })
      );
      const res504 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ model: DEFAULT_FAST_MODEL, messages: [{ role: 'user', content: 'hi' }] })
        })
      );
      expect(res504.status).toBe(504);
      expect((await res504.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'upstream_timeout' }
      });

      // 5. 503 vault_decrypt_failed si le ciphertext D1 est corrompu
      const secretRow = state.secrets.get('user-proxy-ai::openai')!;
      secretRow.ciphertext_b64 = bytesToBase64(new Uint8Array(32).fill(0xaa));
      const res503 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ai/chat', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ model: DEFAULT_FAST_MODEL, messages: [{ role: 'user', content: 'hi' }] })
        })
      );
      expect(res503.status).toBe(503);
      expect((await res503.json()) as { error: string }).toMatchObject({
        error: 'vault_decrypt_failed'
      });
    });

    it('/api/ncbi/* : gère 413 POST, 429 + Retry-After redacted, 502/504 upstream et 503 vault_decrypt_failed', async () => {
      const { db, state } = createVaultMockD1();
      const tokenA = await seedApprovedUser(state, 'user-proxy-ncbi', 'proxy-ncbi@chu.fr');
      const ncbiSecret = 'ncbi_secret_key_778899aabbccdd';

      const putRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/ncbi', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ apiKey: ncbiSecret })
        })
      );
      expect(putRes.status).toBe(200);

      // 1. 413 sur POST NCBI > 2 Mo
      const res413 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': String(3 * 1024 * 1024)
          },
          body: 'db=pubmed&term=test'
        })
      );
      expect(res413.status).toBe(413);
      expect((await res413.json()) as { error: string }).toMatchObject({ error: 'payload_too_large' });

      // 2. 429 + Retry-After + redaction clé NCBI
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(`Too many requests for api_key=${ncbiSecret}`, {
            status: 429,
            headers: { 'Retry-After': '5' }
          })
        )
      );
      const res429 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi?db=pubmed&term=aspirin', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(res429.status).toBe(429);
      expect(res429.headers.get('Retry-After')).toBe('5');
      const err429Text = await res429.text();
      expect(err429Text).not.toContain(ncbiSecret);
      expect(err429Text).toContain('[REDACTED]');

      // 3. 504 sur TimeoutError et 502 sur erreur réseau
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new DOMException('timeout', 'TimeoutError');
        })
      );
      const res504 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi?db=pubmed&term=aspirin', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(res504.status).toBe(504);

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new Error(`Socket reset for api_key=${ncbiSecret}`);
        })
      );
      const res502 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi?db=pubmed&term=aspirin', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(res502.status).toBe(502);
      expect(await res502.text()).not.toContain(ncbiSecret);

      // 4. 503 vault_decrypt_failed sur secret NCBI altéré
      const ncbiRow = state.secrets.get('user-proxy-ncbi::ncbi')!;
      ncbiRow.ciphertext_b64 = bytesToBase64(new Uint8Array(32).fill(0xbb));
      const res503 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/ncbi/esearch.fcgi?db=pubmed&term=aspirin', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        })
      );
      expect(res503.status).toBe(503);
      expect((await res503.json()) as { error: string }).toMatchObject({
        error: 'vault_decrypt_failed'
      });
    });

    it('/api/hetop/* : masque mot de passe et header Basic sur erreur upstream, gère 502 réseau et 503 vault_decrypt_failed', async () => {
      const { db, state } = createVaultMockD1();
      const tokenA = await seedApprovedUser(state, 'user-proxy-hetop', 'proxy-hetop@chu.fr');
      const hetopUser = 'dr.hetop@chu.fr';
      const hetopPass = 'HetopSuperSecret!42';
      const expectedBasic = `Basic ${Buffer.from(`${hetopUser}:${hetopPass}`, 'utf8').toString('base64')}`;

      const putRes = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/secrets/hetop', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ username: hetopUser, password: hetopPass })
        })
      );
      expect(putRes.status).toBe(200);

      // 1. Erreur upstream 401 renvoyant le mot de passe et le header Basic -> strictement masqués
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          const sentAuth = new Headers(init?.headers).get('Authorization') ?? '';
          expect(sentAuth).toBe(expectedBasic);
          return new Response(
            `Unauthorized with header ${sentAuth} and pass=${hetopPass}`,
            { status: 401 }
          );
        })
      );
      const res401 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/diabete/fr/*?max=5', {
          method: 'GET',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`
          }
        })
      );
      expect(res401.status).toBe(401);
      const err401Text = await res401.text();
      expect(err401Text).not.toContain(hetopPass);
      expect(err401Text).not.toContain(expectedBasic);
      expect(err401Text).toContain('[REDACTED]');

      // 2. 502 si HeTOP est injoignable
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new Error('HeTOP connection reset');
        })
      );
      const res502 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/diabete/fr/*?max=5', {
          method: 'GET',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`
          }
        })
      );
      expect(res502.status).toBe(502);

      // 3. 503 vault_decrypt_failed sur secret HeTOP altéré
      const hetopRow = state.secrets.get('user-proxy-hetop::hetop')!;
      hetopRow.ciphertext_b64 = bytesToBase64(new Uint8Array(32).fill(0xcc));
      const res503 = await dispatchVaultRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/diabete/fr/*?max=5', {
          method: 'GET',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`
          }
        })
      );
      expect(res503.status).toBe(503);
      expect((await res503.json()) as { error: string }).toMatchObject({
        error: 'vault_decrypt_failed'
      });
    });
  });
});
