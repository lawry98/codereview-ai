import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMockProvider,
  MAX_CODE_LENGTH,
  OutputValidationError,
  ProviderError,
  resetStoreForTests,
  ReviewResultSchema,
  type LLMProvider,
} from '@/core';
import { mockTextResponse } from '@/core/llm/mock';

// Lets a test swap in its own provider; by default the real factory runs (driven by AI_PROVIDER).
const providerOverride = vi.hoisted(() => ({ current: null as null | (() => LLMProvider) }));

vi.mock('@/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core')>();
  return {
    ...actual,
    createProvider: (...args: Parameters<typeof actual.createProvider>) =>
      providerOverride.current ? providerOverride.current() : actual.createProvider(...args),
  };
});

import { POST } from './route';

const SECRET = 'sk-test-SECRET-VALUE-do-not-leak';
const SNIPPET = 'function add(a, b) {\n  var total = a + b;\n  console.log(total);\n  return total;\n}\n';

let ipCounter = 0;

/** A fresh client IP per call site, so tests do not share rate-limit counters unless they mean to. */
function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${ipCounter}`;
}

function post(body: unknown, { ip = nextIp(), raw }: { ip?: string; raw?: string } = {}): Promise<Response> {
  return POST(
    new NextRequest('http://localhost/api/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: raw ?? JSON.stringify(body),
    })
  );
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

beforeEach(() => {
  // Zero-secret baseline: mock provider, in-memory store, default limit.
  vi.stubEnv('AI_PROVIDER', 'mock');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('RATE_LIMIT_PER_DAY', '');
  resetStoreForTests();
  providerOverride.current = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetStoreForTests();
});

describe('POST /api/analyze with the mock provider', () => {
  it('returns a schema-valid, simulated review with finding ids and rate-limit info', async () => {
    const res = await post({ code: SNIPPET, language: 'javascript' });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toMatchObject({
      simulated: true,
      provider: 'mock',
      model: 'mock-1',
      rateLimit: { remaining: 2, limit: 3 },
    });

    const { simulated, provider, model, rateLimit, ...result } = body;
    void simulated;
    void provider;
    void model;
    void rateLimit;
    expect(ReviewResultSchema.safeParse(result).success).toBe(true);
    expect(body.findings.length).toBeGreaterThan(0);
    body.findings.forEach((finding: { id: string }, index: number) => {
      expect(finding.id).toBe(`f${index + 1}`);
    });
  });

  it('honours RATE_LIMIT_PER_DAY and returns 429 with the unchanged body once the limit is used up', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '2');
    const ip = nextIp();
    const input = { code: SNIPPET, language: 'javascript' };

    const first = await post(input, { ip });
    expect(first.status).toBe(200);
    expect((await first.json()).rateLimit).toEqual({ remaining: 1, limit: 2 });

    const second = await post(input, { ip });
    expect(second.status).toBe(200);
    expect((await second.json()).rateLimit).toEqual({ remaining: 0, limit: 2 });

    const third = await post(input, { ip });
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({
      error: 'Daily limit reached (2 reviews per day). Please try again tomorrow.',
      limit: 2,
      remaining: 0,
    });

    // Other clients are unaffected.
    expect((await post(input)).status).toBe(200);
  });

  it('defaults to 3 reviews per day', async () => {
    const ip = nextIp();
    const input = { code: SNIPPET, language: 'python' };
    for (let i = 0; i < 3; i += 1) {
      expect((await post(input, { ip })).status).toBe(200);
    }
    expect((await post(input, { ip })).status).toBe(429);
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

  it('does not count rejected requests against the limit', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();
    expect((await post({ code: '', language: 'go' }, { ip })).status).toBe(400);
    expect((await post({ code: SNIPPET, language: 'go' }, { ip })).status).toBe(200);
  });
});

describe('POST /api/analyze configuration and provider errors', () => {
  it('returns 500 without leaking env values when AI_PROVIDER=anthropic has no key', async () => {
    vi.stubEnv('AI_PROVIDER', 'anthropic');
    vi.stubEnv('OPENAI_API_KEY', SECRET);

    const res = await post({ code: SNIPPET, language: 'javascript' });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'Service configuration error. Please contact support.' });
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('ANTHROPIC_API_KEY');

    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).not.toContain(SECRET);
  });

  it.each([
    ['rate_limit', 503, 'AI service is currently busy. Please try again in a moment.'],
    ['overloaded', 503, 'AI service is currently busy. Please try again in a moment.'],
    ['auth', 500, 'API authentication failed. Please contact support.'],
    ['refusal', 500, 'The AI service declined to review this code.'],
    ['unknown', 500, 'Failed to analyze code. Please try again.'],
  ] as const)('maps ProviderError(%s) to HTTP %i', async (kind, status, message) => {
    providerOverride.current = () => failingProvider(new ProviderError(kind, `upstream said ${SECRET}`));

    const res = await post({ code: SNIPPET, language: 'javascript' });
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: message });
    expect(text).not.toContain(SECRET);
  });

  it('returns 500 when the model output stays invalid after the repair retry', async () => {
    const mock = createMockProvider({
      script: [mockTextResponse('{"summary": "missing fields"}'), mockTextResponse('not json at all')],
    });
    providerOverride.current = () => mock;

    const res = await post({ code: SNIPPET, language: 'javascript' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Received invalid response from AI. Please try again.' });
    expect(mock.requests).toHaveLength(2);
  });

  it('maps an OutputValidationError thrown by the provider to 500', async () => {
    providerOverride.current = () => failingProvider(new OutputValidationError('bad output'));
    const res = await post({ code: SNIPPET, language: 'javascript' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Received invalid response from AI. Please try again.' });
  });

  it('returns a generic 500 for unexpected errors without echoing them', async () => {
    providerOverride.current = () => failingProvider(new Error(`boom ${SECRET}`));
    const res = await post({ code: SNIPPET, language: 'javascript' });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'An unexpected error occurred. Please try again.' });
    expect(text).not.toContain(SECRET);
  });

  it('records usage only for successful reviews', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();
    const input = { code: SNIPPET, language: 'javascript' };

    providerOverride.current = () => failingProvider(new ProviderError('overloaded'));
    expect((await post(input, { ip })).status).toBe(503);
    expect((await post(input, { ip })).status).toBe(503);

    providerOverride.current = null;
    expect((await post(input, { ip })).status).toBe(200);
    expect((await post(input, { ip })).status).toBe(429);
  });
});
