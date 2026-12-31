'use client';

import { useEffect, useRef } from 'react';

import type { ReviewWorkspaceProps } from '@/components/workspace/ReviewWorkspace';
import { pluralise } from '@/lib/format';
import type { ReviewModel } from '@/lib/review-model';

/** Findings can land faster than anyone can listen: their count is spoken at most this often. */
export const FINDINGS_EVERY_MS = 3_000;

/** How the run ended, in one sentence; null when the failure's own alert says it. */
function endMessage(model: ReviewModel): string | null {
  const { critical } = model.counts;
  const found =
    model.kept.length === 0
      ? null
      : `${pluralise(model.kept.length, 'finding')}${critical > 0 ? `, ${critical} critical` : ''}.`;
  switch (model.phase) {
    case 'done':
      return `Review finished. ${found ?? (model.simulated ? 'The Mock provider reported nothing.' : 'No issues found.')}`;
    case 'stopped_early':
      // It did not read everything, so it cannot say that there are none.
      return `Review stopped early. ${found ?? 'No issues were reported before it stopped.'}`;
    case 'cancelled':
      return `Review stopped. ${found ?? 'No findings.'}`;
    default:
      return null;
  }
}

/**
 * The one polite live region of the workspace: phase changes, the number of findings so far, the end, and answers to
 * what the visitor just did (`note`). Nothing else about a run is live. The text is written to the element directly,
 * because what counts is the moment it is said, not what the page looks like.
 */
export default function Announcer({
  model,
  playback,
  note,
}: {
  model: ReviewModel;
  playback: ReviewWorkspaceProps['playback'];
  /** A new object says its text, even when it is the same text again. */
  note: { text: string } | null;
}) {
  const region = useRef<HTMLDivElement>(null);
  const findings = useRef({
    count: 0,
    spoken: 0,
    at: -Infinity,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  });
  const wasRunning = useRef(false);

  const running = model.live !== null;
  const stage = model.live?.stage === 'starting' && playback === 'replay' ? 'Replaying a recording' : model.live?.label;
  const message = stage ?? endMessage(model);

  useEffect(() => {
    const state = findings.current;
    clearTimeout(state.timer);
    state.timer = undefined;
    if (running) wasRunning.current = true;
    // A review that was already over when the page opened is read as content, not announced.
    if (message !== null && wasRunning.current) say(region.current, message);
    if (!running) {
      wasRunning.current = false;
      Object.assign(state, { count: 0, spoken: 0, at: -Infinity });
    }
  }, [message, running]);

  const { reported } = model.tally;
  useEffect(() => {
    const state = findings.current;
    state.count = reported;
    if (!running || reported <= state.spoken || state.timer !== undefined) return;
    const speak = () => {
      state.timer = undefined;
      state.at = Date.now();
      state.spoken = state.count;
      say(region.current, `${pluralise(state.count, 'finding')} so far`);
    };
    const wait = state.at + FINDINGS_EVERY_MS - Date.now();
    if (wait <= 0) speak();
    else state.timer = setTimeout(speak, wait);
  }, [reported, running]);

  useEffect(() => {
    if (note !== null) say(region.current, note.text);
  }, [note]);

  useEffect(() => {
    const state = findings.current;
    return () => {
      clearTimeout(state.timer);
      state.timer = undefined;
    };
  }, []);

  return <div ref={region} role="status" className="sr-only" />;
}

function say(region: HTMLElement | null, text: string): void {
  if (region !== null) region.textContent = text;
}
