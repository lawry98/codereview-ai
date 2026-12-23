'use client';

import { useEffect } from 'react';
import { AlertCircle, FastForward, RotateCcw } from 'lucide-react';

import RunTimeline from '@/components/RunTimeline';
import ShareLinkButton from '@/components/ShareLinkButton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { RunRecording } from '@/core/runs/recording';
import { clampReplaySpeed } from '@/core/runs/replay';
import { useReviewRun } from '@/lib/use-review-run';

/**
 * Plays a recorded run (a stored share link or a bundled demo recording) back in the browser at a realistic pace,
 * through the same `useReviewRun` hook and `RunTimeline` as live runs: no provider, no key, no credits. Starts on
 * mount; "Show full run" flushes the remaining events, "Replay again" starts over.
 *
 * Client component: imports only SDK-free modules (never the `@/core` barrel).
 */

export interface RunReplayProps {
  recording: RunRecording;
  /** Playback speed; clamped to 0.5..8 (`clampReplaySpeed`), default 1. */
  speed?: number;
}

const speedFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export default function RunReplay({ recording, speed = 1 }: RunReplayProps) {
  const { events, status, error, shareId, replay, skipToEnd } = useReviewRun();
  const playbackSpeed = clampReplaySpeed(speed);

  useEffect(() => {
    replay(recording, { speed: playbackSpeed });
  }, [recording, playbackSpeed, replay]);

  const playing = status === 'running';
  const notStarted = status === 'idle' && events.length === 0;

  return (
    <section aria-label="Run replay" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Badge variant="outline">Recorded run</Badge>
          {recording.simulated && (
            <Badge variant="outline" className="bg-amber-500/10 text-amber-500 border-amber-500/20">
              Simulated
            </Badge>
          )}
          {playbackSpeed !== 1 && <span>Playing at {speedFormat.format(playbackSpeed)}× speed</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={skipToEnd} disabled={!playing}>
            <FastForward aria-hidden />
            Show full run
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => replay(recording, { speed: playbackSpeed })}
          >
            <RotateCcw aria-hidden />
            Replay again
          </Button>
          <ShareLinkButton shareId={shareId ?? recording.id} />
        </div>
      </div>

      {notStarted && (
        <p className="text-sm text-muted-foreground">
          Loading the replay…
          {/* Plain text only: React escapes ' " & < > on the server, but a browser with JavaScript on reads
              <noscript> content raw, so an entity such as &#x27; fails hydration (React error #418). */}
          <noscript> Turn on JavaScript to watch the agent’s steps; the final result is shown above.</noscript>
        </p>
      )}

      {error && (
        <Alert variant="destructive">
          <AlertCircle aria-hidden />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <RunTimeline events={events} status={status} label={recording.label} />
    </section>
  );
}
