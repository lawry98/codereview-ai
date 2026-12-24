// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import RunReplay from '@/components/RunReplay';
import ShareLinkButton, { SHARE_LINK_MESSAGES } from '@/components/ShareLinkButton';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import { RunRecordingSchema, type RunRecording } from '@/core/runs/recording';
import { replayDelays } from '@/core/runs/replay';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn() } }));

const RECORDING_ID = 'demo-ts-sql-injection';

const INPUTS: RunEventInput[] = [
  { type: 'step_started', stepId: 'source', label: 'Fetching demo example', kind: 'tool' },
  { type: 'step_started', stepId: 'step-1', label: 'Step 1', kind: 'review' },
  { type: 'tool_call', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', input: {} },
  { type: 'tool_result', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', ok: true, summary: '2 changed files' },
  {
    type: 'finding',
    finding: {
      id: 'f1',
      category: 'security',
      severity: 'critical',
      file: 'src/routes/products.ts',
      line: 12,
      endLine: 14,
      issue: 'Search query is interpolated into SQL',
      suggestion: 'Use a parameterised query.',
      fixedCode: null,
    },
  },
  {
    type: 'done',
    summary: 'Simulated review: one security issue found.',
    overallScore: 4,
    findingCount: 1,
    usage: { inputTokens: 1200, outputTokens: 300 },
    provider: 'mock',
    model: 'mock-reviewer',
    simulated: true,
    durationMs: 1500,
    stopReason: 'finished',
    steps: 1,
  },
];

/** A valid simulated recording whose events are `gapSeconds` apart. */
function makeRecording(gapSeconds = 1): RunRecording {
  const events: RunEvent[] = [];
  let tick = 0;
  const emitter = createRunEmitter(RECORDING_ID, (event) => events.push(event), {
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++ * gapSeconds)),
  });
  for (const input of INPUTS) emitter.emit(input);
  return RunRecordingSchema.parse({
    v: 1,
    id: RECORDING_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    expiresAt: null,
    target: { kind: 'demo', slug: 'ts-sql-injection' },
    label: 'demo/ts-sql-injection',
    provider: 'mock',
    model: 'mock-reviewer',
    simulated: true,
    events,
  });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function stubClipboard(writeText: ((text: string) => Promise<void>) | null) {
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: writeText ? { writeText } : undefined,
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  Reflect.deleteProperty(window.navigator, 'clipboard');
});

describe('RunReplay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('plays the recorded events in order at the recording pace', () => {
    const recording = makeRecording();
    const delays = replayDelays(recording.events, { speed: 1 });
    render(<RunReplay recording={recording} />);

    expect(screen.getByText('Starting…')).toBeInTheDocument();
    expect(screen.queryByText('Fetching demo example')).not.toBeInTheDocument();

    advance(delays[0]);
    expect(screen.getByText('Fetching demo example')).toBeInTheDocument();
    expect(screen.queryByText('Step 1')).not.toBeInTheDocument();

    advance(delays[1]);
    expect(screen.getByText('Step 1')).toBeInTheDocument();
    expect(screen.queryByText(/Review finished/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show full run/i })).toBeEnabled();

    advance(delays.slice(2).reduce((sum, delay) => sum + delay, 0));
    expect(screen.getByText(/Review finished: score 4\/10, 1 finding/)).toBeInTheDocument();
    expect(screen.getByText('Simulated review: one security issue found.')).toBeInTheDocument();
    expect(screen.getByText('Finished')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show full run/i })).toBeDisabled();
  });

  it('"Show full run" renders every remaining event at once', () => {
    render(<RunReplay recording={makeRecording()} />);
    advance(replayDelays(makeRecording().events)[0]);
    expect(screen.queryByText('Step 1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /show full run/i }));

    expect(screen.getByText('Step 1')).toBeInTheDocument();
    // In the step's findings and in the result's category card.
    expect(screen.getAllByText('Search query is interpolated into SQL').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Review finished: score 4\/10, 1 finding/)).toBeInTheDocument();
    expect(screen.getByText('Simulated review: one security issue found.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show full run/i })).toBeDisabled();
  });

  it('"Replay again" starts the run over from the first event', () => {
    const recording = makeRecording();
    const delays = replayDelays(recording.events);
    render(<RunReplay recording={recording} />);
    fireEvent.click(screen.getByRole('button', { name: /show full run/i }));
    expect(screen.getByText(/Review finished/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /replay again/i }));
    expect(screen.queryByText(/Review finished/)).not.toBeInTheDocument();
    expect(screen.queryByText('Fetching demo example')).not.toBeInTheDocument();

    advance(delays[0]);
    expect(screen.getByText('Fetching demo example')).toBeInTheDocument();
    expect(screen.queryByText('Step 1')).not.toBeInTheDocument();
  });

  it('plays faster at a higher speed and clamps out-of-range speeds', () => {
    const recording = makeRecording(4);
    const { unmount } = render(<RunReplay recording={recording} speed={2} />);
    expect(screen.getByText('Playing at 2× speed')).toBeInTheDocument();
    const fast = replayDelays(recording.events, { speed: 2 });
    const normal = replayDelays(recording.events, { speed: 1 });
    expect(fast[1]).toBeLessThan(normal[1]);
    advance(fast[0] + fast[1]);
    expect(screen.getByText('Step 1')).toBeInTheDocument();
    unmount();

    render(<RunReplay recording={recording} speed={100} />);
    expect(screen.getByText('Playing at 8× speed')).toBeInTheDocument();
  });

  it('labels the recording and the simulated result, and offers its share link', () => {
    render(<RunReplay recording={makeRecording()} />);
    fireEvent.click(screen.getByRole('button', { name: /show full run/i }));

    expect(screen.getByText('Recorded run')).toBeInTheDocument();
    // The replay's own badge and the timeline's result badge.
    expect(screen.getAllByText('Simulated').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('demo/ts-sql-injection')).toBeInTheDocument();
    expect(screen.getByLabelText('Share link')).toHaveValue(`${window.location.origin}/r/${RECORDING_ID}`);
  });

  it('stops the replay when unmounted', () => {
    const { unmount } = render(<RunReplay recording={makeRecording()} />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hydrates its server-rendered markup without a mismatch', () => {
    const recording = makeRecording();
    const html = renderToString(<RunReplay recording={recording} />);
    // A browser with JavaScript on reads <noscript> content as raw text, so it must not hold HTML entities.
    const noscript = /<noscript>([^<]*)<\/noscript>/.exec(html);
    expect(noscript?.[1]).toMatch(/Turn on JavaScript/);
    expect(noscript?.[1]).not.toContain('&');

    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    const onRecoverableError = vi.fn();
    const consoleError = vi.spyOn(console, 'error');
    let root: Root | undefined;
    act(() => {
      root = hydrateRoot(container, <RunReplay recording={recording} />, { onRecoverableError });
    });

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    // Hydrated, then the replay started and the origin-qualified share link replaced the server's relative path.
    expect(within(container).getByText('Starting…')).toBeInTheDocument();
    expect(within(container).getByLabelText('Share link')).toHaveValue(`${window.location.origin}/r/${RECORDING_ID}`);

    act(() => root?.unmount());
    container.remove();
    consoleError.mockRestore();
  });
});

describe('ShareLinkButton', () => {
  const expectedUrl = () => `${window.location.origin}/r/${RECORDING_ID}`;

  it('shows the absolute share URL in a read-only field', () => {
    render(<ShareLinkButton shareId={RECORDING_ID} />);
    const input = screen.getByLabelText('Share link');
    expect(input).toHaveValue(expectedUrl());
    expect(input).toHaveAttribute('readonly');
  });

  it('copies the share URL with the Clipboard API and confirms with a toast', async () => {
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);
    render(<ShareLinkButton shareId={RECORDING_ID} />);

    fireEvent.click(screen.getByRole('button', { name: /copy link/i }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledWith(expectedUrl());
    expect(toast.success).toHaveBeenCalledWith(SHARE_LINK_MESSAGES.copied, { description: expectedUrl() });
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('encodes the id into the path', async () => {
    const writeText = vi.fn(async () => undefined);
    stubClipboard(writeText);
    render(<ShareLinkButton shareId="AbCdEfGhIjKlMnOpQrSt_-" />);

    fireEvent.click(screen.getByRole('button', { name: /copy link/i }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/r/AbCdEfGhIjKlMnOpQrSt_-`));
  });

  it.each([
    ['the Clipboard API is missing', null],
    ['the browser refuses the write', async () => Promise.reject(new Error('NotAllowedError'))],
  ])('selects the link for a manual copy when %s', async (_case, writeText) => {
    stubClipboard(writeText);
    render(<ShareLinkButton shareId={RECORDING_ID} />);
    const input = screen.getByLabelText<HTMLInputElement>('Share link');

    fireEvent.click(screen.getByRole('button', { name: /copy link/i }));

    await waitFor(() => expect(toast.info).toHaveBeenCalledTimes(1));
    expect(toast.info).toHaveBeenCalledWith(SHARE_LINK_MESSAGES.manual, {
      description: SHARE_LINK_MESSAGES.manualHint,
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(expectedUrl().length);
  });
});
