import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest as apiMiddleware, REQUEST_ID_HEADER } from '../../functions/api/_middleware';
import type { Env, PagesFunctionData } from '../../functions/_shared/types';
import {
  buildSanitizedClientDiagnostic,
  sanitizeComponentStack,
  sanitizeDiagnosticText
} from '../../src/services/clientDiagnosticService';

function makeMinimalDb(): D1Database {
  const stmt = {
    bind: () => stmt,
    first: async () => null,
    all: async () => ({ results: [], success: true, meta: {} }),
    run: async () => ({ success: true, meta: { changes: 0 } }),
    raw: async () => []
  };
  return {
    prepare: () => stmt,
    batch: async () => [],
    exec: async () => ({ count: 0, duration: 0 }),
    dump: async () => new ArrayBuffer(0)
  } as unknown as D1Database;
}

function makeMiddlewareContext(params: {
  url: string;
  method?: string;
  env?: Partial<Env>;
  next: () => Promise<Response>;
}): Parameters<typeof apiMiddleware>[0] {
  const request = new Request(params.url, { method: params.method ?? 'GET' });
  const env: Env = {
    DB: makeMinimalDb(),
    ...params.env
  };
  const data: PagesFunctionData = { user: null, sessionIdHash: null };
  return {
    request,
    env,
    data,
    params: {},
    functionPath: '/api',
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    next: params.next
  } as unknown as Parameters<typeof apiMiddleware>[0];
}

describe('clientDiagnosticService (sanitized RootErrorBoundary payload)', () => {
  it('redacts API keys, auth headers, query secrets, and emails while truncating safely', () => {
    const raw =
      'Failed for user doctor@chu-rouen.fr with key sk-proj-AbCdEf1234567890 and Bearer eyJhbGciOiJIUzI1NiJ9.abc and api_key=MYSECRET123';
    const cleaned = sanitizeDiagnosticText(raw, 300);

    expect(cleaned).not.toContain('doctor@chu-rouen.fr');
    expect(cleaned).not.toContain('sk-proj-AbCdEf1234567890');
    expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(cleaned).not.toContain('MYSECRET123');
    expect(cleaned).toContain('[REDACTED_EMAIL]');
    expect(cleaned).toContain('[REDACTED_KEY]');
    expect(cleaned).toContain('[REDACTED_AUTH]');
    expect(cleaned).toContain('api_key=[REDACTED]');

    const truncated = sanitizeDiagnosticText('a'.repeat(50), 20);
    expect(truncated.length).toBe(20);
    expect(truncated.endsWith('…')).toBe(true);
  });

  it('caps component stack to 8 lines and strips secrets', () => {
    const lines = Array.from({ length: 14 }, (_, idx) =>
      idx === 1 ? 'at SecretComp (token=abc123def)' : `at Component${idx}`
    ).join('\n');
    const cleaned = sanitizeComponentStack(lines);
    const outLines = cleaned.split('\n');
    expect(outLines.length).toBe(8);
    expect(cleaned).not.toContain('abc123def');
    expect(cleaned).toContain('token=[REDACTED]');
  });

  it('builds compact diagnostic without query string, hash, PII, or secrets in FR and EN', () => {
    const frText = buildSanitizedClientDiagnostic({
      errorName: 'TypeError',
      errorMessage: 'Cannot read property foo for alice@example.org',
      componentStack: '\n  at Step4Rob2Tab\n  at PrismaFlowchart\n',
      pathname: '/review/42?linked=google&token=secret999#step4',
      locale: 'fr',
      timestampIso: '2026-04-19T10:00:00.000Z',
      userAgent: 'Mozilla/5.0 TestBrowser'
    });

    expect(frText).toContain('MeSHcraft Studio — Technical Diagnostic');
    expect(frText).toContain('Timestamp: 2026-04-19T10:00:00.000Z');
    expect(frText).toContain('Locale: fr');
    expect(frText).toContain('Path: /review/42');
    expect(frText).not.toContain('linked=google');
    expect(frText).not.toContain('secret999');
    expect(frText).not.toContain('#step4');
    expect(frText).not.toContain('alice@example.org');
    expect(frText).toContain('[REDACTED_EMAIL]');
    expect(frText).toContain('at Step4Rob2Tab');
    expect(frText).toContain('Aucun contenu de revue, texte clinique ni clé API inclus');

    const enText = buildSanitizedClientDiagnostic({
      errorName: 'RangeError',
      errorMessage: 'Invalid date',
      pathname: '/',
      locale: 'en',
      timestampIso: '2026-04-19T10:00:00.000Z'
    });
    expect(enText).toContain('Locale: en');
    expect(enText).toContain('No review content, clinical text, or API keys included');
  });
});

describe('functions/api/_middleware.ts observability (X-Request-Id & structured error logs)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('attaches X-Request-Id on normal 200 and 401 responses without emitting console.error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const okCtx = makeMiddlewareContext({
      url: 'https://app.example.test/api/auth/login/google',
      next: async () => new Response('ok', { status: 200 })
    });
    const okRes = await apiMiddleware(okCtx);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get(REQUEST_ID_HEADER)).toMatch(/^[a-z0-9-]{8}$/i);

    const unauthCtx = makeMiddlewareContext({
      url: 'https://app.example.test/api/reviews',
      next: async () => new Response('should not run', { status: 200 })
    });
    const unauthRes = await apiMiddleware(unauthCtx);
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get(REQUEST_ID_HEADER)).toMatch(/^[a-z0-9-]{8}$/i);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('emits structured JSON error log on 503 missing D1 and 429 rate-limited response without query string', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const noDbCtx = makeMiddlewareContext({
      url: 'https://app.example.test/api/auth/me?secret=should_not_log',
      env: { DB: undefined as unknown as D1Database },
      next: async () => new Response('never', { status: 200 })
    });
    const res503 = await apiMiddleware(noDbCtx);
    expect(res503.status).toBe(503);
    const reqId503 = res503.headers.get(REQUEST_ID_HEADER);
    expect(reqId503).toBeTruthy();
    const body503 = (await res503.json()) as { error: string; requestId: string };
    expect(body503.error).toBe('service_unavailable');
    expect(body503.requestId).toBe(reqId503);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged503 = JSON.parse(String(errorSpy.mock.calls[0][0])) as Record<string, unknown>;
    expect(logged503.event).toBe('api_error_response');
    expect(logged503.request_id).toBe(reqId503);
    expect(logged503.path).toBe('/api/auth/me');
    expect(logged503.status).toBe(503);
    expect(typeof logged503.latency_ms).toBe('number');
    expect(JSON.stringify(logged503)).not.toContain('should_not_log');

    const rateLimitCtx = makeMiddlewareContext({
      url: 'https://app.example.test/api/auth/me?token=xyz999',
      next: async () => new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429 })
    });
    const res429 = await apiMiddleware(rateLimitCtx);
    expect(res429.status).toBe(429);
    expect(errorSpy).toHaveBeenCalledTimes(2);
    const logged429 = JSON.parse(String(errorSpy.mock.calls[1][0])) as Record<string, unknown>;
    expect(logged429.event).toBe('api_error_response');
    expect(logged429.status).toBe(429);
    expect(logged429.path).toBe('/api/auth/me');
    expect(JSON.stringify(logged429)).not.toContain('xyz999');
  });

  it('catches unhandled downstream exceptions, redacts secrets/emails in logs, and returns 500 with X-Request-Id', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const crashCtx = makeMiddlewareContext({
      url: 'https://app.example.test/api/auth/me?email=leak@test.fr',
      next: async () => {
        throw new TypeError('Upstream crash for user@hospital.org using sk-live-9876543210abcdef');
      }
    });

    const res = await apiMiddleware(crashCtx);
    expect(res.status).toBe(500);
    const requestId = res.headers.get(REQUEST_ID_HEADER);
    expect(requestId).toBeTruthy();

    const body = (await res.json()) as { error: string; message: string; requestId: string };
    expect(body.error).toBe('internal_error');
    expect(body.requestId).toBe(requestId);
    expect(body.message).not.toContain('sk-live-');
    expect(body.message).not.toContain('user@hospital.org');

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const rawLog = String(errorSpy.mock.calls[0][0]);
    expect(rawLog).not.toContain('sk-live-9876543210abcdef');
    expect(rawLog).not.toContain('user@hospital.org');
    expect(rawLog).not.toContain('leak@test.fr');

    const parsed = JSON.parse(rawLog) as Record<string, unknown>;
    expect(parsed.event).toBe('api_unhandled_error');
    expect(parsed.request_id).toBe(requestId);
    expect(parsed.status).toBe(500);
    expect(parsed.path).toBe('/api/auth/me');
    expect(parsed.error_name).toBe('TypeError');
    expect(String(parsed.error_message)).toContain('[REDACTED_EMAIL]');
    expect(String(parsed.error_message)).toContain('[REDACTED_KEY]');
  });
});
