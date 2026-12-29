'use client';

import { useCallback, useEffect, useMemo } from 'react';

import { usePlantedBugList } from '@/components/launch/use-demo-examples';
import { visitorFailure } from '@/lib/visitor-errors';
import ReviewWorkspace, { type ReviewWorkspaceProps, type WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import { DEMO_RECORDING_ID_PREFIX } from '@/core/demo/schema';
import type { RunRecording } from '@/core/runs/recording';
import { clampReplaySpeed } from '@/core/runs/replay';
import { buildReviewModel, type ReviewModel } from '@/lib/review-model';
import { useReviewRun } from '@/lib/use-review-run';

/**
 * A saved run (a shared link or a bundled demo recording) in the review workspace. It opens on the finished result,
 * which the server renders too, so it can be read at once and without JavaScript. "Replay" plays the recorded events
 * in the same workspace through `useReviewRun`: no provider, no key, no credits.
 *
 * Client component: imports only SDK-free modules (never the `@/core` barrel).
 */
export interface RunReplayProps {
  recording: RunRecording;
  /** The name of the example for a demo, else the recording's label. */
  title: string;
  /** How many bugs were planted in the example. Which ones is loaded in the browser and never part of the page. */
  plantedCount?: number;
  source: WorkspaceSource;
  /** Starts the replay on load at this speed (clamped to 0.5..8). Null: only "Replay" starts it, at normal speed. */
  autoplaySpeed?: number | null;
}

const NEW_REVIEW = { label: 'Review your own code', href: '/' } as const;

export default function RunReplay({
  recording,
  title,
  plantedCount = 0,
  source,
  autoplaySpeed = null,
}: RunReplayProps) {
  const { events, status, error, mode, replay, skipToEnd } = useReviewRun();
  const speed = clampReplaySpeed(autoplaySpeed ?? 1);
  const play = useCallback(() => replay(recording, { speed }), [replay, recording, speed]);

  useEffect(() => {
    if (autoplaySpeed !== null) play();
  }, [autoplaySpeed, play]);

  // The hook has no mode until a replay starts: until then the saved events are on screen, all of them.
  const saved = mode === null;
  const model = useMemo(
    () =>
      saved
        ? savedModel(recording)
        : forVisitor(buildReviewModel({ events, status, error, simulated: recording.simulated }), recording),
    [saved, recording, events, status, error],
  );
  const { target } = recording;
  const list = usePlantedBugList(plantedCount > 0 && target?.kind === 'demo' ? target.slug : null);
  const actions = useMemo<ReviewWorkspaceProps['actions']>(
    () => ({ newReview: NEW_REVIEW, onReplay: play, onSkip: skipToEnd }),
    [play, skipToEnd],
  );

  return (
    <ReviewWorkspace
      model={model}
      title={title}
      target={target}
      planted={plantedCount > 0 ? { count: plantedCount, ...list } : null}
      source={source}
      playback={saved ? 'saved' : 'replay'}
      replaySpeed={speed}
      shareId={recording.id}
      saved={{
        kind: recording.id.startsWith(DEMO_RECORDING_ID_PREFIX) ? 'demo' : 'shared',
        createdAt: recording.createdAt,
        expiresAt: recording.expiresAt,
      }}
      actions={actions}
    />
  );
}

/** The whole recording at once. The recording schema guarantees that its last event is the run's `done` or `error`. */
function savedModel(recording: RunRecording): ReviewModel {
  const { events, simulated } = recording;
  const status = events.at(-1)?.type === 'done' ? 'done' : 'error';
  return forVisitor(buildReviewModel({ events, status, error: null, simulated }), recording);
}

/**
 * The model as this page shows it. A run that failed has no `done` event to name its reviewer, but its recording does;
 * and its message may have been written for the server's owner.
 */
function forVisitor(model: ReviewModel, { provider, model: name }: RunRecording): ReviewModel {
  if (model.phase === 'running') return model;
  const reviewer = model.reviewer ?? { provider, model: name };
  return { ...model, reviewer, failure: visitorFailure(model.failure) };
}
