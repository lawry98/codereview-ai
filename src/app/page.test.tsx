// @vitest-environment jsdom
import { act, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Home from '@/app/page';
// The page loads these on demand. Here they are there from the start, so no test has to wait for them.
import '@/components/launch/AccountStart';
import '@/components/launch/ServerSentence';
import '@/test/loaded-review';
import { peekPendingStart, requestStart, takePendingStart } from '@/components/launch/pending-start';
import { forgetReviewMemory, forgetSavedRun } from '@/components/launch/review-memory';
import { forgetServerInfo, HEALTH_ENDPOINT } from '@/components/launch/use-server-info';
import { SNIPPET_SAMPLE } from '@/components/launch/snippet-sample';
import Header from '@/components/shell/Header';
import { resetDemoSources } from '@/components/source/use-demo-source';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import type { FindingWithId } from '@/core/review/schema';
import { RUN_RECORDING_VERSION, RunRecordingSchema, type RunRecording } from '@/core/runs/recording';
import { PHONE_QUERY } from '@/hooks/use-media-query';
import type { DemoSourceBody } from '@/lib/demo-source';
import { SESSION_ENDPOINT, SIGNED_IN_COOKIE, type Viewer } from '@/lib/account-protocol';
import { openAddressOfEntry } from '@/lib/history-place';
import {
  ANALYZE_ENDPOINT,
  CREDITS_ENDPOINT,
  CREDITS_LIMIT_HEADER,
  CREDITS_REMAINING_HEADER,
  DEMO_EXAMPLES_ENDPOINT,
  demoSourceEndpoint,
  REVIEW_ENDPOINT,
  runEndpoint,
  SHARE_ID_HEADER,
  type CreditsErrorBody,
  type CreditsStatusBody,
  type SavedFrame,
} from '@/lib/run-protocol';
import { encodeSseEvent, encodeSseFrame, SSE_CONTENT_TYPE, SSE_HEARTBEAT_FRAME } from '@/lib/sse';
import { START_TITLE } from '@/lib/page-titles';
import { setClientSession } from '@/lib/session-client';
import { REVIEW_RUN_MESSAGES } from '@/lib/use-review-run';
import { reviewedSource } from '@/test/run-fixtures';

vi.mock('next/navigation', () => import('@/test/navigation'));
vi.mock('next/link', async () => ({ default: (await import('@/test/navigation')).Link }));
/** Leaves this page, which jsdom cannot do. */
vi.mock('@/lib/history-place', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/history-place')>()),
  openAddressOfEntry: vi.fn(),
}));

// Most waits here are for a review that streams in and is drawn, and the page itself gives the server half a second to
// refuse pasted code. On a busy machine that takes longer than the second that `findBy` and `waitFor` allow by default.
configure({ asyncUtilTimeout: 4_000 });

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

/** What the demo source route answers for `slug`. */
function sourceBody(slug: string, title: string): DemoSourceBody {
  return {
    slug,
    pr: { title, description: '' },
    files: [
      {
        path: 'src/search.ts',
        previousPath: null,
        status: 'modified',
        additions: 1,
        deletions: 0,
        patch: '@@ -1,2 +1,3 @@\n import { db } from "./db";\n+export const search = (q) => db.query(q);\n export default db;',
        head: 'import { db } from "./db";\nexport const search = (q) => db.query(q);\nexport default db;\n',
      },
    ],
  };
}
const PR_TITLE = 'Add product search endpoint';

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

/** Every request the page makes goes through `fetch`; read-only endpoints answer from fixtures, reviews from `apiMock`. */
const fetchMock = vi.fn<typeof fetch>();
/** `POST REVIEW_ENDPOINT` and `POST ANALYZE_ENDPOINT`: one queued response per test step. */
const apiMock = vi.fn<typeof fetch>();
let creditsBody: CreditsStatusBody = creditsStatus(3);
let examples: DemoExampleSummary[] = [EXAMPLE, UNRECORDED_EXAMPLE];
/** Null: the route cannot be read, which must make no difference to anything else. */
let healthBody: object | null = null;

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
}

beforeEach(() => {
  fetchMock.mockReset();
  apiMock.mockReset();
  vi.mocked(openAddressOfEntry).mockReset();
  creditsBody = creditsStatus(3);
  examples = [EXAMPLE, UNRECORDED_EXAMPLE];
  healthBody = null;
  fetchMock.mockImplementation(async (input, init) => {
    const url = requestUrl(input);
    if (url === DEMO_EXAMPLES_ENDPOINT) return jsonResponse({ examples }, 200);
    if (url === demoSourceEndpoint(EXAMPLE.slug)) return jsonResponse(sourceBody(EXAMPLE.slug, PR_TITLE), 200);
    if (url === demoSourceEndpoint(UNRECORDED_EXAMPLE.slug)) {
      return jsonResponse(sourceBody(UNRECORDED_EXAMPLE.slug, 'Paginate the listing'), 200);
    }
    if (url === CREDITS_ENDPOINT) return jsonResponse(creditsBody, 200);
    if (url === HEALTH_ENDPOINT) return jsonResponse(healthBody, healthBody === null ? 404 : 200);
    if (url === runEndpoint(RECORDING.id)) return jsonResponse(RECORDING, 200);
    if (url.startsWith('/api/runs/')) return jsonResponse({ error: 'Run not found' }, 404);
    // Asked when the page is idle, so at any time: it must never take the answer that waits for a review.
    if (url === SESSION_ENDPOINT) return jsonResponse({ error: 'Not found' }, 404);
    if (url === REVIEW_ENDPOINT || url === ANALYZE_ENDPOINT) return apiMock(input, init);
    throw new Error(`No answer for ${url} in this test file.`);
  });
  vi.stubGlobal('fetch', fetchMock);
  // jsdom does not implement scrolling.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetDemoSources();
  forgetReviewMemory();
  forgetServerInfo();
  setClientSession({ state: 'unknown' }); // also ends its next try, which would come during another test
  takePendingStart();
  window.history.replaceState(null, '', '/');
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

type User = ReturnType<typeof userEvent.setup>;

/**
 * Fills a field in one go, as pasting does. Every key draws the whole page again, so typing an address costs more than
 * the rest of most tests. The tests about typing type.
 */
async function fill(user: User, field: HTMLElement, text: string) {
  await user.clear(field);
  await user.paste(text);
}

/** Opens the URL form first if a review or the paste editor is on screen. */
async function openLaunch(user: User) {
  const newReview = screen.queryByRole('button', { name: 'New review' });
  if (newReview) await user.click(newReview);
  await user.click(await screen.findByRole('button', { name: 'Pull request or repo' }));
}

async function submitUrl(user: User, url: string) {
  await openLaunch(user);
  await fill(user, urlInput(), url);
  await user.click(screen.getByRole('button', { name: 'Review' }));
}

function creditsNotice(): HTMLElement {
  const options = screen.getByRole('region', { name: 'Run options' });
  const notice = within(options)
    .getAllByRole('status')
    .find((element) => element.getAttribute('aria-live') === 'polite' && element.hasAttribute('data-tone'));
  if (!notice) throw new Error('credits notice not found');
  return notice;
}

/** The row of an example in the list. */
async function exampleRow(name: string): Promise<HTMLElement> {
  const list = await screen.findByRole('list', { name: 'Demo examples' });
  return within(list).getByRole('button', { name: new RegExp(`^${name}`) });
}

/** The pane of the example in view, once its diff is there. */
async function examplePane(title = EXAMPLE.title): Promise<HTMLElement> {
  return screen.findByRole('region', { name: title });
}

async function runLive(user: User) {
  await user.click(within(await examplePane()).getByRole('button', { name: 'Run live' }));
}

async function watchRecording(user: User) {
  await user.click(within(await examplePane()).getByRole('button', { name: 'Watch the recorded review' }));
}

async function applyKey(user: User) {
  await user.click(screen.getByRole('button', { name: 'Use your own API key' }));
  await fill(user, screen.getByLabelText('API key'), BYOK_KEY);
  await user.click(screen.getByRole('button', { name: 'Use key' }));
}

/** The review on screen; its heading is the only h1. */
async function openReview(): Promise<HTMLElement> {
  await screen.findByRole('button', { name: 'New review' });
  return screen.getByRole('heading', { level: 1 });
}

function findingsList(): HTMLElement {
  return screen.getByRole('list', { name: 'Findings' });
}

async function typeCode(user: User, code: string) {
  await user.click(screen.getByRole('button', { name: 'Paste code' }));
  await fill(user, screen.getByLabelText('Your code'), code);
}

function multiAgentSwitch(): HTMLElement {
  return screen.getByRole('switch', { name: 'Multi-agent review' });
}

function savedFrame(id: string, overrides: Partial<SavedFrame> = {}): string {
  return encodeSseFrame('saved', { id, expiresAt: '2026-01-31T00:00:00.000Z', durable: true, inHistory: false, ...overrides });
}

/** A whole run. `after`: what the server sends once it has ended. */
function liveRunResponse(headers: Record<string, string> = {}, after: string[] = []): Response {
  return new Response(sseBody([...stamp([...STEPS, DONE]).map(encodeSseEvent), ...after]), {
    status: 200,
    headers: { 'Content-Type': SSE_CONTENT_TYPE, ...headers },
  });
}

interface HeldReview {
  signal: () => AbortSignal | undefined;
  send: (more: RunEventInput[]) => void;
  /** Sends a frame that is no event. */
  frame: (text: string) => void;
}

/** Answers the next review with these events and then stays open until the page lets go of it. */
function holdReview(inputs: RunEventInput[]): HeldReview {
  let signal: AbortSignal | undefined;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const sent: RunEventInput[] = [];
  const frame = (text: string) => controller?.enqueue(new TextEncoder().encode(text));
  const send = (more: RunEventInput[]) => {
    const before = sent.length;
    sent.push(...more);
    for (const event of stamp(sent).slice(before)) frame(encodeSseEvent(event));
  };
  apiMock.mockImplementationOnce(async (_input, init) => {
    signal = init?.signal ?? undefined;
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        controller = stream;
        send(inputs);
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': SSE_CONTENT_TYPE } });
  });
  return { signal: () => signal, send, frame };
}

const ANALYSIS = {
  summary: 'Simulated review of the snippet.',
  overallScore: 7,
  improvedCode: null,
  findings: [],
  simulated: true,
  provider: 'mock',
  model: 'mock-reviewer',
  rateLimit: { limit: 10, remaining: 9 },
};

describe('Launch screen', () => {
  it('opens on the URL form with the examples listed, and keeps both when switching to paste code and back', async () => {
    const user = userEvent.setup();
    render(<Home />);

    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pull request or repo' })).toHaveAttribute('aria-pressed', 'true');
    expect(urlInput()).toHaveAttribute('placeholder', 'github.com/owner/repo/pull/123');
    expect(await exampleRow(EXAMPLE.title)).toHaveAttribute('aria-pressed', 'true');
    expect(await exampleRow(UNRECORDED_EXAMPLE.title)).toHaveAttribute('aria-pressed', 'false');
    expect(await within(creditsNotice()).findByText('3 of 3 free live runs left today')).toBeInTheDocument();
    expect(callsTo(DEMO_EXAMPLES_ENDPOINT)).toHaveLength(1);
    expect(screen.queryByLabelText('Your code')).not.toBeInTheDocument();
    await fill(user, urlInput(), PR_URL);

    await user.click(screen.getByRole('button', { name: 'Paste code' }));

    expect(screen.getByRole('button', { name: 'Paste code' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByLabelText('GitHub pull request or repository URL')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Demo examples' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Your code')).toHaveAttribute('placeholder', expect.stringContaining('Paste JavaScript code here'));
    expect(screen.getByRole('combobox', { name: 'Language' })).toHaveTextContent('JavaScript');

    // Switching back reuses the loaded examples and the typed address.
    await user.click(screen.getByRole('button', { name: 'Pull request or repo' }));
    expect(await exampleRow(EXAMPLE.title)).toBeInTheDocument();
    expect(urlInput()).toHaveValue(PR_URL);
    expect(callsTo(DEMO_EXAMPLES_ENDPOINT)).toHaveLength(1);
  });

  it('shows the example that is picked, and starts nothing', async () => {
    const user = userEvent.setup();
    render(<Home />);

    const pane = await examplePane();
    expect(within(pane).getByText(EXAMPLE.summary)).toBeInTheDocument();
    expect(within(pane).getByRole('button', { name: 'Watch the recorded review' })).toHaveAccessibleDescription(
      'Simulated multi-agent recording, free.',
    );
    expect(within(pane).getByRole('button', { name: 'Run live' })).toHaveAccessibleDescription(
      'A live run uses 1 of your 3 free runs.',
    );

    await user.click(await exampleRow(UNRECORDED_EXAMPLE.title));

    const other = await examplePane(UNRECORDED_EXAMPLE.title);
    const watch = within(other).getByRole('button', { name: 'Watch the recorded review' });
    expect(watch).toBeDisabled();
    expect(watch).toHaveAccessibleDescription('No recorded review yet. Run it live instead.');
    expect(within(other).getByRole('button', { name: 'Run live' })).toBeEnabled();
    expect(screen.queryByRole('region', { name: EXAMPLE.title })).not.toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
  });

  it('stays until the first event, with "Starting" and Stop where the review was started', async () => {
    const user = userEvent.setup();
    const held = holdReview([]);
    render(<Home />);
    await examplePane();

    await submitUrl(user, PR_URL);

    const starting = screen.getByRole('button', { name: 'Starting' });
    expect(starting).toHaveAttribute('aria-busy', 'true');
    expect(starting).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(within(await examplePane()).getByRole('button', { name: 'Run live' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'New review' })).not.toBeInTheDocument();
    // The button keeps its focus but takes no second press.
    await user.click(starting);
    expect(apiMock).toHaveBeenCalledTimes(1);

    held.send(STEPS.slice(0, 1));

    expect(await openReview()).toHaveFocus();
    expect(screen.queryByRole('heading', { name: 'Start a review' })).not.toBeInTheDocument();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('stops a review that is still starting and gives the field its focus back', async () => {
    const user = userEvent.setup();
    const held = holdReview([]);
    render(<Home />);

    await submitUrl(user, PR_URL);
    await user.click(screen.getByRole('button', { name: 'Stop' }));

    expect(held.signal()?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled();
    expect(urlInput()).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Back to/ })).not.toBeInTheDocument();
  });

  it('shows inline validation for an invalid URL and never calls fetch', async () => {
    const user = userEvent.setup();
    render(<Home />);

    await submitUrl(user, 'https://gitlab.com/owner/repo');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Enter a GitHub pull request or repository URL');
    expect(alert).toHaveTextContent('Only github.com URLs are supported.');
    expect(urlInput()).toHaveAttribute('aria-invalid', 'true');
    expect(urlInput()).toHaveAccessibleDescription(expect.stringContaining('Only github.com URLs are supported.'));
    expect(urlInput()).toHaveFocus();
    expect(apiMock).not.toHaveBeenCalled();

    // The message clears as soon as the input becomes valid.
    await user.clear(urlInput());
    await user.type(urlInput(), 'lawry98/codereview-ai');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(urlInput()).toHaveAttribute('aria-invalid', 'false');
  });

  it('starts a review from an example address and fills the field with it', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(liveRunResponse());
    render(<Home />);

    // An invalid address before it does not swallow the click.
    await user.type(urlInput(), 'nope');
    await user.click(screen.getByRole('button', { name: /a repository/ }));

    expect(JSON.parse(String(apiMock.mock.calls[0][1]?.body))).toEqual({
      url: 'https://github.com/lawry98/codereview-ai',
      extras: true,
    });
    expect(await openReview()).toHaveTextContent('lawry98/codereview-ai');
    await user.click(screen.getByRole('button', { name: 'New review' }));
    expect(urlInput()).toHaveValue('https://github.com/lawry98/codereview-ai');
  });
});

describe('Launch screen on a phone', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === PHONE_QUERY,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });

  it('opens the example in its row, closes it again, and starts its recording from there', async () => {
    const user = userEvent.setup();
    render(<Home />);

    const row = await exampleRow(EXAMPLE.title);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(EXAMPLE.summary)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: EXAMPLE.title })).not.toBeInTheDocument();
    await user.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Watch the recorded review' })).not.toBeInTheDocument();

    await user.click(row);
    await user.click(screen.getByRole('button', { name: 'Watch the recorded review' }));
    expect(await openReview()).toHaveTextContent(EXAMPLE.title);
  });

  it('puts the editor between the language and Review', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(screen.getByRole('button', { name: 'Paste code' }));

    const form = screen.getByRole('form', { name: 'Review pasted code' });
    const editor = within(form).getByLabelText('Your code');
    const before = within(form).getByRole('combobox', { name: 'Language' });
    const after = within(form).getByRole('button', { name: 'Review' });
    expect(before.compareDocumentPosition(editor)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(editor.compareDocumentPosition(after)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getAllByLabelText('Your code')).toHaveLength(1);
  });
});

describe('A refused start', () => {
  it('shows a JSON error reply at the URL field, with focus on it, until the address changes', async () => {
    const user = userEvent.setup();
    const message = 'Daily limit reached (10 reviews per day). Please try again tomorrow.';
    apiMock.mockResolvedValueOnce(jsonResponse({ error: message, limit: 10, remaining: 0 }, 429));
    render(<Home />);

    await submitUrl(user, PR_URL);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(screen.getByRole('form', { name: 'Review a GitHub URL' })).toContainElement(alert);
    expect(urlInput()).toHaveFocus();
    expect(urlInput()).toHaveValue(PR_URL);
    expect(urlInput()).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(screen.queryByRole('button', { name: 'New review' })).not.toBeInTheDocument();

    await user.type(urlInput(), '2');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a network failure and a malformed stream there too', async () => {
    const user = userEvent.setup();
    apiMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<Home />);
    await submitUrl(user, PR_URL);
    expect(await screen.findByRole('alert')).toHaveTextContent(REVIEW_RUN_MESSAGES.network);

    apiMock.mockResolvedValueOnce(sseResponse(['event: done\ndata: {"type":"done"}\n\n']));
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('could not read'));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('shows a missing recording at the example, with focus on the button that asked', async () => {
    const user = userEvent.setup();
    examples = [{ ...EXAMPLE, recordingId: 'demo-gone' }];
    render(<Home />);

    await watchRecording(user);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(REVIEW_RUN_MESSAGES.runNotFound);
    expect(await examplePane()).toContainElement(alert);
    expect(screen.getByRole('button', { name: 'Watch the recorded review' })).toHaveFocus();
  });

  it('shows used-up free runs at the example, and points to a key and to recorded reviews', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(jsonResponse(CREDITS_REPLY, 429));
    render(<Home />);

    await runLive(user);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(CREDITS_REPLY.error);
    const pane = await examplePane();
    expect(pane).toContainElement(alert);
    const notice = creditsNotice();
    expect(within(notice).getByText('No free live runs left today.')).toBeInTheDocument();
    expect(notice).toHaveTextContent(/your own API key/);
    expect(notice).toHaveTextContent(/recorded review/);
    expect(within(pane).getByRole('button', { name: 'Run live' })).toHaveAccessibleDescription(
      'A live run needs your own API key today.',
    );
    expect(within(pane).getByRole('button', { name: 'Run live' })).toHaveFocus();
    await waitFor(() => expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(2));

    // A key answers the message.
    await applyKey(user);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaves out the internal names in the server\u2019s message about used-up runs', async () => {
    const user = userEvent.setup();
    const error =
      'Free demo runs are used up: you have reached your daily limit of 3 free live runs (visitor limit). ' +
      'They reset at midnight UTC (2026-01-02T00:00:00.000Z). Add your own API key to continue.';
    apiMock.mockResolvedValueOnce(jsonResponse({ ...CREDITS_REPLY, error }, 429));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Free demo runs are used up: you have reached your daily limit of 3 free live runs. They reset at midnight UTC. ' +
        'Add your own API key to continue.',
    );
  });

  it('keeps the review before it', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(liveRunResponse());
    render(<Home />);
    await submitUrl(user, PR_URL);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();

    apiMock.mockResolvedValueOnce(jsonResponse({ error: 'Busy.' }, 500));
    await submitUrl(user, 'lawry98/other');
    expect(await screen.findByRole('alert')).toHaveTextContent('Busy.');

    await user.click(screen.getByRole('button', { name: 'Back to lawry98/codereview-ai#1' }));
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
  });
});

describe('Agent reviews', () => {
  it('streams a URL review into the workspace and ends with its summary, labelled Simulated once', async () => {
    const user = userEvent.setup();
    const frames = stamp([...STEPS, DONE]).map(encodeSseEvent);
    frames.splice(2, 0, SSE_HEARTBEAT_FRAME);
    apiMock.mockResolvedValueOnce(sseResponse(frames));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledTimes(1);
    const [endpoint, init] = apiMock.mock.calls[0];
    expect(endpoint).toBe(REVIEW_ENDPOINT);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ url: PR_URL, extras: true });

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('lawry98/codereview-ai#1');
    expect(within(findingsList()).getByText(FINDING.issue)).toBeInTheDocument();
    expect(screen.getAllByText('Simulated.')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('plays a recorded example without a request for a review, and links to its share page', async () => {
    const user = userEvent.setup();
    render(<Home />);

    await watchRecording(user);
    await user.click(await screen.findByRole('button', { name: 'Skip to results' }));

    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(EXAMPLE.title);
    expect(screen.getAllByText('Simulated.')).toHaveLength(1);
    expect(callsTo(runEndpoint(RECORDING.id))).toHaveLength(1);
    expect(apiMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Skip to results' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/r/demo-ts-sql-injection`);
    // Replays never use a free run, so the credits are not read again.
    expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(1);

    // Replay plays it again in place.
    await user.click(screen.getByRole('button', { name: 'Replay' }));
    expect(await screen.findByRole('button', { name: 'Skip to results' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Start a review' })).not.toBeInTheDocument();
    expect(callsTo(runEndpoint(RECORDING.id))).toHaveLength(2);
  });

  it('runs an example live: POSTs { demo } without a key, links the saved run and reads the credits again', async () => {
    const user = userEvent.setup();
    const info = vi.spyOn(toast, 'info').mockReturnValue('id');
    apiMock.mockResolvedValueOnce(
      liveRunResponse(
        { [SHARE_ID_HEADER]: SHARE_ID, [CREDITS_REMAINING_HEADER]: '2', [CREDITS_LIMIT_HEADER]: '3' },
        [savedFrame(SHARE_ID)],
      ),
    );
    render(<Home />);
    expect(await within(creditsNotice()).findByText('3 of 3 free live runs left today')).toBeInTheDocument();
    creditsBody = creditsStatus(2);

    await runLive(user);

    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock.mock.calls[0][0]).toBe(REVIEW_ENDPOINT);
    expect(sentBody(apiMock.mock.calls[0])).toEqual({ demo: 'ts-sql-injection', extras: true });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(EXAMPLE.title);
    await user.click(await screen.findByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/r/${SHARE_ID}`);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith('2 free runs left today');
    await waitFor(() => expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(2));

    await user.click(screen.getByRole('button', { name: 'New review' }));
    expect(await within(creditsNotice()).findByText('2 of 3 free live runs left today')).toBeInTheDocument();
  });

  it('stops a running review, keeps what it found, and runs it again with the same request', async () => {
    const user = userEvent.setup();
    const held = holdReview(STEPS);
    render(<Home />);

    await submitUrl(user, PR_URL);
    await openReview();
    expect(await within(findingsList()).findByText(FINDING.issue)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop' }));

    expect(held.signal()?.aborted).toBe(true);
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    // The partial run stays visible, marked as unfinished, without an error.
    expect(within(findingsList()).getByText(FINDING.issue)).toBeInTheDocument();
    expect(screen.getByText(/There is no final result/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(2));

    apiMock.mockResolvedValueOnce(liveRunResponse());
    await user.click(screen.getByRole('button', { name: 'Run again' }));
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[1])).toEqual(sentBody(apiMock.mock.calls[0]));
  });

  it('returns to the launch screen when "Run again" is refused, with the message at the control', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(sseResponse(stamp(STEPS).map(encodeSseEvent)));
    render(<Home />);
    await submitUrl(user, PR_URL);
    await openReview();
    const again = await screen.findByRole('button', { name: 'Run again' });

    apiMock.mockResolvedValueOnce(jsonResponse({ error: 'Service configuration error.' }, 500));
    await user.click(again);

    expect(await screen.findByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Service configuration error.');
    expect(urlInput()).toHaveValue(PR_URL);
    expect(urlInput()).toHaveFocus();
    // The interrupted run is still there.
    expect(screen.getByRole('button', { name: 'Back to lawry98/codereview-ai#1' })).toBeInTheDocument();
  });

  it('lets no second review start while one is running, and says why', async () => {
    const user = userEvent.setup();
    const held = holdReview(STEPS.slice(0, 2));
    render(<Home />);
    await runLive(user);
    await openReview();

    await user.click(screen.getByRole('button', { name: 'New review' }));

    const reason = 'A review is running. Stop it to start another.';
    const back = screen.getByRole('button', { name: `Back to ${EXAMPLE.title}` });
    expect(screen.getByText(/^Reviewing, 0:0\d$/)).toBeInTheDocument();
    expect(within(back.parentElement as HTMLElement).getByRole('status')).toBeEmptyDOMElement();
    const review = screen.getByRole('button', { name: 'Review' });
    expect(review).toBeDisabled();
    expect(review).toHaveAccessibleDescription(reason);
    const pane = await examplePane();
    for (const name of ['Run live', 'Watch the recorded review']) {
      expect(within(pane).getByRole('button', { name })).toBeDisabled();
      expect(within(pane).getByRole('button', { name })).toHaveAccessibleDescription(reason);
    }
    expect(held.signal()?.aborted).toBe(false);

    // The way back shows the same run, still going.
    await user.click(back);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'New review' }));

    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(held.signal()?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled();
    expect(within(await examplePane()).getByRole('button', { name: 'Run live' })).toBeEnabled();
    expect(screen.getByRole('button', { name: `Back to ${EXAMPLE.title}` })).toHaveFocus();
    expect(screen.getByText('Stopped')).toHaveAttribute('role', 'status');
  });

  it('says that a review has ended to a visitor who left it running', async () => {
    const user = userEvent.setup();
    const held = holdReview(STEPS);
    render(<Home />);
    await submitUrl(user, PR_URL);
    await openReview();
    await user.click(screen.getByRole('button', { name: 'New review' }));
    expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled();

    held.send([DONE]);

    expect(await screen.findByText('1 finding')).toHaveAttribute('role', 'status');
    expect(screen.queryByText(/^Reviewing/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled();
    // It does not take the screen away from them.
    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
  });

  it('never blocks the form with a replay', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await watchRecording(user);
    await openReview();

    await user.click(screen.getByRole('button', { name: 'New review' }));

    expect(screen.getByText('Replaying a recording')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled();
    expect(within(await examplePane()).getByRole('button', { name: 'Run live' })).toBeEnabled();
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

  it('shows one alert when the stream ends without a terminal event', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(sseResponse(stamp(STEPS).map(encodeSseEvent)));
    render(<Home />);

    await submitUrl(user, PR_URL);
    await openReview();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The connection was lost before the review finished. Please try again.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(within(findingsList()).getByText(FINDING.issue)).toBeInTheDocument();
  });

  it('shows an error of the run itself once', async () => {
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
    expect(screen.queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
  });

  it('never tells a visitor to configure the server', async () => {
    const user = userEvent.setup();
    const events = stamp([
      STEPS[0],
      {
        type: 'error',
        code: 'source_rate_limit',
        message: 'The GitHub API rate limit was reached. Try again later, or set GITHUB_TOKEN to raise the limit.',
        retryable: true,
      },
    ]);
    apiMock.mockResolvedValueOnce(sseResponse(events.map(encodeSseEvent)));
    render(<Home />);

    await submitUrl(user, PR_URL);

    expect(await screen.findByRole('alert')).toHaveTextContent(/GitHub is limiting requests from this server right now/);
    expect(document.body).not.toHaveTextContent('GITHUB_TOKEN');
    expect(screen.getByRole('button', { name: 'Run again' })).toBeInTheDocument();
  });

  it('keeps every input and the review itself behind "New review"', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(liveRunResponse());
    render(<Home />);
    await typeCode(user, 'eval(input)');
    await openLaunch(user);
    await user.click(await exampleRow(UNRECORDED_EXAMPLE.title));
    await user.click(multiAgentSwitch());
    await submitUrl(user, PR_URL);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New review' }));

    expect(screen.queryByText(SUMMARY)).not.toBeInTheDocument();
    expect(urlInput()).toHaveValue(PR_URL);
    expect(urlInput()).toHaveFocus();
    expect(multiAgentSwitch()).toBeChecked();
    expect(await exampleRow(UNRECORDED_EXAMPLE.title)).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    expect(screen.getByLabelText('Your code')).toHaveValue('eval(input)');

    // The review survives the switch of input mode.
    await user.click(screen.getByRole('button', { name: 'Back to lawry98/codereview-ai#1' }));
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledTimes(1);
  });
});

describe('The visitor\u2019s own key', () => {
  it('goes with live runs only once applied, and is never rendered or stored', async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    apiMock.mockImplementation(async () => liveRunResponse());
    render(<Home />);

    await applyKey(user);

    expect(within(creditsNotice()).getByText('Free live runs are not used.')).toBeInTheDocument();
    expect(within(await examplePane()).getByRole('button', { name: 'Run live' })).toHaveAccessibleDescription(
      'A live run uses your API key.',
    );
    expect(document.body.innerHTML).not.toContain(BYOK_KEY);

    await runLive(user);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[0])).toEqual({
      demo: 'ts-sql-injection',
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
      extras: true,
    });
    expect(document.body.innerHTML).not.toContain(BYOK_KEY);

    // GitHub runs carry the key too; after "Forget key" nothing is sent.
    await submitUrl(user, PR_URL);
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
    expect(sentBody(apiMock.mock.calls[1])).toEqual({
      url: PR_URL,
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
      extras: true,
    });
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();

    await openLaunch(user);
    await user.click(screen.getByRole('button', { name: 'Forget key' }));
    expect(screen.getByRole('button', { name: 'Use your own API key' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(3));
    expect(sentBody(apiMock.mock.calls[2])).toEqual({ url: PR_URL, extras: true });

    expect(document.body.innerHTML).not.toContain(BYOK_KEY);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(BYOK_KEY);
    expect(window.location.href).not.toContain(BYOK_KEY);
  });

  it('is not used again by "Run again" once it was forgotten', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(sseResponse(stamp(STEPS).map(encodeSseEvent)));
    render(<Home />);
    await applyKey(user);
    await submitUrl(user, PR_URL);
    await openReview();
    await openLaunch(user);
    await user.click(screen.getByRole('button', { name: 'Forget key' }));
    await user.click(screen.getByRole('button', { name: /^Back to/ }));

    apiMock.mockResolvedValueOnce(liveRunResponse());
    await user.click(screen.getByRole('button', { name: 'Run again' }));

    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[1])).toEqual({ url: PR_URL, extras: true });
  });
});

describe('Pasted code', () => {
  it('is reviewed through the snippet route and shown as it was submitted', async () => {
    const user = userEvent.setup();
    const success = vi.spyOn(toast, 'success').mockReturnValue('id');
    apiMock.mockResolvedValueOnce(jsonResponse(ANALYSIS, 200));
    render(<Home />);

    await typeCode(user, 'eval(input)');
    await user.click(screen.getByRole('button', { name: 'Review' }));

    expect(await screen.findByText('Simulated review of the snippet.')).toBeInTheDocument();
    const [endpoint, init] = apiMock.mock.calls[0];
    expect(endpoint).toBe(ANALYZE_ENDPOINT);
    expect(JSON.parse(String(init?.body))).toEqual({ code: 'eval(input)', language: 'javascript' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Source' })).toHaveTextContent('eval(input)');
    expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
    expect(success).not.toHaveBeenCalled(); // the result is on screen; no toast repeats it
    await waitFor(() => expect(callsTo(CREDITS_ENDPOINT)).toHaveLength(2));

    // Back in the editor, a change does not touch the finished review.
    await user.click(screen.getByRole('button', { name: 'Edit code' }));
    const editor = screen.getByLabelText('Your code');
    expect(editor).toHaveFocus();
    expect(editor).toHaveValue('eval(input)');
    await user.type(editor, ' // later');
    await user.click(screen.getByRole('button', { name: 'Back to the review of your code' }));
    expect(screen.getByRole('region', { name: 'Source' })).not.toHaveTextContent('later');
    await user.click(screen.getByRole('button', { name: 'Edit code' }));
    expect(screen.getByLabelText('Your code')).toHaveValue('eval(input) // later');
  });

  it('carries the visitor key once applied', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(
      jsonResponse({ ...ANALYSIS, simulated: false, provider: 'anthropic', model: 'claude-test', rateLimit: undefined }, 200),
    );
    render(<Home />);

    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    await applyKey(user);
    await user.type(screen.getByLabelText('Your code'), 'eval(input)');
    await user.click(screen.getByRole('button', { name: 'Review' }));

    expect(await screen.findByText(ANALYSIS.summary)).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[0])).toEqual({
      code: 'eval(input)',
      language: 'javascript',
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
    });
    expect(document.body.innerHTML).not.toContain(BYOK_KEY);
  });

  it('says how many free runs are left when only a few are', async () => {
    const user = userEvent.setup();
    const info = vi.spyOn(toast, 'info').mockReturnValue('id');
    apiMock.mockResolvedValueOnce(jsonResponse({ ...ANALYSIS, rateLimit: { limit: 3, remaining: 1 } }, 200));
    apiMock.mockResolvedValueOnce(jsonResponse({ ...ANALYSIS, rateLimit: { limit: 3, remaining: 0 } }, 200));
    render(<Home />);
    await typeCode(user, 'eval(input)');

    await user.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText(ANALYSIS.summary)).toBeInTheDocument();
    expect(info).toHaveBeenLastCalledWith('1 free run left today');

    await user.click(screen.getByRole('button', { name: 'Edit code' }));
    await user.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText(ANALYSIS.summary)).toBeInTheDocument();
    expect(info).toHaveBeenLastCalledWith('No free runs left today');
    expect(info).toHaveBeenCalledTimes(2);
  });

  it('never sends an empty editor, and says so at once', async () => {
    const user = userEvent.setup();
    render(<Home />);

    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    await user.click(screen.getByRole('button', { name: 'Review' }));

    const editor = screen.getByLabelText('Your code');
    expect(screen.getByRole('alert')).toHaveTextContent('Paste some code to review.');
    expect(editor).toHaveFocus();
    expect(editor).toHaveAttribute('aria-invalid', 'true');
    expect(editor).toHaveAccessibleDescription('Paste some code to review.');
    expect(apiMock).not.toHaveBeenCalled();

    await user.type(editor, 'x');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(editor).toHaveAttribute('aria-invalid', 'false');
  });

  it('shows a refusal under Review and keeps the code', async () => {
    const user = userEvent.setup();
    const error = vi.spyOn(toast, 'error').mockReturnValue('id');
    apiMock.mockResolvedValueOnce(jsonResponse(CREDITS_REPLY, 429));
    render(<Home />);

    await typeCode(user, 'eval(input)');
    await user.click(screen.getByRole('button', { name: 'Review' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(CREDITS_REPLY.error);
    expect(screen.getByRole('form', { name: 'Review pasted code' })).toContainElement(alert);
    expect(screen.getByRole('button', { name: 'Review' })).toHaveFocus();
    expect(screen.getByLabelText('Your code')).toHaveValue('eval(input)');
    expect(within(creditsNotice()).getByText('No free live runs left today.')).toBeInTheDocument();
    expect(error).not.toHaveBeenCalled(); // no toast repeats an inline error
  });

  it('can be stopped, which aborts the request and returns to the editor', async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | undefined;
    apiMock.mockImplementationOnce((_input, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    });
    render(<Home />);
    await typeCode(user, 'eval(input)');
    await user.click(screen.getByRole('button', { name: 'Review' }));

    // It opens without waiting for the result, once the server has had time to refuse.
    expect(await openReview()).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Source' })).toHaveTextContent('eval(input)');
    await user.click(screen.getByRole('button', { name: 'Stop' }));

    expect(signal?.aborted).toBe(true);
    expect(screen.getByLabelText('Your code')).toHaveValue('eval(input)');
    expect(screen.getByLabelText('Your code')).toHaveFocus();
    expect(screen.queryByRole('button', { name: /^Back to/ })).not.toBeInTheDocument();
  });

  it('offers a sample for an empty editor only, and can clear it again', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(screen.getByRole('button', { name: 'Paste code' }));

    await user.click(screen.getByRole('button', { name: 'Try a sample' }));
    const editor = screen.getByLabelText('Your code');
    expect(editor).toHaveValue(SNIPPET_SAMPLE.code);
    expect(screen.queryByRole('button', { name: 'Try a sample' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear the sample' }));
    expect(editor).toHaveValue('');

    // The visitor's own code is never one click away from being lost.
    await user.type(editor, 'mine');
    expect(screen.queryByRole('button', { name: /sample/ })).not.toBeInTheDocument();
  });

  it('keeps the first 10,000 characters and says that the rest is left out', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    await user.click(screen.getByLabelText('Your code'));
    await user.paste('x'.repeat(10_050));

    expect((screen.getByLabelText('Your code') as HTMLTextAreaElement).value).toHaveLength(10_000);
    expect(screen.getByText(/10,000 of 10,000 characters/)).toBeInTheDocument();
    expect(screen.getByText('That is the limit. Anything after it is left out.')).toBeInTheDocument();
  });
});

/** The browser's own Back or Forward. */
async function traverse(by: number) {
  const arrived = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  await act(async () => {
    window.history.go(by);
    await arrived;
  });
}
const backRow = () => screen.queryByRole('button', { name: 'Back to lawry98/codereview-ai#1' });

describe('Back, Forward and other pages', () => {
  async function finishedReview(user: User) {
    apiMock.mockResolvedValueOnce(liveRunResponse());
    const view = render(<Home />);
    await submitUrl(user, PR_URL);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    return view;
  }

  it('goes back to the launch screen, with the way back to the review, and forward to the review again', async () => {
    const user = userEvent.setup();
    await finishedReview(user);

    await traverse(-1);

    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
    expect(backRow()).toBeInTheDocument();
    expect(urlInput()).toHaveValue(PR_URL);
    expect(urlInput()).toHaveFocus();

    await traverse(1);

    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    expect(apiMock).toHaveBeenCalledTimes(1);
  });

  it('goes back through the selected findings before it leaves the review', async () => {
    const user = userEvent.setup();
    const second = { ...FINDING, id: 'f2', line: 9, issue: 'A second problem' };
    apiMock.mockResolvedValueOnce(
      sseResponse(stamp([...STEPS, { type: 'finding', finding: second }, { ...DONE, findingCount: 2 }]).map(encodeSseEvent)),
    );
    render(<Home />);
    await submitUrl(user, PR_URL);
    await screen.findByText(SUMMARY);
    await user.click(within(findingsList()).getByRole('link', { name: /A second problem/ }));
    expect(window.location.hash).toBe('#f2');

    await traverse(-1);
    expect(window.location.hash).toBe('');
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    await traverse(-1);
    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
    await traverse(1);
    await traverse(1);
    expect(window.location.hash).toBe('#f2');
    expect(within(findingsList()).getByRole('link', { name: /A second problem/ })).toHaveAttribute('aria-current', 'true');
  });

  it('treats "New review" and "Back to ..." as steps of their own, and leaves no finding in the address', async () => {
    const user = userEvent.setup();
    await finishedReview(user);
    await user.click(within(findingsList()).getByRole('link'));
    await user.click(screen.getByRole('button', { name: 'New review' }));
    expect(window.location.hash).toBe('');

    await traverse(-1);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    await traverse(1);
    await user.click(backRow()!);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    await traverse(-1);
    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
  });

  it('is the launch screen where the review of an entry has given way to a newer one', async () => {
    const user = userEvent.setup();
    await finishedReview(user);
    apiMock.mockResolvedValueOnce(liveRunResponse());
    await submitUrl(user, 'lawry98/other');
    expect(await openReview()).toHaveTextContent('lawry98/other');

    await traverse(-1); // the launch screen between them
    await traverse(-1); // the first review
    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to lawry98/other' })).toBeInTheDocument();
    await traverse(1);
    await traverse(1);
    expect(await openReview()).toHaveTextContent('lawry98/other');
  });

  it('adds no step for a start that is refused', async () => {
    const user = userEvent.setup();
    const before = window.history.length;
    apiMock.mockResolvedValueOnce(jsonResponse({ error: 'Busy.' }, 500));
    render(<Home />);
    await submitUrl(user, PR_URL);
    expect(await screen.findByRole('alert')).toHaveTextContent('Busy.');
    expect(window.history.length).toBe(before);
  });

  it('still has the last review and the inputs after a visit to another page, but never the key', async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    apiMock.mockResolvedValueOnce(liveRunResponse());
    const { unmount } = render(<Home />);
    await applyKey(user);
    await submitUrl(user, PR_URL);
    await screen.findByText(SUMMARY);

    // The Evals link, and then the wordmark: a new entry of this page.
    window.history.pushState(null, '', '/evals');
    unmount();
    window.history.pushState(null, '', '/');
    const again = render(<Home />);

    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
    expect(urlInput()).toHaveValue(PR_URL);
    expect(screen.getByRole('button', { name: 'Use your own API key' })).toBeInTheDocument();
    await user.click(backRow()!);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    expect(apiMock).toHaveBeenCalledTimes(1);

    // And with Back: the entry names the review, so it opens at once.
    again.unmount();
    render(<Home />);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    expect(setItem).not.toHaveBeenCalled();
    expect(JSON.stringify(window.history.state)).not.toContain(BYOK_KEY);
  });

  it('brings a review that was still running back as a stopped one, with what it had found', async () => {
    const user = userEvent.setup();
    const held = holdReview(STEPS);
    const { unmount } = render(<Home />);
    await submitUrl(user, PR_URL);
    expect(await within(await waitFor(findingsList)).findByText(FINDING.issue)).toBeInTheDocument();

    unmount();
    expect(held.signal()?.aborted).toBe(true);
    render(<Home />);

    expect(within(findingsList()).getByText(FINDING.issue)).toBeInTheDocument();
    expect(screen.getByText(/There is no final result/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    apiMock.mockResolvedValueOnce(liveRunResponse());
    await user.click(screen.getByRole('button', { name: 'Run again' }));
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
  });

  it('takes a finding out of the address when a reload has lost its review', async () => {
    window.history.replaceState(null, '', '/#f2');
    render(<Home />);
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toBeInTheDocument();
  });
});

describe('The address of a finished review', () => {
  const address = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const startScreen = () => screen.queryByRole('heading', { level: 1, name: 'Start a review' });
  const OTHER_ID = 'OtherRunShareId0000000';

  /** Reviews `url` from the launch screen that is open. */
  async function review(user: User, url: string, after: string[]) {
    apiMock.mockResolvedValueOnce(liveRunResponse({}, after));
    await submitUrl(user, url);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
  }
  beforeEach(() => {
    document.head.innerHTML = `<title>${START_TITLE}</title>`;
  });
  afterEach(() => {
    document.head.innerHTML = '';
  });

  async function savedReview(user: User) {
    render(<Home />);
    await review(user, PR_URL, [savedFrame(SHARE_ID)]);
    await waitFor(() => expect(address()).toBe(`/r/${SHARE_ID}`));
  }

  it('is that of its own page once the server has saved it, and not before', async () => {
    const user = userEvent.setup();
    const before = window.history.length;
    const held = holdReview(STEPS);
    render(<Home />);
    await submitUrl(user, PR_URL);
    await openReview();
    expect(address()).toBe('/');

    await act(async () => held.send([DONE]));
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(address()).toBe('/');
    expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();

    await act(async () => held.frame(savedFrame(SHARE_ID)));
    await waitFor(() => expect(address()).toBe(`/r/${SHARE_ID}`));
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    // In place: opening the review was the only step, and it is still the same screen.
    expect(window.history.length).toBe(before + 1);
    expect(screen.getByRole('button', { name: 'New review' })).toBeInTheDocument();
  });

  it('keeps the finding that is open', async () => {
    const user = userEvent.setup();
    const held = holdReview(STEPS);
    render(<Home />);
    await submitUrl(user, PR_URL);
    await openReview();
    await user.click(await within(findingsList()).findByRole('link'));
    expect(address()).toBe('/#f1');

    await act(async () => {
      held.send([DONE]);
      held.frame(savedFrame(SHARE_ID));
    });
    await waitFor(() => expect(address()).toBe(`/r/${SHARE_ID}#f1`));
    // The entry before it was made while the review ran.
    await traverse(-1);
    expect(address()).toBe(`/r/${SHARE_ID}`);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    await traverse(-1);
    expect(address()).toBe('/');
    expect(startScreen()).toBeInTheDocument();
  });

  it('gives way to that of the start page and comes back with the review', async () => {
    const user = userEvent.setup();
    await savedReview(user);

    await traverse(-1);
    expect(address()).toBe('/');
    expect(startScreen()).toBeInTheDocument();
    expect(urlInput()).toHaveFocus();
    await traverse(1);
    expect(address()).toBe(`/r/${SHARE_ID}`);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New review' }));
    expect(address()).toBe('/');
    await user.click(backRow()!);
    expect(address()).toBe(`/r/${SHARE_ID}`);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    expect(openAddressOfEntry).not.toHaveBeenCalled();
  });

  it('has the title of that page in the tab, for as long as it is there', async () => {
    const user = userEvent.setup();
    const held = holdReview(STEPS);
    const { unmount } = render(<Home />);
    await submitUrl(user, PR_URL);
    await openReview();
    expect(document.title).toBe(START_TITLE);
    await act(async () => {
      held.send([DONE]);
      held.frame(savedFrame(SHARE_ID));
    });
    // What `/r/<id>` has from the server: the label of the target.
    await waitFor(() => expect(document.title).toBe('Review of lawry98/codereview-ai#1'));

    await traverse(-1);
    expect(document.title).toBe(START_TITLE);
    await traverse(1);
    expect(document.title).toBe('Review of lawry98/codereview-ai#1');
    unmount();
    expect(document.title).toBe(START_TITLE);
    expect(document.querySelectorAll('title')).toHaveLength(1);
  });

  it('has the name of an example in the tab, and not while it is played again', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await watchRecording(user);
    await openReview();
    expect(document.title).toBe(START_TITLE);
    await user.click(screen.getByRole('button', { name: 'Skip to results' }));
    expect(document.title).toBe(`Review of ${EXAMPLE.title}`);
    await user.click(screen.getByRole('button', { name: 'Replay' }));
    expect(document.title).toBe(START_TITLE);
  });

  it('leaves the title of another page alone, and makes none of its own', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(liveRunResponse({}, [savedFrame(SHARE_ID)]));
    const { unmount } = render(<Home />);
    await submitUrl(user, PR_URL);
    await waitFor(() => expect(document.title).toBe('Review of lawry98/codereview-ai#1'));
    document.title = 'Evals';
    unmount();
    expect(document.title).toBe('Evals');

    document.head.innerHTML = '';
    render(<Home />);
    expect(document.querySelector('title')).toBeNull();
  });

  it('is still there after a visit to another page', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(liveRunResponse({}, [savedFrame(SHARE_ID)]));
    const { unmount } = render(<Home />);
    await submitUrl(user, PR_URL);
    await waitFor(() => expect(address()).toBe(`/r/${SHARE_ID}`));
    const state = window.history.state;

    window.history.pushState(null, '', '/evals');
    unmount();
    window.history.replaceState(state, '', `/r/${SHARE_ID}`);
    render(<Home />);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();
    expect(address()).toBe(`/r/${SHARE_ID}`);
  });

  it('leads to the start page with the name of the app, also from a review without an address of its own', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Header />
        <Home />
      </>,
    );
    const wordmark = screen.getByRole('link', { name: 'CodeReview AI' });
    await review(user, PR_URL, [savedFrame(SHARE_ID)]);
    await waitFor(() => expect(address()).toBe(`/r/${SHARE_ID}`));
    await user.click(wordmark);
    expect(startScreen()).toBeInTheDocument();
    expect(address()).toBe('/');
    expect(backRow()).toBeInTheDocument();
    await traverse(-1);
    expect(address()).toBe(`/r/${SHARE_ID}`);
    expect(screen.getByText(SUMMARY)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New review' }));
    await review(user, 'lawry98/other', []);
    expect(address()).toBe('/');
    await user.click(wordmark);
    expect(startScreen()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to lawry98/other' })).toBeInTheDocument();
  });

  it('stays that of the start page for a review that is not saved, and the run details say so', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await review(user, PR_URL, []);

    expect(await screen.findByText('Not saved. This review is only in this tab.')).toBeInTheDocument();
    expect(address()).toBe('/');
    expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument();
  });

  it('stays that of the start page where another server might not find the review, but the link is offered', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await review(user, PR_URL, [savedFrame(SHARE_ID, { durable: false })]);

    expect(await screen.findByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(address()).toBe('/');
    expect(screen.queryByText(/^Not saved/)).not.toBeInTheDocument();
  });

  it('stays that of the start page for a review that failed, although it has a link', async () => {
    const user = userEvent.setup();
    const failure: RunEventInput = { type: 'error', code: 'provider_error', message: 'The provider failed.', retryable: true };
    apiMock.mockResolvedValueOnce(sseResponse([...stamp([...STEPS, failure]).map(encodeSseEvent), savedFrame(SHARE_ID)]));
    render(<Home />);
    await submitUrl(user, PR_URL);
    expect(await screen.findByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(address()).toBe('/');
    expect(document.title).toBe(START_TITLE);

    // Run again: the new attempt takes the place of the first in the history, with an address of its own at the end.
    apiMock.mockResolvedValueOnce(liveRunResponse({}, [savedFrame(OTHER_ID)]));
    const before = window.history.length;
    await user.click(screen.getByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(address()).toBe(`/r/${OTHER_ID}`));
    expect(window.history.length).toBe(before);
  });

  it('is that of the recording for a recorded review, and goes while it is played again', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await watchRecording(user);
    await openReview();
    expect(address()).toBe('/');
    await user.click(screen.getByRole('button', { name: 'Skip to results' }));
    expect(address()).toBe(`/r/${RECORDING.id}`);
    await user.click(screen.getByRole('button', { name: 'Replay' }));
    expect(address()).toBe('/');
    await user.click(await screen.findByRole('button', { name: 'Skip to results' }));
    expect(address()).toBe(`/r/${RECORDING.id}`);
  });

  it('opens the page of a review that has given way to a newer one', async () => {
    const user = userEvent.setup();
    await savedReview(user);
    await user.click(screen.getByRole('button', { name: 'New review' }));
    await review(user, 'lawry98/other', [savedFrame(OTHER_ID)]);
    await waitFor(() => expect(address()).toBe(`/r/${OTHER_ID}`));

    await traverse(-1);
    expect(openAddressOfEntry).not.toHaveBeenCalled();
    await traverse(-1);
    expect(address()).toBe(`/r/${SHARE_ID}`);
    await waitFor(() => expect(openAddressOfEntry).toHaveBeenCalledTimes(1));
    // The page is on its way. The newer review is not lost.
    await traverse(1);
    expect(address()).toBe('/');
    expect(screen.getByRole('button', { name: 'Back to lawry98/other' })).toBeInTheDocument();
  });

  it('never ends a review that is still going to open an older one', async () => {
    const user = userEvent.setup();
    await savedReview(user);
    await user.click(screen.getByRole('button', { name: 'New review' }));
    const held = holdReview(STEPS);
    await submitUrl(user, 'lawry98/other');
    expect(await openReview()).toHaveTextContent('lawry98/other');

    await traverse(-2);
    expect(address()).toBe('/');
    expect(startScreen()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to lawry98/other' })).toBeInTheDocument();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(openAddressOfEntry).not.toHaveBeenCalled();
    expect(held.signal()?.aborted).toBe(false);
  });

  it('opens the page of a review whose entry is from before a reload, with the finding, and shows no start page', async () => {
    window.history.replaceState({ reviewPlace: 'anotherload.1' }, '', `/r/${SHARE_ID}#f2`);
    render(<Home />);
    expect(screen.getByRole('status')).toHaveTextContent('Opening the review');
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    await waitFor(() => expect(openAddressOfEntry).toHaveBeenCalledTimes(1));
    expect(address()).toBe(`/r/${SHARE_ID}#f2`);
  });

  it('opens it from the start page as well, when that was loaded again', async () => {
    window.history.replaceState({ reviewPlace: 'anotherload.1' }, '', `/r/${SHARE_ID}`);
    window.history.pushState(null, '', '/');
    render(<Home />);
    expect(startScreen()).toBeInTheDocument();
    expect(openAddressOfEntry).not.toHaveBeenCalled();
    await traverse(-1);
    await waitFor(() => expect(openAddressOfEntry).toHaveBeenCalledTimes(1));
  });
});

describe('What a pull request changes', () => {
  it('is in the source pane with the findings, and still there after a visit to another page', async () => {
    const user = userEvent.setup();
    const source = reviewedSource();
    const [first, ...rest] = stamp([...STEPS, DONE]).map(encodeSseEvent);
    apiMock.mockResolvedValueOnce(sseResponse([first, encodeSseFrame('source', source), ...rest]));
    const { unmount } = render(<Home />);
    await submitUrl(user, PR_URL);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    const { path } = source.files[0];
    const pane = () => screen.getByRole('region', { name: 'Source' });
    expect(within(pane()).getByRole('tab', { name: 'Changes' })).toBeInTheDocument();
    expect(within(pane()).getByRole('heading', { name: new RegExp(path.split('/').at(-1)!) })).toBeInTheDocument();

    unmount();
    render(<Home />);
    expect(within(pane()).getByRole('tab', { name: 'Changes' })).toBeInTheDocument();
  });
});

describe('A review that fails while the visitor does something else', () => {
  /** Holds the next request until the test answers it. */
  function holdReply() {
    let answer: (response: Response) => void = () => {};
    apiMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));
    return (response: Response) => act(async () => answer(response));
  }

  it('leaves the focus in the editor, so the next key does not start another review', async () => {
    const user = userEvent.setup();
    const answer = holdReply();
    render(<Home />);
    await typeCode(user, 'a');
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await openReview();
    await user.click(screen.getByRole('button', { name: 'New review' }));
    const editor = screen.getByLabelText('Your code');
    await user.type(editor, ' + b');

    await answer(jsonResponse({ error: 'The AI provider failed.' }, 502));
    expect(await screen.findByRole('alert')).toHaveTextContent('The AI provider failed.');
    expect(editor).toHaveFocus();
    await user.keyboard(' + c');

    expect(editor).toHaveValue('a + b + c');
    expect(apiMock).toHaveBeenCalledTimes(1);
  });

  it('moves no focus for it either when the visitor is nowhere in particular', async () => {
    const user = userEvent.setup();
    const answer = holdReply();
    render(<Home />);
    await typeCode(user, 'a');
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await openReview();
    await user.click(screen.getByRole('button', { name: 'New review' }));
    (document.activeElement as HTMLElement).blur();

    await answer(jsonResponse({ error: 'The AI provider failed.' }, 502));
    await screen.findByRole('alert');
    expect(document.body).toHaveFocus();
  });

  it('goes to the editor and not to Review when it fails on screen', async () => {
    const user = userEvent.setup();
    const answer = holdReply();
    render(<Home />);
    await typeCode(user, 'a');
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await openReview();

    await answer(jsonResponse({ error: 'The AI provider failed.' }, 502));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Your code')).toHaveFocus();
  });

  it('leaves the focus in the address field when an example is refused meanwhile', async () => {
    const user = userEvent.setup();
    const answer = holdReply();
    render(<Home />);
    await runLive(user);
    await user.type(urlInput(), 'lawry98');

    await answer(jsonResponse({ error: 'Busy.' }, 500));
    expect(await screen.findByRole('alert')).toHaveTextContent('Busy.');
    expect(urlInput()).toHaveFocus();
    expect(urlInput()).toHaveValue('lawry98');
  });
});

describe('Without free runs', () => {
  beforeEach(() => {
    creditsBody = { ...creditsStatus(0), resetAt: new Date(Date.now() + 3_600_000).toISOString() };
  });

  it('leads to the key form from Review and from "Run live", without a request', async () => {
    const user = userEvent.setup();
    render(<Home />);
    expect(await within(creditsNotice()).findByText('No free live runs left today.')).toBeInTheDocument();

    await submitUrl(user, PR_URL);
    expect(screen.getByLabelText('API key')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Use your own API key' }));
    await runLive(user);
    const field = screen.getByLabelText('API key');
    expect(field).toHaveFocus();
    expect(apiMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // Said once, beside the count.
    expect(screen.getAllByText(/No free live runs left today/)).toHaveLength(1);

    await fill(user, field, BYOK_KEY);
    await user.click(screen.getByRole('button', { name: 'Use key' }));
    apiMock.mockResolvedValueOnce(liveRunResponse());
    await runLive(user);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
  });

  it('checks the address first, plays recordings, and asks the server again once the day is over', async () => {
    const user = userEvent.setup();
    creditsBody = { ...creditsBody, resetAt: new Date(Date.now() - 1_000).toISOString() };
    render(<Home />);
    await within(creditsNotice()).findByText('No free live runs left today.');
    await submitUrl(user, 'nope');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a GitHub pull request or repository URL');
    expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();

    apiMock.mockResolvedValueOnce(liveRunResponse());
    await submitUrl(user, PR_URL);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
  });
});

describe('Free runs left', () => {
  it('says nothing about them when a recording is played', async () => {
    const user = userEvent.setup();
    const info = vi.spyOn(toast, 'info').mockReturnValue('id');
    apiMock.mockResolvedValueOnce(liveRunResponse({ [CREDITS_REMAINING_HEADER]: '2', [CREDITS_LIMIT_HEADER]: '3' }));
    apiMock.mockResolvedValueOnce(jsonResponse({ ...ANALYSIS, rateLimit: { limit: 3, remaining: 1 } }, 200));
    render(<Home />);
    await runLive(user);
    await screen.findByText(SUMMARY);
    await openLaunch(user);
    await typeCode(user, 'eval(input)');
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await screen.findByText(ANALYSIS.summary);
    expect(info.mock.calls).toEqual([['2 free runs left today'], ['1 free run left today']]);

    await openLaunch(user);
    await watchRecording(user);
    await user.click(await screen.findByRole('button', { name: 'Skip to results' }));
    await screen.findByText(SUMMARY);
    expect(info).toHaveBeenCalledTimes(2);
  });
});

describe('Keyboard and touch on the launch screen', () => {
  it('goes to the editor with "Paste code", and starts the review from there with Ctrl+Enter', async () => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(jsonResponse(ANALYSIS, 200));
    render(<Home />);
    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    const editor = screen.getByLabelText('Your code');
    expect(editor).toHaveFocus();

    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(screen.getByRole('alert')).toHaveTextContent('Paste some code to review.');
    await user.keyboard('eval(input){Control>}{Enter}{/Control}');
    expect(await screen.findByText(ANALYSIS.summary)).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[0])).toEqual({ code: 'eval(input)', language: 'javascript' });
  });

  it('says that a review is starting before it has anything to show', async () => {
    const user = userEvent.setup();
    holdReview([]);
    render(<Home />);
    const status = screen.getAllByRole('status').find((element) => element.textContent === '' && element.tagName === 'P')!;
    await submitUrl(user, PR_URL);
    expect(status).toHaveTextContent('Starting the review');
  });

  it('goes to the title and not into a field on a touch screen, which would raise the keyboard', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('coarse'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(liveRunResponse());
    render(<Home />);
    await submitUrl(user, PR_URL);
    await screen.findByText(SUMMARY);
    await user.click(screen.getByRole('button', { name: 'New review' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Start a review' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Paste code' }));
    expect(screen.getByLabelText('Your code')).not.toHaveFocus();
  });
});

describe('The planted bugs of an example', () => {
  it('are counted once its review is finished, with a way to the lines and to the finding', async () => {
    const user = userEvent.setup();
    const found = { ...FINDING, file: 'src/search.ts', line: 11 };
    const missed = { ...EXAMPLE.bugs[0], id: 'b2', startLine: 2, endLine: 2, title: 'No limit on the result' };
    examples = [{ ...EXAMPLE, bugCount: 2, bugs: [...EXAMPLE.bugs, missed] }];
    const held = holdReview([...STEPS.slice(0, 6), { type: 'finding', finding: found }]);
    render(<Home />);
    await runLive(user);
    await within(await waitFor(findingsList)).findByText(FINDING.issue);
    expect(screen.queryByText('Planted bugs')).not.toBeInTheDocument();

    held.send([DONE]);

    expect(await screen.findByText('1 of 2 found')).toBeInTheDocument();
    await user.click(screen.getByText('Planted bugs'));
    const [first, second] = within(screen.getByRole('list', { name: 'Planted bugs' })).getAllByRole('listitem');
    expect(first).toHaveTextContent(/Search term concatenated into SQL.*Found as f1/);
    expect(second).toHaveTextContent(/No limit on the result.*Missed/);
    await user.click(within(second).getByRole('button', { name: 'line 2' }));
    const source = screen.getByRole('region', { name: 'Source' });
    expect(source.querySelector('[data-finding-start~="b2"]')).not.toBeNull();
    await user.click(within(first).getByRole('button', { name: 'f1' }));
    expect(window.location.hash).toBe('#f1');
  });
});

describe('Multi-agent review', () => {
  const MULTI_AGENT_NOTE =
    'Four specialists review in parallel, then a verifier checks each finding. Slower, still one free run. On some ' +
    'servers it also runs a test to prove a bug.';

  it('is a labelled switch, off by default, with an honest explanation', async () => {
    render(<Home />);
    await examplePane();

    const toggle = multiAgentSwitch();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAccessibleDescription(MULTI_AGENT_NOTE);
    // No measured claim (no percentages or "x times" figures) in the explanation.
    expect(MULTI_AGENT_NOTE).not.toMatch(/\d+(\.\d+)?\s*(%|x\b|times)/);
  });

  it('sends no mode by default and mode "multi-agent" once switched on, for examples and URLs', async () => {
    const user = userEvent.setup();
    apiMock.mockImplementation(async () => liveRunResponse());
    render(<Home />);
    const calls = (count: number) => waitFor(() => expect(apiMock).toHaveBeenCalledTimes(count));
    const nextReview = async () => {
      expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'New review' }));
    };

    // Default: the single-agent body, unchanged.
    await runLive(user);
    await calls(1);
    expect(sentBody(apiMock.mock.calls[0])).toEqual({ demo: 'ts-sql-injection', extras: true });
    await nextReview();

    expect(screen.getByRole('button', { name: 'Review' })).not.toHaveAccessibleDescription();
    await user.click(multiAgentSwitch());
    expect(within(await examplePane()).getByRole('button', { name: 'Run live' })).toHaveAccessibleDescription(
      'A live multi-agent run uses 1 of your 3 free runs.',
    );
    await runLive(user);
    await calls(2);
    expect(sentBody(apiMock.mock.calls[1])).toEqual({ demo: 'ts-sql-injection', mode: 'multi-agent', extras: true });
    await nextReview();

    // The same switch applies to URLs, and describes Review while it is on.
    expect(multiAgentSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Review' })).toHaveAccessibleDescription(MULTI_AGENT_NOTE);
    await fill(user, urlInput(), PR_URL);
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await calls(3);
    expect(sentBody(apiMock.mock.calls[2])).toEqual({ url: PR_URL, mode: 'multi-agent', extras: true });
    await nextReview();

    // The example addresses too.
    await user.click(screen.getByRole('button', { name: /a repository/ }));
    await calls(4);
    expect(sentBody(apiMock.mock.calls[3])).toEqual({
      url: 'https://github.com/lawry98/codereview-ai',
      mode: 'multi-agent',
      extras: true,
    });
    await nextReview();

    // Switched off again: no mode.
    await user.click(multiAgentSwitch());
    await user.click(screen.getByRole('button', { name: 'Review' }));
    await calls(5);
    expect(sentBody(apiMock.mock.calls[4])).toEqual({ url: 'https://github.com/lawry98/codereview-ai', extras: true });
    expect(apiMock.mock.calls.every(([input]) => requestUrl(input) === REVIEW_ENDPOINT)).toBe(true);
  });

  it('toggles from the keyboard and from its label', async () => {
    const user = userEvent.setup();
    render(<Home />);
    await examplePane();

    const toggle = multiAgentSwitch();
    toggle.focus();
    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(screen.getByText('Multi-agent review', { selector: 'label' }));
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    // The own-key link follows it with Tab.
    toggle.focus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Use your own API key' })).toHaveFocus();
  });

  it('is not persisted and does not apply to pasted code or replays', async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    apiMock.mockResolvedValueOnce(jsonResponse(ANALYSIS, 200));
    const { unmount } = render(<Home />);
    await examplePane();
    await user.click(multiAgentSwitch());

    // A replay plays the recording: no review request, whatever the switch says; it stays labelled Simulated.
    await watchRecording(user);
    await user.click(await screen.findByRole('button', { name: 'Skip to results' }));
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(screen.getAllByText('Simulated.')).toHaveLength(1);
    expect(apiMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'New review' }));

    // Pasted code has no switch and its body never carries a mode.
    await typeCode(user, 'eval(input)');
    expect(screen.queryByRole('switch', { name: 'Multi-agent review' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).not.toHaveAccessibleDescription();
    await user.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('Simulated review of the snippet.')).toBeInTheDocument();
    expect(sentBody(apiMock.mock.calls[0])).toEqual({ code: 'eval(input)', language: 'javascript' });

    // Back on the URL form the choice is still on for this page view...
    await openLaunch(user);
    expect(multiAgentSwitch()).toHaveAttribute('aria-checked', 'true');
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).toBe('');
    expect(window.location.search).toBe('');

    // ...but a fresh page starts single-agent again.
    unmount();
    render(<Home />);
    expect(multiAgentSwitch()).toHaveAttribute('aria-checked', 'false');
  });

  it('goes together with the visitor key, which is still never rendered or stored', async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    apiMock.mockImplementation(async () => liveRunResponse());
    render(<Home />);

    await applyKey(user);
    // With an own key there is no free run to speak of.
    expect(multiAgentSwitch()).not.toHaveAccessibleDescription(expect.stringContaining('free run'));
    await user.click(multiAgentSwitch());
    await runLive(user);
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();

    expect(sentBody(apiMock.mock.calls[0])).toEqual({
      demo: 'ts-sql-injection',
      byok: { provider: 'anthropic', apiKey: BYOK_KEY },
      mode: 'multi-agent',
      extras: true,
    });
    expect(document.body.innerHTML).not.toContain(BYOK_KEY);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(BYOK_KEY);
  });
});

describe('A saved review that was deleted', () => {
  it.each([
    ['this one', SHARE_ID, false],
    ['all of them', 'all', false],
    ['another one', 'AnotherIdOfAReview_-0', true],
  ])('after %s, the one in memory says that it is not saved: %s', async (_case, runId, stillSaved) => {
    const user = userEvent.setup();
    apiMock.mockResolvedValueOnce(liveRunResponse({}, [savedFrame(SHARE_ID)]));
    const { unmount } = render(<Home />);
    await submitUrl(user, PR_URL);
    await waitFor(() => expect(window.location.pathname).toBe(`/r/${SHARE_ID}`));
    unmount();
    window.history.pushState(null, '', '/');

    forgetSavedRun(runId);
    render(<Home />);
    await user.click(await screen.findByRole('button', { name: /^Back to lawry98\/codereview-ai#1/ }));
    await openReview();
    expect(window.location.pathname).toBe(stillSaved ? `/r/${SHARE_ID}` : '/');
    expect(screen.queryAllByRole('button', { name: 'Copy link' })).toHaveLength(stillSaved ? 1 : 0);
  });
});

describe('A review that another page asks for', () => {
  const ASKED = { url: 'https://github.com/acme/api/pull/418', mode: 'multi-agent' } as const;
  const push = vi.fn<(href: string) => void>();
  /** What `/pulls` does before the start page opens. */
  function ask(credits: CreditsStatusBody | null = null) {
    push.mockReset();
    requestStart({ ...ASKED, credits }, push);
    expect(push).toHaveBeenCalledExactlyOnceWith('/');
  }

  it('starts by itself as if it had been entered here, once', async () => {
    ask();
    const held = holdReview([]);
    const { unmount } = render(<Home />);
    // The fields are right from the first view on.
    expect(urlInput()).toHaveValue(ASKED.url);
    expect(multiAgentSwitch()).toBeChecked();

    expect(await screen.findByRole('button', { name: 'Starting' })).toHaveFocus();
    // The field is too narrow for the address, and the pane shows something else.
    expect(screen.getByText('Starting the review of acme/api#418.')).toBeInTheDocument();
    expect(screen.getAllByRole('status').map((region) => region.textContent)).toContain('Starting the review of acme/api#418');
    expect(sentBody(apiMock.mock.calls[0])).toMatchObject({ url: ASKED.url, mode: 'multi-agent' });
    held.send(STEPS.slice(0, 1));
    expect(await openReview()).toHaveTextContent('acme/api#418');
    unmount();

    render(<Home />);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(peekPendingStart()).toBeNull();
  });

  it('is refused beside the field, like any other', async () => {
    ask();
    apiMock.mockResolvedValueOnce(jsonResponse({ error: 'Only public repositories can be reviewed here.' }, 404));
    render(<Home />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Only public repositories can be reviewed here.');
    expect(urlInput()).toHaveFocus();
    expect(urlInput()).toHaveValue(ASKED.url);
  });

  it('opens the form for an own key when no free runs are left, and spends nothing', async () => {
    creditsBody = { ...creditsStatus(0), resetAt: '2099-01-02T00:00:00.000Z' };
    ask(creditsBody);
    render(<Home />);
    await waitFor(() => expect(screen.getByLabelText('API key')).toHaveFocus());
    expect(urlInput()).toHaveValue(ASKED.url);
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('takes the place of a finished review that is open here, without opening the page again', async () => {
    const user = userEvent.setup();
    render(<Home />);
    apiMock.mockResolvedValueOnce(liveRunResponse({}, [savedFrame(SHARE_ID)]));
    await submitUrl(user, PR_URL);
    await openReview();
    await waitFor(() => expect(window.location.pathname).toBe(`/r/${SHARE_ID}`));

    const held = holdReview([]);
    push.mockReset();
    act(() => requestStart(ASKED, push));
    expect(push).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Starting' })).toHaveFocus();
    expect(urlInput()).toHaveValue(ASKED.url);
    expect(window.location.pathname).toBe('/');
    held.send(STEPS.slice(0, 1));
    expect(await openReview()).toHaveTextContent('acme/api#418');
  });

  it('is forgotten when the start page did not open in time', () => {
    ask();
    vi.setSystemTime(Date.now() + 31_000);
    render(<Home />);
    expect(urlInput()).toHaveValue('');
    expect(peekPendingStart()).toBeNull();
    vi.useRealTimers();
  });

  it('never comes from an address', async () => {
    window.history.replaceState(null, '', `/?url=${encodeURIComponent(PR_URL)}&mode=multi-agent&start=1#${PR_URL}`);
    render(<Home />);
    await examplePane();
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect(urlInput()).toHaveValue('');
    expect(multiAgentSwitch()).not.toBeChecked();
    expect(apiMock).not.toHaveBeenCalled();
  });
});

describe('For somebody who is signed in', () => {
  const OCTOCAT: Viewer = { login: 'octocat', github: 'connected', reviewMode: 'multi-agent' };
  const signIn = (viewer: Viewer = OCTOCAT) => act(() => setClientSession({ state: 'signed_in', viewer }));

  beforeEach(() => {
    document.cookie = `${SIGNED_IN_COOKIE}=1`;
    setClientSession({ state: 'unknown' });
  });
  afterEach(() => {
    document.cookie = `${SIGNED_IN_COOKIE}=; max-age=0`;
    setClientSession({ state: 'unknown' });
  });

  it('the line under the address leads to their pull requests, and the switch stands as their account says', async () => {
    render(<Home />);
    expect(screen.getByRole('button', { name: /^Try a pull request/ })).toBeInTheDocument();
    signIn();
    expect(await screen.findByRole('link', { name: 'your pull requests' })).toHaveAttribute('href', '/pulls');
    expect(screen.queryByRole('button', { name: /^Try a pull request/ })).not.toBeInTheDocument();
    expect(urlInput()).toHaveAccessibleDescription(
      'Public repositories on github.com, or pick one of your pull requests.',
    );
    expect(multiAgentSwitch()).toBeChecked();
    // Everything of the account goes with the sign-in.
    act(() => setClientSession({ state: 'signed_out' }));
    expect(screen.queryByRole('link', { name: 'your pull requests' })).not.toBeInTheDocument();
    expect(multiAgentSwitch()).not.toBeChecked();
  });

  it('the account does not move a switch that was touched, nor one that a review was started with', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Home />);
    await user.click(multiAgentSwitch());
    await user.click(multiAgentSwitch());
    signIn();
    await screen.findByRole('link', { name: 'your pull requests' });
    expect(multiAgentSwitch()).not.toBeChecked();
    unmount();

    forgetReviewMemory();
    act(() => setClientSession({ state: 'unknown' }));
    holdReview([]);
    render(<Home />);
    await submitUrl(user, PR_URL);
    signIn();
    await screen.findByRole('link', { name: 'your pull requests' });
    expect(multiAgentSwitch()).not.toBeChecked();
    expect(sentBody(apiMock.mock.calls[0])).not.toHaveProperty('mode', 'multi-agent');
  });

  it('nothing is loaded in a browser where nobody signed in', async () => {
    document.cookie = `${SIGNED_IN_COOKIE}=; max-age=0`;
    render(<Home />);
    signIn();
    await examplePane();
    expect(screen.queryByRole('link', { name: 'your pull requests' })).not.toBeInTheDocument();
  });
});
