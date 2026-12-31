import { isShareId } from '@/core/runs/share-id';
import { reviewPlace, reviewPlaceState } from '@/lib/history-place';

/**
 * A mark in the address of a review for the way back from signing in, so that its page can say what the new sign-in does
 * not change: a review from before it stays without notes. No other sign is left of that way, because the server lets no
 * page know which address somebody came from. The mark goes as soon as it is read.
 */
const MARK = 'signed-in';

/** `returnTo` with the mark when it leads to a review, else as it is. For the form that starts the sign-in. */
export function markReturn(returnTo: string): string {
  // Only a saved review can be somebody's own; a demo recording has no notes for anybody.
  const [, page, id] = /^\/([^/?#]+)\/([^/?#]+)(?=[?#]|$)/.exec(returnTo) ?? [];
  if (page !== 'r' || !isShareId(id)) return returnTo;
  const { pathname, searchParams, hash } = new URL(returnTo, 'https://a.invalid');
  searchParams.set(MARK, '1');
  return `${pathname}?${searchParams}${hash}`;
}

export function isBackFromSignIn(): boolean {
  return new URLSearchParams(window.location.search).has(MARK);
}

export function removeReturnMark(): void {
  if (!isBackFromSignIn()) return;
  const { pathname, search, hash } = window.location;
  const rest = new URLSearchParams(search);
  rest.delete(MARK);
  window.history.replaceState(
    reviewPlaceState(reviewPlace()),
    '',
    `${pathname}${rest.size === 0 ? '' : `?${rest}`}${hash}`,
  );
}
