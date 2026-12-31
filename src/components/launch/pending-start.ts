import type { ReviewMode } from '@/core/events';
import type { CreditsStatusBody } from '@/lib/run-protocol';

/**
 * A review that somebody asked for on another page, on its way to the start page. It begins there as if its address had
 * been entered, so a refusal and the form for an own key are where they always are.
 *
 * It lives in this module and never in an address: a link must not start a review, or it could spend somebody's free
 * runs.
 */
export interface PendingStart {
  /** `https://github.com/<owner>/<repo>/pull/<number>` */
  url: string;
  mode: ReviewMode;
  /** The free runs left, if the other page knows them. The start page can then ask for a key at once. */
  credits?: CreditsStatusBody | null;
}

/** Longer than the page needs to open. Whoever went elsewhere instead gets no review much later. */
const MAX_AGE_MS = 30_000;

let pending: { start: PendingStart; at: number } | null = null;
/** Tells the start page, while it is there. */
let startPage: (() => void) | null = null;

/**
 * Starts a review on the start page. `push` is the router's: it opens the start page unless that is there already, as it
 * also is while one of its reviews has the address of its own page.
 */
export function requestStart(start: PendingStart, push: (href: string) => void): void {
  pending = { start, at: Date.now() };
  if (startPage !== null) startPage();
  else push('/');
}

/** What is waiting, without taking it: for the first render of the start page. */
export function peekPendingStart(): PendingStart | null {
  return pending !== null && Date.now() - pending.at < MAX_AGE_MS ? pending.start : null;
}

/** Hands it over. The next call gets null, so nothing starts twice. */
export function takePendingStart(): PendingStart | null {
  const start = peekPendingStart();
  pending = null;
  return start;
}

/** For the start page: calls `listener` when a review is asked for while the page is there. Returns how to stop. */
export function watchPendingStart(listener: () => void): () => void {
  startPage = listener;
  return () => {
    if (startPage === listener) startPage = null;
  };
}
