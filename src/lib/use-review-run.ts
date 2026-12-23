'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { isTerminalEvent, type RunEvent } from '@/core/events';
import { REVIEW_ENDPOINT } from '@/lib/run-protocol';
import { readRunEventStream, SseProtocolError } from '@/lib/sse';

/**
 * Runs an agent review of a GitHub URL from the browser: POSTs `{ url }` to `/api/review` and appends each streamed
 * `RunEvent` (validated by `readRunEventStream`) as it arrives, for `RunTimeline` to render live.
 *
 * `error` is only for failures outside the run's own events: a JSON error reply before streaming (400/413/429/500), a
 * network failure, a malformed stream, or a stream that ends without its terminal event. A run that fails on the
 * server ends with an `error` event instead, which the timeline renders; `error` stays `null` then.
 */

export { REVIEW_ENDPOINT };

/** Same states as `RunTimeline`'s `status`. `cancel()` returns a running run to `idle`, keeping its events. */
export type ReviewRunStatus = 'idle' | 'running' | 'done' | 'error';

export interface ReviewRunState {
  events: RunEvent[];
  status: ReviewRunStatus;
  error: string | null;
}

export interface UseReviewRun extends ReviewRunState {
  /** Starts a review of `url`, cancelling any run in progress. */
  start: (url: string) => void;
  /** Aborts the run in progress (the request and the stream). No-op when nothing is running. */
  cancel: () => void;
}

export const REVIEW_RUN_MESSAGES = {
  network: 'Could not reach the server. Check your connection and try again.',
  connectionLost: 'The connection to the server was lost before the review finished. Please try again.',
  incomplete: 'The review stream ended before the run finished. Please try again.',
  unexpectedResponse: 'The server sent an unexpected response. Please try again.',
  malformed: 'The review stream was malformed',
} as const;

const INITIAL_STATE: ReviewRunState = { events: [], status: 'idle', error: null };

export function useReviewRun(): UseReviewRun {
  const [state, setState] = useState<ReviewRunState>(INITIAL_STATE);
  // The controller of the run whose updates are current; updates from any other (superseded, cancelled) run are dropped.
  const controllerRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controllerRef.current = null;
    controller.abort();
    setState((current) => (current.status === 'running' ? { ...current, status: 'idle' } : current));
  }, []);

  const start = useCallback((url: string) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ events: [], status: 'running', error: null });

    const isCurrent = () => controllerRef.current === controller;
    const update = (next: (current: ReviewRunState) => ReviewRunState) => {
      if (isCurrent()) setState(next);
    };
    const fail = (message: string) => {
      if (!isCurrent()) return;
      controllerRef.current = null;
      setState((current) => ({ ...current, status: 'error', error: message }));
    };

    void (async () => {
      let response: Response;
      try {
        response = await fetch(REVIEW_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify({ url }),
          cache: 'no-store',
          signal: controller.signal,
        });
      } catch {
        if (!controller.signal.aborted) fail(REVIEW_RUN_MESSAGES.network);
        return;
      }

      if (!response.ok) {
        const message = await readErrorMessage(response);
        if (!controller.signal.aborted) fail(message);
        return;
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (!response.body || !contentType.toLowerCase().includes('text/event-stream')) {
        await response.body?.cancel().catch(() => undefined);
        fail(REVIEW_RUN_MESSAGES.unexpectedResponse);
        return;
      }

      // An object, not a `let`, so TypeScript does not narrow it to its initial value across the callback.
      const seen = { terminal: false };
      try {
        await readRunEventStream(
          response.body,
          (event) => {
            if (seen.terminal) return; // nothing belongs after the terminal event; ignore it rather than corrupt the run
            if (isTerminalEvent(event)) seen.terminal = true;
            const status: ReviewRunStatus = event.type === 'done' ? 'done' : event.type === 'error' ? 'error' : 'running';
            update((current) => ({ ...current, events: [...current.events, event], status }));
          },
          { signal: controller.signal },
        );
      } catch (error) {
        // Cancelled (cancel(), unmount, a newer run): the canceller already set the state.
        if (controller.signal.aborted) return;
        // A run that already reported its result keeps it, whatever happens to the connection afterwards.
        if (seen.terminal) {
          if (isCurrent()) controllerRef.current = null;
          return;
        }
        fail(
          error instanceof SseProtocolError
            ? `${REVIEW_RUN_MESSAGES.malformed}: ${error.message}`
            : REVIEW_RUN_MESSAGES.connectionLost,
        );
        return;
      }

      if (!seen.terminal) {
        fail(REVIEW_RUN_MESSAGES.incomplete);
        return;
      }
      if (isCurrent()) controllerRef.current = null;
    })();
  }, []);

  // Abort the request and stream when the component using the hook unmounts.
  useEffect(
    () => () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    [],
  );

  return { ...state, start, cancel };
}

/** The `error` message of a JSON error reply (`{ error: string }`), or a generic message naming the HTTP status. */
async function readErrorMessage(response: Response): Promise<string> {
  const fallback = `The review request failed (HTTP ${response.status}). Please try again.`;
  try {
    const data: unknown = await response.json();
    if (data && typeof data === 'object' && 'error' in data) {
      const message = (data as { error: unknown }).error;
      if (typeof message === 'string' && message.trim() !== '') return message;
    }
  } catch {
    // Not JSON (e.g. an HTML error page from a proxy).
  }
  return fallback;
}
