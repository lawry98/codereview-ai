// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Announcer, { FINDINGS_EVERY_MS } from '@/components/workspace/Announcer';
import type { RunEvent } from '@/core/events';
import { buildReviewModel } from '@/lib/review-model';
import { done, failure, RICH_STAGES, richRun, singleRun, stampRun } from '@/test/run-fixtures';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const all = richRun();
const running = (events: RunEvent[]) => buildReviewModel({ events, status: 'running', error: null });
/** The rich run up to and including its nth finding. */
function withFindings(count: number) {
  const indexes = all.flatMap((event, index) => (event.type === 'finding' ? [index] : []));
  return running(all.slice(0, indexes[count - 1] + 1));
}

function setup(model = running([]), playback: 'live' | 'replay' | 'saved' = 'live') {
  const view = render(<Announcer model={model} playback={playback} note={null} />);
  return {
    text: () => screen.getByRole('status').textContent,
    show: (next: typeof model, note: { text: string } | null = null) =>
      view.rerender(<Announcer model={next} playback={playback} note={note} />),
  };
}

describe('Announcer', () => {
  it('says each phase, and how the run ended', () => {
    const { text, show } = setup();
    expect(text()).toBe('Starting');
    show(running(all.slice(0, 2)));
    expect(text()).toBe('Reviewing');
    show(running(richRun('verify')));
    expect(text()).toContain('8 findings so far'); // the count came with the same update, after the phase
    show(running(richRun('sandbox')));
    expect(text()).toBe('Running the proof for f4');
    show(buildReviewModel({ events: all, status: 'done', error: null }));
    expect(text()).toBe('Review finished. 6 findings, 1 critical.');
  });

  it('counts findings at most every three seconds, and says the latest number then', () => {
    const { text, show } = setup(running(all.slice(0, 2)));
    show(withFindings(1));
    expect(text()).toBe('1 finding so far');
    show(withFindings(2));
    show(withFindings(3));
    act(() => vi.advanceTimersByTime(FINDINGS_EVERY_MS - 1));
    expect(text()).toBe('1 finding so far');
    show(withFindings(5));
    act(() => vi.advanceTimersByTime(1));
    expect(text()).toBe('5 findings so far');
    act(() => vi.advanceTimersByTime(FINDINGS_EVERY_MS * 3));
    expect(text()).toBe('5 findings so far');
  });

  it('drops a late count once the run has ended', () => {
    const { text, show } = setup(running(all.slice(0, 2)));
    show(withFindings(1));
    show(withFindings(2));
    show(buildReviewModel({ events: singleRun(), status: 'done', error: null }));
    act(() => vi.advanceTimersByTime(FINDINGS_EVERY_MS * 2));
    expect(text()).toBe('Review finished. 2 findings, 1 critical.');
  });

  it('leaves a failure to its alert', () => {
    const { text, show } = setup(withFindings(1));
    const before = text();
    show(buildReviewModel({ events: stampRun([...RICH_STAGES.source, failure()]), status: 'error', error: null }));
    expect(text()).toBe(before);
  });

  it('tells a stopped, a limited and an empty review apart', () => {
    const { text, show } = setup(running(all.slice(0, 2)));
    show(buildReviewModel({ events: all.slice(0, 2), status: 'idle', error: null }));
    expect(text()).toBe('Review stopped. No findings.');
    show(running([]));
    show(buildReviewModel({ events: singleRun({ stopReason: 'step_limit' }), status: 'done', error: null }));
    expect(text()).toBe('Review stopped early. 2 findings, 1 critical.');
    show(running([]));
    show(buildReviewModel({ events: stampRun([done({ findingCount: 0 })]), status: 'done', error: null }));
    expect(text()).toBe('Review finished. No issues found.');
  });

  it('does not say that there are no issues when a limit or a pattern matcher is why', () => {
    const { text, show } = setup(running([]));
    show(buildReviewModel({ events: stampRun([done({ findingCount: 0, stopReason: 'token_limit' })]), status: 'done', error: null }));
    expect(text()).toBe('Review stopped early. No issues were reported before it stopped.');
    show(running([]));
    show(buildReviewModel({ events: stampRun([done({ findingCount: 0, simulated: true })]), status: 'done', error: null }));
    expect(text()).toBe('Review finished. The Mock provider reported nothing.');
  });

  it('says nothing about a review that was over when the page opened, but answers the visitor', () => {
    const saved = buildReviewModel({ events: all, status: 'done', error: null });
    const { text, show } = setup(saved, 'saved');
    expect(text()).toBe('');
    show(saved, { text: '2 findings shown' });
    expect(text()).toBe('2 findings shown');
  });

  it('starts a replay by saying that it is one', () => {
    expect(setup(running([]), 'replay').text()).toBe('Replaying a recording');
  });
});
