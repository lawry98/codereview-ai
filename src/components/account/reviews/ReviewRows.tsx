'use client';

import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useRef } from 'react';

import { LIST_EDGES } from '@/components/account/edges';
import { ROWS_PER_PAGE } from '@/components/account/reviews/review-filters';
import { type ExampleNames, handledOf, rowTitle, targetName } from '@/components/account/reviews/review-text';
import SeverityMark from '@/components/review/SeverityMark';
import { Button } from '@/components/ui/button';
import type { HistoryItem } from '@/lib/account-protocol';
import { findingsOf, totalFindings } from '@/lib/dashboard';
import { formatCost, formatDate, formatDateTime } from '@/lib/format';
import { sharePath } from '@/lib/run-protocol';
import { cn } from '@/lib/utils';

const SEVERITIES = ['critical', 'warning', 'info'] as const;

/** The focus goes to a review: to its link, or to Delete when the link has expired. False when it is not on the page. */
export function focusReview(runId: string, control: 'first' | 'delete' = 'first'): boolean {
  const row = document.querySelector(`[data-run="${CSS.escape(runId)}"]`);
  const target = row?.querySelector<HTMLElement>(control === 'delete' ? 'button' : 'a, button');
  target?.focus();
  return target != null;
}

/**
 * The reviews, newest first, 50 at a time. A list and not a table: a row has the same structure at every width and reads
 * as a sentence.
 */
export default function ReviewRows({
  labelledBy,
  items,
  shown,
  onShownChange,
  examples,
  onDelete,
}: {
  labelledBy: string;
  items: readonly HistoryItem[];
  /** How many rows there may be. */
  shown: number;
  onShownChange: (shown: number) => void;
  examples: ExampleNames;
  onDelete: (item: HistoryItem) => void;
}) {
  const rest = items.length - shown;

  // The button that was pressed moves away or goes; the first of the new rows is what comes next.
  const firstNew = useRef<string | null>(null);
  useEffect(() => {
    if (firstNew.current !== null) focusReview(firstNew.current);
    firstNew.current = null;
  }, [shown]);

  return (
    <>
      <ul role="list" aria-labelledby={labelledBy}>
        {items.slice(0, shown).map((item) => (
          <ReviewRow key={item.runId} item={item} examples={examples} onDelete={onDelete} />
        ))}
      </ul>
      {rest > 0 && (
        <div className={cn(LIST_EDGES, 'py-4')}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              firstNew.current = items[shown].runId;
              onShownChange(shown + ROWS_PER_PAGE);
            }}
          >
            Show {Math.min(ROWS_PER_PAGE, rest)} more
          </Button>
        </div>
      )}
    </>
  );
}

function ReviewRow({
  item,
  examples,
  onDelete,
}: {
  item: HistoryItem;
  examples: ExampleNames;
  onDelete: (item: HistoryItem) => void;
}) {
  const { runId, createdAt, title, linkAlive, mode, costUsd, simulated, stoppedEarly, target } = item;
  const name = rowTitle(item, examples);
  const day = formatDate(createdAt);

  return (
    <li
      data-run={runId}
      className={cn(
        'group/row relative grid grid-cols-[var(--pane-text)_minmax(0,1fr)_auto_auto] items-center border-b border-border',
        '@max-[600px]/pane:grid-cols-[minmax(0,1fr)_auto] @max-[600px]/pane:pl-4',
        // The button's icon ends where the text of the page ends.
        'pr-[calc(var(--pane-end)-6px)] max-md:pr-[calc(var(--pane-end)-14px)]',
        linkAlive && 'hover:bg-background',
      )}
    >
      <div className="col-start-2 min-w-0 py-2.5 @max-[600px]/pane:col-start-1">
        <p className="truncate text-base leading-5 font-medium" title={name}>
          {linkAlive ? (
            // The link covers the row.
            <Link
              href={sharePath(runId)}
              prefetch={false}
              className="outline-none after:absolute after:inset-0 after:outline-offset-[-2px] focus-visible:after:outline-2 focus-visible:after:outline-ring"
            >
              {name}
            </Link>
          ) : (
            <span className="font-normal text-foreground-soft">{name}</span>
          )}
        </p>
        <p className="mt-[3px] flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {title !== null && target.kind !== 'demo' && (
            <span className="font-mono [overflow-wrap:anywhere]">{targetName(item, examples)}</span>
          )}
          <time dateTime={createdAt} title={formatDateTime(createdAt)}>
            {day}
          </time>
          {mode === 'multi-agent' && <span className="@max-[600px]/pane:hidden">Multi-agent</span>}
          {costUsd !== null && <span className="@max-[600px]/pane:hidden">{formatCost(costUsd)}</span>}
          {simulated && <span>Simulated</span>}
          {/* Without findings it stands where they would. */}
          {stoppedEarly && totalFindings(findingsOf(item)) > 0 && <span>Stopped early</span>}
          {!linkAlive && <span>No longer available</span>}
        </p>
        <p className="mt-1 hidden flex-wrap gap-x-4 text-sm @max-[51em]/pane:flex">
          <Figures item={item} />
        </p>
      </div>
      <p className="grid grid-cols-[2.75rem_2.75rem_2.75rem_4.75rem_2.75rem] items-center gap-x-1 pl-6 text-sm @max-[51em]/pane:hidden @min-[64em]/pane:grid-cols-[2.75rem_2.75rem_2.75rem_4.75rem_5.25rem]">
        <Figures item={item} inColumns />
      </p>
      <Button
        type="button"
        variant="icon"
        size="sm"
        aria-label={`Delete the review of ${targetName(item, examples)} from ${day}`}
        onClick={() => onDelete(item)}
        className="z-1 ml-2 max-md:size-11 pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 pointer-fine:focus-visible:opacity-100"
      >
        <Trash2 aria-hidden />
      </Button>
    </li>
  );
}

/** What was found and what is left of it. Only what is there: a row of zeros would hide it. */
function Figures({ item, inColumns = false }: { item: HistoryItem; inColumns?: boolean }) {
  if (item.status === 'error') return <span className={cn('text-fail', inColumns && 'col-span-5 text-right')}>Failed</span>;
  const findings = findingsOf(item);
  const nothing = totalFindings(findings) === 0;
  const handled = handledOf(item);
  // Patterns that did not match judge no code, and neither does a review that did not read all of it.
  const score = nothing && (item.simulated || item.stoppedEarly) ? null : item.score;
  return (
    <>
      {nothing ? (
        <span className={cn('text-muted-foreground', inColumns && 'col-span-3')}>
          {item.stoppedEarly ? 'Stopped early' : item.simulated ? 'Nothing reported' : 'No findings'}
        </span>
      ) : (
        SEVERITIES.map((severity) =>
          findings[severity] > 0 ? (
            <span key={severity} className="flex items-center gap-1.5">
              <SeverityMark severity={severity} />
              {/* The space is for screen readers: a flex row does not show it. */}
              {findings[severity]} <span className="sr-only">{severity},</span>
            </span>
          ) : (
            <Fragment key={severity}>{inColumns && <span />}</Fragment>
          ),
        )
      )}
      {handled > 0 ? (
        <span className="text-muted-foreground">
          {handled} handled<span className="sr-only">,</span>
        </span>
      ) : (
        inColumns && <span />
      )}
      {inColumns && score !== null && (
        <span className="text-right" title={`Score ${score} of 10`}>
          <span aria-hidden>
            <span className="text-muted-foreground @max-[64em]/pane:hidden">Score </span>
            {score}
            <span className="text-muted-foreground">/10</span>
          </span>
          <span className="sr-only">score {score} of 10</span>
        </span>
      )}
    </>
  );
}
