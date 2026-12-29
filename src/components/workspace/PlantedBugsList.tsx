'use client';

import SeverityLabel from '@/components/review/SeverityLabel';
import SeverityMark from '@/components/review/SeverityMark';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { formatLines, formatShortLocation } from '@/lib/format';
import type { PlantedBug, PlantedBugs } from '@/lib/planted-bugs';

/**
 * How the review of a demo example did: the bugs that were planted in it, and which of them were reported. Closed at
 * first, because the answers are for whoever asks; while it is open their lines are marked in the source. Why each one
 * is a bug is on the launch screen: here it would push the findings out of view.
 */
export default function PlantedBugsList({
  planted: { count, found: foundCount, bugs, failed = false },
  found,
  open,
  onOpenChange,
  onShowLines,
  onOpenFinding,
}: {
  planted: PlantedBugs;
  /** The finding that reported each bug, by bug id; null until that is worked out. */
  found: ReadonlyMap<string, string> | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Null when the page has no code to show them in. */
  onShowLines: ((bug: PlantedBug) => void) | null;
  onOpenFinding: (id: string) => void;
}) {
  const caught = found?.size ?? foundCount;
  return (
    <Disclosure
      summary="Planted bugs"
      meta={caught === undefined ? String(count) : `${caught} of ${count} found`}
      open={open}
      // Opened before React took over.
      suppressHydrationWarning
      onToggle={(event) => onOpenChange(event.currentTarget.open)}
      summaryClassName="font-medium text-foreground"
    >
      {/* Not in the page before it is asked for: find in page would open the list, and give a bug away. */}
      {!open ? null : bugs === null ? (
        <p className="pr-2 pb-2 pl-[26px] text-sm text-muted-foreground">
          {failed ? 'The list could not be loaded. Reload the page to try again.' : 'Loading the list'}
        </p>
      ) : (
        <ol aria-label="Planted bugs" className="pr-2 pb-1 pl-1.5">
          {bugs.map((bug) => {
            const foundAs = found?.get(bug.id);
            const lines = formatLines(bug.startLine, bug.endLine);
            return (
              <li
                key={bug.id}
                data-planted-bug={bug.id}
                className="grid grid-cols-[20px_minmax(0,1fr)] border-t border-border py-2.5 text-xs text-muted-foreground first:border-t-0 first:pt-1"
              >
                <SeverityMark severity={bug.severity} className="mt-[3px]" />
                <div>
                  <p className="text-sm font-medium [overflow-wrap:anywhere] text-foreground">{bug.title}</p>
                  <p className="mt-1 flex flex-wrap items-baseline gap-x-3">
                    {found !== null && (
                      <span className="font-semibold text-foreground">
                        {foundAs === undefined ? (
                          'Missed'
                        ) : (
                          <>
                            Found as{' '}
                            <Button type="button" variant="link" size="sm" onClick={() => onOpenFinding(foundAs)}>
                              {foundAs}
                            </Button>
                          </>
                        )}
                      </span>
                    )}
                    <SeverityLabel severity={bug.severity} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <code className="font-mono">{formatShortLocation(bug.file, null)}</code>,{' '}
                      {onShowLines === null ? (
                        lines.toLowerCase()
                      ) : (
                        <Button type="button" variant="link" size="sm" onClick={() => onShowLines(bug)}>
                          {lines.toLowerCase()}
                        </Button>
                      )}
                    </span>
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Disclosure>
  );
}
