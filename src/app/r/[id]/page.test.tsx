// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { cleanup, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound } from 'next/navigation';

import { buildRunReport, getDemoExample, getRun, listDemoExamples } from '@/core';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import { scoreCase } from '@/core/evals/match';
import { RunRecordingSchema, type RunRecording } from '@/core/runs/recording';

import { done, reviewedSource, RICH_FINDINGS, SINGLE_INPUTS, singleRun, stampRun } from '@/test/run-fixtures';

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

/** The page of a recording the store holds. */
async function stagedPage(recording: RunRecording) {
  vi.mocked(getRun).mockResolvedValueOnce(recording);
  return RunPage(props(recording.id));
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

const sourcePane = () => screen.getByRole('region', { name: 'Source' });
const phase = () => document.querySelector('[data-phase]')?.getAttribute('data-phase');

/** The single-agent run of `run-fixtures` as a stored review of a GitHub pull request. */
const STORED = RunRecordingSchema.parse({
  ...LIVE,
  events: stampRun([...SINGLE_INPUTS, done({ findingCount: 2, provider: 'anthropic', model: 'claude-opus-4-7' })]),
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

  it('shows a demo recording as finished, with the name it has on the start page and with its code', async () => {
    await renderPage(SIMULATED.id);

    expect(notFound).not.toHaveBeenCalled();
    expect(phase()).toBe('done');
    expect(screen.getByRole('heading', { level: 1, name: 'Product search endpoint' })).toBeInTheDocument();
    expect(screen.getByText('demo/ts-sql-injection')).toBeInTheDocument();
    expect(screen.getByText('Simulated.')).toBeInTheDocument();
    expect(screen.getByText(/Recorded with the built-in Mock provider, not a real AI model/)).toBeInTheDocument();
    expect(screen.getByText('Demo recording, 1 Jan 2026')).toBeInTheDocument();
    expect(screen.getByText('Mock provider')).toBeInTheDocument();
    expect(screen.getByText('mock-reviewer')).toBeInTheDocument();
    expect(screen.getByText('1 Jan 2026, 09:30 UTC')).toBeInTheDocument();
    expect(screen.queryByText(/Link expires/)).not.toBeInTheDocument();
    expect(screen.getByText('Simulated review: two issues found in the search endpoint.')).toBeInTheDocument();
    expect(sourcePane()).toHaveTextContent('productsRouter');
  });

  it('has the result, every finding and the Simulated sentence in the server HTML (no JavaScript needed)', async () => {
    const html = renderToStaticMarkup(await RunPage(props(SIMULATED.id)));
    expect(html).toContain('Simulated.');
    expect(html).toContain('not a real AI model');
    expect(html).toContain('Simulated review: two issues found in the search endpoint.');
    expect(html).toContain('/10');

    const stored = document.createElement('div');
    stored.innerHTML = renderToStaticMarkup(await stagedPage(STORED));
    for (const { id, issue, suggestion } of [RICH_FINDINGS.f1, RICH_FINDINGS.f4]) {
      expect(stored.querySelector(`a[href="#${id}"]`)).not.toBeNull();
      expect(stored.textContent).toContain(issue);
      expect(stored.textContent).toContain(suggestion);
    }
  });

  it.each(listDemoExamples().map(({ slug, bugCount }) => [slug, bugCount]))(
    'says how many planted bugs of %s the review found, by the rule of the evals',
    async (slug, bugCount) => {
      const recording = RunRecordingSchema.parse(JSON.parse(readFileSync(`demo/recordings/${slug}.json`, 'utf8')));
      const { findings } = buildRunReport(recording.events, {
        label: recording.label,
        runBy: { provider: recording.provider, model: recording.model, simulated: recording.simulated },
      });
      const found = scoreCase(findings, getDemoExample(slug)!.answerKey).tp;
      const page = document.createElement('div');
      page.innerHTML = renderToStaticMarkup(await stagedPage(recording));
      expect(page.textContent).toContain(`Planted bugs ${found} of ${bugCount} found`);
    },
  );

  it('never sends the planted bugs of a demo to the browser', async () => {
    const example = getDemoExample('ts-sql-injection')!;
    expect(example.answerKey.bugs.length).toBeGreaterThan(0);
    const page = JSON.stringify(((await RunPage(props(SIMULATED.id))) as { props: unknown }).props);
    expect(page).not.toContain('answerKey');
    for (const bug of example.answerKey.bugs) {
      expect(page).not.toContain(bug.title);
      expect(page).not.toContain(bug.explanation);
    }
  });

  it('shows a stored pull request review with its dates and links to GitHub, and no Simulated label', async () => {
    render(await stagedPage(STORED));

    expect(screen.getByRole('heading', { level: 1, name: 'octo/shop#7' })).toBeInTheDocument();
    expect(screen.getByText('Shared run, 1 Jan 2026, link expires 31 Jan 2026')).toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(screen.getByText('claude-opus-4-7')).toBeInTheDocument();
    expect(screen.queryByText(/^Simulated/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Open pull request/ })).toHaveAttribute(
      'href',
      'https://github.com/octo/shop/pull/7',
    );
  });

  it('has the diff of a pull request in the server HTML, with the findings in it', async () => {
    const source = reviewedSource();
    const recording = RunRecordingSchema.parse({ ...LIVE, source, model: 'claude-opus-5-5', events: singleRun() });
    const html = renderToStaticMarkup(await stagedPage(recording));
    const page = new DOMParser().parseFromString(html, 'text/html');
    const pane = page.querySelector('section[aria-label="Source"]')?.textContent;
    const { file, issue } = RICH_FINDINGS.f1;
    expect(pane).toContain(file!);
    expect(pane).toContain(issue);
    const added = source.files.find(({ path }) => path === file)!.patch!.split('\n').find((line) => line.startsWith('+'))!;
    expect(pane).toContain(added.slice(1).trim());
  });

  it('shows the code of a shared run of a demo example too', async () => {
    const shared = RunRecordingSchema.parse({ ...LIVE, target: SIMULATED.target, label: SIMULATED.label });
    render(await stagedPage(shared));
    expect(screen.getByText(/^Shared run/)).toBeInTheDocument();
    expect(sourcePane()).toHaveTextContent('productsRouter');
  });

  it('still opens an old recording without a target, and one of an example that is gone', async () => {
    render(await stagedPage(RunRecordingSchema.parse({ ...LIVE, target: null })));
    expect(phase()).toBe('done');
    expect(screen.getByRole('heading', { level: 1, name: 'octo/shop#7' })).toBeInTheDocument();
    cleanup();
    const gone = { ...LIVE, target: { kind: 'demo', slug: 'no-longer-there' }, label: 'demo/no-longer-there' };
    render(await stagedPage(RunRecordingSchema.parse(gone)));
    expect(phase()).toBe('done');
    expect(screen.getByRole('heading', { level: 1, name: 'demo/no-longer-there' })).toBeInTheDocument();
  });

  it('shows the error of a run that failed', async () => {
    const failed = makeRecording(
      { type: 'error', code: 'upstream', message: 'GitHub rate limit reached.', retryable: true },
      { id: 'demo-failed-run' },
    );
    render(await stagedPage(failed));
    expect(phase()).toBe('failed');
    expect(screen.getByRole('alert')).toHaveTextContent('GitHub rate limit reached.');
  });

  it.each([
    [{ speed: '2' }, 2],
    [{ speed: '100' }, 8],
    [{ speed: '0.1' }, 0.5],
    [{ speed: 'fast' }, 1],
    [{ speed: '' }, 1],
    [{ speed: ['4', '8'] }, 4],
    [{}, null],
  ])('replays on load only when ?speed= is there, clamped (%j -> %s)', async (query, expected) => {
    const page = (await RunPage(props(SIMULATED.id, query))) as { props: { autoplaySpeed: number | null } };
    expect(page.props.autoplaySpeed).toBe(expected);
  });

  describe('generateMetadata', () => {
    it('titles the page with what was reviewed and keeps it out of search engines', async () => {
      await expect(generateMetadata(props(SIMULATED.id))).resolves.toEqual({
        title: 'Review of Product search endpoint',
        robots: { index: false, follow: false },
      });
      await expect(generateMetadata(props(SHARE_ID))).resolves.toMatchObject({ title: 'Review of octo/shop#7' });
    });

    it('is noindex for unknown ids too', async () => {
      await expect(generateMetadata(props('nope'))).resolves.toEqual({
        title: 'Review not available',
        robots: { index: false, follow: false },
      });
    });
  });
});
