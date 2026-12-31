'use client';

import { useId } from 'react';
import { Play } from 'lucide-react';

import type { CreditsSummary } from '@/components/CreditsNotice';
import FieldError from '@/components/launch/FieldError';
import { DEMO_EXAMPLES_MESSAGES } from '@/components/launch/load-demo-examples';
import { Button } from '@/components/ui/button';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { capitalise } from '@/lib/format';
import { cn } from '@/lib/utils';

export type ExampleOrigin = 'replay' | 'live';

/** What a live run costs right now. */
export interface LiveCost {
  credits: CreditsSummary | null;
  exhausted: boolean;
  byokActive: boolean;
  multiAgent: boolean;
}

export interface ExampleActionsProps {
  example: DemoExampleSummary;
  cost: LiveCost;
  onReplay: () => void;
  onRunLive: () => void;
  onStop: () => void;
  /** The action whose review is starting. */
  starting: ExampleOrigin | null;
  /** Another review is starting or running, so both actions wait. */
  blocked: boolean;
  /** Why they wait, when that takes longer than a moment. */
  blockedReason: string | null;
  /** Why the last attempt from here was refused. */
  refusal: string | null;
  className?: string;
}

/**
 * Watch the recording (free, at once) or review the same pull request live. Each button is described by what it costs,
 * or by why it is off.
 */
export default function ExampleActions({
  example,
  cost,
  onReplay,
  onRunLive,
  onStop,
  starting,
  blocked,
  blockedReason,
  refusal,
  className,
}: ExampleActionsProps) {
  const id = useId();
  const replayId = `${id}-replay`;
  const liveId = `${id}-live`;
  const blockedId = `${id}-blocked`;
  const hasRecording = example.recordingId !== null;

  return (
    <div data-launch-actions className={cn('text-sm', className)}>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          loading={starting === 'replay'}
          disabled={!hasRecording || blocked || starting === 'live'}
          aria-describedby={hasRecording && blockedReason !== null ? blockedId : replayId}
          data-launch-control="replay"
          onClick={onReplay}
          className={cn(
            'border-foreground max-md:flex-1',
            // Large text on a small screen needs a second line.
            'h-auto min-h-(--control-h) max-w-full whitespace-normal',
            // On a phone, Stop needs the room of the action that waits.
            starting === 'live' && 'max-md:hidden',
          )}
        >
          {starting === 'replay' ? (
            'Starting'
          ) : (
            <>
              <Play aria-hidden />
              Watch the recorded review
            </>
          )}
        </Button>
        <Button
          type="button"
          variant="outline"
          loading={starting === 'live'}
          disabled={blocked || starting === 'replay'}
          aria-describedby={blockedReason !== null ? blockedId : liveId}
          data-launch-control="live"
          onClick={onRunLive}
          className={cn('max-md:flex-1', starting === 'replay' && 'max-md:hidden')}
        >
          {starting === 'live' ? 'Starting' : 'Run live'}
        </Button>
        {starting !== null && (
          <Button type="button" variant="outline" onClick={onStop}>
            Stop
          </Button>
        )}
      </div>
      <div className="mt-2 text-muted-foreground">
        {blockedReason !== null ? (
          <>
            {!hasRecording && <p id={replayId}>{DEMO_EXAMPLES_MESSAGES.noRecording}</p>}
            <p id={blockedId}>{blockedReason}</p>
          </>
        ) : (
          <>
            <p id={replayId} className="md:inline">
              {recordingNote(example)}
            </p>{' '}
            <p id={liveId} className="md:inline">
              {liveNote(cost)}
            </p>
          </>
        )}
      </div>
      {refusal !== null && <FieldError className="mt-2">{refusal}</FieldError>}
    </div>
  );
}

/** "Simulated multi-agent recording, free." The word Simulated never goes missing from a Mock recording. */
function recordingNote({ recordingId, recordingSimulated, recordingMode }: DemoExampleSummary): string {
  if (recordingId === null) return DEMO_EXAMPLES_MESSAGES.noRecording;
  const kind = [recordingSimulated && 'simulated', recordingMode === 'multi-agent' && 'multi-agent', 'recording'];
  return `${capitalise(kind.filter(Boolean).join(' '))}, free.`;
}

function liveNote({ credits, exhausted, byokActive, multiAgent }: LiveCost): string {
  const run = multiAgent ? 'A live multi-agent run' : 'A live run';
  if (byokActive) return `${run} uses your API key.`;
  // Why is said beside the count of free runs, once.
  if (exhausted) return `${run} needs your own API key today.`;
  if (credits === null) return `${run} uses 1 free run.`;
  if (credits.remaining === 1) return `${run} uses your last free run today.`;
  return `${run} uses 1 of your ${credits.remaining} free runs.`;
}
