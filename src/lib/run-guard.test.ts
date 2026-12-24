import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BYOK_INVALID_MESSAGE,
  ConfigError,
  createMemoryStore,
  getConfig,
  InputError,
  type KeyValueStore,
} from '@/core';

import {
  creditsExhaustedMessage,
  guardRunAccess,
  readJsonBody,
  resolveVisitor,
  setupErrorResponse,
  splitByok,
  VISITOR_COOKIE_MAX_AGE_SECONDS,
} from './run-guard';
import {
  CREDITS_LIMIT_HEADER,
  CREDITS_REMAINING_HEADER,
  type CreditsErrorBody,
  VISITOR_COOKIE,
} from './run-protocol';

// Built at runtime so the repo never contains a literal key-shaped string.
const API_KEY = 'sk-' + 'ant-' + 'k'.repeat(40);
const SECRET = 'run-guard-test-signing-secret-'.padEnd(40, 'x');
const NOW = new Date('2026-06-15T12:00:00.000Z');
const URL_HTTP = 'http://localhost/api/review';

afterEach(() => {
  vi.restoreAllMocks();
});

function jsonRequest(body: BodyInit | null, headers: Record<string, string> = {}): Request {
  return new Request(URL_HTTP, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function getRequest({
  url = URL_HTTP,
  ip = '203.0.113.7',
  cookie,
  headers = {},
}: { url?: string; ip?: string; cookie?: string; headers?: Record<string, string> } = {}): Request {
  return new Request(url, {
    headers: { 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}), ...headers },
  });
}

/** The `name=value` part of a Set-Cookie header, as a browser would send it back. */
function cookiePair(setCookie: string | null | undefined): string {
  expect(setCookie).toBeTruthy();
  return String(setCookie).split(';', 1)[0];
}

function config(env: Record<string, string> = {}) {
  return getConfig({ DEMO_SIGNING_SECRET: SECRET, ...env });
}

describe('readJsonBody', () => {
  it('returns the parsed object for a JSON body, with or without content-type parameters', async () => {
    for (const contentType of ['application/json', 'application/json; charset=utf-8', 'Application/JSON ;foo=bar']) {
      const result = await readJsonBody(jsonRequest('{"url":"x"}', { 'content-type': contentType }), 1024);
      expect(result, contentType).toEqual({ ok: true, body: { url: 'x' } });
    }
  });

  it('answers 415 unless the content type is application/json', async () => {
    for (const contentType of ['text/plain', 'application/jsonp', 'multipart/form-data; boundary=x', '']) {
      const result = await readJsonBody(jsonRequest('{}', { 'content-type': contentType }), 1024);
      expect(result.ok, contentType).toBe(false);
      if (result.ok) continue;
      expect(result.response.status).toBe(415);
      expect(await result.response.json()).toEqual({ error: 'Content-Type must be application/json' });
    }
    const noType = new Request(URL_HTTP, { method: 'POST', body: new Uint8Array([123, 125]) });
    expect(noType.headers.get('content-type')).toBeNull();
    const result = await readJsonBody(noType, 1024);
    expect(result.ok ? 200 : result.response.status).toBe(415);
  });

  it('answers 413 for a declared or actual body above the cap', async () => {
    const declared = await readJsonBody(jsonRequest('{}', { 'content-length': '2048' }), 1024);
    expect(declared.ok ? 200 : declared.response.status).toBe(413);

    // A streamed body with no content-length: reading stops at the cap.
    const encoder = new TextEncoder();
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 100) controller.close();
        else controller.enqueue(encoder.encode(`"${'a'.repeat(510)}",`));
      },
    });
    const streamed = new Request(URL_HTTP, {
      method: 'POST',
      body: stream,
      headers: { 'content-type': 'application/json' },
      duplex: 'half',
    } as RequestInit);
    const result = await readJsonBody(streamed, 1024);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(413);
      expect(await result.response.json()).toEqual({ error: 'Request body is too large' });
    }
    expect(pulls).toBeLessThan(10);
  });

  it('answers 400 for malformed JSON and for JSON that is not an object', async () => {
    const malformed = await readJsonBody(jsonRequest('{"url":'), 1024);
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.response.status).toBe(400);
      expect(await malformed.response.json()).toEqual({ error: 'Request body must be valid JSON' });
    }
    for (const body of ['[1,2]', 'null', '"text"', '42']) {
      const result = await readJsonBody(jsonRequest(body), 1024);
      expect(result.ok, body).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(400);
        expect(await result.response.json()).toEqual({ error: 'Request body must be a JSON object' });
      }
    }
    const empty = await readJsonBody(jsonRequest(null), 1024);
    expect(empty.ok ? 200 : empty.response.status).toBe(400);
  });
});

describe('splitByok', () => {
  it('separates a valid key from the rest of the body', () => {
    const { input, byok } = splitByok({ demo: 'ts-sql-injection', byok: { provider: 'anthropic', apiKey: ` ${API_KEY} ` } });
    expect(input).toEqual({ demo: 'ts-sql-injection' });
    expect(byok).toEqual({ provider: 'anthropic', apiKey: API_KEY });
  });

  it('returns a null key when the body has none', () => {
    expect(splitByok({ url: 'https://github.com/o/r/pull/1' })).toEqual({
      input: { url: 'https://github.com/o/r/pull/1' },
      byok: null,
    });
    expect(splitByok({ url: 'x', byok: null })).toEqual({ input: { url: 'x' }, byok: null });
  });

  it('throws an InputError that never contains the key, mapped to a 400 free of it', async () => {
    const invalid = [
      { provider: 'mistral', apiKey: API_KEY },
      { provider: 'openai', apiKey: `${API_KEY} with spaces` },
      { provider: 'anthropic', apiKey: API_KEY.repeat(20) },
      API_KEY,
    ];
    for (const byok of invalid) {
      let thrown: unknown;
      try {
        splitByok({ url: 'x', byok });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(InputError);
      const error = thrown as InputError;
      expect(error.message).toBe(BYOK_INVALID_MESSAGE);
      expect(JSON.stringify({ message: error.message, issues: error.issues })).not.toContain(API_KEY);

      const response = setupErrorResponse(error, 'test');
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: BYOK_INVALID_MESSAGE });
      expect(text).not.toContain(API_KEY.slice(0, 20));
    }
  });
});

describe('resolveVisitor', () => {
  it('issues a new signed HttpOnly cookie without Secure over http', async () => {
    const { visitorId, setCookie } = await resolveVisitor(getRequest(), SECRET);
    expect(visitorId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(setCookie).toMatch(new RegExp(`^${VISITOR_COOKIE}=${visitorId}\\.[A-Za-z0-9_-]{43}; `));
    expect(setCookie).toContain('; Path=/; HttpOnly; SameSite=Lax; ');
    expect(setCookie).toContain(`Max-Age=${VISITOR_COOKIE_MAX_AGE_SECONDS}`);
    expect(setCookie).not.toContain('Secure');
  });

  it('adds Secure when the request URL or x-forwarded-proto is https', async () => {
    const https = await resolveVisitor(getRequest({ url: 'https://example.com/api/review' }), SECRET);
    expect(https.setCookie).toMatch(/; Secure$/);
    const forwarded = await resolveVisitor(getRequest({ headers: { 'x-forwarded-proto': 'https, http' } }), SECRET);
    expect(forwarded.setCookie).toMatch(/; Secure$/);
    const plain = await resolveVisitor(getRequest({ headers: { 'x-forwarded-proto': 'http' } }), SECRET);
    expect(plain.setCookie).not.toContain('Secure');
  });

  it('reuses a valid signed cookie and replaces a tampered or foreign one', async () => {
    const first = await resolveVisitor(getRequest(), SECRET);
    const cookie = cookiePair(first.setCookie);

    const reused = await resolveVisitor(getRequest({ cookie: `theme=dark; ${cookie}; other=1` }), SECRET);
    expect(reused).toEqual({ visitorId: first.visitorId, setCookie: null });

    const value = cookie.slice(VISITOR_COOKIE.length + 1);
    const tampered = `${VISITOR_COOKIE}=${value.slice(0, -1)}${value.endsWith('A') ? 'B' : 'A'}`;
    const replaced = await resolveVisitor(getRequest({ cookie: tampered }), SECRET);
    expect(replaced.visitorId).not.toBe(first.visitorId);
    expect(replaced.setCookie).not.toBeNull();

    const otherSecret = await resolveVisitor(getRequest({ cookie }), `${SECRET}-rotated`);
    expect(otherSecret.visitorId).not.toBe(first.visitorId);
    expect(otherSecret.setCookie).not.toBeNull();

    // A stale duplicate before the valid value does not hide it.
    const duplicate = await resolveVisitor(getRequest({ cookie: `${tampered}; ${cookie}` }), SECRET);
    expect(duplicate).toEqual({ visitorId: first.visitorId, setCookie: null });
  });
});

describe('guardRunAccess', () => {
  it('allows runs up to the visitor cap, then answers 429 credits_exhausted (scope visitor)', async () => {
    const store = createMemoryStore();
    const cfg = config({ RATE_LIMIT_PER_DAY: '2' });

    const first = await guardRunAccess(getRequest(), { config: cfg, store, byok: null, now: NOW });
    expect(first).toMatchObject({ ok: true, byok: false, remaining: 1 });
    if (!first.ok) throw new Error('expected access');
    expect(first.headers[CREDITS_REMAINING_HEADER]).toBe('1');
    expect(first.headers[CREDITS_LIMIT_HEADER]).toBe('2');
    const cookie = cookiePair(first.headers['Set-Cookie']);

    const second = await guardRunAccess(getRequest({ cookie }), { config: cfg, store, byok: null, now: NOW });
    expect(second).toMatchObject({ ok: true, byok: false, remaining: 0 });
    if (!second.ok) throw new Error('expected access');
    expect(second.headers['Set-Cookie']).toBeUndefined();
    expect(second.headers[CREDITS_REMAINING_HEADER]).toBe('0');

    const third = await guardRunAccess(getRequest({ cookie }), { config: cfg, store, byok: null, now: NOW });
    expect(third.ok).toBe(false);
    if (third.ok) throw new Error('expected a 429');
    expect(third.response.status).toBe(429);
    expect(third.response.headers.get('content-type')).toContain('application/json');
    expect(third.response.headers.get(CREDITS_REMAINING_HEADER)).toBe('0');
    expect(third.response.headers.get(CREDITS_LIMIT_HEADER)).toBe('2');
    const body = (await third.response.json()) as CreditsErrorBody;
    expect(body).toEqual({
      error: expect.any(String),
      code: 'credits_exhausted',
      scope: 'visitor',
      resetAt: '2026-06-16T00:00:00.000Z',
      byokAccepted: true,
    });
    expect(body.error).toContain('visitor limit');
    expect(body.error).toContain('2026-06-16T00:00:00.000Z');
    expect(body.error).toContain('API key');
  });

  it('includes Set-Cookie on a 429 for a new visitor and denies on the global cap (scope global)', async () => {
    const store = createMemoryStore();
    const cfg = config({ RATE_LIMIT_PER_DAY: '5', DEMO_DAILY_LIMIT: '2' });
    const run = (ip: string) => guardRunAccess(getRequest({ ip }), { config: cfg, store, byok: null, now: NOW });

    expect(await run('198.51.100.1')).toMatchObject({ ok: true, remaining: 4 });
    expect(await run('198.51.100.2')).toMatchObject({ ok: true, remaining: 4 });
    const denied = await run('198.51.100.3');
    expect(denied.ok).toBe(false);
    if (denied.ok) throw new Error('expected a 429');
    expect(denied.response.status).toBe(429);
    expect(denied.response.headers.getSetCookie()).toHaveLength(1);
    expect(denied.response.headers.getSetCookie()[0]).toMatch(new RegExp(`^${VISITOR_COOKIE}=`));
    const body = (await denied.response.json()) as CreditsErrorBody;
    expect(body).toMatchObject({ code: 'credits_exhausted', scope: 'global', byokAccepted: true });
    expect(body.error).toContain('global limit');
  });

  it('denies new visitors behind one IP past the per-IP cap (scope ip)', async () => {
    const store = createMemoryStore();
    const cfg = config({ RATE_LIMIT_PER_DAY: '1' });
    const run = () => guardRunAccess(getRequest({ ip: '192.0.2.9' }), { config: cfg, store, byok: null, now: NOW });

    for (let i = 0; i < 3; i += 1) expect((await run()).ok).toBe(true);
    const denied = await run();
    if (denied.ok) throw new Error('expected a 429');
    expect(await denied.response.json()).toMatchObject({ scope: 'ip' });
  });

  it('stores only hashed IPs and verified visitor ids', async () => {
    const store = createMemoryStore();
    const incr = vi.spyOn(store, 'incr');
    await guardRunAccess(getRequest({ ip: '203.0.113.200' }), { config: config(), store, byok: null, now: NOW });
    const keys = incr.mock.calls.map(([key]) => key);
    expect(keys).toHaveLength(3);
    expect(keys.join(' ')).not.toContain('203.0.113.200');
  });

  it('lets BYOK runs through without touching the store or issuing a cookie', async () => {
    const fail = () => {
      throw new Error('store must not be used');
    };
    const store: KeyValueStore = {
      kind: 'memory',
      get: vi.fn(fail),
      set: vi.fn(fail),
      incr: vi.fn(fail),
      del: vi.fn(fail),
    };
    const result = await guardRunAccess(getRequest(), {
      config: config({ RATE_LIMIT_PER_DAY: '1' }),
      store,
      byok: { provider: 'anthropic', apiKey: API_KEY },
    });
    expect(result).toEqual({ ok: true, byok: true, headers: {} });
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
    expect(store.incr).not.toHaveBeenCalled();
    expect(store.del).not.toHaveBeenCalled();
  });
});

describe('creditsExhaustedMessage', () => {
  it('names each scope with its cap', () => {
    const limits = { perVisitor: 3, perIp: 9, globalDaily: 30 };
    const resetAt = '2026-06-16T00:00:00.000Z';
    expect(creditsExhaustedMessage('visitor', limits, resetAt)).toContain('3 free live runs');
    expect(creditsExhaustedMessage('ip', limits, resetAt)).toContain('9 free live runs for your network');
    expect(creditsExhaustedMessage('global', limits, resetAt)).toContain('30 free live runs shared by all visitors');
    expect(creditsExhaustedMessage('ip', limits, resetAt)).toMatch(/ Add your own Anthropic or OpenAI API key /);
  });

  it('ends with the given advice instead of the BYOK hint', () => {
    const limits = { perVisitor: 3, perIp: 9, globalDaily: 30 };
    const message = creditsExhaustedMessage('ip', limits, '2026-06-16T00:00:00.000Z', 'Try again tomorrow.');
    expect(message).toBe(
      'Free demo runs are used up: you have reached the daily limit of 9 free live runs for your network (ip limit). ' +
        'They reset at midnight UTC (2026-06-16T00:00:00.000Z). Try again tomorrow.'
    );
  });
});

describe('setupErrorResponse', () => {
  it('maps config and unexpected errors to generic 500s, logging no message of unknown errors', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const config500 = setupErrorResponse(new ConfigError('UPSTASH_REDIS_REST_URL must be an http(s) URL'), 'test');
    expect(config500.status).toBe(500);
    expect(await config500.json()).toEqual({ error: 'Service configuration error. Please contact support.' });

    const leaky = new Error(`provider said ${API_KEY}`);
    const unknown500 = setupErrorResponse(leaky, 'test');
    expect(unknown500.status).toBe(500);
    expect(await unknown500.text()).not.toContain(API_KEY);
    expect(JSON.stringify(error.mock.calls)).not.toContain(API_KEY);
  });
});
