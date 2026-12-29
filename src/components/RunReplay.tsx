'use client';

import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';

import type { ReplayedRun, ReplayerProps } from '@/components/Replayer';
import ReviewWorkspace, { type ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import { usePlantedBugList } from '@/components/workspace/use-planted-bug-list';
import type { RunRecording } from '@/core/runs/recording';
import { clampReplaySpeed } from '@/core/runs/replay';
import type { DemoSourceFile } from '@/lib/demo-source';
import { claimEntry } from '@/lib/history-place';
import { buildReviewModel } from '@/lib/review-model';
import { forVisitor, savedModel } from '@/lib/saved-review';
import { savedSource } from '@/lib/workspace-source';

/**
 * A saved run (a shared link or a bundled demo recording) in the review workspace. It opens on the finished result,
 * which the server renders too, so it can be read at once and without JavaScript. "Replay" loads the `Replayer` and plays
 * the recorded events in the same workspace: no provider, no key, no credits.
 *
 * Client component: imports only modules without an SDK (never the `@/core` barrel) and without the schema library.
 */
export interface RunReplayProps {
  recording: RunRecording;
  /** The name of the example for a demo, else the recording's label. */
  title: string;
  /** Whether it is a recording of ours, or a review that somebody shared. */
  kind: 'demo' | 'shared';
  /** How many bugs were planted in the example, and how many of them it found. Which ones is never part of the page. */
  planted?: { count: number; found: number } | null;
  /** The files of the demo it reviewed; null for every other run, whose diff is in the recording. */
  demoFiles: readonly DemoSourceFile[] | null;
  /** Starts the replay on load at this speed (clamped to 0.5..8). Null: only "Replay" starts it, at normal speed. */
  autoplaySpeed?: number | null;
}

const NEW_REVIEW = { label: 'Review your own code', href: '/' } as const;

/** A module of its own, so this costs a request only the first time. */
const loadReplayer = () => import('@/components/Replayer');

export default function RunReplay({
  recording,
  title,
  kind,
  planted = null,
  demoFiles,
  autoplaySpeed = null,
}: RunReplayProps) {
  const speed = clampReplaySpeed(autoplaySpeed ?? 1);
  const [Player, setPlayer] = useState<ComponentType<ReplayerProps> | null>(null);
  const [request, setRequest] = useState(0);
  /** Null until a replay starts: until then the saved events are on screen, all of them. */
  const [run, setRun] = useState<ReplayedRun | null>(null);

  // Later than this effect: Next.js only hears of changes to the history once its own have run.
  useEffect(() => queueMicrotask(claimEntry), []);

  const [replayError, setReplayError] = useState<string | null>(null);

  const loaded = Player !== null;
  const play = useCallback(async () => {
    setReplayError(null);
    try {
      if (!loaded) {
        const { default: Replayer } = await loadReplayer();
        setPlayer(() => Replayer);
      }
      setRequest((current) => current + 1);
    } catch (error) {
      console.error('Failed to load the replay:', error);
      setReplayError('The replay could not be loaded. Check your connection and try again.');
    }
  }, [loaded]);

  useEffect(() => {
    if (autoplaySpeed === null) return;
    let current = true;
    void loadReplayer().then(
      ({ default: Replayer }) => {
        if (!current) return;
        setPlayer(() => Replayer);
        setRequest(1);
      },
      // The result is on screen, and "Replay" says what is wrong.
      (error) => console.error('Failed to load the replay:', error),
    );
    return () => {
      current = false;
    };
  }, [autoplaySpeed]);

  const model = useMemo(
    () =>
      run === null
        ? savedModel(recording)
        : forVisitor(
            buildReviewModel({
              events: run.events,
              status: run.status,
              error: run.error,
              simulated: recording.simulated,
            }),
            recording,
          ),
    [recording, run],
  );
  const source = useMemo(() => savedSource(recording, demoFiles), [recording, demoFiles]);
  const { target } = recording;
  const [asked, setAsked] = useState(false);
  const ask = useCallback(() => setAsked(true), []);
  const list = usePlantedBugList(asked && target?.kind === 'demo' ? target.slug : null);
  const plantedBugs = useMemo(
    () => (planted === null ? null : { ...planted, ...list, onOpen: ask }),
    [planted, list, ask],
  );
  const skipToEnd = run?.skipToEnd;
  const actions = useMemo<ReviewWorkspaceProps['actions']>(
    () => ({
      newReview: NEW_REVIEW,
      onReplay: () => void play(),
      onReplaySoon: () => void loadReplayer().catch(() => {}),
      onSkip: skipToEnd,
    }),
    [play, skipToEnd],
  );

  return (
    <>
      {Player !== null && <Player recording={recording} speed={speed} request={request} onChange={setRun} />}
      <ReviewWorkspace
        model={model}
        title={title}
        target={target}
        planted={plantedBugs}
        source={source}
        playback={run === null ? 'saved' : 'replay'}
        replaySpeed={speed}
        shareId={recording.id}
        replayError={replayError}
        saved={{ kind, createdAt: recording.createdAt, expiresAt: recording.expiresAt }}
        actions={actions}
      />
    </>
  );
}
