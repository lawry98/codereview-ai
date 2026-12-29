'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * Whether a media query matches, kept up to date. `serverValue` is what the server renders and the browser hydrates
 * with (no mismatch); the real answer follows right after. Prefer CSS breakpoints: use this only when behaviour, not
 * layout, depends on the viewport.
 */
export function useMediaQuery(query: string, serverValue = false): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = mediaQueryList(query);
      list?.addEventListener('change', onChange);
      return () => list?.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => mediaQueryList(query)?.matches ?? serverValue,
    () => serverValue,
  );
}

/** The same, read once: for something that happens, not for something that is rendered. */
export function matchesQuery(query: string): boolean {
  return mediaQueryList(query)?.matches ?? false;
}

/** Null where the API is missing (jsdom). */
function mediaQueryList(query: string): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(query) : null;
}

/** From this width up, the sheet and the source sit side by side. */
export const DESKTOP_QUERY = '(min-width: 1024px)';
/** Below this width: larger text, 44px targets, and the launch screen without a source pane. */
export const PHONE_QUERY = '(max-width: 767px)';
/** The main pointer is a finger. */
export const COARSE_POINTER_QUERY = '(pointer: coarse)';
