/**
 * POST /api/review end to end with the default Mock provider and the recorded GitHub fixtures (`fetch` is stubbed with
 * `createFixtureFetch`): no network, no keys.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  GITHUB_URL_ERROR_MESSAGE,
  MOCK_MODEL,
  resetStoreForTests,
  RunEventSchema,
  type LLMProvider,
  type RunEvent,
} from '@/core';
import notFoundJson from '@/core/github/__fixtures__/not-found.json';
import prJson from '@/core/github/__fixtures__/pr-1.json';
import repoJson from '@/core/github/__fixtures__/repo.json';
import { createFixtureFetch, type GitHubFixture } from '@/core/github/fixtures';
import { MOCK_SUMMARY_PREFIX } from '@/core/llm/mock-agent';
import { readRunEventStream, SSE_CONTENT_TYPE } from '@/lib/sse';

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

import { dynamic, maxDuration, POST, runtime } from './route';

const FIXTURES = [prJson, repoJson, notFoundJson] as GitHubFixture[];
const PR_URL = 'https://github.com/lawry98/codereview-ai/pull/1';
const REPO_URL = 'https://github.com/lawry98/codereview-ai/tree/a9c2f7f811d69645b124b4553b378d1f93051f39';
const MISSING_PR_URL = 'https://github.com/lawry98/codereview-ai/pull/999999';
const SECRET = 'sk-test-SECRET-VALUE-do-not-leak';
const GITHUB_SECRET = 'ghp_TEST_TOKEN_never_leak_route_4b9e';

let ipCounter = 0;

/** A fresh client IP per call site, so tests do not share rate-limit counters unless they mean to. */
function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${ipCounter}`;
}

interface PostOptions {
  ip?: string;
  raw?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

function post(body: unknown, { ip = nextIp(), raw, headers = {}, signal }: PostOptions = {}): Promise<Response> {
  return POST(
    new NextRequest('http://localhost/api/review', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...headers },
      body: raw ?? JSON.stringify(body),
      signal,
    })
  );
}

/** Reads the whole SSE body, returning the raw text and the parsed (validated) events. */
async function readStream(response: Response): Promise<{ text: string; events: RunEvent[] }> {
  const text = await response.text();
  const events: RunEvent[] = [];
  await readRunEventStream(new Response(text).body!, (event) => events.push(event));
  return { text, events };
}

function expectWellFormed(events: readonly RunEvent[]): void {
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) expect(RunEventSchema.safeParse(event).success).toBe(true);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index));
  expect(new Set(events.map((event) => event.runId)).size).toBe(1);
  // Exactly one terminal event, and it is the last one.
  expect(events.filter((event) => event.type === 'done' || event.type === 'error')).toHaveLength(1);
  expect(['done', 'error']).toContain(events.at(-1)?.type);
}

/** A provider whose `chat` never answers: it only rejects when its signal aborts. */
function hangingProvider(): LLMProvider {
  return {
    id: 'anthropic',
    model: 'test-model',
    simulated: false,
    chat: (_request, options) =>
      new Promise((_resolve, reject) => {
        const signal = options?.signal;
        if (signal?.aborted) reject(signal.reason);
        else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    stream: async function* () {
      throw new Error('not used');
    },
  };
}

let fixtureFetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Zero-secret baseline: mock provider, in-memory store, default limit, anonymous GitHub over recorded fixtures.
  vi.stubEnv('AI_PROVIDER', 'mock');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('RATE_LIMIT_PER_DAY', '');
  vi.stubEnv('GITHUB_TOKEN', '');
  resetStoreForTests();
  providerOverride.current = null;
  fixtureFetch = vi.fn(createFixtureFetch(FIXTURES));
  vi.stubGlobal('fetch', fixtureFetch);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('route segment config', () => {
  it('runs on Node.js, is never cached and allows 300 s (above the 240 s agent wall time)', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
    expect(maxDuration).toBe(300);
  });
});

describe('POST /api/review with the mock provider', () => {
  it('streams a simulated PR review as SSE that ends with a finished done event', async () => {
    const response = await post({ url: PR_URL });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(SSE_CONTENT_TYPE);
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');

    const { text, events } = await readStream(response);
    expectWellFormed(events);
    expect(text).toMatch(/^id: 0\nevent: step_started\ndata: \{/);
    expect(events[0]).toMatchObject({ type: 'step_started', stepId: 'source' });
    expect(events.some((event) => event.type === 'tool_call' && event.name === 'get_pr_diff')).toBe(true);

    const done = events.at(-1);
    expect(done).toMatchObject({
      type: 'done',
      simulated: true,
      provider: 'mock',
      model: MOCK_MODEL,
      stopReason: 'finished',
    });
    if (done?.type !== 'done') throw new Error('expected done');
    expect(done.summary.startsWith(MOCK_SUMMARY_PREFIX)).toBe(true);
    expect(done.findingCount).toBe(events.filter((event) => event.type === 'finding').length);
    expect(fixtureFetch).toHaveBeenCalled();
  });

  it('reviews a repository URL', async () => {
    const response = await post({ url: `  ${REPO_URL}  ` });
    expect(response.status).toBe(200);
    const { events } = await readStream(response);
    expectWellFormed(events);
    expect(events.at(-1)).toMatchObject({ type: 'done', simulated: true, stopReason: 'finished' });
  });

  it('never puts GITHUB_TOKEN in the stream', async () => {
    vi.stubEnv('GITHUB_TOKEN', GITHUB_SECRET);
    const response = await post({ url: PR_URL });
    const { text, events } = await readStream(response);
    expect(events.at(-1)?.type).toBe('done');
    expect(text).not.toContain(GITHUB_SECRET);
  });

  it('streams an error event (source_not_found) for a PR that does not exist and does not count it', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();

    const response = await post({ url: MISSING_PR_URL }, { ip });
    expect(response.status).toBe(200);
    const { events } = await readStream(response);
    expectWellFormed(events);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'source_not_found' });
    expect(console.error).toHaveBeenCalledWith('Review run failed:', 'source_not_found');

    // The failed run was not recorded: the single daily review is still available.
    const next = await post({ url: PR_URL }, { ip });
    expect(next.status).toBe(200);
    await readStream(next);
  });

  it('returns 429 shaped like /api/analyze once the daily limit is used up', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();

    const first = await post({ url: PR_URL }, { ip });
    expect(first.status).toBe(200);
    expect((await readStream(first)).events.at(-1)?.type).toBe('done');

    const second = await post({ url: PR_URL }, { ip });
    expect(second.status).toBe(429);
    expect(second.headers.get('content-type')).toContain('application/json');
    expect(await second.json()).toEqual({
      error: 'Daily limit reached (1 reviews per day). Please try again tomorrow.',
      limit: 1,
      remaining: 0,
    });

    // Other clients are unaffected. The stream is read to the end so the run does not outlive the test (and its
    // stubbed fetch).
    const other = await post({ url: PR_URL });
    expect(other.status).toBe(200);
    expect((await readStream(other)).events.at(-1)?.type).toBe('done');
  });
});

describe('POST /api/review input validation (JSON errors before any streaming)', () => {
  it.each([
    ['a non-GitHub URL', { url: 'https://gitlab.com/owner/repo/-/merge_requests/1' }, GITHUB_URL_ERROR_MESSAGE],
    ['a GitHub URL that is not a PR or repo', { url: 'https://github.com/owner' }, GITHUB_URL_ERROR_MESSAGE],
    ['a missing url', {}, 'Enter a GitHub pull request or repository URL.'],
    ['a blank url', { url: '   ' }, 'Enter a GitHub pull request or repository URL.'],
    ['a non-string url', { url: 42 }, 'Enter a GitHub pull request or repository URL.'],
  ])('returns 400 for %s', async (_name, body, message) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ error: message });
    expect(fixtureFetch).not.toHaveBeenCalled();
  });

  it('returns 400 for a body that is not valid JSON or not an object', async () => {
    const notJson = await post(undefined, { raw: '{"url": ' });
    expect(notJson.status).toBe(400);
    expect(await notJson.json()).toEqual({ error: 'Request body must be valid JSON' });

    for (const raw of ['[]', 'null', '"https://github.com/a/b"']) {
      const response = await post(undefined, { raw });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Request body must be a JSON object' });
    }
    expect(fixtureFetch).not.toHaveBeenCalled();
  });

  it('returns 413 for a body over 8 KiB, by declared length or by actual size', async () => {
    const big = JSON.stringify({ url: PR_URL, padding: 'x'.repeat(8 * 1024) });
    const byActualSize = await post(undefined, { raw: big });
    expect(byActualSize.status).toBe(413);
    expect(await byActualSize.json()).toEqual({ error: 'Request body is too large' });

    // Multi-byte characters count as bytes, not UTF-16 units.
    const multiByte = await post(undefined, { raw: JSON.stringify({ url: PR_URL, padding: '\u00e9'.repeat(4200) }) });
    expect(multiByte.status).toBe(413);

    const byHeader = await post({ url: PR_URL }, { headers: { 'content-length': String(64 * 1024) } });
    expect(byHeader.status).toBe(413);
    expect(fixtureFetch).not.toHaveBeenCalled();
  });

  it('does not count rejected requests against the limit', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();
    for (let i = 0; i < 3; i += 1) expect((await post({ url: 'nope' }, { ip })).status).toBe(400);
    const response = await post({ url: PR_URL }, { ip });
    expect(response.status).toBe(200);
    await readStream(response);
  });
});

describe('POST /api/review configuration errors', () => {
  it('returns 500 without leaking env values when AI_PROVIDER=anthropic has no key', async () => {
    vi.stubEnv('AI_PROVIDER', 'anthropic');
    vi.stubEnv('OPENAI_API_KEY', SECRET);
    vi.stubEnv('GITHUB_TOKEN', GITHUB_SECRET);

    const response = await post({ url: PR_URL });
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: 'Service configuration error. Please contact support.' });
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(GITHUB_SECRET);
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(GITHUB_SECRET);
    expect(fixtureFetch).not.toHaveBeenCalled();
  });

  it('checks the URL before the configuration', async () => {
    vi.stubEnv('AI_PROVIDER', 'anthropic');
    const response = await post({ url: 'https://example.com/a/b' });
    expect(response.status).toBe(400);
  });
});

describe('POST /api/review cancellation', () => {
  const CANCELLED_LOG = 'Review run cancelled: the client disconnected.';

  it('aborts the run when the client cancels the stream', async () => {
    providerOverride.current = () => hangingProvider();

    const response = await post({ url: PR_URL });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    await reader.read(); // the first event is out: the run has started
    await reader.cancel();

    // The run (otherwise stuck on the provider forever) settles as cancelled, not as a failure.
    await vi.waitFor(() => expect(console.info).toHaveBeenCalledWith(CANCELLED_LOG));
    expect(console.error).not.toHaveBeenCalledWith('Review run failed:', expect.anything());
  });

  it('aborts the run and ends the stream when the request signal aborts', async () => {
    providerOverride.current = () => hangingProvider();
    const client = new AbortController();

    const response = await post({ url: PR_URL }, { signal: client.signal });
    expect(response.status).toBe(200);

    const events: RunEvent[] = [];
    await readRunEventStream(response.body!, (event) => {
      events.push(event);
      client.abort();
    });
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((event) => event.type === 'done')).toBe(false);
    await vi.waitFor(() => expect(console.info).toHaveBeenCalledWith(CANCELLED_LOG));
  });
});
