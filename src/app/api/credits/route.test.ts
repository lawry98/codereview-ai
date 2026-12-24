import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getConfig, getStore, resetStoreForTests } from '@/core';
import { guardRunAccess } from '@/lib/run-guard';
import { type CreditsStatusBody, VISITOR_COOKIE } from '@/lib/run-protocol';

import { dynamic, GET, runtime } from './route';

const SIGNING_SECRET = 'credits-route-test-signing-secret-'.padEnd(40, 'z');
const UPSTASH_TOKEN = 'upstash-credits-test-secret-token';

/** Every variable the route reads; each test starts with all of them unset, whatever the host environment has. */
const ENV_VARS = [
  'AI_PROVIDER',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'RATE_LIMIT_PER_DAY',
  'DEMO_DAILY_LIMIT',
  'DEMO_SIGNING_SECRET',
  'SHARE_TTL_DAYS',
] as const;

beforeEach(() => {
  for (const name of ENV_VARS) vi.stubEnv(name, undefined);
  vi.stubEnv('DEMO_SIGNING_SECRET', SIGNING_SECRET);
  // A fixed clock: every call in a test lands on the same UTC day.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
  resetStoreForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetStoreForTests();
});

function request({ cookie, ip = '203.0.113.50' }: { cookie?: string; ip?: string } = {}): Request {
  return new Request('http://localhost/api/credits', {
    headers: { 'x-forwarded-for': ip, ...(cookie ? { cookie } : {}) },
  });
}

async function callCredits(options?: { cookie?: string; ip?: string }) {
  const response = await GET(request(options));
  const text = await response.text();
  return { response, text, body: JSON.parse(text) as CreditsStatusBody };
}

describe('GET /api/credits', () => {
  it('runs on Node at request time', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
  });

  it('reports full credits for a new visitor, uncached, and issues the visitor cookie', async () => {
    const { response, body } = await callCredits();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(body).toEqual({
      limit: 3,
      remaining: 3,
      globalLimit: 30,
      globalRemaining: 30,
      resetAt: '2026-06-16T00:00:00.000Z',
    });
    const [setCookie] = response.headers.getSetCookie();
    expect(setCookie).toMatch(new RegExp(`^${VISITOR_COOKIE}=[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}; Path=/; HttpOnly`));
  });

  it('reuses a valid cookie without a new Set-Cookie and never consumes a credit', async () => {
    const first = await callCredits();
    const cookie = first.response.headers.getSetCookie()[0].split(';', 1)[0];

    for (let i = 0; i < 3; i += 1) {
      const again = await callCredits({ cookie });
      expect(again.response.headers.getSetCookie()).toEqual([]);
      expect(again.body.remaining).toBe(3);
      expect(again.body.globalRemaining).toBe(30);
    }

    // A run charged to the same visitor shows up in the next status.
    const config = getConfig();
    const access = await guardRunAccess(request({ cookie }), { config, store: getStore(config), byok: null });
    expect(access).toMatchObject({ ok: true, remaining: 2 });

    const after = await callCredits({ cookie });
    expect(after.body).toMatchObject({ limit: 3, remaining: 2, globalRemaining: 29 });
  });

  it('honours RATE_LIMIT_PER_DAY and DEMO_DAILY_LIMIT', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '5');
    vi.stubEnv('DEMO_DAILY_LIMIT', '12');
    const { body } = await callCredits();
    expect(body).toMatchObject({ limit: 5, remaining: 5, globalLimit: 12, globalRemaining: 12 });
  });

  it('answers a generic 500 on a configuration error without echoing any value', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'not-a-url');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', UPSTASH_TOKEN);

    const response = await GET(request());
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ error: 'Service configuration error. Please contact support.' });
    expect(response.headers.getSetCookie()).toEqual([]);
    for (const value of [UPSTASH_TOKEN, SIGNING_SECRET]) {
      expect(text).not.toContain(value);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(value);
    }
  });
});
