// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import RunTimeline from '@/components/RunTimeline';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import type { FindingWithId } from '@/core/review/schema';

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

    expect(screen.queryByText('Bugs', { selector: CARD_TITLE })).not.toBeInTheDocument();
    expect(within(card('Security')).getByText(F2.issue)).toBeInTheDocument();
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
