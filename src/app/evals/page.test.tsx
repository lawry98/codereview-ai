// @vitest-environment jsdom
/**
 * The /evals page. The one results object below is a TEST-ONLY FIXTURE built by hand (validated with the real
 * published schema): it is not a measurement and is never written anywhere.
 */
import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_AGENT_LIMITS } from '@/core/agent/types';
import { aggregateResults } from '@/core/evals/match';
import { getPublishedEvals } from '@/core/evals/published';
import { COMPATIBLE_CATEGORY_PAIRS, LINE_TOLERANCE, MATCHING_RULE_VERSION } from '@/core/evals/rules';
import {
  evalConfigId,
  evalResultsId,
  PublishedEvalIndexSchema,
  PublishedEvalResultsSchema,
  type EvalCaseResult,
  type PublishedEvalIndex,
} from '@/core/evals/schema';
import { getModelPrice, PRICE_TABLE } from '@/core/llm/pricing';

import { publicSource } from '@/components/evals/EvalMethodology';

import EvalsPage, { dynamic, metadata } from './page';

vi.mock('@/core/evals/published', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/evals/published')>();
  return { ...actual, getPublishedEvals: vi.fn(actual.getPublishedEvals) };
});

const { getPublishedEvals: realGetPublishedEvals } =
  await vi.importActual<typeof import('@/core/evals/published')>('@/core/evals/published');

/** The committed suite with no results: what the page shows until a real run is committed under evals/results/. */
function emptyIndex(): PublishedEvalIndex {
  return { ...realGetPublishedEvals(), results: [] };
}

/**
 * Test-only: a non-simulated run over a 2-case suite whose second case the budget skipped. Its suite digest differs
 * from the committed one, so the page must flag it.
 */
function partialIndex(): PublishedEvalIndex {
  const provider = 'anthropic';
  const model = 'claude-opus-5-5';
  const price = getModelPrice(provider, model);
  if (!price) throw new Error('fixture: no price');
  const found: EvalCaseResult = {
    id: 'ts-fixture-page',
    origin: 'eval',
    languages: ['typescript'],
    clean: false,
    status: 'done',
    skipReason: null,
    errorCode: null,
    stopReason: 'finished',
    steps: 3,
    latencyMs: 12_000,
    costUsd: 0.25,
    usage: { inputTokens: 9_000, outputTokens: 1_500 },
    model,
    expected: [
      { id: 'b1', file: 'a.ts', startLine: 4, endLine: 6, category: 'security', severity: 'critical', title: 'Fixture' },
    ],
    findings: [
      { id: 'f1', file: 'a.ts', line: 5, endLine: null, category: 'security', severity: 'critical', issue: 'Fixture' },
    ],
    matches: [{ bugId: 'b1', findingId: 'f1' }],
    missed: [],
    falsePositives: [],
    neutral: [],
    tp: 1,
    fp: 0,
    fn: 0,
  };
  const skippedClean: EvalCaseResult = {
    ...found,
    id: 'clean-py-fixture-page',
    languages: ['python'],
    clean: true,
    status: 'skipped',
    skipReason: 'budget',
    stopReason: null,
    steps: null,
    latencyMs: null,
    costUsd: 0,
    usage: null,
    model: null,
    expected: [],
    findings: [],
    matches: [],
    tp: 0,
  };
  const cases = [found, skippedClean];
  const createdAt = '2026-12-05T09:00:00.000Z';
  const configId = evalConfigId('single-agent', provider, model);
  const committed = realGetPublishedEvals();
  const result = PublishedEvalResultsSchema.parse({
    v: 1,
    id: evalResultsId(createdAt, configId),
    createdAt,
    finishedAt: '2026-12-05T09:10:00.000Z',
    simulated: false,
    subset: false,
    commit: '1234567',
    config: { id: configId, mode: 'single-agent', provider, model, limits: { ...DEFAULT_AGENT_LIMITS }, budgetUsd: 0.3 },
    price: { ...price },
    suite: {
      caseCount: 2,
      demoCount: 0,
      evalCount: 2,
      cleanCount: 1,
      bugCount: 1,
      byLanguage: { typescript: 1, python: 1 },
      byCategory: { bug: 0, security: 1, performance: 0, best_practice: 0, refactoring: 0 },
      digest: 'c'.repeat(64),
    },
    matching: { version: MATCHING_RULE_VERSION, lineTolerance: LINE_TOLERANCE },
    complete: false,
    stoppedReason: 'budget',
    ...aggregateResults(cases, { costUsd: 0.25 }),
    cases,
  });
  return PublishedEvalIndexSchema.parse({ v: 1, suite: committed.suite, results: [result] });
}

function region(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

afterEach(() => {
  vi.mocked(getPublishedEvals).mockReset();
  vi.mocked(getPublishedEvals).mockImplementation(realGetPublishedEvals);
});

describe('/evals page', () => {
  it('is statically rendered with the title "Evals"', () => {
    expect(dynamic).toBe('force-static');
    expect(metadata.title).toBe('Evals');
  });

  it('renders the committed index (intro, results, benchmark, methodology)', () => {
    render(<EvalsPage />);

    expect(getPublishedEvals).toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1, name: 'Evals' })).toBeInTheDocument();
    for (const name of ['Results', 'Benchmark', 'Methodology']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
  });

  it('without results says so first, then how to run npm run eval, and shows no metric', () => {
    vi.mocked(getPublishedEvals).mockReturnValue(emptyIndex());
    const { container } = render(<EvalsPage />);

    const results = region('Results');
    expect(within(results).getByRole('heading', { name: 'No results published yet' })).toBeInTheDocument();
    expect(results).toHaveTextContent('npm run eval -- --live');
    expect(results).toHaveTextContent('None has been published so far');
    expect(results).toHaveTextContent('ANTHROPIC_API_KEY or OPENAI_API_KEY set');
    // The commands are for the maintainer: closed at first.
    expect(within(results).getByText('Run the benchmark yourself').closest('details')).not.toHaveAttribute('open');
    expect(results).toHaveTextContent('EVAL_BUDGET_USD caps spend (default $10)');
    expect(results).toHaveTextContent('Mock runs are simulated and never shown here');
    expect(results).toHaveTextContent('Add --mode multi-agent to benchmark the multi-agent reviewer');
    expect(results.textContent).not.toMatch(/\d\.\d|Precision|Recall|F1|Cost per review|→/);
    expect(screen.queryByTestId('eval-result')).toBeNull();
    expect(screen.queryByTestId('eval-comparison')).toBeNull();
    expect(screen.queryByTestId('eval-verification')).toBeNull();
    // No percentage or rate anywhere on the page.
    expect(container.textContent).not.toMatch(/%/);
  });

  it('describes the suite from the committed index', () => {
    const { suite } = emptyIndex();
    const languages = Object.values(suite.byLanguage).filter((count) => (count ?? 0) > 0).length;
    render(<EvalsPage />);

    const benchmark = within(region('Benchmark')).getByTestId('eval-suite');
    expect(benchmark).toHaveTextContent(`The suite has ${suite.caseCount} cases`);
    expect(benchmark).toHaveTextContent(`${suite.cleanCount} are clean`);
    expect(benchmark).toHaveTextContent(`${suite.bugCount} planted bugs`);
    const figures = screen.getByText('planted bugs', { selector: 'dt' }).closest('dl')!;
    expect([...figures.querySelectorAll('dd')].map((figure) => figure.textContent)).toEqual(
      [suite.caseCount, suite.bugCount, suite.cleanCount, languages].map(String),
    );
    expect(benchmark).toHaveTextContent(`${languages} languages`);
    expect(benchmark).toHaveTextContent(`${suite.demoCount} reused from the demo examples`);
    const byCategory = within(benchmark).getByRole('heading', { name: 'Planted bugs by category' }).parentElement!;
    expect(within(byCategory).getByText('Security').nextElementSibling).toHaveTextContent(
      String(suite.byCategory.security),
    );
    expect(within(byCategory).queryByText('Refactoring')).toBeNull();
    const byLanguage = within(benchmark).getByRole('heading', { name: 'Cases by language' }).parentElement!;
    expect(within(byLanguage).getAllByRole('listitem')).toHaveLength(languages);
    // Longest bar first.
    const counts = within(byLanguage).getAllByRole('listitem').map((item) => Number(item.children[1].textContent));
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  it('has a contents list whose links all lead somewhere', () => {
    const { container } = render(<EvalsPage />);
    const contents = screen.getByRole('navigation', { name: 'Contents' });
    const targets = within(contents).getAllByRole('link').map((link) => link.getAttribute('href')!);
    expect(targets).toEqual(expect.arrayContaining(['#results', '#benchmark', '#methodology', '#matching']));
    for (const target of targets) expect(container.querySelector(target)).not.toBeNull();
    // Nothing is published, and the list does not pretend otherwise.
    expect(within(contents).getByRole('link', { name: 'Results None yet' })).toBeInTheDocument();
  });

  it('lists the published models in the contents', () => {
    vi.mocked(getPublishedEvals).mockReturnValue(partialIndex());
    const { container } = render(<EvalsPage />);
    const link = screen.getByRole('link', { name: 'Anthropic claude-opus-5-5' });
    expect(container.querySelector(link.getAttribute('href')!)).toContainElement(screen.getByTestId('eval-result'));
    expect(screen.getByRole('link', { name: 'Results 1 run' })).toBeInTheDocument();
  });

  it('shows a real result from the index: metrics, partial label and the suite-changed note', () => {
    vi.mocked(getPublishedEvals).mockReturnValue(partialIndex());
    render(<EvalsPage />);

    const results = region('Results');
    expect(within(results).queryByText('No results published yet')).toBeNull();
    const card = within(results).getByTestId('eval-result');
    expect(within(card).getByTestId('eval-partial')).toHaveTextContent('Partial: 1 of 2 cases, stopped: budget');
    expect(within(card).getByText('Precision', { selector: 'dt' }).nextElementSibling).toHaveTextContent('1.000');
    expect(within(card).getByText('Recall', { selector: 'dt' }).nextElementSibling).toHaveTextContent('1.000');
    expect(within(card).getByText('F1', { selector: 'dt' }).nextElementSibling).toHaveTextContent('1.000');
    expect(within(card).getByText('Cost per review', { selector: 'dt' }).nextElementSibling).toHaveTextContent(
      '$0.25',
    );
    expect(within(card).getByRole('note')).toHaveTextContent('Suite changed since this run');
  });

  it('renders the methodology from the matching rule and the price table', () => {
    render(<EvalsPage />);

    const methodology = region('Methodology');
    expect(within(methodology).getByTestId('line-tolerance')).toHaveTextContent(`±${LINE_TOLERANCE}`);
    expect(LINE_TOLERANCE).toBe(3);
    expect(methodology).toHaveTextContent('±3');
    expect(methodology).toHaveTextContent('Bug ↔ Security');
    expect(methodology).toHaveTextContent('Best practice ↔ Refactoring');
    expect(within(methodology).getAllByText(/ ↔ /)).toHaveLength(COMPATIBLE_CATEGORY_PAIRS.length);
    expect(methodology).toHaveTextContent('Neutral zones');
    expect(methodology).toHaveTextContent('micro-averaged');
    expect(methodology).toHaveTextContent('n/a');
    expect(methodology).toHaveTextContent('EVAL_BUDGET_USD caps the spend of a run (default $10)');
    expect(methodology).toHaveTextContent('nearest-rank percentiles');
    expect(methodology).toHaveTextContent('Simulated runs (the Mock provider) and runs over part of the suite are never published here');

    const prices = within(methodology).getByRole('table', { name: /Prices used to meter eval runs/ });
    const realRows = PRICE_TABLE.filter((row) => row.provider !== 'mock');
    expect(within(prices).getAllByRole('row')).toHaveLength(realRows.length + 1);
    for (const row of realRows) {
      const cells = within(prices).getByText(row.model).closest('tr')!;
      expect(cells).toHaveTextContent(row.asOf);
      expect(cells).toHaveTextContent(publicSource(row.source));
    }
    // Notes to whoever runs the evals are not for visitors, but an unchecked price still says so.
    expect(prices.textContent).not.toMatch(/P\d+-[A-Z]\d+|in this environment|confirm before|model table/);
    expect(within(prices).getByText('gpt-5').closest('tr')).toHaveTextContent(
      'OpenAI gpt-5 launch price (2025-08-07), not checked against the current price list; no cache-write premium',
    );
    expect(within(prices).queryByText('*')).toBeNull();

    const multiAgent = within(methodology).getByTestId('multi-agent-methodology');
    expect(within(methodology).getByRole('heading', { level: 3, name: 'Multi-agent mode' })).toBeInTheDocument();
    expect(within(multiAgent).getAllByRole('listitem')).toHaveLength(4);
    expect(multiAgent).toHaveTextContent('Sandbox proofs are off in evals');
  });
});
