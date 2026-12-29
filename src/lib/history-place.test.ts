import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  claimEntry,
  openAddressOfEntry,
  pushReviewPlace,
  replaceReviewPlace,
  reviewPlace,
  reviewPlaceState,
} from '@/lib/history-place';

/** One entry of the history, and what was done to it. */
function openEntry(address: string, state: unknown = null) {
  const location = Object.assign(new URL(address, 'https://review.test'), { reload: vi.fn() });
  const history = {
    state,
    pushState: vi.fn<(state: unknown, unused: string, url?: string) => void>(),
    replaceState: vi.fn<(state: unknown, unused: string, url?: string) => void>(),
  };
  vi.stubGlobal('window', { location, history });
  return { location, history };
}

beforeEach(() => void openEntry('/'));
afterEach(() => vi.unstubAllGlobals());

describe('the place of an entry', () => {
  it('is read from its state, for this page load only', () => {
    openEntry('/', { __NA: true, ...reviewPlaceState(3) });
    expect(reviewPlace()).toBe(3);
    for (const state of [null, {}, { reviewPlace: 3 }, { reviewPlace: 'anotherload.3' }]) {
      openEntry('/', state);
      expect(reviewPlace()).toBeNull();
    }
  });
});

describe('writing an entry', () => {
  // Next.js skips its own update when it finds its own keys, and would later put the old address back.
  const router = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: {} };

  it('passes only our own key, and an address', () => {
    const { history } = openEntry('/#f2', { ...router, ...reviewPlaceState(1) });
    pushReviewPlace(2, '/r/abc');
    expect(history.pushState).toHaveBeenLastCalledWith(reviewPlaceState(2), '', '/r/abc');
    pushReviewPlace(null, '/');
    expect(history.pushState).toHaveBeenLastCalledWith(null, '', '/');
    replaceReviewPlace(1, '/r/abc');
    expect(history.replaceState).toHaveBeenLastCalledWith(reviewPlaceState(1), '', '/r/abc#f2');
  });

  it('keeps the address when it is given none', () => {
    const { history } = openEntry('/?from=mail#f2', router);
    replaceReviewPlace(null);
    expect(history.replaceState).toHaveBeenLastCalledWith(null, '', '/?from=mail#f2');
  });
});

describe('opening the address of an entry', () => {
  it('goes through the router for an entry of this page load, which keeps what is in memory', () => {
    const replace = vi.fn();
    const { location } = openEntry('/r/abc?speed=2#f2');
    openAddressOfEntry(replace);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/r/abc?speed=2#f2');
    expect(location.reload).not.toHaveBeenCalled();
  });

  it('loads an entry from before a reload anew', () => {
    const replace = vi.fn();
    const { location } = openEntry('/r/abc#f2', { reviewPlace: 'anotherload.1' });
    openAddressOfEntry(replace);
    expect(location.reload).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('claiming an entry', () => {
  it('takes the name of a review that is gone out of the state, and nothing else', () => {
    const { history } = openEntry('/r/abc#f2', { reviewPlace: 'anotherload.1' });
    claimEntry();
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/r/abc#f2');
  });

  it('leaves every other entry alone', () => {
    for (const state of [null, reviewPlaceState(1), { __NA: true }]) {
      const { history } = openEntry('/r/abc', state);
      claimEntry();
      expect(history.replaceState).not.toHaveBeenCalled();
    }
  });
});
