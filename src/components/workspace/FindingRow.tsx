'use client';

import { memo } from 'react';
import { MessageSquare } from 'lucide-react';

import FindingState from '@/components/review/FindingState';
import SeverityMark from '@/components/review/SeverityMark';
import type { Handled } from '@/components/workspace/handled';
import { findingHeadline } from '@/core/review/title';
import { categoryLabel, SEVERITY_LABELS } from '@/lib/categories';
import { formatLines, formatShortLocation } from '@/lib/format';
import { HANDLED_LABELS, type FindingView } from '@/lib/review-model';
import { cn } from '@/lib/utils';

/**
 * One finding in the list: a link to its note (`#f4`), so it works before and without JavaScript. The selected row
 * takes the colour of the code plane and covers the sheet's edge, so it runs into the pane beside it.
 */
function FindingRow({
  view,
  selected,
  landing,
  flagged,
  location: longLocation = null,
  handled = null,
  commented = false,
  onOpen,
}: {
  view: FindingView;
  selected: boolean;
  /** The line it is about, for a finding that has the same words as another one in the list. */
  flagged: string | null;
  /** Its place with more of the path, when the short one is also that of a row with the same words. */
  location?: string | null;
  /** What its owner made of it. That word stands in place of what the checks said, which the note still has. */
  handled?: Handled | null;
  /** Its owner wrote something about it. */
  commented?: boolean;
  /** It arrived just now: its background fades in from the selection colour, once. */
  landing: boolean;
  /** `byKeyboard`: opened with Enter (or by assistive technology), so focus goes along. */
  onOpen: (id: string, byKeyboard: boolean) => void;
}) {
  const { finding } = view;
  const location =
    finding.file !== null ? (
      <code className="min-w-0 truncate font-mono">{longLocation ?? formatShortLocation(finding.file, finding.line)}</code>
    ) : finding.line !== null ? (
      <span>{formatLines(finding.line, null)}</span>
    ) : null;

  return (
    <li data-finding-id={finding.id} data-severity={finding.severity} className={cn('border-b border-border', landing && 'animate-land')}>
      <a
        href={`#${finding.id}`}
        aria-current={selected ? 'true' : undefined}
        onClick={(event) => {
          // A new tab or window is the browser's business.
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen(finding.id, event.detail === 0);
        }}
        className={cn(
          'grid grid-cols-[20px_minmax(0,1fr)] py-3 pr-4 pl-3.5 outline-offset-[-2px] md:py-2.5 md:pr-5 md:pl-[18px]',
          'transition-colors duration-(--dur-1) ease-out',
          selected
            ? // The colour of the pane alone is too close to that of the sheet to say which row it is.
              'bg-surface-code text-foreground shadow-[inset_3px_0_0_var(--foreground)]'
            : 'text-foreground-soft lg:mr-px hover:bg-surface-hover active:bg-surface-selected',
        )}
      >
        <span className="pt-1">
          <SeverityMark severity={finding.severity} />
          <span className="sr-only">{SEVERITY_LABELS[finding.severity] ?? finding.severity}:</span>
        </span>{' '}
        <span
          className={cn(
            'text-base leading-5 [overflow-wrap:anywhere]',
            flagged === null ? 'line-clamp-2' : 'truncate',
            handled !== null && 'text-muted-foreground',
          )}
        >
          {findingHeadline(finding)}
        </span>{' '}
        {flagged !== null && (
          <>
            <code className="col-start-2 truncate font-mono text-code leading-5 text-foreground">{flagged}</code>{' '}
          </>
        )}
        <span className="col-start-2 mt-[3px] flex gap-x-3 text-xs whitespace-nowrap text-muted-foreground @max-[19rem]/sheet:flex-wrap">
          {location} <span>{categoryLabel(finding.category)}</span>{' '}
          {handled === null ? <FindingState view={view} /> : <span data-handled={handled}>{HANDLED_LABELS[handled]}</span>}{' '}
          {commented && (
            <span className="ml-auto flex items-center">
              <MessageSquare aria-hidden className="size-3.5" />
              <span className="sr-only">has your comments</span>
            </span>
          )}
        </span>
      </a>
    </li>
  );
}

export default memo(FindingRow);
