/**
 * Who is signed in, for the browser: one answer that the header and every account part share. It is in the first load of
 * every page, so it stays small and needs no schema library.
 *
 * Nothing private may stay on a page once its sign-in is over. Account parts render only while the state is `signed_in`,
 * so changing the state here takes them off the page.
 */
import { useSyncExternalStore } from 'react';

import { SESSION_ENDPOINT, type SessionBody, SIGNED_IN_COOKIE, type Viewer } from '@/lib/account-protocol';

export type ClientSession =
  /** Not asked yet, or being asked. `failed`: there was no usable answer; asking again may help. */
  | { state: 'unknown'; failed?: true }
  /** No accounts here. `signInAt`: this deployment has them, but at that address. */
  | { state: 'off'; signInAt?: string }
  /** `leaving`: signed out a moment ago, and the page is about to go. */
  | { state: 'signed_out'; leaving?: true }
  | { state: 'signed_in'; viewer: Viewer };

/** One object, so that asking again changes nothing for React. */
const UNKNOWN: ClientSession = { state: 'unknown' };
const TIMEOUT_MS = 15_000;
/** After an answer that was no use. Then it takes a new page, or somebody who presses "Try again". */
const RETRY_DELAYS_MS = [2_000, 10_000];

let session: ClientSession = UNKNOWN;
let request: Promise<ClientSession> | null = null;
let watching = false;
/** Answers in a row that were no use, and the next try. */
let failures = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

/** Sets the state for everything on the page. An answer that is still on its way no longer counts. */
export function setClientSession(next: ClientSession): void {
  request = null;
  clearTimeout(retry);
  session = next;
  listeners.forEach((listener) => listener());
}

/** The state right now, for something that happens; use the hook for what is rendered. */
export function getClientSession(): ClientSession {
  return session;
}

/** `unknown` on the server and in the first render, so the page is the same for everybody until the answer is there. */
export function useClientSession(): ClientSession {
  return useSyncExternalStore(subscribe, getClientSession, () => UNKNOWN);
}

function subscribe(listener: () => void): () => void {
  watchReturn();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Asks once and gives everybody the same answer; `force` asks again. Never rejects. It is up to the caller when: a page
 * that needs the answer asks at once, the header at once with `hasSignInHint()` and else when the browser is idle. When
 * there is no usable answer, it asks twice more by itself.
 */
export function loadSession({ force = false }: { force?: boolean } = {}): Promise<ClientSession> {
  watchReturn();
  if (force) failures = 0;
  else {
    if (request !== null) return request;
    if (session.state !== 'unknown') return Promise.resolve(session);
  }
  const current: Promise<ClientSession> = ask().then((next) => {
    // Somebody asked again or signed out meanwhile: this answer is old.
    if (request !== current) return request ?? session;
    setClientSession(next);
    if (next.state !== 'unknown') failures = 0;
    else if (failures < RETRY_DELAYS_MS.length) retry = setTimeout(() => void loadSession(), RETRY_DELAYS_MS[failures++]);
    return next;
  });
  request = current;
  return current;
}

/** Was there a sign-in in this browser? Not proof of one, only a reason to ask at once. */
export function hasSignInHint(): boolean {
  return document.cookie.split(';').some((cookie) => cookie.trim() === `${SIGNED_IN_COOKIE}=1`);
}

async function ask(): Promise<ClientSession> {
  try {
    const response = await fetch(SESSION_ENDPOINT, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 404) return { state: 'off' };
    const body = response.ok ? readSessionBody(await response.json()) : null;
    if (body === null) return { state: 'unknown', failed: true };
    if (!body.enabled) return { state: 'off' };
    // A preview deployment, say. Its sign-in would end on another host, so it offers none.
    if (body.origin !== window.location.origin) return { state: 'off', signInAt: body.origin };
    return body.viewer === null ? { state: 'signed_out' } : { state: 'signed_in', viewer: body.viewer };
  } catch {
    return { state: 'unknown', failed: true };
  }
}

function readSessionBody(value: unknown): SessionBody | null {
  if (!isObject(value)) return null;
  if (value.enabled === false) return { enabled: false };
  const { enabled, origin, viewer } = value;
  if (enabled !== true || typeof origin !== 'string' || !/^https?:\/\/[^/]+$/.test(origin)) return null;
  if (viewer === null) return { enabled, origin, viewer };
  if (!isObject(viewer) || typeof viewer.login !== 'string') return null;
  return {
    enabled,
    origin,
    viewer: {
      login: viewer.login,
      github: viewer.github === 'connected' ? 'connected' : 'expired',
      reviewMode: viewer.reviewMode === 'multi-agent' ? 'multi-agent' : 'single-agent',
    },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Back can bring a page out of the browser's memory exactly as it was left, with everything private on it, although the
 * sign-in has ended since. So it is taken off at once and the server is asked. When somebody else is signed in now, or
 * nobody, the page loads again.
 */
function watchReturn(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted || (session.state === 'off' && session.signInAt === undefined)) return;
    const before = session;
    setClientSession(UNKNOWN);
    void loadSession({ force: true }).then((after) => {
      if (before.state !== 'signed_in' || after.state === 'unknown') return;
      if (after.state !== 'signed_in' || after.viewer.login !== before.viewer.login) window.location.reload();
    });
  });
}
