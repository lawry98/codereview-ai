'use client';

import { useRef } from 'react';
import { ArrowLeft } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { RunningDot } from '@/components/ui/running-dot';
import { useElapsed } from '@/hooks/use-elapsed';
import { formatElapsed } from '@/lib/format';

export interface BackToReviewProps {
  /** What was reviewed: "acme/projects-api#42". */
  label: string;
  onOpen: () => void;
  /** Set while it is still going. A replay has no elapsed time and nothing to stop: it blocks no other review. */
  running: { startedAt: number | null; onStop: (() => void) | null } | null;
  /** How it ended, once it has: "6 findings". */
  outcome: string | null;
}

/** The first line of the launch sheet while a review is in memory: the way back to it, and its progress. */
export default function BackToReview({ label, onOpen, running, outcome }: BackToReviewProps) {
  const openRef = useRef<HTMLButtonElement>(null);
  const elapsed = useElapsed(running?.startedAt ?? null);
  const onStop = running?.onStop ?? null;

  return (
    <div className="border-b border-border px-3 py-1.5 text-sm max-md:px-2 lg:mr-px">
      <div className="flex items-center justify-between gap-3">
        <Button ref={openRef} type="button" variant="quiet" size="sm" onClick={onOpen} className="min-w-0 shrink">
          <ArrowLeft aria-hidden />
          <span className="truncate">Back to {label}</span>
        </Button>
        {/* Always mounted, so a review that ends while the visitor is here is announced. */}
        <p role="status" className="pr-2 whitespace-nowrap text-muted-foreground">
          {outcome}
        </p>
      </div>
      {running && (
        <div className="flex min-h-(--control-h-sm) items-center justify-between gap-3 pr-2 pl-[30px]">
          <p className="flex items-center gap-2 text-muted-foreground">
            <RunningDot />
            {elapsed === null ? 'Replaying a recording' : `Reviewing, ${formatElapsed(elapsed)}`}
          </p>
          {onStop && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                onStop();
                // Stop goes away with the run; the review it stopped is one line up.
                openRef.current?.focus();
              }}
            >
              Stop
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
