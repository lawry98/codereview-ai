'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

/** One key for all account pages: `page` says whose it is. */
const KEY = 'accountView';
/** Browsers allow only so many changes of the history in a while. */
const SCROLL_PAUSE_MS = 400;

/** What an entry of the browser's history remembers of an account page. */
interface Kept<View> {
  page: string;
  /** Who was signed in. Nobody else gets it, also when they step back to this entry. */
  of: string;
  view: View;
  /** How far the page was scrolled. */
  top: number;
  /** The row whose link was followed. */
  row: string | null;
}

/** The time at one entry. The page stays when a step or a link leads to another entry of the same page. */
interface Visit<View> {
  /** The search part of the entry's address, and what the router says of it: that comes a moment later. */
  search: string;
  seen: string;
  /** What the entry had when the visit began, read once. */
  readEntry: () => Kept<View> | null;
  /** Null until something is changed. */
  own: View | null;
}

export interface KeptViewOptions<View> {
  /** The path of the page. */
  page: string;
  initial: View;
  /** Null for anything that this version of the page did not write. */
  read: (value: unknown) => View | null;
  /** Null while it is not known. */
  login: string | null;
  /** The content is on the page, so there is something to scroll. */
  ready: boolean;
  /** The attribute that names a row: `data-run`. */
  rowAttribute: string;
}

/**
 * The filters of an account page. They stay with its entry in the browser's history, together with the scroll position and
 * the row that was opened, so Back from a review leads to the same place. They are not in the address, which people share.
 * Two entries of the same page have filters of their own, and a new entry starts with the first ones.
 */
export function useKeptView<View extends object>({
  page,
  initial,
  read,
  login,
  ready,
  rowAttribute,
}: KeptViewOptions<View>): { view: View; change: (change: Partial<View>) => void } {
  const search = useSearchParams().toString();
  const [visit, setVisit] = useState(() => startVisit(page, read, search));
  if (search !== visit.seen) {
    // The page itself can have changed the address of its entry.
    setVisit(search === visit.search ? { ...visit, seen: search } : startVisit(page, read, search));
  }
  const { readEntry } = visit;
  // The server has none, and neither has the first render of its page in the browser.
  const kept = useSyncExternalStore(subscribeToNothing, readEntry, () => null);
  const view = visit.own ?? (kept !== null && (login === null || kept.of === login) ? kept.view : initial);
  /** The visit whose place was found again, or given up by a change. In any other, the content that comes next was there before. */
  const settled = useRef<unknown>(null);
  const change = (next: Partial<View>) => {
    settled.current = readEntry;
    // Together with a new address it is for the entry as it is now, which the router hears of a moment later.
    const now = currentSearch();
    setVisit((before) => ({ ...before, search: now, own: { ...(before.own ?? view), ...next } }));
  };

  useEffect(() => {
    // Between two entries with the same address. The router has nothing to say about that.
    const onStep = () => {
      if (isAt(page, search)) setVisit(startVisit(page, read, search));
    };
    window.addEventListener('popstate', onStep);
    return () => window.removeEventListener('popstate', onStep);
  }, [page, read, search]);

  /** What to write, for listeners that live longer than a render. */
  const current = useRef({ view, login, search });
  useLayoutEffect(() => {
    current.current = { view, login, search };
  });
  const save = useCallback(
    (row: string | null) => {
      const { view: now, login: of, search: at } = current.current;
      // A step to another entry can be under way: that one is not ours to write.
      if (of === null || !isAt(page, at)) return;
      const entry: Kept<View> = { page, of, view: now, top: Math.round(window.scrollY), row };
      try {
        // Together with what Next.js keeps there, so it takes this for a change of its own and does nothing about it.
        window.history.replaceState({ ...window.history.state, [KEY]: entry }, '');
      } catch {
        // Too many changes in a short time. The next one counts.
      }
    },
    [page],
  );

  // The entry is read anew: the content can also come back to a page that was never left, after its sign-in was checked.
  useLayoutEffect(() => {
    if (login === null) settled.current = null;
    if (!ready || login === null || settled.current === readEntry) return;
    settled.current = readEntry;
    const entry = readKept(page, read);
    if (entry === null || entry.of !== login) return;
    window.scrollTo(0, entry.top);
    if (entry.row === null || document.activeElement !== document.body) return;
    document
      .querySelector<HTMLElement>(`[${rowAttribute}="${CSS.escape(entry.row)}"] :is(a, button)`)
      ?.focus({ preventScroll: true });
  }, [ready, login, page, read, rowAttribute, readEntry]);

  useEffect(() => {
    if (ready) save(null);
  }, [ready, view, search, readEntry, save]);

  // A link to the page that is open writes its entry anew, without this. The page is drawn again then.
  useEffect(() => {
    if (ready && readKept(page, read) === null) save(null);
  });

  useEffect(() => {
    if (!ready) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(() => save(null), SCROLL_PAUSE_MS);
    };
    // Before a link or a button leads away, and with the row it is in.
    const onClick = ({ target }: MouseEvent) => {
      const pressed = target instanceof Element ? target.closest('a, button') : null;
      if (pressed === null) return;
      clearTimeout(timer);
      save(pressed.closest(`[${rowAttribute}]`)?.getAttribute(rowAttribute) ?? null);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('click', onClick, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('click', onClick, true);
    };
  }, [ready, save, rowAttribute]);

  return { view, change };
}

const subscribeToNothing = () => () => undefined;

/** Written as `useSearchParams` writes it. */
const currentSearch = () => new URLSearchParams(window.location.search).toString();

/** Whether the browser is at this address, and not already or still at another entry. */
const isAt = (page: string, search: string) => window.location.pathname === page && currentSearch() === search;

function startVisit<View>(page: string, read: (value: unknown) => View | null, search: string): Visit<View> {
  let kept: Kept<View> | null | undefined;
  return {
    search,
    seen: search,
    // A link changes the page first and then the browser, which is still at the entry that is being left. The new one has
    // nothing yet.
    readEntry: () => (kept === undefined ? (kept = isAt(page, search) ? readKept(page, read) : null) : kept),
    own: null,
  };
}

function readKept<View>(page: string, read: (value: unknown) => View | null): Kept<View> | null {
  const entry = (window.history.state as Record<string, unknown> | null)?.[KEY];
  if (typeof entry !== 'object' || entry === null) return null;
  const { page: name, of, view: value, top, row } = entry as Record<string, unknown>;
  if (name !== page || typeof of !== 'string' || typeof top !== 'number') return null;
  const view = read(value);
  return view === null ? null : { page, of, view, top, row: typeof row === 'string' ? row : null };
}
