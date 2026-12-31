import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest as apiMiddleware } from '../../functions/api/_middleware';
import { onRequestGet as loginGet } from '../../functions/api/auth/login/[provider]';
import { onRequestGet as callbackGet } from '../../functions/api/auth/callback/[provider]';
import { onRequestGet as meGet } from '../../functions/api/auth/me';
import { onRequestPatch as meNotePatch } from '../../functions/api/auth/me/note';
import { onRequestDelete as identityDelete } from '../../functions/api/auth/identities/[provider]';
import { onRequestPost as logoutPost } from '../../functions/api/auth/logout';
import { onRequestPut as preferencesPut } from '../../functions/api/preferences';
import { onRequestGet as adminUsersGet } from '../../functions/api/admin/users';
import { onRequestPost as adminStatusPost } from '../../functions/api/admin/users/[id]/status';
import {
  AUTH_ERROR_HEADER,
  SESSION_TTL_SECONDS,
  base64UrlEncode,
  getOAuthCookieSigningSecret,
  sha256Hex,
  signOAuthStateCookie
} from '../../functions/_shared/auth';
import type {
  Env,
  OAuthProvider,
  PagesFunctionData,
  UserDbRow,
  UserRole,
  UserStatus
} from '../../functions/_shared/types';
import {
  computeUserInitials,
  getOAuthLinkUrl,
  getOAuthLoginUrl
} from '../../src/services/authService';
import {
  getBatchSafeModels,
  getDefaultFastModel,
  getDefaultReasoningModel
} from '../../src/services/modelRegistry';
import {
  getAiConfig,
  resolveActiveModelForTask,
  saveAiConfig
} from '../../src/services/aiConfigService';

interface IdentityRow {
  readonly id: string;
  readonly user_id: string;
  readonly provider: OAuthProvider;
  readonly provider_sub: string;
  readonly email: string | null;
  readonly display_name: string | null;
  readonly created_at: string;
}

interface SessionRow {
  readonly id_hash: string;
  readonly user_id: string;
  readonly expires_at: number;
  readonly created_at: number;
}

interface AuditLogRow {
  readonly id: string;
  readonly admin_user_id: string;
  readonly target_user_id: string;
  readonly action: string;
  readonly note: string | null;
  readonly created_at: number;
}

interface MockReviewRow {
  readonly id: string;
  readonly user_id: string;
}

interface MockD1State {
  users: UserDbRow[];
  identities: IdentityRow[];
  sessions: SessionRow[];
  auditLogs: AuditLogRow[];
  reviews: MockReviewRow[];
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const body = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  return `${header}.${body}.fake_sig`;
}

function createMockD1(): { readonly db: D1Database; readonly state: MockD1State } {
  const state: MockD1State = {
    users: [],
    identities: [],
    sessions: [],
    auditLogs: [],
    reviews: []
  };

  const executeStatement = (
    sqlRaw: string,
    args: unknown[]
  ): { first: unknown; results: unknown[]; changes?: number } => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();

    // SELECT sessions JOIN users
    if (sql.includes('FROM sessions s INNER JOIN users u')) {
      const idHash = String(args[0]);
      const nowMs = Number(args[1]);
      const session = state.sessions.find((s) => s.id_hash === idHash && s.expires_at > nowMs);
      if (!session) return { first: null, results: [] };
      const user = state.users.find((u) => u.id === session.user_id) ?? null;
      return { first: user, results: user ? [user] : [] };
    }

    // SELECT user_identities by provider + provider_sub
    if (sql.startsWith('SELECT') && sql.includes('FROM user_identities WHERE provider = ?1 AND provider_sub = ?2')) {
      const link = state.identities.find(
        (o) => o.provider === String(args[0]) && o.provider_sub === String(args[1])
      );
      return { first: link ?? null, results: link ? [link] : [] };
    }

    // SELECT user_identities by user_id + provider
    if (sql.startsWith('SELECT') && sql.includes('FROM user_identities WHERE user_id = ?1 AND provider = ?2')) {
      const link = state.identities.find(
        (o) => o.user_id === String(args[0]) && o.provider === String(args[1])
      );
      return { first: link ?? null, results: link ? [link] : [] };
    }

    // SELECT user_identities by user_id
    if (sql.startsWith('SELECT') && sql.includes('FROM user_identities WHERE user_id = ?1')) {
      const links = state.identities.filter((o) => o.user_id === String(args[0]));
      return { first: links[0] ?? null, results: links };
    }

    // SELECT users by id
    if (sql.includes('FROM users WHERE id = ?1')) {
      const user = state.users.find((u) => u.id === String(args[0])) ?? null;
      return { first: user, results: user ? [user] : [] };
    }

    // SELECT users by email (COLLATE NOCASE)
    if (sql.includes('FROM users WHERE email = ?1')) {
      const target = String(args[0]).toLowerCase();
      const user = state.users.find((u) => u.email !== null && u.email.toLowerCase() === target) ?? null;
      return { first: user, results: user ? [user] : [] };
    }

    // SELECT emails of approved admins (alerte Brevo)
    if (sql.startsWith("SELECT email FROM users WHERE role = 'admin' AND status = 'approved' AND email IS NOT NULL")) {
      const rows = state.users
        .filter((u) => u.role === 'admin' && u.status === 'approved' && u.email !== null)
        .map((u) => ({ email: u.email }));
      return { first: rows[0] ?? null, results: rows };
    }

    // COUNT active admins
    if (sql.startsWith("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'approved'")) {
      const cnt = state.users.filter((u) => u.role === 'admin' && u.status === 'approved').length;
      return { first: { cnt }, results: [{ cnt }] };
    }

    // COUNT pending users (pour badge admin GET /api/auth/me)
    if (sql.startsWith("SELECT COUNT(*) AS cnt FROM users WHERE status = 'pending'")) {
      const cnt = state.users.filter((u) => u.status === 'pending').length;
      return { first: { cnt }, results: [{ cnt }] };
    }

    // Admin list users
    if (sql.includes('FROM users u LEFT JOIN user_identities i')) {
      const orderRank = (s: UserStatus) => (s === 'pending' ? 0 : s === 'approved' ? 1 : s === 'rejected' ? 2 : 3);
      const rows = [...state.users]
        .sort((a, b) => orderRank(a.status) - orderRank(b.status) || b.created_at - a.created_at)
        .map((u) => {
          const userSessions = state.sessions.filter((s) => s.user_id === u.id);
          const lastLoginAt =
            userSessions.length > 0
              ? Math.max(...userSessions.map((s) => s.created_at))
              : null;
          const reviewsCount = state.reviews.filter(
            (r) => r.user_id === u.id && r.id !== '__active_draft__'
          ).length;
          return {
            id: u.id,
            email: u.email,
            display_name: u.display_name,
            role: u.role,
            status: u.status,
            status_note: u.status_note,
            request_note: u.request_note ?? null,
            approved_at: u.approved_at,
            revoked_at: u.revoked_at,
            created_at: u.created_at,
            updated_at: u.updated_at,
            providers_csv: state.identities
              .filter((o) => o.user_id === u.id)
              .map((o) => o.provider)
              .join(',') || null,
            last_login_at: lastLoginAt,
            reviews_count: reviewsCount
          };
        });
      return { first: rows[0] ?? null, results: rows };
    }

    // INSERT INTO users
    if (sql.startsWith('INSERT INTO users')) {
      const [id, email, displayName, role, status, approvedAt, now] = args;
      state.users.push({
        id: String(id),
        email: email === null || email === undefined ? null : String(email).toLowerCase(),
        display_name: String(displayName),
        role: role as UserRole,
        status: status as UserStatus,
        approved_by: null,
        approved_at: approvedAt === null ? null : Number(approvedAt),
        revoked_by: null,
        revoked_at: null,
        status_note: null,
        locale: 'fr',
        fast_model: null,
        reasoning_model: null,
        created_at: Number(now),
        updated_at: Number(now)
      });
      return { first: null, results: [] };
    }

    // INSERT INTO user_identities
    if (sql.startsWith('INSERT INTO user_identities')) {
      const [id, userId, provider, providerSub, email, displayName, createdAt] = args;
      state.identities.push({
        id: String(id),
        user_id: String(userId),
        provider: provider as OAuthProvider,
        provider_sub: String(providerSub),
        email: email === null || email === undefined ? null : String(email).toLowerCase(),
        display_name: displayName === null || displayName === undefined ? null : String(displayName),
        created_at: String(createdAt)
      });
      return { first: null, results: [] };
    }

    // DELETE FROM user_identities WHERE user_id = ?1 AND provider = ?2 [AND (SELECT COUNT(...) >= 1)]
    if (sql.startsWith('DELETE FROM user_identities WHERE user_id = ?1 AND provider = ?2')) {
      const uid = String(args[0]);
      const prov = String(args[1]);
      if (sql.includes('SELECT COUNT(*) FROM user_identities WHERE user_id = ?1 AND provider != ?2')) {
        const otherCount = state.identities.filter(
          (i) => i.user_id === uid && i.provider !== prov
        ).length;
        if (otherCount < 1) {
          return { first: null, results: [], changes: 0 };
        }
      }
      const before = state.identities.length;
      state.identities = state.identities.filter((i) => !(i.user_id === uid && i.provider === prov));
      return { first: null, results: [], changes: before - state.identities.length };
    }

    // UPDATE users SET email = ?1, updated_at = ?2 WHERE id = ?3 AND email IS NULL
    if (sql.startsWith('UPDATE users SET email = ?1, updated_at = ?2 WHERE id = ?3 AND email IS NULL')) {
      const [email, now, uid] = args;
      state.users = state.users.map((u) =>
        u.id === String(uid) && u.email === null
          ? { ...u, email: String(email).toLowerCase(), updated_at: Number(now) }
          : u
      );
      return { first: null, results: [] };
    }

    // INSERT INTO sessions
    if (sql.startsWith('INSERT INTO sessions')) {
      const [idHash, userId, expiresAt, createdAt] = args;
      state.sessions.push({
        id_hash: String(idHash),
        user_id: String(userId),
        expires_at: Number(expiresAt),
        created_at: Number(createdAt)
      });
      return { first: null, results: [] };
    }

    // DELETE FROM sessions WHERE id_hash = ?1
    if (sql.startsWith('DELETE FROM sessions WHERE id_hash = ?1')) {
      const hash = String(args[0]);
      state.sessions = state.sessions.filter((s) => s.id_hash !== hash);
      return { first: null, results: [] };
    }

    // DELETE FROM sessions WHERE user_id = ?1
    if (sql.startsWith('DELETE FROM sessions WHERE user_id = ?1')) {
      const uid = String(args[0]);
      state.sessions = state.sessions.filter((s) => s.user_id !== uid);
      return { first: null, results: [] };
    }

    // UPDATE users promote root admin
    if (sql.includes("SET role = 'admin', status = 'approved'")) {
      const [now, uid] = args;
      state.users = state.users.map((u) =>
        u.id === String(uid)
          ? {
              ...u,
              role: 'admin',
              status: 'approved',
              approved_at: u.approved_at ?? Number(now),
              revoked_by: null,
              revoked_at: null,
              updated_at: Number(now)
            }
          : u
      );
      return { first: null, results: [] };
    }

    // UPDATE users preferences
    if (sql.includes('SET locale = ?1, fast_model = ?2, reasoning_model = ?3')) {
      const [locale, fastModel, reasoningModel, now, uid] = args;
      state.users = state.users.map((u) =>
        u.id === String(uid)
          ? {
              ...u,
              locale: locale as 'fr' | 'en',
              fast_model: fastModel === null ? null : String(fastModel),
              reasoning_model: reasoningModel === null ? null : String(reasoningModel),
              updated_at: Number(now)
            }
          : u
      );
      return { first: null, results: [] };
    }

    // UPDATE users approve
    if (sql.includes("SET status = 'approved', approved_by = ?1")) {
      const [adminId, now, note, uid] = args;
      state.users = state.users.map((u) =>
        u.id === String(uid)
          ? {
              ...u,
              status: 'approved',
              approved_by: String(adminId),
              approved_at: Number(now),
              revoked_by: null,
              revoked_at: null,
              status_note: note === null ? null : String(note),
              updated_at: Number(now)
            }
          : u
      );
      return { first: null, results: [] };
    }

    // UPDATE users reject / revoke
    if (sql.includes('SET status = ?1, revoked_by = ?2')) {
      const [nextStatus, adminId, now, note, uid] = args;
      state.users = state.users.map((u) =>
        u.id === String(uid)
          ? {
              ...u,
              status: nextStatus as UserStatus,
              revoked_by: String(adminId),
              revoked_at: Number(now),
              status_note: note === null ? null : String(note),
              updated_at: Number(now)
            }
          : u
      );
      return { first: null, results: [] };
    }

    // UPDATE users request_note (pending only)
    if (sql.includes('SET request_note = ?1, updated_at = ?2 WHERE id = ?3')) {
      const [note, now, uid] = args;
      state.users = state.users.map((u) =>
        u.id === String(uid) && u.status === 'pending'
          ? {
              ...u,
              request_note: note === null ? null : String(note),
              updated_at: Number(now)
            }
          : u
      );
      return { first: null, results: [] };
    }

    // INSERT INTO admin_audit_log
    if (sql.startsWith('INSERT INTO admin_audit_log')) {
      const [id, adminUserId, targetUserId, action, note, createdAt] = args;
      state.auditLogs.push({
        id: String(id),
        admin_user_id: String(adminUserId),
        target_user_id: String(targetUserId),
        action: String(action),
        note: note === null ? null : String(note),
        created_at: Number(createdAt)
      });
      return { first: null, results: [] };
    }

    throw new Error(`Requête SQL non gérée dans le mock D1 : ${sql}`);
  };

  interface MockPreparedStmt {
    readonly sql: string;
    readonly bound: unknown[];
    bind: (...values: unknown[]) => MockPreparedStmt;
    first: <T = unknown>() => Promise<T | null>;
    all: <T = unknown>() => Promise<{ results: T[]; success: true; meta: Record<string, unknown> }>;
    run: () => Promise<{ success: true; meta: Record<string, unknown> }>;
  }

  const makeStmt = (sql: string, bound: unknown[] = []): MockPreparedStmt => ({
    sql,
    bound,
    bind: (...values: unknown[]) => makeStmt(sql, values),
    first: async <T = unknown>() => executeStatement(sql, bound).first as T | null,
    all: async <T = unknown>() => ({
      results: executeStatement(sql, bound).results as T[],
      success: true,
      meta: {}
    }),
    run: async () => {
      const res = executeStatement(sql, bound);
      return { success: true, meta: { changes: res.changes ?? 0 } };
    }
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: MockPreparedStmt[]) => {
      const out = [];
      for (const stmt of stmts) {
        const res = executeStatement(stmt.sql, stmt.bound);
        out.push({ results: res.results, success: true, meta: { changes: res.changes ?? 0 } });
      }
      return out;
    }
  } as unknown as D1Database;

  return { db, state };
}

function makeEnv(db?: D1Database, overrides?: Partial<Env>): Env {
  return {
    DB: db,
    APP_ORIGIN: 'https://meshcraft.pages.dev',
    ADMIN_EMAILS: 'owner@chu.fr, supervisor@chu.fr',
    GOOGLE_CLIENT_ID: 'google-client-id',
    GOOGLE_CLIENT_SECRET: 'google-client-secret',
    MICROSOFT_CLIENT_ID: 'microsoft-client-id',
    MICROSOFT_CLIENT_SECRET: 'microsoft-client-secret',
    ORCID_CLIENT_ID: 'orcid-client-id',
    ORCID_CLIENT_SECRET: 'orcid-client-secret',
    ...overrides
  };
}

async function seedUserWithSession(
  state: MockD1State,
  opts: {
    readonly id: string;
    readonly email: string | null;
    readonly role: UserRole;
    readonly status: UserStatus;
    readonly provider?: OAuthProvider;
    readonly providerSub?: string;
    readonly rawToken?: string;
  }
): Promise<string> {
  const now = Date.now();
  const token = opts.rawToken ?? `tok_${opts.id}_${'x'.repeat(24)}`;
  const hash = await sha256Hex(token);
  const displayName = opts.email ? opts.email.split('@')[0] : `ORCID ${opts.id}`;
  state.users.push({
    id: opts.id,
    email: opts.email ? opts.email.toLowerCase() : null,
    display_name: displayName,
    role: opts.role,
    status: opts.status,
    approved_by: opts.status === 'approved' ? 'root' : null,
    approved_at: opts.status === 'approved' ? now : null,
    revoked_by: opts.status === 'revoked' ? 'root' : null,
    revoked_at: opts.status === 'revoked' ? now : null,
    status_note: null,
    locale: 'fr',
    fast_model: null,
    reasoning_model: null,
    created_at: now,
    updated_at: now
  });
  state.identities.push({
    id: `id_${opts.id}_${opts.provider ?? 'google'}`,
    user_id: opts.id,
    provider: opts.provider ?? 'google',
    provider_sub: opts.providerSub ?? `sub_${opts.id}`,
    email: opts.email ? opts.email.toLowerCase() : null,
    display_name: displayName,
    created_at: new Date(now).toISOString()
  });
  state.sessions.push({
    id_hash: hash,
    user_id: opts.id,
    expires_at: now + SESSION_TTL_SECONDS * 1000,
    created_at: now
  });
  return token;
}

function runThroughMiddleware(
  request: Request,
  env: Env,
  downstream: (ctx: {
    request: Request;
    env: Env;
    data: PagesFunctionData;
    params: Record<string, string>;
  }) => Promise<Response> | Response,
  params: Record<string, string> = {}
): Promise<Response> {
  const data: PagesFunctionData = {};
  const ctx = {
    request,
    env,
    params,
    data,
    functionPath: new URL(request.url).pathname,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => downstream({ request, env, data, params })
  };
  return Promise.resolve(apiMiddleware(ctx as never));
}

function extractSetCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] || '';
}

describe('Lot 1 — Middleware Auth, OAuth2 PKCE, Administration 2 admins & Préférences', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('1. Middleware global functions/api/_middleware.ts', () => {
    it('échoue en fail-closed (503) lorsque le binding D1 est absent', async () => {
      const req = new Request('https://meshcraft.pages.dev/api/auth/me', { method: 'GET' });
      const res = await runThroughMiddleware(req, makeEnv(undefined), () => new Response('ok'));
      expect(res.status).toBe(503);
    });

    it('autorise uniquement l allowlist publique (login/callback) et rejette les routes protégées sans session en 401', async () => {
      const { db } = createMockD1();
      const env = makeEnv(db);

      const loginReq = new Request('https://meshcraft.pages.dev/api/auth/login/google', { method: 'GET' });
      const loginRes = await runThroughMiddleware(loginReq, env, () => new Response('reached-login', { status: 200 }));
      expect(loginRes.status).toBe(200);
      expect(await loginRes.text()).toBe('reached-login');

      const protectedReq = new Request('https://meshcraft.pages.dev/api/hetop/searchConcepts/asthme/fr/*', {
        method: 'GET'
      });
      const protectedRes = await runThroughMiddleware(protectedReq, env, () => new Response('should-not-reach'));
      expect(protectedRes.status).toBe(401);
      expect(protectedRes.headers.get(AUTH_ERROR_HEADER)).toBe('session_invalid');
    });

    it('renvoie 403 account_pending / account_revoked pour un compte non approuvé, mais autorise /api/auth/me et /api/auth/logout', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const pendingToken = await seedUserWithSession(state, {
        id: 'u-pending',
        email: 'intern@chu.fr',
        role: 'user',
        status: 'pending'
      });
      const revokedToken = await seedUserWithSession(state, {
        id: 'u-revoked',
        email: 'former@chu.fr',
        role: 'user',
        status: 'revoked'
      });

      const pendingRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/reviews', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${pendingToken}` }
        }),
        env,
        () => new Response('ok')
      );
      expect(pendingRes.status).toBe(403);
      expect(pendingRes.headers.get(AUTH_ERROR_HEADER)).toBe('account_pending');

      const revokedRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${revokedToken}`
          }
        }),
        env,
        () => new Response('ok')
      );
      expect(revokedRes.status).toBe(403);
      expect(revokedRes.headers.get(AUTH_ERROR_HEADER)).toBe('account_revoked');

      // /api/auth/me reste accessible pour afficher l'écran d'attente
      const meRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${pendingToken}` }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect(meRes.status).toBe(200);
      const meJson = (await meRes.json()) as { authenticated: boolean; user?: { status: string } };
      expect(meJson.authenticated).toBe(true);
      expect(meJson.user?.status).toBe('pending');

      // /api/auth/logout supprime bien la session du compte pending
      const logoutRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/logout', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${pendingToken}`
          }
        }),
        env,
        (ctx) => logoutPost(ctx as never)
      );
      expect(logoutRes.status).toBe(200);
      expect(state.sessions.some((s) => s.user_id === 'u-pending')).toBe(false);
    });

    it('renvoie 403 admin_required pour un utilisateur approuvé non-admin sur /api/admin/* et bloque toute mutation cross-origin (CSRF)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const userToken = await seedUserWithSession(state, {
        id: 'u-regular',
        email: 'doctor@chu.fr',
        role: 'user',
        status: 'approved'
      });

      const adminAttempt = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/admin/users', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${userToken}` }
        }),
        env,
        (ctx) => adminUsersGet(ctx as never)
      );
      expect(adminAttempt.status).toBe(403);
      expect(adminAttempt.headers.get(AUTH_ERROR_HEADER)).toBe('admin_required');

      // CSRF : Origin externe refusé
      const csrfBadOrigin = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Origin: 'https://evil.example',
            Cookie: `__Host-mc_session=${userToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ locale: 'en' })
        }),
        env,
        (ctx) => preferencesPut(ctx as never)
      );
      expect(csrfBadOrigin.status).toBe(403);
      expect(csrfBadOrigin.headers.get(AUTH_ERROR_HEADER)).toBe('forbidden_origin');

      // CSRF : Origin absent refusé sur méthode mutante (même si Referer était présent)
      const csrfMissingOrigin = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Cookie: `__Host-mc_session=${userToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ locale: 'en' })
        }),
        env,
        (ctx) => preferencesPut(ctx as never)
      );
      expect(csrfMissingOrigin.status).toBe(403);
      expect(csrfMissingOrigin.headers.get(AUTH_ERROR_HEADER)).toBe('forbidden_origin');
    });
  });

  describe('2. Callback OAuth2 PKCE (Google, Microsoft & ORCID) : sécurité, fusion vérifiée & bootstrap ADMIN_EMAILS', () => {
    it('rejette un state/PKCE invalide ou absent et efface le cookie OAuth temporaire', async () => {
      const { db } = createMockD1();
      const env = makeEnv(db);

      const res = await callbackGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/callback/google?code=abc&state=wrong', {
          method: 'GET',
          headers: { Cookie: '__Secure-mc_oauth=invalid_base64_payload' }
        }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe('https://meshcraft.pages.dev/?auth_error=invalid_state');
      expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0');
    });

    it('rejette un email Google non vérifié (email_verified=false) sans créer de compte', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const loginRes = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/google', { method: 'GET' }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      expect(loginRes.status).toBe(302);
      const authUrl = new URL(loginRes.headers.get('Location')!);
      const stateParam = authUrl.searchParams.get('state')!;
      const oauthCookiePair = extractSetCookiePair(loginRes.headers.get('Set-Cookie'));

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('oauth2.googleapis.com/token')) {
            return new Response(JSON.stringify({ access_token: 'g_tok' }), { status: 200 });
          }
          return new Response(
            JSON.stringify({ sub: 'g-1', email: 'unverified@example.org', email_verified: false }),
            { status: 200 }
          );
        })
      );

      const cbRes = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/google?code=code123&state=${encodeURIComponent(stateParam)}`,
          { method: 'GET', headers: { Cookie: oauthCookiePair } }
        ),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);

      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.get('Location')).toBe('https://meshcraft.pages.dev/?auth_error=unverified_email');
      expect(state.users).toHaveLength(0);
    });

    it('bootstrappe ADMIN_EMAILS en admin/approved, refuse la fusion Microsoft sans email vérifié, puis fusionne sur email_verified=true', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      // 1. Connexion Google avec un email de ADMIN_EMAILS
      const gLogin = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/google', { method: 'GET' }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      const gState = new URL(gLogin.headers.get('Location')!).searchParams.get('state')!;
      const gCookie = extractSetCookiePair(gLogin.headers.get('Set-Cookie'));

      let microsoftEmailVerified = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('oauth2.googleapis.com/token')) {
            return new Response(JSON.stringify({ access_token: 'g_admin_tok' }), { status: 200 });
          }
          if (url.includes('openidconnect.googleapis.com/v1/userinfo')) {
            return new Response(
              JSON.stringify({
                sub: 'google-owner-1',
                email: 'OWNER@CHU.FR',
                email_verified: true,
                name: 'Dr Owner'
              }),
              { status: 200 }
            );
          }
          if (url.includes('login.microsoftonline.com/common/oauth2/v2.0/token')) {
            return new Response(
              JSON.stringify({
                access_token: 'ms_tok',
                id_token: makeFakeJwt({
                  sub: 'ms-sub-owner-1',
                  email: 'owner@chu.fr',
                  name: 'Dr Owner MS',
                  email_verified: microsoftEmailVerified
                })
              }),
              { status: 200 }
            );
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        })
      );

      const gCb = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/google?code=c1&state=${encodeURIComponent(gState)}`,
          { method: 'GET', headers: { Cookie: gCookie } }
        ),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);

      expect(gCb.status).toBe(302);
      expect(gCb.headers.get('Location')).toBe('https://meshcraft.pages.dev/');
      expect(state.users).toHaveLength(1);
      expect(state.users[0].email).toBe('owner@chu.fr');
      expect(state.users[0].role).toBe('admin');
      expect(state.users[0].status).toBe('approved');
      expect(state.identities).toHaveLength(1);
      expect(state.identities[0].provider).toBe('google');

      // 2. Tentative Microsoft avec le MÊME email mais email_verified=false -> fusion refusée
      const msLogin1 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/microsoft', { method: 'GET' }),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);
      const msAuthUrl1 = new URL(msLogin1.headers.get('Location')!);
      expect(msAuthUrl1.origin + msAuthUrl1.pathname).toBe(
        'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
      );
      expect(msAuthUrl1.searchParams.get('scope')).toBe('openid profile email');
      const msState1 = msAuthUrl1.searchParams.get('state')!;
      const msCookie1 = extractSetCookiePair(msLogin1.headers.get('Set-Cookie'));

      const msCb1 = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/microsoft?code=c2&state=${encodeURIComponent(msState1)}`,
          { method: 'GET', headers: { Cookie: msCookie1 } }
        ),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);

      expect(msCb1.status).toBe(302);
      expect(msCb1.headers.get('Location')).toBe('https://meshcraft.pages.dev/?auth_error=unverified_email');
      expect(state.users).toHaveLength(1);
      expect(state.identities).toHaveLength(1);

      // 3. Connexion Microsoft avec email_verified=true -> rattachement automatique au compte existant
      microsoftEmailVerified = true;
      const msLogin2 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/microsoft', { method: 'GET' }),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);
      const msState2 = new URL(msLogin2.headers.get('Location')!).searchParams.get('state')!;
      const msCookie2 = extractSetCookiePair(msLogin2.headers.get('Set-Cookie'));

      const msCb2 = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/microsoft?code=c3&state=${encodeURIComponent(msState2)}`,
          { method: 'GET', headers: { Cookie: msCookie2 } }
        ),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);

      expect(msCb2.status).toBe(302);
      expect(msCb2.headers.get('Location')).toBe('https://meshcraft.pages.dev/');
      expect(state.users).toHaveLength(1);
      expect(state.identities).toHaveLength(2);
      expect(state.identities.map((i) => i.provider).sort()).toEqual(['google', 'microsoft']);
      expect(state.identities.every((i) => i.user_id === state.users[0].id)).toBe(true);
    });
  });

  describe('3. Administration (approbation, révocation immédiate & garde-fous anti-lockout)', () => {
    it('approuve un compte, journalise dans admin_audit_log, puis révoque avec effet immédiat (401 dès la requête suivante)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const adminToken = await seedUserWithSession(state, {
        id: 'admin-1',
        email: 'owner@chu.fr',
        role: 'admin',
        status: 'approved'
      });
      const targetToken = await seedUserWithSession(state, {
        id: 'user-target',
        email: 'thesard@chu.fr',
        role: 'user',
        status: 'pending'
      });

      // 1. Approbation par l'admin
      const approveRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/admin/users/user-target/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${adminToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'approve', note: 'Interne validé' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'user-target' }
      );
      expect(approveRes.status).toBe(200);
      expect(state.users.find((u) => u.id === 'user-target')?.status).toBe('approved');
      expect(state.auditLogs).toHaveLength(1);
      expect(state.auditLogs[0].action).toBe('approve');

      // L'utilisateur approuvé accède désormais aux routes protégées
      const allowedRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/reviews', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${targetToken}` }
        }),
        env,
        () => new Response('reviews-ok', { status: 200 })
      );
      expect(allowedRes.status).toBe(200);

      // 2. Révocation par l'admin -> supprime toutes les sessions D1 du compte ciblé
      const revokeRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/admin/users/user-target/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${adminToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'revoke', note: 'Fin de stage' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'user-target' }
      );
      expect(revokeRes.status).toBe(200);
      expect(state.users.find((u) => u.id === 'user-target')?.status).toBe('revoked');
      expect(state.sessions.some((s) => s.user_id === 'user-target')).toBe(false);
      expect(state.auditLogs).toHaveLength(2);
      expect(state.auditLogs[1].action).toBe('revoke');

      // Effet immédiat dès la requête suivante -> 401 session_invalid
      const afterRevokeRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/reviews', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${targetToken}` }
        }),
        env,
        () => new Response('should-never-reach')
      );
      expect(afterRevokeRes.status).toBe(401);
      expect(afterRevokeRes.headers.get(AUTH_ERROR_HEADER)).toBe('session_invalid');
    });

    it('bloque l auto-révocation et la révocation d un administrateur racine (ADMIN_EMAILS)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const admin1Token = await seedUserWithSession(state, {
        id: 'admin-1',
        email: 'owner@chu.fr',
        role: 'admin',
        status: 'approved'
      });
      await seedUserWithSession(state, {
        id: 'admin-2',
        email: 'supervisor@chu.fr',
        role: 'admin',
        status: 'approved'
      });

      // Auto-modification refusée (400)
      const selfRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/admin/users/admin-1/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${admin1Token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'revoke' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'admin-1' }
      );
      expect(selfRes.status).toBe(400);

      // Révocation du 2e admin racine refusée (403)
      const rootRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/admin/users/admin-2/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${admin1Token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'revoke' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'admin-2' }
      );
      expect(rootRes.status).toBe(403);
      expect(state.users.find((u) => u.id === 'admin-2')?.status).toBe('approved');
    });
  });

  describe('4. Préférences utilisateur (PUT /api/preferences & GET /api/auth/me) — Modèles verrouillés sur src/config/models.json', () => {
    it('met uniquement à jour locale, ignore toute surcharge fastModel/reasoningModel et force NULL en D1', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const token = await seedUserWithSession(state, {
        id: 'u-pref',
        email: 'doctor@chu.fr',
        role: 'user',
        status: 'approved'
      });

      const validFast = getBatchSafeModels()[0] ?? getDefaultFastModel();
      const validReasoning = getDefaultReasoningModel();

      // Mise à jour de locale avec tentative de surcharge de modèles -> modèles ignorés et forcés à null
      const okRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            locale: 'en',
            fastModel: validFast,
            reasoningModel: validReasoning
          })
        }),
        env,
        (ctx) => preferencesPut(ctx as never)
      );
      expect(okRes.status).toBe(200);
      const okJson = (await okRes.json()) as {
        preferences: { locale: string; fastModel: string | null; reasoningModel: string | null };
      };
      expect(okJson.preferences).toEqual({
        locale: 'en',
        fastModel: null,
        reasoningModel: null
      });
      const storedUser = state.users.find((u) => u.id === 'u-pref');
      expect(storedUser?.locale).toBe('en');
      expect(storedUser?.fast_model).toBeNull();
      expect(storedUser?.reasoning_model).toBeNull();

      // Une tentative d'écriture de modèles arbitraires/inconnus est ignorée (pas de persistance)
      const ignoredModelsRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            fastModel: validReasoning,
            reasoningModel: 'model-inexistant-999'
          })
        }),
        env,
        (ctx) => preferencesPut(ctx as never)
      );
      expect(ignoredModelsRes.status).toBe(200);
      const ignoredJson = (await ignoredModelsRes.json()) as {
        preferences: { locale: string; fastModel: string | null; reasoningModel: string | null };
      };
      expect(ignoredJson.preferences).toEqual({
        locale: 'en',
        fastModel: null,
        reasoningModel: null
      });
      expect(state.users.find((u) => u.id === 'u-pref')?.fast_model).toBeNull();
      expect(state.users.find((u) => u.id === 'u-pref')?.reasoning_model).toBeNull();

      // Rejet d'une langue invalide
      const badLocaleRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ locale: 'de' })
        }),
        env,
        (ctx) => preferencesPut(ctx as never)
      );
      expect(badLocaleRes.status).toBe(400);
    });

    it('neutralise une ancienne valeur D1 fast_model/reasoning_model sur GET /api/auth/me, PUT /api/preferences et côté client', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const token = await seedUserWithSession(state, {
        id: 'u-legacy-models',
        email: 'legacy@chu.fr',
        role: 'user',
        status: 'approved'
      });

      // Simule un ancien compte D1 ayant encore des préférences de modèles stockées avant verrouillage
      const altBatchModel = getBatchSafeModels().find((m) => m !== getDefaultFastModel()) ?? 'gpt-6-luna';
      state.users = state.users.map((u) =>
        u.id === 'u-legacy-models'
          ? {
              ...u,
              fast_model: altBatchModel,
              reasoning_model: 'gpt-6.2-sol'
            }
          : u
      );

      // GET /api/auth/me expose fastModel: null et reasoningModel: null malgré les colonnes D1 legacy
      const meRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: {
            Cookie: `__Host-mc_session=${token}`
          }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect(meRes.status).toBe(200);
      const meJson = (await meRes.json()) as {
        preferences: { locale: string; fastModel: string | null; reasoningModel: string | null };
      };
      expect(meJson.preferences).toEqual({
        locale: 'fr',
        fastModel: null,
        reasoningModel: null
      });

      // Même si le client tentait d'appliquer ces anciennes valeurs, models.json reste la seule source de vérité
      const clientSaved = saveAiConfig({
        fastModel: altBatchModel,
        reasoningModel: 'gpt-6.2-sol'
      });
      expect(clientSaved.fastModel).toBe(getDefaultFastModel());
      expect(clientSaved.reasoningModel).toBe(getDefaultReasoningModel());
      expect(getAiConfig().fastModel).toBe(getDefaultFastModel());
      expect(getAiConfig().reasoningModel).toBe(getDefaultReasoningModel());
      expect(resolveActiveModelForTask(clientSaved, 'fast')).toBe(getDefaultFastModel());
      expect(resolveActiveModelForTask(clientSaved, 'reasoning')).toBe(getDefaultReasoningModel());

      // Un PUT /api/preferences (ex. changement de langue) nettoie également les colonnes legacy en D1
      const putRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ locale: 'en' })
        }),
        env,
        (ctx) => preferencesPut(ctx as never)
      );
      expect(putRes.status).toBe(200);
      const cleanedUser = state.users.find((u) => u.id === 'u-legacy-models');
      expect(cleanedUser?.fast_model).toBeNull();
      expect(cleanedUser?.reasoning_model).toBeNull();
    });
  });

  describe('8. Lot 4a — pendingUsersCount, PATCH /api/auth/me/note & enrichissement GET /api/admin/users', () => {
    it('GET /api/auth/me expose pendingUsersCount uniquement pour role === admin (absent pour user standard)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const adminToken = await seedUserWithSession(state, {
        id: 'admin-me',
        email: 'admin1@chu.fr',
        role: 'admin',
        status: 'approved'
      });
      const userToken = await seedUserWithSession(state, {
        id: 'user-me',
        email: 'user@chu.fr',
        role: 'user',
        status: 'approved'
      });
      await seedUserWithSession(state, {
        id: 'pend-1',
        email: 'interne1@chu.fr',
        role: 'user',
        status: 'pending'
      });
      await seedUserWithSession(state, {
        id: 'pend-2',
        email: 'interne2@chu.fr',
        role: 'user',
        status: 'pending'
      });

      const adminRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${adminToken}` }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect(adminRes.status).toBe(200);
      const adminJson = (await adminRes.json()) as { pendingUsersCount?: number };
      expect(adminJson.pendingUsersCount).toBe(2);

      const userRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${userToken}` }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect(userRes.status).toBe(200);
      const userJson = (await userRes.json()) as Record<string, unknown>;
      expect('pendingUsersCount' in userJson).toBe(false);
    });

    it('PATCH /api/auth/me/note autorise uniquement les comptes pending, trimme, efface sur chaîne vide et rejette > 300 car.', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const pendingToken = await seedUserWithSession(state, {
        id: 'u-pend-note',
        email: 'these@chu.fr',
        role: 'user',
        status: 'pending'
      });
      const approvedToken = await seedUserWithSession(state, {
        id: 'u-app-note',
        email: 'doc@chu.fr',
        role: 'user',
        status: 'approved'
      });

      // 1. Succès sur pending avec trim
      const okRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me/note', {
          method: 'PATCH',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${pendingToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ note: '   Dr. Martin · CHU Rouen · Thèse cardiologie   ' })
        }),
        env,
        (ctx) => meNotePatch(ctx as never)
      );
      expect(okRes.status).toBe(200);
      const okJson = (await okRes.json()) as { ok: boolean; requestNote: string | null };
      expect(okJson.ok).toBe(true);
      expect(okJson.requestNote).toBe('Dr. Martin · CHU Rouen · Thèse cardiologie');

      // Vérifie que GET /api/auth/me retourne bien requestNote pré-remplie
      const meAfter = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${pendingToken}` }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      const meAfterJson = (await meAfter.json()) as { user: { requestNote: string | null } };
      expect(meAfterJson.user.requestNote).toBe('Dr. Martin · CHU Rouen · Thèse cardiologie');

      // 2. Rejet > 300 caractères -> 400
      const tooLongRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me/note', {
          method: 'PATCH',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${pendingToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ note: 'A'.repeat(301) })
        }),
        env,
        (ctx) => meNotePatch(ctx as never)
      );
      expect(tooLongRes.status).toBe(400);

      // 3. Chaîne vide autorisée -> efface la note (null)
      const clearRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me/note', {
          method: 'PATCH',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${pendingToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ note: '   ' })
        }),
        env,
        (ctx) => meNotePatch(ctx as never)
      );
      expect(clearRes.status).toBe(200);
      expect(((await clearRes.json()) as { requestNote: string | null }).requestNote).toBeNull();

      // 4. Compte non-pending (approved) -> 403
      const approvedRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me/note', {
          method: 'PATCH',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${approvedToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ note: 'Should be refused' })
        }),
        env,
        (ctx) => meNotePatch(ctx as never)
      );
      expect(approvedRes.status).toBe(403);
    });

    it('GET /api/admin/users retourne request_note, last_login_at et reviews_count (hors __active_draft__)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const adminToken = await seedUserWithSession(state, {
        id: 'admin-list',
        email: 'admin1@chu.fr',
        role: 'admin',
        status: 'approved'
      });
      await seedUserWithSession(state, {
        id: 'u-rich',
        email: 'interne@chu.fr',
        role: 'user',
        status: 'pending'
      });
      state.users = state.users.map((u) =>
        u.id === 'u-rich' ? { ...u, request_note: 'Interne DES Médecine Interne · CHU Lille' } : u
      );
      state.reviews.push(
        { id: 'rev-1', user_id: 'admin-list' },
        { id: 'rev-2', user_id: 'admin-list' },
        { id: '__active_draft__', user_id: 'admin-list' }
      );

      const res = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/admin/users', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${adminToken}` }
        }),
        env,
        (ctx) => adminUsersGet(ctx as never)
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        pendingCount: number;
        users: Array<{
          id: string;
          request_note: string | null;
          last_login_at: number | null;
          reviews_count: number;
        }>;
      };
      expect(body.pendingCount).toBe(1);

      const pendingUser = body.users.find((u) => u.id === 'u-rich');
      expect(pendingUser?.request_note).toBe('Interne DES Médecine Interne · CHU Lille');
      expect(typeof pendingUser?.last_login_at).toBe('number');
      expect(pendingUser?.reviews_count).toBe(0);

      const adminUser = body.users.find((u) => u.id === 'admin-list');
      expect(adminUser?.request_note).toBeNull();
      expect(typeof adminUser?.last_login_at).toBe('number');
      expect(adminUser?.reviews_count).toBe(2);
    });
  });

  describe('9. Lot 4b — Migration 0005, ORCID sans email, intent=link & DELETE /api/auth/identities/:provider', () => {
    it('vérifie le contrat SQL de migrations/0005_multi_oauth_identities.sql (email nullable, backfill Google -> user_identities, sauvegarde tables enfants)', () => {
      const sql = readFileSync(
        resolve(process.cwd(), 'migrations/0005_multi_oauth_identities.sql'),
        'utf-8'
      );
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS user_identities');
      expect(sql).toContain("CHECK (provider IN ('google', 'microsoft', 'orcid'))");
      expect(sql).toContain('UNIQUE (provider, provider_sub)');
      expect(sql).toContain('email TEXT UNIQUE COLLATE NOCASE');
      expect(sql).not.toMatch(/CREATE TABLE users_new[\s\S]*email TEXT NOT NULL/i);
      expect(sql).toContain('CREATE TABLE _bak_sessions AS SELECT * FROM sessions');
      expect(sql).toContain('CREATE TABLE _bak_reviews AS SELECT * FROM reviews');
      expect(sql).toContain('INSERT OR IGNORE INTO user_identities');
      expect(sql).toContain('FROM oauth_accounts o');

      expect(getOAuthLoginUrl('orcid')).toBe('/api/auth/login/orcid');
      expect(getOAuthLinkUrl('microsoft')).toBe('/api/auth/login/microsoft?intent=link');
      expect(computeUserInitials('Dr Marie Curie', null)).toBe('DC');
    });

    it('crée un compte pending via ORCID sans email, expose identities dans /api/auth/me et reconnecte sur le même user_id', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const loginRes = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid', { method: 'GET' }),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      expect(loginRes.status).toBe(302);
      const authUrl = new URL(loginRes.headers.get('Location')!);
      expect(authUrl.origin + authUrl.pathname).toBe('https://orcid.org/oauth/authorize');
      expect(authUrl.searchParams.get('scope')).toBe('/authenticate');
      expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
      const stateParam = authUrl.searchParams.get('state')!;
      const oauthCookie = extractSetCookiePair(loginRes.headers.get('Set-Cookie'));

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url === 'https://orcid.org/oauth/token') {
            return new Response(
              JSON.stringify({
                access_token: 'orcid_tok',
                token_type: 'bearer',
                orcid: '0000-0002-1825-0097',
                name: 'Dr Marie Curie'
              }),
              { status: 200 }
            );
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        })
      );

      const cbRes = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=or1&state=${encodeURIComponent(stateParam)}`,
          { method: 'GET', headers: { Cookie: oauthCookie } }
        ),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);

      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.get('Location')).toBe('https://meshcraft.pages.dev/');
      expect(state.users).toHaveLength(1);
      expect(state.users[0].email).toBeNull();
      expect(state.users[0].status).toBe('pending');
      expect(state.users[0].role).toBe('user');
      expect(state.users[0].display_name).toBe('Dr Marie Curie');
      expect(state.identities).toHaveLength(1);
      expect(state.identities[0]).toMatchObject({
        provider: 'orcid',
        provider_sub: '0000-0002-1825-0097',
        email: null,
        display_name: 'Dr Marie Curie'
      });

      // Vérifie GET /api/auth/me avec la session créée
      const setCookies = cbRes.headers.getSetCookie ? cbRes.headers.getSetCookie() : [];
      const sessionCookiePair =
        setCookies.find((c) => c.startsWith('__Host-mc_session='))?.split(';')[0] || '';
      expect(sessionCookiePair).toContain('__Host-mc_session=');

      const meRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: { Cookie: sessionCookiePair }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect(meRes.status).toBe(200);
      const meJson = (await meRes.json()) as {
        authenticated: boolean;
        availableProviders: string[];
        user: { email: string | null; status: string };
        identities: Array<{ provider: string; email: string | null; displayName: string | null }>;
      };
      expect(meJson.authenticated).toBe(true);
      expect(meJson.availableProviders).toEqual(['google', 'microsoft', 'orcid']);
      expect(meJson.user.email).toBeNull();
      expect(meJson.user.status).toBe('pending');
      expect(meJson.identities).toHaveLength(1);
      expect(meJson.identities[0]).toMatchObject({
        provider: 'orcid',
        email: null,
        displayName: 'Dr Marie Curie'
      });
    });

    it('gère intent=link (succès, refus si identité déjà prise par un autre compte, refus si non approuvé) et DELETE /api/auth/identities/:provider (anti-lockout)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      const tokenA = await seedUserWithSession(state, {
        id: 'user-a',
        email: 'alice@chu.fr',
        role: 'user',
        status: 'approved',
        provider: 'google',
        providerSub: 'g-alice'
      });
      const tokenB = await seedUserWithSession(state, {
        id: 'user-b',
        email: 'bob@chu.fr',
        role: 'user',
        status: 'approved',
        provider: 'google',
        providerSub: 'g-bob'
      });
      const tokenPending = await seedUserWithSession(state, {
        id: 'user-pend',
        email: 'pend@chu.fr',
        role: 'user',
        status: 'pending',
        provider: 'google',
        providerSub: 'g-pend'
      });

      // 1. Compte pending ne peut pas initier intent=link
      const pendLinkRes = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid?intent=link', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenPending}` }
        }),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      expect(pendLinkRes.status).toBe(302);
      expect(pendLinkRes.headers.get('Location')).toBe(
        'https://meshcraft.pages.dev/?link_error=auth_required&provider=orcid'
      );

      // 2. Utilisateur A approuvé lie son ORCID avec succès
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          if (String(input) === 'https://orcid.org/oauth/token') {
            return new Response(
              JSON.stringify({
                access_token: 'orcid_tok_alice',
                orcid: '0000-0001-9999-8888',
                name: 'Dr Alice'
              }),
              { status: 200 }
            );
          }
          throw new Error(`Unexpected fetch URL: ${String(input)}`);
        })
      );

      const linkStartA = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid?intent=link', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        }),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      const linkStateA = new URL(linkStartA.headers.get('Location')!).searchParams.get('state')!;
      const linkCookieA = extractSetCookiePair(linkStartA.headers.get('Set-Cookie'));

      const linkCbA = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=c-link-a&state=${encodeURIComponent(linkStateA)}`,
          {
            method: 'GET',
            headers: { Cookie: `__Host-mc_session=${tokenA}; ${linkCookieA}` }
          }
        ),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);

      expect(linkCbA.status).toBe(302);
      expect(linkCbA.headers.get('Location')).toBe('https://meshcraft.pages.dev/?linked=orcid');
      expect(state.identities.filter((i) => i.user_id === 'user-a').map((i) => i.provider).sort()).toEqual([
        'google',
        'orcid'
      ]);

      // 3. Utilisateur B tente de lier le MÊME ORCID -> refus propre (zéro fusion silencieuse)
      const linkStartB = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid?intent=link', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenB}` }
        }),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      const linkStateB = new URL(linkStartB.headers.get('Location')!).searchParams.get('state')!;
      const linkCookieB = extractSetCookiePair(linkStartB.headers.get('Set-Cookie'));

      const linkCbB = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=c-link-b&state=${encodeURIComponent(linkStateB)}`,
          {
            method: 'GET',
            headers: { Cookie: `__Host-mc_session=${tokenB}; ${linkCookieB}` }
          }
        ),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);

      expect(linkCbB.status).toBe(302);
      expect(linkCbB.headers.get('Location')).toBe(
        'https://meshcraft.pages.dev/?link_error=identity_already_linked&provider=orcid'
      );
      expect(state.identities.filter((i) => i.user_id === 'user-b').map((i) => i.provider)).toEqual(['google']);

      // 4. DELETE /api/auth/identities/orcid par user A (qui a 2 identités) -> 200 OK
      const unlinkOk = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/identities/orcid', {
          method: 'DELETE',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`
          }
        }),
        env,
        (ctx) => identityDelete(ctx as never),
        { provider: 'orcid' }
      );
      expect(unlinkOk.status).toBe(200);
      const unlinkOkJson = (await unlinkOk.json()) as { ok: boolean; identities: Array<{ provider: string }> };
      expect(unlinkOkJson.ok).toBe(true);
      expect(unlinkOkJson.identities.map((i) => i.provider)).toEqual(['google']);

      // 5. DELETE /api/auth/identities/google par user A (dernière identité restante) -> 400 cannot_unlink_last_identity
      const unlinkLast = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/identities/google', {
          method: 'DELETE',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`
          }
        }),
        env,
        (ctx) => identityDelete(ctx as never),
        { provider: 'google' }
      );
      expect(unlinkLast.status).toBe(400);
      expect(((await unlinkLast.json()) as { error: string }).error).toBe('cannot_unlink_last_identity');
      expect(state.identities.filter((i) => i.user_id === 'user-a')).toHaveLength(1);

      // 6. Providers non configurés masqués dans availableProviders
      const googleOnlyEnv = makeEnv(db, {
        MICROSOFT_CLIENT_ID: undefined,
        MICROSOFT_CLIENT_SECRET: undefined,
        ORCID_CLIENT_ID: undefined,
        ORCID_CLIENT_SECRET: undefined
      });
      const mePublic = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', { method: 'GET' }),
        googleOnlyEnv,
        (ctx) => meGet(ctx as never)
      );
      const mePublicJson = (await mePublic.json()) as { availableProviders: string[] };
      expect(mePublicJson.availableProviders).toEqual(['google']);
    });
  });

  describe('10. Alertes e-mail Brevo lors de la création initiale pending', () => {
    it('envoie une alerte Brevo multi-destinataires à la création initiale pending (Google & ORCID sans email) et jamais à la reconnexion ou au bootstrap admin', async () => {
      const { db, state } = createMockD1();
      await seedUserWithSession(state, {
        id: 'admin-db-1',
        email: 'admin1@chu.fr',
        role: 'admin',
        status: 'approved'
      });
      await seedUserWithSession(state, {
        id: 'admin-db-2',
        email: 'admin2@chu.fr',
        role: 'admin',
        status: 'approved'
      });

      const envWithExplicitList = makeEnv(db, {
        BREVO_API_KEY: 'xkeysib-test-secret-1234',
        BREVO_SENDER_EMAIL: 'noreply@meshcraft.fr',
        ADMIN_ALERT_EMAIL: '  chef1@chu.fr , chef2@chu.fr  '
      });

      const brevoCalls: Array<{
        headers: Headers;
        body: {
          sender: { name: string; email: string };
          to: Array<{ email: string }>;
          subject: string;
          htmlContent: string;
        };
      }> = [];

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === 'https://api.brevo.com/v3/smtp/email') {
            brevoCalls.push({
              headers: new Headers(init?.headers),
              body: JSON.parse(String(init?.body ?? '{}'))
            });
            return new Response(JSON.stringify({ messageId: '<msg-1>' }), { status: 201 });
          }
          if (url.includes('oauth2.googleapis.com/token')) {
            return new Response(JSON.stringify({ access_token: 'g_tok' }), { status: 200 });
          }
          if (url.includes('openidconnect.googleapis.com/v1/userinfo')) {
            return new Response(
              JSON.stringify({
                sub: 'g-new-pending-1',
                email: 'interne@chu-rouen.fr',
                email_verified: true,
                name: 'Dr Interne'
              }),
              { status: 200 }
            );
          }
          if (url === 'https://orcid.org/oauth/token') {
            return new Response(
              JSON.stringify({
                access_token: 'orcid_tok',
                orcid: '0000-0003-1111-2222',
                name: 'Dr Chercheur ORCID'
              }),
              { status: 200 }
            );
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        })
      );

      // 1. Création initiale Google (pending) -> envoi aux 2 destinataires ADMIN_ALERT_EMAIL + log status
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const gLogin1 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/google', { method: 'GET' }),
        env: envWithExplicitList,
        params: { provider: 'google' },
        data: {}
      } as never);
      const gState1 = new URL(gLogin1.headers.get('Location')!).searchParams.get('state')!;
      const gCookie1 = extractSetCookiePair(gLogin1.headers.get('Set-Cookie'));

      const gCb1 = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/google?code=c-g1&state=${encodeURIComponent(gState1)}`,
          { method: 'GET', headers: { Cookie: gCookie1 } }
        ),
        env: envWithExplicitList,
        params: { provider: 'google' },
        data: {}
      } as never);

      expect(gCb1.status).toBe(302);
      expect(gCb1.headers.get('Location')).toBe('https://meshcraft.pages.dev/');

      expect(brevoCalls).toHaveLength(1);
      expect(logSpy).toHaveBeenCalledWith('[brevo-alert] status:', 201);
      expect(brevoCalls[0].headers.get('api-key')).toBe('xkeysib-test-secret-1234');
      expect(brevoCalls[0].headers.get('Content-Type')).toBe('application/json');
      expect(brevoCalls[0].headers.get('Accept')).toBe('application/json');
      expect(brevoCalls[0].headers.get('User-Agent')).toBe('MeSHcraft-Studio/1.0');
      expect(brevoCalls[0].body.sender).toEqual({
        name: 'MeSHcraft Studio',
        email: 'noreply@meshcraft.fr'
      });
      expect(brevoCalls[0].body.to).toEqual([
        { email: 'chef1@chu.fr' },
        { email: 'chef2@chu.fr' }
      ]);
      expect(brevoCalls[0].body.subject).toBe("[MeSHcraft Studio] Nouvelle demande d'accès");
      expect(brevoCalls[0].body.htmlContent).toContain('Dr Interne');
      expect(brevoCalls[0].body.htmlContent).toContain('google');
      expect(brevoCalls[0].body.htmlContent).toContain('interne@chu-rouen.fr');
      expect(brevoCalls[0].body.htmlContent).toContain('https://meshcraft.pages.dev');

      // 2. Reconnexion du MÊME utilisateur toujours en statut pending -> AUCUN nouvel envoi Brevo
      const gLogin2 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/google', { method: 'GET' }),
        env: envWithExplicitList,
        params: { provider: 'google' },
        data: {}
      } as never);
      const gState2 = new URL(gLogin2.headers.get('Location')!).searchParams.get('state')!;
      const gCookie2 = extractSetCookiePair(gLogin2.headers.get('Set-Cookie'));

      const gCb2 = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/google?code=c-g2&state=${encodeURIComponent(gState2)}`,
          { method: 'GET', headers: { Cookie: gCookie2 } }
        ),
        env: envWithExplicitList,
        params: { provider: 'google' },
        data: {}
      } as never);

      expect(gCb2.status).toBe(302);
      expect(brevoCalls).toHaveLength(1);

      // 3. Création initiale ORCID sans email (fallback D1 sans ADMIN_ALERT_EMAIL -> 2 admins approuvés en D1)
      const envFallbackD1 = makeEnv(db, {
        BREVO_API_KEY: 'xkeysib-test-secret-1234',
        BREVO_SENDER_EMAIL: 'noreply@meshcraft.fr',
        ADMIN_ALERT_EMAIL: undefined
      });
      const orLogin = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid', { method: 'GET' }),
        env: envFallbackD1,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      const orState = new URL(orLogin.headers.get('Location')!).searchParams.get('state')!;
      const orCookie = extractSetCookiePair(orLogin.headers.get('Set-Cookie'));

      const orCb = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=c-or1&state=${encodeURIComponent(orState)}`,
          { method: 'GET', headers: { Cookie: orCookie } }
        ),
        env: envFallbackD1,
        params: { provider: 'orcid' },
        data: {}
      } as never);

      expect(orCb.status).toBe(302);

      expect(brevoCalls).toHaveLength(2);
      expect(brevoCalls[1].body.to).toEqual([
        { email: 'admin1@chu.fr' },
        { email: 'admin2@chu.fr' }
      ]);
      expect(brevoCalls[1].body.htmlContent).toContain('Dr Chercheur ORCID');
      expect(brevoCalls[1].body.htmlContent).toContain('orcid');
      expect(brevoCalls[1].body.htmlContent).toContain('Aucun email (compte ORCID)');
    });

    it('n envoie aucun appel Brevo si BREVO_API_KEY ou BREVO_SENDER_EMAIL est absent et journalise [brevo-alert] skipped:', async () => {
      const { db } = createMockD1();
      const envNoSender = makeEnv(db, {
        BREVO_API_KEY: 'xkeysib-only-key',
        BREVO_SENDER_EMAIL: undefined,
        ADMIN_ALERT_EMAIL: 'admin@chu.fr'
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://orcid.org/oauth/token') {
          return new Response(
            JSON.stringify({ access_token: 'tok', orcid: '0000-0001-0000-0001', name: 'Dr NoAlert' }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      vi.stubGlobal('fetch', fetchSpy);

      const loginRes = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid', { method: 'GET' }),
        env: envNoSender,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      const stateParam = new URL(loginRes.headers.get('Location')!).searchParams.get('state')!;
      const oauthCookie = extractSetCookiePair(loginRes.headers.get('Set-Cookie'));

      const cbRes = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=c1&state=${encodeURIComponent(stateParam)}`,
          { method: 'GET', headers: { Cookie: oauthCookie } }
        ),
        env: envNoSender,
        params: { provider: 'orcid' },
        data: {}
      } as never);

      expect(cbRes.status).toBe(302);
      expect(warnSpy).toHaveBeenCalledWith('[brevo-alert] skipped:', 'missing_sender_email');
      const brevoInvocations = fetchSpy.mock.calls.filter(
        ([u]) => String(u) === 'https://api.brevo.com/v3/smtp/email'
      );
      expect(brevoInvocations).toHaveLength(0);
    });

    it('ne bloque jamais la redirection OAuth si Brevo renvoie 500 ou rejette la promesse réseau', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db, {
        BREVO_API_KEY: 'xkeysib-err-secret',
        BREVO_SENDER_EMAIL: 'noreply@meshcraft.fr',
        ADMIN_ALERT_EMAIL: 'admin@chu.fr'
      });
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // Cas 1 : HTTP 500 Brevo
      const fetch500Mock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://orcid.org/oauth/token') {
          return new Response(
            JSON.stringify({ access_token: 'tok', orcid: '0000-0001-5000-0001', name: 'Dr FiveHundred' }),
            { status: 200 }
          );
        }
        if (url === 'https://api.brevo.com/v3/smtp/email') {
          return new Response('Internal Brevo Error', { status: 500 });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      vi.stubGlobal('fetch', fetch500Mock);

      const l1 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid', { method: 'GET' }),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      const s1 = new URL(l1.headers.get('Location')!).searchParams.get('state')!;
      const c1 = extractSetCookiePair(l1.headers.get('Set-Cookie'));

      const cb1 = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=c500&state=${encodeURIComponent(s1)}`,
          { method: 'GET', headers: { Cookie: c1 } }
        ),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);

      expect(cb1.status).toBe(302);
      expect(cb1.headers.get('Location')).toBe('https://meshcraft.pages.dev/');
      expect(
        fetch500Mock.mock.calls.some(([url]) => String(url) === 'https://api.brevo.com/v3/smtp/email')
      ).toBe(true);
      expect(state.users).toHaveLength(1);
      expect(consoleErrorSpy).toHaveBeenCalled();

      // Cas 2 : rejet réseau Brevo
      const fetchNetErrMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://orcid.org/oauth/token') {
          return new Response(
            JSON.stringify({ access_token: 'tok', orcid: '0000-0001-5000-0002', name: 'Dr NetErr' }),
            { status: 200 }
          );
        }
        if (url === 'https://api.brevo.com/v3/smtp/email') {
          throw new Error('Network unreachable');
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });
      vi.stubGlobal('fetch', fetchNetErrMock);

      const l2 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid', { method: 'GET' }),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      const s2 = new URL(l2.headers.get('Location')!).searchParams.get('state')!;
      const c2 = extractSetCookiePair(l2.headers.get('Set-Cookie'));

      const cb2 = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=cnet&state=${encodeURIComponent(s2)}`,
          { method: 'GET', headers: { Cookie: c2 } }
        ),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);

      expect(cb2.status).toBe(302);
      expect(cb2.headers.get('Location')).toBe('https://meshcraft.pages.dev/');
      expect(
        fetchNetErrMock.mock.calls.some(([url]) => String(url) === 'https://api.brevo.com/v3/smtp/email')
      ).toBe(true);
      expect(state.users).toHaveLength(2);
    });
  });

  describe('11. Cookie d état OAuth (Path=/, Max-Age=600, exp, alignement d origine & logs invalid state)', () => {
    it('pose le cookie OAuth avec Path=/, Max-Age=600, HttpOnly, SameSite=Lax (+ Secure en HTTPS) et aligne l origine avant de poser le cookie', async () => {
      const { db } = createMockD1();
      const env = makeEnv(db);

      // 1. Requête sur un autre hôte (ex. www. ou preview) alors que APP_ORIGIN=https://meshcraft.pages.dev
      // -> redirige d'abord vers l'origine canonique SANS poser de cookie sur le mauvais hôte
      const mismatchRes = await loginGet({
        request: new Request('https://www.meshcraft.pages.dev/api/auth/login/google', { method: 'GET' }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      expect(mismatchRes.status).toBe(302);
      expect(mismatchRes.headers.get('Location')).toBe('https://meshcraft.pages.dev/api/auth/login/google');
      expect(mismatchRes.headers.get('Set-Cookie')).toBeNull();

      // 2. Requête sur l'origine canonique HTTPS -> cookie __Secure-mc_oauth avec Path=/ et Max-Age=600
      const httpsRes = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/google', { method: 'GET' }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      expect(httpsRes.status).toBe(302);
      const httpsCookie = httpsRes.headers.get('Set-Cookie') ?? '';
      expect(httpsCookie).toContain('__Secure-mc_oauth=');
      expect(httpsCookie).toContain('Path=/');
      expect(httpsCookie).not.toContain('Path=/api/auth');
      expect(httpsCookie).toContain('Max-Age=600');
      expect(httpsCookie).toContain('HttpOnly');
      expect(httpsCookie).toContain('SameSite=Lax');
      expect(httpsCookie).toContain('Secure');

      // 3. Requête HTTP locale -> cookie mc_oauth sans attribut Secure, Path=/ et Max-Age=600
      const localEnv = makeEnv(db, { APP_ORIGIN: 'http://127.0.0.1:8788' });
      const httpRes = await loginGet({
        request: new Request('http://127.0.0.1:8788/api/auth/login/google', { method: 'GET' }),
        env: localEnv,
        params: { provider: 'google' },
        data: {}
      } as never);
      expect(httpRes.status).toBe(302);
      const httpCookie = httpRes.headers.get('Set-Cookie') ?? '';
      expect(httpCookie).toContain('mc_oauth=');
      expect(httpCookie).toContain('Path=/');
      expect(httpCookie).toContain('Max-Age=600');
      expect(httpCookie).toContain('HttpOnly');
      expect(httpCookie).toContain('SameSite=Lax');
      expect(httpCookie).not.toContain('Secure');
    });

    it('journalise console.warn([auth-callback] invalid state:, reason) pour missing_cookie, expired, state_mismatch et provider_mismatch', async () => {
      const { db } = createMockD1();
      const env = makeEnv(db);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      // 1. missing_cookie
      const rMissing = await callbackGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/callback/google?code=abc&state=xyz', {
          method: 'GET'
        }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      expect(rMissing.status).toBe(302);
      expect(rMissing.headers.get('Location')).toBe('https://meshcraft.pages.dev/?auth_error=invalid_state');
      expect(warnSpy).toHaveBeenCalledWith(
        '[auth-callback] invalid state:',
        'missing_cookie',
        expect.objectContaining({ provider: 'google' })
      );

      // 2. expired (payload signé avec exp dépassé)
      warnSpy.mockClear();
      const expiredCookieVal = await signOAuthStateCookie(
        {
          provider: 'google',
          state: 'st-exp-1',
          codeVerifier: 'v'.repeat(32),
          intent: 'login',
          exp: Date.now() - 5_000
        },
        getOAuthCookieSigningSecret(env, 'google')
      );
      const rExpired = await callbackGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/callback/google?code=abc&state=st-exp-1', {
          method: 'GET',
          headers: { Cookie: `__Secure-mc_oauth=${expiredCookieVal}` }
        }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      expect(rExpired.status).toBe(302);
      expect(warnSpy).toHaveBeenCalledWith(
        '[auth-callback] invalid state:',
        'expired',
        expect.objectContaining({ provider: 'google' })
      );

      // 3. state_mismatch
      warnSpy.mockClear();
      const validCookieVal = await signOAuthStateCookie(
        {
          provider: 'google',
          state: 'expected-state-value',
          codeVerifier: 'v'.repeat(32),
          intent: 'login',
          exp: Date.now() + 600_000
        },
        getOAuthCookieSigningSecret(env, 'google')
      );
      const rMismatch = await callbackGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/callback/google?code=abc&state=wrong-state', {
          method: 'GET',
          headers: { Cookie: `__Secure-mc_oauth=${validCookieVal}` }
        }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      expect(rMismatch.status).toBe(302);
      expect(warnSpy).toHaveBeenCalledWith(
        '[auth-callback] invalid state:',
        'state_mismatch',
        expect.objectContaining({ provider: 'google' })
      );

      // 4. provider_mismatch (cookie signé avec VAULT_MASTER_KEY pour microsoft, rejoué sur callback google)
      warnSpy.mockClear();
      const envVault = makeEnv(db, { VAULT_MASTER_KEY: 'test-shared-hmac-secret-key-32-bytes!' });
      const msCookieVal = await signOAuthStateCookie(
        {
          provider: 'microsoft',
          state: 'shared-st',
          codeVerifier: 'v'.repeat(32),
          intent: 'login',
          exp: Date.now() + 600_000
        },
        getOAuthCookieSigningSecret(envVault, 'microsoft')
      );
      const rProv = await callbackGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/callback/google?code=abc&state=shared-st', {
          method: 'GET',
          headers: { Cookie: `__Secure-mc_oauth=${msCookieVal}` }
        }),
        env: envVault,
        params: { provider: 'google' },
        data: {}
      } as never);
      expect(rProv.status).toBe(302);
      expect(warnSpy).toHaveBeenCalledWith(
        '[auth-callback] invalid state:',
        'provider_mismatch',
        expect.objectContaining({ provider: 'google' })
      );
    });
  });

  describe('12. E-mail transactionnel Brevo lors de l approbation administrateur (admin/users/:id/status)', () => {
    it('envoie l e-mail Brevo uniquement sur pending -> approved (pas sur approved -> approved ni pending -> rejected)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db, {
        APP_ORIGIN: 'https://meshcraft-studio.pages.dev',
        BREVO_API_KEY: 'xkeysib-approval-secret-9999',
        BREVO_SENDER_EMAIL: 'noreply@meshcraft.fr'
      });

      const adminToken = await seedUserWithSession(state, {
        id: 'admin-app',
        email: 'owner@chu.fr',
        role: 'admin',
        status: 'approved'
      });
      await seedUserWithSession(state, {
        id: 'u-pending-1',
        email: 'interne.cardio@chu.fr',
        role: 'user',
        status: 'pending'
      });
      await seedUserWithSession(state, {
        id: 'u-pending-2',
        email: 'refuse@chu.fr',
        role: 'user',
        status: 'pending'
      });
      await seedUserWithSession(state, {
        id: 'u-orcid-noemail',
        email: null,
        role: 'user',
        status: 'pending',
        provider: 'orcid'
      });

      const brevoCalls: Array<{
        headers: Headers;
        body: {
          sender: { name: string; email: string };
          to: Array<{ email: string; name?: string }>;
          replyTo?: { email: string };
          subject: string;
          textContent?: string;
          htmlContent: string;
        };
      }> = [];
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === 'https://api.brevo.com/v3/smtp/email') {
            brevoCalls.push({
              headers: new Headers(init?.headers),
              body: JSON.parse(String(init?.body ?? '{}'))
            });
            return new Response(JSON.stringify({ messageId: '<approved-1>' }), { status: 201 });
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        })
      );

      // 1. pending -> approved : e-mail envoyé + emailSent: true
      const approveRes = await runThroughMiddleware(
        new Request('https://meshcraft-studio.pages.dev/api/admin/users/u-pending-1/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft-studio.pages.dev',
            Cookie: `__Host-mc_session=${adminToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'approve' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'u-pending-1' }
      );
      expect(approveRes.status).toBe(200);
      const approveJson = (await approveRes.json()) as { ok: boolean; emailSent: boolean };
      expect(approveJson.ok).toBe(true);
      expect(approveJson.emailSent).toBe(true);
      expect(brevoCalls).toHaveLength(1);
      expect(logSpy).toHaveBeenCalledWith('[brevo-approval] status:', 201);
      expect(brevoCalls[0].headers.get('api-key')).toBe('xkeysib-approval-secret-9999');
      expect(brevoCalls[0].body.sender).toEqual({
        name: 'MeSHcraft Studio',
        email: 'noreply@meshcraft.fr'
      });
      expect(brevoCalls[0].body.to).toEqual([
        { email: 'interne.cardio@chu.fr', name: 'interne.cardio' }
      ]);
      expect(brevoCalls[0].body.replyTo).toEqual({ email: 'owner@chu.fr' });
      expect(brevoCalls[0].body.subject).toBe('[MeSHcraft Studio] Votre accès a été validé');
      expect(brevoCalls[0].body.textContent).toContain('https://meshcraft-studio.pages.dev');
      expect(brevoCalls[0].body.htmlContent).toContain('https://meshcraft-studio.pages.dev');

      // 2. approved -> approved : aucun nouvel e-mail + emailSent: false
      const reApproveRes = await runThroughMiddleware(
        new Request('https://meshcraft-studio.pages.dev/api/admin/users/u-pending-1/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft-studio.pages.dev',
            Cookie: `__Host-mc_session=${adminToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'approve' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'u-pending-1' }
      );
      expect(reApproveRes.status).toBe(200);
      expect(((await reApproveRes.json()) as { emailSent: boolean }).emailSent).toBe(false);
      expect(brevoCalls).toHaveLength(1);

      // 3. pending -> rejected : aucun e-mail + emailSent: false
      const rejectRes = await runThroughMiddleware(
        new Request('https://meshcraft-studio.pages.dev/api/admin/users/u-pending-2/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft-studio.pages.dev',
            Cookie: `__Host-mc_session=${adminToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'reject', note: 'Hors périmètre' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'u-pending-2' }
      );
      expect(rejectRes.status).toBe(200);
      expect(((await rejectRes.json()) as { emailSent: boolean }).emailSent).toBe(false);
      expect(brevoCalls).toHaveLength(1);

      // 4. pending -> approved sur compte ORCID sans email : aucun appel Brevo + emailSent: false
      const orcidRes = await runThroughMiddleware(
        new Request('https://meshcraft-studio.pages.dev/api/admin/users/u-orcid-noemail/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft-studio.pages.dev',
            Cookie: `__Host-mc_session=${adminToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'approve' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'u-orcid-noemail' }
      );
      expect(orcidRes.status).toBe(200);
      expect(((await orcidRes.json()) as { emailSent: boolean }).emailSent).toBe(false);
      expect(brevoCalls).toHaveLength(1);
    });

    it('valide bien le compte en D1 (200 OK, emailSent: false) si l API Brevo échoue en 500 ou rejette la promesse', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db, {
        APP_ORIGIN: 'https://meshcraft-studio.pages.dev',
        BREVO_API_KEY: 'xkeysib-fail-secret-4242',
        BREVO_SENDER_EMAIL: 'noreply@meshcraft.fr'
      });

      const adminToken = await seedUserWithSession(state, {
        id: 'admin-fail',
        email: 'owner@chu.fr',
        role: 'admin',
        status: 'approved'
      });
      await seedUserWithSession(state, {
        id: 'u-fail-500',
        email: 'u500@chu.fr',
        role: 'user',
        status: 'pending'
      });
      await seedUserWithSession(state, {
        id: 'u-fail-net',
        email: 'unet@chu.fr',
        role: 'user',
        status: 'pending'
      });

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'log').mockImplementation(() => {});

      // Cas 1 : Brevo HTTP 500 avec écho de la clé -> doit rester 200 OK, emailSent: false et clé masquée
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('Brevo error with xkeysib-fail-secret-4242', { status: 500 }))
      );

      const res500 = await runThroughMiddleware(
        new Request('https://meshcraft-studio.pages.dev/api/admin/users/u-fail-500/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft-studio.pages.dev',
            Cookie: `__Host-mc_session=${adminToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'approve' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'u-fail-500' }
      );
      expect(res500.status).toBe(200);
      const json500 = (await res500.json()) as { ok: boolean; emailSent: boolean; user: { status: string } };
      expect(json500.ok).toBe(true);
      expect(json500.emailSent).toBe(false);
      expect(json500.user.status).toBe('approved');
      expect(state.users.find((u) => u.id === 'u-fail-500')?.status).toBe('approved');
      const logged500 = errorSpy.mock.calls.map((args) => args.join(' ')).join('\n');
      expect(logged500).toContain('[brevo-approval] error:');
      expect(logged500).not.toContain('xkeysib-fail-secret-4242');

      // Cas 2 : Rejet réseau / timeout Brevo -> 200 OK, emailSent: false, D1 bien validé
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new Error('AbortError: timeout');
        })
      );

      const resNet = await runThroughMiddleware(
        new Request('https://meshcraft-studio.pages.dev/api/admin/users/u-fail-net/status', {
          method: 'POST',
          headers: {
            Origin: 'https://meshcraft-studio.pages.dev',
            Cookie: `__Host-mc_session=${adminToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ action: 'approve' })
        }),
        env,
        (ctx) => adminStatusPost(ctx as never),
        { id: 'u-fail-net' }
      );
      expect(resNet.status).toBe(200);
      const jsonNet = (await resNet.json()) as { ok: boolean; emailSent: boolean; user: { status: string } };
      expect(jsonNet.ok).toBe(true);
      expect(jsonNet.emailSent).toBe(false);
      expect(jsonNet.user.status).toBe('approved');
      expect(state.users.find((u) => u.id === 'u-fail-net')?.status).toBe('approved');
    });
  });

  describe('13. Lot 1 Pré-testeurs — Anti Pre-Account Takeover Microsoft, xms_edov, __Host- strict, atomic unlink & garde-fous admin', () => {
    it('P0-1 : empêche le Pre-Account Takeover et l élévation Admin par squattage d un email Microsoft non vérifié', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db, {
        ADMIN_EMAILS: 'root-admin@chu.fr',
        BREVO_API_KEY: 'xkeysib-test-takeover',
        BREVO_SENDER_EMAIL: 'noreply@meshcraft.example',
        ADMIN_ALERT_EMAIL: 'sec@chu.fr'
      });

      const brevoHtmlPayloads: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('login.microsoftonline.com/common/oauth2/v2.0/token')) {
            return new Response(
              JSON.stringify({
                access_token: 'ms-atk-tok',
                id_token: makeFakeJwt({
                  sub: 'ms-attacker-sub',
                  email: 'root-admin@chu.fr',
                  name: 'Attacker Entra'
                })
              }),
              { status: 200 }
            );
          }
          if (url === 'https://api.brevo.com/v3/smtp/email') {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { htmlContent?: string };
            brevoHtmlPayloads.push(parsed.htmlContent ?? '');
            return new Response(JSON.stringify({ messageId: '<ok>' }), { status: 201 });
          }
          if (url === 'https://oauth2.googleapis.com/token') {
            return new Response(JSON.stringify({ access_token: 'g-victim-tok' }), { status: 200 });
          }
          if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
            return new Response(
              JSON.stringify({
                sub: 'g-victim-sub',
                email: 'root-admin@chu.fr',
                email_verified: true,
                name: 'True Root Admin'
              }),
              { status: 200 }
            );
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        })
      );

      // 1. L'attaquant se connecte en premier via Microsoft avec email non vérifié = ADMIN_EMAILS
      const msLogin = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/microsoft', { method: 'GET' }),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);
      const msState = new URL(msLogin.headers.get('Location')!).searchParams.get('state')!;
      const msCookie = extractSetCookiePair(msLogin.headers.get('Set-Cookie'));

      const msCb = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/microsoft?code=atk&state=${encodeURIComponent(msState)}`,
          { method: 'GET', headers: { Cookie: msCookie } }
        ),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);

      expect(msCb.status).toBe(302);
      expect(state.users).toHaveLength(1);
      const attackerUser = state.users[0];
      expect(attackerUser.email).toBeNull();
      expect(attackerUser.role).toBe('user');
      expect(attackerUser.status).toBe('pending');
      expect(state.identities[0].email).toBeNull();
      expect(brevoHtmlPayloads).toHaveLength(1);
      expect(brevoHtmlPayloads[0]).toContain('Aucun email vérifié');
      expect(brevoHtmlPayloads[0]).not.toContain('root-admin@chu.fr');

      // 2. La vraie administratrice se connecte ensuite via Google (email_verified=true)
      const gLogin = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/google', { method: 'GET' }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      const gState = new URL(gLogin.headers.get('Location')!).searchParams.get('state')!;
      const gCookie = extractSetCookiePair(gLogin.headers.get('Set-Cookie'));

      const gCb = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/google?code=vic&state=${encodeURIComponent(gState)}`,
          { method: 'GET', headers: { Cookie: gCookie } }
        ),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);

      expect(gCb.status).toBe(302);
      expect(state.users).toHaveLength(2);
      const victimUser = state.users.find((u) => u.email === 'root-admin@chu.fr');
      expect(victimUser).toBeDefined();
      expect(victimUser!.id).not.toBe(attackerUser.id);
      expect(victimUser!.role).toBe('admin');
      expect(victimUser!.status).toBe('approved');
      // L'attaquant reste isolé, pending et non-admin
      const reloadedAttacker = state.users.find((u) => u.id === attackerUser.id)!;
      expect(reloadedAttacker.role).toBe('user');
      expect(reloadedAttacker.status).toBe('pending');
      expect(state.identities.filter((i) => i.user_id === attackerUser.id)).toHaveLength(1);
    });

    it('P1-5 : accepte xms_edov="1" (chaîne Entra ID) sur idClaims.email et n attribue jamais emailVerified à preferred_username', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      // Cas A : Entra ID avec xms_edov: "1" en chaîne -> emailVerified=true
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('login.microsoftonline.com/common/oauth2/v2.0/token')) {
            return new Response(
              JSON.stringify({
                access_token: 'ms-tok-1',
                id_token: makeFakeJwt({
                  sub: 'ms-entra-1',
                  email: 'dr.entra@chu.fr',
                  xms_edov: '1',
                  name: 'Dr Entra'
                })
              }),
              { status: 200 }
            );
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        })
      );

      const l1 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/microsoft', { method: 'GET' }),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);
      const s1 = new URL(l1.headers.get('Location')!).searchParams.get('state')!;
      const c1 = extractSetCookiePair(l1.headers.get('Set-Cookie'));
      const cb1 = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/microsoft?code=c1&state=${encodeURIComponent(s1)}`,
          { method: 'GET', headers: { Cookie: c1 } }
        ),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);

      expect(cb1.status).toBe(302);
      expect(state.users).toHaveLength(1);
      expect(state.users[0].email).toBe('dr.entra@chu.fr');

      // Cas B : preferred_username seul (sans idClaims.email) + userInfo.email_verified=true sans userInfo.email
      // -> preferred_username NE DOIT JAMAIS hériter de email_verified=true
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('login.microsoftonline.com/common/oauth2/v2.0/token')) {
            return new Response(
              JSON.stringify({
                access_token: 'ms-tok-2',
                id_token: makeFakeJwt({
                  sub: 'ms-pref-only',
                  preferred_username: 'spoofed-upn@chu.fr',
                  name: 'UPN Only'
                })
              }),
              { status: 200 }
            );
          }
          if (url === 'https://graph.microsoft.com/oidc/userinfo') {
            return new Response(JSON.stringify({ sub: 'ms-pref-only', email_verified: true }), {
              status: 200
            });
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        })
      );

      const l2 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/microsoft', { method: 'GET' }),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);
      const s2 = new URL(l2.headers.get('Location')!).searchParams.get('state')!;
      const c2 = extractSetCookiePair(l2.headers.get('Set-Cookie'));
      const cb2 = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/microsoft?code=c2&state=${encodeURIComponent(s2)}`,
          { method: 'GET', headers: { Cookie: c2 } }
        ),
        env,
        params: { provider: 'microsoft' },
        data: {}
      } as never);

      expect(cb2.status).toBe(302);
      expect(state.users).toHaveLength(2);
      expect(state.users[1].email).toBeNull();
    });

    it('P1-1 : impose strictement __Host-mc_session en HTTPS tout en préservant mc_session sur HTTP local', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);
      const token = await seedUserWithSession(state, {
        id: 'u-cookie-strict',
        email: 'strict@chu.fr',
        status: 'approved'
      });

      // HTTPS avec cookie non-__Host- -> refusé (authenticated: false)
      const httpsPlainRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: { Cookie: `mc_session=${token}` }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect(httpsPlainRes.status).toBe(200);
      expect((await httpsPlainRes.json()) as { authenticated: boolean }).toMatchObject({
        authenticated: false
      });

      // HTTPS avec __Host-mc_session -> accepté
      const httpsHostRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${token}` }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect((await httpsHostRes.json()) as { authenticated: boolean }).toMatchObject({
        authenticated: true
      });

      // HTTP dev local (http://127.0.0.1:8788) avec mc_session -> accepté
      const localHttpRes = await runThroughMiddleware(
        new Request('http://127.0.0.1:8788/api/auth/me', {
          method: 'GET',
          headers: { Cookie: `mc_session=${token}` }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect((await localHttpRes.json()) as { authenticated: boolean }).toMatchObject({
        authenticated: true
      });
    });

    it('P1-4 : empêche le déliement concurrent de la dernière identité OAuth (SQL atomique + meta.changes)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);
      const token = await seedUserWithSession(state, {
        id: 'u-race-unlink',
        email: 'race@chu.fr',
        status: 'approved'
      });
      state.identities.push(
        {
          id: 'id-race-g',
          user_id: 'u-race-unlink',
          provider: 'google',
          provider_sub: 'g-race',
          email: 'race@chu.fr',
          display_name: 'Dr Race',
          created_at: new Date().toISOString()
        },
        {
          id: 'id-race-o',
          user_id: 'u-race-unlink',
          provider: 'orcid',
          provider_sub: '0000-0001-9999-0001',
          email: null,
          display_name: 'Dr Race',
          created_at: new Date().toISOString()
        }
      );

      // Deux DELETE simultanés (google et orcid) : exactement 1 réussit (200), l'autre échoue (400 cannot_unlink_last_identity)
      const [resG, resO] = await Promise.all([
        runThroughMiddleware(
          new Request('https://meshcraft.pages.dev/api/auth/identities/google', {
            method: 'DELETE',
            headers: {
              Origin: 'https://meshcraft.pages.dev',
              Cookie: `__Host-mc_session=${token}`
            }
          }),
          env,
          (ctx) => identityDelete(ctx as never),
          { provider: 'google' }
        ),
        runThroughMiddleware(
          new Request('https://meshcraft.pages.dev/api/auth/identities/orcid', {
            method: 'DELETE',
            headers: {
              Origin: 'https://meshcraft.pages.dev',
              Cookie: `__Host-mc_session=${token}`
            }
          }),
          env,
          (ctx) => identityDelete(ctx as never),
          { provider: 'orcid' }
        )
      ]);

      const statuses = [resG.status, resO.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 400]);
      const failedRes = resG.status === 400 ? resG : resO;
      const failedJson = (await failedRes.json()) as { error: string };
      expect(failedJson.error).toBe('cannot_unlink_last_identity');
      expect(state.identities.filter((i) => i.user_id === 'u-race-unlink')).toHaveLength(1);
    });

    it('intent=link : rejette session_mismatch inter-utilisateurs et provider_already_linked pour un même fournisseur', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);
      const tokenA = await seedUserWithSession(state, {
        id: 'u-link-a',
        email: 'a@chu.fr',
        status: 'approved'
      });
      const tokenB = await seedUserWithSession(state, {
        id: 'u-link-b',
        email: 'b@chu.fr',
        status: 'approved'
      });
      state.identities.push({
        id: 'id-a-orcid-1',
        user_id: 'u-link-a',
        provider: 'orcid',
        provider_sub: '0000-0001-1111-1111',
        email: null,
        display_name: 'Dr A',
        created_at: new Date().toISOString()
      });

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url === 'https://orcid.org/oauth/token') {
            return new Response(
              JSON.stringify({
                access_token: 'orcid-tok',
                orcid: '0000-0001-2222-2222',
                name: 'Dr Second Orcid'
              }),
              { status: 200 }
            );
          }
          throw new Error(`Unexpected fetch URL: ${url}`);
        })
      );

      // 1. User A initie ?intent=link, mais le callback arrive avec la session de User B -> session_mismatch
      const loginA = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid?intent=link', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        }),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      const stateA = new URL(loginA.headers.get('Location')!).searchParams.get('state')!;
      const oauthCookieA = extractSetCookiePair(loginA.headers.get('Set-Cookie'));

      const mismatchCb = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=c1&state=${encodeURIComponent(stateA)}`,
          { method: 'GET', headers: { Cookie: `__Host-mc_session=${tokenB}; ${oauthCookieA}` } }
        ),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      expect(mismatchCb.status).toBe(302);
      expect(mismatchCb.headers.get('Location')).toBe(
        'https://meshcraft.pages.dev/?link_error=session_mismatch&provider=orcid'
      );

      // 2. User A essaie de lier un second compte ORCID alors qu'il a déjà un ORCID lié -> provider_already_linked
      const loginA2 = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/orcid?intent=link', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenA}` }
        }),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      const stateA2 = new URL(loginA2.headers.get('Location')!).searchParams.get('state')!;
      const oauthCookieA2 = extractSetCookiePair(loginA2.headers.get('Set-Cookie'));

      const alreadyLinkedCb = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/orcid?code=c2&state=${encodeURIComponent(stateA2)}`,
          { method: 'GET', headers: { Cookie: `__Host-mc_session=${tokenA}; ${oauthCookieA2}` } }
        ),
        env,
        params: { provider: 'orcid' },
        data: {}
      } as never);
      expect(alreadyLinkedCb.status).toBe(302);
      expect(alreadyLinkedCb.headers.get('Location')).toBe(
        'https://meshcraft.pages.dev/?link_error=provider_already_linked&provider=orcid'
      );
      expect(
        state.identities.filter((i) => i.user_id === 'u-link-a' && i.provider === 'orcid')
      ).toHaveLength(1);
    });

    it('P1-16 + garde-fous admin : masque pendingUsersCount pour un admin révoqué/rejeté, bloque account_rejected et cannot_revoke_last_admin', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db, { ADMIN_EMAILS: 'other-root@chu.fr' });

      const revokedAdminToken = await seedUserWithSession(state, {
        id: 'u-admin-revoked',
        email: 'revoked-admin@chu.fr',
        role: 'admin',
        status: 'revoked'
      });
      const rejectedUserToken = await seedUserWithSession(state, {
        id: 'u-rejected',
        email: 'rejected@chu.fr',
        role: 'user',
        status: 'rejected'
      });
      await seedUserWithSession(state, {
        id: 'u-pending-1',
        email: 'p1@chu.fr',
        status: 'pending'
      });
      await seedUserWithSession(state, {
        id: 'u-sole-admin',
        email: 'sole-admin@chu.fr',
        role: 'admin',
        status: 'approved'
      });

      // 1. Admin révoqué sur GET /api/auth/me -> PAS de pendingUsersCount
      const meRevokedRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/auth/me', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${revokedAdminToken}` }
        }),
        env,
        (ctx) => meGet(ctx as never)
      );
      expect(meRevokedRes.status).toBe(200);
      const meRevokedJson = (await meRevokedRes.json()) as Record<string, unknown>;
      expect('pendingUsersCount' in meRevokedJson).toBe(false);

      // 2. Compte rejected sur route métier -> 403 account_rejected + header X-MeSHcraft-Auth-Error
      const rejectedRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/reviews', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${rejectedUserToken}` }
        }),
        env,
        async () => new Response('should not reach', { status: 200 })
      );
      expect(rejectedRes.status).toBe(403);
      expect(rejectedRes.headers.get('X-MeSHcraft-Auth-Error')).toBe('account_rejected');
      expect((await rejectedRes.json()) as { error: string }).toMatchObject({
        error: 'account_rejected'
      });

      // 3. Garde-fou cannot_revoke_last_admin quand un seul admin approuvé reste en base
      const lastAdminRes = await adminStatusPost({
        request: new Request('https://meshcraft.pages.dev/api/admin/users/u-sole-admin/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'revoke' })
        }),
        env,
        params: { id: 'u-sole-admin' },
        data: {
          user: {
            id: 'u-admin-caller',
            email: 'caller@chu.fr',
            displayName: 'Caller',
            role: 'admin',
            status: 'approved',
            statusNote: null,
            requestNote: null,
            locale: 'fr',
            fastModel: null,
            reasoningModel: null
          }
        }
      } as never);
      expect(lastAdminRes.status).toBe(400);
      expect((await lastAdminRes.json()) as { error: string }).toMatchObject({
        error: 'cannot_revoke_last_admin'
      });
    });
  });
});
