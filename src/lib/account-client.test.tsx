// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { accountRequest, endSession, signOut, signOutEverywhere } from './account-client';
import { ACCOUNT_ERRORS, type AccountErrorCode, HISTORY_ENDPOINT, SETTINGS_ENDPOINT, SIGN_OUT_ENDPOINT } from './account-protocol';
import { getClientSession, setClientSession, useClientSession } from './session-client';

const VIEWER = { login: 'octocat', github: 'connected', reviewMode: 'single-agent' } as const;
const fetchMock = vi.fn<typeof fetch>();
const assign = vi.fn();

const refuse = (code: AccountErrorCode, init: { headers?: HeadersInit; extra?: object; error?: string } = {}) =>
  fetchMock.mockResolvedValueOnce(
    Response.json(
      { error: init.error ?? ACCOUNT_ERRORS[code].message, code, ...init.extra },
      { status: ACCOUNT_ERRORS[code].status, headers: init.headers },
    ),
  );

/** Something private, and what is on the page when the browser leaves it. */
function PrivatePart() {
  const session = useClientSession();
  return session.state === 'signed_in' ? <p>a private note</p> : null;
}

beforeEach(() => {
  setClientSession({ state: 'signed_in', viewer: VIEWER });
  fetchMock.mockReset();
  assign.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { origin: 'https://review.example.com', assign });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('accountRequest', () => {
  it('gives the body', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ items: [] }));
    expect(await accountRequest(HISTORY_ENDPOINT)).toEqual({ ok: true, body: { items: [] } });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(HISTORY_ENDPOINT, {
      method: 'GET',
      signal: undefined,
      cache: 'no-store',
    });
  });

  it('sends JSON, and takes an empty answer', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const json = { confirm: 'delete-history' };
    expect(await accountRequest(HISTORY_ENDPOINT, { method: 'DELETE', json })).toEqual({ ok: true, body: undefined });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(json),
    });
  });

  it('says what the server says, with the whole answer', async () => {
    refuse('moved', { extra: { movedTo: 'acme/new-name' } });
    expect(await accountRequest('/x')).toEqual({
      ok: false,
      code: 'moved',
      message: ACCOUNT_ERRORS.moved.message,
      retryAt: null,
      body: { error: ACCOUNT_ERRORS.moved.message, code: 'moved', movedTo: 'acme/new-name' },
    });
    refuse('invalid', { error: 'A comment can have at most 2,000 characters.' });
    expect(await accountRequest('/x')).toMatchObject({ message: 'A comment can have at most 2,000 characters.' });
  });

  it.each([
    ['1', '1 minute'],
    ['60', '1 minute'],
    ['61', '2 minutes'],
    ['231', '4 minutes'],
  ])('says how long to wait: Retry-After %s is %s', async (seconds, text) => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    refuse('rate_limited', { headers: { 'Retry-After': seconds } });
    expect(await accountRequest('/x')).toMatchObject({
      code: 'rate_limited',
      message: `Too many requests. Try again in ${text}.`,
      retryAt: 1_000_000 + Number(seconds) * 1000,
    });
  });

  it.each([null, 'Wed, 21 Oct 2026 07:28:00 GMT', '-5', '0'])('names no time after Retry-After %j', async (value) => {
    refuse('rate_limited', { headers: value === null ? {} : { 'Retry-After': value } });
    expect(await accountRequest('/x')).toMatchObject({ message: ACCOUNT_ERRORS.rate_limited.message, retryAt: null });
  });

  it.each([
    [502, '<html>Bad gateway</html>', 'unavailable'],
    [500, '{"error":"Stack trace","code":"boom"}', 'unavailable'],
    [500, '{"error":"x","code":"__proto__"}', 'unavailable'],
    [404, 'null', 'unavailable'],
    [429, 'slow down', 'rate_limited'],
  ] as const)('has words of its own for a foreign answer (%i %j)', async (status, body, code) => {
    fetchMock.mockResolvedValueOnce(new Response(body, { status }));
    expect(await accountRequest('/x')).toMatchObject({ ok: false, code, message: ACCOUNT_ERRORS[code].message });
  });

  it('calls no answer, an unreadable one and an aborted request "network"', async () => {
    const lost = { ok: false, code: 'network', message: 'The connection was lost. Try again.', retryAt: null, body: null };
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await accountRequest('/x')).toEqual(lost);
    fetchMock.mockResolvedValueOnce(new Response('<html>'));
    expect(await accountRequest('/x')).toEqual(lost);
    fetchMock.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
    expect(await accountRequest('/x', { signal: AbortSignal.abort() })).toEqual(lost);
  });

  it('takes everything private off the page when the sign-in has ended, but not when only GitHub wants a new one', async () => {
    refuse('github_reauth');
    await accountRequest('/x');
    expect(getClientSession()).toMatchObject({ state: 'signed_in' });
    refuse('signed_out');
    await accountRequest(SETTINGS_ENDPOINT);
    expect(getClientSession()).toEqual({ state: 'signed_out' });
  });
});

describe('signing out', () => {
  it('clears the page first and opens the start page then', async () => {
    render(<PrivatePart />);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    assign.mockImplementation(() => {
      // The browser keeps the page for Back as it is now.
      expect(screen.queryByText('a private note')).not.toBeInTheDocument();
    });

    await act(() => signOut());

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      SIGN_OUT_ENDPOINT,
      expect.objectContaining({ method: 'POST', body: '{}' }),
    );
    expect(assign).toHaveBeenCalledOnce();
    expect(String(assign.mock.calls[0][0])).toBe('https://review.example.com/');
    expect(getClientSession()).toEqual({ state: 'signed_out', leaving: true });
  });

  it('changes nothing when the server did not do it', async () => {
    render(<PrivatePart />);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await signOut()).toMatchObject({ ok: false, code: 'network' });
    expect(screen.getByText('a private note')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('leaves as well when the sign-in was over already', async () => {
    refuse('signed_out');
    expect(await signOut()).toEqual({ ok: true, body: undefined });
    expect(assign).toHaveBeenCalledOnce();
  });

  it('everywhere: leaves once GitHub has confirmed it', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ githubRevoked: true }));
    expect(await signOutEverywhere()).toEqual({ ok: true, body: { githubRevoked: true } });
    expect(fetchMock.mock.calls[0][1]?.body).toBe('{"everywhere":true}');
    expect(assign).toHaveBeenCalledOnce();
  });

  it('everywhere: stays, without anything private, when GitHub has not', async () => {
    render(<PrivatePart />);
    fetchMock.mockResolvedValueOnce(Response.json({ githubRevoked: false }));
    await act(() => signOutEverywhere());
    expect(screen.queryByText('a private note')).not.toBeInTheDocument();
    expect(getClientSession()).toEqual({ state: 'signed_out' });
    expect(assign).not.toHaveBeenCalled();
  });

  it('works for a tab that draws nothing', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    await endSession({ githubRevoked: true });
    expect(assign).toHaveBeenCalledOnce();
  });
});
