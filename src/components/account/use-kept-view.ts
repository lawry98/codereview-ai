'use client';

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
 */
export function useKeptView<View extends object>({
  page,
  initial,
  read,
  login,
  ready,
  rowAttribute,
}: KeptViewOptions<View>): { view: View; change: (change: Partial<View>) => void } {
  // Read once. The server has none, and neither has the first render of its page in the browser.
  const [readOnce] = useState(() => {
    let kept: Kept<View> | null | undefined;
    return () => (kept === undefined ? (kept = readKept(page, read)) : kept);
  });
  const kept = useSyncExternalStore(subscribeToNothing, readOnce, () => null);
  const [own, setOwn] = useState<View | null>(null);
  const view = own ?? (kept !== null && (login === null || kept.of === login) ? kept.view : initial);
  /** Whether the content that comes next is what was there before. */
  const comesBack = useRef(true);
  const change = (next: Partial<View>) => {
    comesBack.current = false;
    setOwn((before) => ({ ...(before ?? view), ...next }));
  };

  /** What to write, for listeners that live longer than a render. */
  const current = useRef({ view, login });
  useLayoutEffect(() => {
    current.current = { view, login };
  });
  const save = useCallback(
    (row: string | null) => {
      const { view: now, login: of } = current.current;
      // A step to another page can be under way: its entry is not ours to write.
      if (of === null || window.location.pathname !== page) return;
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
    if (login === null) comesBack.current = true;
    if (!ready || login === null || !comesBack.current) return;
    comesBack.current = false;
    const entry = readKept(page, read);
    if (entry === null || entry.of !== login) return;
    window.scrollTo(0, entry.top);
    if (entry.row === null || document.activeElement !== document.body) return;
    document
      .querySelector<HTMLElement>(`[${rowAttribute}="${CSS.escape(entry.row)}"] :is(a, button)`)
      ?.focus({ preventScroll: true });
  }, [ready, login, page, read, rowAttribute]);

  useEffect(() => {
    if (ready) save(null);
  }, [ready, view, save]);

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

function readKept<View>(page: string, read: (value: unknown) => View | null): Kept<View> | null {
  const entry = (window.history.state as Record<string, unknown> | null)?.[KEY];
  if (typeof entry !== 'object' || entry === null) return null;
  const { page: name, of, view: value, top, row } = entry as Record<string, unknown>;
  if (name !== page || typeof of !== 'string' || typeof top !== 'number') return null;
  const view = read(value);
  return view === null ? null : { page, of, view, top, row: typeof row === 'string' ? row : null };
}
