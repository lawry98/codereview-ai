// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import ActivityView, { type ActivityViewProps } from '@/components/activity/ActivityView';
import type { RunEvent, RunEventInput } from '@/core/events';
import { SANDBOX_ERROR_MESSAGES } from '@/core/sandbox/types';
import { buildTimeline } from '@/lib/run-timeline';
import {
  call,
  done,
  failure,
  finish,
  makeFinding,
  read,
  report,
  result,
  RICH_FINDINGS,
  richRun,
  sandboxRun,
  SINGLE_INPUTS,
  singleRun,
  stampRun,
  step,
  titledFinding,
  verdict,
} from '@/test/run-fixtures';

function view(events: readonly RunEvent[], props: Partial<Omit<ActivityViewProps, 'timeline'>> = {}) {
  return <ActivityView timeline={buildTimeline(events)} running={false} {...props} />;
}
const show = (inputs: readonly RunEventInput[], props?: Partial<Omit<ActivityViewProps, 'timeline'>>) =>
  render(view(stampRun(inputs), props));

const stepsList = () => screen.getByRole('list', { name: 'Run steps' });

/** The row (`li`) that shows `text`. */
function row(text: string | RegExp, container: HTMLElement = stepsList()): HTMLElement {
  const element = within(container).getByText(text).closest<HTMLElement>('li');
  if (!element) throw new Error(`No row for ${String(text)}`);
  return element;
}

function lane(agent: string): HTMLElement {
  const lanes = within(stepsList()).getByRole('list', { name: 'Specialist reviewers' });
  const element = lanes.querySelector<HTMLElement>(`:scope > li[data-agent="${agent}"]`);
  if (!element) throw new Error(`No lane for ${agent}`);
  return element;
}

const verdictRow = (id: string) => stepsList().querySelector<HTMLElement>(`[data-verdict-for="${id}"]`)!;
const proofRow = (id: string) => stepsList().querySelector<HTMLElement>(`[data-proof-for="${id}"]`)!;

const TOOL_STEPS: RunEventInput[] = [
  step('source', 'Fetching lawry98/codereview-ai#1', 'tool'),
  step('step-1', 'Step 1', 'review'),
  call('step-1', 'c1', 'get_pr_diff'),
  result('step-1', 'c1', 'get_pr_diff', '3 changed files (+8 -8)'),
  step('step-2', 'Step 2', 'review'),
  call('step-2', 'c2', 'read_file', { path: 'missing.ts', startLine: 10, endLine: 20 }),
  result('step-2', 'c2', 'read_file', 'File not found: missing.ts', false),
  call('step-2', 'c3', 'search_code', { query: 'eval(', path: null }),
  result('step-2', 'c3', 'search_code', '1 match in 1 file'),
];

describe('ActivityView', () => {
  it('shows every step, tool call, result and finding of a single-agent run', () => {
    show([...TOOL_STEPS, ...SINGLE_INPUTS.slice(5), done({ findingCount: 2 })]);

    const list = stepsList();
    expect(within(list).getByText('Fetched lawry98/codereview-ai#1')).toBeInTheDocument();
    expect(row('3 changed files (+8 -8)')).toHaveTextContent('Step 1Read the diff');
    expect(row('3 changed files (+8 -8)')).toHaveAttribute('data-ok', 'true');
    const failed = row('File not found: missing.ts');
    expect(failed).toHaveAttribute('data-ok', 'false');
    // The lines that were asked for stay with a read that failed.
    expect(failed).toHaveTextContent('missing.ts:10-20');
    expect(within(failed).getByText('Failed:')).toHaveClass('sr-only');
    expect(row('1 match in 1 file')).toHaveTextContent('Searched for eval(');

    const reported = list.querySelector<HTMLElement>('[data-reported="f1"]')!;
    expect(within(reported).getByRole('link', { name: 'Reported f1' })).toHaveAttribute('href', '#f1');
    expect(reported).toHaveTextContent(RICH_FINDINGS.f1.issue);
    expect(reported).toHaveTextContent('auth.js:23');
    expect(reported).toHaveTextContent('Critical');
    expect(within(list).getByText('Review finished: score 3/10, 2 findings')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Specialist reviewers' })).not.toBeInTheDocument();
    expect(screen.getByText(/6 tool calls, 1 failed/)).toBeInTheDocument();
  });

  it('names a reported finding by its title, in the row and in what the row opens', async () => {
    const finding = titledFinding({ id: 'f1' });
    show([...TOOL_STEPS, ...report('step-2', 'c9', finding), done({ findingCount: 1 })]);
    const reported = row(/^Token signatures are never checked/);
    expect(reported).toHaveTextContent('Reported f1');
    expect(reported).not.toHaveTextContent(finding.issue);
    await userEvent.setup().click(within(reported).getByRole('button'));
    expect(within(reported).getByText('Finding', { selector: 'dt' }).nextElementSibling).toHaveTextContent(finding.title!);
  });

  it('says "Fetching" while that goes on, or when the run ended in the middle of it, and "Fetched" after it', () => {
    const fetching = 'Fetching lawry98/codereview-ai#1';
    const { rerender } = show(TOOL_STEPS.slice(0, 1), { running: true });
    expect(within(stepsList()).getByText(fetching)).toBeInTheDocument();
    rerender(view(stampRun([...TOOL_STEPS.slice(0, 1), failure()])));
    expect(within(stepsList()).getByText(fetching)).toBeInTheDocument();
    rerender(view(stampRun(TOOL_STEPS.slice(0, 2)), { running: true }));
    expect(within(stepsList()).queryByText(fetching)).not.toBeInTheDocument();
    expect(within(stepsList()).getByText('Fetched lawry98/codereview-ai#1')).toBeInTheDocument();
  });

  it('leaves zeros out, and the score of a simulated run in which no pattern matched', () => {
    const security = [step('security/step-1', 'Step 1', 'review', 'security'), ...read('security/step-1', 'c1', 'a.ts', 1, 9)];
    const { rerender } = show(security, { running: true });
    expect(stepsList()).not.toHaveTextContent('0 findings');
    const over = [...security, ...finish('security/step-1', 'c2'), step('merge', 'Merging specialist findings', 'other')];
    const end = { mode: 'multi-agent', findingCount: 0, overallScore: 9 } as const;
    rerender(view(stampRun([...over, done({ ...end, simulated: true })])));
    expect(within(lane('security')).getByText('No findings')).toBeInTheDocument();
    expect(row('Checked for duplicates')).toHaveTextContent('None found');
    expect(within(stepsList()).getByText('Review finished: no findings')).toBeInTheDocument();
    rerender(view(stampRun([...over, done({ ...end, simulated: false })])));
    expect(within(stepsList()).getByText('Review finished: score 9/10, no findings')).toBeInTheDocument();
  });

  it('is not a live region and raises no alert: the workspace speaks for the run', () => {
    const { container } = show([...TOOL_STEPS, failure()]);
    expect(container.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
    expect(row('Run failed')).toHaveTextContent('The AI provider did not answer in time');
    expect(row('Run failed')).toHaveTextContent('provider_error');
  });

  it('opens a call to show the tool, its whole input and its whole result', async () => {
    const user = userEvent.setup();
    const path = `src/${'deeply-nested-directory/'.repeat(9)}file.ts`;
    show(read('step-1', 'c1', path, 1, 40));

    // The row keeps to one line; the file name survives the cut.
    expect(screen.queryByText(path)).not.toBeInTheDocument();
    expect(within(stepsList()).queryByText('read_file')).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /^Details: Read src\/deeply-nested/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('read_file')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Input' })).toHaveTextContent(`"path": "${path}"`);
    expect(screen.getByText(`Read ${path} lines 1-40 of 40`)).toBeInTheDocument();

    await user.click(toggle);
    expect(screen.queryByText('read_file')).not.toBeInTheDocument();
  });

  it('folds long runs of reads, opens them in place, and shows everything on request', async () => {
    const user = userEvent.setup();
    const reads = Array.from({ length: 9 }, (_, index) => read('step-1', `c${index}`, `src/f${index}.ts`, 1, 40)).flat();
    show([step('step-1', 'Step 1', 'review'), ...reads]);

    const rows = () => stepsList().querySelectorAll('[data-ok]').length;
    expect(rows()).toBe(3);
    const fold = screen.getByRole('button', { name: '6 more calls: 6 reads' });
    await user.click(fold);
    expect(rows()).toBe(9);
    // The button stays, so focus is not lost, and it closes the fold again.
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(fold).toHaveFocus();
    await user.click(fold);
    expect(rows()).toBe(3);

    await user.click(screen.getByRole('button', { name: 'Show every call' }));
    expect(rows()).toBe(9);
    expect(screen.queryByRole('button', { name: /more calls/ })).not.toBeInTheDocument();
  });

  it('says what is happening while a call waits, and that it got no result once the run is over', () => {
    const inputs = [...TOOL_STEPS, call('step-2', 'c4', 'read_file', { path: 'src/db.js', startLine: null, endLine: null })];
    const { rerender } = show(inputs, { running: true });
    const pending = row('db.js');
    expect(pending).toHaveTextContent('Reading src/db.js');
    expect(pending.querySelector('[data-slot="running-dot"]')).not.toBeNull();
    // One dot: the calls that are done show their results.
    expect(stepsList().querySelectorAll('[data-slot="running-dot"]')).toHaveLength(1);
    expect(screen.getByText(/4 tool calls so far, 1 failed/)).toBeInTheDocument();
    expect(stepsList().querySelector('[data-run-end]')).toBeNull();

    rerender(view(stampRun(inputs)));
    expect(row('db.js')).toHaveTextContent('Read src/db.js');
    expect(within(row('db.js')).getByText('No result, the run ended first')).toBeInTheDocument();
    expect(stepsList().querySelector('[data-slot="running-dot"]')).toBeNull();
    expect(within(stepsList()).getByText('The run ended here, before it was finished.')).toBeInTheDocument();
  });

  it('shows a starting row before the first event, and a working row for a step without calls', () => {
    const { rerender } = show([], { running: true });
    expect(within(stepsList()).getByText('Starting')).toBeInTheDocument();
    rerender(view(stampRun(TOOL_STEPS.slice(0, 2)), { running: true }));
    expect(within(stepsList()).queryByText('Starting')).not.toBeInTheDocument();
    expect(row('Waiting for the model')).toHaveTextContent('Step 1Waiting for the model');
    rerender(view(stampRun(TOOL_STEPS.slice(0, 2))));
    expect(row('No tool calls in this step')).toBeInTheDocument();
  });

  it('notes a run that a limit stopped', () => {
    show([...SINGLE_INPUTS, done({ stopReason: 'step_limit', overallScore: 5, findingCount: 2 })]);
    expect(within(stepsList()).getByText('Stopped early: score 5/10, 2 findings')).toBeInTheDocument();
  });

  it('keeps the rows a new event does not touch', () => {
    const events = richRun();
    const { rerender } = render(view(events.slice(0, 40), { running: true }));
    const before = [...stepsList().querySelectorAll('[data-ok]')];
    expect(before.length).toBeGreaterThan(4);
    rerender(view(events.slice(0, 44), { running: true }));
    const after = new Set(stepsList().querySelectorAll('[data-ok]'));
    expect(before.every((element) => after.has(element))).toBe(true);
  });

  it('renders untrusted text as text, never as HTML', async () => {
    const hostile = makeFinding({ id: 'f1', issue: '<img src=x onerror="alert(1)"> injected', file: '<b>bold</b>.ts' });
    const { container } = show([
      step('step-1', 'Step <i>1</i>', 'review'),
      ...report('step-1', 'c1', hostile),
      call('step-1', 'c2', '<script>tool</script>', { query: '<img src=y>' }),
      failure({ message: '<script>alert(1)</script>' }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Details: reported f1' }));
    expect(container.querySelector('img, script, b, i')).toBeNull();
    expect(screen.getAllByText('<img src=x onerror="alert(1)"> injected').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('<script>tool</script>')).toBeInTheDocument();
  });

  it('tolerates results without calls, unknown tools, odd inputs and events before any step', () => {
    show([
      { type: 'finding', finding: RICH_FINDINGS.f1 },
      result('step-9', 'orphan', 'read_file', 'Orphan result'),
      call('step-9', 'c1', 'mystery_tool', [1, 2, 3]),
      result('step-9', 'c1', 'mystery_tool', '', false),
      call('step-9', 'c2', 'read_file', { path: 42 }),
      result('step-9', 'c2', 'read_file', 'Invalid input', false),
    ]);
    expect(screen.getByRole('heading', { name: 'Run' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reported f1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'step-9' })).toBeInTheDocument();
    expect(row('Orphan result')).toBeInTheDocument();
    expect(row('[1,2,3]')).toHaveTextContent('Called mystery_tool');
    expect(row('Invalid input')).toHaveTextContent('{"path":42}');
  });
});

describe('ActivityView, findings', () => {
  it('gives a finding the whole row, its place right after its words, and cuts only the words', () => {
    render(view(richRun()));
    const reported = stepsList().querySelector<HTMLElement>('[data-reported="f1"]')!;
    const text = within(reported).getByText(RICH_FINDINGS.f1.issue);
    expect(text.nextElementSibling).toHaveTextContent('auth.js:23');
    // What cuts the words off would cut off the focus ring of a link inside it.
    expect(text).toHaveClass('md:truncate');
    const link = within(reported).getByRole('link', { name: 'Reported f1' });
    expect(link.closest('[class*="truncate"], [class*="line-clamp"], [class*="overflow-hidden"]')).toBeNull();
  });

  it('opens a finding through the workspace, and leaves modified clicks to the browser', () => {
    const onOpenFinding = vi.fn();
    render(view(richRun(), { onOpenFinding }));
    const link = within(lane('security')).getByRole('link', { name: 'Reported f1' });
    expect(fireEvent.click(link)).toBe(false);
    expect(onOpenFinding).toHaveBeenCalledWith('f1');

    onOpenFinding.mockClear();
    const leave = (event: Event) => event.preventDefault();
    document.addEventListener('click', leave);
    fireEvent.click(link, { ctrlKey: true });
    document.removeEventListener('click', leave);
    expect(onOpenFinding).not.toHaveBeenCalled();

    fireEvent.click(within(verdictRow('f2')).getByRole('link', { name: 'f2' }));
    fireEvent.click(within(proofRow('f4')).getByRole('link', { name: 'f4' }));
    fireEvent.click(within(verdictRow('f3')).getByRole('link', { name: 'Merged into f1' }));
    expect(onOpenFinding.mock.calls).toEqual([['f2'], ['f4'], ['f1']]);
  });

  it('shows a single-agent run with call ids exactly like the same run without them', () => {
    const withoutIds = SINGLE_INPUTS.map((input) => {
      if (input.type !== 'finding') return input;
      return { type: input.type, finding: input.finding };
    });
    const before = render(view(singleRun()));
    const html = before.container.innerHTML;
    before.unmount();
    const after = render(view(stampRun([...withoutIds, done({ findingCount: 2, steps: 3 })])));
    expect(after.container.innerHTML).toBe(html);
  });
});

describe('ActivityView, multi-agent', () => {
  it('groups the steps by specialist, with findings, state and verdicts', () => {
    render(view(richRun()));

    const topLevel = [...stepsList().children].map((element) => element.textContent ?? '');
    expect(topLevel).toHaveLength(6);
    expect(topLevel[0]).toContain('Fetched demo/js-jwt-decode');
    expect(topLevel[1]).toContain('Specialist reviewers');
    expect(topLevel[2]).toContain('Checked for duplicates');
    expect(topLevel[3]).toContain('Checked 7 findings');
    expect(topLevel[4]).toContain('Sandbox proofs');
    expect(topLevel[5]).toBe('Review finished: score 3/10, 6 findings');
    expect(screen.getByText(/4 specialists in parallel, 20 tool calls/)).toBeInTheDocument();

    const lanes = [...within(stepsList()).getByRole('list', { name: 'Specialist reviewers' }).children] as HTMLElement[];
    expect(lanes.map((element) => element.dataset.agent)).toEqual([
      'security',
      'correctness',
      'performance',
      'maintainability',
    ]);
    expect(lanes.map((element) => within(element).getByRole('heading').textContent)).toEqual([
      'Security',
      'Correctness',
      'Performance',
      'Maintainability',
    ]);
    expect(within(lane('security')).getByText('2 findings')).toBeInTheDocument();
    expect(within(lane('performance')).getByText('1 finding')).toBeInTheDocument();
    expect(within(lane('maintainability')).getByText('Finished')).toBeInTheDocument();
    expect(within(lane('performance')).getByRole('list', { name: 'Performance steps' }).children).toHaveLength(4);

    // Every specialist reused the same call ids; each finding is still under its own.
    const owner = (id: string) =>
      stepsList().querySelector(`[data-reported="${id}"]`)?.closest<HTMLElement>('li[data-agent]')?.dataset.agent;
    expect(['f1', 'f3', 'f5', 'f8'].map(owner)).toEqual(['security', 'correctness', 'performance', 'maintainability']);

    expect(within(verdictRow('f3')).getByText('Merged into f1')).toBeInTheDocument();
    expect(verdictRow('f3')).toHaveTextContent('Duplicate of f1 (same file, overlapping lines, compatible category).');
    expect(verdictRow('f1').querySelector('[data-verdict="verified"]')).toHaveTextContent('Verified');
    expect(verdictRow('f6').querySelector('[data-verdict="dropped"]')).toHaveTextContent('Dropped by verifier');
    expect(verdictRow('f5').querySelector('[data-verdict="unverified"]')).toHaveTextContent('Not verified');
    // The label says "Not verified" already; the reason does not repeat it.
    expect(within(verdictRow('f5')).getByText("The run's time limit was reached.")).toBeInTheDocument();

    // A reported finding says how it left the result.
    expect(stepsList().querySelector('[data-reported="f3"]')).toHaveTextContent('Merged into f1');
    expect(stepsList().querySelector('[data-reported="f6"]')).toHaveTextContent('Dropped by verifier');
    expect(stepsList().querySelector('[data-reported="f1"]')).not.toHaveTextContent('Verified');
  });

  it('shows every unfinished specialist as working while they run', () => {
    const security = [step('security/step-1', 'Step 1', 'review', 'security'), ...read('security/step-1', 'c1', 'a.ts', 1, 9)];
    const performance = [step('performance/step-1', 'Step 1', 'review', 'performance'), ...read('performance/step-1', 'c1', 'a.ts', 1, 9)];
    const { rerender } = show([...security, ...performance], { running: true });
    expect(within(lane('security')).getByText('Working')).toBeInTheDocument();
    expect(within(lane('performance')).getByText('Working')).toBeInTheDocument();
    // One dot each, in the heading.
    expect(lane('security').querySelectorAll('[data-slot="running-dot"]')).toHaveLength(1);

    rerender(view(stampRun([...security, ...performance, ...finish('security/step-1', 'c2')]), { running: true }));
    expect(within(lane('security')).queryByText('Working')).not.toBeInTheDocument();
    expect(within(lane('security')).getByText('Finished')).toBeInTheDocument();
    expect(within(lane('performance')).getByText('Working')).toBeInTheDocument();
  });

  it('closes and opens a specialist from its heading, and keeps it closed as the run goes on', async () => {
    const user = userEvent.setup();
    const events = richRun();
    const { rerender } = render(view(events.slice(0, 40), { running: true }));
    const heading = within(lane('security')).getByRole('button', { name: 'Security' });
    expect(heading).toHaveAttribute('aria-expanded', 'true');
    // The marks of a run at a glance stand in for the rows, they do not repeat them.
    const strip = () => lane('security').querySelector('[data-trace-strip]');
    expect(strip()).toBeNull();
    await user.click(heading);
    expect(strip()).not.toBeNull();
    expect(within(lane('security')).queryByRole('list')).not.toBeInTheDocument();
    rerender(view(events));
    expect(within(lane('security')).queryByRole('list')).not.toBeInTheDocument();
    await user.click(heading);
    expect(within(lane('security')).getByRole('link', { name: 'Reported f1' })).toBeInTheDocument();
  });

  it('degrades on unknown agents, unknown findings and hostile reasons', () => {
    const { container } = show([
      step('custom/step-1', 'Step 1', 'review', 'custom-agent'),
      ...report('custom/step-1', 'k1', makeFinding({ id: 'f1' })),
      { type: 'finding', finding: makeFinding({ id: 'f2', issue: 'Finding whose call id names no call' }), callId: 'nowhere' },
      step('merge', 'Merging duplicate findings', 'other'),
      verdict('f2', 'dropped', 'Duplicate of <b>f1</b>', 'merge'),
      verdict('f99', 'dropped', '<script>alert(1)</script>'),
      done({ mode: 'multi-agent', findingCount: 1 }),
    ]);
    expect(container.querySelector('script, b')).toBeNull();
    expect(within(lane('custom-agent')).getByRole('heading', { name: 'custom-agent' })).toBeInTheDocument();
    expect(within(lane('custom-agent')).getByText('2 findings')).toBeInTheDocument();
    expect(within(lane('custom-agent')).getByText('Finding whose call id names no call')).toBeInTheDocument();
    expect(within(verdictRow('f2')).getByText('Merged as a duplicate')).toBeInTheDocument();
    expect(within(verdictRow('f2')).getByText('Duplicate of <b>f1</b>')).toBeInTheDocument();
    // A verdict about a finding the run never reported has nothing to link to.
    expect(within(verdictRow('f99')).getByText('Dropped by verifier')).toBeInTheDocument();
    expect(within(verdictRow('f99')).queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('ActivityView, sandbox proofs', () => {
  it('gives each proof one row with its status and what both runs did, and the whole proof on demand', () => {
    render(view(richRun()));
    const f1 = proofRow('f1');
    expect(f1.querySelector('[data-proof-status="proven"]')).toHaveTextContent('Proven');
    expect(f1).toHaveTextContent(
      'On the current code the test failed (exit 1, 2.3 s); with the suggested fix the test passed (exit 0, 850 ms)',
    );
    expect(proofRow('f4').querySelector('[data-proof-status="fix_failed"]')).toHaveTextContent('Fix failed');

    expect(f1.querySelector('[data-proof-phase]')).toBeNull();
    fireEvent.click(within(f1).getByRole('button', { name: 'Details: proof for f1' }));
    expect(f1.querySelector('[data-proof-phase="repro"]')).not.toBeNull();
    expect(f1.querySelector('[data-proof-phase="fix"]')).not.toBeNull();
    expect(f1).toHaveTextContent('node --test f1.sandbox.test.js');
  });

  it('reads the outcome from the exit code, never from the passed flag', () => {
    show([
      step('sandbox-f2', 'Sandbox proof for f2', 'sandbox'),
      sandboxRun('f2', 'repro', 1),
      sandboxRun('f2', 'fix', null, { passed: true, durationMs: 61_000 }),
    ]);
    expect(proofRow('f2').querySelector('[data-proof-status="reproduced"]')).not.toBeNull();
    expect(proofRow('f2')).toHaveTextContent('with the suggested fix the test was killed (1m 1s)');
    expect(screen.queryByText('Proven')).not.toBeInTheDocument();
  });

  it('shows the proof that is running, then its first result, then its final status', () => {
    const steps = [
      ...SINGLE_INPUTS,
      step('sandbox-f1', 'Sandbox proof for f1', 'sandbox'),
      sandboxRun('f1', 'repro', 1),
      sandboxRun('f1', 'fix', 0),
    ];
    const { rerender } = show(steps.slice(0, -2), { running: true });
    expect(row('Running the test for f1')).toBeInTheDocument();
    rerender(view(stampRun(steps.slice(0, -1)), { running: true }));
    expect(screen.queryByText('Running the test for f1')).not.toBeInTheDocument();
    expect(proofRow('f1').querySelector('[data-proof-status="reproduced"]')).not.toBeNull();
    rerender(view(stampRun(steps), { running: true }));
    expect(proofRow('f1').querySelector('[data-proof-status="proven"]')).not.toBeNull();
  });

  it('tolerates a fix without a first run, sandbox failures and results before any step', () => {
    show([
      sandboxRun('f9', 'fix', 0),
      step('sandbox-f2', 'Sandbox proof for f2', 'sandbox'),
      sandboxRun('f2', 'repro', null, { output: '', durationMs: 0, error: SANDBOX_ERROR_MESSAGES.run_failed }),
    ]);
    expect(proofRow('f9').querySelector('[data-proof-status="inconclusive"]')).not.toBeNull();
    expect(proofRow('f9')).toHaveTextContent('There was no run on the current code');
    expect(proofRow('f2')).toHaveTextContent('On the current code the sandbox failed');
    expect(proofRow('f2').querySelector('[data-proof-status="inconclusive"]')).not.toBeNull();
  });
});
