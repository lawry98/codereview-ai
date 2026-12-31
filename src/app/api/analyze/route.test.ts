/**
 * POST /api/analyze with the default Mock provider and the in-memory store: no network, no keys. Snippet reviews
 * share the demo-credit budget with `/api/review` and accept a personal key (BYOK) that skips it.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type CreateProviderOptions,
  createMockProvider,
  getConfig,
  getStore,
  type KeyValueStore,
  MAX_CODE_LENGTH,
  OutputValidationError,
  ProviderError,
  REDACTED,
  resetStoreForTests,
  ReviewResultSchema,
  type LLMProvider,
} from '@/core';
import { mockTextResponse } from '@/core/llm/mock';
import { costUsd, getModelPrice } from '@/core/llm/pricing';
import {
  CREDITS_LIMIT_HEADER,
  CREDITS_REMAINING_HEADER,
  type CreditsErrorBody,
  VISITOR_COOKIE,
} from '@/lib/run-protocol';

// Records every createProvider call and lets a test swap in its own provider; by default the real factory runs
// (driven by AI_PROVIDER).
const providerOverride = vi.hoisted(() => ({
  current: null as null | ((options: CreateProviderOptions) => LLMProvider),
  calls: [] as CreateProviderOptions[],
}));

vi.mock('@/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core')>();
  return {
    ...actual,
    createProvider: (options: CreateProviderOptions = {}) => {
      providerOverride.calls.push(options);
      return providerOverride.current ? providerOverride.current(options) : actual.createProvider(options);
    },
  };
});

import { POST as REVIEW_POST } from '../review/route';
import { POST } from './route';

const SECRET = 'sk-test-SECRET-VALUE-do-not-leak';
const SNIPPET = 'function add(a, b) {\n  var total = a + b;\n  console.log(total);\n  return total;\n}\n';
const INPUT = { code: SNIPPET, language: 'javascript' };
const DEMO_SLUG = 'ts-sql-injection';
// A BYOK key that matches none of the key-shaped redaction patterns, so only exact-value redaction can hide it. Built
// at runtime so the repo never holds a literal key-shaped string.
const BYOK_KEY = ['visitor', 'snippet', 'key', 'Zx8Cv2Bn6Mq4Lw0Pe'].join('_');
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

let ipCounter = 0;

/** A fresh client IP per call site, so tests do not share credit counters unless they mean to. */
function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${ipCounter}`;
}

interface PostOptions {
  ip?: string;
  raw?: string;
  headers?: Record<string, string>;
}

function post(body: unknown, { ip = nextIp(), raw, headers = {} }: PostOptions = {}): Promise<Response> {
  return POST(
    new NextRequest('http://localhost/api/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...headers },
      body: raw ?? JSON.stringify(body),
    })
  );
}

/** The process store the route uses (memory: no Upstash env in these tests). */
function routeStore(): KeyValueStore {
  return getStore(getConfig());
}

/** `cr_vid=<signed value>` from a Set-Cookie header. */
function cookiePair(setCookie: string | null): string {
  expect(setCookie).toMatch(new RegExp(`^${VISITOR_COOKIE}=`));
  return setCookie!.split(';', 1)[0];
}

/** Every response header as `name: value` lines. */
function headerDump(response: Response): string {
  return [...response.headers].map(([name, value]) => `${name}: ${value}`).join('\n');
}

/** Everything any console method was called with, as one string. */
function consoleDump(): string {
  return JSON.stringify(CONSOLE_METHODS.map((method) => vi.mocked(console[method]).mock.calls));
}

/** A provider whose every call fails with `error` (for error-mapping tests). */
function failingProvider(error: Error): LLMProvider {
  return {
    id: 'anthropic',
    model: 'test-model',
    simulated: false,
    chat: async () => {
      throw error;
    },
    stream: async function* () {
      throw error;
    },
  };
}

/**
 * A stand-in for a provider built from the visitor's key: Mock-backed, but it echoes the key into the review summary
 * (as a careless upstream might), so the test proves the route redacts it rather than never seeing it.
 */
function keyEchoingProvider(apiKey: string): LLMProvider {
  const mock = createMockProvider();
  return {
    id: 'anthropic',
    model: 'byok-test-model',
    simulated: true,
    chat: async (request, options) => {
      const response = await mock.chat(request, options);
      const result = JSON.parse(response.text) as { summary: string };
      return mockTextResponse(JSON.stringify({ ...result, summary: `${result.summary} ${apiKey}` }), {
        model: response.model,
      });
    },
    stream: (request, options) => mock.stream(request, options),
  };
}

beforeEach(() => {
  // Zero-secret baseline: mock provider, in-memory store, default credit caps.
  vi.stubEnv('AI_PROVIDER', 'mock');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('RATE_LIMIT_PER_DAY', '');
  vi.stubEnv('DEMO_DAILY_LIMIT', '');
  vi.stubEnv('DEMO_SIGNING_SECRET', '');
  resetStoreForTests();
  providerOverride.current = null;
  providerOverride.calls = [];
  for (const method of CONSOLE_METHODS) vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetStoreForTests();
});

describe('POST /api/analyze with the mock provider', () => {
  it('returns a schema-valid, simulated review with finding ids, credit info and a visitor cookie', async () => {
    const res = await post(INPUT);
    expect(res.status).toBe(200);
    expect(res.headers.get(CREDITS_REMAINING_HEADER)).toBe('2');
    expect(res.headers.get(CREDITS_LIMIT_HEADER)).toBe('3');
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toContain('HttpOnly');
    cookiePair(setCookie);

    const body = await res.json();
    expect(body).toMatchObject({
      simulated: true,
      provider: 'mock',
      model: 'mock-1',
      rateLimit: { remaining: 2, limit: 3 },
    });

    // A simulated review has tokens but no cost.
    expect(body.usage).toEqual({ inputTokens: expect.any(Number), outputTokens: expect.any(Number) });
    expect(body).not.toHaveProperty('costUsd');
    expect(body.findings[0].title).toBe('var ignores block scope and is hoisted');

    const { simulated, provider, model, rateLimit, usage, ...result } = body;
    void simulated;
    void provider;
    void model;
    void rateLimit;
    void usage;
    expect(ReviewResultSchema.safeParse(result).success).toBe(true);
    expect(body.findings.length).toBeGreaterThan(0);
    body.findings.forEach((finding: { id: string }, index: number) => {
      expect(finding.id).toBe(`f${index + 1}`);
    });
    expect(providerOverride.calls).toHaveLength(1);
    expect(providerOverride.calls[0].apiKey).toBeUndefined();
  });
});

describe('POST /api/analyze usage and cost', () => {
  const usage = { inputTokens: 40_000, outputTokens: 2_000 };

  /** A real-looking provider: the Mock's review, reported as `model` with fixed token counts. */
  function realProvider(model: string): LLMProvider {
    const mock = createMockProvider();
    return {
      id: 'anthropic',
      model,
      simulated: false,
      chat: async (request, options) => mockTextResponse((await mock.chat(request, options)).text, { model, usage }),
      stream: (request, options) => mock.stream(request, options),
    };
  }

  it('returns tokens and cost when the price of the model is known', async () => {
    providerOverride.current = () => realProvider('claude-opus-5-5');
    const body = await (await post(INPUT)).json();
    const price = getModelPrice('anthropic', 'claude-opus-5-5')!;
    expect(body.usage).toEqual(usage);
    expect(body.costUsd).toBeCloseTo(costUsd(usage, price), 6);
  });

  it('returns only the tokens when it is not', async () => {
    providerOverride.current = () => realProvider('unpriced-model');
    const body = await (await post(INPUT)).json();
    expect(body.usage).toEqual(usage);
    expect(body).not.toHaveProperty('costUsd');
  });
});

describe('POST /api/analyze demo credits', () => {
  it('charges a credit per review on the signed visitor cookie and answers 429 credits_exhausted at the cap', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '2');
    const ip = nextIp();

    const first = await post(INPUT, { ip });
    expect(first.status).toBe(200);
    expect(first.headers.get(CREDITS_REMAINING_HEADER)).toBe('1');
    expect(first.headers.get(CREDITS_LIMIT_HEADER)).toBe('2');
    expect((await first.json()).rateLimit).toEqual({ remaining: 1, limit: 2 });
    const cookie = cookiePair(first.headers.get('set-cookie'));

    // The cookie is honoured: no new visitor id, the same counter.
    const second = await post(INPUT, { ip, headers: { cookie } });
    expect(second.status).toBe(200);
    expect(second.headers.get('set-cookie')).toBeNull();
    expect(second.headers.get(CREDITS_REMAINING_HEADER)).toBe('0');
    expect((await second.json()).rateLimit).toEqual({ remaining: 0, limit: 2 });

    // Rejected before the model is called: this provider would turn a model call into a 500.
    providerOverride.current = () => failingProvider(new Error('the model must not be called'));
    const third = await post(INPUT, { ip, headers: { cookie } });
    expect(third.status).toBe(429);
    expect(third.headers.get('content-type')).toContain('application/json');
    expect(third.headers.get(CREDITS_REMAINING_HEADER)).toBe('0');
    expect(third.headers.get(CREDITS_LIMIT_HEADER)).toBe('2');
    const body = (await third.json()) as CreditsErrorBody;
    expect(body).toMatchObject({ code: 'credits_exhausted', scope: 'visitor', byokAccepted: true });
    expect(body.error).toMatch(/API key/);
    expect(Date.parse(body.resetAt)).toBeGreaterThan(Date.now());
    providerOverride.current = null;

    // Credits are per visitor: a new visitor on the same network still has reviews (the IP cap is 3x).
    const other = await post(INPUT, { ip });
    expect(other.status).toBe(200);
    expect(other.headers.get('set-cookie')).toMatch(new RegExp(`^${VISITOR_COOKIE}=`));
  });

  it('defaults to 3 reviews per visitor per day', async () => {
    const ip = nextIp();
    const first = await post(INPUT, { ip });
    expect(first.status).toBe(200);
    const cookie = cookiePair(first.headers.get('set-cookie'));
    for (let i = 0; i < 2; i += 1) {
      expect((await post(INPUT, { ip, headers: { cookie } })).status).toBe(200);
    }
    const capped = await post(INPUT, { ip, headers: { cookie } });
    expect(capped.status).toBe(429);
    expect(((await capped.json()) as CreditsErrorBody).code).toBe('credits_exhausted');
  });

  it('shares one budget with /api/review: a live demo run there uses the credit a snippet review needs', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();
    const run = await REVIEW_POST(
      new NextRequest('http://localhost/api/review', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ demo: DEMO_SLUG }),
      })
    );
    expect(run.status).toBe(200);
    const cookie = cookiePair(run.headers.get('set-cookie'));
    await run.text();

    const res = await post(INPUT, { ip, headers: { cookie } });
    expect(res.status).toBe(429);
    expect(((await res.json()) as CreditsErrorBody).scope).toBe('visitor');
  });

  it('charges the credit at the start, so a failed review still uses it (no refunds)', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();

    providerOverride.current = () => failingProvider(new ProviderError('overloaded'));
    const failed = await post(INPUT, { ip });
    expect(failed.status).toBe(503);
    // The error reply still reports the credit and keeps the cookie it was charged to.
    expect(failed.headers.get(CREDITS_REMAINING_HEADER)).toBe('0');
    const cookie = cookiePair(failed.headers.get('set-cookie'));

    providerOverride.current = null;
    expect((await post(INPUT, { ip, headers: { cookie } })).status).toBe(429);
  });

  it('does not charge requests rejected before the credit check', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();
    for (const body of [{ code: '', language: 'go' }, { code: SNIPPET, language: 'cobol' }]) {
      const rejected = await post(body, { ip });
      expect(rejected.status).toBe(400);
      expect(rejected.headers.get(CREDITS_REMAINING_HEADER)).toBeNull();
      expect(rejected.headers.get('set-cookie')).toBeNull();
    }
    expect((await post({ code: SNIPPET, language: 'go' }, { ip })).status).toBe(200);
  });
});

describe('POST /api/analyze with a personal API key (BYOK)', () => {
  it('builds the provider from the key, skips credits and never leaks the key', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    providerOverride.current = (options) => keyEchoingProvider(options.apiKey ?? '');
    const store = routeStore();
    const incr = vi.spyOn(store, 'incr');
    const ip = nextIp();

    const res = await post({ ...INPUT, byok: { provider: 'anthropic', apiKey: BYOK_KEY } }, { ip });
    expect(res.status).toBe(200);
    expect(providerOverride.calls).toHaveLength(1);
    expect(providerOverride.calls[0]).toMatchObject({ provider: 'anthropic', apiKey: BYOK_KEY });

    // No credit, no cookie, no remaining count.
    expect(res.headers.get(CREDITS_REMAINING_HEADER)).toBeNull();
    expect(res.headers.get(CREDITS_LIMIT_HEADER)).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(headerDump(res)).not.toContain(BYOK_KEY);
    expect(incr).not.toHaveBeenCalled();

    const text = await res.text();
    const body = JSON.parse(text);
    expect(body).toMatchObject({ provider: 'anthropic', simulated: true });
    expect(body).not.toHaveProperty('rateLimit');
    // The provider echoed the key; the reply carries the redaction marker instead.
    expect(text).not.toContain(BYOK_KEY);
    expect(body.summary.endsWith(REDACTED)).toBe(true);
    expect(consoleDump()).not.toContain(BYOK_KEY);

    // The single daily credit is still there.
    providerOverride.current = null;
    expect((await post(INPUT, { ip })).status).toBe(200);
  });

  it.each([
    ['ProviderError(auth)', new ProviderError('auth', `Upstream rejected the API key ${BYOK_KEY}.`), 500],
    ['ProviderError(rate_limit)', new ProviderError('rate_limit', `Slow down, ${BYOK_KEY}`, { status: 429 }), 503],
    ['an unexpected error', new Error(`boom ${BYOK_KEY}`), 500],
    ['an output validation error', new OutputValidationError(`bad output for ${BYOK_KEY}`), 500],
  ])('keeps the key out of the reply and the logs when the provider fails with %s quoting it', async (_name, error, status) => {
    providerOverride.current = () => failingProvider(error);

    const res = await post({ ...INPUT, byok: { provider: 'openai', apiKey: BYOK_KEY } });
    expect(res.status).toBe(status);
    expect(providerOverride.calls[0]).toMatchObject({ provider: 'openai', apiKey: BYOK_KEY });
    const text = await res.text();
    expect(Object.keys(JSON.parse(text))).toEqual(['error']);
    expect(text).not.toContain(BYOK_KEY);
    expect(headerDump(res)).not.toContain(BYOK_KEY);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(console.error).toHaveBeenCalled();
    expect(consoleDump()).not.toContain(BYOK_KEY);
  });

  it.each([
    ['a key with whitespace', { provider: 'anthropic', apiKey: `${BYOK_KEY} extra` }],
    ['a too-short key', { provider: 'openai', apiKey: BYOK_KEY.slice(0, 10) }],
    ['the mock provider', { provider: 'mock', apiKey: BYOK_KEY }],
    ['a non-object value', BYOK_KEY],
  ])('returns 400 without echoing the key for %s', async (_name, byok) => {
    const res = await post({ ...INPUT, byok });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'The API key format is not valid.' });
    expect(text).not.toContain(BYOK_KEY.slice(0, 10));
    expect(headerDump(res)).not.toContain(BYOK_KEY.slice(0, 10));
    expect(consoleDump()).not.toContain(BYOK_KEY.slice(0, 10));
    expect(providerOverride.calls).toHaveLength(0);
  });
});

describe('POST /api/analyze input validation', () => {
  it.each([
    ['missing code', { language: 'javascript' }, 'Code is required and must be a string'],
    ['non-string code', { code: 42, language: 'javascript' }, 'Code is required and must be a string'],
    ['whitespace-only code', { code: '  \n\t ', language: 'javascript' }, 'Code cannot be empty'],
    [
      'code over the size cap',
      { code: 'x'.repeat(MAX_CODE_LENGTH + 1), language: 'javascript' },
      `Code must be ${MAX_CODE_LENGTH} characters or less`,
    ],
    ['missing language', { code: SNIPPET }, 'Invalid language. Must be one of: '],
    ['unsupported language', { code: SNIPPET, language: 'cobol' }, 'Invalid language. Must be one of: '],
  ])('returns 400 for %s', async (_name, body, message) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain(message);
    expect(Object.keys(json)).toEqual(['error']);
  });

  it('returns 400 for a body that is not valid JSON', async () => {
    const res = await post(undefined, { raw: '{"code": "x", ' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Request body must be valid JSON' });
  });

  it.each([['null'], ['[]'], ['"code"']])('returns 400 for the non-object JSON body %s', async (raw) => {
    const res = await post(undefined, { raw });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Request body must be a JSON object' });
  });

  it('returns 413 for an oversized body before parsing it', async () => {
    const res = await post(undefined, { raw: JSON.stringify({ code: 'x'.repeat(200_000), language: 'go' }) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'Request body is too large' });
  });

  it('returns 415 unless the body is declared as JSON', async () => {
    const res = await POST(
      new NextRequest('http://localhost/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', 'x-forwarded-for': nextIp() },
        body: JSON.stringify(INPUT),
      })
    );
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'Content-Type must be application/json' });
  });
});

describe('POST /api/analyze configuration and provider errors', () => {
  it('returns 500 without leaking env values when AI_PROVIDER=anthropic has no key', async () => {
    vi.stubEnv('AI_PROVIDER', 'anthropic');
    vi.stubEnv('OPENAI_API_KEY', SECRET);

    const res = await post(INPUT);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'Service configuration error. Please contact support.' });
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('ANTHROPIC_API_KEY');
    expect(consoleDump()).not.toContain(SECRET);
  });

  it.each([
    ['rate_limit', 503, 'AI service is currently busy. Please try again in a moment.'],
    ['overloaded', 503, 'AI service is currently busy. Please try again in a moment.'],
    ['auth', 500, 'API authentication failed. Please contact support.'],
    ['refusal', 500, 'The AI service declined to review this code.'],
    ['unknown', 500, 'Failed to analyze code. Please try again.'],
  ] as const)('maps ProviderError(%s) to HTTP %i', async (kind, status, message) => {
    providerOverride.current = () => failingProvider(new ProviderError(kind, `upstream said ${SECRET}`));

    const res = await post(INPUT);
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: message });
    expect(text).not.toContain(SECRET);
    expect(consoleDump()).not.toContain(SECRET);
  });

  it('tells a BYOK visitor that the provider rejected their own key (not "contact support")', async () => {
    providerOverride.current = () => failingProvider(new ProviderError('auth', 'invalid x-api-key'));

    const res = await post({ ...INPUT, byok: { provider: 'anthropic', apiKey: BYOK_KEY } });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: 'The AI provider rejected your API key. Check the key and the provider you picked.',
    });
    expect(text).not.toContain(BYOK_KEY);
  });

  it('returns 500 when the model output stays invalid after the repair retry', async () => {
    const mock = createMockProvider({
      script: [mockTextResponse('{"summary": "missing fields"}'), mockTextResponse('not json at all')],
    });
    providerOverride.current = () => mock;

    const res = await post(INPUT);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Received invalid response from AI. Please try again.' });
    expect(mock.requests).toHaveLength(2);
  });

  it('maps an OutputValidationError thrown by the provider to 500', async () => {
    providerOverride.current = () => failingProvider(new OutputValidationError('bad output'));
    const res = await post(INPUT);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Received invalid response from AI. Please try again.' });
  });

  it('returns a generic 500 for unexpected errors without echoing or logging them', async () => {
    providerOverride.current = () => failingProvider(new Error(`boom ${SECRET}`));
    const res = await post(INPUT);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'An unexpected error occurred. Please try again.' });
    expect(text).not.toContain(SECRET);
    expect(console.error).toHaveBeenCalledWith('Unexpected error in analyze endpoint:', 'Error');
    expect(consoleDump()).not.toContain(SECRET);
  });
});
