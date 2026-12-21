import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest as apiMiddleware } from '../../functions/api/_middleware';
import { onRequestGet as loginGet } from '../../functions/api/auth/login/[provider]';
import { onRequestGet as callbackGet } from '../../functions/api/auth/callback/[provider]';
import { onRequestGet as meGet } from '../../functions/api/auth/me';
import { onRequestPatch as meNotePatch } from '../../functions/api/auth/me/note';
import { onRequestPost as logoutPost } from '../../functions/api/auth/logout';
import { onRequestPut as preferencesPut } from '../../functions/api/preferences';
import { onRequestGet as adminUsersGet } from '../../functions/api/admin/users';
import { onRequestPost as adminStatusPost } from '../../functions/api/admin/users/[id]/status';
import {
  AUTH_ERROR_HEADER,
  SESSION_TTL_SECONDS,
  sha256Hex
} from '../../functions/_shared/auth';
import type {
  Env,
  PagesFunctionData,
  UserDbRow,
  UserRole,
  UserStatus
} from '../../functions/_shared/types';
import {
  getBatchSafeModels,
  getDefaultFastModel,
  getDefaultReasoningModel
} from '../../src/services/modelRegistry';

interface OAuthRow {
  readonly provider: string;
  readonly provider_user_id: string;
  readonly user_id: string;
  readonly created_at: number;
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
  oauthAccounts: OAuthRow[];
  sessions: SessionRow[];
  auditLogs: AuditLogRow[];
  reviews: MockReviewRow[];
}

function createMockD1(): { readonly db: D1Database; readonly state: MockD1State } {
  const state: MockD1State = {
    users: [],
    oauthAccounts: [],
    sessions: [],
    auditLogs: [],
    reviews: []
  };

  const executeStatement = (sqlRaw: string, args: unknown[]) => {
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

    // SELECT oauth_accounts by provider + provider_user_id
    if (sql.startsWith('SELECT user_id FROM oauth_accounts WHERE provider = ?1 AND provider_user_id = ?2')) {
      const link = state.oauthAccounts.find(
        (o) => o.provider === String(args[0]) && o.provider_user_id === String(args[1])
      );
      return { first: link ? { user_id: link.user_id } : null, results: link ? [{ user_id: link.user_id }] : [] };
    }

    // SELECT oauth_accounts by user_id
    if (sql.startsWith('SELECT provider FROM oauth_accounts WHERE user_id = ?1')) {
      const link = state.oauthAccounts.find((o) => o.user_id === String(args[0]));
      return { first: link ? { provider: link.provider } : null, results: link ? [{ provider: link.provider }] : [] };
    }

    // SELECT users by id
    if (sql.includes('FROM users WHERE id = ?1')) {
      const user = state.users.find((u) => u.id === String(args[0])) ?? null;
      return { first: user, results: user ? [user] : [] };
    }

    // SELECT users by email (COLLATE NOCASE)
    if (sql.startsWith('SELECT id FROM users WHERE email = ?1')) {
      const target = String(args[0]).toLowerCase();
      const user = state.users.find((u) => u.email.toLowerCase() === target);
      return { first: user ? { id: user.id } : null, results: user ? [{ id: user.id }] : [] };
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
    if (sql.includes('FROM users u LEFT JOIN oauth_accounts o')) {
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
            providers_csv: state.oauthAccounts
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
        email: String(email).toLowerCase(),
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

    // INSERT INTO oauth_accounts
    if (sql.startsWith('INSERT INTO oauth_accounts')) {
      const [provider, providerUserId, userId, now] = args;
      state.oauthAccounts.push({
        provider: String(provider),
        provider_user_id: String(providerUserId),
        user_id: String(userId),
        created_at: Number(now)
      });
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
      executeStatement(sql, bound);
      return { success: true, meta: {} };
    }
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: MockPreparedStmt[]) => {
      const out = [];
      for (const stmt of stmts) {
        const res = executeStatement(stmt.sql, stmt.bound);
        out.push({ results: res.results, success: true, meta: {} });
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
    GITHUB_CLIENT_ID: 'github-client-id',
    GITHUB_CLIENT_SECRET: 'github-client-secret',
    ...overrides
  };
}

async function seedUserWithSession(
  state: MockD1State,
  opts: {
    readonly id: string;
    readonly email: string;
    readonly role: UserRole;
    readonly status: UserStatus;
    readonly provider?: 'google' | 'github';
    readonly rawToken?: string;
  }
): Promise<string> {
  const now = Date.now();
  const token = opts.rawToken ?? `tok_${opts.id}_${'x'.repeat(24)}`;
  const hash = await sha256Hex(token);
  state.users.push({
    id: opts.id,
    email: opts.email.toLowerCase(),
    display_name: opts.email.split('@')[0],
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
  state.oauthAccounts.push({
    provider: opts.provider ?? 'google',
    provider_user_id: `sub_${opts.id}`,
    user_id: opts.id,
    created_at: now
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

  describe('2. Callback OAuth2 PKCE (Google & GitHub) : sécurité, collisions & bootstrap ADMIN_EMAILS', () => {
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

    it('rejette un email non vérifié (Google email_verified=false et GitHub sans primary+verified)', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      // 1. Démarrage login Google pour obtenir un vrai couple state + cookie PKCE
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

      // 2. Même vérification sur GitHub : aucun email { primary: true, verified: true } dans /user/emails
      const ghLoginRes = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/github', { method: 'GET' }),
        env,
        params: { provider: 'github' },
        data: {}
      } as never);
      const ghState = new URL(ghLoginRes.headers.get('Location')!).searchParams.get('state')!;
      const ghCookiePair = extractSetCookiePair(ghLoginRes.headers.get('Set-Cookie'));

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('github.com/login/oauth/access_token')) {
            return new Response(JSON.stringify({ access_token: 'gh_tok_unverified' }), { status: 200 });
          }
          if (url.endsWith('/user')) {
            return new Response(JSON.stringify({ id: 4242, login: 'unverified_gh' }), { status: 200 });
          }
          return new Response(
            JSON.stringify([{ email: 'unverified@gh.example', primary: true, verified: false }]),
            { status: 200 }
          );
        })
      );

      const ghCbRes = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/github?code=ghcode&state=${encodeURIComponent(ghState)}`,
          { method: 'GET', headers: { Cookie: ghCookiePair } }
        ),
        env,
        params: { provider: 'github' },
        data: {}
      } as never);

      expect(ghCbRes.status).toBe(302);
      expect(ghCbRes.headers.get('Location')).toBe('https://meshcraft.pages.dev/?auth_error=unverified_email');
      expect(state.users).toHaveLength(0);
    });

    it('bootstrappe automatiquement ADMIN_EMAILS en admin/approved et bloque toute collision email multi-providers sans fusion', async () => {
      const { db, state } = createMockD1();
      const env = makeEnv(db);

      // 1. Connexion Google avec un email de ADMIN_EMAILS (en majuscules pour tester la normalisation)
      const gLogin = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/google', { method: 'GET' }),
        env,
        params: { provider: 'google' },
        data: {}
      } as never);
      const gState = new URL(gLogin.headers.get('Location')!).searchParams.get('state')!;
      const gCookie = extractSetCookiePair(gLogin.headers.get('Set-Cookie'));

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
          if (url.includes('github.com/login/oauth/access_token')) {
            return new Response(JSON.stringify({ access_token: 'gh_tok' }), { status: 200 });
          }
          if (url.endsWith('/user')) {
            return new Response(JSON.stringify({ id: 99901, name: 'Dr Owner GH' }), { status: 200 });
          }
          if (url.endsWith('/user/emails')) {
            return new Response(
              JSON.stringify([{ email: 'owner@chu.fr', primary: true, verified: true }]),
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
      expect(state.sessions).toHaveLength(1);

      // 2. Tentative GitHub avec le MÊME email -> collision bloquée, zéro fusion
      const ghLogin = await loginGet({
        request: new Request('https://meshcraft.pages.dev/api/auth/login/github', { method: 'GET' }),
        env,
        params: { provider: 'github' },
        data: {}
      } as never);
      const ghState = new URL(ghLogin.headers.get('Location')!).searchParams.get('state')!;
      const ghCookie = extractSetCookiePair(ghLogin.headers.get('Set-Cookie'));

      const ghCb = await callbackGet({
        request: new Request(
          `https://meshcraft.pages.dev/api/auth/callback/github?code=c2&state=${encodeURIComponent(ghState)}`,
          { method: 'GET', headers: { Cookie: ghCookie } }
        ),
        env,
        params: { provider: 'github' },
        data: {}
      } as never);

      expect(ghCb.status).toBe(302);
      expect(ghCb.headers.get('Location')).toBe(
        'https://meshcraft.pages.dev/?auth_error=provider_conflict&expected=google'
      );
      expect(state.users).toHaveLength(1);
      expect(state.oauthAccounts).toHaveLength(1);
      expect(state.oauthAccounts[0].provider).toBe('google');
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

  describe('4. Préférences utilisateur (PUT /api/preferences) — Validation contre src/config/models.json', () => {
    it('valide locale, fastModel (batchSafe uniquement) et reasoningModel contre le registre central', async () => {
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

      // Mise à jour valide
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
        preferences: { locale: string; fastModel: string; reasoningModel: string };
      };
      expect(okJson.preferences).toEqual({
        locale: 'en',
        fastModel: validFast,
        reasoningModel: validReasoning
      });

      // Rejet d'un modèle non batchSafe pour fastModel (ex. modèle reasoning)
      const badFastRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ fastModel: validReasoning })
        }),
        env,
        (ctx) => preferencesPut(ctx as never)
      );
      expect(badFastRes.status).toBe(400);

      // Rejet d'un modèle inconnu pour reasoningModel
      const badReasoningRes = await runThroughMiddleware(
        new Request('https://meshcraft.pages.dev/api/preferences', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ reasoningModel: 'model-inexistant-999' })
        }),
        env,
        (ctx) => preferencesPut(ctx as never)
      );
      expect(badReasoningRes.status).toBe(400);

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
});
