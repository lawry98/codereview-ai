// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Byok } from '@/core/byok';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import { RunRecordingSchema, type RunRecording } from '@/core/runs/recording';
import {
  CREDITS_LIMIT_HEADER,
  CREDITS_REMAINING_HEADER,
  REVIEW_ENDPOINT,
  runEndpoint,
  SHARE_ID_HEADER,
  type CreditsErrorBody,
  type SavedFrame,
} from '@/lib/run-protocol';
import { encodeSseEvent, encodeSseFrame, SSE_CONTENT_TYPE, SSE_HEARTBEAT_FRAME } from '@/lib/sse';
import { REVIEW_RUN_MESSAGES, useReviewRun } from '@/lib/use-review-run';
import { reviewedSource } from '@/test/run-fixtures';

const PR_URL = 'https://github.com/lawry98/codereview-ai/pull/1';
const SHARE_ID = 'AbCdEfGhIjKlMnOpQrStUv';
const BYOK: Byok = { provider: 'anthropic', apiKey: 'sk-ant-test-0123456789abcdefghijklmnop' };

/** Stamps and validates events like a real run, one second apart, so every fixture is a valid `RunEvent`. */
function stamp(inputs: RunEventInput[], runId = 'run-hook-test'): RunEvent[] {
  const events: RunEvent[] = [];
  let tick = 0;
  const emitter = createRunEmitter(runId, (event) => events.push(event), {
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
  for (const input of inputs) emitter.emit(input);
  return events;
}

const STEPS: RunEventInput[] = [
  { type: 'step_started', stepId: 'source', label: 'Fetching demo example', kind: 'tool' },
  { type: 'step_started', stepId: 'step-1', label: 'Step 1', kind: 'review' },
  { type: 'tool_call', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', input: {} },
  { type: 'tool_result', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', ok: true, summary: '1 changed file' },
];

const DONE: RunEventInput = {
  type: 'done',
  summary: 'Simulated review: no issues found.',
  overallScore: 9,
  findingCount: 0,
  usage: { inputTokens: 100, outputTokens: 20 },
  provider: 'mock',
  model: 'mock-reviewer',
  simulated: true,
  durationMs: 40,
  stopReason: 'finished',
  steps: 1,
};

const RUN_ERROR: RunEventInput = {
  type: 'error',
  code: 'provider_error',
  message: 'The model provider failed.',
  retryable: true,
};

const LIVE_EVENTS = stamp([...STEPS, DONE]);

const saved = (overrides: Partial<SavedFrame> = {}): SavedFrame => ({
  id: SHARE_ID,
  expiresAt: '2026-01-31T00:00:00.000Z',
  durable: true,
  inHistory: false,
  ...overrides,
});
/** A whole live run that the server has saved. */
const savedFrames = (frame = saved()) => [...LIVE_EVENTS.map(encodeSseEvent), encodeSseFrame('saved', frame)];

function recordingOf(events: RunEvent[], id = 'demo-sql-injection'): RunRecording {
  return RunRecordingSchema.parse({
    v: 1,
    id,
    createdAt: events[0].ts,
    expiresAt: null,
    target: null,
    label: 'SQL injection demo',
    provider: 'mock',
    model: 'mock-reviewer',
    simulated: true,
    events,
  });
}

const RECORDING = recordingOf(stamp([...STEPS, DONE], 'run-recorded'));

/** An SSE body that streams `frames` (one chunk each) and closes. */
function sseBody(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
}

/** An SSE body the test feeds by hand: `push` frames, then `close()` or `error()`. */
function controlledSseBody() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    body,
    push: (frame: string) => controller.enqueue(encoder.encode(frame)),
    close: () => controller.close(),
    error: () => controller.error(new TypeError('network error')),
  };
}

function sseResponse(body: ReadableStream<Uint8Array> | string[], headers: Record<string, string> = {}): Response {
  return new Response(Array.isArray(body) ? sseBody(body) : body, {
    status: 200,
    headers: { 'Content-Type': SSE_CONTENT_TYPE, ...headers },
  });
}

function jsonResponse(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function requestBody(call = 0): unknown {
  return JSON.parse(String(fetchMock.mock.calls[call][1]?.body));
}

describe('useReviewRun: live runs', () => {
  it('starts idle with no mode, share id, credits or simulated flag', () => {
    const { result } = renderHook(() => useReviewRun());
    expect(result.current).toMatchObject({
      events: [],
      status: 'idle',
      error: null,
      mode: null,
      shareId: null,
      source: null,
      saved: null,
      credits: null,
      creditsExhausted: false,
      simulated: null,
    });
  });

  it('POSTs { url } for a plain string and streams the run to done', async () => {
    const frames = LIVE_EVENTS.map(encodeSseEvent);
    frames.splice(2, 0, SSE_HEARTBEAT_FRAME);
    fetchMock.mockResolvedValueOnce(sseResponse(frames));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    expect(result.current).toMatchObject({ status: 'running', mode: 'live' });

    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.events).toEqual(LIVE_EVENTS);
    expect(result.current.error).toBeNull();
    expect(result.current.simulated).toBe(true);

    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe(REVIEW_ENDPOINT);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(requestBody()).toEqual({ url: PR_URL, extras: true });
  });

  it('POSTs { url } and { demo } objects without byok unless a key is given', async () => {
    fetchMock.mockImplementation(async () => sseResponse(LIVE_EVENTS.map(encodeSseEvent)));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start({ url: PR_URL }));
    await waitFor(() => expect(result.current.status).toBe('done'));
    act(() => result.current.start({ demo: 'sql-injection' }));
    await waitFor(() => expect(result.current.status).toBe('done'));
    act(() => result.current.start({ demo: 'sql-injection' }, { byok: null }));
    await waitFor(() => expect(result.current.status).toBe('done'));
    act(() => result.current.start({ demo: 'sql-injection' }, { byok: BYOK }));
    await waitFor(() => expect(result.current.status).toBe('done'));

    expect(requestBody(0)).toEqual({ url: PR_URL, extras: true });
    expect(requestBody(1)).toEqual({ demo: 'sql-injection', extras: true });
    expect(requestBody(2)).toEqual({ demo: 'sql-injection', extras: true });
    expect(requestBody(3)).toEqual({ demo: 'sql-injection', byok: BYOK, extras: true });
  });

  it('sends mode only for a multi-agent run', async () => {
    fetchMock.mockImplementation(async () => sseResponse(LIVE_EVENTS.map(encodeSseEvent)));
    const { result } = renderHook(() => useReviewRun());
    const starts: Parameters<typeof result.current.start>[] = [
      [PR_URL, { mode: 'multi-agent' }],
      [{ demo: 'sql-injection' }, { mode: 'multi-agent' }],
      [{ url: PR_URL }, { byok: BYOK, mode: 'multi-agent' }],
      [{ demo: 'sql-injection' }, { mode: 'single-agent' }],
      [{ demo: 'sql-injection' }, { mode: null }],
      [{ demo: 'sql-injection' }, { mode: undefined }],
      [{ demo: 'sql-injection' }, { byok: BYOK, mode: 'single-agent' }],
    ];

    for (const [input, options] of starts) {
      act(() => result.current.start(input, options));
      await waitFor(() => expect(result.current.status).toBe('done'));
      // The run is still a live run; the review mode is not kept in state (nor is the key).
      expect(result.current.mode).toBe('live');
      expect(JSON.stringify(result.current)).not.toContain(BYOK.apiKey);
    }

    expect(requestBody(0)).toEqual({ url: PR_URL, mode: 'multi-agent', extras: true });
    expect(requestBody(1)).toEqual({ demo: 'sql-injection', mode: 'multi-agent', extras: true });
    expect(requestBody(2)).toEqual({ url: PR_URL, byok: BYOK, mode: 'multi-agent', extras: true });
    for (const call of [3, 4, 5]) {
      expect(requestBody(call)).toEqual({ demo: 'sql-injection', extras: true });
      expect(requestBody(call)).not.toHaveProperty('mode');
    }
    expect(requestBody(6)).toEqual({ demo: 'sql-injection', byok: BYOK, extras: true });
    expect(requestBody(6)).not.toHaveProperty('mode');
  });

  it('shows the server message when a review mode is refused', async () => {
    const message = 'Choose a review mode: single-agent or multi-agent.';
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: message }, 400));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start({ demo: 'sql-injection' }, { mode: 'multi-agent' }));

    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe(message);
    expect(result.current.events).toEqual([]);
  });

  it('keeps the personal key out of state, Web Storage, cookies and error messages', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    fetchMock
      .mockResolvedValueOnce(sseResponse(savedFrames()))
      .mockResolvedValueOnce(jsonResponse({ error: 'The API key format is not valid.' }, 400));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL, { byok: BYOK }));
    await waitFor(() => expect(result.current.shareId).toBe(SHARE_ID));
    expect(JSON.stringify(result.current)).not.toContain(BYOK.apiKey);

    act(() => result.current.start({ demo: 'sql-injection' }, { byok: BYOK }));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe('The API key format is not valid.');
    expect(JSON.stringify(result.current)).not.toContain(BYOK.apiKey);

    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain(BYOK.apiKey);
    expect(document.cookie).toBe('');
  });

  it('has the share link once the server says that the run is saved, before the stream ends', async () => {
    const stream = controlledSseBody();
    fetchMock.mockResolvedValueOnce(sseResponse(stream.body, { [SHARE_ID_HEADER]: SHARE_ID }));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start({ demo: 'sql-injection' }));
    for (const event of LIVE_EVENTS) stream.push(encodeSseEvent(event));
    await waitFor(() => expect(result.current.status).toBe('done'));
    // The header came before the run: a promise, no more.
    expect(result.current).toMatchObject({ shareId: null, saved: null });

    await act(async () => stream.push(encodeSseFrame('saved', saved())));
    await waitFor(() => expect(result.current.shareId).toBe(SHARE_ID));
    expect(result.current.saved).toEqual(saved());

    await act(async () => stream.close());
    expect(result.current).toMatchObject({ mode: 'live', status: 'done', shareId: SHARE_ID, saved: saved() });
  });

  it('knows that a run was not saved when the stream ends without the word', async () => {
    fetchMock.mockResolvedValueOnce(sseResponse(LIVE_EVENTS.map(encodeSseEvent), { [SHARE_ID_HEADER]: SHARE_ID }));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.saved).toBe('not_saved'));
    expect(result.current).toMatchObject({ status: 'done', error: null, shareId: null });

    // The next run starts without what was known of this one.
    fetchMock.mockResolvedValueOnce(sseResponse(controlledSseBody().body));
    act(() => result.current.start(PR_URL));
    expect(result.current.saved).toBeNull();
  });

  it('does not know it when the connection drops after the terminal event, but keeps the result', async () => {
    const stream = controlledSseBody();
    fetchMock.mockResolvedValueOnce(sseResponse(stream.body, { [SHARE_ID_HEADER]: SHARE_ID }));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    for (const event of LIVE_EVENTS) stream.push(encodeSseEvent(event));
    await waitFor(() => expect(result.current.status).toBe('done'));
    await act(async () => stream.error());

    await waitFor(() => expect(result.current.events).toHaveLength(LIVE_EVENTS.length));
    expect(result.current).toMatchObject({ status: 'done', error: null, shareId: null, saved: null });
    // The run has settled: cancel() is a no-op.
    act(() => result.current.cancel());
    expect(result.current.status).toBe('done');
  });

  it('has no share link when the stream ends without its terminal event, whatever it said before', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([...stamp(STEPS).map(encodeSseEvent), encodeSseFrame('saved', saved())], { [SHARE_ID_HEADER]: SHARE_ID }),
    );
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe(REVIEW_RUN_MESSAGES.incomplete);
    expect(result.current.events).toHaveLength(STEPS.length);
    expect(result.current).toMatchObject({ shareId: null, saved: null });
  });

  it('has the share link of a run that ended with an error event', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([...stamp([...STEPS, RUN_ERROR]).map(encodeSseEvent), encodeSseFrame('saved', saved())]),
    );
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.shareId).toBe(SHARE_ID));
    expect(result.current).toMatchObject({ status: 'error', error: null, simulated: null });
  });

  it('treats a frame it cannot trust as if it were not there', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse([encodeSseFrame('source', { files: 'none' }), ...savedFrames(saved({ id: '../etc' }))]),
    );
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.saved).toBe('not_saved'));
    expect(result.current).toMatchObject({ status: 'done', shareId: null, source: null });
  });

  it('keeps the diff under review from the moment it arrives, for this run only', async () => {
    const stream = controlledSseBody();
    fetchMock.mockResolvedValueOnce(sseResponse(stream.body));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    stream.push(encodeSseEvent(LIVE_EVENTS[0]));
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    expect(result.current.source).toBeNull();
    await act(async () => stream.push(encodeSseFrame('source', reviewedSource())));
    await waitFor(() => expect(result.current.source).toEqual(reviewedSource()));
    // It is no event.
    expect(result.current.events).toHaveLength(1);
    const { source } = result.current;

    for (const event of LIVE_EVENTS.slice(1)) stream.push(encodeSseEvent(event));
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.source).toBe(source);

    fetchMock.mockResolvedValueOnce(sseResponse(controlledSseBody().body));
    act(() => result.current.start({ demo: 'sql-injection' }));
    expect(result.current.source).toBeNull();
  });

  it('reads demo credits from the response headers and keeps them for runs without headers', async () => {
    fetchMock
      .mockResolvedValueOnce(
        sseResponse(LIVE_EVENTS.map(encodeSseEvent), { [CREDITS_REMAINING_HEADER]: '2', [CREDITS_LIMIT_HEADER]: '3' }),
      )
      .mockResolvedValueOnce(sseResponse(LIVE_EVENTS.map(encodeSseEvent)));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start({ demo: 'sql-injection' }));
    await waitFor(() => expect(result.current.credits).toEqual({ remaining: 2, limit: 3 }));
    await waitFor(() => expect(result.current.status).toBe('done'));

    // A BYOK run carries no credit headers: the last known credits stay.
    act(() => result.current.start({ demo: 'sql-injection' }, { byok: BYOK }));
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.credits).toEqual({ remaining: 2, limit: 3 });
  });

  it('ignores credit headers that are not counts', async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse(LIVE_EVENTS.map(encodeSseEvent), { [CREDITS_REMAINING_HEADER]: '-1', [CREDITS_LIMIT_HEADER]: '3' }),
    );
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.status).toBe('done'));
    expect(result.current.credits).toBeNull();
  });

  it('flags a 429 credits_exhausted reply with the server message and resets the flag on the next run', async () => {
    const body: CreditsErrorBody = {
      error: 'You have used all 3 free live runs for today. They reset at midnight UTC, or add your own API key.',
      code: 'credits_exhausted',
      scope: 'visitor',
      resetAt: '2026-01-02T00:00:00.000Z',
      byokAccepted: true,
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(body, 429, { [CREDITS_REMAINING_HEADER]: '0', [CREDITS_LIMIT_HEADER]: '3' }))
      .mockResolvedValueOnce(sseResponse(LIVE_EVENTS.map(encodeSseEvent)));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start({ demo: 'sql-injection' }));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current).toMatchObject({
      error: body.error,
      creditsExhausted: true,
      credits: { remaining: 0, limit: 3 },
      events: [],
      shareId: null,
    });

    act(() => result.current.start({ demo: 'sql-injection' }, { byok: BYOK }));
    expect(result.current.creditsExhausted).toBe(false);
    await waitFor(() => expect(result.current.status).toBe('done'));
  });

  it('shows a 429 without the credits code as a plain error', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Too many requests.' }, 429));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current).toMatchObject({ error: 'Too many requests.', creditsExhausted: false });
  });

  it('names the HTTP status when an error reply is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe('The review request failed (HTTP 502). Please try again.');
  });

  it('reports network failures, unexpected responses, malformed streams and lost connections', async () => {
    const lost = controlledSseBody();
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200))
      .mockResolvedValueOnce(sseResponse(['event: done\ndata: {"type":"done"}\n\n']))
      .mockResolvedValueOnce(sseResponse(lost.body));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.error).toBe(REVIEW_RUN_MESSAGES.network));

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.error).toBe(REVIEW_RUN_MESSAGES.unexpectedResponse));

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(result.current.error).toContain(REVIEW_RUN_MESSAGES.malformed));
    expect(result.current.status).toBe('error');

    act(() => result.current.start(PR_URL));
    lost.push(encodeSseEvent(LIVE_EVENTS[0]));
    await waitFor(() => expect(result.current.events).toHaveLength(1));
    await act(async () => lost.error());
    await waitFor(() => expect(result.current.error).toBe(REVIEW_RUN_MESSAGES.connectionLost));
  });

  it('cancels a running review by aborting the request, keeping its events', async () => {
    const stream = controlledSseBody();
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce(async (_input, init) => {
      signal = init?.signal ?? undefined;
      return sseResponse(stream.body);
    });
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    stream.push(encodeSseEvent(LIVE_EVENTS[0]));
    await waitFor(() => expect(result.current.events).toHaveLength(1));

    act(() => result.current.cancel());
    expect(signal?.aborted).toBe(true);
    expect(result.current).toMatchObject({ status: 'idle', error: null, mode: 'live' });
    expect(result.current.events).toHaveLength(1);
  });

  it('drops the updates of a superseded run', async () => {
    let firstSignal: AbortSignal | undefined;
    const first = controlledSseBody();
    fetchMock
      .mockImplementationOnce(async (_input, init) => {
        firstSignal = init?.signal ?? undefined;
        return sseResponse(first.body);
      })
      .mockResolvedValueOnce(sseResponse(savedFrames()));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    act(() => result.current.start({ demo: 'sql-injection' }));
    expect(firstSignal?.aborted).toBe(true);

    await waitFor(() => expect(result.current.shareId).toBe(SHARE_ID));
    expect(result.current.events).toEqual(LIVE_EVENTS);
  });

  it('aborts the request when the component unmounts', async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_input, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    });
    const { result, unmount } = renderHook(() => useReviewRun());

    act(() => result.current.start(PR_URL));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});

describe('useReviewRun: replays', () => {
  it('plays a recording in order at its paced delays, then skipToEnd is a no-op', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replay(RECORDING));
    expect(result.current).toMatchObject({
      events: [],
      status: 'running',
      mode: 'replay',
      shareId: RECORDING.id,
      simulated: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // 300 ms before the first event, then the 1 s gaps between the recorded timestamps.
    act(() => vi.advanceTimersByTime(299));
    expect(result.current.events).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.events).toEqual(RECORDING.events.slice(0, 1));
    act(() => vi.advanceTimersByTime(999));
    expect(result.current.events).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.events).toEqual(RECORDING.events.slice(0, 2));

    act(() => vi.advanceTimersByTime(1000 * (RECORDING.events.length - 2)));
    expect(result.current.events).toEqual(RECORDING.events);
    expect(result.current.status).toBe('done');
    expect(vi.getTimerCount()).toBe(0);

    act(() => result.current.skipToEnd());
    expect(result.current.events).toEqual(RECORDING.events);
  });

  it('plays faster at a higher speed', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replay(RECORDING, { speed: 2 }));
    act(() => vi.advanceTimersByTime(300 + 500));
    expect(result.current.events).toEqual(RECORDING.events.slice(0, 2));
  });

  it('skipToEnd shows the remaining events at once', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replay(RECORDING));
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.events).toHaveLength(1);

    act(() => result.current.skipToEnd());
    expect(result.current.events).toEqual(RECORDING.events);
    expect(result.current.status).toBe('done');
    expect(vi.getTimerCount()).toBe(0);
    // Finished: cancel() leaves it alone.
    act(() => result.current.cancel());
    expect(result.current.status).toBe('done');
  });

  it('ends with error status when the recording ends with an error event', () => {
    vi.useFakeTimers();
    const failed = recordingOf(stamp([...STEPS, RUN_ERROR], 'run-failed'), 'failedRunShareId000000');
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replay(failed));
    act(() => result.current.skipToEnd());
    expect(result.current).toMatchObject({ status: 'error', error: null, shareId: 'failedRunShareId000000' });
  });

  it('cancel stops the timers and keeps the events shown so far', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replay(RECORDING));
    act(() => vi.advanceTimersByTime(300));
    act(() => result.current.cancel());

    expect(vi.getTimerCount()).toBe(0);
    expect(result.current).toMatchObject({ status: 'idle', mode: 'replay' });
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.events).toEqual(RECORDING.events.slice(0, 1));
    act(() => result.current.skipToEnd());
    expect(result.current.events).toHaveLength(1);
  });

  it('clears the replay timers on unmount and when a new run starts', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useReviewRun());

    act(() => result.current.replay(RECORDING));
    act(() => vi.advanceTimersByTime(300));
    act(() => result.current.replay(RECORDING, { speed: 8 }));
    expect(vi.getTimerCount()).toBe(1);
    expect(result.current.events).toEqual([]);

    fetchMock.mockReturnValueOnce(new Promise<Response>(() => undefined));
    act(() => result.current.start(PR_URL));
    expect(vi.getTimerCount()).toBe(0);
    expect(result.current).toMatchObject({ mode: 'live', shareId: null, simulated: null, events: [] });

    act(() => result.current.replay(RECORDING));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps credits and the exhausted flag across replays', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: 'No free runs left.', code: 'credits_exhausted' }, 429, {
        [CREDITS_REMAINING_HEADER]: '0',
        [CREDITS_LIMIT_HEADER]: '3',
      }),
    );
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.start({ demo: 'sql-injection' }));
    await waitFor(() => expect(result.current.creditsExhausted).toBe(true));

    act(() => result.current.replay(RECORDING));
    expect(result.current).toMatchObject({ creditsExhausted: true, credits: { remaining: 0, limit: 3 }, error: null });
  });

  it('replayById loads and validates a recording, then replays it', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(RECORDING, 200));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replayById(RECORDING.id, { speed: 2 }));
    expect(result.current).toMatchObject({ status: 'running', mode: 'replay', shareId: null });
    await waitFor(() => expect(result.current.shareId).toBe(RECORDING.id));

    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe(runEndpoint(RECORDING.id));
    expect(init?.method ?? 'GET').toBe('GET');

    act(() => result.current.skipToEnd());
    expect(result.current.events).toEqual(RECORDING.events);
    expect(result.current).toMatchObject({ status: 'done', simulated: true, error: null });
  });

  it('replayById reports a missing or expired run', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Run not found or expired.' }, 404));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replayById('nope'));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe('This run was not found or has expired.');
    expect(result.current.error).toBe(REVIEW_RUN_MESSAGES.runNotFound);
    expect(result.current.events).toEqual([]);
  });

  it('replayById rejects an invalid recording and reports network failures', async () => {
    const withoutEvents = { ...RECORDING, events: [] };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(withoutEvents, 200))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({ error: 'Something broke.' }, 500));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replayById(RECORDING.id));
    await waitFor(() => expect(result.current.error).toBe(REVIEW_RUN_MESSAGES.invalidRecording));
    expect(result.current.shareId).toBeNull();

    act(() => result.current.replayById(RECORDING.id));
    await waitFor(() => expect(result.current.error).toBe(REVIEW_RUN_MESSAGES.network));

    act(() => result.current.replayById(RECORDING.id));
    await waitFor(() => expect(result.current.error).toBe('Something broke.'));
  });

  it('replayById does not play a recording that arrives after cancel', async () => {
    let resolve!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (resolve = r)));
    const { result } = renderHook(() => useReviewRun());

    act(() => result.current.replayById(RECORDING.id));
    act(() => result.current.cancel());
    await act(async () => resolve(jsonResponse(RECORDING, 200)));

    expect(result.current).toMatchObject({ status: 'idle', shareId: null, events: [] });
    act(() => result.current.skipToEnd());
    expect(result.current.events).toEqual([]);
  });
});
