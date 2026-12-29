/**
 * The entries of the browser's history that show a review on the start page. The review itself is only in this tab's
 * memory, so an entry carries a number for it and nothing else: Back to an entry without one is the launch screen.
 *
 * Next.js keeps its own state in the same object and copies it into what is passed to `pushState` and `replaceState`.
 */
const KEY = 'reviewPlace';

/** History state outlives a reload, the memory does not: a place of another page load names nothing. */
const LOAD = Math.random().toString(36).slice(2);

/** The state of an entry that shows the review at `place`; null for one that shows none. */
export function reviewPlaceState(place: number | null): Record<string, string> | null {
  return place === null ? null : { [KEY]: `${LOAD}.${place}` };
}

/** The place the current entry names; null on the launch screen, on other pages and after a reload. */
export function reviewPlace(): number | null {
  const value = (window.history.state as Record<string, unknown> | null)?.[KEY];
  if (typeof value !== 'string' || !value.startsWith(`${LOAD}.`)) return null;
  return Number(value.slice(LOAD.length + 1));
}

/** A new entry, at the page's own address: the screen changed because of something the visitor did. */
export function pushReviewPlace(place: number | null): void {
  window.history.pushState(reviewPlaceState(place), '', `${window.location.pathname}${window.location.search}`);
}

/** Corrects the current entry without a new one. The rest of its state and its address stay. */
export function replaceReviewPlace(place: number | null): void {
  window.history.replaceState({ ...window.history.state, [KEY]: undefined, ...reviewPlaceState(place) }, '');
}
