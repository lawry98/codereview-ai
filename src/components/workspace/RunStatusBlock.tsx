'use client';

import { RunningDot } from '@/components/ui/running-dot';
import type { ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import { useElapsed } from '@/hooks/use-elapsed';
import { formatElapsed, pluralise } from '@/lib/format';
import type { AgentStatus, LiveStatus } from '@/lib/review-model';

const speedFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/**
 * What a run is doing now: its phase, one line per reviewer and what comes next. Only facts, so no percentage and no
 * token count. It is not a live region: the announcer speaks.
 */
export default function RunStatusBlock({
  live,
  reported,
  playback,
  replaySpeed = 1,
  startedAt,
}: {
  live: LiveStatus;
  /** Findings reported so far, by all reviewers. */
  reported: number;
  playback: ReviewWorkspaceProps['playback'];
  replaySpeed?: number;
  startedAt: number | null;
}) {
  const replaying = playback === 'replay';
  const reviewing = live.stage === 'reviewing';

  return (
    <section
      aria-label="Run status"
      data-stage={live.stage}
      className="mx-4 mt-3.5 shrink-0 border-y border-border py-2.5 text-sm leading-(--lh-base) md:mx-5"
    >
      <p className="flex items-center gap-2 text-base">
        <RunningDot />
        <strong className="font-semibold">{replaying ? 'Replaying a recording' : live.label}</strong>
        <span className="ml-auto text-sm">
          {replaying ? (
            replaySpeed !== 1 && (
              <span className="text-muted-foreground">at {speedFormat.format(replaySpeed)}x speed</span>
            )
          ) : (
            <Elapsed startedAt={startedAt} />
          )}
        </span>
      </p>
      {replaying && <p className="mt-1.5 text-muted-foreground">{live.label}</p>}
      {live.agents.length > 1 && !reviewing ? (
        // The four lines have nothing left to say once every reviewer is done.
        <p className="mt-1.5 text-muted-foreground">
          {pluralise(live.agents.length, 'specialist')} finished, {pluralise(reported, 'finding')}
        </p>
      ) : (
        live.agents.length > 0 && (
          <ul aria-label="Reviewers" className="mt-1.5">
            {live.agents.map((agent) => (
              <AgentLine key={agent.id} agent={agent} />
            ))}
          </ul>
        )
      )}
      {live.next !== null && <p className="mt-1.5 text-muted-foreground">{live.next}</p>}
    </section>
  );
}

/** On its own, because it renders every second. */
function Elapsed({ startedAt }: { startedAt: number | null }) {
  const seconds = useElapsed(startedAt);
  if (seconds === null) return null;
  return (
    <span role="timer">
      <span className="sr-only">Elapsed</span> {formatElapsed(seconds)}
    </span>
  );
}

function AgentLine({ agent }: { agent: AgentStatus }) {
  return (
    <li data-reviewer={agent.id} className="grid grid-cols-[7rem_minmax(0,1fr)_auto] py-[3px]">
      <span>{agent.label}</span>
      <span className="truncate pr-3 text-muted-foreground">
        {agent.action}
        {agent.target !== null && (
          <>
            {' '}
            <code className="font-mono text-[0.923em]">{agent.target}</code>
          </>
        )}
      </span>
      <span>
        {agent.findingCount} <span className="sr-only">{agent.findingCount === 1 ? 'finding' : 'findings'}</span>
      </span>
    </li>
  );
}
