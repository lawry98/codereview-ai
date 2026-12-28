'use client';

import { type RefObject } from 'react';

import FindingRow from '@/components/workspace/FindingRow';
import type { FindingView } from '@/lib/review-model';

/** The id of the list: the target of "List" in the bar on small screens. */
export const FINDINGS_LIST_ID = 'findings';

/** The findings to show, worst first. Arrow keys move the selection while focus is in it. */
export default function FindingsList({
  ref,
  findings,
  selectedId,
  landing,
  onOpen,
  onStep,
}: {
  ref: RefObject<HTMLUListElement | null>;
  findings: readonly FindingView[];
  selectedId: string | null;
  landing: boolean;
  onOpen: (id: string, byKeyboard: boolean) => void;
  onStep: (by: 1 | -1) => void;
}) {
  return (
    <ul
      ref={ref}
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
          onOpen={onOpen}
        />
      ))}
    </ul>
  );
}
