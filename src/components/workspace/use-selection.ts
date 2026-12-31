'use client';

import { useSyncExternalStore } from 'react';

import { reviewPlace, reviewPlaceState } from '@/lib/history-place';
import type { FindingView, ReviewModel } from '@/lib/review-model';

/**
 * The selected finding, kept in the address (`#f4`) and nowhere else, so a link opens it and Back returns to the one
 * before. The browser reports Back and hand-edited addresses; changes made here are announced to the same listeners.
 */
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
  };
}

/** The finding the address names, or null. Finding ids are `f` and a number; any other hash is not a selection. */
const FINDING_HASH = /^#(f\d{1,9})$/;

function hashFinding(): string | null {
  return FINDING_HASH.exec(window.location.hash)?.[1] ?? null;
}

export { hashFinding };

export function useHashFinding(): string | null {
  return useSyncExternalStore(subscribe, hashFinding, () => null);
}

/** Names `id` in the address: `push` adds a history entry (a click, Enter), `replace` does not (j and k). */
export function setHashFinding(id: string, history: 'push' | 'replace'): void {
  if (!FINDING_HASH.test(`#${id}`) || hashFinding() === id) return;
  // An entry of the same review: on the start page, Back and Forward tell by its place which screen it belongs to.
  const state = reviewPlaceState(reviewPlace());
  if (history === 'push') window.history.pushState(state, '', `#${id}`);
  else window.history.replaceState(state, '', `#${id}`);
  listeners.forEach((listener) => listener());
}

/** Takes a finding out of the address, before other findings with the same ids arrive. Leaves other hashes alone. */
export function clearHashFinding(): void {
  if (hashFinding() === null) return;
  window.history.replaceState(
    reviewPlaceState(reviewPlace()),
    '',
    `${window.location.pathname}${window.location.search}`,
  );
  listeners.forEach((listener) => listener());
}

/**
 * The finding to show as selected, always one of `visible` (or null when there are none): the wanted one; else the one
 * it was merged into; else the default. While findings arrive one by one the default is the first one reported, so
 * the selection does not move when a worse one lands above it.
 */
export function resolveSelection(
  model: Pick<ReviewModel, 'leftOut' | 'timeline'>,
  visible: readonly FindingView[],
  wanted: string | null,
  arriving: boolean,
): string | null {
  const shown = (id: string | null | undefined) =>
    id != null && visible.some((view) => view.finding.id === id) ? id : null;
  const shownOrTarget = (id: string | null | undefined) =>
    shown(id) ?? shown(model.leftOut.find((view) => view.finding.id === id)?.mergedInto);

  return (
    shownOrTarget(wanted) ??
    (arriving ? shownOrTarget(model.timeline?.findings[0]?.id) : null) ??
    visible[0]?.finding.id ??
    null
  );
}
