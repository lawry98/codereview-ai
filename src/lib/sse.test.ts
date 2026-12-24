import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRunEmitter, type RunEvent } from '@/core/events';

import {
  encodeSseEvent,
  readRunEventStream,
  SSE_CONTENT_TYPE,
  SSE_HEARTBEAT_FRAME,
  SseProtocolError,
  sseResponse,
  type SseSend,
} from './sse';

const RUN_ID = 'run-sse-test';
const FIXED_NOW = () => new Date('2026-01-02T03:04:05.000Z');

/** A small but representative run: steps, a tool call with multi-byte text, a finding and `done`. */
function sampleEvents(): RunEvent[] {
  const events: RunEvent[] = [];
  const emitter = createRunEmitter(RUN_ID, (event) => events.push(event), { now: FIXED_NOW });
  emitter.emit({ type: 'step_started', stepId: 'source', label: 'Fetching lawry98/codereview-ai#1', kind: 'tool' });
  emitter.emit({ type: 'step_started', stepId: 'step-1', label: 'Reviewing', kind: 'review' });
  emitter.emit({
    type: 'tool_call',
    stepId: 'step-1',
    callId: 'call-1',
    name: 'search_code',
    input: { query: 'naïve "quotes" \\ back\nslash 🚀 日本語\r\n' },
  });
  emitter.emit({
    type: 'tool_result',
    stepId: 'step-1',
    callId: 'call-1',
    name: 'search_code',
    ok: true,
    summary: '3 matches in 2 files: data: event: id: : not fields',
  });
  emitter.emit({
    type: 'finding',
    finding: {
      id: 'f1',
      category: 'bug',
      severity: 'critical',
      file: 'src/app.ts',
      line: 12,
      endLine: null,
      issue: 'Off-by-one 🐛 in the loop bound',
      suggestion: 'Use `<` instead of `<=`.',
      fixedCode: 'for (let i = 0; i < n; i++) {}\n',
    },
  });
  emitter.emit({
    type: 'done',
    summary: 'Simulated review: one issue.',
    overallScore: 7,
    findingCount: 1,
    usage: { inputTokens: 120, outputTokens: 30 },
    provider: 'mock',
    model: 'mock-model',
    simulated: true,
    durationMs: 12,
    stopReason: 'finished',
    steps: 1,
  });
  return events;
}

/** Deterministic PRNG (mulberry32) so "random" chunking is reproducible. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Splits `bytes` into chunks of 1..maxChunk bytes (cutting through multi-byte characters and CRLF pairs). */
function randomChunks(bytes: Uint8Array, seed: number, maxChunk = 17): Uint8Array[] {
  const random = prng(seed);
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; ) {
    const size = 1 + Math.floor(random() * maxChunk);
    chunks.push(bytes.slice(offset, offset + size));
    offset += size;
  }
  return chunks;
}

function streamOf(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
  });
}

function textStream(text: string): ReadableStream<Uint8Array> {
  return streamOf([new TextEncoder().encode(text)]);
}

async function collect(body: ReadableStream<Uint8Array>): Promise<RunEvent[]> {
  const events: RunEvent[] = [];
  await readRunEventStream(body, (event) => events.push(event));
  return events;
}

/** Reads a whole body as text. */
async function readText(response: Response): Promise<string> {
  return new Response(response.body).text();
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('encodeSseEvent', () => {
  it('writes one id/event/data frame with single-line JSON', () => {
    const event = sampleEvents()[2];
    const frame = encodeSseEvent(event);
    expect(frame).toBe(`id: 2\nevent: tool_call\ndata: ${JSON.stringify(event)}\n\n`);
    // The multi-line tool input stays on one data line.
    expect(frame.split('\n')).toHaveLength(5);
  });
});

describe('readRunEventStream', () => {
  it('round-trips events split into random chunks, with heartbeats, for LF and CRLF line endings', async () => {
    const events = sampleEvents();
    const lf = [SSE_HEARTBEAT_FRAME, ...events.flatMap((event) => [encodeSseEvent(event), SSE_HEARTBEAT_FRAME])].join(
      ''
    );
    const crlf = lf.replace(/\n/g, '\r\n');
    const cr = lf.replace(/\n/g, '\r');

    for (const wire of [lf, crlf, cr]) {
      const bytes = new TextEncoder().encode(wire);
      for (const seed of [1, 2, 3, 42, 1234]) {
        expect(await collect(streamOf(randomChunks(bytes, seed)))).toEqual(events);
      }
      // One byte at a time, too.
      expect(await collect(streamOf(randomChunks(bytes, 7, 1)))).toEqual(events);
    }
  });

  it('joins multi-line data, accepts fields without a space and skips id, retry and unknown fields', async () => {
    const [event] = sampleEvents();
    const json = JSON.stringify(event, null, 2);
    const wire = `retry: 1000\nfoo: bar\nid:0\nevent:step_started\n${json
      .split('\n')
      .map((line) => `data:${line}`)
      .join('\n')}\n\n`;
    expect(await collect(textStream(wire))).toEqual([event]);
  });

  it('discards an unterminated frame at the end of the stream', async () => {
    const [first, second] = sampleEvents();
    const wire = encodeSseEvent(first) + encodeSseEvent(second).replace(/\n\n$/, '\n');
    expect(await collect(textStream(wire))).toEqual([first]);
  });

  it('rejects a frame whose data is not JSON, after delivering the frames before it', async () => {
    const [first] = sampleEvents();
    const received: RunEvent[] = [];
    const wire = `${encodeSseEvent(first)}event: step_started\ndata: {not json\n\n`;
    await expect(readRunEventStream(textStream(wire), (event) => received.push(event))).rejects.toBeInstanceOf(
      SseProtocolError
    );
    expect(received).toEqual([first]);
  });

  it('rejects JSON that is not a valid run event', async () => {
    const [first] = sampleEvents();
    const invalid = { ...first, seq: -1 };
    await expect(collect(textStream(`data: ${JSON.stringify(invalid)}\n\n`))).rejects.toThrow(
      'Received an invalid run event.'
    );
    await expect(collect(textStream('data: {"type":"hacked"}\n\n'))).rejects.toBeInstanceOf(SseProtocolError);
  });

  it('rejects a frame whose event name does not match the event type', async () => {
    const [first] = sampleEvents();
    const wire = encodeSseEvent(first).replace('event: step_started', 'event: done');
    await expect(collect(textStream(wire))).rejects.toThrow(/carries a "step_started" event/);
  });

  it('rejects an oversized frame instead of buffering it', async () => {
    const wire = `data: ${'x'.repeat(1_000_001)}`;
    await expect(collect(textStream(wire))).rejects.toThrow('oversized');
  });

  it('rejects with the abort reason and cancels the body when the signal aborts', async () => {
    const [first] = sampleEvents();
    const cancelled = deferred<unknown>();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(encodeSseEvent(first)));
      },
      cancel(reason) {
        cancelled.resolve(reason);
      },
    });
    const controller = new AbortController();
    const reason = new Error('user cancelled');
    const received: RunEvent[] = [];
    const reading = readRunEventStream(body, (event) => {
      received.push(event);
      controller.abort(reason);
    }, { signal: controller.signal });

    await expect(reading).rejects.toBe(reason);
    expect(received).toEqual([first]);
    await cancelled.promise;
  });

  it('propagates errors thrown by onEvent', async () => {
    const boom = new Error('consumer failed');
    await expect(
      readRunEventStream(textStream(encodeSseEvent(sampleEvents()[0])), () => {
        throw boom;
      })
    ).rejects.toBe(boom);
  });
});

describe('sseResponse', () => {
  it('streams the events sent by run and closes when run resolves, with SSE headers', async () => {
    const events = sampleEvents();
    const response = sseResponse(async (send) => {
      for (const event of events) {
        send(event);
        await Promise.resolve();
      }
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(SSE_CONTENT_TYPE);
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(await readText(response)).toBe(events.map(encodeSseEvent).join(''));
  });

  it('merges caller headers, keeping its own stream headers and dropping framing headers', async () => {
    const events = sampleEvents();
    const cookie = 'cr_vid=abc.def; Path=/; HttpOnly; SameSite=Lax';
    const response = sseResponse(
      async (send) => {
        for (const event of events) send(event);
      },
      {
        heartbeatMs: 0,
        headers: [
          ['X-Share-Id', 'share-id-123'],
          ['x-demo-credits-remaining', '2'],
          ['Set-Cookie', cookie],
          ['Content-Type', 'application/json'],
          ['cache-control', 'public, max-age=3600'],
          ['X-Accel-Buffering', 'yes'],
          ['Content-Length', '12'],
          ['Connection', 'close'],
          ['Transfer-Encoding', 'gzip'],
        ],
      }
    );

    expect(response.headers.get('x-share-id')).toBe('share-id-123');
    expect(response.headers.get('x-demo-credits-remaining')).toBe('2');
    expect(response.headers.getSetCookie()).toEqual([cookie]);
    expect(response.headers.get('content-type')).toBe(SSE_CONTENT_TYPE);
    expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(response.headers.get('content-length')).toBeNull();
    expect(response.headers.get('connection')).toBeNull();
    expect(response.headers.get('transfer-encoding')).toBeNull();
    expect(await readText(response)).toBe(events.map(encodeSseEvent).join(''));
  });

  it('throws on invalid caller headers before the run starts', async () => {
    const run = vi.fn(async () => undefined);
    expect(() => sseResponse(run, { headers: { 'bad header': 'x' } })).toThrow(TypeError);
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
  });

  it('sends heartbeat comments while run is pending and clears the interval on close', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const events = sampleEvents();
    const release = deferred();
    const response = sseResponse(
      async (send) => {
        send(events[0]);
        await release.promise;
        send(events[1]);
      },
      { heartbeatMs: 5 }
    );

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes(SSE_HEARTBEAT_FRAME)) {
      const { value, done } = await reader.read();
      if (done) throw new Error('stream ended before a heartbeat');
      text += decoder.decode(value, { stream: true });
    }
    release.resolve();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }

    expect(text.startsWith(encodeSseEvent(events[0]))).toBe(true);
    expect(text).toContain(SSE_HEARTBEAT_FRAME);
    expect(text.endsWith(encodeSseEvent(events[1]))).toBe(true);
    // Heartbeats are comments: the parser sees only the two events.
    expect(await collect(textStream(text))).toEqual(events.slice(0, 2));
    expect(clearSpy).toHaveBeenCalled();
  });

  it('ignores sends after the stream has closed and closes when run rejects', async () => {
    const events = sampleEvents();
    let lateSend: SseSend | undefined;
    const response = sseResponse(async (send) => {
      send(events[0]);
      lateSend = send;
      throw new Error('run failed');
    });

    expect(await collect(response.body!)).toEqual([events[0]]);
    expect(() => lateSend?.(events[1])).not.toThrow();
  });

  it('closes the stream and aborts the run when the caller signal aborts', async () => {
    const events = sampleEvents();
    const caller = new AbortController();
    const runAborted = deferred<unknown>();
    const response = sseResponse(
      async (send, signal) => {
        send(events[0]);
        signal.addEventListener('abort', () => runAborted.resolve(signal.reason), { once: true });
        await new Promise(() => {}); // never settles on its own
      },
      { signal: caller.signal }
    );

    const received: RunEvent[] = [];
    const reading = readRunEventStream(response.body!, (event) => {
      received.push(event);
      caller.abort(new Error('client disconnected'));
    });
    await reading;
    expect(received).toEqual([events[0]]);
    expect(await runAborted.promise).toEqual(new Error('client disconnected'));
  });

  it('aborts the run when the reader cancels the body', async () => {
    const runAborted = deferred();
    const response = sseResponse(async (send, signal) => {
      send(sampleEvents()[0]);
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      runAborted.resolve();
    });

    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await runAborted.promise;
  });

  it('never starts streaming when the caller signal is already aborted', async () => {
    const caller = new AbortController();
    caller.abort();
    const run = vi.fn(async () => {});
    const response = sseResponse(run, { signal: caller.signal });
    expect(await readText(response)).toBe('');
    expect(run).not.toHaveBeenCalled();
  });
});
