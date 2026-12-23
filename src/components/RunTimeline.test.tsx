// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import RunTimeline from '@/components/RunTimeline';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import type { FindingWithId } from '@/core/review/schema';
import { SANDBOX_ERROR_MESSAGES } from '@/core/sandbox/types';

/** Stamps and validates events exactly like a real run, so every fixture is a valid `RunEvent`. */
function run(inputs: RunEventInput[]): RunEvent[] {
  const events: RunEvent[] = [];
  const emitter = createRunEmitter('run-test', (event) => events.push(event), {
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  });
  for (const input of inputs) emitter.emit(input);
  return events;
}

function finding(overrides: Partial<FindingWithId> & Pick<FindingWithId, 'id'>): FindingWithId {
  return {
    category: 'bug',
    severity: 'warning',
    file: 'src/app/page.tsx',
    line: 12,
    endLine: null,
    issue: `Issue ${overrides.id}`,
    suggestion: `Suggestion ${overrides.id}`,
    fixedCode: null,
    ...overrides,
  };
}

const F1 = finding({ id: 'f1', issue: 'Loose equality compares a string with a number' });
const F2 = finding({
  id: 'f2',
  category: 'security',
  severity: 'critical',
  file: 'src/lib/run.ts',
  line: 3,
  endLine: 5,
  issue: 'eval() on user input allows code execution',
});

const PR_STEPS: RunEventInput[] = [
  { type: 'step_started', stepId: 'source', label: 'Fetching lawry98/codereview-ai#1', kind: 'tool' },
  { type: 'step_started', stepId: 'step-1', label: 'Step 1', kind: 'review' },
  { type: 'tool_call', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', input: {} },
  { type: 'tool_result', stepId: 'step-1', callId: 'c1', name: 'get_pr_diff', ok: true, summary: '3 changed files (+8 -8)' },
  { type: 'step_started', stepId: 'step-2', label: 'Step 2', kind: 'review' },
  {
    type: 'tool_call',
    stepId: 'step-2',
    callId: 'c2',
    name: 'read_file',
    input: { path: 'src/app/page.tsx', startLine: null, endLine: null },
  },
  {
    type: 'tool_result',
    stepId: 'step-2',
    callId: 'c2',
    name: 'read_file',
    ok: true,
    summary: 'Read src/app/page.tsx lines 1-120 of 120',
  },
  {
    type: 'tool_call',
    stepId: 'step-2',
    callId: 'c3',
    name: 'read_file',
    input: { path: 'missing.ts', startLine: 10, endLine: 20 },
  },
  { type: 'tool_result', stepId: 'step-2', callId: 'c3', name: 'read_file', ok: false, summary: 'File not found: missing.ts' },
  { type: 'tool_call', stepId: 'step-2', callId: 'c4', name: 'search_code', input: { query: 'eval(', path: null } },
  { type: 'tool_result', stepId: 'step-2', callId: 'c4', name: 'search_code', ok: true, summary: '1 match in 1 file' },
  { type: 'step_started', stepId: 'step-3', label: 'Step 3', kind: 'review' },
  { type: 'tool_call', stepId: 'step-3', callId: 'c5', name: 'report_finding', input: { ...F1, id: undefined } },
  { type: 'finding', finding: F1 },
  {
    type: 'tool_result',
    stepId: 'step-3',
    callId: 'c5',
    name: 'report_finding',
    ok: true,
    summary: 'Recorded f1: warning bug at src/app/page.tsx:12',
  },
  { type: 'tool_call', stepId: 'step-3', callId: 'c6', name: 'report_finding', input: { ...F2, id: undefined } },
  { type: 'finding', finding: F2 },
  {
    type: 'tool_result',
    stepId: 'step-3',
    callId: 'c6',
    name: 'report_finding',
    ok: true,
    summary: 'Recorded f2: critical security at src/lib/run.ts:3',
  },
  { type: 'step_started', stepId: 'step-4', label: 'Step 4', kind: 'review' },
  {
    type: 'tool_call',
    stepId: 'step-4',
    callId: 'c7',
    name: 'finish',
    input: { summary: 'Two problems.', overallScore: 4 },
  },
  { type: 'tool_result', stepId: 'step-4', callId: 'c7', name: 'finish', ok: true, summary: 'Finished with score 4/10' },
];

function done(overrides: Partial<Extract<RunEventInput, { type: 'done' }>> = {}): RunEventInput {
  return {
    type: 'done',
    summary: 'Two problems: a loose comparison and an eval of user input.',
    overallScore: 4,
    findingCount: 2,
    usage: { inputTokens: 12_345, outputTokens: 678 },
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    simulated: false,
    durationMs: 1_500,
    stopReason: 'finished',
    steps: 4,
    ...overrides,
  };
}

function stepsList(): HTMLElement {
  return screen.getByRole('list', { name: 'Run steps' });
}

/** The timeline row (`li`) for the tool call whose result summary is `summary`. */
function callRow(summary: string): HTMLElement {
  const row = within(stepsList()).getByText(summary).closest<HTMLElement>('li');
  if (!row) throw new Error(`No call row for ${summary}`);
  return row;
}

const CARD_TITLE = '[data-slot="card-title"] span';

/** The category card whose title is `title`. */
function card(title: string): HTMLElement {
  const element = screen.getByText(title, { selector: CARD_TITLE }).closest<HTMLElement>('[data-slot="card"]');
  if (!element) throw new Error(`No card titled ${title}`);
  return element;
}

describe('RunTimeline', () => {
  it('renders steps, tool calls, results, findings and the final summary of a PR run', () => {
    render(<RunTimeline events={run([...PR_STEPS, done()])} status="done" label="lawry98/codereview-ai#1" />);

    expect(screen.getByText('lawry98/codereview-ai#1')).toBeInTheDocument();
    expect(screen.getByText('Finished')).toBeInTheDocument();

    const list = stepsList();
    expect(list).toHaveAttribute('aria-live', 'polite');
    for (const label of ['Fetching lawry98/codereview-ai#1', 'Step 1', 'Step 2', 'Step 3', 'Step 4']) {
      expect(within(list).getByText(label)).toBeInTheDocument();
    }

    // Tool names, short inputs and result summaries.
    expect(within(list).getByText('get_pr_diff')).toBeInTheDocument();
    expect(within(list).getAllByText('read_file')).toHaveLength(2);
    expect(within(callRow('Read src/app/page.tsx lines 1-120 of 120')).getByText('src/app/page.tsx')).toBeInTheDocument();
    expect(within(callRow('File not found: missing.ts')).getByText('missing.ts:10-20')).toBeInTheDocument();
    expect(within(callRow('1 match in 1 file')).getByText('"eval("')).toBeInTheDocument();
    expect(within(callRow('Finished with score 4/10')).getByText('score 4/10')).toBeInTheDocument();

    // ok / error styling of results.
    const okResult = within(list).getByText('3 changed files (+8 -8)').closest('p');
    expect(okResult).toHaveAttribute('data-ok', 'true');
    const failed = within(list).getByText('File not found: missing.ts').closest('p');
    expect(failed).toHaveAttribute('data-ok', 'false');
    expect(failed).toHaveClass('text-red-500');
    expect(within(failed as HTMLElement).getByText('Failed:')).toHaveClass('sr-only');

    // Findings inline under the report_finding call that recorded them.
    const reportRow = callRow('Recorded f1: warning bug at src/app/page.tsx:12');
    expect(within(reportRow).getAllByText('src/app/page.tsx:12').length).toBeGreaterThanOrEqual(1);
    const inline1 = list.querySelector<HTMLElement>('[data-finding-id="f1"]');
    expect(inline1).not.toBeNull();
    expect(within(inline1 as HTMLElement).getByText('warning')).toBeInTheDocument();
    expect(within(inline1 as HTMLElement).getByText('Bug')).toBeInTheDocument();
    expect(within(inline1 as HTMLElement).getByText(F1.issue)).toBeInTheDocument();
    const inline2 = list.querySelector<HTMLElement>('[data-finding-id="f2"]');
    expect(within(inline2 as HTMLElement).getByText('critical')).toBeInTheDocument();
    expect(within(inline2 as HTMLElement).getByText('Security')).toBeInTheDocument();
    expect(within(inline2 as HTMLElement).getByText('src/lib/run.ts:3-5')).toBeInTheDocument();
    expect(within(list).getByText('Review finished: score 4/10, 2 findings')).toBeInTheDocument();

    // Final summary: score, count, duration, tokens, provider; no stop note, no Simulated badge.
    expect(screen.getByText('Two problems: a loose comparison and an eval of user input.')).toBeInTheDocument();
    expect(screen.getByText('Overall Score')).toBeInTheDocument();
    expect(screen.getByText('Findings:').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Duration:').nextElementSibling).toHaveTextContent('1.5 s');
    expect(screen.getByText('Tokens:').nextElementSibling).toHaveTextContent('12,345 in · 678 out');
    expect(screen.getByText('Steps:').nextElementSibling).toHaveTextContent('4');
    expect(screen.getByText('claude-opus-5-5')).toBeInTheDocument();
    expect(screen.queryByText('Simulated')).not.toBeInTheDocument();
    expect(screen.queryByText(/Stopped early/)).not.toBeInTheDocument();

    // After done, findings are grouped into category cards; empty categories are left out.
    expect(within(card('Bugs')).getByText(F1.issue)).toBeInTheDocument();
    expect(within(card('Security')).getByText(F2.issue)).toBeInTheDocument();
    expect(screen.queryByText('Performance', { selector: CARD_TITLE })).not.toBeInTheDocument();
  });

  it('labels a simulated run with the amber Simulated badge and the mock wording', () => {
    const events = run([
      ...PR_STEPS,
      done({
        provider: 'mock',
        model: 'mock-reviewer',
        simulated: true,
        summary: 'Simulated review (Mock provider, pattern heuristics only; not a real AI review): 2 findings.',
      }),
    ]);
    render(<RunTimeline events={events} status="done" />);

    const badge = screen.getByText('Simulated');
    expect(badge).toHaveClass('text-amber-500');
    expect(badge).toHaveAttribute('title', expect.stringContaining('not a real AI review'));
    expect(screen.getByText('Mock reviewer, no AI provider in use: results are illustrative only.')).toBeInTheDocument();
    expect(screen.queryByText(/Reviewed by/)).not.toBeInTheDocument();
  });

  it('notes a step-limit stop and still shows the findings so far', () => {
    const events = run([
      ...PR_STEPS.slice(0, 18),
      done({
        stopReason: 'step_limit',
        summary: 'Review stopped early (step_limit): 2 findings reported before the limit.',
        overallScore: 5,
      }),
    ]);
    render(<RunTimeline events={events} status="done" />);

    expect(screen.getByText(/the step limit was reached/i)).toBeInTheDocument();
    expect(within(stepsList()).getByText('Stopped early: score 5/10, 2 findings')).toBeInTheDocument();
    expect(within(card('Bugs')).getByText(F1.issue)).toBeInTheDocument();
  });

  it('shows a destructive alert for an error event', () => {
    const events = run([
      PR_STEPS[0],
      { type: 'error', code: 'source_not_found', message: 'Repository or pull request not found.', retryable: false },
    ]);
    render(<RunTimeline events={events} status="error" />);

    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('Review failed')).toBeInTheDocument();
    expect(within(alert).getByText('Repository or pull request not found.')).toBeInTheDocument();
    expect(within(alert).getByText('source_not_found')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.queryByText('Overall Score')).not.toBeInTheDocument();
  });

  it('shows a spinner on the in-flight tool call while running', () => {
    const events = run(PR_STEPS.slice(0, 6));
    const { container, rerender } = render(<RunTimeline events={events} status="running" />);

    expect(screen.getByText('Running')).toBeInTheDocument();
    const pending = within(stepsList()).getByText('read_file').closest('li') as HTMLElement;
    expect(within(pending).getByText('Running…')).toBeInTheDocument();
    expect(pending.querySelector('.animate-spin')).not.toBeNull();
    // The finished call shows its result, not a spinner.
    expect(within(callRow('3 changed files (+8 -8)')).queryByText('Running…')).not.toBeInTheDocument();
    expect(container.querySelectorAll('svg.animate-spin')).toHaveLength(2); // header badge + pending call

    // Once the run is no longer running, an unanswered call stops spinning.
    rerender(<RunTimeline events={events} status="idle" />);
    expect(screen.queryByText('Running…')).not.toBeInTheDocument();
    expect(screen.getByText('No result (the run ended first).')).toBeInTheDocument();
    expect(screen.getByText('The run ended before it finished, so there is no final result.')).toBeInTheDocument();
  });

  it('shows a working spinner on the active step when no call is in flight', () => {
    render(<RunTimeline events={run(PR_STEPS.slice(0, 2))} status="running" />);
    const step = within(stepsList()).getByText('Step 1').closest('li') as HTMLElement;
    expect(within(step).getByText('Working…')).toBeInTheDocument();
  });

  it('truncates long tool inputs and keeps a longer version in the title', () => {
    const longPath = `src/${'deeply-nested-directory/'.repeat(20)}file.ts`;
    const events = run([
      PR_STEPS[1],
      {
        type: 'tool_call',
        stepId: 'step-1',
        callId: 'c1',
        name: 'read_file',
        input: { path: longPath, startLine: null, endLine: null },
      },
    ]);
    render(<RunTimeline events={events} status="running" />);

    expect(screen.queryByText(longPath)).not.toBeInTheDocument();
    const shown = within(stepsList()).getByText((text) => text.startsWith('src/deeply-nested-directory/'));
    expect(shown.textContent).toHaveLength(80);
    expect(shown.textContent?.endsWith('\u2026')).toBe(true);
    expect(shown.getAttribute('title')?.startsWith(longPath.slice(0, 100))).toBe(true);
  });

  it('renders untrusted text as text, never as HTML', () => {
    const hostile = finding({ id: 'f1', issue: '<img src=x onerror="alert(1)"> injected', file: '<b>bold</b>.ts' });
    const { container } = render(
      <RunTimeline
        events={run([
          PR_STEPS[1],
          { type: 'finding', finding: hostile },
          done({ findingCount: 1, summary: '<script>alert(1)</script>' }),
        ])}
        status="done"
      />,
    );

    expect(container.querySelector('img, script, b')).toBeNull();
    expect(screen.getAllByText('<img src=x onerror="alert(1)"> injected').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument();
  });

  it('renders verifier verdicts and sandbox results, leaving dropped findings out of the final cards', () => {
    const events = run([
      ...PR_STEPS.slice(0, 18),
      { type: 'step_started', stepId: 'verify', label: 'Verifying findings', kind: 'verify' },
      { type: 'verdict', findingId: 'f1', decision: 'dropped', reason: 'The comparison is intentional.' },
      { type: 'verdict', findingId: 'f2', decision: 'kept', reason: 'Input reaches eval unchanged.' },
      { type: 'step_started', stepId: 'sandbox', label: 'Proving f2', kind: 'sandbox' },
      {
        type: 'sandbox_result',
        findingId: 'f2',
        phase: 'repro',
        passed: false,
        exitCode: 1,
        output: 'FAIL run.test.ts > executes injected code',
        durationMs: 2_300,
      },
      {
        type: 'sandbox_result',
        findingId: 'f2',
        phase: 'fix',
        passed: true,
        exitCode: null,
        output: '',
        durationMs: 61_000,
      },
      done({ findingCount: 1 }),
    ]);
    render(<RunTimeline events={events} status="done" />);

    const list = stepsList();
    expect(within(list).getByText('Verifying findings')).toBeInTheDocument();
    expect(within(list).getByText('The comparison is intentional.')).toBeInTheDocument();
    expect(within(list).getByText('Input reaches eval unchanged.')).toBeInTheDocument();
    expect(within(list.querySelector('[data-finding-id="f1"]') as HTMLElement).getByText('dropped')).toBeInTheDocument();
    expect(within(list).getByText('Reproduction test', { exact: false })).toBeInTheDocument();
    expect(within(list).getByText('exit 1 · 2.3 s')).toBeInTheDocument();
    expect(within(list).getByText('killed · 1m 1s')).toBeInTheDocument();
    expect(within(list).getByText('FAIL run.test.ts > executes injected code')).toBeInTheDocument();
    // (P4-T15) Both results form one proof card; a fix run flagged `passed` but killed is no proof of the fix.
    const proofs = within(list).getAllByRole('article');
    expect(proofs).toHaveLength(1);
    expect(proofs[0]).toHaveAccessibleName('Sandbox proof for finding f2');
    expect(within(proofs[0]).getByText('Reproduced, fix not verified')).toBeInTheDocument();

    expect(screen.queryByText('Bugs', { selector: CARD_TITLE })).not.toBeInTheDocument();
    expect(within(card('Security')).getByText(F2.issue)).toBeInTheDocument();
    expect(within(card('Security')).getByText('Sandbox: Reproduced, fix not verified')).toBeInTheDocument();
    expect(screen.queryByText(/Proven/)).not.toBeInTheDocument();
  });

  it('tolerates results without calls, unknown tools, odd inputs and events before any step', () => {
    const events = run([
      { type: 'finding', finding: F1 },
      { type: 'tool_result', stepId: 'step-9', callId: 'orphan', name: 'read_file', ok: true, summary: 'Orphan result' },
      { type: 'tool_call', stepId: 'step-9', callId: 'c1', name: 'mystery_tool', input: [1, 2, 3] },
      { type: 'tool_result', stepId: 'step-9', callId: 'c1', name: 'mystery_tool', ok: false, summary: '' },
      { type: 'tool_call', stepId: 'step-9', callId: 'c2', name: 'read_file', input: { path: 42 } },
      { type: 'tool_result', stepId: 'step-9', callId: 'c2', name: 'read_file', ok: false, summary: 'Invalid input' },
    ]);
    render(<RunTimeline events={events} status="idle" />);

    const list = stepsList();
    expect(within(list).getByText('Run')).toBeInTheDocument();
    expect(within(list).getByText(F1.issue)).toBeInTheDocument();
    expect(within(list).getByText('step-9')).toBeInTheDocument();
    expect(within(list).getByText('Orphan result')).toBeInTheDocument();
    expect(within(list).getByText('[1,2,3]')).toBeInTheDocument();
    expect(within(list).getByText('{"path":42}')).toBeInTheDocument();
    expect(within(callRow('Invalid input')).getByText('read_file')).toBeInTheDocument();
  });

  it('renders nothing while idle with no events', () => {
    const { container } = render(<RunTimeline events={[]} status="idle" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows a starting spinner before the first step arrives', () => {
    render(<RunTimeline events={[]} status="running" label="lawry98/codereview-ai" />);
    expect(screen.getByText('Starting…')).toBeInTheDocument();
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* P4: multi-agent runs                                                                                              */
/* ---------------------------------------------------------------------------------------------------------------- */

const EVAL_SEC = finding({
  id: 'f2',
  category: 'security',
  severity: 'critical',
  file: 'src/lib/run.ts',
  line: 3,
  issue: 'eval() on user input allows code execution',
});
/** The same problem restated by the correctness specialist: merged into f2. */
const EVAL_DUP = finding({
  id: 'f1',
  category: 'security',
  severity: 'critical',
  file: 'src/lib/run.ts',
  line: 3,
  issue: 'eval() runs request data',
});
const LOOSE_EQ = finding({
  id: 'f3',
  category: 'best_practice',
  severity: 'info',
  file: 'src/lib/run.ts',
  line: 8,
  issue: 'Loose equality between a string and a number',
});
const JSON_CLONE = finding({
  id: 'f4',
  category: 'performance',
  severity: 'warning',
  file: 'src/lib/state.ts',
  line: 20,
  issue: 'JSON round trip used to clone state on every render',
});
const TODO_NOTE = finding({
  id: 'f5',
  category: 'refactoring',
  severity: 'info',
  file: 'src/lib/state.ts',
  line: 2,
  issue: 'Leftover TODO describes unfinished work',
});

function reportCall(stepId: string, callId: string, reported: FindingWithId): RunEventInput {
  return { type: 'tool_call', stepId, callId, name: 'report_finding', input: { ...reported, id: undefined } };
}

function reportResult(stepId: string, callId: string, reported: FindingWithId): RunEventInput {
  return {
    type: 'tool_result',
    stepId,
    callId,
    name: 'report_finding',
    ok: true,
    summary: `Recorded ${reported.id}: ${reported.severity} ${reported.category} at ${reported.file}:${reported.line}`,
  };
}

function finishCalls(stepId: string, callId: string): RunEventInput[] {
  return [
    { type: 'tool_call', stepId, callId, name: 'finish', input: { summary: 'Done.', overallScore: 5 } },
    { type: 'tool_result', stepId, callId, name: 'finish', ok: true, summary: 'Finished with score 5/10' },
  ];
}

const MERGE_REASON = 'Duplicate of f2 (same file, overlapping lines, compatible category).';

/**
 * Four specialists interleaved on one emitter, as `runMultiAgentReview` emits them. Every loop reuses the Mock's call
 * ids (`mock_<turn>_<n>`), so only `finding.callId` plus the step of the result that follows tells the calls apart; the
 * old "last open report call" rule would hand f1 to the maintainability lane. Lanes start in a non-roster order.
 */
const SPECIALIST_EVENTS: RunEventInput[] = [
  { type: 'step_started', stepId: 'source', label: 'Fetching acme/shop#7', kind: 'tool' },
  { type: 'step_started', stepId: 'correctness/step-1', label: 'Step 1', kind: 'review', agent: 'correctness' },
  { type: 'step_started', stepId: 'security/step-1', label: 'Step 1', kind: 'review', agent: 'security' },
  { type: 'step_started', stepId: 'performance/step-1', label: 'Step 1', kind: 'review', agent: 'performance' },
  { type: 'step_started', stepId: 'maintainability/step-1', label: 'Step 1', kind: 'review', agent: 'maintainability' },
  reportCall('security/step-1', 'mock_1_1', EVAL_SEC),
  reportCall('correctness/step-1', 'mock_1_1', EVAL_DUP),
  {
    type: 'tool_call',
    stepId: 'performance/step-1',
    callId: 'mock_1_1',
    name: 'read_file',
    input: { path: 'src/lib/state.ts', startLine: null, endLine: null },
  },
  reportCall('maintainability/step-1', 'mock_1_1', LOOSE_EQ),
  { type: 'finding', finding: EVAL_DUP, callId: 'mock_1_1' },
  reportResult('correctness/step-1', 'mock_1_1', EVAL_DUP),
  { type: 'finding', finding: EVAL_SEC, callId: 'mock_1_1' },
  reportResult('security/step-1', 'mock_1_1', EVAL_SEC),
  {
    type: 'tool_result',
    stepId: 'performance/step-1',
    callId: 'mock_1_1',
    name: 'read_file',
    ok: true,
    summary: 'Read src/lib/state.ts lines 1-40 of 40',
  },
  { type: 'finding', finding: LOOSE_EQ, callId: 'mock_1_1' },
  reportResult('maintainability/step-1', 'mock_1_1', LOOSE_EQ),
  { type: 'step_started', stepId: 'performance/step-2', label: 'Step 2', kind: 'review', agent: 'performance' },
  { type: 'step_started', stepId: 'maintainability/step-2', label: 'Step 2', kind: 'review', agent: 'maintainability' },
  reportCall('performance/step-2', 'mock_2_1', JSON_CLONE),
  reportCall('maintainability/step-2', 'mock_2_1', TODO_NOTE),
  { type: 'finding', finding: TODO_NOTE, callId: 'mock_2_1' },
  reportResult('maintainability/step-2', 'mock_2_1', TODO_NOTE),
  { type: 'finding', finding: JSON_CLONE, callId: 'mock_2_1' },
  reportResult('performance/step-2', 'mock_2_1', JSON_CLONE),
  { type: 'step_started', stepId: 'correctness/step-2', label: 'Step 2', kind: 'review', agent: 'correctness' },
  ...finishCalls('correctness/step-2', 'mock_2_1'),
  { type: 'step_started', stepId: 'security/step-2', label: 'Step 2', kind: 'review', agent: 'security' },
  ...finishCalls('security/step-2', 'mock_2_1'),
  { type: 'step_started', stepId: 'performance/step-3', label: 'Step 3', kind: 'review', agent: 'performance' },
  ...finishCalls('performance/step-3', 'mock_3_1'),
  { type: 'step_started', stepId: 'maintainability/step-3', label: 'Step 3', kind: 'review', agent: 'maintainability' },
  ...finishCalls('maintainability/step-3', 'mock_3_1'),
];

const VERIFY_EVENTS: RunEventInput[] = [
  { type: 'step_started', stepId: 'merge', label: 'Merging duplicate findings', kind: 'other' },
  { type: 'verdict', findingId: 'f1', decision: 'dropped', reason: MERGE_REASON, stage: 'merge' },
  { type: 'step_started', stepId: 'verify', label: 'Verifying 4 findings', kind: 'verify' },
  { type: 'verdict', findingId: 'f2', decision: 'kept', reason: 'Simulated check: input reaches eval unchanged.' },
  { type: 'verdict', findingId: 'f3', decision: 'dropped', reason: 'The comparison is intentional.', stage: 'verify' },
  { type: 'verdict', findingId: 'f4', decision: 'kept', reason: "Not verified: the run's time limit was reached." },
];

function multiDone(overrides: Partial<Extract<RunEventInput, { type: 'done' }>> = {}): RunEventInput {
  return done({
    provider: 'mock',
    model: 'mock-reviewer',
    simulated: true,
    summary:
      'Simulated multi-agent review: 4 specialists reported 5 findings; 1 merged as duplicates; ' +
      'the verifier kept 3 and dropped 1.',
    findingCount: 3,
    overallScore: 5,
    steps: 13,
    mode: 'multi-agent',
    sandbox: 'off',
    ...overrides,
  });
}

function lanesList(): HTMLElement {
  return within(stepsList()).getByRole('list', { name: 'Specialist reviewers' });
}

function lane(agent: string): HTMLElement {
  const element = lanesList().querySelector<HTMLElement>(`:scope > li[data-agent="${agent}"]`);
  if (!element) throw new Error(`No lane for ${agent}`);
  return element;
}

function droppedList(): HTMLElement {
  return screen.getByRole('list', { name: 'Dropped findings', hidden: true });
}

describe('RunTimeline (multi-agent)', () => {
  it('groups specialist steps into lanes, attaches findings by callId and labels verdicts', () => {
    render(<RunTimeline events={run([...SPECIALIST_EVENTS, ...VERIFY_EVENTS, multiDone()])} status="done" />);

    // Top level: the source step, the specialist group where the first agent step started, merge, verify, done.
    const topLevel = [...stepsList().children].map((row) => row.textContent ?? '');
    expect(topLevel).toHaveLength(5);
    expect(topLevel[0]).toContain('Fetching acme/shop#7');
    expect(topLevel[1]).toContain('Specialist reviewers');
    expect(topLevel[2]).toContain('Merging duplicate findings');
    expect(topLevel[3]).toContain('Verifying 4 findings');
    expect(topLevel[4]).toBe('Review finished: score 5/10, 3 findings');
    expect(within(stepsList()).getByText('4 specialists in parallel')).toBeInTheDocument();

    // Four lanes in first-seen order, titled with the roster labels, each with its own steps and a findings count.
    const lanes = [...lanesList().querySelectorAll<HTMLElement>(':scope > li')];
    expect(lanes.map((row) => row.dataset.agent)).toEqual([
      'correctness',
      'security',
      'performance',
      'maintainability',
    ]);
    expect(lanes.map((row) => within(row).getByRole('heading').textContent)).toEqual([
      'Correctness',
      'Security',
      'Performance',
      'Maintainability',
    ]);
    expect(within(lane('correctness')).getByText('1 finding')).toBeInTheDocument();
    expect(within(lane('security')).getByText('1 finding')).toBeInTheDocument();
    expect(within(lane('performance')).getByText('1 finding')).toBeInTheDocument();
    expect(within(lane('maintainability')).getByText('2 findings')).toBeInTheDocument();
    expect(within(lane('performance')).getByRole('list', { name: 'Performance steps' }).children).toHaveLength(3);
    expect(within(lane('performance')).getByText('Read src/lib/state.ts lines 1-40 of 40')).toBeInTheDocument();
    expect(within(lane('security')).getAllByText('Finished with score 5/10')).toHaveLength(1);

    // Each finding sits under its own lane's report_finding call, although every lane reused the same call ids.
    const owner = (id: string) =>
      stepsList().querySelector(`[data-finding-id="${id}"]`)?.closest<HTMLElement>('li[data-agent]')?.dataset.agent;
    expect(owner('f1')).toBe('correctness');
    expect(owner('f2')).toBe('security');
    expect(owner('f3')).toBe('maintainability');
    expect(owner('f4')).toBe('performance');
    expect(owner('f5')).toBe('maintainability');
    const recorded = within(lane('correctness')).getByText(/^Recorded f1:/).closest('li') as HTMLElement;
    expect(recorded.querySelector('[data-finding-id="f1"]')).not.toBeNull();

    // Verdict rows: merge, verified, dropped by the verifier, kept without a check.
    const verdict = (id: string) => stepsList().querySelector<HTMLElement>(`[data-verdict-for="${id}"]`) as HTMLElement;
    expect(within(verdict('f1')).getByText('Merged into f2')).toBeInTheDocument();
    expect(within(verdict('f1')).getByText(MERGE_REASON)).toBeInTheDocument();
    expect(within(verdict('f2')).getByText('Verified')).toHaveClass('text-green-500');
    expect(within(verdict('f2')).getByText('Simulated check: input reaches eval unchanged.')).toBeInTheDocument();
    expect(within(verdict('f3')).getByText('Dropped by verifier')).toHaveClass('text-red-500');
    expect(within(verdict('f3')).getByText('The comparison is intentional.')).toBeInTheDocument();
    expect(within(verdict('f4')).getByText('Not verified')).toHaveClass('text-amber-500');
    // The inline findings say how they left the result.
    const inline = (id: string) => stepsList().querySelector<HTMLElement>(`[data-finding-id="${id}"]`) as HTMLElement;
    expect(within(inline('f1')).getByText('merged')).toBeInTheDocument();
    expect(within(inline('f3')).getByText('dropped')).toBeInTheDocument();
  });

  it('shows the mode badge with counts, the sandbox note, specialist and verdict badges and the dropped list', () => {
    render(<RunTimeline events={run([...SPECIALIST_EVENTS, ...VERIFY_EVENTS, multiDone()])} status="done" />);

    // Still labelled Simulated (Mock run), plus the multi-agent badge and counts taken from the events.
    expect(screen.getByText('Simulated')).toHaveClass('text-amber-500');
    expect(screen.getByText('Multi-agent')).toBeInTheDocument();
    expect(screen.getByText('Reported:').nextElementSibling).toHaveTextContent('5');
    expect(screen.getByText('Merged:').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByText('Dropped:').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByText('Kept:').nextElementSibling).toHaveTextContent('3');
    expect(screen.getByText('Sandbox proofs did not run: no sandbox was available for this run.')).toHaveClass(
      'text-muted-foreground',
    );

    // Final cards: kept findings only, each with its reporting specialist and verdict.
    const security = card('Security');
    expect(within(security).getByText(EVAL_SEC.issue)).toBeInTheDocument();
    expect(within(security).queryByText(EVAL_DUP.issue)).not.toBeInTheDocument();
    expect(within(security).getByText('Reported by Security')).toBeInTheDocument();
    expect(within(security).getByText('Verified')).toHaveAttribute(
      'title',
      'Simulated check: input reaches eval unchanged.',
    );
    expect(within(card('Performance')).getByText('Reported by Performance')).toBeInTheDocument();
    expect(within(card('Performance')).getByText('Not verified')).toBeInTheDocument();
    // A finding without a verdict keeps its card and specialist, with no verdict badge.
    const refactoring = card('Refactoring');
    expect(within(refactoring).getByText(TODO_NOTE.issue)).toBeInTheDocument();
    expect(within(refactoring).getByText('Reported by Maintainability')).toBeInTheDocument();
    expect(refactoring.querySelector('[data-verdict]')).toBeNull();
    expect(screen.queryByText('Best Practices', { selector: CARD_TITLE })).not.toBeInTheDocument();

    // Dropped findings: collapsed, each with its verdict, reason and specialist.
    const summary = screen.getByText('Dropped findings (2)');
    const details = summary.closest('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    const list = droppedList();
    expect(details.contains(list)).toBe(true);
    const merged = list.querySelector('[data-dropped-finding-id="f1"]') as HTMLElement;
    expect(within(merged).getByText(EVAL_DUP.issue)).toBeInTheDocument();
    expect(within(merged).getByText('Merged into f2')).toBeInTheDocument();
    expect(within(merged).getByText(MERGE_REASON)).toBeInTheDocument();
    expect(within(merged).getByText('Reported by Correctness')).toBeInTheDocument();
    const rejected = list.querySelector('[data-dropped-finding-id="f3"]') as HTMLElement;
    expect(within(rejected).getByText('Dropped by verifier')).toBeInTheDocument();
    expect(within(rejected).getByText('The comparison is intentional.')).toBeInTheDocument();
    expect(within(rejected).getByText('Reported by Maintainability')).toBeInTheDocument();
    expect(list.children).toHaveLength(2);
  });

  it('shows a working spinner on every unfinished lane while the specialists run', () => {
    // Cut after f4 is recorded: correctness and security have not finished, maintainability's last call is done.
    const startOf = (stepId: string) =>
      SPECIALIST_EVENTS.findIndex((event) => event.type === 'step_started' && event.stepId === stepId);
    render(<RunTimeline events={run(SPECIALIST_EVENTS.slice(0, startOf('correctness/step-2')))} status="running" />);

    for (const agent of ['correctness', 'security', 'performance', 'maintainability']) {
      expect(within(lane(agent)).getByText('Working…')).toBeInTheDocument();
    }
    expect(screen.queryByText('Multi-agent')).not.toBeInTheDocument();

    // A lane that called finish stops spinning; the others keep going.
    render(<RunTimeline events={run(SPECIALIST_EVENTS.slice(0, startOf('performance/step-3')))} status="running" />, {
      container: document.body.appendChild(document.createElement('div')),
    });
    const second = screen.getAllByRole('list', { name: 'Specialist reviewers' })[1];
    const laneIn = (agent: string) => second.querySelector(`:scope > li[data-agent="${agent}"]`) as HTMLElement;
    expect(within(laneIn('correctness')).queryByText('Working…')).not.toBeInTheDocument();
    expect(within(laneIn('security')).queryByText('Working…')).not.toBeInTheDocument();
    expect(within(laneIn('performance')).getByText('Working…')).toBeInTheDocument();
  });

  it('renders a single-agent run with callIds exactly like the same run without them', () => {
    const withIds = PR_STEPS.map((input, index) => {
      if (input.type !== 'finding') return input;
      const call = PR_STEPS.slice(0, index).findLast((event) => event.type === 'tool_call');
      return call?.type === 'tool_call' ? { ...input, callId: call.callId } : input;
    });
    expect(withIds.filter((input) => input.type === 'finding' && input.callId)).toHaveLength(2);

    const before = render(<RunTimeline events={run([...PR_STEPS, done()])} status="done" />);
    const html = before.container.innerHTML;
    before.unmount();
    const after = render(<RunTimeline events={run([...withIds, done()])} status="done" />);
    expect(after.container.innerHTML).toBe(html);
    expect(screen.queryByRole('list', { name: 'Specialist reviewers' })).not.toBeInTheDocument();
    expect(screen.queryByText('Multi-agent')).not.toBeInTheDocument();
    expect(screen.queryByText(/Sandbox proofs did not run/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Dropped findings/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Reported by/)).not.toBeInTheDocument();
  });

  it('attaches findings without callId by order (older recordings) and with callId to the named call', () => {
    const A = finding({ id: 'f1', issue: 'Old-style finding without a call id' });
    const B = finding({ id: 'f2', issue: 'New-style finding naming the first call' });
    const events = run([
      PR_STEPS[1],
      reportCall('step-1', 'c1', B),
      reportCall('step-1', 'c2', A),
      // No callId: the last open report call (c2), as before P4.
      { type: 'finding', finding: A },
      // With callId: the call it names (c1), although c2 is the last open one.
      { type: 'finding', finding: B, callId: 'c1' },
      reportResult('step-1', 'c1', B),
      reportResult('step-1', 'c2', A),
    ]);
    render(<RunTimeline events={events} status="idle" />);

    const recordedRow = (id: string) => callRow(`Recorded ${id}: warning bug at src/app/page.tsx:12`);
    expect(recordedRow('f2').querySelector('[data-finding-id="f2"]')).not.toBeNull();
    expect(recordedRow('f1').querySelector('[data-finding-id="f1"]')).not.toBeNull();
  });

  it('degrades on unknown agents, unknown findings, unknown call ids and hostile strings', () => {
    const hostile = finding({ id: 'f1', issue: '<img src=x onerror="alert(1)"> in a lane', file: '<b>x</b>.ts' });
    const stray = finding({ id: 'f2', issue: 'Finding whose call id names no call' });
    const events = run([
      { type: 'step_started', stepId: 'custom/step-1', label: 'Step 1', kind: 'review', agent: 'custom-agent' },
      reportCall('custom/step-1', 'k1', hostile),
      { type: 'finding', finding: hostile, callId: 'k1' },
      reportResult('custom/step-1', 'k1', hostile),
      { type: 'finding', finding: stray, callId: 'nowhere' },
      { type: 'step_started', stepId: 'merge', label: 'Merging duplicate findings', kind: 'other' },
      { type: 'verdict', findingId: 'f2', decision: 'dropped', reason: 'Duplicate of <b>f1</b>', stage: 'merge' },
      { type: 'verdict', findingId: 'f99', decision: 'dropped', reason: '<script>alert(1)</script>' },
      multiDone({ findingCount: 1, summary: '<script>alert(2)</script>', sandbox: undefined }),
    ]);
    const { container } = render(<RunTimeline events={events} status="done" />);

    expect(container.querySelector('img, script, b')).toBeNull();
    // Unknown agent id: its own lane, titled with the raw id.
    expect(within(lane('custom-agent')).getByRole('heading', { name: 'custom-agent' })).toBeInTheDocument();
    expect(within(lane('custom-agent')).getByText('2 findings')).toBeInTheDocument();
    expect(within(lane('custom-agent')).getAllByText('<img src=x onerror="alert(1)"> in a lane')).toHaveLength(1);
    expect(within(card('Bugs')).getByText('Reported by custom-agent')).toBeInTheDocument();
    // A call id that names no call: shown in the step, with no specialist.
    expect(within(lane('custom-agent')).getByText(stray.issue)).toBeInTheDocument();
    // A merge reason that names no finding id, and a verdict for a finding the run never reported.
    expect(screen.getAllByText('Merged as a duplicate').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Duplicate of <b>f1</b>', { selector: '[data-verdict-for] p' })).toBeInTheDocument();
    const unknown = stepsList().querySelector<HTMLElement>('[data-verdict-for="f99"]') as HTMLElement;
    expect(within(unknown).getByText('Dropped by verifier')).toBeInTheDocument();
    expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument();
    expect(screen.getByText('<script>alert(2)</script>')).toBeInTheDocument();
    // Counts follow the reported findings only; the unknown f99 is neither counted nor listed.
    expect(screen.getByText('Reported:').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Merged:').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByText('Dropped:').nextElementSibling).toHaveTextContent('0');
    expect(screen.getByText('Kept:').nextElementSibling).toHaveTextContent('1');
    expect(screen.getByText('Dropped findings (1)')).toBeInTheDocument();
    expect(droppedList().querySelector('[data-dropped-finding-id="f99"]')).toBeNull();
    // No `done.sandbox`: no sandbox note.
    expect(screen.queryByText(/Sandbox proofs did not run/)).not.toBeInTheDocument();
  });
});

/* ---------------------------------------------------------------------------------------------------------------- */
/* Sandbox proofs (P4-T15)                                                                                          */
/* ---------------------------------------------------------------------------------------------------------------- */

type SandboxResultInput = Extract<RunEventInput, { type: 'sandbox_result' }>;

function sandboxResult(
  findingId: string,
  overrides: Partial<SandboxResultInput> & Pick<SandboxResultInput, 'phase'>,
): SandboxResultInput {
  return {
    type: 'sandbox_result',
    findingId,
    passed: false,
    exitCode: 1,
    output: `not ok 1 - ${findingId} reproduces`,
    durationMs: 1_200,
    language: 'typescript',
    command: `node --experimental-strip-types --test ${findingId}.sandbox.test.ts`,
    testPath: `${findingId}.sandbox.test.ts`,
    testCode: `import { test } from 'node:test';\ntest('${findingId}', () => {});`,
    timedOut: false,
    ...overrides,
  };
}

/** Two proofs as the sandbox stage emits them: one step per proof, a repro run and (only after a failing repro) a fix. */
const SANDBOX_EVENTS: RunEventInput[] = [
  { type: 'step_started', stepId: 'sandbox-f2', label: 'Sandbox proof for f2', kind: 'sandbox' },
  sandboxResult('f2', { phase: 'repro' }),
  sandboxResult('f2', { phase: 'fix', passed: true, exitCode: 0, output: 'ok 1 - f2 fixed', durationMs: 900 }),
  { type: 'step_started', stepId: 'sandbox-f4', label: 'Sandbox proof for f4', kind: 'sandbox' },
  sandboxResult('f4', { phase: 'repro', exitCode: null, output: '', durationMs: 0, error: SANDBOX_ERROR_MESSAGES.run_failed }),
];

/** A real-provider multi-agent run with a sandbox (the Mock prover never writes tests, so Mock runs have no proofs). */
function liveDone(overrides: Partial<Extract<RunEventInput, { type: 'done' }>> = {}): RunEventInput {
  return multiDone({
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    simulated: false,
    summary: 'Multi-agent review: 4 specialists reported 5 findings; 1 merged; the verifier kept 3 and dropped 1.',
    sandbox: 'docker',
    ...overrides,
  });
}

/** The top-level timeline row of the step labelled `label`. */
function stepRow(label: string): HTMLElement {
  const row = within(stepsList()).getByText(label).closest<HTMLElement>('li');
  if (!row) throw new Error(`No step row for ${label}`);
  return row;
}

describe('RunTimeline (sandbox proofs)', () => {
  it('renders each sandbox step as one proof card and the proof status badge on the final cards', () => {
    render(
      <RunTimeline events={run([...SPECIALIST_EVENTS, ...VERIFY_EVENTS, ...SANDBOX_EVENTS, liveDone()])} status="done" />,
    );

    // One card per proof, inside its own top-level sandbox step (never inside a specialist lane).
    const proofs = within(stepsList()).getAllByRole('article');
    expect(proofs).toHaveLength(2);
    expect(within(lanesList()).queryByRole('article')).not.toBeInTheDocument();

    const f2 = within(stepRow('Sandbox proof for f2')).getByRole('article', { name: 'Sandbox proof for finding f2' });
    expect(within(f2).getByText('Proven')).toHaveAttribute('data-proof-status', 'proven');
    expect(f2.querySelector('[data-proof-phase="repro"] pre')?.textContent).toBe('not ok 1 - f2 reproduces');
    expect(f2.querySelector('[data-proof-phase="fix"] pre')?.textContent).toBe('ok 1 - f2 fixed');
    expect(within(f2).getByText('exit 1 · 1.2 s')).toBeInTheDocument();
    expect(within(f2).getByText('exit 0 · 900 ms')).toBeInTheDocument();
    expect(within(f2).getByText('f2.sandbox.test.ts')).toBeInTheDocument();

    const f4 = within(stepRow('Sandbox proof for f4')).getByRole('article', { name: 'Sandbox proof for finding f4' });
    expect(within(f4).getByText('Inconclusive')).toHaveAttribute('data-proof-status', 'inconclusive');
    expect(
      within(f4).getByText('Sandbox failure, so this run gives no answer: The command could not be run in the sandbox.'),
    ).toBeInTheDocument();
    expect(f4.querySelector('[data-proof-phase="fix"]')).toBeNull();

    // Final cards: the proof status next to the specialist and verdict badges; no badge without a proof.
    const security = card('Security');
    expect(within(security).getByText('Sandbox: Proven')).toHaveAttribute('data-proof-status', 'proven');
    expect(within(security).getByText('Reported by Security')).toBeInTheDocument();
    expect(within(security).getByText('Verified')).toBeInTheDocument();
    expect(within(card('Performance')).getByText('Sandbox: Inconclusive')).toBeInTheDocument();
    expect(card('Refactoring').querySelector('[data-proof-status]')).toBeNull();
    // A run with a sandbox has no "did not run" note, and a real-provider run is not labelled Simulated.
    expect(screen.queryByText(/Sandbox proofs did not run/)).not.toBeInTheDocument();
    expect(screen.queryByText('Simulated')).not.toBeInTheDocument();
  });

  it('shows no proof cards or badges in a multi-agent run without sandbox results', () => {
    const { container } = render(
      <RunTimeline events={run([...SPECIALIST_EVENTS, ...VERIFY_EVENTS, multiDone()])} status="done" />,
    );

    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(container.querySelector('[data-proof-status], [data-sandbox-proof]')).toBeNull();
    expect(screen.getByText('Simulated')).toBeInTheDocument();
  });

  it('shows the repro card while the fix runs, and the final status once it arrives', () => {
    const events = run([...SPECIALIST_EVENTS, ...VERIFY_EVENTS, ...SANDBOX_EVENTS.slice(0, 2)]);
    const { rerender } = render(<RunTimeline events={events} status="running" />);

    const row = stepRow('Sandbox proof for f2');
    expect(within(row).getByText('Working…')).toBeInTheDocument();
    expect(within(row).getByText('Reproduced, fix not verified')).toBeInTheDocument();

    rerender(<RunTimeline events={run([...SPECIALIST_EVENTS, ...VERIFY_EVENTS, ...SANDBOX_EVENTS.slice(0, 3)])} status="running" />);
    expect(within(stepRow('Sandbox proof for f2')).getAllByRole('article')).toHaveLength(1);
    expect(within(stepRow('Sandbox proof for f2')).getByText('Proven')).toBeInTheDocument();
  });

  it('tolerates a fix without a repro, repeated phases and results before any step', () => {
    render(
      <RunTimeline
        events={run([
          sandboxResult('f9', { phase: 'fix', exitCode: 0, passed: true, output: 'ok' }),
          { type: 'step_started', stepId: 'sandbox-f2', label: 'Sandbox proof for f2', kind: 'sandbox' },
          sandboxResult('f2', { phase: 'repro' }),
          sandboxResult('f2', { phase: 'repro', exitCode: 0, passed: true, output: 'ok 1 - passes' }),
          { type: 'finding', finding: EVAL_SEC },
          liveDone({ findingCount: 1 }),
        ])}
        status="done"
      />,
    );

    // A result before any step lands in the "Run" step: a fix without a repro proves nothing.
    const orphan = within(stepRow('Run')).getByRole('article', { name: 'Sandbox proof for finding f9' });
    expect(within(orphan).getByText('Inconclusive')).toBeInTheDocument();
    expect(within(orphan).getByText('No reproduction run was recorded.')).toBeInTheDocument();

    // A second repro of the same finding starts a new attempt; the final card shows the latest one.
    const attempts = within(stepRow('Sandbox proof for f2')).getAllByRole('article', {
      name: 'Sandbox proof for finding f2',
    });
    expect(attempts).toHaveLength(2);
    expect(within(attempts[0]).getByText('Reproduced, fix not verified')).toBeInTheDocument();
    expect(within(attempts[1]).getByText('Not reproduced')).toBeInTheDocument();
    expect(within(card('Security')).getByText('Sandbox: Not reproduced')).toBeInTheDocument();
  });

  it('renders hostile sandbox text as text, never as HTML', () => {
    const hostile = '<script>alert(1)</script><img src=x onerror="alert(2)">';
    const { container } = render(
      <RunTimeline
        events={run([
          { type: 'step_started', stepId: 'sandbox-f2', label: 'Sandbox proof for f2', kind: 'sandbox' },
          sandboxResult('f2', { phase: 'repro', output: hostile, testCode: hostile, testPath: '<b>t</b>.test.ts' }),
          liveDone({ findingCount: 0 }),
        ])}
        status="done"
      />,
    );

    expect(container.querySelector('script, img, b')).toBeNull();
    expect(container.querySelector('[data-proof-phase="repro"] pre')?.textContent).toBe(hostile);
    expect(container.querySelector('details pre')?.textContent).toBe(hostile);
    expect(screen.getByText('<b>t</b>.test.ts')).toBeInTheDocument();
  });
});
