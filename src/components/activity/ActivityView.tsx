'use client';

import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';

import { visitorFailure } from '@/lib/visitor-errors';
import { Button } from '@/components/ui/button';
import { RunningDot } from '@/components/ui/running-dot';
import { formatNumber, pluralise } from '@/lib/format';
import type { DoneEvent, ErrorEvent, TimelineView } from '@/lib/run-timeline';

import {
  activitySections,
  countCalls,
  foldRows,
  MAX_QUIET_ROWS,
  type LaneSection,
  type TraceRow,
} from './activity-rows';
import { Rows, SectionHeader, TraceStrip } from './TraceRows';

export interface ActivityViewProps {
  timeline: TimelineView;
  running: boolean;
  /** Goes to a finding from "Reported f1" and from its proof. */
  onOpenFinding?: (id: string) => void;
}

/**
 * Everything the reviewers did, step by step: tool calls, findings, verdicts and sandbox proofs. It sits on the code
 * plane under the pane bar and uses the same gutter as the listing: the step number, or the id of the finding a row is
 * about. Long runs of reads and searches are folded like unchanged code.
 *
 * It grows while a run is going without moving what the reader looks at: rows are only added at the end of a section,
 * and folds keep each reviewer's list short; what grows above the screen, the browser's scroll anchoring makes up for. It is not a live region: the workspace's announcer speaks for the run.
 */
export default function ActivityView({ timeline, running, onOpenFinding }: ActivityViewProps) {
  const [showAll, setShowAll] = useState(false);
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleSection = useCallback((key: string) => setClosed((current) => toggled(current, key)), []);
  const toggleFold = useCallback((key: string) => setOpenFolds((current) => toggled(current, key)), []);

  const sections = useMemo(() => activitySections(timeline, running), [timeline, running]);
  const { calls, failed } = useMemo(() => countCalls(sections), [sections]);
  const lanes = sections.flatMap((section) => (section.type === 'lanes' ? section.lanes : []));
  const foldable = useMemo(
    () =>
      sections
        .flatMap((section) => (section.type === 'lanes' ? section.lanes.map((lane) => lane.rows) : [section.rows]))
        .some((rows) => foldRows(rows).some((row) => row.type === 'fold')),
    [sections],
  );

  /** `headed`: the heading above says that this part is working, so its rows do not. */
  const rows = (key: string, list: readonly TraceRow[], headed: boolean, label?: string) => (
    <Rows
      id={panelId(key)}
      label={label}
      rows={list}
      dots={!headed}
      showAll={showAll}
      openFolds={openFolds}
      onToggleFold={toggleFold}
      onOpenFinding={onOpenFinding}
    />
  );

  return (
    <div data-slot="activity" className="min-w-0 bg-surface-code pb-10">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 border-b border-border py-1 pr-3 pl-(--pane-text) text-sm text-muted-foreground max-md:pl-4">
        <p>
          {lanes.length > 0 && <>{pluralise(lanes.length, 'specialist')} in parallel, </>}
          {pluralise(calls, 'tool call')}
          {running && ' so far'}
          {failed > 0 && <>, {formatNumber(failed)} failed</>}
        </p>
        {foldable && (
          <Button
            type="button"
            variant="quiet"
            size="sm"
            className="max-md:-ml-2"
            onClick={() => setShowAll(!showAll)}
          >
            {showAll ? 'Fold reads and searches' : 'Show every call'}
          </Button>
        )}
      </div>

      <ol aria-label="Run steps">
        {sections.length === 0 && running && (
          <li className="py-1.5">{rows('start', [START_ROW], false)}</li>
        )}
        {sections.map((section) => {
          switch (section.type) {
            case 'steps':
              return (
                <li key={section.key} className="border-b border-border py-1.5">
                  {rows(section.key, section.rows, false)}
                </li>
              );
            case 'lanes':
              return (
                <li key={section.key}>
                  <h3 className="sr-only">Specialist reviewers</h3>
                  <ul aria-label="Specialist reviewers">
                    {section.lanes.map((lane) => {
                      const key = `lane:${lane.agent}`;
                      const open = !closed.has(key);
                      return (
                        <li key={lane.agent} data-agent={lane.agent} data-lane-state={lane.state}>
                          <SectionHeader
                            level={4}
                            sectionKey={key}
                            controls={panelId(key)}
                            title={lane.label}
                            open={open}
                            onToggle={toggleSection}
                            // Open, the rows below say the same, one by one.
                            middle={!open && <TraceStrip marks={lane.strip} />}
                            meta={<LaneMeta lane={lane} />}
                          />
                          {open && <Panel reserve={running}>{rows(key, lane.rows, true, `${lane.label} steps`)}</Panel>}
                        </li>
                      );
                    })}
                  </ul>
                </li>
              );
            case 'phase': {
              const open = !closed.has(section.key);
              return (
                <li key={section.key}>
                  <SectionHeader
                    level={3}
                    sectionKey={section.key}
                    controls={panelId(section.key)}
                    title={section.title}
                    open={open}
                    onToggle={toggleSection}
                    meta={
                      <>
                        {section.summary}
                        {section.working && <Working />}
                      </>
                    }
                    empty={section.rows.length === 0}
                  />
                  {open && section.rows.length > 0 && <Panel>{rows(section.key, section.rows, true)}</Panel>}
                </li>
              );
            }
          }
        })}
        <EndRow done={timeline.done} error={timeline.error} running={running} started={sections.length > 0} />
      </ol>
    </div>
  );
}

const START_ROW: TraceRow = { type: 'text', id: 'start', step: null, text: 'Starting', working: true };

function toggled(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Step ids may hold any character; an id attribute must not hold spaces. */
function panelId(key: string): string {
  return `activity-${key.replace(/[^A-Za-z0-9_-]+/g, '-')}`;
}

/** `reserve`: room for a first run of calls, so that specialists starting together do not push each other down. */
function Panel({ reserve = false, children }: { reserve?: boolean; children: ReactNode }) {
  return (
    <div
      className="border-b border-border py-1.5"
      style={reserve ? { minHeight: `calc(${MAX_QUIET_ROWS} * 1.75rem + 0.75rem)` } : undefined}
    >
      {children}
    </div>
  );
}

function Working() {
  return (
    <span className="inline-flex items-center gap-1.5">
      <RunningDot />
      Working
    </span>
  );
}

function LaneMeta({ lane }: { lane: LaneSection }) {
  return (
    <>
      {lane.findings > 0 ? (
        <span>{pluralise(lane.findings, 'finding')}</span>
      ) : (
        lane.state === 'finished' && <span>No findings</span>
      )}
      <span className="min-w-24 text-right max-md:min-w-0">
        {lane.state === 'working' ? <Working /> : lane.state === 'finished' ? 'Finished' : 'Stopped early'}
      </span>
    </>
  );
}

/** How the run ended. The workspace shows the result itself and speaks for a failure, so this is one plain row. */
const EndRow = memo(function EndRow({
  done,
  error,
  running,
  started,
}: {
  done: DoneEvent | null;
  error: ErrorEvent | null;
  running: boolean;
  started: boolean;
}) {
  if (running) return null;
  const stopped = done !== null && done.stopReason !== undefined && done.stopReason !== 'finished';
  // The Mock provider only matches patterns: a high score for code in which nothing matched would be no judgement.
  const scored = done !== null && !(done.simulated === true && done.findingCount === 0);
  return (
    <li
      data-run-end={done ? (stopped ? 'stopped' : 'finished') : error ? 'failed' : 'ended'}
      className="py-2.5 pr-(--pane-end) pl-(--pane-text) text-sm max-md:pl-4"
    >
      {done ? (
        <span className="font-semibold">
          {stopped ? 'Stopped early' : 'Review finished'}: {scored && <>score {done.overallScore}/10, </>}
          {done.findingCount === 0 ? 'no findings' : pluralise(done.findingCount, 'finding')}
        </span>
      ) : error ? (
        <>
          <span className="font-semibold text-fail">Run failed</span>{' '}
          <span className="[overflow-wrap:anywhere] text-muted-foreground">
            {visitorFailure(error)?.message} <code className="font-mono text-xs">{error.code}</code>
          </span>
        </>
      ) : (
        <span className="text-muted-foreground">
          {started ? 'The run ended here, before it was finished.' : 'The run ended before its first step.'}
        </span>
      )}
    </li>
  );
});
