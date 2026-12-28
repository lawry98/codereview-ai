'use client';

import type { DemoSourceBody } from '@/lib/demo-source';

export interface UseDemoSource {
  body: DemoSourceBody | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** Loads again after an error. */
  retry: () => void;
}

const IDLE: UseDemoSource = { body: null, status: 'idle', retry: () => {} };

/**
 * The files of a demo example, from `GET demoSourceEndpoint(slug)`, validated with `DemoSourceBodySchema`; `null` loads
 * nothing.
 *
 * STUB (phase A): always idle. B2 replaces the body.
 */
export function useDemoSource(slug: string | null): UseDemoSource {
  void slug;
  return IDLE;
}
