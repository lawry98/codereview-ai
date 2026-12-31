/**
 * The entries of the browser's history that show a review on the start page. The review itself is only in this tab's
 * memory, so an entry carries a number for it and nothing else: Back to an entry without one is the launch screen.
 *
 * Next.js keeps its own state in the same object. It adds that to what is passed to `pushState` and `replaceState`, and
 * takes over the address, only when what is passed holds none of it: so pass our own key and nothing else, and always an
 * address.
 */
const KEY = 'reviewPlace';

/** History state outlives a reload, the memory does not: a place of another page load names nothing. */
const LOAD = Math.random().toString(36).slice(2);

/** The state of an entry that shows the review at `place`; null for one that shows none. */
export function reviewPlaceState(place: number | null): Record<string, string> | null {
  return place === null ? null : { [KEY]: `${LOAD}.${place}` };
}

function namedPlace(): string | null {
  const value = (window.history.state as Record<string, unknown> | null)?.[KEY];
  return typeof value === 'string' ? value : null;
}

/** The place the current entry names; null on the launch screen, on other pages and after a reload. */
export function reviewPlace(): number | null {
  const value = namedPlace();
  return value?.startsWith(`${LOAD}.`) ? Number(value.slice(LOAD.length + 1)) : null;
}

/** The entry was made for a review by an earlier load of the page. */
function isFromBeforeReload(): boolean {
  return namedPlace() !== null && reviewPlace() === null;
}

/**
 * Opens the page at the address of the current entry, instead of the start page that made the entry. `replace` is the
 * router's: it keeps what is in memory. An entry from before a reload has nothing there, and is loaded anew.
 */
export function openAddressOfEntry(replace: (href: string) => void): void {
  const { pathname, search, hash } = window.location;
  if (isFromBeforeReload()) window.location.reload();
  else replace(`${pathname}${search}${hash}`);
}

/**
 * Loads an entry from before a reload anew when a step leads to it, if it has the address of a saved review. Next.js knows
 * it as the start page's: it asks the server for that at the review's address, gets the review instead, and after that no
 * step to the start page changes the screen. So this has to be the first to hear of the step, and the last.
 */
export function reloadOldEntries(): () => void {
  const listener = (event: PopStateEvent) => {
    if (!isFromBeforeReload() || window.location.pathname === '/') return;
    event.stopImmediatePropagation();
    window.location.reload();
  };
  window.addEventListener('popstate', listener, true);
  return () => window.removeEventListener('popstate', listener, true);
}

/** For the page of a review: the entry is its own from now on, whatever made it, so a step back to it needs no reload. */
export function claimEntry(): void {
  if (isFromBeforeReload()) replaceReviewPlace(null);
}

/** A new entry at `address`: the screen changed because of something the visitor did. */
export function pushReviewPlace(place: number | null, address: string): void {
  window.history.pushState(reviewPlaceState(place), '', address);
}

/** Corrects the current entry without a new one. The finding in the address stays, and without `address` all of it. */
export function replaceReviewPlace(
  place: number | null,
  address = `${window.location.pathname}${window.location.search}`,
): void {
  window.history.replaceState(reviewPlaceState(place), '', `${address}${window.location.hash}`);
}
