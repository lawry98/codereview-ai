'use client';

import { ChevronDown, ChevronUp, Menu } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { FINDINGS_LIST_ID } from '@/components/workspace/FindingsList';
import { cn } from '@/lib/utils';

/** Below 1024px, where the list is far from the source: a bar at the bottom edge that walks the findings. */
export default function FindingBar({
  position,
  count,
  onStep,
  onList,
}: {
  /** Of the selected finding, from 1. */
  position: number;
  count: number;
  onStep: (by: 1 | -1) => void;
  onList: () => void;
}) {
  const atStart = position <= 1;
  const atEnd = position >= count;
  return (
    <nav
      aria-label="Findings"
      // The page keeps clear of this bar when it scrolls to what gets focus; its own buttons are always in view, except in a short window.
      className="@container/bar sticky bottom-0 z-(--z-header) short:static border-t border-border bg-background pb-[env(safe-area-inset-bottom)] **:-scroll-mb-15 short:**:scroll-mb-0 lg:hidden"
    >
      <div
        className={cn(
          'flex h-[calc(var(--control-h)+12px)] items-center gap-1 px-3 text-sm max-[330px]:px-1.5',
          // With larger text on a phone the arrows have to do: the bar covers what is read, so it stays one line.
          '@max-[19rem]/bar:gap-0 @max-[19rem]/bar:**:data-[slot=button]:px-1 @max-[19rem]/bar:[&_a_svg]:hidden @max-[19rem]/bar:[&_button_span]:sr-only',
        )}
      >
        {/*
          aria-disabled, not disabled: the button under the thumb keeps its focus at either end. What it says fades, not
          the button, or its focus ring would fade too.
        */}
        <Button
          type="button"
          variant="quiet"
          aria-disabled={atStart}
          className="aria-disabled:*:opacity-50"
          onClick={() => !atStart && onStep(-1)}
        >
          <ChevronUp aria-hidden />
          <span>Previous</span>
        </Button>
        <p className="min-w-13 text-center whitespace-nowrap">
          <strong className="font-semibold">{position}</strong> of {count}
        </p>
        <Button
          type="button"
          variant="quiet"
          aria-disabled={atEnd}
          className="aria-disabled:*:opacity-50"
          onClick={() => !atEnd && onStep(1)}
        >
          <span>Next</span>
          <ChevronDown aria-hidden />
        </Button>
        <Button asChild variant="quiet" className="ml-auto">
          <a
            href={`#${FINDINGS_LIST_ID}`}
            onClick={(event) => {
              event.preventDefault();
              onList();
            }}
          >
            <Menu aria-hidden />
            List
          </a>
        </Button>
      </div>
    </nav>
  );
}
