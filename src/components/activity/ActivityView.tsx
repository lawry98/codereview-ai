'use client';

import type { TimelineView } from '@/lib/run-timeline';

export interface ActivityViewProps {
  timeline: TimelineView;
  running: boolean;
  /** Goes to a finding from "Reported f1" and from its proof. */
  onOpenFinding?: (id: string) => void;
}

/** STUB (phase A): B4 replaces the body. */
export default function ActivityView({ timeline }: ActivityViewProps) {
  return (
    <ol aria-label="Run steps">
      {timeline.steps.map((step) => (
        <li key={step.stepId}>{step.label}</li>
      ))}
    </ol>
  );
}
