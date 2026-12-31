'use client';

import { useMemo, type RefObject } from 'react';

import { flaggedLine, sharedHeadlines } from '@/components/source/flagged-line';
import FindingRow from '@/components/workspace/FindingRow';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import { handledAs } from '@/components/workspace/handled';
import { sharedLocations } from '@/components/workspace/shared-locations';
import type { WorkspaceAccount } from '@/components/workspace/workspace-account';
import { findingHeadline } from '@/core/review/title';
import type { FindingView } from '@/lib/review-model';

/** The id of the list: the target of "List" in the bar on small screens. */
export const FINDINGS_LIST_ID = 'findings';

/** The findings to show, worst first. Arrow keys move the selection while focus is in it. */
export default function FindingsList({
  ref,
  findings,
  source,
  selectedId,
  landing,
  account = null,
  onOpen,
  onStep,
}: {
  ref: RefObject<HTMLUListElement | null>;
  findings: readonly FindingView[];
  /** Where the findings are, for the line of those that say the same. */
  source: WorkspaceSource;
  selectedId: string | null;
  landing: boolean;
  /** The owner's marks. */
  account?: WorkspaceAccount | null;
  onOpen: (id: string, byKeyboard: boolean) => void;
  onStep: (by: 1 | -1) => void;
}) {
  const shared = useMemo(() => sharedHeadlines(findings), [findings]);
  const locations = useMemo(() => sharedLocations(findings), [findings]);
  return (
    <ul
      ref={ref}
      // Safari takes the role away from a list without markers.
      role="list"
      id={FINDINGS_LIST_ID}
      aria-label="Findings"
      onKeyDown={(event) => {
        if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        onStep(event.key === 'ArrowDown' ? 1 : -1);
      }}
      className="shrink-0 border-t border-border"
    >
      {findings.map((view) => (
        <FindingRow
          key={view.finding.id}
          view={view}
          selected={view.finding.id === selectedId}
          landing={landing}
          flagged={shared.has(findingHeadline(view.finding)) ? flaggedLine(source, view.finding) : null}
          location={locations.get(view.finding.id) ?? null}
          handled={handledAs(account, view.finding.id)}
          commented={account?.hasComments(view.finding.id) ?? false}
          onOpen={onOpen}
        />
      ))}
    </ul>
  );
}
