import { createElement, useSyncExternalStore, type ComponentProps } from 'react';
import { vi } from 'vitest';

/**
 * `next/navigation` for tests of the start page: `vi.mock('next/navigation', () => import('@/test/navigation'))`. The path
 * follows the history as it does in Next.js, also when the page changes it. Going to another page is only recorded.
 * `Link` stands in for `next/link` and changes the history only.
 */
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

for (const method of ['pushState', 'replaceState'] as const) {
  const original = window.history[method].bind(window.history);
  window.history[method] = (...args) => {
    original(...args);
    changed();
  };
}
window.addEventListener('popstate', changed);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePathname(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export function useSearchParams(): URLSearchParams {
  return new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search));
}

export const router = { replace: vi.fn<(href: string) => void>(), push: vi.fn<(href: string) => void>() };

export function useRouter(): typeof router {
  return router;
}

/** A new entry without anything of the page in it, unless the address stays the same: then the entry is written anew. */
export function Link({ href, ...props }: ComponentProps<'a'> & { href: string; prefetch?: boolean }) {
  const attributes = { ...props };
  delete attributes.prefetch;
  return createElement('a', {
    ...attributes,
    href,
    onClick: (event: React.MouseEvent) => {
      event.preventDefault();
      const method = window.location.pathname === href ? 'replaceState' : 'pushState';
      window.history[method](null, '', href);
    },
  });
}
