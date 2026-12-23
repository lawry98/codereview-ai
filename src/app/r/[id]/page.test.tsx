// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound } from 'next/navigation';

import { getRun } from '@/core';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import { RunRecordingSchema, type RunRecording } from '@/core/runs/recording';

import RunPage, { dynamic, generateMetadata, runtime } from './page';

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  }),
}));

vi.mock('@/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core')>();
  return { ...actual, getRun: vi.fn() };
});

// The replay is a client component with its own tests: here only its props matter.
vi.mock('@/components/RunReplay', () => ({
  default: ({ recording, speed }: { recording: RunRecording; speed: number }) => (
    <div data-testid="run-replay" data-id={recording.id} data-speed={String(speed)} />
  ),
}));

const SIMULATED_NOTE = 'Produced by the deterministic Mock provider, not a real AI model.';
const SHARE_ID = 'AbCdEfGhIjKlMnOpQrStUv';

/** Every variable `getConfig` / `getStore` read that could make them throw or pick Upstash. */
const ENV_VARS = [
  'AI_PROVIDER',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'DEMO_SIGNING_SECRET',
] as const;

const STEPS: RunEventInput[] = [
  { type: 'step_started', stepId: 'step-1', label: 'Step 1', kind: 'review' },
  { type: 'tool_call', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', input: {} },
  { type: 'tool_result', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', ok: true, summary: '2 changed files' },
];

const SIMULATED_DONE: RunEventInput = {
  type: 'done',
  summary: 'Simulated review: two issues found in the search endpoint.',
  overallScore: 4,
  findingCount: 2,
  usage: { inputTokens: 1200, outputTokens: 300 },
  provider: 'mock',
  model: 'mock-reviewer',
  simulated: true,
  durationMs: 1500,
};

function makeRecording(
  terminal: RunEventInput,
  overrides: Partial<Omit<RunRecording, 'events'>> = {},
): RunRecording {
  const id = overrides.id ?? 'demo-ts-sql-injection';
  const events: RunEvent[] = [];
  let tick = 0;
  const emitter = createRunEmitter(id, (event) => events.push(event), {
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
  for (const input of [...STEPS, terminal]) emitter.emit(input);
  return RunRecordingSchema.parse({
    v: 1,
    id,
    createdAt: '2026-01-01T09:30:00.000Z',
    expiresAt: null,
    target: { kind: 'demo', slug: 'ts-sql-injection' },
    label: 'demo/ts-sql-injection',
    provider: 'mock',
    model: 'mock-reviewer',
    simulated: true,
    events,
    ...overrides,
  });
}

const SIMULATED = makeRecording(SIMULATED_DONE);

const LIVE = makeRecording(
  { ...SIMULATED_DONE, summary: 'Two issues found.', provider: 'anthropic', model: 'claude-opus-4-7', simulated: false },
  {
    id: SHARE_ID,
    expiresAt: '2026-01-31T09:30:00.000Z',
    target: { kind: 'github_pr', owner: 'octo', repo: 'shop', number: 7 },
    label: 'octo/shop#7',
    provider: 'anthropic',
    model: 'claude-opus-4-7',
    simulated: false,
  },
);

function props(id: string, query: Record<string, string | string[] | undefined> = {}) {
  return { params: Promise.resolve({ id }), searchParams: Promise.resolve(query) };
}

async function renderPage(id: string, query?: Record<string, string | string[] | undefined>) {
  return render(await RunPage(props(id, query)));
}

beforeEach(() => {
  for (const name of ENV_VARS) vi.stubEnv(name, undefined);
  vi.mocked(getRun).mockImplementation(async (id) =>
    id === SIMULATED.id ? SIMULATED : id === LIVE.id ? LIVE : null,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('/r/[id] page', () => {
  it('is dynamic and runs on Node', () => {
    expect(dynamic).toBe('force-dynamic');
    expect(runtime).toBe('nodejs');
  });

  it('calls notFound for an unknown or expired id', async () => {
    await expect(RunPage(props('nope'))).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(notFound).toHaveBeenCalledTimes(1);
    expect(getRun).toHaveBeenCalledWith('nope', { store: expect.objectContaining({ kind: 'memory' }) });
  });

  it('renders the Simulated badge, the Mock note and the final result of a simulated recording', async () => {
    await renderPage(SIMULATED.id);

    expect(notFound).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1, name: 'demo/ts-sql-injection' })).toBeInTheDocument();
    expect(screen.getByText('Simulated')).toBeInTheDocument();
    expect(screen.getByText(SIMULATED_NOTE)).toBeInTheDocument();
    expect(screen.getByText('Demo recording')).toBeInTheDocument();
    expect(screen.getByText('Mock provider')).toBeInTheDocument();
    expect(screen.getByText('mock-reviewer')).toBeInTheDocument();
    expect(screen.getByText('1 Jan 2026, 09:30 UTC')).toBeInTheDocument();
    expect(screen.queryByText('Link expires:')).not.toBeInTheDocument();

    const result = screen.getByRole('region', { name: 'Final result' });
    expect(result).toHaveTextContent('Final result: score 4/10, 2 findings');
    expect(result).toHaveTextContent('Simulated review: two issues found in the search endpoint.');

    const replay = screen.getByTestId('run-replay');
    expect(replay).toHaveAttribute('data-id', SIMULATED.id);
    expect(replay).toHaveAttribute('data-speed', '1');
  });

  it('puts the header and final result in the server-rendered HTML (no JavaScript needed)', async () => {
    const html = renderToStaticMarkup(await RunPage(props(SIMULATED.id)));
    expect(html).toContain('Simulated');
    expect(html).toContain(SIMULATED_NOTE);
    expect(html).toContain('Simulated review: two issues found in the search endpoint.');
    expect(html).toContain('score 4/10');
  });

  it('renders a stored live run without a Simulated label and with its expiry', async () => {
    await renderPage(SHARE_ID);

    expect(screen.getByRole('heading', { level: 1, name: 'octo/shop#7' })).toBeInTheDocument();
    expect(screen.getByText('Shared run')).toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(screen.getByText('claude-opus-4-7')).toBeInTheDocument();
    expect(screen.getByText('31 Jan 2026, 09:30 UTC')).toBeInTheDocument();
    expect(screen.queryByText('Simulated')).not.toBeInTheDocument();
    expect(screen.queryByText(SIMULATED_NOTE)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Final result' })).toHaveTextContent('Two issues found.');
  });

  it('renders the error of a run that failed', async () => {
    const failed = makeRecording(
      { type: 'error', code: 'upstream', message: 'GitHub rate limit reached.', retryable: true },
      { id: 'demo-failed-run' },
    );
    vi.mocked(getRun).mockResolvedValueOnce(failed);
    await renderPage(failed.id);

    const result = screen.getByRole('region', { name: 'Final result' });
    expect(result).toHaveTextContent('This run ended with an error');
    expect(result).toHaveTextContent('GitHub rate limit reached.');
  });

  it.each([
    [{ speed: '2' }, '2'],
    [{ speed: '100' }, '8'],
    [{ speed: '0.1' }, '0.5'],
    [{ speed: 'fast' }, '1'],
    [{ speed: '' }, '1'],
    [{ speed: ['4', '8'] }, '4'],
    [{}, '1'],
  ])('passes ?speed=%j to the replay clamped (%s)', async (query, expected) => {
    await renderPage(SIMULATED.id, query);
    expect(screen.getByTestId('run-replay')).toHaveAttribute('data-speed', expected);
  });

  describe('generateMetadata', () => {
    it('titles the page with the run label and keeps it out of search engines', async () => {
      await expect(generateMetadata(props(SIMULATED.id))).resolves.toEqual({
        title: 'Review run · demo/ts-sql-injection',
        robots: { index: false, follow: false },
      });
    });

    it('is noindex for unknown ids too', async () => {
      await expect(generateMetadata(props('nope'))).resolves.toEqual({
        title: 'Run not found',
        robots: { index: false, follow: false },
      });
    });
  });
});
