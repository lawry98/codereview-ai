'use client';

import { useSyncExternalStore } from 'react';

/**
 * One clock for every running timer on the page: it ticks once a second while something shows it, and stands still
 * otherwise. Components read `now` from here instead of calling `Date.now()` while rendering.
 */
const TICK_MS = 1_000;
let now = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  now = Date.now();
  timer ??= setInterval(() => {
    now = Date.now();
    for (const notify of listeners) notify();
  }, TICK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

const subscribeToNothing = () => () => {};
const getNow = () => now;
const getServerNow = () => 0;

/**
 * Whole seconds since `startedAt` (`Date.now()` in the browser when the run was started), ticking once a second. Null
 * `startedAt` means nothing is running: the result is null and no timer runs. Show it with `formatElapsed`.
 */
export function useElapsed(startedAt: number | null): number | null {
  const current = useSyncExternalStore(startedAt === null ? subscribeToNothing : subscribe, getNow, getServerNow);
  return startedAt === null ? null : Math.max(0, Math.floor((current - startedAt) / 1_000));
}
