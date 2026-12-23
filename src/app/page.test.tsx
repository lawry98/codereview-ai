// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Home from '@/app/page';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import type { FindingWithId } from '@/core/review/schema';
import { encodeSseEvent, SSE_CONTENT_TYPE, SSE_HEARTBEAT_FRAME } from '@/lib/sse';
import { REVIEW_RUN_MESSAGES } from '@/lib/use-review-run';

const PR_URL = 'https://github.com/lawry98/codereview-ai/pull/1';
const SUMMARY = 'Simulated review (Mock provider, pattern heuristics only; not a real AI review): 1 issue found.';

/** Stamps and validates events exactly like a real run, so every fixture is a valid `RunEvent`. */
function stamp(inputs: RunEventInput[]): RunEvent[] {
  const events: RunEvent[] = [];
  const emitter = createRunEmitter('run-page-test', (event) => events.push(event), {
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  });
  for (const input of inputs) emitter.emit(input);
  return events;
}

const FINDING: FindingWithId = {
  id: 'f1',
  category: 'security',
  severity: 'critical',
  file: 'src/lib/run.ts',
  line: 3,
  endLine: null,
  issue: 'eval() on user input allows code execution',
  suggestion: 'Parse the input instead of evaluating it.',
  fixedCode: null,
};

const STEPS: RunEventInput[] = [
  { type: 'step_started', stepId: 'source', label: 'Fetching lawry98/codereview-ai#1', kind: 'tool' },
  { type: 'step_started', stepId: 'step-1', label: 'Step 1', kind: 'review' },
  { type: 'tool_call', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', input: {} },
  { type: 'tool_result', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', ok: true, summary: '3 changed files (+8 -8)' },
  { type: 'step_started', stepId: 'step-2', label: 'Step 2', kind: 'review' },
  { type: 'tool_call', stepId: 'step-2', callId: 'c2', name: 'report_finding', input: { file: FINDING.file } },
  { type: 'finding', finding: FINDING },
  { type: 'tool_result', stepId: 'step-2', callId: 'c2', name: 'report_finding', ok: true, summary: 'Recorded finding f1' },
];

const DONE: RunEventInput = {
  type: 'done',
  summary: SUMMARY,
  overallScore: 6,
  findingCount: 1,
  usage: { inputTokens: 1_200, outputTokens: 300 },
  provider: 'mock',
  model: 'mock-reviewer',
  simulated: true,
  durationMs: 40,
  stopReason: 'finished',
  steps: 2,
};

/** A streamed SSE body: one chunk per frame, plus a heartbeat, so parsing runs across chunks like a real stream. */
function sseBody(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
}

function sseResponse(frames: string[]): Response {
  return new Response(sseBody(frames), { status: 200, headers: { 'Content-Type': SSE_CONTENT_TYPE } });
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // jsdom does not implement scrolling.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function urlInput(): HTMLInputElement {
  return screen.getByLabelText('GitHub pull request or repository URL');
}

async function submitUrl(user: ReturnType<typeof userEvent.setup>, url: string) {
  await user.type(urlInput(), url);
  await user.click(screen.getByRole('button', { name: 'Review' }));
}

describe('Home page', () => {
  it('opens in GitHub URL mode and switches to the snippet editor', async () => {
    const user = userEvent.setup();
    render(<Home />);

    expect(screen.getByRole('button', { name: 'GitHub PR or repo' })).toHaveAttribute('aria-pressed', 'true');
    expect(urlInput()).toHaveAttribute('placeholder', 'https://github.com/owner/repo/pull/123');
    expect(screen.queryByText('Your Code')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Paste code' }));

    expect(screen.getByRole('button', { name: 'Paste code' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByLabelText('GitHub pull request or repository URL')).not.toBeInTheDocument();
    expect(screen.getByText('Your Code')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Analyze Code/ })).toBeDisabled();
    expect(await screen.findByPlaceholderText(/Paste your JavaScript code here/)).toBeInTheDocument();
  });

  it('keeps the snippet flow: analyses pasted code through /api/analyze', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          summary: 'Simulated review of the snippet.',
          overallScore: 7,
          improvedCode: null,
          findings: [],
          simulated: true,
          provider: 'mock',
          model: 'mock-reviewer',
          rateLimit: { limit: 10, remaining: 9 },
        },
        200,
      ),
    );
    render(<Home />);

    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    await user.type(await screen.findByPlaceholderText(/Paste your JavaScript code here/), 'eval(input)');
    await user.click(screen.getByRole('button', { name: /Analyze Code/ }));

    expect(await screen.findByText('Simulated review of the snippet.')).toBeInTheDocument();
    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe('/api/analyze');
    expect(JSON.parse(String(init?.body))).toEqual({ code: 'eval(input)', language: 'javascript' });
  });

  it('streams a URL review into the live timeline and ends with the Simulated summary', async () => {
    const user = userEvent.setup();
    const events = stamp([...STEPS, DONE]);
    const frames = events.map(encodeSseEvent);
    frames.splice(2, 0, SSE_HEARTBEAT_FRAME);
    fetchMock.mockResolvedValueOnce(sseResponse(frames));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe('/api/review');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ url: PR_URL });

    const steps = screen.getByRole('list', { name: 'Run steps' });
    expect(within(steps).getByText('Fetching lawry98/codereview-ai#1')).toBeInTheDocument();
    expect(within(steps).getByText('3 changed files (+8 -8)')).toBeInTheDocument();
    expect(within(steps).getAllByText(FINDING.issue).length).toBeGreaterThan(0);
    expect(screen.getByText('Simulated')).toBeInTheDocument();
    expect(screen.getByText('Finished')).toBeInTheDocument();
    expect(screen.getByText('lawry98/codereview-ai#1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('shows the message of a JSON error reply such as 429', async () => {
    const user = userEvent.setup();
    const message = 'Daily limit reached (10 reviews per day). Please try again tomorrow.';
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: message, limit: 10, remaining: 0 }, 429));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('region', { name: 'Review run' })).not.toBeInTheDocument();
  });

  it('shows inline validation for an invalid URL and never calls fetch', async () => {
    const user = userEvent.setup();
    render(<Home />);

    await submitUrl(user, 'https://gitlab.com/owner/repo');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Enter a GitHub pull request or repository URL');
    expect(urlInput()).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();

    // The message clears as soon as the input becomes valid.
    await user.clear(urlInput());
    await user.type(urlInput(), 'lawry98/codereview-ai');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(urlInput()).toHaveAttribute('aria-invalid', 'false');
  });

  it('starts a review from an example chip', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(sseResponse(stamp([...STEPS, DONE]).map(encodeSseEvent)));
    render(<Home />);

    await user.click(screen.getByRole('button', { name: /Example repo/ }));

    expect(urlInput()).toHaveValue('https://github.com/lawry98/codereview-ai');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      url: 'https://github.com/lawry98/codereview-ai',
    });
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
  });

  it('cancels a running review by aborting the request', async () => {
    const user = userEvent.setup();
    const encoder = new TextEncoder();
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce(async (_input, init) => {
      signal = init?.signal ?? undefined;
      const [first] = stamp(STEPS);
      // Sends one event, then stays open until the reader cancels it.
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(encodeSseEvent(first)));
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': SSE_CONTENT_TYPE } });
    });
    render(<Home />);

    await submitUrl(user, PR_URL);
    expect(await screen.findByText('Fetching lawry98/codereview-ai#1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reviewing/ })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled();
    // The partial run stays visible, marked as unfinished, without an error.
    expect(screen.getByText('Fetching lawry98/codereview-ai#1')).toBeInTheDocument();
    expect(screen.getByText(/ended before it finished/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('aborts the request when the page unmounts', async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_input, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    });
    const { unmount } = render(<Home />);

    await submitUrl(user, PR_URL);
    await waitFor(() => expect(signal).toBeDefined());
    unmount();

    expect(signal?.aborted).toBe(true);
  });

  it('shows one "Run interrupted" alert when the stream ends without a terminal event', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(sseResponse(stamp(STEPS).map(encodeSseEvent)));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByText('Run interrupted')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByText(`Details: ${REVIEW_RUN_MESSAGES.incomplete}`)).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows a malformed stream as an error', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(sseResponse(['event: done\ndata: {"type":"done"}\n\n']));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByRole('alert')).toHaveTextContent(REVIEW_RUN_MESSAGES.malformed);
  });

  it('shows a network failure as an error', async () => {
    const user = userEvent.setup();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByRole('alert')).toHaveTextContent(REVIEW_RUN_MESSAGES.network);
  });

  it('renders a terminal error event from the run without a second page alert', async () => {
    const user = userEvent.setup();
    const events = stamp([
      STEPS[0],
      { type: 'error', code: 'source_not_found', message: 'Repository or pull request not found.', retryable: false },
    ]);
    fetchMock.mockResolvedValueOnce(sseResponse(events.map(encodeSseEvent)));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByText('Repository or pull request not found.')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText(/^Details:/)).not.toBeInTheDocument();
  });

  it('keeps a URL run when switching modes and back', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(sseResponse(stamp([...STEPS, DONE]).map(encodeSseEvent)));
    render(<Home />);

    await submitUrl(user, PR_URL);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    expect(screen.queryByText(SUMMARY)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'GitHub PR or repo' }));
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
  });
});
