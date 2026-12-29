import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createRunEmitter,
  createRunRecorder,
  createShareId,
  demoRecordingId,
  getBundledRecording,
  getStore,
  listDemoExamples,
  resetStoreForTests,
  saveRun,
  type RunRecording,
} from '@/core';
import { reviewedSource } from '@/test/run-fixtures';

import { dynamic, GET, runtime } from './route';

// Bundled recordings land in P2-T18: call through to the real catalog by default, and let one test serve a stub.
vi.mock('@/core/demo/catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/demo/catalog')>();
  return { ...actual, getBundledRecording: vi.fn(actual.getBundledRecording) };
});

const SERVER_SECRET = 'runs-route-server-secret-value-42';
const NOT_FOUND = { error: 'Run not found or expired.' };

/** Every variable the route reads; each test starts with all of them unset, whatever the host environment has. */
const ENV_VARS = [
  'AI_PROVIDER',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'SHARE_TTL_DAYS',
] as const;

beforeEach(() => {
  for (const name of ENV_VARS) vi.stubEnv(name, undefined);
  resetStoreForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetStoreForTests();
});

/** A complete Mock run: one tool step, one finding (whose text can carry `note`) and `done`. */
function recording(
  id: string,
  { slug = 'ts-sql-injection', note = 'Query built by string concatenation.' } = {},
): RunRecording {
  const recorder = createRunRecorder();
  const emitter = createRunEmitter('run_route_test', recorder.sink);
  emitter.emit({ type: 'step_started', stepId: 'step-1', label: 'Read the diff', kind: 'tool' });
  emitter.emit({ type: 'tool_call', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', input: {} });
  emitter.emit({ type: 'tool_result', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', ok: true, summary: note });
  emitter.emit({
    type: 'done',
    summary: 'Simulated review: one issue found.',
    overallScore: 6,
    findingCount: 1,
    usage: { inputTokens: 10, outputTokens: 5 },
    provider: 'mock',
    model: 'mock-1',
    simulated: true,
    durationMs: 12,
    stopReason: 'finished',
    steps: 1,
  });
  return recorder.toRecording({
    id,
    target: { kind: 'demo', slug },
    label: `demo/${slug}`,
    provider: 'mock',
    model: 'mock-1',
    simulated: true,
  });
}

async function callRun(id: string) {
  const response = await GET(new Request(`http://localhost/api/runs/${id}`), { params: Promise.resolve({ id }) });
  const text = await response.text();
  return { response, text, body: JSON.parse(text) as unknown };
}

function expectNotFound({ response, body }: Awaited<ReturnType<typeof callRun>>): void {
  expect(response.status).toBe(404);
  expect(body).toEqual(NOT_FOUND);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('x-robots-tag')).toBe('noindex');
}

describe('GET /api/runs/[id]', () => {
  it('runs on Node at request time', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
  });

  it('returns a run saved through saveRun, sanitized and never cached', async () => {
    const id = createShareId();
    const saved = await saveRun(getStore(), recording(id, { note: `token ${SERVER_SECRET} in a fixture` }), {
      ttlSeconds: 60 * 60,
      secrets: [SERVER_SECRET],
    });
    expect(saved.saved).toBe(true);

    const result = await callRun(id);

    expect(result.response.status).toBe(200);
    expect(result.response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(result.response.headers.get('cache-control')).toBe('private, no-store');
    expect(result.response.headers.get('x-robots-tag')).toBe('noindex');
    expect(result.body).toMatchObject({ v: 1, id, label: 'demo/ts-sql-injection', simulated: true });
    expect((result.body as RunRecording).expiresAt).toBe(saved.saved ? saved.expiresAt : null);
    expect((result.body as RunRecording).events.map((event) => event.type)).toEqual([
      'step_started',
      'tool_call',
      'tool_result',
      'done',
    ]);
    expect(result.text).not.toContain(SERVER_SECRET);
  });

  it('returns the reviewed source as it was stored, and no such key for a run without one', async () => {
    const withSource = createShareId();
    const without = createShareId();
    const source = reviewedSource({ title: `Rotate ${SERVER_SECRET}` });
    const options = { ttlSeconds: 60 * 60, secrets: [SERVER_SECRET] };
    await saveRun(getStore(), { ...recording(withSource), source }, options);
    await saveRun(getStore(), recording(without), options);

    const result = await callRun(withSource);
    expect((result.body as RunRecording).source).toEqual({ ...source, title: 'Rotate [REDACTED]' });
    expect(result.response.headers.get('cache-control')).toBe('private, no-store');
    expect((await callRun(without)).body).not.toHaveProperty('source');
  });

  it('answers an expired run exactly like an unknown one', async () => {
    const expiredId = createShareId();
    // Saved two hours ago with a one-hour lifetime: still in the store, but past its expiresAt.
    await saveRun(getStore(), recording(expiredId), {
      ttlSeconds: 60 * 60,
      secrets: [],
      now: new Date(Date.now() - 2 * 60 * 60 * 1000),
    });

    const expired = await callRun(expiredId);
    const unknown = await callRun(createShareId());

    expectNotFound(expired);
    expectNotFound(unknown);
    expect(expired.text).toBe(unknown.text);
  });

  it('serves demo-<slug> from the bundled catalog when it has a recording, else 404', async () => {
    const store = getStore();
    const get = vi.spyOn(store, 'get');

    for (const { slug } of listDemoExamples()) {
      const id = demoRecordingId(slug);
      const bundled = getBundledRecording(id);
      const result = await callRun(id);
      if (bundled === null) {
        expectNotFound(result);
      } else {
        expect(result.response.status).toBe(200);
        expect(result.body).toEqual(bundled);
        expect(result.response.headers.get('cache-control')).toBe('public, max-age=3600');
        expect(result.response.headers.get('x-robots-tag')).toBe('noindex');
      }
    }
    expectNotFound(await callRun('demo-no-such-example'));
    expect(get).not.toHaveBeenCalled();
  });

  it('serves a bundled recording publicly cacheable, without touching the store', async () => {
    const id = demoRecordingId('ts-sql-injection');
    const bundled = recording(id);
    vi.mocked(getBundledRecording).mockImplementationOnce((requested) =>
      requested === id ? structuredClone(bundled) : null,
    );
    const get = vi.spyOn(getStore(), 'get');

    const result = await callRun(id);

    expect(result.response.status).toBe(200);
    expect(result.body).toEqual(bundled);
    expect(result.response.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(result.response.headers.get('x-robots-tag')).toBe('noindex');
    expect(get).not.toHaveBeenCalled();
  });

  it('answers 404 for malformed ids without touching the store', async () => {
    const get = vi.spyOn(getStore(), 'get');
    const malformed = ['nope', '..%2Fetc', '../etc', 'run:x', '', 'a'.repeat(65), '%00', 'A'.repeat(21) + '!'];

    for (const id of malformed) expectNotFound(await callRun(id));
    expect(get).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown share id after looking it up', async () => {
    const get = vi.spyOn(getStore(), 'get');
    const id = 'A'.repeat(22);

    expectNotFound(await callRun(id));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('answers a generic, uncached 500 when the store fails', async () => {
    vi.spyOn(getStore(), 'get').mockRejectedValue(new Error(`connection refused for ${SERVER_SECRET}`));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { response, body, text } = await callRun(createShareId());

    expect(response.status).toBe(500);
    expect(body).toEqual({ error: 'An unexpected error occurred. Please try again.' });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(text).not.toContain(SERVER_SECRET);
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(SERVER_SECRET);
  });
});
