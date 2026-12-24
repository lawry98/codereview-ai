// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Home from '@/app/page';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import type { FindingWithId } from '@/core/review/schema';
import { RUN_RECORDING_VERSION, RunRecordingSchema, type RunRecording } from '@/core/runs/recording';
import {
  ANALYZE_ENDPOINT,
  CREDITS_ENDPOINT,
  CREDITS_LIMIT_HEADER,
  CREDITS_REMAINING_HEADER,
  DEMO_EXAMPLES_ENDPOINT,
  REVIEW_ENDPOINT,
  runEndpoint,
  SHARE_ID_HEADER,
  type CreditsErrorBody,
  type CreditsStatusBody,
} from '@/lib/run-protocol';
import { encodeSseEvent, SSE_CONTENT_TYPE, SSE_HEARTBEAT_FRAME } from '@/lib/sse';
import { REVIEW_RUN_MESSAGES } from '@/lib/use-review-run';

const PR_URL = 'https://github.com/lawry98/codereview-ai/pull/1';
const SUMMARY = 'Simulated review (Mock provider, pattern heuristics only; not a real AI review): 1 issue found.';

/** Stamps and validates events exactly like a real run, so every fixture is a valid `RunEvent`. */
function stamp(inputs: RunEventInput[], runId = 'run-page-test'): RunEvent[] {
  const events: RunEvent[] = [];
  const emitter = createRunEmitter(runId, (event) => events.push(event), {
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

const EXAMPLE: DemoExampleSummary = {
  slug: 'ts-sql-injection',
  title: 'SQL injection in a search endpoint',
  summary: 'Adds a product search endpoint to a TypeScript API.',
  languages: ['typescript'],
  categories: ['security'],
  bugCount: 1,
  bugs: [
    {
      id: 'b1',
      file: 'src/search.ts',
      startLine: 10,
      endLine: 12,
      category: 'security',
      severity: 'critical',
      title: 'Search term concatenated into SQL',
      explanation: 'The query string is interpolated into the SQL text.',
    },
  ],
  recordingId: 'demo-ts-sql-injection',
  recordingSimulated: true,
  recordingMode: 'multi-agent',
};

const UNRECORDED_EXAMPLE: DemoExampleSummary = {
  ...EXAMPLE,
  slug: 'py-off-by-one',
  title: 'Off-by-one in pagination',
  languages: ['python'],
  categories: ['bug'],
  bugs: [],
  bugCount: 0,
  recordingId: null,
  recordingSimulated: null,
  recordingMode: null,
};

const RECORDING: RunRecording = RunRecordingSchema.parse({
  v: RUN_RECORDING_VERSION,
  id: 'demo-ts-sql-injection',
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt: null,
  target: null,
  label: EXAMPLE.title,
  provider: 'mock',
  model: 'mock-reviewer',
  simulated: true,
  events: stamp([...STEPS, DONE], 'demo-ts-sql-injection'),
});

const SHARE_ID = 'Zx8kQ2mN7pL4vR9sT1wY';
const BYOK_KEY = 'sk-ant-test-key-0123456789abcdef';

function creditsStatus(remaining: number): CreditsStatusBody {
  return { limit: 3, remaining, globalLimit: 100, globalRemaining: 90, resetAt: '2026-01-02T00:00:00.000Z' };
}

const CREDITS_REPLY: CreditsErrorBody = {
  error: 'No free live runs left today (3 per visitor). They reset at midnight UTC; add your own API key to keep going.',
  code: 'credits_exhausted',
  scope: 'visitor',
  resetAt: '2026-01-02T00:00:00.000Z',
  byokAccepted: true,
};

/** Every request the page makes goes through `fetch`; read-only endpoints answer from fixtures, the rest from `apiMock`. */
const fetchMock = vi.fn<typeof fetch>();
/** `POST REVIEW_ENDPOINT` and `POST ANALYZE_ENDPOINT`: one queued response per test step. */
const apiMock = vi.fn<typeof fetch>();
let creditsBody: CreditsStatusBody = creditsStatus(3);
let examples: DemoExampleSummary[] = [EXAMPLE, UNRECORDED_EXAMPLE];

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
}

beforeEach(() => {
  fetchMock.mockReset();
  apiMock.mockReset();
  creditsBody = creditsStatus(3);
  examples = [EXAMPLE, UNRECORDED_EXAMPLE];
  fetchMock.mockImplementation(async (input, init) => {
    const url = requestUrl(input);
    if (url === DEMO_EXAMPLES_ENDPOINT) return jsonResponse({ examples }, 200);
    if (url === CREDITS_ENDPOINT) return jsonResponse(creditsBody, 200);
    if (url === runEndpoint(RECORDING.id)) return jsonResponse(RECORDING, 200);
    if (url.startsWith('/api/runs/')) return jsonResponse({ error: 'Run not found' }, 404);
    return apiMock(input, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  // jsdom does not implement scrolling.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function callsTo(endpoint: string) {
  return fetchMock.mock.calls.filter(([input]) => requestUrl(input) === endpoint);
}

function sentBody(call: Parameters<typeof fetch>): unknown {
  return JSON.parse(String(call[1]?.body));
}

function urlInput(): HTMLInputElement {
  return screen.getByLabelText('GitHub pull request or repository URL');
}

async function openGithubMode(user: ReturnType<typeof userEvent.setup>) {
  if (screen.queryByLabelText('GitHub pull request or repository URL')) return;
  await user.click(screen.getByRole('button', { name: 'GitHub PR or repo' }));
}

async function submitUrl(user: ReturnType<typeof userEvent.setup>, url: string) {
  await openGithubMode(user);
  await user.type(urlInput(), url);
  await user.click(screen.getByRole('button', { name: 'Review' }));
}

function creditsNotice(): HTMLElement {
  const panel = screen.getByRole('region', { name: 'Free runs and API key' });
  const notice = within(panel)
    .getAllByRole('status')
    .find((element) => element.getAttribute('aria-live') === 'polite' && element.hasAttribute('data-tone'));
  if (!notice) throw new Error('credits notice not found');
  return notice;
}

async function exampleCard(): Promise<HTMLElement> {
  const gallery = await screen.findByRole('list', { name: 'Demo examples' });
  const heading = within(gallery).getByRole('heading', { name: EXAMPLE.title });
  const card = heading.closest('li');
  if (!card) throw new Error('example card not found');
  return card;
}

async function applyKey(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Use your own API key/ }));
  await user.type(screen.getByLabelText('API key'), BYOK_KEY);
  await user.click(screen.getByRole('button', { name: 'Use key' }));
}

describe('Home page', () => {
  it('opens on the example gallery and switches to GitHub URL and snippet modes', async () => {
    const user = userEvent.setup();
    render(<Home />);

    expect(screen.getByRole('button', { name: 'Try an example' })).toHaveAttribute('aria-pressed', 'true');
    const card = await exampleCard();
    expect(within(card).getByText('Simulated recording')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Watch recorded run/ })).toBeEnabled();
    expect(within(card).getByRole('button', { name: /Run live/ })).toHaveAccessibleDescription('Uses 1 free run');
    expect(screen.getByRole('heading', { name: UNRECORDED_EXAMPLE.title })).toBeInTheDocument();
    expect(await within(creditsNotice()).findByText('3 of 3 free live runs left today')).toBeInTheDocument();
    expect(callsTo(DEMO_EXAMPLES_ENDPOINT)).toHaveLength(1);
    expect(screen.queryByLabelText('GitHub pull request or repository URL')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'GitHub PR or repo' }));

    expect(screen.getByRole('button', { name: 'GitHub PR or repo' })).toHaveAttribute('aria-pressed', 'true');
    expect(urlInput()).toHaveAttribute('placeholder', 'https://github.com/owner/repo/pull/123');
    expect(screen.queryByRole('list', { name: 'Demo examples' })).not.toBeInTheDocument();
    expect(screen.queryByText('Your Code')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Paste code' }));

    expect(screen.getByRole('button', { name: 'Paste code' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByLabelText('GitHub pull request or repository URL')).not.toBeInTheDocument();
    expect(screen.getByText('Your Code')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Analyze Code/ })).toBeDisabled();
    expect(await screen.findByPlaceholderText(/Paste your JavaScript code here/)).toBeInTheDocument();

    // Switching back reuses the loaded examples.
    await user.click(screen.getByRole('button', { name: 'Try an example' }));
    expect(await exampleCard()).toBeInTheDocument();
    expect(callsTo(DEMO_EXAMPLES_ENDPOINT)).toHaveLength(1);
  });

  it('replays a recorded example with a "Recorded run" caption and a share link to /r/demo-<slug>', async () => {
    const user = userEvent.setup();
    render(<Home />);

    await user.click(within(await exampleCard()).getByRole('button', { name: /Watch recorded run/ }));

    // The share link appears as soon as playback starts; "Show full run" then flushes the paced replay.
    const link = await screen.findByLabelText('Share link');
    expect(link).toHaveValue(`${window.location.origin}/r/demo-ts-sql-injection`);
    await user.click(screen.getByRole('button', { name: 'Show full run' }));

    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(callsTo(runEndpoint(RECORDING.id))).toHaveLength(1);
    expect(apiMock).not.toHaveBeenCalled();

    const timeline = screen.getByRole('region', { name: 'Review run' });
    expect(within(timeline).getByText(EXAMPLE.title)).toBeInTheDocument();
    expect(within(timeline).getByText('Fetching lawry98/codereview-ai#1')).toBeInTheDocument();
    expect(within(timeline).getByText('Finished')).toBeInTheDocument();
    expect(screen.getByText('Recorded run')).toBeInTheDocument();
    expect(screen.getAllByText('Simulated').length).toBeGreaterThan(0);
    expect(screen.getByText('Produced by the deterministic Mock provider, not a real AI model.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show full run' })).toBeDisabled();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    // Replays never use a free run, so the credits are not re-read.
    expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(1);
  });

  it('explains why an example has no recorded run', async () => {
    render(<Home />);

    const gallery = await screen.findByRole('list', { name: 'Demo examples' });
    const card = within(gallery).getByRole('heading', { name: UNRECORDED_EXAMPLE.title }).closest('li');
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByRole('button', { name: /Watch recorded run/ })).toBeDisabled();
    expect(within(card as HTMLElement).getByText('No recorded run yet: try it live instead.')).toBeInTheDocument();
  });

  it('shows a missing recording as an error', async () => {
    const user = userEvent.setup();
    examples = [{ ...EXAMPLE, recordingId: 'demo-gone' }];
    render(<Home />);

    await user.click(within(await exampleCard()).getByRole('button', { name: /Watch recorded run/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(REVIEW_RUN_MESSAGES.runNotFound);
  });

  it('runs an example live: POSTs { demo } without a key, links the saved run and re-reads the credits', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(
      new Response(sseBody(stamp([...STEPS, DONE]).map(encodeSseEvent)), {
        status: 200,
        headers: {
          'Content-Type': SSE_CONTENT_TYPE,
          [SHARE_ID_HEADER]: SHARE_ID,
          [CREDITS_REMAINING_HEADER]: '2',
          [CREDITS_LIMIT_HEADER]: '3',
        },
      }),
    );
    render(<Home />);
    expect(await within(creditsNotice()).findByText('3 of 3 free live runs left today')).toBeInTheDocument();
    creditsBody = creditsStatus(2);

    await user.click(within(await exampleCard()).getByRole('button', { name: /Run live/ }));

    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledTimes(1);
    const [endpoint, init] = apiMock.mock.calls[0];
    expect(endpoint).toBe(REVIEW_ENDPOINT);
    expect(init?.method).toBe('POST');
    expect(sentBody(apiMock.mock.calls[0])).toEqual({ demo: 'ts-sql-injection' });

    const timeline = screen.getByRole('region', { name: 'Review run' });
    expect(within(timeline).getByText(EXAMPLE.title)).toBeInTheDocument();
    expect(screen.queryByText('Recorded run')).not.toBeInTheDocument();
    expect(await screen.findByLabelText('Share link')).toHaveValue(`${window.location.origin}/r/${SHARE_ID}`);
    await waitFor(() => expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(2));
    expect(await within(creditsNotice()).findByText('2 of 3 free live runs left today')).toBeInTheDocument();
  });

  it('stops a live example run from the run panel', async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | undefined;
    apiMock.mockImplementationOnce(async (_input, init) => {
      signal = init?.signal ?? undefined;
      const [first] = stamp(STEPS);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(encodeSseEvent(first)));
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': SSE_CONTENT_TYPE } });
    });
    render(<Home />);

    const card = await exampleCard();
    await user.click(within(card).getByRole('button', { name: /Run live/ }));
    expect(await screen.findByText('Fetching lawry98/codereview-ai#1')).toBeInTheDocument();
    // One live run at a time: the gallery's run buttons wait for it.
    expect(within(card).getByRole('button', { name: /Run live/ })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Stop run' }));

    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Stop run' })).not.toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Run live/ })).toBeEnabled();
    expect(screen.getByText(/ended before it finished/)).toBeInTheDocument();
    await waitFor(() => expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(2));
  });

  it('sends the visitor key with live runs only once applied, and never renders or stores it', async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    apiMock.mockResolvedValueOnce(sseResponse(stamp([...STEPS, DONE]).map(encodeSseEvent)));
    apiMock.mockResolvedValueOnce(sseResponse(stamp([...STEPS, DONE]).map(encodeSseEvent)));
    render(<Home />);

    await applyKey(user);

    expect(within(creditsNotice()).getByText('Using your own key: free runs are not used')).toBeInTheDocument();
    const card = await exampleCard();
    expect(within(card).getByRole('button', { name: /Run live/ })).toHaveAccessibleDescription('Uses your API key');
    expect(document.body.innerHTML).not.toContain(BYOK_KEY);

    await user.click(within(card).getByRole('button', { name: /Run live/ }));
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[0])).toEqual({
      demo: 'ts-sql-injection',
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
    });

    // GitHub runs carry the key too; after "Forget key" nothing is sent.
    await submitUrl(user, PR_URL);
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    expect(sentBody(apiMock.mock.calls[1])).toEqual({ url: PR_URL, byok: { provider: 'anthropic', apiKey: BYOK_KEY } });

    await user.click(screen.getByRole('button', { name: 'Forget key' }));
    expect(screen.getByRole('button', { name: /Use your own API key/ })).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(BYOK_KEY);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(BYOK_KEY);
    setItem.mockRestore();
  });

  it('shows the credits reply of a live example run and points to BYOK and recorded runs', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(jsonResponse(CREDITS_REPLY, 429));
    render(<Home />);

    await user.click(within(await exampleCard()).getByRole('button', { name: /Run live/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(CREDITS_REPLY.error);
    const notice = creditsNotice();
    expect(within(notice).getByText('No free live runs left today.')).toBeInTheDocument();
    expect(notice).toHaveTextContent(/your own API key/);
    expect(notice).toHaveTextContent(/recorded run/);
    expect(within(await exampleCard()).getByRole('button', { name: /Run live/ })).toHaveAccessibleDescription(
      'No free runs left today: add your API key',
    );
    expect(screen.queryByRole('region', { name: 'Review run' })).not.toBeInTheDocument();
    await waitFor(() => expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(2));
  });

  it('keeps the snippet flow: analyses pasted code through /api/analyze', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(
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
    const [endpoint, init] = apiMock.mock.calls[0];
    expect(endpoint).toBe(ANALYZE_ENDPOINT);
    expect(JSON.parse(String(init?.body))).toEqual({ code: 'eval(input)', language: 'javascript' });
    await waitFor(() => expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(2));
  });

  it('sends the visitor key with a snippet analysis once applied', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(
      jsonResponse(
        {
          summary: 'Review of the snippet.',
          overallScore: 8,
          improvedCode: null,
          findings: [],
          simulated: false,
          provider: 'anthropic',
          model: 'claude-test',
        },
        200,
      ),
    );
    render(<Home />);

    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    await applyKey(user);
    await user.type(await screen.findByPlaceholderText(/Paste your JavaScript code here/), 'eval(input)');
    await user.click(screen.getByRole('button', { name: /Analyze Code/ }));

    expect(await screen.findByText('Review of the snippet.')).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[0])).toEqual({
      code: 'eval(input)',
      language: 'javascript',
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
    });
    expect(document.body.innerHTML).not.toContain(BYOK_KEY);
  });

  it('shows the credits reply of a snippet analysis', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(jsonResponse(CREDITS_REPLY, 429));
    render(<Home />);

    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    await user.type(await screen.findByPlaceholderText(/Paste your JavaScript code here/), 'eval(input)');
    await user.click(screen.getByRole('button', { name: /Analyze Code/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(CREDITS_REPLY.error);
    expect(within(creditsNotice()).getByText('No free live runs left today.')).toBeInTheDocument();
  });

  it('streams a URL review into the live timeline and ends with the Simulated summary', async () => {
    const user = userEvent.setup();
    const events = stamp([...STEPS, DONE]);
    const frames = events.map(encodeSseEvent);
    frames.splice(2, 0, SSE_HEARTBEAT_FRAME);
    apiMock.mockResolvedValueOnce(sseResponse(frames));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledTimes(1);
    const [endpoint, init] = apiMock.mock.calls[0];
    expect(endpoint).toBe(REVIEW_ENDPOINT);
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

  it('shows the message of a JSON error reply such as a generic 429', async () => {
    const user = userEvent.setup();
    const message = 'Daily limit reached (10 reviews per day). Please try again tomorrow.';
    apiMock.mockResolvedValueOnce(jsonResponse({ error: message, limit: 10, remaining: 0 }, 429));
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
    expect(apiMock).not.toHaveBeenCalled();

    // The message clears as soon as the input becomes valid.
    await user.clear(urlInput());
    await user.type(urlInput(), 'lawry98/codereview-ai');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(urlInput()).toHaveAttribute('aria-invalid', 'false');
  });

  it('starts a review from an example chip', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(sseResponse(stamp([...STEPS, DONE]).map(encodeSseEvent)));
    render(<Home />);

    await openGithubMode(user);
    await user.click(screen.getByRole('button', { name: /Example repo/ }));

    expect(urlInput()).toHaveValue('https://github.com/lawry98/codereview-ai');
    expect(JSON.parse(String(apiMock.mock.calls[0][1]?.body))).toEqual({
      url: 'https://github.com/lawry98/codereview-ai',
    });
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
  });

  it('cancels a running review by aborting the request', async () => {
    const user = userEvent.setup();
    const encoder = new TextEncoder();
    let signal: AbortSignal | undefined;
    apiMock.mockImplementationOnce(async (_input, init) => {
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
    apiMock.mockImplementationOnce((_input, init) => {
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
    apiMock.mockResolvedValueOnce(sseResponse(stamp(STEPS).map(encodeSseEvent)));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByText('Run interrupted')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByText(`Details: ${REVIEW_RUN_MESSAGES.incomplete}`)).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows a malformed stream as an error', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(sseResponse(['event: done\ndata: {"type":"done"}\n\n']));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByRole('alert')).toHaveTextContent(REVIEW_RUN_MESSAGES.malformed);
  });

  it('shows a network failure as an error', async () => {
    const user = userEvent.setup();
    apiMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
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
    apiMock.mockResolvedValueOnce(sseResponse(events.map(encodeSseEvent)));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByText('Repository or pull request not found.')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByText(/^Details:/)).not.toBeInTheDocument();
  });

  it('keeps a URL run when switching modes and back', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(sseResponse(stamp([...STEPS, DONE]).map(encodeSseEvent)));
    render(<Home />);

    await submitUrl(user, PR_URL);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    expect(screen.queryByText(SUMMARY)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'GitHub PR or repo' }));
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
  });
});

describe('Home page: multi-agent review', () => {
  const MULTI_AGENT_NOTE =
    'For live runs: four specialists review in parallel, then a verifier checks each finding. More thorough, but it ' +
    'takes longer; same limits and still one free run. Sandbox proofs only when the server has a sandbox.';
  const SIMULATED_RUN_NOTE = 'Produced by the deterministic Mock provider, not a real AI model.';

  function multiAgentSwitch(): HTMLElement {
    return screen.getByRole('switch', { name: 'Multi-agent review' });
  }

  function liveRunResponse(): Response {
    return sseResponse(stamp([...STEPS, DONE]).map(encodeSseEvent));
  }

  /** Clicks "Run live" on the example card once no other live run is in flight, then waits for the request. */
  async function runExampleLive(user: ReturnType<typeof userEvent.setup>, calls: number) {
    const runLive = within(await exampleCard()).getByRole('button', { name: /Run live/ });
    await waitFor(() => expect(runLive).toBeEnabled());
    await user.click(runLive);
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(calls));
  }

  it('offers a labelled switch, off by default, with an honest one-line explanation', async () => {
    render(<Home />);
    await exampleCard();

    const toggle = multiAgentSwitch();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAccessibleDescription(MULTI_AGENT_NOTE);
    // No measured claim (no percentages or "x times" figures) in the explanation.
    expect(MULTI_AGENT_NOTE).not.toMatch(/\d+(\.\d+)?\s*(%|x\b|times)/);
    expect(screen.getByText(MULTI_AGENT_NOTE)).toBeInTheDocument();
  });

  it('sends no mode by default and mode "multi-agent" once switched on, for gallery and URL runs', async () => {
    const user = userEvent.setup();
    apiMock.mockImplementation(async () => liveRunResponse());
    render(<Home />);

    // Default: the single-agent body, unchanged.
    await runExampleLive(user, 1);
    expect(sentBody(apiMock.mock.calls[0])).toEqual({ demo: 'ts-sql-injection' });

    await user.click(multiAgentSwitch());
    expect(multiAgentSwitch()).toHaveAttribute('aria-checked', 'true');
    await runExampleLive(user, 2);
    expect(sentBody(apiMock.mock.calls[1])).toEqual({ demo: 'ts-sql-injection', mode: 'multi-agent' });

    // The same switch applies to URL runs, and the form shows the mode next to Review.
    await openGithubMode(user);
    expect(multiAgentSwitch()).toHaveAttribute('aria-checked', 'true');
    const review = screen.getByRole('button', { name: 'Review' });
    expect(review).toHaveAccessibleDescription('Runs as a multi-agent review.');
    await waitFor(() => expect(review).toBeEnabled());
    await user.type(urlInput(), PR_URL);
    await user.click(review);
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(3));
    expect(sentBody(apiMock.mock.calls[2])).toEqual({ url: PR_URL, mode: 'multi-agent' });

    // Example chips too.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: /Example repo/ }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(4));
    expect(sentBody(apiMock.mock.calls[3])).toEqual({
      url: 'https://github.com/lawry98/codereview-ai',
      mode: 'multi-agent',
    });

    // Switched off again: no mode, and the form drops its note.
    await user.click(multiAgentSwitch());
    expect(multiAgentSwitch()).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByText('Runs as a multi-agent review.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).not.toHaveAccessibleDescription();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(5));
    expect(sentBody(apiMock.mock.calls[4])).toEqual({ url: 'https://github.com/lawry98/codereview-ai' });
    expect(apiMock.mock.calls.every(([input]) => requestUrl(input) === REVIEW_ENDPOINT)).toBe(true);
  });

  it('toggles from the keyboard and from its label', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await exampleCard();

    const toggle = multiAgentSwitch();
    toggle.focus();
    expect(toggle).toHaveFocus();
    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(screen.getByText('Multi-agent review', { selector: 'label' }));
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    // Reachable with Tab from the control before it (the BYOK panel's toggle).
    toggle.blur();
    screen.getByRole('button', { name: /Use your own API key/ }).focus();
    await user.tab();
    expect(toggle).toHaveFocus();
  });

  it('is not persisted and does not apply to snippet analyses or replays', async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    apiMock.mockResolvedValueOnce(
      jsonResponse(
        {
          summary: 'Simulated review of the snippet.',
          overallScore: 7,
          improvedCode: null,
          findings: [],
          simulated: true,
          provider: 'mock',
          model: 'mock-reviewer',
        },
        200,
      ),
    );
    const { unmount } = render(<Home />);
    await exampleCard();
    await user.click(multiAgentSwitch());

    // A replay plays the recording: no review request, whatever the switch says; it stays labelled Simulated.
    await user.click(within(await exampleCard()).getByRole('button', { name: /Watch recorded run/ }));
    await user.click(await screen.findByRole('button', { name: 'Show full run' }));
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(screen.getByText('Recorded run')).toBeInTheDocument();
    expect(screen.getByText(SIMULATED_RUN_NOTE)).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();

    // Snippet mode has no switch and its body never carries a mode.
    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    expect(screen.queryByRole('switch', { name: 'Multi-agent review' })).not.toBeInTheDocument();
    await user.type(await screen.findByPlaceholderText(/Paste your JavaScript code here/), 'eval(input)');
    await user.click(screen.getByRole('button', { name: /Analyze Code/ }));
    expect(await screen.findByText('Simulated review of the snippet.')).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[0])).toEqual({ code: 'eval(input)', language: 'javascript' });

    // Back in a live mode the choice is still on for this page view...
    await user.click(screen.getByRole('button', { name: 'Try an example' }));
    expect(multiAgentSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).toBe('');
    expect(window.location.search).toBe('');
    setItem.mockRestore();

    // ...but a fresh page starts single-agent again.
    unmount();
    render(<Home />);
    await exampleCard();
    expect(multiAgentSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it('sends the visitor key with a multi-agent run and still never renders or stores it', async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    apiMock.mockImplementation(async () => liveRunResponse());
    render(<Home />);

    await applyKey(user);
    await user.click(multiAgentSwitch());
    await runExampleLive(user, 1);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();

    expect(sentBody(apiMock.mock.calls[0])).toEqual({
      demo: 'ts-sql-injection',
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
      mode: 'multi-agent',
    });
    expect(document.body.innerHTML).not.toContain(BYOK_KEY);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(BYOK_KEY);
    setItem.mockRestore();
  });

  it('badges multi-agent recordings in the gallery', async () => {
    render(<Home />);

    const card = await exampleCard();
    expect(within(card).getByText('Multi-agent')).toBeInTheDocument();
    expect(within(card).getByText('Simulated recording')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Watch recorded run/ })).toHaveAccessibleDescription(
      'Simulated recording Multi-agent',
    );

    const gallery = screen.getByRole('list', { name: 'Demo examples' });
    const unrecorded = within(gallery).getByRole('heading', { name: UNRECORDED_EXAMPLE.title }).closest('li');
    expect(unrecorded).not.toBeNull();
    expect(within(unrecorded as HTMLElement).queryByText('Multi-agent')).not.toBeInTheDocument();
  });

  it('shows no badge for a single-agent recording', async () => {
    examples = [{ ...EXAMPLE, recordingMode: 'single-agent' }];
    render(<Home />);

    const card = await exampleCard();
    expect(within(card).queryByText('Multi-agent')).not.toBeInTheDocument();
    expect(within(card).getByText('Simulated recording')).toBeInTheDocument();
  });
});
