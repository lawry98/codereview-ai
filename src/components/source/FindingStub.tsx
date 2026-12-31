import type { MouseEvent } from 'react';

import { findingHeadline } from '@/core/review/title';
import FindingState from '@/components/review/FindingState';
import SeverityMark from '@/components/review/SeverityMark';
import type { Handled } from '@/components/workspace/handled';
import { SEVERITY_LABELS } from '@/lib/categories';
import { HANDLED_LABELS, type FindingView } from '@/lib/review-model';
import { cn } from '@/lib/utils';

/** A closed note: one line in the code's place that opens it. A plain link, so it also works without JavaScript. */
export default function FindingStub({
  view,
  withId = true,
  showMark = false,
  flagged = null,
  place = null,
  handled = null,
  onClick,
  className,
}: {
  view: FindingView;
  /** Off where the note itself is in the page and holds the id. */
  withId?: boolean;
  /** For a finding without lines, whose mark has no place in the gutter of the code. */
  showMark?: boolean;
  /** The line it is about, when other findings have the same headline. Code under review: text only. */
  flagged?: string | null;
  /** Its lines, when they are not among the code around it. */
  place?: string | null;
  /** What its owner made of it: that word stands in place of what the checks said. */
  handled?: Handled | null;
  onClick?: (event: MouseEvent) => void;
  className?: string;
}) {
  const { id, severity } = view.finding;
  return (
    <a
      id={withId ? id : undefined}
      href={`#${id}`}
      data-select={id}
      data-finding-id={id}
      data-severity={severity}
      onClick={onClick}
      className={cn(
        'relative flex min-h-8 scroll-mt-24 items-center gap-2.5 border-y border-border bg-background py-1.5 pr-(--pane-end) pl-(--pane-text) text-sm text-foreground select-none max-md:min-h-11 pointer-coarse:min-h-11',
        '@max-[600px]/pane:pl-[calc(var(--gutter-mark)+4px)]',
        'transition-colors duration-(--dur-1) ease-out outline-offset-[-2px] hover:bg-surface-hover active:bg-surface-selected',
        className,
      )}
    >
      {showMark && <SeverityMark severity={severity} className="absolute left-[calc((var(--gutter-mark)-12px)/2)]" />}
      <span className={cn('min-w-0 flex-1', flagged === null ? 'truncate' : 'flex gap-x-3 @max-[760px]/pane:flex-col')}>
        <span className={cn(flagged !== null && 'min-w-0 truncate', handled !== null && 'text-muted-foreground')}>
          <span className="sr-only">
            {SEVERITY_LABELS[severity] ?? severity} finding {id}:
          </span>{' '}
          {findingHeadline(view.finding)}
        </span>{' '}
        {flagged !== null && (
          // The line gets the room: the words beside it are those of the next finding too.
          <code
            data-flagged-line
            className="max-w-[70%] shrink-0 truncate font-mono text-code text-code-foreground @max-[760px]/pane:max-w-full"
          >
            {flagged}
          </code>
        )}
      </span>{' '}
      {place !== null && (
        <>
          <span className="whitespace-nowrap text-muted-foreground @max-[600px]/pane:sr-only">{place}</span>{' '}
        </>
      )}
      {handled === null ? (
        <FindingState view={view} className="whitespace-nowrap" />
      ) : (
        <span data-handled={handled} className="whitespace-nowrap text-muted-foreground">
          {HANDLED_LABELS[handled]}
        </span>
      )}
    </a>
  );
}
