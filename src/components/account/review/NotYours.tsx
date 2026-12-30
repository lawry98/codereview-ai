'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';

/**
 * In the place of the post bar, for somebody who signed in on a finished review to keep it or to post it: nothing of
 * that is possible with it any more, and the page would not say why.
 */
export default function NotYours({ onRunAgain }: { onRunAgain: (() => void) | null }) {
  const [starting, setStarting] = useState(false);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5 text-sm md:px-5">
      <p className="min-w-48 flex-1">
        This review was not started while you were signed in, so you cannot add notes to it or post it.
      </p>
      {onRunAgain !== null && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={starting}
          onClick={() => {
            setStarting(true);
            onRunAgain();
          }}
        >
          {starting ? 'Starting' : 'Review it again'}
        </Button>
      )}
    </div>
  );
}
