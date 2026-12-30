'use client';

import type { Key } from 'react';

import { usePaused } from '@/components/account/use-paused';

/**
 * The live region of an account page. It is there before its text, because screen readers announce only what changes.
 * With another `id` the same words are news again. `pause`: how many milliseconds the text has to stay the same.
 */
export default function Announcement({ text, id, pause = 0 }: { text: string; id?: Key; pause?: number }) {
  const paused = usePaused(text, pause);
  return (
    <p role="status" className="sr-only">
      <span key={id}>{paused}</span>
    </p>
  );
}
