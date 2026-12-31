'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { FastForward, Pencil, Plus, RotateCcw, Square } from 'lucide-react';

import { Button } from '@/components/ui/button';
import CopyLink from '@/components/workspace/CopyLink';
import type { ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import { cn } from '@/lib/utils';

/**
 * The bar at the top of the sheet: the way to another review on the left, what this one offers now on the right. Stop
 * is always the last button, so it stays where it is. After a failure "Run again" belongs to the message instead.
 */
export default function SheetTools({
  running,
  offerRunAgain,
  shareId,
  actions,
}: {
  running: boolean;
  offerRunAgain: boolean;
  shareId: string | null;
  actions: ReviewWorkspaceProps['actions'];
}) {
  const { newReview, onStop, onSkip, onReplay, onReplaySoon, onRunAgain, onEditCode } = actions;
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => tellHeight(bar.current), []);

  return (
    // As tall as the pane bar beside it. With larger text it takes a second line, or the last button would be out of reach.
    // The margin lets the sheet's own edge show beside the bar's background.
    <div
      ref={bar}
      className={cn(
        'flex min-h-13 shrink-0 flex-wrap items-center gap-0.5 border-b border-border bg-background py-[3px] pl-[7px] md:min-h-(--panebar-h) md:pl-[11px] pointer-coarse:max-lg:min-h-13',
        // The last thing in the bar ends where the text below it ends: a button with an edge there, the words of one without.
        running ? 'pr-4 md:pr-5 lg:pr-[19px]' : 'pr-[7px] md:pr-2.5',
        'lg:sticky lg:top-0 lg:z-1 lg:mr-px lg:**:data-[slot=button]:h-7',
        // The words matter more than the icons where both do not fit; a shared review has the longer label.
        newReview.href === undefined
          ? '@max-[359px]/sheet:max-md:[&_svg]:hidden'
          : '@max-[389px]/sheet:[&_svg]:hidden @max-[429px]/sheet:max-md:[&_svg]:hidden',
      )}
    >
      {newReview.href !== undefined ? (
        <Button asChild variant="quiet" size="sm">
          <Link href={newReview.href}>
            <Plus aria-hidden />
            {newReview.label}
          </Link>
        </Button>
      ) : (
        <Button type="button" variant="quiet" size="sm" onClick={newReview.onClick}>
          <Plus aria-hidden />
          {newReview.label}
        </Button>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-0.5 @max-[319px]/sheet:**:data-[slot=button]:px-1">
        {running ? (
          <>
            {onSkip && (
              <Button type="button" variant="outline" size="sm" onClick={onSkip}>
                <FastForward aria-hidden />
                Skip to results
              </Button>
            )}
            {onStop && (
              <Button type="button" variant="outline" size="sm" onClick={onStop}>
                <Square aria-hidden className="size-3" />
                Stop
              </Button>
            )}
          </>
        ) : (
          <>
            {onEditCode && (
              <Button type="button" variant="quiet" size="sm" onClick={onEditCode}>
                <Pencil aria-hidden className="size-3.5" />
                Edit code
              </Button>
            )}
            {onReplay && (
              <Button
                type="button"
                variant="quiet"
                size="sm"
                onPointerEnter={onReplaySoon}
                onFocus={onReplaySoon}
                onClick={onReplay}
              >
                <RotateCcw aria-hidden className="size-3.5" />
                Replay
              </Button>
            )}
            {onRunAgain && offerRunAgain && (
              <Button type="button" variant="quiet" size="sm" onClick={onRunAgain}>
                <RotateCcw aria-hidden className="size-3.5" />
                Run again
              </Button>
            )}
            {shareId !== null && <CopyLink shareId={shareId} />}
          </>
        )}
      </div>
    </div>
  );
}

/** The filters stick right below this bar, so the sheet has to know how tall it is. Returns how to stop. */
function tellHeight(bar: HTMLElement | null): (() => void) | undefined {
  const sheet = bar?.parentElement;
  if (bar === null || sheet == null || typeof ResizeObserver === 'undefined') return undefined;
  const observer = new ResizeObserver(() => sheet.style.setProperty('--tools-h', `${bar.offsetHeight}px`));
  observer.observe(bar);
  return () => observer.disconnect();
}
