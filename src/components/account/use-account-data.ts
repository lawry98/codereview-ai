'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';

import type { AccountPage } from '@/components/account/use-account-page';
import { type AccountFailure, accountRequest, type AccountResult } from '@/lib/account-client';
import { ACCOUNT_ERRORS } from '@/lib/account-protocol';

export interface AccountData<T> {
  view: DataView<T>;
  /** Asks anew, as if for the first time: what was there does not hold any more. */
  reload: () => void;
  /** For what a later answer has changed. */
  update: (change: (body: T) => T) => void;
}

export type DataView<T> =
  | { is: 'loading' }
  /** This request failed, or the one that asks who is signed in: the page looks the same. */
  | { is: 'failed'; failure: Pick<AccountFailure, 'code' | 'message' | 'retryAt'>; retrying: boolean; retry: () => void }
  /** `at`: the moment it arrived, for "2 hours ago". */
  | { is: 'loaded'; body: T; at: number };

interface Answer<T> {
  /** The request it belongs to, and which try of it. */
  key: string;
  tries: number;
  result: { ok: true; body: T; at: number } | AccountFailure;
}

/**
 * The data of an account page; a null path asks for nothing. The first request goes out together with the one that asks who
 * is signed in, but its answer is not shown before that is known. When the sign-in ends, or has to be asked for again, the
 * data is forgotten. `load`: for more than one request.
 */
export function useAccountData<T>(
  page: AccountPage,
  path: string | null,
  load: (path: string, signal: AbortSignal) => Promise<AccountResult<T>> = (asked, signal) =>
    accountRequest<T>(asked, { signal }),
): AccountData<T> {
  const [round, setRound] = useState(0);
  const [tries, setTries] = useState(0);
  const [answer, setAnswer] = useState<Answer<T> | null>(null);

  const signedIn = page.view === 'signed_in';
  const [wasSignedIn, setWasSignedIn] = useState(signedIn);
  if (signedIn !== wasSignedIn) {
    setWasSignedIn(signedIn);
    if (!signedIn) {
      setAnswer(null);
      setRound(round + 1);
    }
  }

  const ask = useEffectEvent(load);
  const wanted = signedIn || page.view === 'loading' ? path : null;
  const key = wanted === null ? null : `${round} ${wanted}`;
  useEffect(() => {
    if (wanted === null || key === null) return;
    const controller = new AbortController();
    void ask(wanted, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setAnswer({ key, tries, result: result.ok ? { ...result, at: Date.now() } : result });
    });
    return () => controller.abort();
  }, [key, wanted, tries]);

  const retry = useCallback(() => setTries((count) => count + 1), []);
  return {
    view: viewOf(page, answer !== null && answer.key === key ? answer : null, tries, retry),
    reload: useCallback(() => setRound((count) => count + 1), []),
    update: useCallback((change) => {
      setAnswer((before) =>
        before?.result.ok ? { ...before, result: { ...before.result, body: change(before.result.body) } } : before,
      );
    }, []),
  };
}

function viewOf<T>(page: AccountPage, answer: Answer<T> | null, tries: number, retry: () => void): DataView<T> {
  if (page.view === 'failed') {
    return { is: 'failed', failure: page.failure, retrying: page.retrying, retry: page.onRetry };
  }
  if (answer === null) return { is: 'loading' };
  if (!answer.result.ok) return { is: 'failed', failure: answer.result, retrying: answer.tries !== tries, retry };
  return page.view === 'signed_in'
    ? { is: 'loaded', body: answer.result.body, at: answer.result.at }
    : { is: 'loading' };
}

type ShownFailure = Extract<DataView<unknown>, { is: 'failed' }>['failure'];

/** For `LoadFailed`: "This did not work" says too little where a whole list is missing. `what`: "Your reviews". */
export function nameFailure(failure: ShownFailure, what: string): ShownFailure {
  if (failure.message !== ACCOUNT_ERRORS.unavailable.message) return failure;
  return { ...failure, message: `${what} could not be loaded. Try again in a moment.` };
}
