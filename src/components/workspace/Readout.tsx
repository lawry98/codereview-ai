'use client';

import type { Severity } from '@/core/review/schema';
import SeverityMark from '@/components/review/SeverityMark';
import type { FilterOption } from '@/lib/review-model';
import { cn } from '@/lib/utils';

/** The word under each figure. "Critical" and "info" are adjectives, so only "warning" has a plural. */
function unit(severity: Severity, count: number): string {
  return severity === 'warning' && count !== 1 ? 'warnings' : severity;
}

// A column, because a button centres its content and a paragraph does not: figures side by side would not line up.
const itemClasses =
  'flex flex-col items-start justify-start rounded-md pt-1 pr-3.5 pb-[5px] pl-2 text-left text-xs text-muted-foreground';

/**
 * The result in four figures. They stay the result's own whatever is filtered: how many findings a filter shows is said
 * in the filter bar. The severity counts are also that filter's switches (none pressed means all); a count with nothing
 * behind it is plain text. The score is a quiet fourth, without a colour of its own.
 */
export default function Readout({
  counts,
  options,
  selected,
  score,
  simulated,
  onToggle,
}: {
  /** Per severity: the findings in the result. */
  counts: Record<Severity, number>;
  /** Per severity, under the other filters. A filter can bring back findings that left the result. */
  options: readonly FilterOption[];
  selected: ReadonlySet<Severity>;
  score: number | null;
  /** No AI model gave the score. */
  simulated: boolean;
  onToggle: (severity: Severity) => void;
}) {
  return (
    <div className="mt-3 mr-4 ml-2 flex shrink-0 flex-wrap justify-between gap-x-2 md:mt-3.5 md:mr-5 md:ml-3 md:max-lg:justify-start md:max-lg:gap-x-7">
      <div role="group" aria-label="Filter by severity" className="flex flex-wrap">
        {options.map(({ value, count: matching }) => {
          const severity = value as Severity;
          const count = counts[severity];
          const pressed = selected.has(severity);
          const figure = (
            <>
              <span
                className={cn(
                  'flex items-center gap-[7px] text-xl font-semibold',
                  count > 0 ? 'text-foreground' : 'text-muted-foreground',
                )}
              >
                <SeverityMark severity={severity} />
                {count}
              </span>{' '}
              {unit(severity, count)}
            </>
          );
          return count > 0 || matching > 0 || pressed ? (
            <button
              key={severity}
              type="button"
              aria-pressed={pressed}
              data-severity={severity}
              onClick={() => onToggle(severity)}
              className={cn(
                itemClasses,
                'transition-colors duration-(--dur-1) ease-out hover:bg-surface-hover active:bg-surface-selected',
                // A line like that of the selected tab: the fill alone is too close to the sheet's own colour.
                'aria-pressed:rounded-b-none aria-pressed:bg-surface-selected aria-pressed:text-foreground aria-pressed:shadow-[inset_0_-2px_0_var(--foreground)]',
              )}
            >
              {figure}
              <span className="sr-only">, show only {severity}</span>
            </button>
          ) : (
            <p key={severity} data-severity={severity} className={itemClasses}>
              {figure}
            </p>
          );
        })}
      </div>
      {score !== null && (
        <p className={cn(itemClasses, 'pr-0')}>
          <span className="block text-xl font-semibold text-foreground">
            {score}
            <span className="text-md font-normal text-muted-foreground">/10</span>
          </span>{' '}
          {simulated ? 'simulated score' : 'overall score'}
        </p>
      )}
    </div>
  );
}
