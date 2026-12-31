'use client';

import { useEffect, useState } from 'react';

/** Nobody wants to hear a number for every letter they type. */
export const SEARCH_PAUSE_MS = 300;

/**
 * For a live region: the text, once it has stayed the same for a moment. Empty at first, because screen readers announce
 * only what changes on a page.
 */
export function usePaused(text: string, ms: number): string {
  const [paused, setPaused] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setPaused(text), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return paused;
}
