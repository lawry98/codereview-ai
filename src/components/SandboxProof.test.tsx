// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import SandboxProof, {
  SANDBOX_PROOF_LABELS,
  SandboxProofBadge,
  formatDuration,
  type SandboxResultEvent,
} from '@/components/SandboxProof';
import { createRunEmitter, type RunEvent, type RunEventInput } from '@/core/events';
import { SANDBOX_ERROR_MESSAGES } from '@/core/sandbox/types';

type ResultInput = Extract<RunEventInput, { type: 'sandbox_result' }>;

/** Stamps and validates a `sandbox_result` like a real run, so every fixture is a valid event. */
function result(overrides: Partial<ResultInput> = {}): SandboxResultEvent {
  const events: RunEvent[] = [];
  const emitter = createRunEmitter('run-test', (event) => events.push(event), {
    now: () => new Date('2026-01-01T00:00:00.000Z'),
  });
  emitter.emit({
    type: 'sandbox_result',
    findingId: 'f2',
    phase: 'repro',
    passed: false,
    exitCode: 1,
    output: 'not ok 1 - rejects a token signed with another key',
    durationMs: 2_300,
    language: 'typescript',
    command: 'node --experimental-strip-types --test src/auth/decode.sandbox.test.ts',
    testPath: 'src/auth/decode.sandbox.test.ts',
    testCode: "import { test } from 'node:test';\ntest('rejects a forged token', () => {});",
    timedOut: false,
    ...overrides,
  });
  const event = events[0];
  if (event?.type !== 'sandbox_result') throw new Error('no sandbox_result');
  return event;
}

const REPRO_FAILED = result();
const FIX_PASSED = result({ phase: 'fix', passed: true, exitCode: 0, output: 'ok 1 - rejects a forged token', durationMs: 850 });
const FIX_FAILED = result({ phase: 'fix', exitCode: 1, output: 'not ok 1 - still accepts the forged token' });

function proofCard(): HTMLElement {
  return screen.getByRole('article', { name: 'Sandbox proof for finding f2' });
}

function statusBadge(): HTMLElement {
  const badge = proofCard().querySelector<HTMLElement>('[data-proof-status]');
  if (!badge) throw new Error('no status badge');
  return badge;
}

function phase(name: 'repro' | 'fix'): HTMLElement {
  const group = proofCard().querySelector<HTMLElement>(`[data-proof-phase="${name}"]`);
  if (!group) throw new Error(`no ${name} run`);
  return group;
}

describe('SandboxProof', () => {
  it('shows a proven proof with its metadata, the test code, both outputs and durations', () => {
    render(<SandboxProof findingId="f2" repro={REPRO_FAILED} fix={FIX_PASSED} />);

    const card = proofCard();
    expect(statusBadge()).toHaveTextContent('Proven');
    expect(statusBadge()).toHaveAttribute('data-proof-status', 'proven');
    expect(
      within(card).getByText('The test failed on the current code and passed after the suggested fix was applied.'),
    ).toBeInTheDocument();

    expect(within(card).getByText('Language:').nextElementSibling).toHaveTextContent('TypeScript');
    expect(within(card).getByText('Command:').nextElementSibling).toHaveTextContent(
      'node --experimental-strip-types --test src/auth/decode.sandbox.test.ts',
    );
    expect(within(card).getByText('Test file:').nextElementSibling).toHaveTextContent('src/auth/decode.sandbox.test.ts');

    // The test code is collapsible (closed by default) and plain text in a <pre>.
    const details = within(card).getByText('Test code').closest('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    const codeBlock = details?.querySelector('pre');
    expect(codeBlock?.textContent).toBe(REPRO_FAILED.testCode);

    const repro = phase('repro');
    expect(screen.getByRole('group', { name: 'Reproduction test (on the current code)' })).toBe(repro);
    expect(within(repro).getByText('failed')).toHaveAttribute('data-run-outcome', 'failed');
    expect(within(repro).getByText('exit 1 · 2.3 s')).toBeInTheDocument();
    const reproOutput = repro.querySelector('pre');
    expect(reproOutput?.textContent).toBe('not ok 1 - rejects a token signed with another key');
    // Scrollable and reachable by keyboard.
    expect(reproOutput).toHaveClass('overflow-auto', 'max-h-64');
    expect(reproOutput).toHaveAttribute('tabindex', '0');

    const fix = phase('fix');
    expect(within(fix).getByText('Fix test', { exact: false })).toBeInTheDocument();
    expect(within(fix).getByText('passed')).toHaveAttribute('data-run-outcome', 'passed');
    expect(within(fix).getByText('exit 0 · 850 ms')).toBeInTheDocument();
    expect(fix.querySelector('pre')?.textContent).toBe('ok 1 - rejects a forged token');

    expect(
      within(card).getByText(
        'The test was written by the AI model and run in an isolated sandbox. Its code and output are shown as plain text.',
      ),
    ).toBeInTheDocument();
  });

  it.each([
    ['proven', REPRO_FAILED, FIX_PASSED],
    ['fix_failed', REPRO_FAILED, FIX_FAILED],
    ['reproduced', REPRO_FAILED, null],
    ['reproduced', REPRO_FAILED, result({ phase: 'fix', exitCode: null, output: '', timedOut: true, durationMs: 30_000 })],
    ['not_reproduced', result({ passed: true, exitCode: 0, output: 'ok 1' }), null],
    ['inconclusive', result({ exitCode: null, output: 'partial', timedOut: true, durationMs: 30_000 }), null],
    ['inconclusive', result({ exitCode: null, output: '' }), null],
    ['inconclusive', result({ exitCode: null, output: '', error: SANDBOX_ERROR_MESSAGES.create_failed }), FIX_PASSED],
  ] as const)('labels a %s proof', (status, repro, fix) => {
    render(<SandboxProof findingId="f2" repro={repro} fix={fix} />);

    expect(statusBadge()).toHaveAttribute('data-proof-status', status);
    expect(statusBadge()).toHaveTextContent(SANDBOX_PROOF_LABELS[status]);
    if (status !== 'proven') expect(within(proofCard()).queryByText('Proven')).not.toBeInTheDocument();
  });

  it('uses the exact status labels', () => {
    expect(SANDBOX_PROOF_LABELS).toEqual({
      proven: 'Proven',
      reproduced: 'Reproduced, fix not verified',
      fix_failed: 'Fix failed',
      not_reproduced: 'Not reproduced',
      inconclusive: 'Inconclusive',
    });
  });

  it('decides from exit codes, never from the passed flag', () => {
    // A fix run reported as `passed` but killed (no exit code) proves nothing: the proof stays "reproduced".
    const killedFix = result({ phase: 'fix', passed: true, exitCode: null, output: '', durationMs: 61_000 });
    render(<SandboxProof findingId="f2" repro={REPRO_FAILED} fix={killedFix} />);

    expect(statusBadge()).toHaveAttribute('data-proof-status', 'reproduced');
    expect(within(phase('fix')).getByText('killed', { selector: '[data-run-outcome]' })).toBeInTheDocument();
    expect(within(phase('fix')).getByText('killed · 1m 1s')).toBeInTheDocument();
    expect(within(phase('fix')).getByText('No output.')).toBeInTheDocument();
  });

  it('notes a timeout and a sandbox error honestly as runs without an answer', () => {
    const timedOut = result({ exitCode: null, output: 'started…', timedOut: true, durationMs: 30_000 });
    const { unmount } = render(<SandboxProof findingId="f2" repro={timedOut} />);
    expect(statusBadge()).toHaveTextContent('Inconclusive');
    expect(within(phase('repro')).getByText('timed out')).toHaveAttribute('data-run-outcome', 'timed out');
    expect(
      within(phase('repro')).getByText(
        'Timed out: the command hit its time limit and was killed, so this run gives no answer.',
      ),
    ).toBeInTheDocument();
    expect(phase('repro').querySelector('pre')?.textContent).toBe('started…');
    unmount();

    const failed = result({ exitCode: null, output: '', durationMs: 0, error: SANDBOX_ERROR_MESSAGES.create_failed });
    render(<SandboxProof findingId="f2" repro={failed} />);
    expect(statusBadge()).toHaveTextContent('Inconclusive');
    expect(within(phase('repro')).getByText('no result')).toHaveAttribute('data-run-outcome', 'no result');
    expect(within(phase('repro')).getByText('no exit code · 0 ms')).toBeInTheDocument();
    expect(
      within(phase('repro')).getByText(
        'Sandbox failure, so this run gives no answer: The sandbox could not be started.',
      ),
    ).toBeInTheDocument();
    expect(phase('repro').querySelector('pre')).toBeNull();
    expect(within(phase('repro')).queryByText('No output.')).not.toBeInTheDocument();
  });

  it('treats an empty error as a sandbox failure, like sandboxProofStatus', () => {
    render(<SandboxProof findingId="f2" repro={result({ error: '' })} />);

    expect(statusBadge()).toHaveAttribute('data-proof-status', 'inconclusive');
    expect(within(phase('repro')).getByText('Sandbox failure, so this run gives no answer.')).toBeInTheDocument();
    expect(within(phase('repro')).getByText('no result')).toHaveAttribute('data-run-outcome', 'no result');
    expect(within(phase('repro')).getByText('no exit code · 2.3 s')).toBeInTheDocument();
  });

  it('tolerates a missing repro run and a missing fix run', () => {
    const { unmount } = render(<SandboxProof findingId="f2" fix={FIX_PASSED} />);
    expect(statusBadge()).toHaveAttribute('data-proof-status', 'inconclusive');
    expect(within(proofCard()).getByText('No reproduction run was recorded.')).toBeInTheDocument();
    // The metadata comes from the run that was recorded.
    expect(within(proofCard()).getByText('Test file:')).toBeInTheDocument();
    expect(phase('fix')).toBeInTheDocument();
    unmount();

    render(<SandboxProof findingId="f2" repro={REPRO_FAILED} fix={null} />);
    expect(statusBadge()).toHaveTextContent('Reproduced, fix not verified');
    expect(proofCard().querySelector('[data-proof-phase="fix"]')).toBeNull();
    expect(within(proofCard()).queryByText('No reproduction run was recorded.')).not.toBeInTheDocument();
  });

  it('tolerates runs without the optional P4 metadata', () => {
    const bare = result({
      language: undefined,
      command: undefined,
      testPath: undefined,
      testCode: undefined,
      timedOut: undefined,
    });
    render(<SandboxProof findingId="f2" repro={bare} />);

    expect(statusBadge()).toHaveTextContent('Reproduced, fix not verified');
    expect(proofCard().querySelector('dl')).toBeNull();
    expect(proofCard().querySelector('details')).toBeNull();
    expect(within(phase('repro')).getByText('exit 1 · 2.3 s')).toBeInTheDocument();
  });

  it('renders HTML and script in the outputs, test code and metadata as text', () => {
    const hostile = '<script>alert(1)</script><img src=x onerror="alert(2)"><b>bold</b>';
    const repro = result({
      output: `FAIL ${hostile}`,
      testCode: `// ${hostile}\n**markdown** [link](javascript:alert(3))`,
      command: `node --test <b>x</b>`,
      testPath: '<i>t</i>.test.js',
      language: 'javascript',
    });
    const fix = result({ phase: 'fix', exitCode: 0, passed: true, output: `ok ${hostile}` });
    const { container } = render(<SandboxProof findingId="f2" repro={repro} fix={fix} />);

    expect(container.querySelector('script, img, b, i, a, strong')).toBeNull();
    expect(phase('repro').querySelector('pre')?.textContent).toBe(`FAIL ${hostile}`);
    expect(phase('fix').querySelector('pre')?.textContent).toBe(`ok ${hostile}`);
    expect(container.querySelector('details pre')?.textContent).toBe(
      `// ${hostile}\n**markdown** [link](javascript:alert(3))`,
    );
    expect(within(proofCard()).getByText('node --test <b>x</b>')).toBeInTheDocument();
    expect(within(proofCard()).getByText('<i>t</i>.test.js')).toBeInTheDocument();
  });

  it('caps oversized text again as a defence', () => {
    // Bypasses the schema on purpose: a hand-made event with an output over the 4,000-character cap.
    const huge = { ...REPRO_FAILED, output: 'x'.repeat(10_000), testCode: 'y'.repeat(10_000) };
    const { container } = render(<SandboxProof findingId="f2" repro={huge} />);

    expect(phase('repro').querySelector('pre')?.textContent?.length).toBeLessThanOrEqual(4_000);
    expect(container.querySelector('details pre')?.textContent?.length).toBeLessThanOrEqual(4_000);
  });
});

describe('SandboxProofBadge', () => {
  it('shows the label with an optional prefix and explains the status in its title', () => {
    render(
      <>
        <SandboxProofBadge status="proven" prefix="Sandbox: " />
        <SandboxProofBadge status="inconclusive" />
      </>,
    );

    expect(screen.getByText('Sandbox: Proven')).toHaveAttribute(
      'title',
      'The test failed on the current code and passed after the suggested fix was applied.',
    );
    expect(screen.getByText('Inconclusive')).toHaveAttribute('data-proof-status', 'inconclusive');
  });
});

describe('formatDuration', () => {
  it('formats milliseconds, seconds and minutes, and invalid values as n/a', () => {
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(2_300)).toBe('2.3 s');
    expect(formatDuration(61_000)).toBe('1m 1s');
    expect(formatDuration(-1)).toBe('n/a');
    expect(formatDuration(Number.NaN)).toBe('n/a');
  });
});
