// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import HistoryGuard from '@/components/shell/HistoryGuard';
import { reviewPlaceState } from '@/lib/history-place';

const reload = vi.fn();
/** Stands for Next.js, which listens from its start, before anything of the page does. */
const router = vi.fn();

beforeEach(() => {
  // jsdom cannot load a page, and does not let its `reload` be replaced.
  vi.stubGlobal('window', new Proxy(window, {
    get: (target, key) => {
      if (key === 'location') return { pathname: target.location.pathname, reload };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }));
  document.defaultView!.addEventListener('popstate', router);
});
afterEach(() => {
  document.defaultView!.removeEventListener('popstate', router);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

/** A step to an entry, as the browser reports it. */
function stepTo(address: string, state: Record<string, unknown> | null) {
  window.history.replaceState(state, '', address);
  document.defaultView!.dispatchEvent(new PopStateEvent('popstate', { state }));
}

describe('HistoryGuard', () => {
  it('loads a saved review from before a reload anew, and Next.js never hears of the step', () => {
    render(<HistoryGuard />);
    stepTo('/r/abc#f2', { __NA: true, reviewPlace: 'anotherload.1' });
    expect(reload).toHaveBeenCalledOnce();
    expect(router).not.toHaveBeenCalled();
  });

  it.each([
    ['the start page', '/', { __NA: true, reviewPlace: 'anotherload.1' }],
    ['a review of this page load', '/r/abc', { __NA: true, ...reviewPlaceState(1) }],
    ['any other page', '/evals', { __NA: true }],
    ['an address the visitor wrote', '/r/abc#f3', null],
  ])('leaves a step to %s to Next.js', (_what, address, state) => {
    render(<HistoryGuard />);
    stepTo(address, state);
    expect(reload).not.toHaveBeenCalled();
    expect(router).toHaveBeenCalledOnce();
  });

  it('draws nothing, and is gone with the page', () => {
    const { container, unmount } = render(<HistoryGuard />);
    expect(container).toBeEmptyDOMElement();
    unmount();
    stepTo('/r/abc', { reviewPlace: 'anotherload.1' });
    expect(reload).not.toHaveBeenCalled();
  });
});
