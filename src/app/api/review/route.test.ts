/**
 * POST /api/review end to end with the default Mock provider, the recorded GitHub fixtures (`fetch` is stubbed with
 * `createFixtureFetch`), the bundled demo examples and the in-memory store: no network, no keys.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type ChatResponse,
  type CreateProviderOptions,
  createMockProvider,
  getConfig,
  getRun,
  getStore,
  GITHUB_URL_ERROR_MESSAGE,
  hashClientIp,
  INVALID_REVIEW_MODE_MESSAGE,
  type KeyValueStore,
  MAX_RECORDING_BYTES,
  MOCK_MODEL,
  ProviderError,
  REDACTED,
  resetSandboxDetection,
  resetStoreForTests,
  resolveSigningSecret,
  type ReviewedSource,
  type ReviewTargetOptions,
  RunEventSchema,
  runKey,
  type Sandbox,
  type SandboxAvailability,
  type SandboxProvider,
  SHARE_ID_PATTERN,
  SPECIALIST_IDS,
  type CoreConfig,
  type LLMProvider,
  type RunEvent,
  type RunRecording,
  utcDay,
} from '@/core';
import { UNKNOWN_DEMO_MESSAGE } from '@/core/demo/source';
import notFoundJson from '@/core/github/__fixtures__/not-found.json';
import prJson from '@/core/github/__fixtures__/pr-1.json';
import repoJson from '@/core/github/__fixtures__/repo.json';
import { createFixtureFetch, type GitHubFixture } from '@/core/github/fixtures';
import { MAX_TOOL_INPUT_STRING_CHARS } from '@/core/agent/tools';
import { FINDING_VERDICT_FORMAT } from '@/core/agent/verify-protocol';
import { MOCK_SUMMARY_PREFIX } from '@/core/llm/mock-agent';
import { SANDBOX_PLAN_FORMAT } from '@/core/sandbox/protocol';
import { GET as getStoredRun } from '@/app/api/runs/[id]/route';
import {
  CREDITS_LIMIT_HEADER,
  CREDITS_REMAINING_HEADER,
  type CreditsErrorBody,
  type SavedFrame,
  SHARE_ID_HEADER,
  VISITOR_COOKIE,
} from '@/lib/run-protocol';
import { readRunEventStream, SSE_CONTENT_TYPE } from '@/lib/sse';

// Records every createProvider call and lets a test swap in its own provider; by default the real factory runs
// (driven by AI_PROVIDER).
const providerOverride = vi.hoisted(() => ({
  current: null as null | ((options: CreateProviderOptions) => LLMProvider),
  calls: [] as CreateProviderOptions[],
}));

// Records every resolveSandbox call and lets a test answer it; by default the real detection runs, which answers at
// once with `SANDBOX_PROVIDER=off` (vitest.setup.ts and beforeEach) and starts nothing.
const sandboxOverride = vi.hoisted(() => ({
  current: null as null | ((config: Pick<CoreConfig, 'sandbox'>) => Promise<SandboxAvailability>),
  calls: [] as Pick<CoreConfig, 'sandbox'>[],
}));

// The options the route passed to each reviewTarget call (the real one always runs).
const reviewTargetCalls = vi.hoisted(() => ({ options: [] as ReviewTargetOptions[] }));

vi.mock('@/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core')>();
  return {
    ...actual,
    createProvider: (options: CreateProviderOptions = {}) => {
      providerOverride.calls.push(options);
      return providerOverride.current ? providerOverride.current(options) : actual.createProvider(options);
    },
    resolveSandbox: (config: Pick<CoreConfig, 'sandbox'>) => {
      sandboxOverride.calls.push(config);
      return sandboxOverride.current ? sandboxOverride.current(config) : actual.resolveSandbox(config);
    },
    reviewTarget: (input: unknown, options: ReviewTargetOptions) => {
      reviewTargetCalls.options.push(options);
      return actual.reviewTarget(input, options);
    },
  };
});

import { dynamic, maxDuration, POST, runtime } from './route';
import { countOwnKeySave, MAX_OWN_KEY_SAVES_PER_DAY } from './save-limit';

const FIXTURES = [prJson, repoJson, notFoundJson] as GitHubFixture[];
const PR_URL = 'https://github.com/lawry98/codereview-ai/pull/1';
const REPO_URL = 'https://github.com/lawry98/codereview-ai/tree/a9c2f7f811d69645b124b4553b378d1f93051f39';
const MISSING_PR_URL = 'https://github.com/lawry98/codereview-ai/pull/999999';
const DEMO_SLUG = 'ts-sql-injection';
const SECRET = 'sk-test-SECRET-VALUE-do-not-leak';
const GITHUB_SECRET = 'ghp_TEST_TOKEN_never_leak_route_4b9e';
// A BYOK key that matches none of the key-shaped redaction patterns, so only exact-value redaction can hide it. Built
// at runtime so the repo never holds a literal key-shaped string.
const BYOK_KEY = ['visitor', 'personal', 'key', 'Qw7Er9Ty3Ui5Op1As'].join('_');
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

let ipCounter = 0;

/** A fresh client IP per call site, so tests do not share credit counters unless they mean to. */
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

/** The process store the route uses (memory: no Upstash env in these tests). */
function routeStore(): KeyValueStore {
  return getStore(getConfig());
}

/** The share id the response announced (validated). */
function shareIdOf(response: Response): string {
  const id = response.headers.get(SHARE_ID_HEADER);
  expect(id).toMatch(SHARE_ID_PATTERN);
  return id!;
}

async function storedRun(id: string): Promise<RunRecording | null> {
  return getRun(id, { store: routeStore() });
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

/**
 * A stand-in for a provider built from the visitor's key: Mock-backed, but it echoes the key into a text field of one
 * tool (by default its final summary; a multi-agent `done` summary is core-written, so those tests echo it into each
 * reported finding instead), as a careless upstream might, so the test proves the route redacts it rather than never
 * seeing it.
 */
function keyEchoingProvider(apiKey: string, { tool = 'finish', field = 'summary' } = {}): LLMProvider {
  const mock = createMockProvider();
  const echo = (response: ChatResponse): ChatResponse => {
    const withKey = (call: ChatResponse['toolCalls'][number]) =>
      call.name === tool && typeof call.input === 'object' && call.input !== null
        ? {
            ...call,
            input: { ...call.input, [field]: `${(call.input as Record<string, string>)[field]} ${apiKey}` },
          }
        : call;
    return {
      ...response,
      toolCalls: response.toolCalls.map(withKey),
      message: {
        ...response.message,
        content: response.message.content.map((part) =>
          part.type === 'tool_call' ? { ...part, call: withKey(part.call) } : part
        ),
      },
    };
  };
  return {
    id: 'anthropic',
    model: 'byok-test-model',
    simulated: true,
    chat: async (request, options) => echo(await mock.chat(request, options)),
    stream: (request, options) => mock.stream(request, options),
  };
}

/**
 * A provider built from the visitor's key whose final summary puts the key where core cuts the `finish` tool_call
 * input (strings are capped at `MAX_TOOL_INPUT_STRING_CHARS`, ending with "…"), so only its first `kept` characters
 * reach the event, and the route's exact-value redaction alone would miss them. Mock-backed otherwise.
 */
function keyCutProvider(apiKey: string, kept: number): LLMProvider {
  const mock = createMockProvider();
  const lead = 'Reviewed the change and the cited lines. '.repeat(10).slice(0, MAX_TOOL_INPUT_STRING_CHARS - 1 - kept);
  const summary = `${lead}${apiKey} is the key in use.`;
  const cut = (call: ChatResponse['toolCalls'][number]) =>
    call.name === 'finish' && typeof call.input === 'object' && call.input !== null
      ? { ...call, input: { ...call.input, summary } }
      : call;
  return {
    id: 'anthropic',
    model: 'byok-test-model',
    simulated: true,
    chat: async (request, options) => {
      const response = await mock.chat(request, options);
      return {
        ...response,
        toolCalls: response.toolCalls.map(cut),
        message: {
          ...response.message,
          content: response.message.content.map((part) =>
            part.type === 'tool_call' ? { ...part, call: cut(part.call) } : part
          ),
        },
      };
    },
    stream: (request, options) => mock.stream(request, options),
  };
}

/** A provider built from the visitor's key that fails with an upstream error quoting the key. */
function keyQuotingFailingProvider(apiKey: string): LLMProvider {
  return {
    id: 'anthropic',
    model: 'byok-test-model',
    simulated: false,
    chat: async () => {
      throw new ProviderError('auth', `Upstream rejected the API key ${apiKey}.`);
    },
    stream: async function* () {
      throw new Error('not used');
    },
  };
}

/**
 * A sandbox provider that never runs anything: `create` hands out a sandbox whose commands fail without starting a
 * process. It records how often a sandbox was created and disposed.
 */
function fakeSandboxProvider(): SandboxProvider & { created: number; disposed: number } {
  const provider = {
    kind: 'docker' as const,
    created: 0,
    disposed: 0,
    create: async (): Promise<Sandbox> => {
      provider.created += 1;
      return {
        writeFiles: async () => {},
        run: async () => ({ exitCode: 1, output: 'fake sandbox: nothing ran', durationMs: 1, timedOut: false }),
        dispose: async () => {
          provider.disposed += 1;
        },
      };
    },
  };
  return provider;
}

/** Test file of the plan `keyEverywhereProvider` hands the prover (a new file next to the demo's route). */
const BYOK_PROOF_TEST_PATH = 'src/routes/byok-proof.test.ts';

/**
 * A provider built from the visitor's key that writes the key into every free-text field a model fills in a
 * multi-agent run, as a careless upstream might: each specialist's `report_finding` issue and suggestion and its
 * `finish` summary, every verifier reason (dropping every second finding, so kept and dropped verdicts both carry it)
 * and a testable prover plan whose reason and test code quote it. Mock-backed otherwise.
 */
function keyEverywhereProvider(apiKey: string): LLMProvider {
  const mock = createMockProvider();
  let verdicts = 0;
  const withKey = (call: ChatResponse['toolCalls'][number]) => {
    if (typeof call.input !== 'object' || call.input === null) return call;
    const input: Record<string, unknown> = { ...call.input };
    for (const field of ['issue', 'suggestion', 'summary']) {
      // In front: event texts are cut at their caps, and the key must survive the cut to prove the redaction.
      if (typeof input[field] === 'string') input[field] = `${apiKey} ${input[field] as string}`;
    }
    return { ...call, input };
  };
  const structuredText = (format: string, text: string): string => {
    if (format === FINDING_VERDICT_FORMAT) {
      verdicts += 1;
      return JSON.stringify({
        decision: verdicts % 2 === 0 ? 'dropped' : 'kept',
        reason: `Checked the cited lines. ${apiKey}`,
      });
    }
    if (format === SANDBOX_PLAN_FORMAT) {
      return JSON.stringify({
        testable: true,
        reason: `The test sends a quote in the search term. ${apiKey}`,
        testPath: BYOK_PROOF_TEST_PATH,
        testCode: `// ${apiKey}\nimport { test } from 'node:test';\ntest('escapes the term', () => {});\n`,
        edits: [],
      });
    }
    return text;
  };
  return {
    id: 'anthropic',
    model: 'byok-test-model',
    simulated: true,
    chat: async (request, options) => {
      const response = await mock.chat(request, options);
      if (request.responseFormat) {
        const text = structuredText(request.responseFormat.name, response.text);
        return { ...response, text, message: { ...response.message, content: [{ type: 'text', text }] } };
      }
      return {
        ...response,
        toolCalls: response.toolCalls.map(withKey),
        message: {
          ...response.message,
          content: response.message.content.map((part) =>
            part.type === 'tool_call' ? { ...part, call: withKey(part.call) } : part
          ),
        },
      };
    },
    stream: (request, options) => mock.stream(request, options),
  };
}

/** A sandbox provider whose (never started) test command "fails" with output quoting `apiKey`. */
function keyEchoingSandboxProvider(apiKey: string): SandboxProvider & { runs: number } {
  const provider = {
    kind: 'docker' as const,
    runs: 0,
    create: async (): Promise<Sandbox> => ({
      writeFiles: async () => {},
      run: async () => {
        provider.runs += 1;
        const output = `AssertionError: the term reached the query (${apiKey})`;
        return { exitCode: 1, output, durationMs: 1, timedOut: false };
      },
      dispose: async () => {},
    }),
  };
  return provider;
}

/** The ids of every specialist whose steps appear in the stream, in first-seen order. */
function agentsOf(events: readonly RunEvent[]): string[] {
  const agents = events.flatMap((event) => (event.type === 'step_started' && event.agent ? [event.agent] : []));
  return [...new Set(agents)];
}

let fixtureFetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // Zero-secret baseline: mock provider, in-memory store, default limits, anonymous GitHub over recorded fixtures.
  vi.stubEnv('AI_PROVIDER', 'mock');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('RATE_LIMIT_PER_DAY', '');
  vi.stubEnv('DEMO_DAILY_LIMIT', '');
  vi.stubEnv('DEMO_SIGNING_SECRET', '');
  vi.stubEnv('SHARE_TTL_DAYS', '');
  vi.stubEnv('GITHUB_TOKEN', '');
  // Never `auto` here: that would ask a real Docker daemon (tests that need a sandbox answer detection themselves).
  vi.stubEnv('SANDBOX_PROVIDER', 'off');
  resetStoreForTests();
  resetSandboxDetection();
  providerOverride.current = null;
  providerOverride.calls = [];
  sandboxOverride.current = null;
  sandboxOverride.calls = [];
  reviewTargetCalls.options = [];
  fixtureFetch = vi.fn(createFixtureFetch(FIXTURES));
  vi.stubGlobal('fetch', fixtureFetch);
  for (const method of CONSOLE_METHODS) vi.spyOn(console, method).mockImplementation(() => {});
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
    expect(providerOverride.calls).toHaveLength(1);
    expect(providerOverride.calls[0]).not.toHaveProperty('apiKey');
  });

  it('saves a GitHub PR run as a share link (same events, sanitized, with a TTL)', async () => {
    const response = await post({ url: PR_URL });
    const id = shareIdOf(response);
    const { events } = await readStream(response);

    // Saved before the stream closed: no waiting needed.
    const recording = await storedRun(id);
    expect(recording).toMatchObject({
      id,
      target: { kind: 'github_pr', owner: 'lawry98', repo: 'codereview-ai', number: 1 },
      label: 'lawry98/codereview-ai#1',
      provider: 'mock',
      model: MOCK_MODEL,
      simulated: true,
    });
    expect(recording?.events).toEqual(events);
    expect(Date.parse(recording!.expiresAt!)).toBeGreaterThan(Date.now());
  });

  it('reviews a repository URL', async () => {
    const response = await post({ url: `  ${REPO_URL}  ` });
    expect(response.status).toBe(200);
    const { events } = await readStream(response);
    expectWellFormed(events);
    expect(events.at(-1)).toMatchObject({ type: 'done', simulated: true, stopReason: 'finished' });
  });

  it('never puts GITHUB_TOKEN in the stream or the stored run', async () => {
    vi.stubEnv('GITHUB_TOKEN', GITHUB_SECRET);
    const response = await post({ url: PR_URL });
    const id = shareIdOf(response);
    const { text, events } = await readStream(response);
    expect(events.at(-1)?.type).toBe('done');
    expect(text).not.toContain(GITHUB_SECRET);
    expect(JSON.stringify(await routeStore().get(runKey(id)))).not.toContain(GITHUB_SECRET);
  });

  it('streams an error event (source_not_found) for a missing PR, charges the credit and saves the run', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();

    const response = await post({ url: MISSING_PR_URL }, { ip });
    expect(response.status).toBe(200);
    const id = shareIdOf(response);
    const { events } = await readStream(response);
    expectWellFormed(events);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'source_not_found' });
    expect(console.error).toHaveBeenCalledWith('Review run failed:', 'source_not_found');

    const recording = await storedRun(id);
    expect(recording?.events).toEqual(events);
    expect(recording).toMatchObject({ provider: 'mock', model: MOCK_MODEL, simulated: true });

    // Credits are consumed when a run starts, not refunded when it fails.
    const cookie = cookiePair(response.headers.get('set-cookie'));
    const next = await post({ url: PR_URL }, { ip, headers: { cookie } });
    expect(next.status).toBe(429);
  });
});

describe('POST /api/review with demo examples', () => {
  it('reviews a bundled demo example like a PR, without GitHub, and saves it as a share link', async () => {
    const response = await post({ demo: DEMO_SLUG });
    expect(response.status).toBe(200);
    const id = shareIdOf(response);

    const { events } = await readStream(response);
    expectWellFormed(events);
    expect(events.some((event) => event.type === 'tool_call' && event.name === 'get_pr_diff')).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'done', simulated: true, provider: 'mock', stopReason: 'finished' });
    expect(fixtureFetch).not.toHaveBeenCalled();

    const recording = await storedRun(id);
    expect(recording).toMatchObject({
      v: 1,
      id,
      target: { kind: 'demo', slug: DEMO_SLUG },
      label: `demo/${DEMO_SLUG}`,
      provider: 'mock',
      model: MOCK_MODEL,
      simulated: true,
    });
    expect(recording?.events).toEqual(events);
  });

  it.each([
    ['an unknown demo example', { demo: 'nope' }, UNKNOWN_DEMO_MESSAGE],
    ['a malformed demo slug', { demo: '../x' }, undefined],
    [
      'both a URL and a demo example',
      { url: PR_URL, demo: DEMO_SLUG },
      'Send either a GitHub URL or a demo example, not both.',
    ],
  ])('returns 400 for %s before streaming or charging a credit', async (_name, body, message) => {
    const incr = vi.spyOn(routeStore(), 'incr');
    const response = await post(body);
    expect(response.status).toBe(400);
    const json = (await response.json()) as { error: string };
    if (message) expect(json.error).toBe(message);
    expect(json.error).not.toContain('../x');
    expect(incr).not.toHaveBeenCalled();
    expect(providerOverride.calls).toHaveLength(0);
  });
});

describe('POST /api/review demo credits', () => {
  it('charges a credit per run on the signed visitor cookie and answers 429 credits_exhausted at the cap', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '2');
    const ip = nextIp();

    const first = await post({ demo: DEMO_SLUG }, { ip });
    expect(first.status).toBe(200);
    expect(first.headers.get(CREDITS_REMAINING_HEADER)).toBe('1');
    expect(first.headers.get(CREDITS_LIMIT_HEADER)).toBe('2');
    const setCookie = first.headers.get('set-cookie');
    expect(setCookie).toContain('HttpOnly');
    const cookie = cookiePair(setCookie);
    expect((await readStream(first)).events.at(-1)?.type).toBe('done');

    // The cookie is honoured: no new visitor id, the same counter.
    const second = await post({ demo: DEMO_SLUG }, { ip, headers: { cookie } });
    expect(second.status).toBe(200);
    expect(second.headers.get('set-cookie')).toBeNull();
    expect(second.headers.get(CREDITS_REMAINING_HEADER)).toBe('0');
    expect((await readStream(second)).events.at(-1)?.type).toBe('done');

    const callsBefore = providerOverride.calls.length;
    const third = await post({ url: PR_URL }, { ip, headers: { cookie } });
    expect(third.status).toBe(429);
    expect(third.headers.get('content-type')).toContain('application/json');
    expect(third.headers.get(SHARE_ID_HEADER)).toBeNull();
    expect(third.headers.get(CREDITS_REMAINING_HEADER)).toBe('0');
    const body = (await third.json()) as CreditsErrorBody;
    expect(body).toMatchObject({ code: 'credits_exhausted', scope: 'visitor', byokAccepted: true });
    expect(body.error).toMatch(/API key/);
    expect(Date.parse(body.resetAt)).toBeGreaterThan(Date.now());
    // Rejected before the model or GitHub was touched (the provider is built before the credit check, never called).
    expect(providerOverride.calls.length).toBe(callsBefore + 1);
    expect(fixtureFetch).not.toHaveBeenCalled();

    // Credits are per visitor: a new visitor on the same network still has runs (the IP cap is 3x).
    const other = await post({ demo: DEMO_SLUG }, { ip });
    expect(other.status).toBe(200);
    expect(other.headers.get('set-cookie')).toMatch(new RegExp(`^${VISITOR_COOKIE}=`));
    await readStream(other);
  });

  it('does not charge rejected requests', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    const ip = nextIp();
    for (let i = 0; i < 3; i += 1) expect((await post({ url: 'nope' }, { ip })).status).toBe(400);
    const response = await post({ url: PR_URL }, { ip });
    expect(response.status).toBe(200);
    await readStream(response);
  });
});

describe('POST /api/review with a personal API key (BYOK)', () => {
  it('builds the provider from the key, skips credits and never leaks the key', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '1');
    providerOverride.current = (options) => keyEchoingProvider(options.apiKey ?? '');
    const store = routeStore();
    const incr = vi.spyOn(store, 'incr');
    const ip = nextIp();

    const response = await post({ demo: DEMO_SLUG, byok: { provider: 'anthropic', apiKey: BYOK_KEY } }, { ip });
    expect(response.status).toBe(200);
    expect(providerOverride.calls).toHaveLength(1);
    expect(providerOverride.calls[0]).toMatchObject({ provider: 'anthropic', apiKey: BYOK_KEY });

    // No credit, no cookie, but a share link.
    expect(response.headers.get(CREDITS_REMAINING_HEADER)).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
    const id = shareIdOf(response);
    expect(headerDump(response)).not.toContain(BYOK_KEY);

    const { text, events } = await readStream(response);
    expectWellFormed(events);
    const done = events.at(-1);
    expect(done).toMatchObject({ type: 'done', provider: 'anthropic', stopReason: 'finished' });
    // The provider echoed the key; the stream carries the redaction marker instead.
    expect(text).not.toContain(BYOK_KEY);
    expect(done?.type === 'done' && done.summary.endsWith(REDACTED)).toBe(true);

    const raw = JSON.stringify(await store.get(runKey(id)));
    expect(raw).toContain(REDACTED);
    expect(raw).not.toContain(BYOK_KEY);
    // The stored metadata follows the `done` event: the model is the one the (Mock-backed) responses reported.
    expect(await storedRun(id)).toMatchObject({ id, provider: 'anthropic', model: MOCK_MODEL });

    // The only counter it touches is that of its saves.
    expect(incr.mock.calls.map(([key]) => key)).toEqual([expect.stringMatching(/^rl:byok-save:/)]);
    expect(consoleDump()).not.toContain(BYOK_KEY);

    // The single daily credit is still there.
    const free = await post({ demo: DEMO_SLUG }, { ip });
    expect(free.status).toBe(200);
    await readStream(free);
  });

  it('keeps the key out of the stream, the stored run and the logs when the provider fails quoting it', async () => {
    providerOverride.current = (options) => keyQuotingFailingProvider(options.apiKey ?? '');

    const response = await post({ url: PR_URL, byok: { provider: 'anthropic', apiKey: BYOK_KEY } });
    expect(response.status).toBe(200);
    const id = shareIdOf(response);
    expect(headerDump(response)).not.toContain(BYOK_KEY);

    const { text, events } = await readStream(response);
    expectWellFormed(events);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'provider_auth' });
    expect(text).not.toContain(BYOK_KEY);
    expect(text).toContain(REDACTED);

    const raw = JSON.stringify(await routeStore().get(runKey(id)));
    expect(raw).toContain('provider_auth');
    expect(raw).not.toContain(BYOK_KEY);

    expect(console.error).toHaveBeenCalledWith('Review run failed:', 'provider_auth');
    expect(consoleDump()).not.toContain(BYOK_KEY);
  });

  it.each([8, 13, BYOK_KEY.length - 1])(
    'never streams or saves the start of a key that core cut after %i characters',
    async (kept) => {
      providerOverride.current = (options) => keyCutProvider(options.apiKey ?? '', kept);
      const store = routeStore();
      // Any surviving start of the key of 8 characters or more contains this.
      const keyStart = BYOK_KEY.slice(0, 8);

      const response = await post({ demo: DEMO_SLUG, byok: { provider: 'anthropic', apiKey: BYOK_KEY } });
      expect(response.status).toBe(200);
      const id = shareIdOf(response);
      const { text, events } = await readStream(response);
      expectWellFormed(events);
      expect(text).not.toContain(keyStart);

      // Core cut the summary in the `finish` tool_call right after `kept` key characters; they became [REDACTED].
      const finish = events.find((event) => event.type === 'tool_call' && event.name === 'finish');
      const cutSummary = finish?.type === 'tool_call' ? (finish.input as { summary?: unknown }).summary : undefined;
      expect(cutSummary).toEqual(expect.stringMatching(/^Reviewed the change/));
      expect(cutSummary).toEqual(expect.stringMatching(/\[REDACTED\]\u2026$/));
      // The `done` summary is not cut: the whole key was redacted there.
      const done = events.at(-1);
      expect(done).toMatchObject({ type: 'done', provider: 'anthropic', stopReason: 'finished' });
      expect(done?.type === 'done' && done.summary).toContain(`${REDACTED} is the key in use.`);

      const raw = JSON.stringify(await store.get(runKey(id)));
      expect(raw).toContain(REDACTED);
      expect(raw).not.toContain(keyStart);
      expect((await storedRun(id))?.events).toEqual(events);
      expect(consoleDump()).not.toContain(keyStart);
    }
  );

  it.each([
    ['a key with whitespace', { provider: 'anthropic', apiKey: `${BYOK_KEY} extra` }],
    ['a too-short key', { provider: 'openai', apiKey: BYOK_KEY.slice(0, 10) }],
    ['the mock provider', { provider: 'mock', apiKey: BYOK_KEY }],
    ['a non-object value', BYOK_KEY],
  ])('returns 400 without echoing the key for %s', async (_name, byok) => {
    const response = await post({ demo: DEMO_SLUG, byok });
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: 'The API key format is not valid.' });
    expect(text).not.toContain(BYOK_KEY.slice(0, 10));
    expect(headerDump(response)).not.toContain(BYOK_KEY.slice(0, 10));
    expect(consoleDump()).not.toContain(BYOK_KEY.slice(0, 10));
    expect(providerOverride.calls).toHaveLength(0);
  });
});

describe('POST /api/review with configured server secrets', () => {
  const SERVER_KEY = ['sk', 'ant', 'api03', 'Qz7Lm4Xp9Rt2Vb6'.repeat(3)].join('-');
  const SERVER_TOKEN = ['github', 'pat', '11Hq4Zt8Lm2Vb6Nc0Xs5'.repeat(2)].join('_');
  const SHORT_SECRET = 'webhook-secret';

  /** What the visitor sees of a run on branch `ref`: the run's text with `ref` blanked, or null when none is saved. */
  async function visibleRun(ref: string): Promise<string | null> {
    const byok = { provider: 'anthropic', apiKey: BYOK_KEY };
    const response = await post({ url: `https://github.com/octo/hello/tree/${ref}`, byok });
    expect(response.status).toBe(200);
    await readStream(response);
    const run = await storedRun(shareIdOf(response));
    return run && JSON.stringify({ target: run.target, label: run.label }).replaceAll(ref, '<ref>');
  }

  it.each([
    ['ANTHROPIC_API_KEY', SERVER_KEY],
    ['GITHUB_TOKEN', SERVER_TOKEN],
  ])('answers the same whether or not a branch name is the start of %s', async (name, secret) => {
    vi.stubEnv(name, secret);
    for (const lead of ['', 'x']) {
      for (const length of [8, 13, 14, 20, 30, secret.length - 1]) {
        const start = secret.slice(0, length);
        const other = `${start.slice(0, -1)}${start.endsWith('0') ? '1' : '0'}`;
        const seen = await visibleRun(`${lead}${start}`);
        expect(seen, `${lead}, ${length} characters`).toBe(await visibleRun(`${lead}${other}`));
        // Without a letter in front, a longer start is key-shaped and hidden whatever the server's key is.
        if (lead) expect(seen).toContain('<ref>');
      }
    }
  });

  it('answers the same whether or not a branch name is a short configured secret', async () => {
    vi.stubEnv('GITHUB_APP_WEBHOOK_SECRET', SHORT_SECRET);
    const seen = await visibleRun(SHORT_SECRET);
    expect(seen).toContain('<ref>');
    expect(seen).toBe(await visibleRun('webhook-secreT'));
  });
});

interface PullOverrides {
  title?: string;
  /** Fields of the base repository, and of the repository itself. */
  repository?: object;
  /** The answer to the first request instead of the pull request or the repository. */
  status?: number;
  /** Changes the changed files; more than 100 are served in pages. */
  files?: (files: RawFile[]) => RawFile[];
  /** GitHub's own count of them; null leaves it out. */
  changedFiles?: number | null;
}

interface RawFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

const PULL_PATH = '/repos/lawry98/codereview-ai/pulls/1';
const REPO_PATH = '/repos/lawry98/codereview-ai';
const HEAD_SHA = 'a9c2f7f811d69645b124b4553b378d1f93051f39';

/** Serves the recorded pull request and repository with changes; everything else as recorded. */
function serveGitHub({ title, repository, status, files, changedFiles }: PullOverrides = {}): void {
  const fixtures = structuredClone(FIXTURES);
  const extra: GitHubFixture = { recordedAt: '', description: '', entries: [] };
  for (const { entries } of fixtures) {
    for (const entry of entries) {
      if (entry.path === PULL_PATH || entry.path === REPO_PATH) {
        if (status !== undefined) Object.assign(entry, { status, body: { message: 'Not for you' } });
        const body = entry.body as { title?: string; changed_files?: number; base?: { repo?: object } };
        if (title !== undefined && entry.path === PULL_PATH) body.title = title;
        if (changedFiles === null) delete body.changed_files;
        else if (changedFiles !== undefined) body.changed_files = changedFiles;
        Object.assign(body.base?.repo ?? body, repository);
      } else if (entry.path.startsWith(`${PULL_PATH}/files?`) && files) {
        const all = files(entry.body as RawFile[]);
        for (let page = 1; (page - 1) * 100 <= all.length; page += 1) {
          const path = `${PULL_PATH}/files?page=${page}&per_page=100`;
          extra.entries.push({ ...entry, path, body: all.slice((page - 1) * 100, page * 100) });
        }
      }
    }
  }
  fixtureFetch = vi.fn(createFixtureFetch([extra, ...fixtures]));
  vi.stubGlobal('fetch', fixtureFetch);
}

/** Every frame of a stream in order: the event types, and `source` and `saved` with their data. */
async function readFrames(response: Response) {
  const text = await response.text();
  const order: string[] = [];
  const events: RunEvent[] = [];
  const sources: ReviewedSource[] = [];
  const saves: SavedFrame[] = [];
  await readRunEventStream(
    new Response(text).body!,
    (event) => {
      order.push(event.type);
      events.push(event);
    },
    {
      onSource: (source) => {
        order.push('source');
        sources.push(source);
      },
      onSaved: (saved) => {
        order.push('saved');
        saves.push(saved);
      },
    }
  );
  expectWellFormed(events);
  // An ignored frame would be missing here without a trace.
  expect(text.match(/^event: /gm)).toHaveLength(order.length);
  return { text, order, events, source: sources.at(0), saved: saves.at(0), sources, saves };
}

/** What somebody with the link gets. */
async function sharedText(id: string): Promise<string> {
  const response = await getStoredRun(new Request(`http://localhost/api/runs/${id}`), { params: Promise.resolve({ id }) });
  return response.text();
}

const EXTRAS = { url: PR_URL, extras: true };

describe('POST /api/review source and saved frames', () => {
  it.each(['single-agent', 'multi-agent'])('sends the source before the model steps and saved at the very end (%s)', async (mode) => {
    const response = await post({ ...EXTRAS, mode });
    const id = shareIdOf(response);
    const { text, order, events, source, saved, sources, saves } = await readFrames(response);

    expect(order.slice(0, 2)).toEqual(['step_started', 'source']);
    expect(order.slice(-2)).toEqual(['done', 'saved']);
    expect(sources).toHaveLength(1);
    expect(saves).toHaveLength(1);
    // Named frames without an id, so a run event keeps its number.
    expect(text).toMatch(/\n\nevent: source\ndata: \{/);
    expect(text).toMatch(/\n\nevent: saved\ndata: \{[^\n]*\}\n\n$/);

    expect(source).toMatchObject({
      headSha: HEAD_SHA,
      title: 'Move to claude-opus-5-5 so reviews work again',
      moreFiles: false,
    });
    expect(source?.files.map(({ path, omitted, truncated }) => [path, omitted, truncated])).toEqual([
      ['README.md', null, false],
      ['src/app/api/analyze/route.ts', null, false],
      ['src/lib/anthropic.ts', null, false],
    ]);

    const stored = await storedRun(id);
    expect(saved).toEqual({ id, expiresAt: stored?.expiresAt, durable: true, inHistory: false });
    expect(stored?.source).toEqual(source);
    expect(stored?.events).toEqual(events);
    expect(JSON.parse(await sharedText(id))).toEqual(stored);
  });

  it('sends the commit of a repository, without files or a title', async () => {
    const { order, source, saved } = await readFrames(await post({ url: REPO_URL, extras: true }));
    expect(order.slice(0, 2)).toEqual(['step_started', 'source']);
    expect(source).toEqual({ headSha: HEAD_SHA, title: null, files: [], moreFiles: false });
    expect((await storedRun(saved!.id))?.source).toEqual(source);
  });

  it('sends no source for a demo, but confirms that it is saved', async () => {
    const { order, saved } = await readFrames(await post({ demo: DEMO_SLUG, extras: true }));
    expect(order).not.toContain('source');
    expect(order.at(-1)).toBe('saved');
    expect(await storedRun(saved!.id)).not.toHaveProperty('source');
  });

  it.each([
    ['absent', {}],
    ['false', { extras: false }],
    ['"true"', { extras: 'true' }],
    ['1', { extras: 1 }],
    ['null', { extras: null }],
  ])('sends only run events when extras is %s, and still saves the diff', async (_name, extras) => {
    const response = await post({ url: PR_URL, ...extras });
    expect(response.status).toBe(200);
    const id = shareIdOf(response);
    const text = await response.text();
    const names = [...text.matchAll(/^event: (.+)$/gm)].map(([, name]) => name);
    expect(names.length).toBeGreaterThan(3);
    expect(names).not.toContain('source');
    expect(names).not.toContain('saved');
    expect(text.match(/^id: /gm)).toHaveLength(names.length);
    expect((await storedRun(id))?.source?.files).toHaveLength(3);
  });

  it.each([
    ['the memory of one instance on Vercel', '1', false],
    ['the memory of a single server', '', true],
  ])('says whether another server would find the run: %s', async (_name, vercel, durable) => {
    vi.stubEnv('VERCEL', vercel);
    const { saved } = await readFrames(await post({ demo: DEMO_SLUG, extras: true }));
    expect(saved?.durable).toBe(durable);
  });

  it('cleans the title of the pull request', async () => {
    serveGitHub({ title: `  Fix\n\tthe \u202elogin\u0007  ${'very '.repeat(60)}long` });
    const { source, saved } = await readFrames(await post(EXTRAS));
    expect(source?.title).toMatch(/^Fix the login very very /);
    expect(source!.title!.length).toBeLessThanOrEqual(200);
    expect((await storedRun(saved!.id))?.source?.title).toBe(source?.title);
  });
});

describe('POST /api/review with a repository that is not public', () => {
  beforeEach(() => {
    vi.stubEnv('GITHUB_TOKEN', GITHUB_SECRET);
  });

  /** All that a visitor can see of a refused run, without what differs between any two runs. */
  async function refusal(url: string, overrides: PullOverrides) {
    serveGitHub(overrides);
    const response = await post({ url, extras: true });
    const id = shareIdOf(response);
    const { text, order, events } = await readFrames(response);
    expect(order).toEqual(['step_started', 'error', 'saved']);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'source_not_found', retryable: false });
    expect(fixtureFetch).toHaveBeenCalledTimes(1);
    const shared = await sharedText(id);
    expect(JSON.parse(shared)).not.toHaveProperty('source');
    const plain = (value: string) =>
      value
        .replaceAll(id, '<id>')
        .replaceAll(events[0].runId, '<run>')
        .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<time>');
    return {
      status: response.status,
      headers: [...response.headers.keys()],
      stream: plain(text),
      shared: plain(shared),
      logs: consoleDump(),
    };
  }

  it.each([
    ['a pull request', PR_URL],
    ['a repository', 'https://github.com/lawry98/codereview-ai'],
  ])('answers for %s exactly as if there were none', async (_name, url) => {
    const cases: PullOverrides[] = [
      { status: 404 },
      { repository: { private: true, visibility: 'private' } },
      { repository: { private: true, visibility: 'internal' } },
      { repository: { private: undefined, visibility: undefined } },
      { status: 403 },
    ];
    const answers = new Set<string>();
    for (const overrides of cases) {
      vi.mocked(console.error).mockClear();
      answers.add(JSON.stringify(await refusal(url, overrides)));
    }
    expect(answers.size).toBe(1);
    expect(reviewTargetCalls.options.every((options) => options.publicOnly === true)).toBe(true);
  });

  it('says that the token of the server is refused, which is not about the repository', async () => {
    serveGitHub({ status: 401 });
    const { events } = await readFrames(await post(EXTRAS));
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'source_auth' });
  });
});

describe('POST /api/review keeps keys out of the live events', () => {
  // Assembled at runtime: one key by its form, one that only its value gives away.
  const QUOTED = ['ghp', 'Ab1'.repeat(12)].join('_');
  const SERVER_SECRET = ['server', 'configured', 'key', 'Hy6Tg5Rf4Ed3Ws2Qa1'].join('_');

  it.each([
    ['on the key of the server', undefined],
    ["on the visitor's own key", { provider: 'anthropic', apiKey: BYOK_KEY }],
  ])('when the model quotes one from the code (%s)', async (_name, byok) => {
    vi.stubEnv('GITHUB_TOKEN', SERVER_SECRET);
    providerOverride.current = () => keyEchoingProvider(`${QUOTED} and ${SERVER_SECRET}`);
    const response = await post({ demo: DEMO_SLUG, ...(byok === undefined ? {} : { byok }) });
    const id = shareIdOf(response);
    const { text, events } = await readStream(response);
    expectWellFormed(events);
    for (const secret of [QUOTED, SERVER_SECRET]) expect(text).not.toContain(secret);
    expect(events.at(-1)).toMatchObject({ summary: expect.stringContaining(`${REDACTED} and ${REDACTED}`) });
    // The page and the saved run say the same.
    expect((await storedRun(id))?.events).toEqual(events);
  });

  it('but says nothing about a part of a secret of the server', async () => {
    vi.stubEnv('GITHUB_TOKEN', SERVER_SECRET);
    const start = SERVER_SECRET.slice(0, -1);
    providerOverride.current = () => keyEchoingProvider(start);
    const { text } = await readStream(await post({ demo: DEMO_SLUG }));
    expect(text).toContain(start);
  });
});

describe('POST /api/review keeps keys out of the source', () => {
  /** Matches no key-shaped pattern: only the exact value can hide it. */
  const SERVER_SECRET = ['server', 'configured', 'key', 'Hy6Tg5Rf4Ed3Ws2Qa1'].join('_');
  const OWN_KEY = { provider: 'anthropic', apiKey: BYOK_KEY };
  const pem = (word: string) => `-----${word} RSA PRIVATE KEY-----`;
  const KEY_LINES = [pem('BEGIN'), 'MIIEowIBAAKCAQEA'.repeat(4), 'q7VbT0yN3uYcR1sD'.repeat(4), 'Zm9vYmFy', pem('END')];

  const withPatch = (patch: string) => (files: RawFile[]) => files.map((file) => ({ ...file, patch }));

  it.each([
    ['on the key of the server', false],
    ["on the visitor's own key", true],
  ])('redacts the live frame and the stored run without moving a line (%s)', async (_name, ownKey) => {
    vi.stubEnv('ANTHROPIC_API_KEY', SERVER_SECRET);
    if (ownKey) providerOverride.current = () => createMockProvider();
    const lines = [
      '@@ -1,2 +1,9 @@',
      ' const before = 1;',
      ...KEY_LINES.map((line) => `+${line}`),
      `+const server = "${SERVER_SECRET}";`,
      `+const own = "${BYOK_KEY}";`,
      `+const token = "ghp_${'Ab1'.repeat(12)}";`,
      ' const after = 2;',
    ];
    serveGitHub({ title: `Replace ${SERVER_SECRET} now`, files: withPatch(lines.join('\n')) });
    const { source, saved } = await readFrames(await post({ ...EXTRAS, ...(ownKey ? { byok: OWN_KEY } : {}) }));
    const shared = await sharedText(saved!.id);

    for (const secret of [SERVER_SECRET, 'ghp_Ab1', KEY_LINES[1], KEY_LINES[2], KEY_LINES[3], ...(ownKey ? [BYOK_KEY] : [])]) {
      expect(JSON.stringify(source)).not.toContain(secret);
      expect(shared).not.toContain(secret);
    }
    expect(source?.title).toBe(`Replace ${REDACTED} now`);
    const redacted = source!.files[0].patch!.split('\n');
    expect(redacted).toHaveLength(lines.length);
    expect(redacted.map((line) => line[0])).toEqual(lines.map((line) => line[0]));
    expect(redacted[1]).toBe(' const before = 1;');
    expect(redacted[7]).toBe(`+const server = "${REDACTED}";`);
    expect(redacted[8]).toBe(ownKey ? `+const own = "${REDACTED}";` : `+const own = "${BYOK_KEY}";`);
    expect(redacted.at(-1)).toBe(' const after = 2;');
    expect((JSON.parse(shared) as RunRecording).source).toEqual(source);
  });

  it.each([
    ['ANTHROPIC_API_KEY', SERVER_SECRET],
    ['GITHUB_TOKEN', ['github', 'pat', '11Hq4Zt8Lm2Vb6Nc0Xs5'.repeat(2)].join('_')],
  ])('answers the same whether or not a text of the pull request holds the start of %s', async (name, secret) => {
    vi.stubEnv(name, secret);
    providerOverride.current = () => createMockProvider();
    /** What the author of the pull request can see, live and through the link, with the guess blanked. */
    const visible = async (guess: string): Promise<string> => {
      serveGitHub({
        title: `Use ${guess}`,
        files: (files) =>
          files.map((file, index) => ({
            ...file,
            patch: `@@ -1 +1,2 @@ ${guess}\n+// ${guess}\n+${guess}\u2026`,
            ...(index === 0 ? { filename: `docs/${guess}` } : {}),
          })),
      });
      // With a key of their own, because only then is a cut start looked for at all.
      const { source, saved } = await readFrames(await post({ ...EXTRAS, byok: OWN_KEY }));
      const stored = (JSON.parse(await sharedText(saved!.id)) as RunRecording).source;
      expect(source?.files).toHaveLength(3);
      expect(stored?.files).toHaveLength(3);
      return JSON.stringify([source, stored]).replaceAll(guess, '<guess>');
    };
    for (const lead of ['', 'x']) {
      for (const length of [8, 13, 20, secret.length - 1]) {
        const start = secret.slice(0, length);
        const other = `${start.slice(0, -1)}${start.endsWith('0') ? '1' : '0'}`;
        const seen = await visible(`${lead}${start}`);
        expect(seen, `${lead}, ${length} characters`).toBe(await visible(`${lead}${other}`));
        if (lead) expect(seen).toContain('<guess>');
      }
    }
  });

  it.each([
    ['live and stored, on the visitor\'s own key', true],
    ['stored, on the key of the server', false],
  ])('answers the same whether or not the model repeats the start of a server secret (%s)', async (_name, ownKey) => {
    vi.stubEnv('ANTHROPIC_API_KEY', SERVER_SECRET);
    /** A run whose summary ends in `guess`, which a hostile pull request can make a model write. */
    const visible = async (guess: string): Promise<string> => {
      providerOverride.current = () => keyEchoingProvider(guess);
      const response = await post({ demo: DEMO_SLUG, ...(ownKey ? { byok: OWN_KEY } : {}) });
      const id = shareIdOf(response);
      const summaryOf = (events: readonly RunEvent[]) => events.flatMap((event) => (event.type === 'done' ? [event.summary] : []));
      const live = summaryOf((await readStream(response)).events);
      const stored = summaryOf((JSON.parse(await sharedText(id)) as RunRecording).events);
      expect(stored[0]?.endsWith(guess)).toBe(true);
      return JSON.stringify([live, stored]).replaceAll(guess, '<guess>');
    };
    for (const length of [8, 12, 13, 20, SERVER_SECRET.length - 1]) {
      const start = SERVER_SECRET.slice(0, length);
      expect(await visible(start), `${length} characters`).toBe(await visible(`${start.slice(0, -1)}#`));
    }
  });

  it("never looks for the start of a key in a text of the pull request, not even of the visitor's own", async () => {
    providerOverride.current = () => createMockProvider();
    const ownStart = BYOK_KEY.slice(0, 20);
    serveGitHub({ title: `Use ${ownStart}`, files: withPatch(`@@ -1 +1 @@\n+${ownStart}`) });
    const { source, saved } = await readFrames(await post({ ...EXTRAS, byok: OWN_KEY }));
    expect(source?.title).toBe(`Use ${ownStart}`);
    expect(source?.files[0].patch).toBe(`@@ -1 +1 @@\n+${ownStart}`);
    expect((await storedRun(saved!.id))?.source).toEqual(source);
  });
});

describe('POST /api/review saving', () => {
  const byok = { provider: 'anthropic', apiKey: BYOK_KEY };

  const generated = (count: number, patch: string): RawFile[] =>
    Array.from({ length: count }, (_, index) => ({
      filename: `src/generated/file-${String(index).padStart(3, '0')}.ts`,
      status: 'modified',
      additions: 105,
      deletions: 0,
      patch,
    }));

  it('keeps every finding of a pull request with 3 MB of patches, in a frame that a browser reads', async () => {
    const patch = `@@ -0,0 +1,105 @@\n${`+${'x'.repeat(99)}\n`.repeat(105)}`;
    serveGitHub({ files: (files) => [...files, ...generated(297, patch)], changedFiles: 300 });
    const { events, source, saved } = await readFrames(await post(EXTRAS));
    expect(events.filter((event) => event.type === 'finding').length).toBeGreaterThan(0);
    expect(source?.files).toHaveLength(300);
    expect(source?.moreFiles).toBe(false);
    const shown = source!.files.filter((file) => file.patch !== null);
    // The small patches of the real files are among them.
    expect(shown.map((file) => file.path)).toEqual(expect.arrayContaining(['README.md', 'src/lib/anthropic.ts']));
    expect(shown.length).toBeLessThan(300);
    expect(new Set(source!.files.map((file) => file.omitted))).toEqual(new Set([null, 'budget']));

    const stored = await storedRun(saved!.id);
    expect(stored?.events).toEqual(events);
    expect(stored?.source?.headSha).toBe(HEAD_SHA);
    expect(Buffer.byteLength(await sharedText(saved!.id))).toBeLessThanOrEqual(MAX_RECORDING_BYTES);
  });

  it.each([
    [299, 299, false],
    [300, 300, false],
    [301, 301, true],
    [299, null, false],
    [300, null, true],
  ])('says that files are missing only when they are (%s files, GitHub counts %s)', async (total, changedFiles, moreFiles) => {
    serveGitHub({ files: (files) => [...files, ...generated(total - files.length, '@@ -1 +1 @@\n+a')], changedFiles });
    const { source, saved } = await readFrames(await post(EXTRAS));
    expect(source?.files).toHaveLength(Math.min(total, 300));
    expect(source?.moreFiles).toBe(moreFiles);
    expect((await storedRun(saved!.id))?.source?.moreFiles).toBe(moreFiles);
  });

  /** A Mock whose findings each carry a suggestion of about `chars` characters. */
  const wordy = (chars: number) => () =>
    keyEchoingProvider('lorem '.repeat(Math.ceil(chars / 6)), { tool: 'report_finding', field: 'suggestion' });

  it('gives up patches before findings', async () => {
    const first = await readFrames(await post(EXTRAS));
    const findings = first.events.filter((event) => event.type === 'finding').length;
    // Findings take about 400 KB and the patches about 240 KB: together more than a run may have.
    providerOverride.current = wordy(400_000 / findings);
    serveGitHub({ files: (files) => [...files, ...generated(15, `@@ -1 +1 @@\n+${'y'.repeat(16_000)}`)] });
    const { events, source, saved } = await readFrames(await post(EXTRAS));
    expect(source?.files.every((file) => file.patch !== null)).toBe(true);
    const stored = await storedRun(saved!.id);
    expect(stored?.events).toEqual(events);
    expect(stored?.source?.files.map((file) => file.path)).toEqual(source?.files.map((file) => file.path));
    expect(stored?.source?.files.some((file) => file.omitted === 'budget')).toBe(true);
  });

  it('sends no saved frame when the run is too large, and ends normally', async () => {
    providerOverride.current = wordy(600_000);
    const response = await post(EXTRAS);
    const id = shareIdOf(response);
    const { order } = await readFrames(response);
    expect(order.at(-1)).toBe('done');
    expect(await storedRun(id)).toBeNull();
    expect(console.warn).toHaveBeenCalledWith('Review run not saved as a share link:', 'too_large');
  });

  it.each(['set', 'incr'] as const)('sends no saved frame when the store fails (%s), and ends normally', async (operation) => {
    providerOverride.current = () => createMockProvider();
    vi.spyOn(routeStore(), operation).mockRejectedValue(new Error(`store down, ${BYOK_KEY}`));
    const response = await post({ ...EXTRAS, byok });
    const id = shareIdOf(response);
    const { order } = await readFrames(response);
    expect(order.at(-1)).toBe('done');
    expect(await storedRun(id)).toBeNull();
    expect(console.error).toHaveBeenCalledWith('Failed to save the review run:', 'Error');
    expect(consoleDump()).not.toContain(BYOK_KEY);
  });

  it('stores a failed run without the diff that was sent live', async () => {
    providerOverride.current = (options) => keyQuotingFailingProvider(options.apiKey ?? '');
    const { order, source, saved } = await readFrames(await post({ ...EXTRAS, byok }));
    expect(order.slice(-2)).toEqual(['error', 'saved']);
    expect(source?.files).toHaveLength(3);
    const stored = await storedRun(saved!.id);
    expect(stored?.events.at(-1)?.type).toBe('error');
    expect(stored).not.toHaveProperty('source');
    expect(await sharedText(saved!.id)).not.toContain('@@');
  });

  it("saves 20 runs a day with visitors' own keys from one address; the next one ends normally without a link", async () => {
    providerOverride.current = () => createMockProvider();
    const ip = nextIp();
    const run = async (address: string, body: object = { byok }) => {
      const response = await post({ demo: DEMO_SLUG, extras: true, ...body }, { ip: address });
      return { id: shareIdOf(response), ...(await readFrames(response)) };
    };
    expect(MAX_OWN_KEY_SAVES_PER_DAY).toBe(20);
    for (let count = 1; count <= 20; count += 1) expect((await run(ip)).saved, `run ${count}`).toBeDefined();

    const set = vi.spyOn(routeStore(), 'set');
    for (const provider of ['anthropic', 'openai']) {
      const refused = await run(ip, { byok: { ...byok, provider } });
      expect(refused.order.at(-1)).toBe('done');
      expect(refused.saved).toBeUndefined();
      expect(await storedRun(refused.id)).toBeNull();
    }
    expect(set.mock.calls.filter(([key]) => key.startsWith('run:'))).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith('Review run not saved as a share link:', 'own_key_limit');

    // Another address, and a run that costs a credit, are saved as always.
    expect((await run(nextIp())).saved).toBeDefined();
    expect((await run(ip, {})).saved).toBeDefined();
  });

  it('counts saves per UTC day, under a hash of the address', async () => {
    const store = routeStore();
    const config = getConfig();
    const request = new Request('http://localhost/api/review', { headers: { 'x-forwarded-for': '198.51.100.250' } });
    const incr = vi.spyOn(store, 'incr');
    const evening = new Date('2026-12-29T23:59:59.000Z');
    for (let count = 1; count <= 21; count += 1) {
      expect(await countOwnKeySave(request, config, store, evening)).toBe(count <= 20);
    }
    expect(await countOwnKeySave(request, config, store, new Date('2026-12-30T00:00:00.000Z'))).toBe(true);

    const hash = await hashClientIp('198.51.100.250', resolveSigningSecret(config).secret);
    expect(incr.mock.calls[0]).toEqual([`rl:byok-save:${hash}:${utcDay(evening)}`, { ttlSeconds: 2 * 24 * 60 * 60 }]);
    expect(JSON.stringify(incr.mock.calls)).not.toContain('198.51.100.250');
  });
});

describe('POST /api/review review modes', () => {
  it.each([
    ['no mode', {}],
    ['mode null', { mode: null }],
    ['mode single-agent', { mode: 'single-agent' }],
  ])('runs single-agent for %s: no specialists, verdicts, done.mode or sandbox detection', async (_name, extra) => {
    const response = await post({ demo: DEMO_SLUG, ...extra });
    expect(response.status).toBe(200);
    const { events } = await readStream(response);
    expectWellFormed(events);

    expect(agentsOf(events)).toEqual([]);
    expect(events.some((event) => event.type === 'verdict' || event.type === 'sandbox_result')).toBe(false);
    const done = events.at(-1);
    expect(done).toMatchObject({ type: 'done', stopReason: 'finished', simulated: true });
    expect(done).not.toHaveProperty('mode');
    expect(done).not.toHaveProperty('sandbox');

    expect(sandboxOverride.calls).toHaveLength(0);
    expect(reviewTargetCalls.options).toHaveLength(1);
    expect(reviewTargetCalls.options[0]).toMatchObject({ mode: 'single-agent', sandbox: null });
  });

  it('runs multi-agent on the Mock: four specialists, a verdict per finding, done.mode, sandbox off', async () => {
    const response = await post({ demo: DEMO_SLUG, mode: 'multi-agent' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(SSE_CONTENT_TYPE);
    const id = shareIdOf(response);
    const { events } = await readStream(response);
    expectWellFormed(events);

    expect(agentsOf(events).sort()).toEqual([...SPECIALIST_IDS].sort());
    const reported = events.flatMap((event) => (event.type === 'finding' ? [event.finding.id] : []));
    expect(reported.length).toBeGreaterThan(0);
    const verdicts = events.flatMap((event) => (event.type === 'verdict' ? [event.findingId] : []));
    expect([...verdicts].sort()).toEqual([...reported].sort());

    const done = events.at(-1);
    expect(done).toMatchObject({
      type: 'done',
      mode: 'multi-agent',
      sandbox: 'off',
      simulated: true,
      provider: 'mock',
      stopReason: 'finished',
    });
    if (done?.type !== 'done') throw new Error('expected done');
    expect(done.summary).toMatch(/Simulated/);
    const dropped = events.filter((event) => event.type === 'verdict' && event.decision === 'dropped').length;
    expect(done.findingCount).toBe(reported.length - dropped);

    // Detection ran once on the server's setting (off here) and the run got no sandbox.
    expect(sandboxOverride.calls).toHaveLength(1);
    expect(sandboxOverride.calls[0].sandbox).toMatchObject({ provider: 'off' });
    expect(reviewTargetCalls.options[0]).toMatchObject({ mode: 'multi-agent', sandbox: null });

    // Saved as a share link like any run.
    const recording = await storedRun(id);
    expect(recording).toMatchObject({
      id,
      target: { kind: 'demo', slug: DEMO_SLUG },
      provider: 'mock',
      simulated: true,
    });
    expect(recording?.events).toEqual(events);
  });

  it('passes the detected sandbox provider to a multi-agent run (done.sandbox is its kind)', async () => {
    const sandbox = fakeSandboxProvider();
    sandboxOverride.current = async () => ({ available: true, provider: sandbox });

    const response = await post({ demo: DEMO_SLUG, mode: 'multi-agent' });
    expect(response.status).toBe(200);
    const { events } = await readStream(response);
    expectWellFormed(events);

    expect(reviewTargetCalls.options).toHaveLength(1);
    expect(reviewTargetCalls.options[0].mode).toBe('multi-agent');
    expect(reviewTargetCalls.options[0].sandbox).toBe(sandbox);
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      mode: 'multi-agent',
      sandbox: 'docker',
      stopReason: 'finished',
    });
    // The Mock prover declines, so no proof ran; any sandbox that was created was disposed.
    expect(events.some((event) => event.type === 'sandbox_result')).toBe(false);
    expect(sandbox.disposed).toBe(sandbox.created);
  });

  it.each([
    ['reports no sandbox', async (): Promise<SandboxAvailability> => ({ available: false, reason: 'No daemon.' })],
    ['rejects', (): Promise<SandboxAvailability> => Promise.reject(new Error('detection bug'))],
  ])('still runs multi-agent without proofs when detection %s', async (_name, answer) => {
    sandboxOverride.current = answer;

    const response = await post({ demo: DEMO_SLUG, mode: 'multi-agent' });
    expect(response.status).toBe(200);
    const { text, events } = await readStream(response);
    expectWellFormed(events);

    expect(reviewTargetCalls.options[0]).toMatchObject({ mode: 'multi-agent', sandbox: null });
    expect(events.at(-1)).toMatchObject({ type: 'done', mode: 'multi-agent', sandbox: 'off', stopReason: 'finished' });
    expect(text).not.toContain('No daemon.');
    expect(text).not.toContain('detection bug');
  });

  it('charges one demo credit per run in either mode', async () => {
    vi.stubEnv('RATE_LIMIT_PER_DAY', '2');
    const ip = nextIp();

    const first = await post({ demo: DEMO_SLUG, mode: 'multi-agent' }, { ip });
    expect(first.status).toBe(200);
    expect(first.headers.get(CREDITS_REMAINING_HEADER)).toBe('1');
    const cookie = cookiePair(first.headers.get('set-cookie'));
    await readStream(first);

    const second = await post({ demo: DEMO_SLUG }, { ip, headers: { cookie } });
    expect(second.status).toBe(200);
    expect(second.headers.get(CREDITS_REMAINING_HEADER)).toBe('0');
    await readStream(second);

    const third = await post({ demo: DEMO_SLUG, mode: 'multi-agent' }, { ip, headers: { cookie } });
    expect(third.status).toBe(429);
    expect(((await third.json()) as CreditsErrorBody).code).toBe('credits_exhausted');
    // Credits are checked before streaming: a refused multi-agent request never detects a sandbox.
    expect(sandboxOverride.calls).toHaveLength(1);
  });

  it.each([
    ['an unknown mode', 'swarm-of-agents-7f3'],
    ['a differently cased mode', 'Multi-Agent'],
    ['an empty mode', ''],
    ['a number', 42],
    ['an object', { name: 'swarm-of-agents-7f3' }],
    ['a list', ['multi-agent']],
  ])('returns 400 for %s before streaming, building a provider, detecting or charging', async (_name, mode) => {
    const incr = vi.spyOn(routeStore(), 'incr');

    const response = await post({ demo: DEMO_SLUG, mode });

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get(SHARE_ID_HEADER)).toBeNull();
    expect(response.headers.get('set-cookie')).toBeNull();
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: INVALID_REVIEW_MODE_MESSAGE });
    expect(text).not.toContain('swarm-of-agents-7f3');
    expect(text).not.toContain('Multi-Agent');
    expect(incr).not.toHaveBeenCalled();
    expect(providerOverride.calls).toHaveLength(0);
    expect(sandboxOverride.calls).toHaveLength(0);
    expect(reviewTargetCalls.options).toHaveLength(0);
    expect(fixtureFetch).not.toHaveBeenCalled();
    expect(consoleDump()).not.toContain('swarm-of-agents-7f3');
  });

  it('reports an invalid target before an invalid mode', async () => {
    const response = await post({ url: 'nope', mode: 'swarm-of-agents-7f3' });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: GITHUB_URL_ERROR_MESSAGE });
  });

  it('keeps a BYOK key out of a multi-agent stream, the stored run and the logs, charging no credit', async () => {
    providerOverride.current = (options) =>
      keyEchoingProvider(options.apiKey ?? '', { tool: 'report_finding', field: 'suggestion' });
    const store = routeStore();
    const incr = vi.spyOn(store, 'incr');

    const response = await post({
      demo: DEMO_SLUG,
      mode: 'multi-agent',
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get(CREDITS_REMAINING_HEADER)).toBeNull();
    expect(headerDump(response)).not.toContain(BYOK_KEY);
    const id = shareIdOf(response);

    const { text, events } = await readStream(response);
    expectWellFormed(events);
    expect(events.at(-1)).toMatchObject({ type: 'done', mode: 'multi-agent', provider: 'anthropic', sandbox: 'off' });
    // Every specialist's findings echoed the key; the stream carries the redaction marker instead.
    expect(text).not.toContain(BYOK_KEY);
    const findings = events.flatMap((event) => (event.type === 'finding' ? [event.finding] : []));
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) expect(finding.suggestion.endsWith(REDACTED)).toBe(true);

    const raw = JSON.stringify(await store.get(runKey(id)));
    expect(raw).toContain(REDACTED);
    expect(raw).not.toContain(BYOK_KEY);
    expect(incr.mock.calls.map(([key]) => key)).toEqual([expect.stringMatching(/^rl:byok-save:/)]);
    expect(consoleDump()).not.toContain(BYOK_KEY);
    expect(sandboxOverride.calls).toHaveLength(1);
  });

  it('redacts a BYOK key from specialist summaries, verdict reasons, kept/dropped findings and proofs', async () => {
    providerOverride.current = (options) => keyEverywhereProvider(options.apiKey ?? '');
    const sandbox = keyEchoingSandboxProvider(BYOK_KEY);
    sandboxOverride.current = async () => ({ available: true, provider: sandbox });
    const store = routeStore();

    const response = await post({
      demo: DEMO_SLUG,
      mode: 'multi-agent',
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
    });
    expect(response.status).toBe(200);
    expect(headerDump(response)).not.toContain(BYOK_KEY);
    const id = shareIdOf(response);
    const { text, events } = await readStream(response);
    expectWellFormed(events);
    expect(text).not.toContain(BYOK_KEY);

    // Each specialist's finish summary quoted the key (in its tool_call event).
    const finishes = events.flatMap((event) =>
      event.type === 'tool_call' && event.name === 'finish' ? [JSON.stringify(event.input)] : []
    );
    expect(finishes).toHaveLength(SPECIALIST_IDS.length);
    for (const finish of finishes) expect(finish).toContain(REDACTED);

    // Verifier reasons quoted it, on kept and on dropped findings.
    const verified = events.flatMap((event) => (event.type === 'verdict' && event.stage === 'verify' ? [event] : []));
    expect(new Set(verified.map((verdict) => verdict.decision))).toEqual(new Set(['kept', 'dropped']));
    for (const verdict of verified) expect(verdict.reason.endsWith(REDACTED)).toBe(true);
    const droppedIds = new Set(
      verified.flatMap((verdict) => (verdict.decision === 'dropped' ? [verdict.findingId] : []))
    );
    const findings = events.flatMap((event) => (event.type === 'finding' ? [event.finding] : []));
    expect(findings.some((finding) => droppedIds.has(finding.id))).toBe(true);
    for (const finding of findings) {
      expect(finding.issue.startsWith(REDACTED)).toBe(true);
      expect(finding.suggestion.startsWith(REDACTED)).toBe(true);
    }

    // The proof ran in the (fake) sandbox: its test code and output quoted the key.
    const proofs = events.flatMap((event) => (event.type === 'sandbox_result' ? [event] : []));
    expect(sandbox.runs).toBeGreaterThan(0);
    expect(proofs.length).toBeGreaterThan(0);
    for (const proof of proofs) {
      expect(proof.output).toContain(REDACTED);
      expect(proof.testCode).toContain(REDACTED);
    }

    const done = events.at(-1);
    expect(done).toMatchObject({ type: 'done', mode: 'multi-agent', sandbox: 'docker', provider: 'anthropic' });
    if (done?.type !== 'done') throw new Error('expected done');
    const dropped = events.filter((event) => event.type === 'verdict' && event.decision === 'dropped').length;
    expect(done.findingCount).toBe(findings.length - dropped);
    expect(done.findingCount).toBeGreaterThan(0);

    const raw = JSON.stringify(await store.get(runKey(id)));
    expect(raw).toContain(REDACTED);
    expect(raw).not.toContain(BYOK_KEY);
    expect((await storedRun(id))?.events).toEqual(events);
    expect(consoleDump()).not.toContain(BYOK_KEY);
  });

  it('aborts a multi-agent run when the client cancels the stream, and does not save it', async () => {
    providerOverride.current = () => hangingProvider();
    const set = vi.spyOn(routeStore(), 'set');

    const response = await post({ url: PR_URL, mode: 'multi-agent' });
    expect(response.status).toBe(200);
    const id = shareIdOf(response);
    const reader = response.body!.getReader();
    await reader.read(); // the first event is out: the run has started
    await reader.cancel();

    await vi.waitFor(() =>
      expect(console.info).toHaveBeenCalledWith('Review run cancelled: the client disconnected.')
    );
    expect(console.error).not.toHaveBeenCalledWith('Review run failed:', expect.anything());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(set).not.toHaveBeenCalled();
    expect(await storedRun(id)).toBeNull();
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

  it('returns 415 unless the body is declared as JSON', async () => {
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded']) {
      const response = await post({ url: PR_URL }, { headers: { 'content-type': contentType } });
      expect(response.status).toBe(415);
      expect(await response.json()).toEqual({ error: 'Content-Type must be application/json' });
    }
    const charset = { 'content-type': 'application/json; charset=utf-8' };
    const withCharset = await post({ demo: DEMO_SLUG }, { headers: charset });
    expect(withCharset.status).toBe(200);
    await readStream(withCharset);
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
    const logged = consoleDump();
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

  it('aborts the run when the client cancels the stream, and does not save it', async () => {
    providerOverride.current = () => hangingProvider();
    const set = vi.spyOn(routeStore(), 'set');

    const response = await post({ url: PR_URL });
    expect(response.status).toBe(200);
    const id = shareIdOf(response);
    const reader = response.body!.getReader();
    await reader.read(); // the first event is out: the run has started
    await reader.cancel();

    // The run (otherwise stuck on the provider forever) settles as cancelled, not as a failure.
    await vi.waitFor(() => expect(console.info).toHaveBeenCalledWith(CANCELLED_LOG));
    expect(console.error).not.toHaveBeenCalledWith('Review run failed:', expect.anything());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(set).not.toHaveBeenCalled();
    expect(await storedRun(id)).toBeNull();
  });

  it('aborts the run and ends the stream when the request signal aborts, and does not save it', async () => {
    providerOverride.current = () => hangingProvider();
    const set = vi.spyOn(routeStore(), 'set');
    const client = new AbortController();

    const response = await post({ url: PR_URL }, { signal: client.signal });
    expect(response.status).toBe(200);
    const id = shareIdOf(response);

    const events: RunEvent[] = [];
    await readRunEventStream(response.body!, (event) => {
      events.push(event);
      client.abort();
    });
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((event) => event.type === 'done')).toBe(false);
    await vi.waitFor(() => expect(console.info).toHaveBeenCalledWith(CANCELLED_LOG));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(set).not.toHaveBeenCalled();
    expect(await storedRun(id)).toBeNull();
  });
});
