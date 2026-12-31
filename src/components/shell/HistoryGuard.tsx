'use client';

import { useEffect } from 'react';

import { reloadOldEntries } from '@/lib/history-place';

/**
 * On every page: Back and Forward to a review that was finished before the page was loaded again (`reloadOldEntries`).
 * Draws nothing.
 */
export default function HistoryGuard() {
  useEffect(reloadOldEntries, []);
  return null;
}
