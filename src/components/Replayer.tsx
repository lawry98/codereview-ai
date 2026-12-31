'use client';

import { useEffect, useLayoutEffect } from 'react';

import type { RunRecording } from '@/core/runs/recording';
import { useReviewRun, type UseReviewRun } from '@/lib/use-review-run';

/** What a replay has on screen, and the way to its end. */
export type ReplayedRun = Pick<UseReviewRun, 'events' | 'status' | 'error' | 'skipToEnd'>;

export interface ReplayerProps {
  recording: RunRecording;
  speed: number;
  /** Counts how often a replay was asked for: each one plays from the start. */
  request: number;
  onChange: (run: ReplayedRun) => void;
}

/**
 * Plays a recording with `useReviewRun` and hands on what it shows. It draws nothing itself: `RunReplay` loads it with the
 * first replay, because the hook brings the schemas of the whole event stream, and most visitors only read the result.
 */
export default function Replayer({ recording, speed, request, onChange }: ReplayerProps) {
  const { events, status, error, mode, replay, skipToEnd } = useReviewRun();
  useEffect(() => replay(recording, { speed }), [replay, recording, speed, request]);
  useLayoutEffect(() => {
    if (mode !== null) onChange({ events, status, error, skipToEnd });
  }, [mode, events, status, error, skipToEnd, onChange]);
  return null;
}
