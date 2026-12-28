// @vitest-environment jsdom
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import CreditsNotice, { useCredits } from '@/components/CreditsNotice';
import { CREDITS_ENDPOINT, type CreditsStatusBody } from '@/lib/run-protocol';

const STATUS: CreditsStatusBody = {
  limit: 3,
  remaining: 2,
  globalLimit: 30,
  globalRemaining: 25,
  resetAt: '2026-12-24T00:00:00.000Z',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('CreditsNotice', () => {
  it('shows how many free live runs are left in a polite live region', () => {
    render(<CreditsNotice credits={{ remaining: 2, limit: 3 }} byokActive={false} exhausted={false} />);
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveTextContent('2 of 3 free live runs left today');
  });

  it('says free runs are not used while a personal key is active, even when exhausted', () => {
    render(<CreditsNotice credits={{ remaining: 0, limit: 3 }} byokActive exhausted />);
    const region = screen.getByRole('status');
    expect(region).toHaveTextContent('Free live runs are not used.');
    expect(region).not.toHaveTextContent(/\d+ of \d+ free live runs/);
  });

  it.each([
    ['the server refused a run', { remaining: 1, limit: 3 }, true],
    ['no visitor credits remain', { remaining: 0, limit: 3 }, false],
    ['the shared daily cap is reached', { remaining: 2, limit: 3, globalRemaining: 0 }, false],
    ['exhausted before any status loaded', null, true],
  ])('points to BYOK and recorded runs when %s', (_label, credits, exhausted) => {
    render(<CreditsNotice credits={credits} byokActive={false} exhausted={exhausted} />);
    const region = screen.getByRole('status');
    expect(region).toHaveTextContent('No free live runs left today. They reset at midnight UTC.');
    expect(region).toHaveTextContent(/your own API key/);
    expect(region).toHaveTextContent(/watch a recorded review/);
    expect(region).not.toHaveTextContent(/\d+ of \d+ free live runs/);
  });

  it('keeps an empty live region mounted until credits are known, then announces them', () => {
    const { rerender } = render(<CreditsNotice credits={null} byokActive={false} exhausted={false} />);
    const region = screen.getByRole('status');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();

    rerender(<CreditsNotice credits={{ remaining: 3, limit: 3 }} byokActive={false} exhausted={false} />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('3 of 3 free live runs left today');
  });
});

describe('useCredits', () => {
  it('reads the status with a no-store GET on mount', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(STATUS));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useCredits());
    expect(result.current.credits).toBeNull();

    await waitFor(() => expect(result.current.credits).toEqual(STATUS));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(CREDITS_ENDPOINT);
    expect(init.method).toBe('GET');
    expect(init.cache).toBe('no-store');
    expect(init.body).toBeUndefined();
  });

  it('refresh() re-reads and updates the status', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(STATUS))
      .mockResolvedValueOnce(jsonResponse({ ...STATUS, remaining: 1 }));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useCredits());
    await waitFor(() => expect(result.current.credits?.remaining).toBe(2));

    await act(() => result.current.refresh());
    expect(result.current.credits?.remaining).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['an error status', async () => jsonResponse({ error: 'Something went wrong.' }, 500)],
    ['a network failure', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a body of the wrong shape', async () => jsonResponse({ remaining: 'lots', limit: 3 })],
    ['invalid JSON', async () => new Response('not json', { status: 200 })],
  ])('stays null after %s', async (_label, reply) => {
    const fetchMock = vi.fn(reply);
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useCredits());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(result.current.credits).toBeNull();
  });

  it('keeps the last known status when a refresh fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(STATUS))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useCredits());
    await waitFor(() => expect(result.current.credits).toEqual(STATUS));

    await act(() => result.current.refresh());
    expect(result.current.credits).toEqual(STATUS);
  });

  it('ignores a stale reply superseded by a newer refresh', async () => {
    let resolveFirst: (response: Response) => void = () => {};
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce(jsonResponse({ ...STATUS, remaining: 0 }));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useCredits());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await act(() => result.current.refresh());
    expect(result.current.credits?.remaining).toBe(0);

    await act(async () => resolveFirst(jsonResponse(STATUS)));
    expect(result.current.credits?.remaining).toBe(0);
  });

  it('aborts the request on unmount', async () => {
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = renderHook(() => useCredits());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});
