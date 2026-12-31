'use client';

import { useMemo, useSyncExternalStore } from 'react';

import type { SourceRow, SourceRows } from '@/lib/source-rows';

type MarkWords = (rows: readonly SourceRow[]) => SourceRow[];

let ready: MarkWords | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Loads the comparison once. Rejects when its chunk could not be loaded; the next call tries again. */
export function loadChangedWords(): Promise<void> {
  loading ??= import('@/lib/changed-words').then(
    ({ withWords }) => {
      ready = withWords;
      for (const notify of listeners) notify();
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // The tint of the line says that it changed, so a chunk that does not load is not worth a message.
  loadChangedWords().catch(() => {});
  return () => listeners.delete(listener);
}

const subscribeToNothing = () => () => {};

/**
 * The rows with their changed words, a moment after the rows themselves: like the syntax colours, the words only change
 * a background, so nothing moves. A text without a removed line has nothing to compare and loads nothing.
 */
export function useChangedWords(source: SourceRows): SourceRows {
  const { rows, mode } = source;
  // Rows that were compared already (`rewriteRows`) stay as they are.
  const edited = useMemo(
    () => mode === 'diff' && rows.some((row) => row.type === 'del') && rows.every((row) => row.words === null),
    [rows, mode],
  );
  const withWords = useSyncExternalStore(
    edited ? subscribe : subscribeToNothing,
    () => (edited ? ready : null),
    () => null,
  );
  return useMemo(() => (withWords === null ? source : { ...source, rows: withWords(rows) }), [source, rows, withWords]);
}
