'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { DemoSourceBodySchema, type DemoSourceBody } from '@/lib/demo-source';
import { demoSourceEndpoint } from '@/lib/run-protocol';

export interface UseDemoSource {
  body: DemoSourceBody | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** Loads again after an error. */
  retry: () => void;
}

type Entry = Pick<UseDemoSource, 'body' | 'status'>;

const IDLE: Entry = { body: null, status: 'idle' };
const LOADING: Entry = { body: null, status: 'loading' };
const FAILED: Entry = { body: null, status: 'error' };

/**
 * One entry per example for the life of the page, so the diff stays on screen when a run starts on it and when the
 * visitor comes back to an example. The files only change with a deploy.
 */
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

function set(slug: string, entry: Entry) {
  entries.set(slug, entry);
  for (const notify of listeners) notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function load(slug: string): Promise<void> {
  const request: Entry = { ...LOADING };
  // Only the latest request for an example may answer for it.
  const answer = (entry: Entry) => {
    if (entries.get(slug) === request) set(slug, entry);
  };
  set(slug, request);
  try {
    const response = await fetch(demoSourceEndpoint(slug));
    if (!response.ok) throw new Error(`The example's files could not be loaded (HTTP ${response.status}).`);
    answer({ body: DemoSourceBodySchema.parse(await response.json()), status: 'ready' });
  } catch (error) {
    console.error('Failed to load a demo example:', error);
    answer(FAILED);
  }
}

/**
 * The files of a demo example, from `GET demoSourceEndpoint(slug)`, validated with `DemoSourceBodySchema`; `null` loads
 * nothing. An example that failed loads again on `retry`, or when it is selected anew.
 */
export function useDemoSource(slug: string | null): UseDemoSource {
  const entry = useSyncExternalStore(
    subscribe,
    // An example nobody has asked for yet is about to load: the effect below starts it.
    () => (slug === null ? IDLE : (entries.get(slug) ?? LOADING)),
    () => (slug === null ? IDLE : LOADING),
  );

  useEffect(() => {
    if (slug === null) return;
    const known = entries.get(slug);
    if (known === undefined || known.status === 'error') void load(slug);
  }, [slug]);

  const retry = useCallback(() => {
    if (slug !== null && entries.get(slug)?.status === 'error') void load(slug);
  }, [slug]);

  return { ...entry, retry };
}

/** For tests: every example loads again. */
export function resetDemoSources(): void {
  entries.clear();
}
