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
  purgeLegacyClientSecrets,
  resetCachedSecretsStatus,
  setCachedSecretsStatus
} from '../../src/services/secretsService';
import {
  resetHetopCircuitBreaker,
  searchHetopMesh,
  testHetopConnection
} from '../../src/services/hetopService';

// Clé maître de test 32 octets exacts (256 bits)
const TEST_MASTER_KEY_BYTES = new Uint8Array(32).map((_, idx) => (idx * 7 + 11) % 256);
const TEST_MASTER_KEY_B64 = bytesToBase64(TEST_MASTER_KEY_BYTES);

interface MockSecretRow {
  user_id: string;
  provider: 'openai' | 'hetop';
  ciphertext_b64: string;
  iv_b64: string;
  key_version: number;
  updated_at: number;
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
              'openai' | 'hetop',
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
              updated_at
            });
            return { success: true, meta: { changes: 1 } } as D1Result;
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
  });

  describe('4. Nettoyage client & zéro header Authorization / appel direct api.openai.com côté navigateur', () => {
    it('purgeLegacyClientSecrets efface les anciennes clés OpenAI/HeTOP de localStorage et sessionStorage', () => {
      const memLocal = createMemoryStorage();
      const memSession = createMemoryStorage();
      vi.stubGlobal('localStorage', memLocal);
      vi.stubGlobal('sessionStorage', memSession);

      memLocal.setItem('meshcraft_ai_config', JSON.stringify({ apiKey: 'sk-old-local-1234' }));
      memLocal.setItem('meshcraft_hetop_creds', JSON.stringify({ username: 'u', password: 'p' }));
      memSession.setItem('meshcraft_ai_config', JSON.stringify({ apiKey: 'sk-old-session-5678' }));
      memSession.setItem('meshcraft_hetop_creds', JSON.stringify({ username: 'u', password: 'p' }));

      purgeLegacyClientSecrets();

      expect(memLocal.getItem('meshcraft_ai_config')).toBeNull();
      expect(memLocal.getItem('meshcraft_hetop_creds')).toBeNull();
      expect(memSession.getItem('meshcraft_ai_config')).toBeNull();
      expect(memSession.getItem('meshcraft_hetop_creds')).toBeNull();
    });

    it('aucune requête client OpenAI ou HeTOP n émet de header Authorization ni d appel direct vers api.openai.com', async () => {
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
          if (url === '/api/secrets/openai/test' || url === '/api/secrets/hetop/test') {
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
          return new Response('{}', { status: 404 });
        })
      );

      setCachedSecretsStatus({
        openai: { configured: true, hint: '••••1234', updatedAt: Date.now() },
        hetop: { configured: true, hint: '••••', updatedAt: Date.now() }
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

      expect(recordedCalls.length).toBe(4);
      for (const call of recordedCalls) {
        expect(call.url).not.toContain('api.openai.com');
        expect(call.url.startsWith('/api/')).toBe(true);
        expect(call.authHeader).toBeNull();
        expect(call.credentials).toBe('same-origin');
      }
    });
  });
});
