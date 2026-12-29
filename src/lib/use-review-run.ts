'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { Byok } from '@/core/byok';
import type { ReviewMode, RunEvent } from '@/core/events';
import type { RunRecording } from '@/core/runs/recording';
import { replayDelays } from '@/core/runs/replay';
import type { ReviewedSource } from '@/core/source/reviewed';
import {
  CREDITS_LIMIT_HEADER,
  CREDITS_REMAINING_HEADER,
  REVIEW_ENDPOINT,
  runEndpoint,
  type CreditsErrorBody,
  type ReviewRequestBody,
  type SavedFrame,
} from '@/lib/run-protocol';

/**
 * One browser hook for every run `RunTimeline` renders:
 *
 * - `start` runs a live agent review of a GitHub URL or a demo example: it POSTs a `ReviewRequestBody` to
 *   `/api/review` and appends each streamed `RunEvent` (validated by `readRunEventStream`) as it arrives. It also asks
 *   for the frames that are not events: the diff under review, and the word that the run is saved.
 * - `replay` / `replayById` play a recorded run (`RunRecording`) back in the browser, paced by core `replayDelays`,
 *   without a provider, a key or credits.
 *
 * `error` is only for failures outside the run's own events: a JSON error reply before streaming (400/413/415/429/500),
 * a network failure, a malformed stream, a stream that ends without its terminal event, or a recording that cannot be
 * loaded. A run that fails on the server ends with an `error` event instead, which the timeline renders; `error` stays
 * `null` then.
 *
 * A personal API key (`byok`) is sent in the body of that one request and kept nowhere else: not in state, refs, Web
 * Storage or cookies. The review mode (`StartReviewOptions.mode`) is sent only for a multi-agent run.
 */

export { REVIEW_ENDPOINT };

/**
 * What checks a stream or a recording holds the schemas of every event. A first view needs none of them, so they are
 * loaded when the page is idle, or else together with the request.
 */
const loadStreamReader = () => import('@/lib/sse');
const loadRecordingSchema = () => import('@/core/runs/recording');

export function preloadRunReader(): void {
  void Promise.all([loadStreamReader(), loadRecordingSchema()]).catch(() => {}); // the run that needs them tries again
}

/** Same states as `RunTimeline`'s `status`. `cancel()` returns a running run to `idle`, keeping its events. */
export type ReviewRunStatus = 'idle' | 'running' | 'done' | 'error';

/** `live`: streamed from `/api/review`; `replay`: a recorded run played back in the browser. */
export type ReviewRunMode = 'live' | 'replay';

/** What `start` reviews: a GitHub PR/repo URL (a plain string means `{ url }`) or a bundled demo example's slug. */
export type ReviewRunInput = string | { url: string } | { demo: string };

export interface StartReviewOptions {
  /** A personal API key for this run only (skips demo credits). Sent in the request body, never kept. */
  byok?: Byok | null;
  /**
   * The review the server runs (not `ReviewRunState.mode`, which says live or replay). `"multi-agent"` adds
   * `mode: "multi-agent"` to the body; anything else (absent, `null`, `"single-agent"`) sends no `mode`, which the
   * server reads as single-agent.
   */
  mode?: ReviewMode | null;
}

export interface ReplayRunOptions {
  /** Playback speed, clamped to 0.5..8 by core replay pacing; defaults to 1. */
  speed?: number;
}

/** Free live runs, from the `X-Demo-Credits-*` headers of the latest live run's response. */
export interface DemoCredits {
  remaining: number;
  limit: number;
}

export interface ReviewRunState {
  events: RunEvent[];
  status: ReviewRunStatus;
  error: string | null;
  /** How the current run is played; `null` before the first run. */
  mode: ReviewRunMode | null;
  /**
   * Id of the run's share page (`sharePath(shareId)`). Live runs: only once the server says that the run is saved.
   * Replays: the recording id.
   */
  shareId: string | null;
  /** Live runs of public GitHub targets: the commit and the diff under review, as soon as they arrive. */
  source: ReviewedSource | null;
  /**
   * What became of a finished live run. Null while that is not known, which is also so when the connection was lost
   * right after the result. `not_saved`: the server ended the stream without saving it.
   */
  saved: SavedFrame | 'not_saved' | null;
  /**
   * Latest known demo credits. Updated whenever a live run's response carries both credit headers (BYOK runs carry
   * none); kept across later runs and replays otherwise.
   */
  credits: DemoCredits | null;
  /** The latest live request was refused because a demo-credit cap was reached (429 `credits_exhausted`). */
  creditsExhausted: boolean;
  /** Whether the run came from the Mock provider: the recording's flag, or the live run's `done` event; else `null`. */
  simulated: boolean | null;
}

export interface UseReviewRun extends ReviewRunState {
  /** Starts a live review, cancelling any run or replay in progress. */
  start: (input: ReviewRunInput, options?: StartReviewOptions) => void;
  /** Plays `recording` back at a realistic pace, cancelling any run or replay in progress. */
  replay: (recording: RunRecording, options?: ReplayRunOptions) => void;
  /** Loads a saved or bundled run (`GET /api/runs/<id>`), validates it and replays it. */
  replayById: (id: string, options?: ReplayRunOptions) => void;
  /** Shows the remaining events of the replay in progress at once. No-op when nothing is being played. */
  skipToEnd: () => void;
  /** Aborts the run in progress (the request, the stream or the replay timers). No-op when nothing is running. */
  cancel: () => void;
}

export const REVIEW_RUN_MESSAGES = {
  network: 'Could not reach the server. Check your connection and try again.',
  connectionLost: 'The connection to the server was lost before the review finished. Please try again.',
  incomplete: 'The review stream ended before the run finished. Please try again.',
  unexpectedResponse: 'The server sent an unexpected response. Please try again.',
  malformed: 'The review stream was malformed',
  runNotFound: 'This run was not found or has expired.',
  invalidRecording: 'The recorded run could not be read. Please try again.',
} as const;

const INITIAL_STATE: ReviewRunState = {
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
};

const CREDITS_EXHAUSTED_CODE: CreditsErrorBody['code'] = 'credits_exhausted';

type StateUpdate = (current: ReviewRunState) => ReviewRunState;

/** Updates of one run (live or replay); each one is dropped once a newer run, `cancel()` or unmount superseded it. */
interface RunHandle {
  signal: AbortSignal;
  isCurrent: () => boolean;
  update: (next: StateUpdate) => void;
  /** Ends the run with `message` as its `error`. */
  fail: (message: string) => void;
  /** Releases the run once it has ended, so `cancel()` becomes a no-op. */
  settle: () => void;
}

export function useReviewRun(): UseReviewRun {
  const [state, setState] = useState<ReviewRunState>(INITIAL_STATE);
  // The controller of the run whose updates are current; updates from any other (superseded, cancelled) run are dropped.
  const controllerRef = useRef<AbortController | null>(null);
  // Flushes the replay in progress (see `skipToEnd`); cleared when that replay ends or is aborted.
  const skipRef = useRef<(() => void) | null>(null);

  /** Aborts the current run (its request, stream or timers) and makes a new one current with `initial` state. */
  const begin = useCallback((initial: StateUpdate): RunHandle => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState(initial);

    const isCurrent = () => controllerRef.current === controller;
    return {
      signal: controller.signal,
      isCurrent,
      update: (next) => {
        if (isCurrent()) setState(next);
      },
      fail: (message) => {
        if (!isCurrent()) return;
        controllerRef.current = null;
        setState((current) => ({ ...current, status: 'error', error: message }));
      },
      settle: () => {
        if (isCurrent()) controllerRef.current = null;
      },
    };
  }, []);

  const cancel = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controllerRef.current = null;
    controller.abort();
    setState((current) => (current.status === 'running' ? { ...current, status: 'idle' } : current));
  }, []);

  const start = useCallback(
    (input: ReviewRunInput, options: StartReviewOptions = {}) => {
      const run = begin((current) => ({
        ...INITIAL_STATE,
        status: 'running',
        mode: 'live',
        credits: current.credits,
      }));
      // Sent right away: the body (and any personal key in it) is built inside `postReview` and never kept here.
      const request = postReview(input, options.byok ?? null, options.mode ?? null, run.signal);
      const reader = loadStreamReader();
      reader.catch(() => {}); // it is awaited after the reply, which may never come
      void streamLiveRun(request, reader, run);
    },
    [begin],
  );

  /** Plays `recording` on `run` with one pending timer at a time, so aborting `run` stops the replay at once. */
  const play = useCallback((recording: RunRecording, speed: number | undefined, run: RunHandle) => {
    const { events } = recording;
    const delays = replayDelays(events, { speed });
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const append = (batch: RunEvent[]) => {
      const last = batch.at(-1);
      if (!last) return;
      run.update((current) => ({ ...current, events: [...current.events, ...batch], status: statusAfter(last) }));
    };
    const finish = () => {
      if (skipRef.current === skip) skipRef.current = null;
      run.settle();
    };
    const tick = () => {
      timer = undefined;
      if (run.signal.aborted) return;
      append([events[index]]);
      index += 1;
      if (index < events.length) timer = setTimeout(tick, delays[index]);
      else finish();
    };
    const skip = () => {
      if (run.signal.aborted || index >= events.length) return;
      clearTimeout(timer);
      timer = undefined;
      append(events.slice(index));
      index = events.length;
      finish();
    };

    run.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        timer = undefined;
        if (skipRef.current === skip) skipRef.current = null;
      },
      { once: true },
    );
    run.update((current) => ({ ...current, shareId: recording.id, simulated: recording.simulated }));
    skipRef.current = skip;
    timer = setTimeout(tick, delays[0]);
  }, []);

  const replay = useCallback(
    (recording: RunRecording, options: ReplayRunOptions = {}) => {
      const run = begin((current) => replayState(current));
      play(recording, options.speed, run);
    },
    [begin, play],
  );

  const replayById = useCallback(
    (id: string, options: ReplayRunOptions = {}) => {
      const run = begin((current) => replayState(current));
      void (async () => {
        const recording = await loadRecording(id, run);
        if (recording && run.isCurrent()) play(recording, options.speed, run);
      })();
    },
    [begin, play],
  );

  const skipToEnd = useCallback(() => {
    skipRef.current?.();
  }, []);

  // Abort the request, stream or replay when the component using the hook unmounts.
  useEffect(
    () => () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    [],
  );

  return { ...state, start, replay, replayById, skipToEnd, cancel };
}

/** A fresh replay that keeps the latest known credits (replays never touch them). */
function replayState(current: ReviewRunState): ReviewRunState {
  return {
    ...INITIAL_STATE,
    status: 'running',
    mode: 'replay',
    credits: current.credits,
    creditsExhausted: current.creditsExhausted,
  };
}

function statusAfter(event: RunEvent): ReviewRunStatus {
  return event.type === 'done' ? 'done' : event.type === 'error' ? 'error' : 'running';
}

/** The request body of a live run: the target, the personal key when given, and `mode` only for a multi-agent run. */
function reviewRequestBody(input: ReviewRunInput, byok: Byok | null, mode: ReviewMode | null): ReviewRequestBody {
  const target = typeof input === 'string' ? { url: input } : 'demo' in input ? { demo: input.demo } : { url: input.url };
  return {
    ...target,
    ...(byok && { byok: { provider: byok.provider, apiKey: byok.apiKey } }),
    ...(mode === 'multi-agent' && { mode }),
    extras: true,
  };
}

/** POSTs the run; an `async` function so a synchronous throw from `fetch` becomes a rejection too. */
async function postReview(
  input: ReviewRunInput,
  byok: Byok | null,
  mode: ReviewMode | null,
  signal: AbortSignal,
): Promise<Response> {
  return fetch(REVIEW_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(reviewRequestBody(input, byok, mode)),
    cache: 'no-store',
    signal,
  });
}

async function streamLiveRun(
  request: Promise<Response>,
  reader: ReturnType<typeof loadStreamReader>,
  run: RunHandle,
): Promise<void> {
  const { signal } = run;
  let response: Response;
  try {
    response = await request;
  } catch {
    if (!signal.aborted) run.fail(REVIEW_RUN_MESSAGES.network);
    return;
  }

  const credits = readCredits(response.headers);
  if (credits) run.update((current) => ({ ...current, credits }));

  if (!response.ok) {
    const reply = await readErrorReply(response, `The review request failed (HTTP ${response.status}). Please try again.`);
    if (signal.aborted) return;
    if (response.status === 429 && reply.code === CREDITS_EXHAUSTED_CODE) {
      run.update((current) => ({ ...current, creditsExhausted: true }));
    }
    run.fail(reply.message);
    return;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!response.body || !contentType.toLowerCase().includes('text/event-stream')) {
    await response.body?.cancel().catch(() => undefined);
    run.fail(REVIEW_RUN_MESSAGES.unexpectedResponse);
    return;
  }

  let sse: Awaited<typeof reader>;
  try {
    sse = await reader;
  } catch {
    await response.body.cancel().catch(() => undefined);
    if (!signal.aborted) run.fail(REVIEW_RUN_MESSAGES.network);
    return;
  }

  // An object, not a `let`, so TypeScript does not narrow it to its initial value across the callback.
  const seen = { terminal: false, saved: false };
  try {
    await sse.readRunEventStream(
      response.body,
      (event) => {
        if (seen.terminal) return; // nothing belongs after the terminal event; ignore it rather than corrupt the run
        if (statusAfter(event) !== 'running') seen.terminal = true;
        run.update((current) => ({
          ...current,
          events: [...current.events, event],
          status: statusAfter(event),
          simulated: event.type === 'done' ? event.simulated : current.simulated,
        }));
      },
      {
        signal,
        onSource: (source) => {
          if (!seen.terminal) run.update((current) => ({ ...current, source }));
        },
        onSaved: (saved) => {
          if (!seen.terminal || seen.saved) return;
          seen.saved = true;
          run.update((current) => ({ ...current, saved, shareId: saved.id }));
        },
      },
    );
  } catch (error) {
    // Cancelled (cancel(), unmount, a newer run): the canceller already set the state.
    if (signal.aborted) return;
    // A run that already reported its result keeps it, whatever happens to the connection afterwards.
    if (seen.terminal) {
      run.settle();
      return;
    }
    run.fail(
      error instanceof sse.SseProtocolError
        ? `${REVIEW_RUN_MESSAGES.malformed}: ${error.message}`
        : REVIEW_RUN_MESSAGES.connectionLost,
    );
    return;
  }

  if (!seen.terminal) {
    run.fail(REVIEW_RUN_MESSAGES.incomplete);
    return;
  }
  // The server says that a run is saved before it ends the stream. The share id in the headers came before the run, so it
  // proves nothing.
  if (!seen.saved) run.update((current) => ({ ...current, saved: 'not_saved' }));
  run.settle();
}

/** GETs and validates a recording; on failure ends `run` with an error and returns `null`. */
async function loadRecording(id: string, run: RunHandle): Promise<RunRecording | null> {
  const { signal } = run;
  let response: Response;
  let schema: Awaited<ReturnType<typeof loadRecordingSchema>>;
  try {
    [response, schema] = await Promise.all([
      fetch(runEndpoint(id), { headers: { Accept: 'application/json' }, cache: 'no-store', signal }),
      loadRecordingSchema(),
    ]);
  } catch {
    if (!signal.aborted) run.fail(REVIEW_RUN_MESSAGES.network);
    return null;
  }

  if (!response.ok) {
    const message =
      response.status === 404
        ? REVIEW_RUN_MESSAGES.runNotFound
        : (await readErrorReply(response, `Could not load the recorded run (HTTP ${response.status}). Please try again.`))
            .message;
    if (!signal.aborted) run.fail(message);
    return null;
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    if (!signal.aborted) run.fail(REVIEW_RUN_MESSAGES.invalidRecording);
    return null;
  }
  const parsed = schema.RunRecordingSchema.safeParse(data);
  if (!parsed.success) {
    run.fail(REVIEW_RUN_MESSAGES.invalidRecording);
    return null;
  }
  return parsed.data;
}

/** Both `X-Demo-Credits-*` headers as non-negative integers, else `null` (BYOK runs and replies without them). */
function readCredits(headers: Headers): DemoCredits | null {
  const remaining = readCount(headers.get(CREDITS_REMAINING_HEADER));
  const limit = readCount(headers.get(CREDITS_LIMIT_HEADER));
  return remaining === null || limit === null ? null : { remaining, limit };
}

function readCount(value: string | null): number | null {
  if (value === null || !/^\d{1,9}$/.test(value.trim())) return null;
  return Number(value.trim());
}

/** The `error` message (and `code`, if any) of a JSON error reply, or `fallback` when it has none. */
async function readErrorReply(response: Response, fallback: string): Promise<{ message: string; code: string | null }> {
  try {
    const data: unknown = await response.json();
    if (data && typeof data === 'object') {
      const { error, code } = data as { error?: unknown; code?: unknown };
      return {
        message: typeof error === 'string' && error.trim() !== '' ? error : fallback,
        code: typeof code === 'string' ? code : null,
      };
    }
  } catch {
    // Not JSON (e.g. an HTML error page from a proxy).
  }
  return { message: fallback, code: null };
}
