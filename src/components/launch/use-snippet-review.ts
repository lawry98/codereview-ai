'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { Byok } from '@/core/byok';
import { ANALYZE_ENDPOINT, type CreditsErrorBody } from '@/lib/run-protocol';
import { REVIEW_RUN_MESSAGES } from '@/lib/use-review-run';
import type { AnalyzeResponse, SupportedLanguage } from '@/types';

/**
 * How long a request may be refused before it counts as accepted. The server refuses at once (no free runs left, bad
 * input), while a review takes seconds, so a refusal never opens a workspace only to close it again.
 */
export const REFUSAL_GRACE_MS = 500;

/**
 * - `starting`: sent, and it may still be refused. `running`: accepted.
 * - `error`: refused or failed; there is no partial result. `idle`: nothing sent, or stopped.
 */
export type SnippetStatus = 'idle' | 'starting' | 'running' | 'done' | 'error';

export interface SnippetReviewState {
  status: SnippetStatus;
  analysis: AnalyzeResponse | null;
  error: string | null;
  /** The latest request was refused because no free runs are left. */
  creditsExhausted: boolean;
}

export interface UseSnippetReview extends SnippetReviewState {
  /** Reviews `code`. The visitor's key goes into this one request body and is kept nowhere here. */
  start: (code: string, language: SupportedLanguage, byok: Byok | null) => void;
  /** Aborts the request in progress. No-op when there is none. */
  cancel: () => void;
}

const INITIAL: SnippetReviewState = { status: 'idle', analysis: null, error: null, creditsExhausted: false };
const CREDITS_EXHAUSTED_CODE: CreditsErrorBody['code'] = 'credits_exhausted';

/** One snippet review at a time through `POST ANALYZE_ENDPOINT`: plain JSON, no events. Aborted on unmount. */
export function useSnippetReview(): UseSnippetReview {
  const [state, setState] = useState<SnippetReviewState>(INITIAL);
  const controllerRef = useRef<AbortController | null>(null);

  const start = useCallback((code: string, language: SupportedLanguage, byok: Byok | null) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setState({ ...INITIAL, status: 'starting' });

    const accepted = setTimeout(() => {
      setState((current) => (current.status === 'starting' ? { ...current, status: 'running' } : current));
    }, REFUSAL_GRACE_MS);
    controller.signal.addEventListener('abort', () => clearTimeout(accepted), { once: true });

    void requestReview(code, language, byok, controller.signal).then((result) => {
      clearTimeout(accepted);
      if (controllerRef.current !== controller) return;
      controllerRef.current = null;
      setState({ ...INITIAL, ...result });
    });
  }, []);

  const cancel = useCallback(() => {
    if (controllerRef.current === null) return;
    controllerRef.current.abort();
    controllerRef.current = null;
    setState(INITIAL);
  }, []);

  useEffect(
    () => () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    [],
  );

  return { ...state, start, cancel };
}

type Outcome = Partial<SnippetReviewState> & { status: 'done' | 'error' };

const failed = (error: string, creditsExhausted = false): Outcome => ({ status: 'error', error, creditsExhausted });

/** Never rejects. An aborted request resolves too; the caller has let go of it by then. */
async function requestReview(
  code: string,
  language: SupportedLanguage,
  byok: Byok | null,
  signal: AbortSignal,
): Promise<Outcome> {
  let response: Response;
  try {
    response = await fetch(ANALYZE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        byok ? { code, language, byok: { provider: byok.provider, apiKey: byok.apiKey } } : { code, language },
      ),
      signal,
    });
  } catch {
    return failed(REVIEW_RUN_MESSAGES.network);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return failed(REVIEW_RUN_MESSAGES.unexpectedResponse);
  }
  if (!response.ok) {
    const { error, code: reason } = (data ?? {}) as { error?: unknown; code?: unknown };
    return failed(
      typeof error === 'string' && error.trim() !== '' ? error : 'The code could not be reviewed. Please try again.',
      response.status === 429 && reason === CREDITS_EXHAUSTED_CODE,
    );
  }
  if (!isAnalysis(data)) return failed(REVIEW_RUN_MESSAGES.unexpectedResponse);
  return { status: 'done', analysis: data };
}

/** The server validated the review; this only makes sure the reply is one at all. */
function isAnalysis(data: unknown): data is AnalyzeResponse {
  if (typeof data !== 'object' || data === null) return false;
  const { findings, summary, overallScore } = data as Partial<Record<keyof AnalyzeResponse, unknown>>;
  return Array.isArray(findings) && typeof summary === 'string' && typeof overallScore === 'number';
}
