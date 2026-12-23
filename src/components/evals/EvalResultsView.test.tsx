// @vitest-environment jsdom
/**
 * TEST-ONLY FIXTURES. Every results object in this file is built here by hand to exercise the view: none is a
 * measurement, none is written to disk, and the numbers mean nothing beyond the arithmetic the assertions check.
 * Each one is validated with the real published schemas, so the view is tested on data a real run could produce.
 */
import { render, screen, within } from '@testing-library/react';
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
  type EvalExpectedBug,
  type EvalFinding,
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
}

/** A full-suite, non-simulated results object over `cases` (the suite is exactly these cases), schema-validated. */
function buildResults(cases: EvalCaseResult[], options: FixtureOptions = {}): PublishedEvalResults {
  const provider = options.provider ?? 'anthropic';
  const model = options.model ?? 'claude-opus-5-5';
  const createdAt = options.createdAt ?? '2026-12-01T10:00:00.000Z';
  const configId = evalConfigId('single-agent', provider, model);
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
    config: { id: configId, mode: 'single-agent', provider, model, limits: { ...DEFAULT_AGENT_LIMITS }, budgetUsd: 10 },
    price: { ...price },
    suite: suiteOf(withModel, options.suiteDigest ?? DIGEST_A),
    matching: { version: options.matchingVersion ?? MATCHING_RULE_VERSION, lineTolerance: LINE_TOLERANCE },
    complete: stopped === undefined,
    stoppedReason: stopped?.skipReason ?? null,
    ...aggregateResults(withModel, { costUsd: withModel.reduce((total, c) => total + c.costUsd, 0) }),
    cases: withModel,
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
  it('shows "No results yet" and how to run a live benchmark, with no metric, for an empty index', () => {
    const { container } = render(<EvalResultsView index={indexOf([])} />);

    expect(screen.getByRole('heading', { name: 'No results yet' })).toBeInTheDocument();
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
    expect(within(card).getByRole('heading', { level: 3 })).toHaveTextContent('Anthropic claude-opus-5-5');
    // tp 2, fp 2, fn 1: precision 2/4, recall 2/3, F1 4/7.
    expect(stat(card, 'Precision')).toBe('0.500');
    expect(stat(card, 'Recall')).toBe('0.667');
    expect(stat(card, 'F1')).toBe('0.571');
    expect(stat(card, 'Cost per review')).toBe('$0.30');
    expect(stat(card, 'Total spend')).toBe('$0.90');
    expect(card).toHaveTextContent('budget $10');
    expect(stat(card, 'Latency p50 / p95')).toBe('20.0 s / 30.0 s');
    expect(stat(card, 'Errors')).toBe('0');
    expect(stat(card, 'Clean-case false positives')).toBe('1');
    expect(card).toHaveTextContent('1 of 1 clean cases flagged');
    expect(screen.getByTestId('eval-counts')).toHaveTextContent(
      '2 true positives, 2 false positives, 1 missed bugs, 0 neutral findings over 3 reviews',
    );

    const byCategory = within(card).getByRole('table', { name: 'Recall by category' });
    expect(within(byCategory).getByRole('row', { name: /Security/ })).toHaveTextContent('1 / 11.000');
    expect(within(byCategory).getByRole('row', { name: /Bug/ })).toHaveTextContent('0 / 10.000');
    expect(within(byCategory).queryByRole('row', { name: /Refactoring/ })).toBeNull();
    const bySeverity = within(card).getByRole('table', { name: 'Recall by severity' });
    expect(within(bySeverity).getByRole('row', { name: /Warning/ })).toHaveTextContent('1 / 20.500');

    expect(within(card).getByText('1 Dec 2026')).toHaveAttribute('dateTime', '2026-12-01T10:00:00.000Z');
    expect(within(card).getByText('abcdef1')).toBeInTheDocument();
    expect(card).toHaveTextContent('2026-12-01-single-agent-anthropic-claude-opus-5-5.json');
    expect(screen.queryByTestId('eval-partial')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByText('No results yet')).toBeNull();
  });

  it('lists every case in a collapsed per-case table', () => {
    render(<EvalResultsView index={indexOf([buildResults([ALPHA, CLEAN, GAMMA])])} />);

    const details = screen.getByText('Per-case results (3 cases)').closest('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    expect(screen.getByTestId('eval-case-ts-fixture-alpha')).toHaveTextContent(
      'ts-fixture-alphaTypeScriptdone2111010.0 s$0.30',
    );
    expect(screen.getByTestId('eval-case-clean-py-fixture')).toHaveTextContent('clean-py-fixture(clean)Python');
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
    expect(screen.getByTestId('eval-case-ts-fixture-alpha')).toHaveTextContent('error (provider_error)');
    expect(screen.getByTestId('eval-case-go-fixture-gamma')).toHaveTextContent('skipped (budget)');
  });

  it('shows n/a for undefined ratios', () => {
    const results = buildResults([CLEAN, skipped(ALPHA, 'aborted'), skipped(GAMMA, 'aborted')]);
    render(<EvalResultsView index={indexOf([results])} />);

    const card = screen.getByTestId('eval-result');
    expect(within(card).getByTestId('eval-partial')).toHaveTextContent('Partial: 1 of 3 cases, stopped: aborted');
    expect(stat(card, 'Precision')).toBe('0.000');
    expect(stat(card, 'Recall')).toBe('n/a');
    expect(stat(card, 'F1')).toBe('n/a');
    expect(within(card).getAllByText('No planted bugs in the cases that ran.')).toHaveLength(2);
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
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['Anthropic claude-opus-5-5', 'OpenAI gpt-5']);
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
      expect(screen.getByRole('heading', { name: 'No results yet' })).toBeInTheDocument();
      expect(screen.queryByTestId('eval-result')).toBeNull();
      expect(container.textContent).not.toMatch(/Precision|\d\.\d{3}/);
      unmount();
    }
  });
});
