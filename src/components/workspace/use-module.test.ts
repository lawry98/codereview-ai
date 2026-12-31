// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useModule } from '@/components/workspace/use-module';

describe('useModule', () => {
  const part = { default: 'a dialog' };

  it('loads once, the first time it is wanted, and keeps what it has', async () => {
    const load = vi.fn(async () => part);
    const { result, rerender } = renderHook(({ wanted }) => useModule(wanted, load, vi.fn()), {
      initialProps: { wanted: false },
    });
    expect(load).not.toHaveBeenCalled();
    await act(async () => rerender({ wanted: true }));
    expect(result.current).toBe(part);
    await act(async () => rerender({ wanted: false }));
    await act(async () => rerender({ wanted: true }));
    expect(result.current).toBe(part);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('says when it does not load, and tries again when it is wanted again', async () => {
    const load = vi.fn(async () => part).mockRejectedValueOnce(new Error('offline'));
    const onFailed = vi.fn();
    const { result, rerender } = renderHook(({ wanted }) => useModule(wanted, load, onFailed), {
      initialProps: { wanted: true },
    });
    await act(async () => {});
    expect(onFailed).toHaveBeenCalledExactlyOnceWith(new Error('offline'));
    expect(result.current).toBeNull();
    await act(async () => rerender({ wanted: false }));
    await act(async () => rerender({ wanted: true }));
    expect(result.current).toBe(part);
  });

  it('says nothing about a failure once nobody waits for it', async () => {
    let fail: (error: Error) => void = () => undefined;
    const load = () => new Promise<typeof part>((_, reject) => (fail = reject));
    const onFailed = vi.fn();
    const { unmount } = renderHook(() => useModule(true, load, onFailed));
    unmount();
    await act(async () => fail(new Error('late')));
    expect(onFailed).not.toHaveBeenCalled();
  });
});
