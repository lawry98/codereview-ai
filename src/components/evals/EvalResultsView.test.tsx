// @vitest-environment jsdom
/**
 * TEST-ONLY FIXTURES. Every results object in this file is built here by hand to exercise the view: none is a
 * measurement, none is written to disk, and the numbers mean nothing beyond the arithmetic the assertions check.
 * Each one is validated with the real published schemas, so the view is tested on data a real run could produce.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { DEFAULT_AGENT_LIMITS } from '@/core/agent/types';
import { aggregateResults } from '@/core/evals/match';
import { LINE_TOLERANCE, MATCHING_RULE_VERSION } from '@/core/evals/rules';
import {
  evalConfigId,
  evalResultsId,
  PublishedEvalIndexSchema,
  PublishedEvalResultsSchema,
  type EvalCaseResult,
  type EvalCaseVerification,
  type EvalExpectedBug,
  type EvalFinding,
  type EvalMode,
  type EvalSkipReason,
  type PublishedEvalIndex,
  type PublishedEvalResults,
  type SuiteSummary,
} from '@/core/evals/schema';
import { getModelPrice } from '@/core/llm/pricing';
import { FINDING_CATEGORIES, LANGUAGE_IDS, type FindingCategory, type Severity } from '@/core/review/schema';

import EvalResultsView from './EvalResultsView';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

function bug(id: string, category: FindingCategory, severity: Severity, startLine: number): EvalExpectedBug {
  return { id, file: 'src/app.ts', startLine, endLine: startLine + 2, category, severity, title: `Fixture bug ${id}` };
}

function finding(id: string, category: FindingCategory, line: number): EvalFinding {
  return { id, file: 'src/app.ts', line, endLine: null, category, severity: 'warning', issue: `Fixture finding ${id}` };
}

const DONE = {
  origin: 'eval',
  status: 'done',
  skipReason: null,
  errorCode: null,
  stopReason: 'finished',
  steps: 4,
  model: 'fixture-model',
} as const satisfies Partial<EvalCaseResult>;

/** Buggy: one of two planted bugs found, plus one false positive. */
const ALPHA: EvalCaseResult = {
  ...DONE,
  id: 'ts-fixture-alpha',
  languages: ['typescript'],
  clean: false,
  latencyMs: 10_000,
  costUsd: 0.3,
  usage: { inputTokens: 10_000, outputTokens: 2_000 },
  expected: [bug('b1', 'security', 'critical', 10), bug('b2', 'bug', 'warning', 30)],
  findings: [finding('f1', 'security', 11), finding('f2', 'best_practice', 60)],
  matches: [{ bugId: 'b1', findingId: 'f1' }],
  missed: ['b2'],
  falsePositives: ['f2'],
  neutral: [],
  tp: 1,
  fp: 1,
  fn: 1,
};

/** Clean: one false positive. */
const CLEAN: EvalCaseResult = {
  ...DONE,
  id: 'clean-py-fixture',
  languages: ['python'],
  clean: true,
  latencyMs: 20_000,
  costUsd: 0.2,
  usage: { inputTokens: 8_000, outputTokens: 1_000 },
  expected: [],
  findings: [finding('f1', 'bug', 5)],
  matches: [],
  missed: [],
  falsePositives: ['f1'],
  neutral: [],
  tp: 0,
  fp: 1,
  fn: 0,
};

/** Buggy: its one planted bug found. */
const GAMMA: EvalCaseResult = {
  ...DONE,
  id: 'go-fixture-gamma',
  languages: ['go'],
  clean: false,
  latencyMs: 30_000,
  costUsd: 0.4,
  usage: { inputTokens: 12_000, outputTokens: 3_000 },
  expected: [bug('b1', 'performance', 'warning', 20)],
  findings: [finding('f1', 'performance', 21)],
  matches: [{ bugId: 'b1', findingId: 'f1' }],
  missed: [],
  falsePositives: [],
  neutral: [],
  tp: 1,
  fp: 0,
  fn: 0,
};

/** The case as the budget or an abort left it: never reviewed, not scored. */
function skipped(result: EvalCaseResult, reason: EvalSkipReason): EvalCaseResult {
  return {
    ...result,
    status: 'skipped',
    skipReason: reason,
    stopReason: null,
    steps: null,
    latencyMs: null,
    costUsd: 0,
    usage: null,
    model: null,
    findings: [],
    matches: [],
    missed: [],
    falsePositives: [],
    neutral: [],
    tp: 0,
    fp: 0,
    fn: 0,
  };
}

/** The case as a failed review left it: nothing found, its bugs missed. */
function errored(result: EvalCaseResult): EvalCaseResult {
  return {
    ...result,
    status: 'error',
    errorCode: 'provider_error',
    stopReason: null,
    steps: null,
    latencyMs: 5_000,
    costUsd: 0.05,
    findings: [],
    matches: [],
    missed: result.expected.map((expected) => expected.id),
    falsePositives: [],
    neutral: [],
    tp: 0,
    fp: 0,
    fn: result.expected.length,
  };
}

function suiteOf(cases: readonly EvalCaseResult[], digest: string): SuiteSummary {
  const byLanguage = Object.fromEntries(
    LANGUAGE_IDS.map((language) => [language, cases.filter((c) => c.languages.includes(language)).length]),
  ) as SuiteSummary['byLanguage'];
  const byCategory = Object.fromEntries(
    FINDING_CATEGORIES.map((category) => [
      category,
      cases.flatMap((c) => c.expected).filter((expected) => expected.category === category).length,
    ]),
  ) as SuiteSummary['byCategory'];
  return {
    caseCount: cases.length,
    demoCount: 0,
    evalCount: cases.length,
    cleanCount: cases.filter((c) => c.clean).length,
    bugCount: cases.reduce((total, c) => total + c.expected.length, 0),
    byLanguage,
    byCategory,
    digest,
  };
}

interface FixtureOptions {
  provider?: 'anthropic' | 'openai';
  model?: string;
  createdAt?: string;
  suiteDigest?: string;
  matchingVersion?: number;
  mode?: EvalMode;
}

/** A full-suite, non-simulated results object over `cases` (the suite is exactly these cases), schema-validated. */
function buildResults(cases: EvalCaseResult[], options: FixtureOptions = {}): PublishedEvalResults {
  const provider = options.provider ?? 'anthropic';
  const model = options.model ?? 'claude-opus-5-5';
  const mode = options.mode ?? 'single-agent';
  const createdAt = options.createdAt ?? '2026-12-01T10:00:00.000Z';
  const configId = evalConfigId(mode, provider, model);
  const price = getModelPrice(provider, model);
  if (!price) throw new Error(`fixture: no price for ${provider}/${model}`);
  const withModel = cases.map((c) => (c.model === null ? c : { ...c, model }));
  const stopped = withModel.find((c) => c.status === 'skipped');
  return PublishedEvalResultsSchema.parse({
    v: 1,
    id: evalResultsId(createdAt, configId),
    createdAt,
    finishedAt: new Date(Date.parse(createdAt) + 30 * 60_000).toISOString(),
    simulated: false,
    subset: false,
    commit: 'abcdef1234567890abcdef1234567890abcdef12',
    config: { id: configId, mode, provider, model, limits: { ...DEFAULT_AGENT_LIMITS }, budgetUsd: 10 },
    price: { ...price },
    suite: suiteOf(withModel, options.suiteDigest ?? DIGEST_A),
    matching: { version: options.matchingVersion ?? MATCHING_RULE_VERSION, lineTolerance: LINE_TOLERANCE },
    complete: stopped === undefined,
    stoppedReason: stopped?.skipReason ?? null,
    ...aggregateResults(withModel, { costUsd: withModel.reduce((total, c) => total + c.costUsd, 0), mode }),
    cases: withModel,
  });
}

/** A done case as a multi-agent run reports it: what the merge step and the verifier changed. */
function verified(result: EvalCaseResult, verification: EvalCaseVerification): EvalCaseResult {
  return { ...result, verification };
}

/**
 * The same three cases reviewed in multi-agent mode (slower and dearer here, by construction): ALPHA keeps its two
 * findings (4 reported, 1 merged, 1 dropped), the verifier drops all 3 findings on CLEAN, GAMMA keeps its one.
 * After: tp 2, fp 1, fn 1. Before the verifier: tp 2, fp 5, fn 1.
 */
const MULTI_ALPHA = verified(
  { ...ALPHA, latencyMs: 40_000, costUsd: 0.9 },
  { reported: 4, merged: 1, dropped: 1, before: { tp: 1, fp: 2, fn: 1, neutral: 0 } },
);
const MULTI_CLEAN = verified(
  { ...CLEAN, latencyMs: 50_000, costUsd: 0.6, findings: [], falsePositives: [], fp: 0 },
  { reported: 3, merged: 0, dropped: 3, before: { tp: 0, fp: 3, fn: 0, neutral: 0 } },
);
const MULTI_GAMMA = verified(
  { ...GAMMA, latencyMs: 60_000, costUsd: 1.2 },
  { reported: 1, merged: 0, dropped: 0, before: { tp: 1, fp: 0, fn: 0, neutral: 0 } },
);

function multiResults(options: FixtureOptions = {}, cases = [MULTI_ALPHA, MULTI_CLEAN, MULTI_GAMMA]) {
  return buildResults(cases, { createdAt: '2026-12-03T10:00:00.000Z', ...options, mode: 'multi-agent' });
}

/** The body rows of a table, cell by cell. */
function tableRows(table: HTMLElement): string[][] {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.children].map((cell) => cell.textContent ?? ''));
}

/** The comparison table's rows as [label, single-agent cell, multi-agent cell, difference], without the explanations. */
function comparisonRows(table: HTMLElement): string[][] {
  return tableRows(table).map(([label, ...cells], index) => {
    const heading = within(table).getAllByRole('rowheader')[index];
    return [label.replace(heading.querySelector('span')?.textContent ?? '', ''), ...cells];
  });
}

function indexOf(results: PublishedEvalResults[], suiteDigest = DIGEST_A): PublishedEvalIndex {
  const suite = results[0]?.suite ?? suiteOf([ALPHA, CLEAN, GAMMA], suiteDigest);
  return PublishedEvalIndexSchema.parse({ v: 1, suite: { ...suite, digest: suiteDigest }, results });
}

/** The value shown in the stat tile labelled `label` within `container`. */
function stat(container: HTMLElement, label: string): string {
  const term = within(container).getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent ?? '';
}

describe('EvalResultsView', () => {
  it('shows "No results published yet" and how to run a live benchmark, with no metric, for an empty index', () => {
    const { container } = render(<EvalResultsView index={indexOf([])} />);

    expect(screen.getByRole('heading', { name: 'No results published yet' })).toBeInTheDocument();
    expect(container).toHaveTextContent('npm run eval -- --live');
    expect(container).toHaveTextContent('ANTHROPIC_API_KEY');
    expect(container).toHaveTextContent('OPENAI_API_KEY');
    expect(container).toHaveTextContent('EVAL_BUDGET_USD caps spend (default $10)');
    expect(container).toHaveTextContent('Mock runs are simulated and never shown here');
    expect(screen.queryByTestId('eval-result')).toBeNull();
    expect(container.textContent).not.toMatch(/Precision|Recall|F1|%|\d\.\d{3}/);
  });

  it('formats the headline metrics, cost, latency and group recalls of a complete run', () => {
    const results = buildResults([ALPHA, CLEAN, GAMMA]);
    render(<EvalResultsView index={indexOf([results])} />);

    const card = screen.getByTestId('eval-result');
    expect(within(card).getByRole('heading', { level: 3 })).toHaveTextContent('Anthropic claude-opus-5-5, Single-agent');
    // Catches, misses and false alarms stand side by side, each with what it is counted from.
    const outcome = within(card).getByRole('list', { name: 'Outcome' });
    expect(within(outcome).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Planted bugs found2 of 31 missed',
      'Correct findings2 of 42 false positives',
      'Clean cases left alone0 of 11 of 1 clean cases flagged',
    ]);
    // tp 2, fp 2, fn 1: precision 2/4, recall 2/3, F1 4/7.
    expect(stat(card, 'Precision')).toBe('0.500');
    expect(stat(card, 'Recall')).toBe('0.667');
    expect(stat(card, 'F1')).toBe('0.571');
    expect(stat(card, 'Cost per review')).toBe('$0.30');
    expect(stat(card, 'Total spend')).toBe('$0.90');
    expect(card).toHaveTextContent('budget $10');
    expect(stat(card, 'Latency p50 / p95')).toBe('20.0 s / 30.0 s');
    expect(stat(card, 'Tokens per review')).toBe('12,000');
    expect(stat(card, 'Steps per review')).toBe('4.0');
    expect(stat(card, 'Errors')).toBe('0');
    expect(stat(card, 'Clean-case false positives')).toBe('1');
    expect(card).toHaveTextContent('1 of 1 clean cases flagged');
    expect(screen.getByTestId('eval-counts')).toHaveTextContent(
      '2 true positives, 2 false positives, 1 missed bug, 0 neutral findings over 3 reviews',
    );

    const byCategory = within(card).getByRole('table', { name: 'Recall by category' });
    expect(within(byCategory).getByRole('row', { name: /Security/ })).toHaveTextContent('1 of 11.000');
    expect(within(byCategory).getByRole('row', { name: /Bug/ })).toHaveTextContent('0 of 10.000');
    expect(within(byCategory).queryByRole('row', { name: /Refactoring/ })).toBeNull();
    const bySeverity = within(card).getByRole('table', { name: 'Recall by severity' });
    expect(within(bySeverity).getByRole('row', { name: /Warning/ })).toHaveTextContent('1 of 20.500');

    expect(within(card).getByText('1 Dec 2026')).toHaveAttribute('dateTime', '2026-12-01T10:00:00.000Z');
    expect(within(card).getByText('abcdef1')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /2026-12-01-single-agent-anthropic-claude-opus-5-5\.json/ })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/evals\/results\/2026-12-01-single-agent-anthropic-claude-opus-5-5\.json$/),
    );
    expect(screen.queryByTestId('eval-partial')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByText('No results published yet')).toBeNull();
  });

  it('lists every case in a collapsed per-case table', () => {
    render(<EvalResultsView index={indexOf([buildResults([ALPHA, CLEAN, GAMMA])])} />);

    const details = screen.getByText('Per-case results (3 cases)').closest('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    expect(screen.getByTestId('eval-case-ts-fixture-alpha')).toHaveTextContent(
      'ts-fixture-alphaMissed 1 of 2TypeScript2111010.0 s$0.30',
    );
    expect(screen.getByTestId('eval-case-clean-py-fixture')).toHaveTextContent('clean-py-fixture(clean)FlaggedPython0001');
  });

  it('labels a run the budget stopped early as partial and shows its skipped and failed cases', () => {
    const results = buildResults([errored(ALPHA), CLEAN, skipped(GAMMA, 'budget')], {
      provider: 'openai',
      model: 'gpt-5',
    });
    expect(results.complete).toBe(false);
    render(<EvalResultsView index={indexOf([results])} />);

    const card = screen.getByTestId('eval-result');
    expect(within(card).getByTestId('eval-partial')).toHaveTextContent('Partial: 2 of 3 cases, stopped: budget');
    expect(within(card).getByRole('heading', { level: 3 })).toHaveTextContent('OpenAI gpt-5');
    // tp 0, fp 1, fn 2 over the two cases that ran; the skipped case is excluded.
    expect(stat(card, 'Precision')).toBe('0.000');
    expect(stat(card, 'Recall')).toBe('0.000');
    expect(stat(card, 'F1')).toBe('0.000');
    expect(stat(card, 'Errors')).toBe('1');
    expect(card).toHaveTextContent('of 2 reviews run');
    expect(screen.getByTestId('eval-case-ts-fixture-alpha')).toHaveTextContent('Review failed (provider_error)');
    expect(screen.getByTestId('eval-case-go-fixture-gamma')).toHaveTextContent('Not run (budget)');
  });

  it('shows n/a for undefined ratios', () => {
    const results = buildResults([CLEAN, skipped(ALPHA, 'aborted'), skipped(GAMMA, 'aborted')]);
    render(<EvalResultsView index={indexOf([results])} />);

    const card = screen.getByTestId('eval-result');
    expect(within(card).getByTestId('eval-partial')).toHaveTextContent('Partial: 1 of 3 cases, stopped: aborted');
    expect(stat(card, 'Precision')).toBe('0.000');
    expect(stat(card, 'Recall')).toBe('n/a');
    expect(stat(card, 'F1')).toBe('n/a');
    // In the outcome and in both recall tables.
    expect(within(card).getAllByText('No planted bugs in the cases that ran.')).toHaveLength(3);
  });

  it('flags a run from another suite or matching rule', () => {
    const stale = buildResults([ALPHA, CLEAN, GAMMA], { suiteDigest: DIGEST_A, matchingVersion: MATCHING_RULE_VERSION + 1 });
    render(<EvalResultsView index={indexOf([stale], DIGEST_B)} />);

    const notes = screen.getAllByRole('note');
    expect(notes).toHaveLength(2);
    expect(notes[0]).toHaveTextContent('Suite changed since this run');
    expect(notes[1]).toHaveTextContent(`Scored under matching rule version ${MATCHING_RULE_VERSION + 1}`);
  });

  it('renders one card per config in index order, partial only where a run is incomplete', () => {
    const anthropic = buildResults([ALPHA, CLEAN, GAMMA], { createdAt: '2026-12-02T08:00:00.000Z' });
    const openai = buildResults([ALPHA, CLEAN, skipped(GAMMA, 'budget')], {
      provider: 'openai',
      model: 'gpt-5',
      createdAt: '2026-12-01T08:00:00.000Z',
    });
    render(<EvalResultsView index={indexOf([anthropic, openai])} />);

    const cards = screen.getAllByTestId('eval-result');
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual([
      'Anthropic claude-opus-5-5 (single-agent)',
      'OpenAI gpt-5 (single-agent)',
    ]);
    expect(screen.queryByTestId('eval-comparison')).toBeNull();
    expect(within(cards[0]).queryByTestId('eval-partial')).toBeNull();
    expect(within(cards[1]).getByTestId('eval-partial')).toHaveTextContent('Partial: 2 of 3 cases, stopped: budget');
  });

  it('never renders a simulated or subset run as a result, even if one reaches the index', () => {
    const real = buildResults([ALPHA, CLEAN, GAMMA]);
    // Bypasses the schema on purpose: the index can never hold these.
    const simulated = { ...real, simulated: true } as unknown as PublishedEvalResults;
    const subset = { ...real, subset: true } as unknown as PublishedEvalResults;
    const mock = { ...real, config: { ...real.config, provider: 'mock' } } as unknown as PublishedEvalResults;

    for (const result of [simulated, subset, mock]) {
      const { container, unmount } = render(
        <EvalResultsView index={{ v: 1, suite: real.suite, results: [result] }} />,
      );
      expect(screen.getByRole('heading', { name: 'No results published yet' })).toBeInTheDocument();
      expect(screen.queryByTestId('eval-result')).toBeNull();
      expect(container.textContent).not.toMatch(/Precision|\d\.\d{3}/);
      unmount();
    }
  });

  it('compares single-agent and multi-agent results of one model side by side, with the verifier before -> after', () => {
    const single = buildResults([ALPHA, CLEAN, GAMMA], { createdAt: '2026-12-02T10:00:00.000Z' });
    const multi = multiResults();
    expect(multi.totals.verification).toEqual({
      reported: 8,
      merged: 1,
      dropped: 4,
      precisionBefore: 0.2857,
      recallBefore: 0.6667,
      f1Before: 0.4,
    });
    // Newest first, as the index lists them.
    render(<EvalResultsView index={indexOf([multi, single])} />);

    const comparisons = screen.getAllByTestId('eval-comparison');
    expect(comparisons).toHaveLength(1);
    const comparison = comparisons[0];
    expect(comparison).toHaveAttribute('aria-label', 'Anthropic claude-opus-5-5: single-agent and multi-agent');
    expect(within(comparison).getByRole('heading', { level: 3 })).toHaveTextContent(
      'Anthropic claude-opus-5-5: single-agent and multi-agent',
    );
    const table = within(comparison).getByRole('table', {
      name: 'Single-agent and multi-agent results for Anthropic claude-opus-5-5',
    });
    const headers = within(table).getAllByRole('columnheader').map((header) => header.textContent);
    expect(headers).toEqual(['Metric', 'Single-agent2 Dec 2026', 'Multi-agent3 Dec 2026', 'Difference']);
    expect(comparisonRows(table)).toEqual([
      ['Precision', '0.500 2 of 4 findings', '0.667 2 of 3 findings', '+0.167'],
      ['Recall', '0.667 2 of 3 bugs', '0.667 2 of 3 bugs', 'same'],
      ['F1', '0.571', '0.667', '+0.096'],
      ['Clean cases with false positives', '1 of 1', '0 of 1', '−1'],
      ['Cost per review', '$0.30', '$0.90', '+$0.60'],
      ['Latency p50 / p95', '20.0 s / 30.0 s', '50.0 s / 60.0 s', '+30.0 s / +30.0 s'],
    ]);
    expect(within(comparison).queryByRole('note')).toBeNull();

    // Both result cards follow the table, single-agent first, each with its details.
    const group = screen.getByTestId('eval-model-group');
    const cards = within(group).getAllByTestId('eval-result');
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual([
      'Anthropic claude-opus-5-5 (single-agent)',
      'Anthropic claude-opus-5-5 (multi-agent)',
    ]);
    expect(within(cards[0]).queryByTestId('eval-verification')).toBeNull();
    expect(within(cards[1]).getByTestId('eval-verification')).toHaveTextContent(
      'The specialists reported 8 findings. 1 was merged as a duplicate and the verifier dropped 4. ' +
        'The rates before it are over the same cases.',
    );
    const verifier = within(cards[1]).getByRole('table', { name: 'Rates before and after the verifier' });
    expect(tableRows(verifier)).toEqual([
      ['Precision', '0.286', '0.667', '+0.381'],
      ['Recall', '0.667', '0.667', 'same'],
      ['F1', '0.400', '0.667', '+0.267'],
    ]);
    expect(within(cards[0]).queryByRole('table', { name: 'Rates before and after the verifier' })).toBeNull();
    expect(stat(cards[1], 'Precision')).toBe('0.667');
    expect(screen.getAllByTestId('eval-result')).toHaveLength(2);
  });

  it('shows a model with only one mode as before: its card alone, with no comparison table', () => {
    const multi = multiResults({ provider: 'openai', model: 'gpt-5' });
    const single = buildResults([ALPHA, CLEAN, GAMMA]);
    render(<EvalResultsView index={indexOf([multi, single])} />);

    expect(screen.queryByTestId('eval-comparison')).toBeNull();
    expect(screen.queryByTestId('eval-model-group')).toBeNull();
    const cards = screen.getAllByTestId('eval-result');
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual([
      'OpenAI gpt-5 (multi-agent)',
      'Anthropic claude-opus-5-5 (single-agent)',
    ]);
    expect(within(cards[0]).getByRole('heading', { level: 3 })).toHaveTextContent('Multi-agent');
    expect(within(cards[0]).getByRole('table', { name: 'Rates before and after the verifier' })).toHaveTextContent('0.286');
    expect(within(cards[1]).queryByTestId('eval-verification')).toBeNull();
  });

  it('groups by provider and model: one comparison for the model with both modes, single cards for the rest', () => {
    const results = [
      multiResults(),
      buildResults([ALPHA, CLEAN, GAMMA], { provider: 'openai', model: 'gpt-5', createdAt: '2026-12-02T12:00:00.000Z' }),
      buildResults([ALPHA, CLEAN, GAMMA], { createdAt: '2026-12-02T10:00:00.000Z' }),
    ];
    render(<EvalResultsView index={indexOf(results)} />);

    const comparisons = screen.getAllByTestId('eval-comparison');
    expect(comparisons).toHaveLength(1);
    expect(comparisons[0]).toHaveAttribute('aria-label', 'Anthropic claude-opus-5-5: single-agent and multi-agent');
    expect(screen.getAllByTestId('eval-result').map((card) => card.getAttribute('aria-label'))).toEqual([
      'Anthropic claude-opus-5-5 (single-agent)',
      'Anthropic claude-opus-5-5 (multi-agent)',
      'OpenAI gpt-5 (single-agent)',
    ]);
  });

  it('flags a comparison of a partial run or of runs on different suites', () => {
    const single = buildResults([ALPHA, CLEAN, GAMMA], { createdAt: '2026-12-02T10:00:00.000Z' });
    const multi = multiResults({ suiteDigest: DIGEST_B }, [MULTI_ALPHA, MULTI_CLEAN, skipped(GAMMA, 'budget')]);
    expect(multi.complete).toBe(false);
    render(<EvalResultsView index={indexOf([multi, single])} />);

    const comparison = screen.getByTestId('eval-comparison');
    const notes = within(comparison).getAllByRole('note');
    expect(notes).toHaveLength(2);
    expect(notes[0]).toHaveTextContent('These two runs reviewed different versions of the suite');
    expect(notes[1]).toHaveTextContent('A partial run covers only the cases that ran before it stopped');
    const table = within(comparison).getByRole('table');
    expect(within(table).getAllByRole('columnheader')[2]).toHaveTextContent('Multi-agent (partial)');
    expect(within(table).getAllByRole('columnheader')[1]).not.toHaveTextContent('partial');
    // Runs that do not compare get no difference.
    expect(within(table).queryByRole('columnheader', { name: 'Difference' })).toBeNull();
  });

  it('never puts a simulated or subset multi-agent run into a comparison', () => {
    const single = buildResults([ALPHA, CLEAN, GAMMA], { createdAt: '2026-12-02T10:00:00.000Z' });
    const real = multiResults();
    // Bypasses the schema on purpose: the index can never hold these.
    const simulated = { ...real, simulated: true } as unknown as PublishedEvalResults;
    const subset = { ...real, subset: true } as unknown as PublishedEvalResults;

    for (const result of [simulated, subset]) {
      const { container, unmount } = render(
        <EvalResultsView index={{ v: 1, suite: single.suite, results: [result, single] }} />,
      );
      expect(screen.queryByTestId('eval-comparison')).toBeNull();
      expect(screen.queryByTestId('eval-verification')).toBeNull();
      const cards = screen.getAllByTestId('eval-result');
      expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['Anthropic claude-opus-5-5 (single-agent)']);
      expect(container).not.toHaveTextContent(/multi-agent/i);
      unmount();
    }
  });

  it('opens a case to its planted bugs, the findings that matched them and the false positives', async () => {
    const user = userEvent.setup();
    render(<EvalResultsView index={indexOf([multiResults()])} />);
    const alpha = screen.getByRole('button', { name: 'ts-fixture-alpha', hidden: true });
    expect(alpha).toHaveAttribute('aria-expanded', 'false');
    await user.click(alpha);

    const details = document.getElementById(alpha.getAttribute('aria-controls')!)!;
    const [found, missed] = within(details).getAllByRole('listitem', { hidden: true });
    expect(found).toHaveTextContent('FoundFixture bug b1');
    expect(found).toHaveTextContent('src/app.ts:10-12');
    expect(found).toHaveTextContent('Reported as f1: Fixture finding f1');
    expect(missed).toHaveTextContent('MissedFixture bug b2');
    expect(details).toHaveTextContent('False positivesReported as f2: Fixture finding f2');
    expect(details).toHaveTextContent(
      'Verifier: 4 findings reported, 1 merged, 1 dropped. Before it: 1 found, 1 missed, 2 false positives.',
    );
    expect(details).toHaveTextContent('4 steps');

    await user.click(alpha);
    expect(within(screen.getByTestId('eval-result')).queryByText(/Fixture finding f1/)).toBeNull();
  });

  it('filters the cases by what went wrong', async () => {
    const user = userEvent.setup();
    render(<EvalResultsView index={indexOf([buildResults([ALPHA, CLEAN, errored(GAMMA)])])} />);
    const shown = () => screen.getAllByTestId(/^eval-case-/).map((row) => row.dataset.testid);
    const filter = (name: string) => screen.getByRole('button', { name, hidden: true });
    expect(shown()).toHaveLength(3);
    expect(filter('All 3')).toHaveAttribute('aria-pressed', 'true');

    await user.click(filter('Missed a bug 1'));
    expect(shown()).toEqual(['eval-case-ts-fixture-alpha']);
    await user.click(filter('False positives 2'));
    expect(shown()).toEqual(['eval-case-ts-fixture-alpha', 'eval-case-clean-py-fixture']);
    await user.click(filter('Failed or not run 1'));
    expect(shown()).toEqual(['eval-case-go-fixture-gamma']);
    await user.click(filter('All 3'));
    expect(shown()).toHaveLength(3);
  });

  it('renders what a model wrote as text, never as HTML', async () => {
    const user = userEvent.setup();
    const hostile = { ...ALPHA, findings: ALPHA.findings.map((f) => ({ ...f, issue: '<img src=x onerror="alert(1)">' })) };
    const { container } = render(<EvalResultsView index={indexOf([buildResults([hostile, CLEAN, GAMMA])])} />);
    await user.click(screen.getByRole('button', { name: 'ts-fixture-alpha', hidden: true }));
    expect(container).toHaveTextContent('<img src=x onerror="alert(1)">');
    expect(container.querySelector('img')).toBeNull();
  });

  it('mentions --mode multi-agent in the empty state, still with no numbers', () => {
    const { container } = render(<EvalResultsView index={indexOf([])} />);
    expect(container).toHaveTextContent('Add --mode multi-agent to benchmark the multi-agent reviewer');
    expect(screen.queryByTestId('eval-comparison')).toBeNull();
    // The only figure is the default budget ($10).
    expect(container.textContent?.replace('(default $10)', '')).not.toMatch(/\d/);
  });

  it('says in one word that nothing was wrong with a clean case, and leaves out steps that changed nothing', async () => {
    const user = userEvent.setup();
    const quiet = { ...CLEAN, falsePositives: [], findings: [], fp: 0 };
    const [first, ...rest] = multiResults().cases;
    const result = multiResults();
    const untouched = {
      ...result,
      cases: [{ ...first, verification: { ...first.verification!, merged: 0, dropped: 0 } }, ...rest],
      totals: { ...result.totals, verification: { ...result.totals.verification!, merged: 0, dropped: 0 } },
    };
    const { rerender } = render(<EvalResultsView index={{ ...indexOf([result]), results: [untouched] }} />);
    expect(screen.getByTestId('eval-verification')).toHaveTextContent('None was a duplicate, and the verifier dropped none.');
    const button = screen.getByRole('button', { name: first.id, hidden: true });
    await user.click(button);
    expect(document.getElementById(button.getAttribute('aria-controls')!)).toHaveTextContent(/Verifier: 4 findings reported\. Before it/);

    rerender(<EvalResultsView index={indexOf([buildResults([ALPHA, quiet, GAMMA])])} />);
    // One word, and the count of false positives stays in its own column.
    expect(screen.getByTestId('eval-case-clean-py-fixture')).toHaveTextContent('clean-py-fixture(clean)CleanPython');
  });
});
