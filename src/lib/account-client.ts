/**
 * Requests to the account API from the browser. Loaded with the account parts, not with every page.
 */
import {
  ACCOUNT_ERRORS,
  type AccountErrorCode,
  type GithubRevokedBody,
  isAccountErrorCode,
  SIGN_OUT_ENDPOINT,
  type SignOutRequest,
} from '@/lib/account-protocol';
import { pluralise } from '@/lib/format';
import { getClientSession, setClientSession } from '@/lib/session-client';

export interface AccountRequestInit {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Sent as JSON. */
  json?: unknown;
  signal?: AbortSignal;
}

export interface AccountFailure {
  ok: false;
  /** `network`: no answer, or none that can be read. The request may still have done its work. */
  code: AccountErrorCode | 'network';
  /** For people, as it is: "Too many requests. Try again in 4 minutes." */
  message: string;
  /** With `rate_limited`: before this moment, in epoch milliseconds, another try fails too. Null when nobody said. */
  retryAt: number | null;
  /** The answer as it came: `movedTo`, say. */
  body: unknown;
}

export type AccountResult<T> = { ok: true; body: T } | AccountFailure;

const NETWORK_MESSAGE = 'The connection was lost. Try again.';
/** Longer than any wait this server asks for; a proxy in between can say anything. */
const MAX_RETRY_SECONDS = 24 * 60 * 60;

/**
 * One request; `T` is the body the endpoint promises, `undefined` for a 204. Never rejects. An aborted request ends as
 * `network`: look at your own signal first. When the sign-in has ended, the whole page hears of it (`setClientSession`).
 */
export async function accountRequest<T>(path: string, init: AccountRequestInit = {}): Promise<AccountResult<T>> {
  const { method = 'GET', json, signal } = init;
  let status: number;
  let body: unknown;
  let retryAfter: string | null;
  try {
    const response = await fetch(path, {
      method,
      signal,
      cache: 'no-store',
      ...(json === undefined ? null : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) }),
    });
    const text = await response.text();
    if (response.ok) return { ok: true, body: (text === '' ? undefined : JSON.parse(text)) as T };
    status = response.status;
    retryAfter = response.headers.get('retry-after');
    body = parseJson(text);
  } catch {
    return { ok: false, code: 'network', message: NETWORK_MESSAGE, retryAt: null, body: null };
  }

  const { code: named, error } = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  // Something between here and the server can answer too, without one of our codes.
  const code = isAccountErrorCode(named) ? named : status === 429 ? 'rate_limited' : 'unavailable';
  if (code === 'signed_out' && getClientSession().state !== 'signed_out') setClientSession({ state: 'signed_out' });
  const wait = code === 'rate_limited' ? secondsToWait(retryAfter) : null;
  if (wait !== null) {
    const message = `Too many requests. Try again in ${pluralise(Math.ceil(wait / 60), 'minute')}.`;
    return { ok: false, code, message, retryAt: Date.now() + wait * 1000, body };
  }
  const message = code === named && typeof error === 'string' && error !== '' ? error : ACCOUNT_ERRORS[code].message;
  return { ok: false, code, message, retryAt: null, body };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function secondsToWait(retryAfter: string | null): number | null {
  const seconds = Number(retryAfter ?? Number.NaN);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, MAX_RETRY_SECONDS) : null;
}

/**
 * Ends the sign-in of this browser and opens the start page. A failure leaves everything as it was: the person is still
 * signed in.
 */
export async function signOut(): Promise<AccountResult<undefined>> {
  const result = await accountRequest<undefined>(SIGN_OUT_ENDPOINT, { method: 'POST', json: {} });
  // Without a session there is nothing left to end, and the person wanted to be out.
  if (!result.ok && result.code !== 'signed_out') return result;
  await leaveAccount();
  return { ok: true, body: undefined };
}

/**
 * Ends every sign-in of the account and the access of this site on GitHub. When GitHub did not confirm the second part,
 * the page stays, without anything private, and has to say so (`GITHUB_AUTHORIZATIONS_URL`); else the start page opens.
 */
export async function signOutEverywhere(): Promise<AccountResult<GithubRevokedBody>> {
  const json: SignOutRequest = { everywhere: true };
  const result = await accountRequest<GithubRevokedBody>(SIGN_OUT_ENDPOINT, { method: 'POST', json });
  if (result.ok) await endSession(result.body);
  return result;
}

/** What follows once the server has ended the account's sign-ins: also after all its data was deleted. */
export async function endSession({ githubRevoked }: GithubRevokedBody): Promise<void> {
  if (githubRevoked) await leaveAccount();
  else setClientSession({ state: 'signed_out' });
}

/**
 * Takes everything private off the page, and only then opens the start page. The browser keeps the page it leaves for
 * Back, as it is at that moment.
 */
async function leaveAccount(): Promise<void> {
  setClientSession({ state: 'signed_out', leaving: true });
  await nextFrame();
  // A full load, not the router: nothing of the signed-in page may be left in memory.
  window.location.assign(new URL('/', window.location.origin));
}

/** Once what changed is on the screen. A tab in the background draws nothing, so a timer ends the wait too. */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 100);
    requestAnimationFrame(() => setTimeout(resolve));
  });
}
