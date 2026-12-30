// @vitest-environment jsdom
import { readFileSync } from 'node:fs';

import { act, renderHook } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COPIED_MS, useCopy } from '@/hooks/use-copy';
import { useElapsed } from '@/hooks/use-elapsed';
import { DESKTOP_QUERY, PHONE_QUERY, useMediaQuery } from '@/hooks/use-media-query';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useElapsed', () => {
  it('counts whole seconds from the start, and stops its timer when nothing is running', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { result, rerender, unmount } = renderHook(({ startedAt }) => useElapsed(startedAt), {
      initialProps: { startedAt: 1_000_000 as number | null },
    });
    expect(result.current).toBe(0);
    act(() => vi.advanceTimersByTime(2_500));
    expect(result.current).toBe(2);

    rerender({ startedAt: null });
    expect(result.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    // A new run starts from its own beginning.
    rerender({ startedAt: Date.now() });
    expect(result.current).toBe(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('goes on where it was when its component comes back, with one timer for all', () => {
    vi.useFakeTimers({ now: 5_000 });
    const first = renderHook(() => useElapsed(5_000));
    act(() => vi.advanceTimersByTime(3_000));
    first.unmount();
    vi.advanceTimersByTime(39_000);
    const back = renderHook(() => useElapsed(5_000));
    const other = renderHook(() => useElapsed(5_000));
    expect(back.result.current).toBe(42);
    expect(other.result.current).toBe(42);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('never goes negative, and renders 0 on the server', () => {
    vi.useFakeTimers({ now: 5_000 });
    expect(renderHook(() => useElapsed(9_000)).result.current).toBe(0);
    function Clock() {
      return <i>{useElapsed(1)}</i>;
    }
    expect(renderToString(<Clock />)).toBe('<i>0</i>');
  });
});

describe('useMediaQuery', () => {
  it('follows the query, and unsubscribes', () => {
    let matches = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', () => ({
      get matches() {
        return matches;
      },
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }));
    // The mock hands out a new list each time, so removal must go through the subscribed listener.
    const { result, unmount } = renderHook(() => useMediaQuery(DESKTOP_QUERY));
    expect(result.current).toBe(false);
    act(() => {
      matches = true;
      listeners.forEach((listener) => listener());
    });
    expect(result.current).toBe(true);
    unmount();
    expect(listeners.size).toBe(0);
  });

  it('has the limits of the classes, in rem: they follow the text size that is set in the browser', () => {
    expect([PHONE_QUERY, DESKTOP_QUERY]).toEqual(['not all and (min-width: 48rem)', '(min-width: 64rem)']);
    const styles = readFileSync('src/app/globals.css', 'utf8');
    expect(styles.match(/@media[^{]*width:\s*[\d.]+px/g)).toBeNull();
  });

  it('uses the server value where there is no matchMedia', () => {
    expect(renderHook(() => useMediaQuery(DESKTOP_QUERY, true)).result.current).toBe(true);
  });
});

describe('useCopy', () => {
  it('says copied for a moment, and reports a refusal', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { result, unmount } = renderHook(() => useCopy());
    await act(async () => expect(await result.current.copy('text')).toBe(true));
    expect(writeText).toHaveBeenCalledWith('text');
    expect(result.current.copied).toBe(true);
    act(() => vi.advanceTimersByTime(COPIED_MS));
    expect(result.current.copied).toBe(false);

    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeText.mockRejectedValue(new Error('denied'));
    await act(async () => expect(await result.current.copy('text')).toBe(false));
    expect(result.current.copied).toBe(false);

    writeText.mockResolvedValue(undefined);
    await act(async () => void (await result.current.copy('text')));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
