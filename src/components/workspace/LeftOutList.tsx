'use client';

import FindingState from '@/components/review/FindingState';
import SeverityLabel from '@/components/review/SeverityLabel';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { findingHeadline } from '@/core/review/title';
import { categoryLabel } from '@/lib/categories';
import { asSentence, formatLocation, reportedBy } from '@/lib/format';
import type { FindingView, ReviewModel } from '@/lib/review-model';

/**
 * The findings that are not in the result, and why: duplicates that were merged, and findings the verifier dropped.
 * Closed at first. Choosing them in the Status filter puts them in the list as well.
 */
export default function LeftOutList({
  leftOut,
  tally,
  open,
  listed,
  onOpenChange,
  onOpenFinding,
}: {
  leftOut: readonly FindingView[];
  tally: ReviewModel['tally'];
  open: boolean;
  /** Whether a finding is in the main list too, under a filter: its anchor belongs to that note then. */
  listed: (id: string) => boolean;
  onOpenChange: (open: boolean) => void;
  onOpenFinding: (id: string) => void;
}) {
  if (leftOut.length === 0) return null;
  const parts = [
    tally.dropped > 0 && `${tally.dropped} dropped`,
    tally.merged > 0 && `${tally.merged} merged`,
  ].filter(Boolean);

  return (
    <Disclosure
      summary="Left out"
      meta={parts.join(', ')}
      open={open}
      // The browser opens it by itself for a link to a finding inside, before React takes over.
      suppressHydrationWarning
      onToggle={(event) => onOpenChange(event.currentTarget.open)}
    >
      <ul aria-label="Findings left out" className="pr-2 pb-2 pl-[26px]">
        {leftOut.map((view) => {
          const { finding, mergedInto, reason, agentLabel } = view;
          return (
            <li
              key={finding.id}
              id={listed(finding.id) ? undefined : finding.id}
              data-dropped-finding-id={finding.id}
              data-severity={finding.severity}
              tabIndex={-1}
              className="scroll-mt-28 border-t border-border py-2.5 text-xs text-muted-foreground first:border-t-0 first:pt-1"
            >
              <p className="flex flex-wrap items-baseline gap-x-3">
                <code className="font-mono">{finding.id}</code>
                <SeverityLabel severity={finding.severity} />
                {finding.file !== null && (
                  <code className="min-w-0 font-mono [overflow-wrap:anywhere]">
                    {formatLocation(finding.file, finding.line, finding.endLine)}
                  </code>
                )}
                <span>{categoryLabel(finding.category)}</span>
              </p>
              <p className="mt-1 text-sm [overflow-wrap:anywhere] text-foreground-soft">{findingHeadline(finding)}</p>
              <p className="mt-1 [overflow-wrap:anywhere]">
                {mergedInto !== null ? (
                  <Button type="button" variant="link" size="sm" onClick={() => onOpenFinding(mergedInto)}>
                    <FindingState view={view} className="text-foreground" />
                  </Button>
                ) : (
                  <FindingState view={view} className="font-medium text-foreground" />
                )}
                .{reason !== null && ` ${asSentence(reason)}`}
                {agentLabel !== null && ` ${reportedBy(agentLabel)}`}
              </p>
            </li>
          );
        })}
      </ul>
    </Disclosure>
  );
}
