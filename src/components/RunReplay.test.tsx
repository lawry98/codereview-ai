// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import RunReplay, { type RunReplayProps } from '@/components/RunReplay';
import { RunRecordingSchema, type RunRecording } from '@/core/runs/recording';
import { replayDelays } from '@/core/runs/replay';
import { getDemoSource } from '@/lib/demo-source.server';
import { makeExample } from '@/test/example-fixture';
import '@/test/loaded-review';
import { done, failure, reviewedSource, richRun, RICH_FINDINGS, SINGLE_INPUTS, singleRun, stampRun } from '@/test/run-fixtures';
import type { RunEvent } from '@/core/events';

const PR = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 } as const;
const SUMMARY = 'The new auth middleware trusts unsigned tokens, so every project route can be used as any user.';

function makeRecording(events: RunEvent[], overrides: Partial<RunRecording> = {}): RunRecording {
  return RunRecordingSchema.parse({
    v: 1,
    id: 'demo-js-jwt-decode',
    createdAt: '2026-12-20T09:30:00.000Z',
    expiresAt: null,
    target: { kind: 'demo', slug: 'js-jwt-decode' },
    label: 'demo/js-jwt-decode',
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    simulated: false,
    events,
    ...overrides,
  });
}

/** A simulated single-agent recording: source, one read, f4, f1, finish, done. */
const SIMULATED = makeRecording(
  stampRun([...SINGLE_INPUTS, done({ findingCount: 2, provider: 'mock', model: 'mock-1', simulated: true })]),
  { provider: 'mock', model: 'mock-1', simulated: true },
);

const FILES = getDemoSource('js-jwt-decode')!.files;
const replayOf = (recording: RunRecording, props: Partial<RunReplayProps> = {}) => (
  <RunReplay
    recording={recording}
    title="Require sign-in for the projects API"
    kind="demo"
    demoFiles={FILES}
    {...props}
  />
);

const phase = () => document.querySelector('[data-phase]')?.getAttribute('data-phase');
const findings = () => screen.queryByRole('list', { name: 'Findings' });
const findingIds = () =>
  [...(findings()?.querySelectorAll<HTMLElement>('[data-finding-id]') ?? [])].map((row) => row.dataset.findingId);

/** What plays a recording is loaded with the first replay. */
const loaded = () => act(() => vi.dynamicImportSettled());
async function replay() {
  fireEvent.click(screen.getByRole('button', { name: 'Replay' }));
  await loaded();
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has no layout, so it has no scrolling either.
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

// Longer than usual: a replay draws the whole review again for each event. A test that is cut off in the middle of that
// also breaks the ones after it.
describe('RunReplay', { timeout: 20_000 }, () => {
  it('opens on the finished result and starts nothing by itself', () => {
    render(replayOf(SIMULATED));

    expect(phase()).toBe('done');
    expect(screen.getByRole('heading', { level: 1, name: 'Require sign-in for the projects API' })).toBeInTheDocument();
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    expect(findingIds()).toEqual(['f1', 'f4']);
    expect(screen.getByRole('button', { name: 'Replay' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Skip to results' })).not.toBeInTheDocument();
    advance(120_000);
    expect(phase()).toBe('done');
    expect(findingIds()).toEqual(['f1', 'f4']);
  });

  it('replays on request, at the pace of the recording, and ends on the same result', async () => {
    render(replayOf(SIMULATED));
    const delays = replayDelays(SIMULATED.events, { speed: 1 });
    const reported = SIMULATED.events.findIndex((event) => event.type === 'finding');

    await replay();
    expect(phase()).toBe('running');
    expect(findingIds()).toEqual([]);
    expect(screen.queryByText(SUMMARY)).not.toBeInTheDocument();

    const until = (index: number) => delays.slice(0, index + 1).reduce((sum, delay) => sum + delay, 0);
    advance(until(reported) - 1);
    expect(findingIds()).toEqual([]);
    advance(1);
    expect(findingIds()).toEqual(['f4']);

    advance(until(delays.length - 1) - until(reported));
    expect(phase()).toBe('done');
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    expect(findingIds()).toEqual(['f1', 'f4']);
  });

  it('shows the rest at once with "Skip to results", and can be replayed again', async () => {
    render(replayOf(SIMULATED));
    await replay();
    advance(replayDelays(SIMULATED.events)[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Skip to results' }));
    expect(phase()).toBe('done');
    expect(findingIds()).toEqual(['f1', 'f4']);

    await replay();
    expect(phase()).toBe('running');
    expect(findingIds()).toEqual([]);
  });

  it('starts by itself only when a speed was asked for, and says how fast it goes', async () => {
    render(replayOf(SIMULATED, { autoplaySpeed: 2 }));
    await loaded();
    expect(phase()).toBe('running');
    expect(screen.getByText(/at 2x speed/)).toBeInTheDocument();
    const fast = replayDelays(SIMULATED.events, { speed: 2 });
    advance(fast.reduce((sum, delay) => sum + delay, 0));
    expect(phase()).toBe('done');
  });

  it('clamps the speed', async () => {
    render(replayOf(SIMULATED, { autoplaySpeed: 100 }));
    await loaded();
    expect(screen.getByText(/at 8x speed/)).toBeInTheDocument();
  });

  it('says once that a run was simulated, from the first moment of its replay to the end', async () => {
    render(replayOf(SIMULATED));
    const simulated = () => screen.getAllByText(/^Simulated\.?$/);
    expect(simulated()).toHaveLength(1);
    await replay();
    expect(phase()).toBe('running');
    expect(simulated()).toHaveLength(1);
  });

  it('shows the diff that was saved with a pull request review, also while it is played again', async () => {
    const recording = makeRecording(singleRun(), { target: PR, source: reviewedSource() });
    render(replayOf(recording, { kind: 'shared', demoFiles: null }));
    expect(screen.getByRole('tab', { name: 'Changes' })).toBeInTheDocument();
    await replay();
    expect(phase()).toBe('running');
    expect(screen.getByRole('tab', { name: 'Changes' })).toBeInTheDocument();
  });

  it('groups the findings of a pull request review by file when no diff was saved', () => {
    render(replayOf(makeRecording(singleRun(), { target: PR }), { kind: 'shared', demoFiles: null }));
    expect(screen.getByRole('tab', { name: 'Findings by file' })).toBeInTheDocument();
  });

  it('does not call a real run simulated', () => {
    render(replayOf(makeRecording(richRun())));
    expect(screen.queryByText(/^Simulated/)).not.toBeInTheDocument();
  });

  it('opens a finding from Activity', async () => {
    render(replayOf(makeRecording(richRun())));
    const tab = screen.getByRole('tab', { name: 'Activity' });
    fireEvent.click(tab);
    await act(() => vi.dynamicImportSettled()); // the tab loads what it shows
    const lanes = screen.getByRole('list', { name: 'Specialist reviewers' });
    fireEvent.click(within(lanes).getByRole('link', { name: 'Reported f4' }));
    expect(window.location.hash).toBe('#f4');
    expect(screen.queryByRole('list', { name: 'Specialist reviewers' })).not.toBeInTheDocument();
  });

  it('shows a failed run with its error, what it found, and who ran it', () => {
    const failed = makeRecording(stampRun([...SINGLE_INPUTS.slice(0, 8), failure()]));
    render(replayOf(failed));
    expect(phase()).toBe('failed');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('The AI provider did not answer in time');
    expect(findingIds()).toEqual(['f4']);
    // No `done` event names the reviewer; the recording does.
    expect(screen.getByText('claude-opus-5-5')).toBeInTheDocument();
  });

  it('does not tell a visitor to set a server variable, in the alert or in Activity', async () => {
    const message = 'GitHub API rate limit reached. Set GITHUB_TOKEN to raise it.';
    const failed = stampRun([...SINGLE_INPUTS.slice(0, 1), failure({ code: 'source_rate_limit', message })]);
    render(replayOf(makeRecording(failed)));
    expect(screen.getByRole('alert')).toHaveTextContent('GitHub is limiting requests from this server right now');
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    await act(() => vi.dynamicImportSettled());
    expect(screen.getByText('Run failed')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('GITHUB_TOKEN');
  });

  it('links a visitor to their own review', () => {
    render(replayOf(SIMULATED));
    expect(screen.getByRole('link', { name: 'Review your own code' })).toHaveAttribute('href', '/');
  });

  it('stops the replay when unmounted', async () => {
    const { unmount } = render(replayOf(SIMULATED, { autoplaySpeed: 1 }));
    await loaded();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['as saved', null],
    ['with a replay on load', 4],
  ])('has the whole result in its server HTML and hydrates without a mismatch (%s)', async (_case, autoplaySpeed) => {
    const element = replayOf(SIMULATED, { autoplaySpeed });
    const html = renderToString(element);
    expect(html).toContain(SUMMARY);
    expect(html).toContain(RICH_FINDINGS.f1.suggestion);

    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    const onRecoverableError = vi.fn();
    const consoleError = vi.spyOn(console, 'error');
    let root: Root | undefined;
    act(() => {
      root = hydrateRoot(container, element, { onRecoverableError });
    });
    expect(container.querySelector('[data-phase]')).toHaveAttribute('data-phase', 'done');
    await loaded();
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    expect(container.querySelector('[data-phase]')).toHaveAttribute(
      'data-phase',
      autoplaySpeed === null ? 'done' : 'running',
    );
    act(() => root?.unmount());
    container.remove();
  });

  it('says when the replay cannot be loaded, and keeps the result', async () => {
    vi.doMock('@/components/Replayer', () => {
      throw new Error('offline');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(replayOf(SIMULATED));
    await replay();
    expect(screen.getByRole('alert')).toHaveTextContent('The replay could not be loaded.');
    expect(phase()).toBe('done');
    expect(findingIds()).toEqual(['f1', 'f4']);
    vi.doUnmock('@/components/Replayer');
  });

  describe('the planted bugs of a demo', () => {
    const bug = { ...makeExample().bugs[0], file: RICH_FINDINGS.f1.file!, startLine: 23, endLine: 28 };
    const bugs = [bug, { ...bug, id: 'b2', startLine: 90, endLine: 91 }];
    const example = makeExample({ slug: 'js-jwt-decode', bugCount: 2, bugs });
    const planted = { count: 2, found: 1 };
    const row = () => screen.getByText('Planted bugs').closest('summary')!;
    const open = async () => {
      const details = row().closest('details')!;
      details.open = true;
      fireEvent(details, new Event('toggle'));
      await loaded();
      await act(() => vi.advanceTimersByTimeAsync(0));
      await loaded();
    };

    it('are counted from the start, and asked for only when the list is opened', async () => {
      const fetchMock = vi.fn(async () => Response.json({ examples: [example] }));
      vi.stubGlobal('fetch', fetchMock);
      render(replayOf(SIMULATED, { planted }));
      expect(row()).toHaveTextContent('Planted bugs 1 of 2 found'); // as in the server's HTML
      await loaded();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.queryByText(bug.title)).not.toBeInTheDocument();

      await open();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const items = within(screen.getByRole('list', { name: 'Planted bugs' })).getAllByRole('listitem');
      expect(items[0]).toHaveTextContent(bug.title);
      expect(items[0]).toHaveTextContent('Found as f1');
      expect(items[1]).toHaveTextContent('Missed');
      expect(row()).toHaveTextContent('1 of 2 found');

      // Not while it is played again, and closed after it.
      await replay();
      expect(screen.queryByText('Planted bugs')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Skip to results' }));
      expect(row()).toHaveTextContent('1 of 2 found');
      expect(screen.queryByRole('list', { name: 'Planted bugs' })).not.toBeInTheDocument();
    });

    it('say so when they cannot be loaded', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 500 })));
      render(replayOf(SIMULATED, { planted }));
      await open();
      expect(row().parentElement).toHaveTextContent('The list could not be loaded.');
    });
  });
});
