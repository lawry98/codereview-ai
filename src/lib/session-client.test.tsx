// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SESSION_ENDPOINT, type SessionBody, type Viewer } from './account-protocol';
import {
  type ClientSession,
  getClientSession,
  hasSignInHint,
  loadSession,
  setClientSession,
  useClientSession,
} from './session-client';

const HERE = 'https://review.example.com';
const OCTOCAT = { login: 'octocat', github: 'connected', reviewMode: 'multi-agent' } as const;
const signedIn = (viewer: Viewer | null = OCTOCAT): SessionBody => ({ enabled: true, origin: HERE, viewer });

const fetchMock = vi.fn<typeof fetch>();
const reload = vi.fn();

function answer(...bodies: unknown[]) {
  for (const body of bodies) fetchMock.mockResolvedValueOnce(Response.json(body));
}

/** An answer that comes when the test says so. */
function answerLater() {
  let give: (body: unknown) => void = () => undefined;
  fetchMock.mockReturnValueOnce(new Promise((resolve) => (give = (body) => resolve(Response.json(body)))));
  return (body: unknown) => act(async () => give(body));
}

async function comeBack(persisted: boolean) {
  await act(async () => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  });
}

function Shown() {
  const session = useClientSession();
  return <p>{session.state === 'signed_in' ? `private to ${session.viewer.login}` : session.state}</p>;
}

beforeEach(() => {
  setClientSession({ state: 'unknown' });
  fetchMock.mockReset();
  reload.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { origin: HERE, reload });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('an answer that is no use', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('is asked for again after 2 and 10 seconds, and then no more', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
    await loadSession({ force: true });
    await wait(1_900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await wait(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await wait(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await wait(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getClientSession()).toEqual({ state: 'unknown', failed: true });
    // Somebody presses "Try again": all from the start.
    await loadSession({ force: true });
    await wait(2_100);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('waits anew after a press, instead of asking twice', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
    await loadSession({ force: true });
    await wait(1_000);
    await loadSession({ force: true });
    await wait(1_500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await wait(600);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('brings the person back when the next one is good', async () => {
    render(<Shown />);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    answer(signedIn());
    await act(() => loadSession({ force: true }));
    expect(screen.getByText('unknown')).toBeInTheDocument();
    await wait(2_000);
    expect(screen.getByText('private to octocat')).toBeInTheDocument();
    await wait(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is forgotten when something else has said who is there', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
    await loadSession({ force: true });
    setClientSession({ state: 'signed_out' });
    await wait(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getClientSession()).toEqual({ state: 'signed_out' });
  });
});

describe('loadSession', () => {
  it.each<[string, unknown, ClientSession]>([
    ['nobody', signedIn(null), { state: 'signed_out' }],
    ['somebody', signedIn(), { state: 'signed_in', viewer: OCTOCAT }],
    ['no accounts', { enabled: false }, { state: 'off' }],
    [
      'accounts at another address',
      { enabled: true, origin: 'https://other.example.com', viewer: null },
      { state: 'off', signInAt: 'https://other.example.com' },
    ],
    [
      'the same host over http',
      { enabled: true, origin: 'http://review.example.com', viewer: null },
      { state: 'off', signInAt: 'http://review.example.com' },
    ],
    ['an address that is no origin', { enabled: true, origin: 'javascript:alert(1)', viewer: null }, { state: 'unknown', failed: true }],
    ['a viewer without a name', { enabled: true, origin: HERE, viewer: {} }, { state: 'unknown', failed: true }],
    ['nothing usable', 'hello', { state: 'unknown', failed: true }],
  ])('understands %s', async (_name, body, session) => {
    answer(body);
    expect(await loadSession()).toEqual(session);
    expect(getClientSession()).toEqual(session);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(SESSION_ENDPOINT, expect.objectContaining({ cache: 'no-store' }));
  });

  it('takes a server without the route for one without accounts', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Not found', { status: 404 }));
    expect(await loadSession()).toEqual({ state: 'off' });
  });

  it.each([
    ['an error of the server', () => Promise.resolve(new Response('', { status: 500 }))],
    ['a page instead of JSON', () => Promise.resolve(new Response('<html>'))],
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('stays unknown after %s, and asks again the next time', async (_name, reply) => {
    fetchMock.mockImplementationOnce(reply);
    expect(await loadSession()).toEqual({ state: 'unknown', failed: true });
    answer(signedIn());
    expect(await loadSession()).toMatchObject({ state: 'signed_in' });
  });

  it('asks once for everybody, and again only when forced', async () => {
    answer(signedIn(), signedIn(null));
    const [first, second] = await Promise.all([loadSession(), loadSession()]);
    expect(first).toBe(second);
    expect(await loadSession()).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await loadSession({ force: true })).toEqual({ state: 'signed_out' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('drops an answer from before the sign-out', async () => {
    const give = answerLater();
    const asked = loadSession();
    setClientSession({ state: 'signed_out' });
    await give(signedIn());
    expect(await asked).toEqual({ state: 'signed_out' });
    expect(getClientSession()).toEqual({ state: 'signed_out' });
  });

  it('keeps the newer of two answers', async () => {
    const giveOld = answerLater();
    const giveNew = answerLater();
    const old = loadSession();
    const newer = loadSession({ force: true });
    await giveNew(signedIn(null));
    await giveOld(signedIn());
    expect(await newer).toEqual({ state: 'signed_out' });
    expect(await old).toEqual({ state: 'signed_out' });
  });
});

describe('useClientSession', () => {
  it('is unknown on the server, whoever is signed in', () => {
    setClientSession({ state: 'signed_in', viewer: OCTOCAT });
    expect(renderToString(<Shown />)).toBe('<p>unknown</p>');
  });

  it('follows every change', async () => {
    render(<Shown />);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    answer(signedIn());
    await act(() => loadSession());
    expect(screen.getByText('private to octocat')).toBeInTheDocument();
    act(() => setClientSession({ state: 'signed_out' }));
    expect(screen.getByText('signed_out')).toBeInTheDocument();
  });
});

describe('a page that comes back with Back', () => {
  it('shows nothing private until the server was asked, and keeps the page for the same person', async () => {
    answer(signedIn());
    render(<Shown />);
    await act(() => loadSession());

    const give = answerLater();
    await comeBack(true);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    await give(signedIn());
    expect(screen.getByText('private to octocat')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ['nobody', null],
    ['somebody else', { ...OCTOCAT, login: 'hubot' }],
  ])('loads again when %s is signed in now', async (_name, viewer) => {
    answer(signedIn());
    render(<Shown />);
    await act(() => loadSession());
    answer({ enabled: true, origin: HERE, viewer });
    await comeBack(true);
    expect(screen.queryByText('private to octocat')).not.toBeInTheDocument();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('stays without anything private while the server cannot be asked', async () => {
    answer(signedIn());
    render(<Shown />);
    await act(() => loadSession());
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await comeBack(true);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it('asks also when the page was left signed out, and does not load again', async () => {
    render(<Shown />);
    act(() => setClientSession({ state: 'signed_out', leaving: true }));
    answer(signedIn(null));
    await comeBack(true);
    expect(getClientSession()).toEqual({ state: 'signed_out' });
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not ask after a normal load, nor on a server without accounts', async () => {
    render(<Shown />);
    await comeBack(false);
    act(() => setClientSession({ state: 'off' }));
    await comeBack(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('hasSignInHint', () => {
  afterEach(() => {
    document.cookie = 'cr_signed_in=; Max-Age=0';
  });

  it('sees the cookie of an earlier sign-in, and no other', () => {
    expect(hasSignInHint()).toBe(false);
    document.cookie = 'not_cr_signed_in=1';
    expect(hasSignInHint()).toBe(false);
    document.cookie = 'cr_signed_in=1';
    expect(hasSignInHint()).toBe(true);
  });
});
