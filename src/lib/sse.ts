/**
 * Server-Sent Events for run event streams, built on Web Streams only (no Next.js imports), so the same module serves
 * route handlers (`sseResponse`), the browser (`readRunEventStream`) and, in Phase 2, replays of recorded runs.
 *
 * Wire format, one frame per `RunEvent`: `id: <seq>\nevent: <type>\ndata: <json>\n\n`. Heartbeats are SSE comments
 * (`: ping`), which every SSE parser ignores.
 *
 * Between them there can be frames that are not run events (`source` and `saved`, see `run-protocol.ts`), without an
 * `id:` line. A reader that does not know them would fail, so they are sent only to a client that asked for them.
 */
import { z } from 'zod';

import { type RunEvent, RunEventSchema } from '@/core/events';
import { RECORDING_ID_PATTERN } from '@/core/runs/recording';
import { ReviewedSourceSchema } from '@/core/source/reviewed';
import {
  type ExtraFrameHandlers,
  type ExtraFrameName,
  SAVED_FRAME,
  type SavedFrame,
  SOURCE_FRAME,
} from '@/lib/run-protocol';

export const SSE_CONTENT_TYPE = 'text/event-stream; charset=utf-8';

/** Default interval between `: ping` comments, which keep proxies and load balancers from closing an idle stream. */
export const DEFAULT_SSE_HEARTBEAT_MS = 15_000;

export const SSE_HEARTBEAT_FRAME = ': ping\n\n';

/**
 * Upper bound on one frame (or one unterminated line) while parsing. Run events are small (producers truncate tool
 * input, summaries and sandbox output) and a reviewed source is at most about half of this, so a larger frame means a
 * broken or hostile stream, not a real one.
 */
export const MAX_SSE_FRAME_CHARS = 1_000_000;

/** Sends one event to the client. Calls after the stream has closed are ignored. */
export type SseSend = (event: RunEvent) => void;

/**
 * Sends one frame that is not a run event. `data` must already be redacted. Only for clients that asked for these
 * frames; calls after the stream has closed are ignored.
 */
export type SseFrame = (name: ExtraFrameName, data: unknown) => void;

/**
 * The work behind an SSE response. `signal` aborts when the caller's signal does (e.g. `request.signal` on client
 * disconnect) or when the reader cancels the body; pass it on to the run. `run` should handle its own errors: the
 * stream closes when the returned promise settles, either way.
 */
export type SseRun = (send: SseSend, signal: AbortSignal, frame: SseFrame) => Promise<void>;

export interface SseResponseOptions {
  /** Aborting it stops sending, closes the stream and aborts the `signal` given to `run`. */
  signal?: AbortSignal;
  /** Interval between `: ping` comments; `0` disables them. Defaults to `DEFAULT_SSE_HEARTBEAT_MS`. */
  heartbeatMs?: number;
  /**
   * Extra response headers (e.g. a share id, credit counts, `Set-Cookie`). The stream's own `Content-Type`,
   * `Cache-Control` and `X-Accel-Buffering` always win, and framing headers that would break a stream
   * (`Content-Length`, `Transfer-Encoding`, `Connection`) are dropped.
   */
  headers?: HeadersInit;
}

/** Caller headers that describe or terminate the connection: the runtime frames the stream itself. */
const DROPPED_STREAM_HEADERS = ['content-length', 'transfer-encoding', 'connection'] as const;

/** Serialises one event as an SSE frame. JSON never contains a raw line break, so `data` is always one line. */
export function encodeSseEvent(event: RunEvent): string {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** Serialises a frame that is not a run event. */
export function encodeSseFrame(name: ExtraFrameName, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * A streaming `text/event-stream` response fed by `run`. The stream closes when `run` settles (resolved or rejected),
 * when `options.signal` aborts or when the reader cancels it; sends after that are ignored. Heartbeat comments go out
 * every `heartbeatMs` until the stream closes.
 */
export function sseResponse(run: SseRun, options: SseResponseOptions = {}): Response {
  const { signal, heartbeatMs = DEFAULT_SSE_HEARTBEAT_MS, headers: extraHeaders } = options;
  // Built first: invalid caller headers throw here, before the run starts.
  const headers = new Headers(extraHeaders);
  for (const name of DROPPED_STREAM_HEADERS) headers.delete(name);
  headers.set('Content-Type', SSE_CONTENT_TYPE);
  headers.set('Cache-Control', 'no-cache, no-transform');
  // Stops nginx-style reverse proxies from buffering the stream.
  headers.set('X-Accel-Buffering', 'no');
  const encoder = new TextEncoder();
  const runAbort = new AbortController();
  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;

  const abortRun = (reason?: unknown) => {
    if (!runAbort.signal.aborted) runAbort.abort(reason);
  };

  /** Stops heartbeats and further sends; closes the stream unless the reader already cancelled it. */
  const finish = (closeStream: boolean) => {
    if (closed) return;
    closed = true;
    if (heartbeat !== undefined) clearInterval(heartbeat);
    signal?.removeEventListener('abort', onCallerAbort);
    if (closeStream) {
      try {
        controller?.close();
      } catch {
        // Already closed or errored by the runtime: nothing left to flush.
      }
    }
  };

  function onCallerAbort() {
    abortRun(signal?.reason);
    finish(true);
  }

  const write = (chunk: string) => {
    if (closed || !controller) return;
    try {
      controller.enqueue(encoder.encode(chunk));
    } catch {
      // The runtime closed the stream underneath us (client gone): stop the run instead of writing into the void.
      abortRun();
      finish(false);
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      if (signal?.aborted) {
        onCallerAbort();
        return;
      }
      signal?.addEventListener('abort', onCallerAbort, { once: true });
      if (heartbeatMs > 0 && Number.isFinite(heartbeatMs)) {
        heartbeat = setInterval(() => write(SSE_HEARTBEAT_FRAME), heartbeatMs);
      }
      const send: SseSend = (event) => write(encodeSseEvent(event));
      const frame: SseFrame = (name, data) => write(encodeSseFrame(name, data));
      // Started on a microtask so `run` never executes inside the stream constructor, and its errors stay contained.
      void Promise.resolve()
        .then(() => run(send, runAbort.signal, frame))
        .catch(() => undefined)
        .finally(() => finish(true));
    },
    cancel(reason) {
      abortRun(reason);
      finish(false);
    },
  });

  return new Response(stream, { status: 200, headers });
}

/** A stream that does not follow the run event SSE format (malformed frame, invalid event, oversized frame). */
export class SseProtocolError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SseProtocolError';
  }
}

/** The `onSource` and `onSaved` handlers get the frames that are not run events. */
export interface ReadRunEventStreamOptions extends ExtraFrameHandlers {
  /** Aborting it cancels the body and rejects with the signal's reason. */
  signal?: AbortSignal;
}

/**
 * Reads an SSE body of run events, calling `onEvent` for each one in order. Frames may be split across chunks at any
 * byte; lines end with LF, CRLF or CR; comments (heartbeats) and `id`/`retry` fields are skipped. Each frame's `data`
 * must be a `RunEvent` (validated with `RunEventSchema`) whose `type` matches the frame's `event` name, otherwise this
 * rejects with `SseProtocolError`. A `source` or `saved` frame goes to its own handler instead; an invalid one is
 * ignored, because the review is complete without it. Resolves when the stream ends; an unterminated frame at the end is
 * discarded, as the SSE standard requires. Errors thrown by a handler cancel the stream and are rethrown.
 */
export async function readRunEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: RunEvent) => void,
  options: ReadRunEventStreamOptions = {},
): Promise<void> {
  const { signal } = options;
  signal?.throwIfAborted();

  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = createFrameParser(onEvent, options);
  const onAbort = () => {
    reader.cancel(signal?.reason).catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) {
        parser.push(decoder.decode(), true);
        break;
      }
      parser.push(decoder.decode(value, { stream: true }), false);
    }
    completed = true;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

const SavedFrameSchema: z.ZodType<SavedFrame> = z.object({
  id: z.string().regex(RECORDING_ID_PATTERN),
  expiresAt: z.iso.datetime(),
  durable: z.boolean(),
  inHistory: z.boolean(),
});

function isExtraFrame(name: string): name is ExtraFrameName {
  return name === SOURCE_FRAME || name === SAVED_FRAME;
}

/** Hands a valid extra frame to its handler. */
function dispatchExtraFrame(name: ExtraFrameName, payload: string, { onSource, onSaved }: ExtraFrameHandlers): void {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return;
  }
  if (name === SOURCE_FRAME) {
    const source = ReviewedSourceSchema.safeParse(json);
    if (source.success) onSource?.(source.data);
  } else {
    const saved = SavedFrameSchema.safeParse(json);
    if (saved.success) onSaved?.(saved.data);
  }
}

/** Incremental SSE line/frame parser (the subset of the SSE standard that run event streams use). */
function createFrameParser(onEvent: (event: RunEvent) => void, handlers: ExtraFrameHandlers) {
  let buffer = '';
  let eventName = '';
  let data: string[] = [];
  let frameChars = 0;

  const dispatch = () => {
    const payload = data.join('\n');
    const name = eventName;
    const hasData = data.length > 0;
    data = [];
    eventName = '';
    frameChars = 0;
    if (!hasData) return; // a frame without data (e.g. only `id:`) dispatches nothing
    if (isExtraFrame(name)) {
      dispatchExtraFrame(name, payload, handlers);
      return;
    }

    let json: unknown;
    try {
      json = JSON.parse(payload);
    } catch (error) {
      throw new SseProtocolError('Received a malformed run event (data is not JSON).', { cause: error });
    }
    const parsed = RunEventSchema.safeParse(json);
    if (!parsed.success) {
      throw new SseProtocolError('Received an invalid run event.', { cause: parsed.error });
    }
    if (name !== '' && name !== parsed.data.type) {
      throw new SseProtocolError(`Run event frame "${name}" carries a "${parsed.data.type}" event.`);
    }
    onEvent(parsed.data);
  };

  const processLine = (line: string) => {
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return; // comment (heartbeat)

    frameChars += line.length;
    if (frameChars > MAX_SSE_FRAME_CHARS) throw new SseProtocolError('Received an oversized run event frame.');

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'data') data.push(value);
    else if (field === 'event') eventName = value;
    // `id`, `retry` and unknown fields carry nothing a run event consumer needs.
  };

  return {
    push(text: string, final: boolean) {
      buffer += text;
      let start = 0;
      for (;;) {
        const cr = buffer.indexOf('\r', start);
        const lf = buffer.indexOf('\n', start);
        if (cr === -1 && lf === -1) break;
        let end: number;
        let next: number;
        if (cr !== -1 && (lf === -1 || cr < lf)) {
          // A CR at the end of the buffer may be the first half of a CRLF split across chunks: wait for more.
          if (cr === buffer.length - 1 && !final) break;
          end = cr;
          next = buffer[cr + 1] === '\n' ? cr + 2 : cr + 1;
        } else {
          end = lf;
          next = lf + 1;
        }
        processLine(buffer.slice(start, end));
        start = next;
      }
      buffer = buffer.slice(start);
      if (buffer.length > MAX_SSE_FRAME_CHARS) throw new SseProtocolError('Received an oversized run event frame.');
      if (final) {
        // An unterminated frame at the end of the stream is discarded (SSE standard).
        buffer = '';
        data = [];
        eventName = '';
      }
    },
  };
}
