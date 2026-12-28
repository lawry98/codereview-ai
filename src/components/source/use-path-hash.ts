'use client';

import { useCallback, useSyncExternalStore } from 'react';

/** Hashes by path. A path keeps its hash for ever, so nothing here is ever removed. */
const hashes = new Map<string, string | null>();
const listeners = new Set<() => void>();

async function hash(path: string): Promise<void> {
  if (hashes.has(path)) return;
  hashes.set(path, null);
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path));
    hashes.set(path, Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(''));
    for (const notify of listeners) notify();
  } catch {
    // No Web Crypto (a page that is not served over HTTPS): links then go to the list of changed files.
  }
}

/**
 * The SHA-256 of a path in hex, which is how GitHub names a file on a pull request's "Files changed" page. Undefined
 * until it is computed, on the server, and for `null`.
 */
export function usePathHash(path: string | null): string | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      listeners.add(listener);
      if (path !== null) void hash(path);
      return () => listeners.delete(listener);
    },
    [path],
  );
  return useSyncExternalStore(
    subscribe,
    () => (path === null ? undefined : (hashes.get(path) ?? undefined)),
    () => undefined,
  );
}
