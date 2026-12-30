import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest as apiMiddleware } from '../../functions/api/_middleware';
import { onRequestGet as reviewsIndexGet } from '../../functions/api/reviews/index';
import {
  onRequestDelete as reviewDelete,
  onRequestGet as reviewDetailGet,
  onRequestPut as reviewDetailPut
} from '../../functions/api/reviews/[id]';
import {
  onRequestGet as reviewArticlesGet,
  onRequestPatch as reviewArticlesPatch
} from '../../functions/api/reviews/[id]/articles';
import {
  onRequestGet as reviewRobGet,
  onRequestPatch as reviewRobPatch
} from '../../functions/api/reviews/[id]/rob';
import {
  AUTH_ERROR_HEADER,
  SESSION_TTL_SECONDS,
  sha256Hex
} from '../../functions/_shared/auth';
import type {
  Env,
  PagesFunctionData,
  UserDbRow
} from '../../functions/_shared/types';
import {
  CloudAuthInvalidatedError,
  CloudPayloadTooLargeError,
  LEGACY_UNSCOPED_DB_NAME,
  clearLocalDraftSyncMeta,
  createCloudReviewStorageAdapter,
  getScopedDbName,
  persistLocalDraftSnapshot,
  purgeLocalReviewDatabases,
  readLocalDraftSyncMeta,
  shouldPreferLocalDraftOverCloud,
  writeLocalDraftSyncMeta,
  type CloudSyncState
} from '../../src/services/cloudReviewStorageAdapter';
import { ACTIVE_DRAFT_ID, type SavedReviewSnapshot } from '../../src/services/reviewStorageService';
import type { CanonicalStudyRecord } from '../../src/services/studyRecordTypes';
import type { Rob2ArticleEvaluation } from '../../src/services/localAiService';

interface ReviewRow {
  id: string;
  user_id: string;
  schema_version: number;
  title: string;
  wizard_step: number;
  summary_json: string;
  protocol_json: string;
  created_at: number;
  updated_at: number;
}

interface ArticleRow {
  user_id: string;
  review_id: string;
  record_id: string;
  position: number;
  status: string;
  record_json: string;
  updated_at: number;
}

interface RobRow {
  user_id: string;
  review_id: string;
  record_id: string;
  evaluation_json: string;
  updated_at: number;
}

interface SessionRow {
  id_hash: string;
  user_id: string;
  expires_at: number;
  created_at: number;
}

interface StrictD1State {
  users: UserDbRow[];
  sessions: SessionRow[];
  reviews: Map<string, ReviewRow>; // `${user_id}::${id}`
  articles: Map<string, ArticleRow>; // `${user_id}::${review_id}::${record_id}`
  robs: Map<string, RobRow>; // `${user_id}::${review_id}::${record_id}`
  maxParamsObserved: number;
  batchSizesObserved: number[];
  articleWriteOps: number;
  robWriteOps: number;
}

function createStrictMockD1(): { readonly db: D1Database; readonly state: StrictD1State } {
  const state: StrictD1State = {
    users: [],
    sessions: [],
    reviews: new Map(),
    articles: new Map(),
    robs: new Map(),
    maxParamsObserved: 0,
    batchSizesObserved: [],
    articleWriteOps: 0,
    robWriteOps: 0
  };

  const cascadeDeleteReviewChildren = (userId: string, reviewId: string): void => {
    const prefix = `${userId}::${reviewId}::`;
    for (const key of Array.from(state.articles.keys())) {
      if (key.startsWith(prefix)) state.articles.delete(key);
    }
    for (const key of Array.from(state.robs.keys())) {
      if (key.startsWith(prefix)) state.robs.delete(key);
    }
  };

  const execSql = (sqlRaw: string, args: unknown[]) => {
    if (args.length > state.maxParamsObserved) {
      state.maxParamsObserved = args.length;
    }
    if (args.length > 100) {
      throw new Error(`D1 limit exceeded: ${args.length} bound parameters (> 100)`);
    }

    const sql = sqlRaw.replace(/\s+/g, ' ').trim();

    // Auth middleware session JOIN users
    if (sql.includes('FROM sessions s INNER JOIN users u')) {
      const idHash = String(args[0]);
      const nowMs = Number(args[1]);
      const session = state.sessions.find((s) => s.id_hash === idHash && s.expires_at > nowMs);
      if (!session) return { first: null, results: [], changes: 0 };
      const user = state.users.find((u) => u.id === session.user_id) ?? null;
      return { first: user, results: user ? [user] : [], changes: 0 };
    }

    // Ownership check
    if (sql.startsWith('SELECT 1 AS found FROM reviews WHERE user_id = ?1 AND id = ?2')) {
      const exists = state.reviews.has(`${String(args[0])}::${String(args[1])}`);
      return { first: exists ? { found: 1 } : null, results: exists ? [{ found: 1 }] : [], changes: 0 };
    }

    // List reviews
    if (sql.startsWith('SELECT id, schema_version, title, wizard_step, summary_json, created_at, updated_at FROM reviews')) {
      const userId = String(args[0]);
      const excludedId = sql.includes('AND id != ?2') ? String(args[1]) : null;
      const rows = Array.from(state.reviews.values())
        .filter((r) => r.user_id === userId && (!excludedId || r.id !== excludedId))
        .sort((a, b) => b.updated_at - a.updated_at);
      return { first: rows[0] ?? null, results: rows, changes: 0 };
    }

    // Get review detail
    if (sql.includes('protocol_json') && sql.startsWith('SELECT id, schema_version, title')) {
      const row = state.reviews.get(`${String(args[0])}::${String(args[1])}`) ?? null;
      return { first: row, results: row ? [row] : [], changes: 0 };
    }

    // Count review_articles
    if (sql.startsWith('SELECT COUNT(*) AS cnt FROM review_articles') || sql.startsWith('SELECT COUNT(*) AS total FROM review_articles')) {
      const userId = String(args[0]);
      const reviewId = String(args[1]);
      const prefix = `${userId}::${reviewId}::`;
      let count = 0;
      for (const k of state.articles.keys()) {
        if (k.startsWith(prefix)) count += 1;
      }
      const row = sql.includes('AS total') ? { total: count } : { cnt: count };
      return { first: row, results: [row], changes: 0 };
    }

    // Count review_rob_evaluations
    if (sql.startsWith('SELECT COUNT(*) AS cnt FROM review_rob_evaluations')) {
      const userId = String(args[0]);
      const reviewId = String(args[1]);
      const prefix = `${userId}::${reviewId}::`;
      let count = 0;
      for (const k of state.robs.keys()) {
        if (k.startsWith(prefix)) count += 1;
      }
      return { first: { cnt: count }, results: [{ cnt: count }], changes: 0 };
    }

    // Paginated articles
    if (sql.startsWith('SELECT record_id, position, status, record_json, updated_at FROM review_articles')) {
      const userId = String(args[0]);
      const reviewId = String(args[1]);
      const limit = Number(args[2]);
      const offset = Number(args[3]);
      const rows = Array.from(state.articles.values())
        .filter((a) => a.user_id === userId && a.review_id === reviewId)
        .sort((a, b) => a.position - b.position || a.record_id.localeCompare(b.record_id))
        .slice(offset, offset + limit);
      return { first: rows[0] ?? null, results: rows, changes: 0 };
    }

    // List rob evaluations
    if (sql.startsWith('SELECT') && sql.includes('FROM review_rob_evaluations WHERE user_id = ?1 AND review_id = ?2')) {
      const userId = String(args[0]);
      const reviewId = String(args[1]);
      const rows = Array.from(state.robs.values())
        .filter((r) => r.user_id === userId && r.review_id === reviewId)
        .sort((a, b) => a.record_id.localeCompare(b.record_id));
      return { first: rows[0] ?? null, results: rows, changes: 0 };
    }

    // INSERT INTO reviews (détecte INSERT OR REPLACE -> simule la cascade destructrice SQLite !)
    if (/^INSERT\s+OR\s+REPLACE\s+INTO\s+reviews/i.test(sql)) {
      const [id, userId] = args;
      cascadeDeleteReviewChildren(String(userId), String(id));
      throw new Error('INTERDIT : INSERT OR REPLACE sur reviews déclenche ON DELETE CASCADE !');
    }

    if (sql.startsWith('INSERT INTO reviews')) {
      const [id, userId, schemaVersion, title, wizardStep, summaryJson, protocolJson, createdAt, updatedAt] = args;
      const pk = `${String(userId)}::${String(id)}`;
      const existing = state.reviews.get(pk);
      state.reviews.set(pk, {
        id: String(id),
        user_id: String(userId),
        schema_version: Number(schemaVersion),
        title: String(title),
        wizard_step: Number(wizardStep),
        summary_json: String(summaryJson),
        protocol_json: String(protocolJson),
        created_at: existing ? existing.created_at : Number(createdAt),
        updated_at: Number(updatedAt)
      });
      return { first: null, results: [], changes: 1 };
    }

    // UPDATE reviews SET updated_at
    if (sql.startsWith('UPDATE reviews SET updated_at = ?1 WHERE user_id = ?2 AND id = ?3')) {
      const [updatedAt, userId, id] = args;
      const pk = `${String(userId)}::${String(id)}`;
      const existing = state.reviews.get(pk);
      if (existing) {
        existing.updated_at = Number(updatedAt);
        return { first: null, results: [], changes: 1 };
      }
      return { first: null, results: [], changes: 0 };
    }

    // DELETE FROM reviews (avec ON DELETE CASCADE réel)
    if (sql.startsWith('DELETE FROM reviews WHERE user_id = ?1 AND id = ?2')) {
      const userId = String(args[0]);
      const id = String(args[1]);
      const pk = `${userId}::${id}`;
      const existed = state.reviews.delete(pk);
      if (existed) {
        cascadeDeleteReviewChildren(userId, id);
      }
      return { first: null, results: [], changes: existed ? 1 : 0 };
    }

    // UPSERT review_articles (vérifie FK sur reviews)
    if (sql.startsWith('INSERT INTO review_articles')) {
      const [userId, reviewId, recordId, position, status, recordJson, updatedAt] = args;
      if (!state.reviews.has(`${String(userId)}::${String(reviewId)}`)) {
        throw new Error('FOREIGN KEY constraint failed: review_articles -> reviews');
      }
      const pk = `${String(userId)}::${String(reviewId)}::${String(recordId)}`;
      state.articles.set(pk, {
        user_id: String(userId),
        review_id: String(reviewId),
        record_id: String(recordId),
        position: Number(position),
        status: String(status),
        record_json: String(recordJson),
        updated_at: Number(updatedAt)
      });
      state.articleWriteOps += 1;
      return { first: null, results: [], changes: 1 };
    }

    // DELETE review_articles
    if (sql.startsWith('DELETE FROM review_articles WHERE user_id = ?1 AND review_id = ?2 AND record_id = ?3')) {
      const pk = `${String(args[0])}::${String(args[1])}::${String(args[2])}`;
      const existed = state.articles.delete(pk);
      state.articleWriteOps += 1;
      return { first: null, results: [], changes: existed ? 1 : 0 };
    }

    // UPSERT review_rob_evaluations (vérifie FK sur reviews)
    if (sql.startsWith('INSERT INTO review_rob_evaluations')) {
      const [userId, reviewId, recordId, evaluationJson, updatedAt] = args;
      if (!state.reviews.has(`${String(userId)}::${String(reviewId)}`)) {
        throw new Error('FOREIGN KEY constraint failed: review_rob_evaluations -> reviews');
      }
      const pk = `${String(userId)}::${String(reviewId)}::${String(recordId)}`;
      state.robs.set(pk, {
        user_id: String(userId),
        review_id: String(reviewId),
        record_id: String(recordId),
        evaluation_json: String(evaluationJson),
        updated_at: Number(updatedAt)
      });
      state.robWriteOps += 1;
      return { first: null, results: [], changes: 1 };
    }

    // DELETE review_rob_evaluations
    if (sql.startsWith('DELETE FROM review_rob_evaluations WHERE user_id = ?1 AND review_id = ?2 AND record_id = ?3')) {
      const pk = `${String(args[0])}::${String(args[1])}::${String(args[2])}`;
      const existed = state.robs.delete(pk);
      state.robWriteOps += 1;
      return { first: null, results: [], changes: existed ? 1 : 0 };
    }

    throw new Error(`SQL non géré dans le mock D1 strict : ${sql}`);
  };

  interface MockStmt {
    readonly sql: string;
    readonly bound: unknown[];
    bind: (...vals: unknown[]) => MockStmt;
    first: <T = unknown>() => Promise<T | null>;
    all: <T = unknown>() => Promise<{ results: T[]; success: true; meta: { changes: number } }>;
    run: () => Promise<{ success: true; meta: { changes: number } }>;
  }

  const makeStmt = (sql: string, bound: unknown[] = []): MockStmt => ({
    sql,
    bound,
    bind: (...vals: unknown[]) => makeStmt(sql, vals),
    first: async <T = unknown>() => execSql(sql, bound).first as T | null,
    all: async <T = unknown>() => {
      const r = execSql(sql, bound);
      return { results: r.results as T[], success: true, meta: { changes: r.changes } };
    },
    run: async () => {
      const r = execSql(sql, bound);
      return { success: true, meta: { changes: r.changes } };
    }
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: MockStmt[]) => {
      state.batchSizesObserved.push(stmts.length);
      if (stmts.length > 100) {
        throw new Error(`Batch size ${stmts.length} exceeds D1 chunk limit of 100`);
      }
      return stmts.map((s) => {
        const r = execSql(s.sql, s.bound);
        return { results: r.results, success: true, meta: { changes: r.changes } };
      });
    }
  } as unknown as D1Database;

  return { db, state };
}

async function seedApprovedUser(
  state: StrictD1State,
  userId: string,
  email: string
): Promise<string> {
  const now = Date.now();
  const rawToken = `session_tok_${userId}_${'a'.repeat(24)}`;
  const hash = await sha256Hex(rawToken);
  state.users.push({
    id: userId,
    email,
    display_name: email.split('@')[0],
    role: 'user',
    status: 'approved',
    approved_by: 'root',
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
  state.sessions.push({
    id_hash: hash,
    user_id: userId,
    expires_at: now + SESSION_TTL_SECONDS * 1000,
    created_at: now
  });
  return rawToken;
}

function makeStudy(index: number): CanonicalStudyRecord {
  const pmid = String(50000000 + index);
  return {
    id: `pmid:${pmid}`,
    pmid,
    identifiers: { pmid },
    sources: ['pubmed'],
    recordKind: 'article',
    title: `Study #${index} on SGLT2 inhibitors`,
    authors: `Author ${index}`,
    source: 'NEJM',
    pubDate: '2025',
    abstract: `Clinical abstract for study #${index}.`,
    meshHeadings: ['Humans', 'Diabetes Mellitus, Type 2'],
    publicationTypes: ['Randomized Controlled Trial'],
    url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    status: 'pending'
  };
}

function makeRob(recordId: string): Rob2ArticleEvaluation {
  return {
    recordId,
    pmid: recordId.replace(/^pmid:/, ''),
    studyDesign: 'rct',
    d1: 'low',
    d2: 'low',
    d3: 'moderate',
    d4: 'low',
    d5: 'low',
    overall: 'moderate',
    justification: 'Évaluation RoB 2 complète.',
    evaluatedBy: 'OpenAI'
  };
}

function makeSnapshot(
  id: string,
  articleCount: number,
  overrides?: Partial<SavedReviewSnapshot>
): SavedReviewSnapshot {
  const articles = Array.from({ length: articleCount }, (_, i) => makeStudy(i));
  const now = Date.now();
  return {
    schemaVersion: 2,
    id,
    title: `Revue ${id}`,
    createdAt: now - 5000,
    updatedAt: now,
    wizardStep: 3,
    summary: {
      pubmedHits: articleCount,
      loadedArticlesCount: articleCount,
      screenedCount: 0,
      includedCount: 0,
      robAssessedCount: 0
    },
    picoInputs: {
      p: 'Adultes diabétiques',
      i: 'Inhibiteurs SGLT2',
      c: 'Placebo',
      o: 'MACE',
      not: ''
    },
    searchSettings: { strategy: 'balanced' },
    resultData: null,
    refinementCount: 0,
    screenedArticles: articles,
    robEvaluations: {},
    ...overrides
  };
}

function dispatchApiRequest(
  db: D1Database,
  request: Request
): Promise<Response> {
  const env: Env = {
    DB: db,
    APP_ORIGIN: 'https://meshcraft.pages.dev'
  };
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const data: PagesFunctionData = {};

  const routeToHandler = async (): Promise<Response> => {
    if (path === '/api/reviews' && method === 'GET') {
      return reviewsIndexGet({ request, env, params: {}, data } as never);
    }

    const articlesMatch = /^\/api\/reviews\/([^/]+)\/articles$/.exec(path);
    if (articlesMatch) {
      const id = decodeURIComponent(articlesMatch[1]);
      if (method === 'GET') return reviewArticlesGet({ request, env, params: { id }, data } as never);
      if (method === 'PATCH') return reviewArticlesPatch({ request, env, params: { id }, data } as never);
    }

    const robMatch = /^\/api\/reviews\/([^/]+)\/rob$/.exec(path);
    if (robMatch) {
      const id = decodeURIComponent(robMatch[1]);
      if (method === 'GET') return reviewRobGet({ request, env, params: { id }, data } as never);
      if (method === 'PATCH') return reviewRobPatch({ request, env, params: { id }, data } as never);
    }

    const detailMatch = /^\/api\/reviews\/([^/]+)$/.exec(path);
    if (detailMatch) {
      const id = decodeURIComponent(detailMatch[1]);
      if (method === 'GET') return reviewDetailGet({ request, env, params: { id }, data } as never);
      if (method === 'PUT') return reviewDetailPut({ request, env, params: { id }, data } as never);
      if (method === 'DELETE') return reviewDelete({ request, env, params: { id }, data } as never);
    }

    return new Response('Not Found', { status: 404 });
  };

  return Promise.resolve(
    apiMiddleware({
      request,
      env,
      params: {},
      data,
      functionPath: path,
      waitUntil: () => {},
      passThroughOnException: () => {},
      next: routeToHandler
    } as never)
  );
}

function stubCloudFetch(
  db: D1Database,
  sessionToken: string,
  interceptor?: (method: string, path: string, bodyText?: string) => Response | Promise<Response> | null
): Array<{ method: string; path: string; body?: unknown }> {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = String(input);
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `https://meshcraft.pages.dev${rawUrl}`;
      const method = (init?.method || 'GET').toUpperCase();
      const bodyText = typeof init?.body === 'string' ? init.body : undefined;
      const urlObj = new URL(fullUrl);
      calls.push({
        method,
        path: `${urlObj.pathname}${urlObj.search}`,
        ...(bodyText ? { body: JSON.parse(bodyText) } : {})
      });

      if (interceptor) {
        const overridden = await interceptor(method, `${urlObj.pathname}${urlObj.search}`, bodyText);
        if (overridden) return overridden;
      }

      const headers = new Headers(init?.headers);
      headers.set('Cookie', `__Host-mc_session=${sessionToken}`);
      if (method !== 'GET' && method !== 'HEAD') {
        headers.set('Origin', 'https://meshcraft.pages.dev');
      }
      const req = new Request(fullUrl, {
        method,
        headers,
        body: bodyText
      });
      return dispatchApiRequest(db, req);
    })
  );
  return calls;
}

describe('Lot 2 — Persistance Cloud D1 en delta, Isolation & Purge IndexedDB scopé', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await purgeLocalReviewDatabases();
  });

  describe('1. Isolation stricte inter-utilisateurs & preuve anti-cascade', () => {
    it('isole totalement User A et User B (404 croisé sur GET/DELETE/PATCH et espace (user_id, id) indépendant)', async () => {
      const { db, state } = createStrictMockD1();
      const tokenA = await seedApprovedUser(state, 'user-a', 'a@chu.fr');
      const tokenB = await seedApprovedUser(state, 'user-b', 'b@chu.fr');

      // User A crée rev-1 + 1 article + 1 RoB
      const putA = await dispatchApiRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/reviews/rev-1', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            title: 'Revue A',
            wizardStep: 3,
            summary: { pubmedHits: 1, loadedArticlesCount: 1, screenedCount: 1, includedCount: 1, robAssessedCount: 1 },
            protocol: { picoInputs: { p: 'P-A', i: 'I-A', c: '', o: 'O-A', not: '' } }
          })
        })
      );
      expect(putA.status).toBe(200);

      await dispatchApiRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/reviews/rev-1/articles', {
          method: 'PATCH',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenA}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            upserts: [{ recordId: 'pmid:50000000', position: 0, status: 'included', record: makeStudy(0) }]
          })
        })
      );

      // User B ne voit pas rev-1 dans GET /api/reviews
      const listB = await dispatchApiRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/reviews', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${tokenB}` }
        })
      );
      expect(((await listB.json()) as { reviews: unknown[] }).reviews).toHaveLength(0);

      // User B obtient 404 sur GET, DELETE, GET articles, PATCH articles, GET rob, PATCH rob de rev-1
      for (const [method, path, body] of [
        ['GET', '/api/reviews/rev-1', undefined],
        ['DELETE', '/api/reviews/rev-1', undefined],
        ['GET', '/api/reviews/rev-1/articles', undefined],
        ['PATCH', '/api/reviews/rev-1/articles', JSON.stringify({ upserts: [], deletedIds: ['pmid:50000000'] })],
        ['GET', '/api/reviews/rev-1/rob', undefined],
        ['PATCH', '/api/reviews/rev-1/rob', JSON.stringify({ upserts: [{ recordId: 'pmid:50000000', evaluation: makeRob('pmid:50000000') }] })]
      ] as const) {
        const res = await dispatchApiRequest(
          db,
          new Request(`https://meshcraft.pages.dev${path}`, {
            method,
            headers: {
              ...(method !== 'GET' ? { Origin: 'https://meshcraft.pages.dev', 'Content-Type': 'application/json' } : {}),
              Cookie: `__Host-mc_session=${tokenB}`
            },
            body
          })
        );
        expect(res.status).toBe(404);
      }

      // User B fait PUT /api/reviews/rev-1 -> crée dans l'espace de B sans toucher la revue ni les articles de A
      const putB = await dispatchApiRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/reviews/rev-1', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${tokenB}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            title: 'Revue B indépendante',
            wizardStep: 1,
            summary: { pubmedHits: 0, loadedArticlesCount: 0, screenedCount: 0, includedCount: 0, robAssessedCount: 0 },
            protocol: { picoInputs: { p: 'P-B', i: 'I-B', c: '', o: 'O-B', not: '' } }
          })
        })
      );
      expect(putB.status).toBe(200);
      expect(state.reviews.get('user-a::rev-1')?.title).toBe('Revue A');
      expect(state.reviews.get('user-b::rev-1')?.title).toBe('Revue B indépendante');
      expect(state.articles.has('user-a::rev-1::pmid:50000000')).toBe(true);
    });

    it('préserve 100 % des articles et évaluations RoB (anti-cascade ON CONFLICT DO UPDATE) lors d un PUT protocole', async () => {
      const { db, state } = createStrictMockD1();
      const tokenA = await seedApprovedUser(state, 'user-a', 'a@chu.fr');
      stubCloudFetch(db, tokenA);

      const adapter = createCloudReviewStorageAdapter({ userId: 'user-a' });
      const snap = makeSnapshot('rev-cascade', 3, {
        robEvaluations: { 'pmid:50000000': makeRob('pmid:50000000') }
      });
      await adapter.saveReview(snap);
      const originalCreatedAt = state.reviews.get('user-a::rev-cascade')!.created_at;

      expect(state.articles.size).toBe(3);
      expect(state.robs.size).toBe(1);

      // Mise à jour du protocole uniquement (titre + étape) -> PUT /api/reviews/rev-cascade
      await adapter.saveReview({
        ...snap,
        title: 'Revue modifiée sans perte enfants',
        wizardStep: 4
      });

      expect(state.reviews.get('user-a::rev-cascade')?.title).toBe('Revue modifiée sans perte enfants');
      expect(state.reviews.get('user-a::rev-cascade')?.created_at).toBe(originalCreatedAt);
      expect(state.articles.size).toBe(3);
      expect(state.robs.size).toBe(1);
      adapter.dispose();
    });
  });

  describe('2. Vrai delta sur 2 000 notices, pagination déterministe 1 250 notices & découpage <= 100', () => {
    it('n envoie qu 1 seul upsert sur 2 000 notices modifiées, 1 seul DELETE sur suppression, et 0 requête HTTP si inchangé', async () => {
      const { db, state } = createStrictMockD1();
      const tokenA = await seedApprovedUser(state, 'user-delta', 'delta@chu.fr');
      const calls = stubCloudFetch(db, tokenA);

      // Pré-peupler D1 directement avec 2 000 notices
      const initialSnap = makeSnapshot('rev-2000', 2000);
      const now = Date.now();
      state.reviews.set('user-delta::rev-2000', {
        id: 'rev-2000',
        user_id: 'user-delta',
        schema_version: 2,
        title: initialSnap.title,
        wizard_step: 3,
        summary_json: JSON.stringify(initialSnap.summary),
        protocol_json: JSON.stringify({
          picoInputs: initialSnap.picoInputs,
          searchSettings: initialSnap.searchSettings,
          resultData: null,
          refinementCount: 0
        }),
        created_at: now - 1000,
        updated_at: now
      });
      for (let i = 0; i < initialSnap.screenedArticles.length; i++) {
        const art = initialSnap.screenedArticles[i];
        state.articles.set(`user-delta::rev-2000::${art.id}`, {
          user_id: 'user-delta',
          review_id: 'rev-2000',
          record_id: art.id,
          position: i,
          status: art.status,
          record_json: JSON.stringify(art),
          updated_at: now
        });
      }

      const adapter = createCloudReviewStorageAdapter({ userId: 'user-delta' });
      const loaded = await adapter.getReview('rev-2000');
      expect(loaded?.screenedArticles).toHaveLength(2000);

      // Reset compteurs après hydratation
      calls.length = 0;
      state.articleWriteOps = 0;

      // 1. Sauvegarde sans aucune modification -> 0 requête HTTP !
      await adapter.saveReview(loaded!);
      expect(calls).toHaveLength(0);
      expect(state.articleWriteOps).toBe(0);

      // 2. Modification d'exactement 1 notice sur 2 000
      const editedArticles = loaded!.screenedArticles.map((art, idx) =>
        idx === 1500
          ? { ...art, status: 'included' as const, evidenceSnippet: 'ECR inclus' }
          : art
      );
      await adapter.saveReview({ ...loaded!, screenedArticles: editedArticles });
      const patchCalls = calls.filter((c) => c.method === 'PATCH' && c.path.includes('/articles'));
      expect(patchCalls).toHaveLength(1);
      const patchBody = patchCalls[0].body as { upserts: unknown[]; deletedIds: string[] };
      expect(patchBody.upserts).toHaveLength(1);
      expect(patchBody.deletedIds).toEqual([]);
      expect(state.articleWriteOps).toBe(1);

      // 3. Suppression de la dernière notice (index 1999, aucun décalage des autres positions) -> exactement 1 DELETE
      calls.length = 0;
      state.articleWriteOps = 0;
      const afterDeleteLast = editedArticles.slice(0, 1999);
      await adapter.saveReview({ ...loaded!, screenedArticles: afterDeleteLast });
      const delPatchCalls = calls.filter((c) => c.method === 'PATCH' && c.path.includes('/articles'));
      expect(delPatchCalls).toHaveLength(1);
      const delBody = delPatchCalls[0].body as { upserts: unknown[]; deletedIds: string[] };
      expect(delBody.upserts).toHaveLength(0);
      expect(delBody.deletedIds).toEqual(['pmid:50001999']);
      expect(state.articleWriteOps).toBe(1);
      adapter.dispose();
    });

    it('pagine de façon déterministe 1 250 notices (500 + 500 + 250) et respecte <= 100 ops/batch et <= 100 paramètres sur 250 upserts + 250 deletes', async () => {
      const { db, state } = createStrictMockD1();
      const tokenA = await seedApprovedUser(state, 'user-page', 'page@chu.fr');
      const calls = stubCloudFetch(db, tokenA);

      const adapter = createCloudReviewStorageAdapter({ userId: 'user-page' });

      // 1. Upload initial de 250 notices -> découpage en paquets <= 100
      const snap250 = makeSnapshot('rev-batch', 250);
      await adapter.saveReview(snap250);
      expect(state.articles.size).toBe(250);
      expect(state.maxParamsObserved).toBeLessThanOrEqual(100);
      expect(state.batchSizesObserved.every((sz) => sz <= 100)).toBe(true);

      // Remplacer les 250 notices par 250 nouvelles (250 upserts + 250 deletes simultanés = 500 ops)
      const next250 = Array.from({ length: 250 }, (_, i) => makeStudy(1000 + i));
      await adapter.saveReview({ ...snap250, screenedArticles: next250 });
      expect(state.articles.size).toBe(250);
      expect(state.maxParamsObserved).toBeLessThanOrEqual(100);
      expect(state.batchSizesObserved.every((sz) => sz <= 100)).toBe(true);

      // 2. Pagination déterministe sur 1 250 notices (pages de 500)
      const now = Date.now();
      state.reviews.set('user-page::rev-1250', {
        id: 'rev-1250',
        user_id: 'user-page',
        schema_version: 2,
        title: 'Revue 1250',
        wizard_step: 3,
        summary_json: JSON.stringify({ pubmedHits: 1250, loadedArticlesCount: 1250, screenedCount: 0, includedCount: 0, robAssessedCount: 0 }),
        protocol_json: JSON.stringify({ picoInputs: { p: 'P', i: 'I', c: '', o: 'O', not: '' }, searchSettings: { strategy: 'balanced' }, resultData: null, refinementCount: 0 }),
        created_at: now,
        updated_at: now
      });
      for (let i = 0; i < 1250; i++) {
        const art = makeStudy(i);
        state.articles.set(`user-page::rev-1250::${art.id}`, {
          user_id: 'user-page',
          review_id: 'rev-1250',
          record_id: art.id,
          position: i,
          status: 'pending',
          record_json: JSON.stringify(art),
          updated_at: now
        });
      }

      calls.length = 0;
      const loaded1250 = await adapter.getReview('rev-1250');
      expect(loaded1250?.screenedArticles).toHaveLength(1250);
      // Ordre exact par position 0..1249
      expect(loaded1250?.screenedArticles[0].id).toBe('pmid:50000000');
      expect(loaded1250?.screenedArticles[500].id).toBe('pmid:50000500');
      expect(loaded1250?.screenedArticles[1249].id).toBe('pmid:50001249');
      const pageCalls = calls.filter((c) => c.method === 'GET' && c.path.includes('/articles'));
      expect(pageCalls.map((c) => c.path)).toEqual([
        '/api/reviews/rev-1250/articles?offset=0&limit=500',
        '/api/reviews/rev-1250/articles?offset=500&limit=500',
        '/api/reviews/rev-1250/articles?offset=1000&limit=500'
      ]);
      adapter.dispose();
    });
  });

  describe('3. Garde-fous taille (413), sanitisation & exclusion __active_draft__', () => {
    it('rejette protocol_json > 1,5 Mo et record_json > 200 Ko en 413, strippe secrets/screenedArticles et exclut __active_draft__ du listing', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-guard', 'guard@chu.fr');

      // 1. protocol_json > 1,5 Mo -> 413 payload_too_large
      const hugeProtocolRes = await dispatchApiRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/reviews/rev-huge', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            title: 'Huge',
            wizardStep: 2,
            summary: { pubmedHits: 0, loadedArticlesCount: 0, screenedCount: 0, includedCount: 0, robAssessedCount: 0 },
            protocol: { hugeBlob: 'x'.repeat(1_550_000) }
          })
        })
      );
      expect(hugeProtocolRes.status).toBe(413);
      expect(((await hugeProtocolRes.json()) as { error: string }).error).toBe('payload_too_large');

      // 2. Sanitisation des secrets + strip défensif de screenedArticles dans protocol_json
      const sanitizedRes = await dispatchApiRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/reviews/rev-clean', {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            title: 'Clean Review',
            wizardStep: 2,
            summary: { pubmedHits: 1, apiKey: 'sk-leak-1', loadedArticlesCount: 1, screenedCount: 0, includedCount: 0, robAssessedCount: 0 },
            protocol: {
              picoInputs: { p: 'P', i: 'I', c: '', o: 'O', not: '' },
              openaiApiKey: 'sk-leak-2',
              hetopPassword: 'secret-hetop-password',
              screenedArticles: [makeStudy(0)]
            }
          })
        })
      );
      expect(sanitizedRes.status).toBe(200);
      const persisted = state.reviews.get('user-guard::rev-clean')!;
      expect(persisted.protocol_json).not.toContain('sk-leak');
      expect(persisted.protocol_json).not.toContain('secret-hetop-password');
      expect(persisted.protocol_json).not.toContain('screenedArticles');
      expect(persisted.summary_json).not.toContain('sk-leak');

      // 3. record_json > 200 Ko -> 413 payload_too_large
      const hugeArticleRes = await dispatchApiRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/reviews/rev-clean/articles', {
          method: 'PATCH',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            upserts: [
              {
                recordId: 'pmid:999',
                position: 0,
                status: 'pending',
                record: { ...makeStudy(999), abstract: 'A'.repeat(210_000) }
              }
            ]
          })
        })
      );
      expect(hugeArticleRes.status).toBe(413);
      expect(((await hugeArticleRes.json()) as { error: string }).error).toBe('payload_too_large');

      // 4. __active_draft__ exclu de GET /api/reviews par défaut
      await dispatchApiRequest(
        db,
        new Request(`https://meshcraft.pages.dev/api/reviews/${ACTIVE_DRAFT_ID}`, {
          method: 'PUT',
          headers: {
            Origin: 'https://meshcraft.pages.dev',
            Cookie: `__Host-mc_session=${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            title: 'Brouillon actif',
            wizardStep: 1,
            summary: { pubmedHits: 0, loadedArticlesCount: 0, screenedCount: 0, includedCount: 0, robAssessedCount: 0 },
            protocol: { picoInputs: { p: 'Draft', i: '', c: '', o: '', not: '' } }
          })
        })
      );

      const listDefault = await dispatchApiRequest(
        db,
        new Request('https://meshcraft.pages.dev/api/reviews', {
          method: 'GET',
          headers: { Cookie: `__Host-mc_session=${token}` }
        })
      );
      const listIds = ((await listDefault.json()) as { reviews: Array<{ id: string }> }).reviews.map((r) => r.id);
      expect(listIds).toEqual(['rev-clean']);
      expect(listIds).not.toContain(ACTIVE_DRAFT_ID);
    });
  });

  describe('4. Résilience réseau, ordre strict PUT -> PATCH & annulation sur deleteReview', () => {
    it('n envoie jamais PATCH si PUT échoue, conserve le delta pour retryPendingSync, et annule le debounce sur delete', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-res', 'res@chu.fr');
      const syncStates: CloudSyncState[] = [];

      let failPut = true;
      let failPatch = false;
      const calls = stubCloudFetch(db, token, (method, path) => {
        if (failPut && method === 'PUT') {
          return new Response(JSON.stringify({ error: 'temporary_503' }), { status: 503 });
        }
        if (failPatch && method === 'PATCH' && path.includes('/articles')) {
          return new Response(JSON.stringify({ error: 'temporary_503' }), { status: 503 });
        }
        return null;
      });

      const adapter = createCloudReviewStorageAdapter({
        userId: 'user-res',
        draftCloudDebounceMs: 60,
        onSyncStateChange: (s) => syncStates.push(s)
      });

      const snap = makeSnapshot('rev-retry', 2);

      // 1. PUT échoue -> AUCUN PATCH envoyé
      await expect(adapter.saveReview(snap)).rejects.toThrow(/503/);
      expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
      expect(syncStates[syncStates.length - 1].status).toBe('error');

      // 2. PUT passe, mais PATCH échoue -> protocole sauvé, articles non committés -> retry renvoie le delta
      failPut = false;
      failPatch = true;
      calls.length = 0;
      await expect(adapter.retryPendingSync()).rejects.toThrow(/503/);
      expect(calls.map((c) => c.method)).toEqual(['PUT', 'PATCH']);
      expect(state.articles.size).toBe(0);

      failPatch = false;
      calls.length = 0;
      await adapter.retryPendingSync();
      // PUT non répété car protocole déjà committé ; PATCH articles envoyé et réussi !
      expect(calls.map((c) => c.method)).toEqual(['PATCH']);
      expect(state.articles.size).toBe(2);
      expect(adapter.getSyncState().status).toBe('synced');

      // 3. Test payload_too_large -> état error reason=payload_too_large
      const tooLargeSnap = makeSnapshot('rev-413', 0, {
        rawClinicalQuestion: 'Q'.repeat(1_550_000)
      });
      await expect(adapter.saveReview(tooLargeSnap)).rejects.toBeInstanceOf(CloudPayloadTooLargeError);
      expect(adapter.getSyncState()).toEqual(
        expect.objectContaining({ status: 'error', reason: 'payload_too_large' })
      );

      // 4. deleteReview annule tout debounce/brouillon en attente et ne ressuscite pas la revue
      vi.useFakeTimers();
      try {
        const draftWithoutId = { ...makeSnapshot('tmp', 1) };
        await adapter.saveActiveDraft(draftWithoutId);
        await adapter.clearActiveDraft();
        await vi.advanceTimersByTimeAsync(120);
        expect(state.reviews.has(`user-res::${ACTIVE_DRAFT_ID}`)).toBe(false);
      } finally {
        vi.useRealTimers();
      }

      await adapter.deleteReview('rev-retry');
      expect(state.reviews.has('user-res::rev-retry')).toBe(false);
      expect(state.articles.size).toBe(0);
      adapter.dispose();
    });
  });

  describe('5. Purge IndexedDB fiable (close avant deleteDatabase) & anti-race sur révocation', () => {
    it('ferme les handles, purge meshcraft_reviews_db_${userId} + legacy sur 401/403 et ignore toute réponse en vol tardive', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-revoke', 'rev@chu.fr');

      const closedDbs: string[] = [];
      const deletedDbs: string[] = [];
      const storesByDb = new Map<string, Map<string, unknown>>([
        [LEGACY_UNSCOPED_DB_NAME, new Map([['old', { id: 'old' }]])],
        [getScopedDbName('user-revoke'), new Map()],
        [getScopedDbName('other-user'), new Map([['r', { id: 'r' }]])]
      ]);

      const mockIndexedDb = {
        databases: async () =>
          Array.from(storesByDb.keys()).map((name) => ({ name, version: 1 })),
        open: (name: string) => {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            if (!storesByDb.has(name)) {
              storesByDb.set(name, new Map());
            }
            const storeMap = storesByDb.get(name)!;
            const fakeDb = {
              objectStoreNames: { contains: () => true },
              createObjectStore: () => ({}),
              close: () => {
                closedDbs.push(name);
              },
              transaction: () => {
                const tx: Record<string, unknown> = {};
                return {
                  get oncomplete() { return tx.oncomplete; },
                  set oncomplete(fn: unknown) { tx.oncomplete = fn; },
                  get onerror() { return tx.onerror; },
                  set onerror(fn: unknown) { tx.onerror = fn; },
                  get onabort() { return tx.onabort; },
                  set onabort(fn: unknown) { tx.onabort = fn; },
                  objectStore: () => ({
                    put: (val: { id: string }) => {
                      storeMap.set(val.id, val);
                      queueMicrotask(() => {
                        if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
                      });
                    },
                    get: (id: string) => {
                      const r: Record<string, unknown> = { result: storeMap.get(id) };
                      queueMicrotask(() => {
                        if (typeof r.onsuccess === 'function') (r.onsuccess as () => void)();
                      });
                      return r;
                    },
                    getAll: () => {
                      const r: Record<string, unknown> = { result: Array.from(storeMap.values()) };
                      queueMicrotask(() => {
                        if (typeof r.onsuccess === 'function') (r.onsuccess as () => void)();
                      });
                      return r;
                    },
                    delete: (id: string) => {
                      storeMap.delete(id);
                      queueMicrotask(() => {
                        if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
                      });
                    }
                  })
                };
              }
            };
            req.result = fakeDb;
            if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
          });
          return req;
        },
        deleteDatabase: (name: string) => {
          deletedDbs.push(name);
          storesByDb.delete(name);
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
          });
          return req;
        }
      };

      vi.stubGlobal('indexedDB', mockIndexedDb);

      // 1. Purge initiale au démarrage : supprime legacy + other-user mais garde user-revoke
      await purgeLocalReviewDatabases('user-revoke');
      expect(deletedDbs).toContain(LEGACY_UNSCOPED_DB_NAME);
      expect(deletedDbs).toContain(getScopedDbName('other-user'));
      expect(deletedDbs).not.toContain(getScopedDbName('user-revoke'));

      // 2. Préparation d'une requête lente en vol + révocation concurrente
      let releaseSlowGet!: (res: Response) => void;
      const slowGetPromise = new Promise<Response>((resolve) => {
        releaseSlowGet = resolve;
      });
      const authErrors: string[] = [];

      stubCloudFetch(db, token, (method, path) => {
        if (method === 'GET' && path === '/api/reviews/rev-slow?includeRob=1') {
          return slowGetPromise;
        }
        if (method === 'PUT' && path === '/api/reviews/rev-trigger-401') {
          return new Response(JSON.stringify({ error: 'account_revoked' }), {
            status: 403,
            headers: {
              'Content-Type': 'application/json',
              [AUTH_ERROR_HEADER]: 'account_revoked'
            }
          });
        }
        return null;
      });

      const adapter = createCloudReviewStorageAdapter({
        userId: 'user-revoke',
        onAuthError: (code) => authErrors.push(code)
      });

      const inFlightGet = adapter.getReview('rev-slow');
      await expect(adapter.saveReview(makeSnapshot('rev-trigger-401', 1))).rejects.toBeInstanceOf(
        CloudAuthInvalidatedError
      );

      expect(authErrors).toEqual(['account_revoked']);
      expect(deletedDbs).toContain(getScopedDbName('user-revoke'));
      expect(closedDbs).toContain(getScopedDbName('user-revoke'));
      expect(storesByDb.has(getScopedDbName('user-revoke'))).toBe(false);

      // La réponse lente en vol arrive APRÈS révocation -> ignorée, zéro réécriture dans IndexedDB !
      releaseSlowGet(
        new Response(
          JSON.stringify({
            id: 'rev-slow',
            schemaVersion: 2,
            title: 'Stale after revoke',
            wizardStep: 2,
            summary: { pubmedHits: 0, loadedArticlesCount: 0, screenedCount: 0, includedCount: 0, robAssessedCount: 0 },
            protocol: { picoInputs: { p: 'Stale', i: '', c: '', o: '', not: '' } },
            createdAt: Date.now(),
            updatedAt: Date.now(),
            articleCount: 0,
            robCount: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

      const lateResult = await inFlightGet;
      expect(lateResult).toBeNull();
      expect(storesByDb.has(getScopedDbName('user-revoke'))).toBe(false);
    });

    it('P0-3 : conserve meshcraft_reviews_db_${userId} et le brouillon local sur 401 session_invalid (contrairement à account_revoked)', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-expire', 'exp@chu.fr');
      clearLocalDraftSyncMeta('user-expire');

      const deletedDbs: string[] = [];
      const storesByDb = new Map<string, Map<string, unknown>>([
        [getScopedDbName('user-expire'), new Map()]
      ]);

      const mockIndexedDb = {
        databases: async () =>
          Array.from(storesByDb.keys()).map((name) => ({ name, version: 1 })),
        open: (name: string) => {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            if (!storesByDb.has(name)) {
              storesByDb.set(name, new Map());
            }
            const storeMap = storesByDb.get(name)!;
            const fakeDb = {
              objectStoreNames: { contains: () => true },
              createObjectStore: () => ({}),
              close: () => {},
              transaction: () => {
                const tx: Record<string, unknown> = {};
                return {
                  get oncomplete() { return tx.oncomplete; },
                  set oncomplete(fn: unknown) { tx.oncomplete = fn; },
                  get onerror() { return tx.onerror; },
                  set onerror(fn: unknown) { tx.onerror = fn; },
                  get onabort() { return tx.onabort; },
                  set onabort(fn: unknown) { tx.onabort = fn; },
                  objectStore: () => ({
                    put: (val: { id: string }) => {
                      storeMap.set(val.id, val);
                      queueMicrotask(() => {
                        if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
                      });
                    },
                    get: (id: string) => {
                      const r: Record<string, unknown> = { result: storeMap.get(id) };
                      queueMicrotask(() => {
                        if (typeof r.onsuccess === 'function') (r.onsuccess as () => void)();
                      });
                      return r;
                    },
                    getAll: () => {
                      const r: Record<string, unknown> = { result: Array.from(storeMap.values()) };
                      queueMicrotask(() => {
                        if (typeof r.onsuccess === 'function') (r.onsuccess as () => void)();
                      });
                      return r;
                    },
                    delete: (id: string) => {
                      storeMap.delete(id);
                      queueMicrotask(() => {
                        if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
                      });
                    }
                  })
                };
              }
            };
            req.result = fakeDb;
            if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
          });
          return req;
        },
        deleteDatabase: (name: string) => {
          deletedDbs.push(name);
          storesByDb.delete(name);
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
          });
          return req;
        }
      };

      vi.stubGlobal('indexedDB', mockIndexedDb);

      const authErrors: string[] = [];
      stubCloudFetch(db, token, (method, path) => {
        if (method === 'PUT' && path === '/api/reviews/rev-exp') {
          return new Response(JSON.stringify({ error: 'session_invalid' }), {
            status: 401,
            headers: {
              'Content-Type': 'application/json',
              [AUTH_ERROR_HEADER]: 'session_invalid'
            }
          });
        }
        return null;
      });

      const adapter = createCloudReviewStorageAdapter({
        userId: 'user-expire',
        onAuthError: (code) => authErrors.push(code)
      });

      await expect(adapter.saveReview(makeSnapshot('rev-exp', 2))).rejects.toBeInstanceOf(
        CloudAuthInvalidatedError
      );

      expect(authErrors).toEqual(['session_invalid']);
      // Base scopée strictement PRÉSERVÉE (non supprimée)
      expect(deletedDbs).not.toContain(getScopedDbName('user-expire'));
      expect(storesByDb.has(getScopedDbName('user-expire'))).toBe(true);

      // Flush local d'urgence avant démontage React -> écrit dans IDB + marque `dirty: true`
      const unsavedDraft = makeSnapshot('tmp', 2, { title: 'Travail non synchronisé' });
      await persistLocalDraftSnapshot('user-expire', unsavedDraft);
      expect(readLocalDraftSyncMeta('user-expire')?.dirty).toBe(true);
      expect(storesByDb.get(getScopedDbName('user-expire'))?.has(ACTIVE_DRAFT_ID)).toBe(true);
    });

    it('P0-5 : ensemence le tracker depuis D1 après F5 avant saveReview pour supprimer les articles/RoB zombies', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-f5', 'f5@chu.fr');
      const calls = stubCloudFetch(db, token);

      // Session 1 : sauvegarde rev-X avec 3 articles et 2 évaluations RoB
      const adapter1 = createCloudReviewStorageAdapter({ userId: 'user-f5' });
      const initialSnap = makeSnapshot('rev-X', 3, {
        robEvaluations: {
          'pmid:50000001': makeRob('pmid:50000001'),
          'pmid:50000002': makeRob('pmid:50000002')
        }
      });
      await adapter1.saveReview(initialSnap);
      expect(state.articles.size).toBe(3);
      expect(state.robs.size).toBe(2);
      adapter1.dispose();

      // Session 2 (post-F5) : nouvel adaptateur vierge qui liste les revues (connaît rev-X mais tracker non seedé)
      calls.length = 0;
      const adapter2 = createCloudReviewStorageAdapter({ userId: 'user-f5' });
      await adapter2.listReviews();

      // Utilisateur modifie l'équation (0 article, 0 RoB) et clique "Mettre à jour" sur rev-X
      const emptiedSnap = makeSnapshot('rev-X', 0, {
        title: 'Revue X révisée',
        robEvaluations: {}
      });
      await adapter2.saveReview(emptiedSnap);

      // Zéro article ni RoB zombie résiduel en D1 !
      expect(calls.some((c) => c.method === 'PATCH' && c.path === '/api/reviews/rev-X/rob')).toBe(true);
      expect(state.articles.size).toBe(0);
      expect(state.robs.size).toBe(0);
      adapter2.dispose();
    });

    it('P1-2 : neutralise le décalage d horloge client/serveur dans loadActiveDraft via le marqueur dirty', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-clock', 'clock@chu.fr');
      clearLocalDraftSyncMeta('user-clock');
      stubCloudFetch(db, token);

      // 1. Décision pure `shouldPreferLocalDraftOverCloud`
      expect(
        shouldPreferLocalDraftOverCloud({
          meta: { dirty: false, lastKnownCloudUpdatedAt: 1000 },
          cloudUpdatedAt: 500
        })
      ).toBe(false);
      expect(
        shouldPreferLocalDraftOverCloud({
          meta: { dirty: true, lastKnownCloudUpdatedAt: 1000 },
          cloudUpdatedAt: 1000
        })
      ).toBe(true);
      expect(
        shouldPreferLocalDraftOverCloud({
          meta: { dirty: true, lastKnownCloudUpdatedAt: 1000 },
          cloudUpdatedAt: 2000
        })
      ).toBe(false);

      // 2. Scénario réel : brouillon cloud à T=1000, brouillon local propre (dirty=false) avec horloge PC en avance (+1h)
      const adapter1 = createCloudReviewStorageAdapter({ userId: 'user-clock' });
      await adapter1.saveActiveDraftImmediate(makeSnapshot('tmp', 1, { title: 'Version Cloud Vérité' }));
      adapter1.dispose();

      const cloudRow = state.reviews.get(`user-clock::${ACTIVE_DRAFT_ID}`)!;
      writeLocalDraftSyncMeta('user-clock', {
        dirty: false,
        lastKnownCloudUpdatedAt: cloudRow.updated_at
      });
      const adapter2 = createCloudReviewStorageAdapter({ userId: 'user-clock' });
      const loaded = await adapter2.loadActiveDraft();
      expect(loaded?.title).toBe('Version Cloud Vérité');
      adapter2.dispose();
    });

    it('P0-1 : PATCH /rob sans PUT avance lastKnownCloudUpdatedAt de façon monotone et préserve IDB sur F5 avant fin de debounce', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-rob-wm', 'rob-wm@chu.fr');
      clearLocalDraftSyncMeta('user-rob-wm');
      const calls = stubCloudFetch(db, token);

      const adapter1 = createCloudReviewStorageAdapter({
        userId: 'user-rob-wm',
        draftCloudDebounceMs: 3_000
      });

      const baseSnap = makeSnapshot('tmp', 1, {
        title: 'Revue RoB Watermark',
        robEvaluations: {
          'pmid:100001': {
            recordId: 'pmid:100001',
            pmid: '100001',
            d1: 'low',
            d2: 'low',
            d3: 'low',
            d4: 'low',
            d5: 'low',
            overall: 'low',
            justification: 'Initial'
          }
        }
      });
      await adapter1.saveActiveDraftImmediate(baseSnap);
      const t1 = state.reviews.get(`user-rob-wm::${ACTIVE_DRAFT_ID}`)!.updated_at;
      expect(readLocalDraftSyncMeta('user-rob-wm')).toEqual({
        dirty: false,
        lastKnownCloudUpdatedAt: t1
      });

      // Modifier le RoB existant sans changer robAssessedCount -> PATCH /rob sans PUT
      calls.length = 0;
      await new Promise((r) => setTimeout(r, 5));
      const editedSnap1 = makeSnapshot('tmp', 1, {
        title: 'Revue RoB Watermark',
        robEvaluations: {
          'pmid:100001': {
            recordId: 'pmid:100001',
            pmid: '100001',
            d1: 'high',
            d2: 'low',
            d3: 'low',
            d4: 'low',
            d5: 'low',
            overall: 'high',
            justification: 'Édité 1'
          }
        }
      });
      await adapter1.saveActiveDraftImmediate(editedSnap1);

      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
      expect(calls.some((c) => c.method === 'PATCH' && c.path.endsWith('/rob'))).toBe(true);
      const t2 = state.reviews.get(`user-rob-wm::${ACTIVE_DRAFT_ID}`)!.updated_at;
      expect(t2).toBeGreaterThanOrEqual(t1);
      expect(readLocalDraftSyncMeta('user-rob-wm')?.lastKnownCloudUpdatedAt).toBe(t2);
      expect(readLocalDraftSyncMeta('user-rob-wm')?.dirty).toBe(false);

      // 2e édition en attente de debounce (non envoyée en D1) puis F5 immédiat
      const editedSnap2 = makeSnapshot('tmp', 1, {
        title: 'Revue RoB Watermark',
        robEvaluations: {
          'pmid:100001': {
            recordId: 'pmid:100001',
            pmid: '100001',
            d1: 'moderate',
            d2: 'low',
            d3: 'low',
            d4: 'low',
            d5: 'low',
            overall: 'moderate',
            justification: 'Édité 2 local avant F5'
          }
        }
      });
      await adapter1.saveActiveDraft(editedSnap2);
      adapter1.dispose();

      // Rechargement post-F5 : le brouillon local IDB DOIT être préféré à D1
      const adapter2 = createCloudReviewStorageAdapter({ userId: 'user-rob-wm' });
      const loaded = await adapter2.loadActiveDraft();
      expect(loaded?.robEvaluations['pmid:100001']?.d1).toBe('moderate');
      expect(loaded?.robEvaluations['pmid:100001']?.justification).toBe('Édité 2 local avant F5');
      adapter2.dispose();
    });

    it('P0-1 : PUT réussi suivi d un échec réseau sur PATCH /rob conserve le brouillon local IDB au reload', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-put-fail', 'put-fail@chu.fr');
      clearLocalDraftSyncMeta('user-put-fail');
      stubCloudFetch(db, token);

      const adapter1 = createCloudReviewStorageAdapter({ userId: 'user-put-fail' });
      await adapter1.saveActiveDraftImmediate(
        makeSnapshot('tmp', 1, { title: 'Revue Initiale', robEvaluations: {} })
      );

      // Injecter une panne réseau uniquement sur PATCH /rob après succès du PUT
      const origFetch = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          const method = (init?.method || 'GET').toUpperCase();
          if (method === 'PATCH' && urlStr.includes('/rob')) {
            throw new TypeError('Failed to fetch');
          }
          return origFetch(input, init);
        })
      );

      await new Promise((r) => setTimeout(r, 5));
      await adapter1.saveActiveDraftImmediate(
        makeSnapshot('tmp', 1, {
          title: 'Revue Initiale',
          robEvaluations: {
            'pmid:100001': {
              recordId: 'pmid:100001',
              pmid: '100001',
              d1: 'high',
              d2: 'moderate',
              d3: 'low',
              d4: 'low',
              d5: 'low',
              overall: 'high',
              justification: 'Sauvé en IDB malgré échec PATCH /rob'
            }
          }
        })
      );

      const cloudUpdatedAtAfterPut = state.reviews.get(`user-put-fail::${ACTIVE_DRAFT_ID}`)!.updated_at;
      const metaAfterPartial = readLocalDraftSyncMeta('user-put-fail');
      expect(metaAfterPartial?.dirty).toBe(true);
      expect(metaAfterPartial?.lastKnownCloudUpdatedAt).toBe(cloudUpdatedAtAfterPut);
      expect(state.robs.size).toBe(0);
      adapter1.dispose();

      // Reconnexion réseau + F5 : le brouillon local IDB doit survivre et synchroniser le RoB en D1
      stubCloudFetch(db, token);
      const adapter2 = createCloudReviewStorageAdapter({ userId: 'user-put-fail' });
      const loaded = await adapter2.loadActiveDraft();
      expect(loaded?.robEvaluations['pmid:100001']?.d1).toBe('high');
      expect(loaded?.robEvaluations['pmid:100001']?.justification).toBe(
        'Sauvé en IDB malgré échec PATCH /rob'
      );
      await adapter2.flushPendingSync();
      expect(state.robs.size).toBe(1);
      adapter2.dispose();
    });

    it('P1-1 : expose syncState=syncing et hasPendingSync()=true dès l armement du debounce puis synced après flush', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-pending', 'pending@chu.fr');
      clearLocalDraftSyncMeta('user-pending');
      stubCloudFetch(db, token);

      const observedStates: CloudSyncState[] = [];
      const adapter = createCloudReviewStorageAdapter({
        userId: 'user-pending',
        draftCloudDebounceMs: 3_000,
        onSyncStateChange: (s) => observedStates.push(s)
      });

      expect(adapter.hasPendingSync()).toBe(false);
      await adapter.saveActiveDraft(makeSnapshot('tmp', 1, { title: 'Brouillon en debounce' }));

      expect(adapter.getSyncState().status).toBe('syncing');
      expect(observedStates[observedStates.length - 1]?.status).toBe('syncing');
      expect(adapter.hasPendingSync()).toBe(true);

      await adapter.flushPendingSync();
      expect(adapter.getSyncState().status).toBe('synced');
      expect(adapter.hasPendingSync()).toBe(false);
      adapter.dispose();
    });

    it('P0-2 / P1-4 : préserve hasUnsavedNamedReviewChanges (true puis false) au round-trip D1/IDB', async () => {
      const { db, state } = createStrictMockD1();
      const token = await seedApprovedUser(state, 'user-unsaved-flag', 'unsaved@chu.fr');
      clearLocalDraftSyncMeta('user-unsaved-flag');
      stubCloudFetch(db, token);

      const adapter1 = createCloudReviewStorageAdapter({ userId: 'user-unsaved-flag' });
      await adapter1.saveActiveDraftImmediate(
        makeSnapshot('tmp', 1, {
          title: 'Revue nommée divergente',
          sourceReviewId: 'rev-42',
          hasUnsavedNamedReviewChanges: true
        })
      );
      adapter1.dispose();

      // Rechargement vierge (simule autre appareil ou post-F5)
      await purgeLocalReviewDatabases();
      clearLocalDraftSyncMeta('user-unsaved-flag');
      const adapter2 = createCloudReviewStorageAdapter({ userId: 'user-unsaved-flag' });
      const loadedDirty = await adapter2.loadActiveDraft();
      expect(loadedDirty?.sourceReviewId).toBe('rev-42');
      expect(loadedDirty?.hasUnsavedNamedReviewChanges).toBe(true);

      // Réalignement post-« Mettre à jour »
      await adapter2.saveActiveDraftImmediate(
        makeSnapshot('tmp', 1, {
          title: 'Revue nommée à jour',
          sourceReviewId: 'rev-42',
          hasUnsavedNamedReviewChanges: false
        })
      );
      adapter2.dispose();

      await purgeLocalReviewDatabases();
      clearLocalDraftSyncMeta('user-unsaved-flag');
      const adapter3 = createCloudReviewStorageAdapter({ userId: 'user-unsaved-flag' });
      const loadedClean = await adapter3.loadActiveDraft();
      expect(loadedClean?.sourceReviewId).toBe('rev-42');
      expect(loadedClean?.hasUnsavedNamedReviewChanges).toBe(false);
      adapter3.dispose();
    });
  });
});
