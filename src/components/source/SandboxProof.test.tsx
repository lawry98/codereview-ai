// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import SandboxProof from '@/components/source/SandboxProof';
import { createRunEmitter, type RunEvent, type RunEventInput, type RunEventOf } from '@/core/events';
import { SANDBOX_ERROR_MESSAGES } from '@/core/sandbox/types';

type ResultInput = Extract<RunEventInput, { type: 'sandbox_result' }>;

/** Stamps and validates a `sandbox_result` like a real run, so every fixture is a valid event. */
function result(overrides: Partial<ResultInput> = {}): RunEventOf<'sandbox_result'> {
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
const KILLED_FIX = result({ phase: 'fix', passed: true, exitCode: null, output: '', durationMs: 61_000 });

const proof = () => screen.getByRole('group', { name: 'Proof for f2' });
const run = (name: 'Before the fix' | 'After the fix') => screen.getByRole('group', { name });
const button = (name: string) => screen.getByRole('button', { name });
const block = (name: string) => screen.getByRole('group', { name });

describe('SandboxProof', () => {
  it('shows a proven proof as before and after, with the outputs and the test one click away', async () => {
    const user = userEvent.setup();
    render(<SandboxProof findingId="f2" repro={REPRO_FAILED} fix={FIX_PASSED} />);

    expect(proof()).toHaveAttribute('data-proof-status', 'proven');
    expect(proof()).toHaveTextContent('Proven. The test failed on the current code and passed after the suggested fix.');
    expect(proof()).toHaveTextContent('The test was written by the AI model and run in an isolated sandbox.');

    const before = run('Before the fix');
    expect(before).toHaveAttribute('data-proof-phase', 'repro');
    expect(within(before).getByText('Test failed')).toHaveAttribute('data-run-outcome', 'failed');
    expect(before).toHaveTextContent('exit 1, 2.3 s');
    const after = run('After the fix');
    expect(after).toHaveAttribute('data-proof-phase', 'fix');
    expect(within(after).getByText('Test passed')).toHaveAttribute('data-run-outcome', 'passed');
    expect(after).toHaveTextContent('exit 0, 850 ms');

    expect(proof().querySelector('pre')).toBeNull();
    const output = button('Output before the fix');
    expect(output).toHaveAttribute('aria-expanded', 'false');
    await user.click(output);
    expect(output).toHaveAttribute('aria-expanded', 'true');
    expect(block('Output before the fix')).toHaveTextContent('not ok 1 - rejects a token signed with another key');
    // Scrollable, and reachable by keyboard.
    expect(block('Output before the fix')).toHaveAttribute('tabindex', '0');
    await user.click(button('Output after the fix'));
    expect(block('Output after the fix').textContent).toBe('ok 1 - rejects a forged token');
    await user.click(output);
    expect(screen.queryByRole('group', { name: 'Output before the fix' })).not.toBeInTheDocument();

    expect(screen.getByText('node --experimental-strip-types --test src/auth/decode.sandbox.test.ts')).toBeInTheDocument();
    await user.click(button('Show the test'));
    expect(block('src/auth/decode.sandbox.test.ts').textContent).toBe(REPRO_FAILED.testCode);
    expect(button('Hide the test')).toHaveAttribute('aria-expanded', 'true');
  });

  it.each([
    ['proven', 'Proven.', REPRO_FAILED, FIX_PASSED],
    ['fix_failed', 'Fix failed. The test failed on the current code and still failed after the suggested fix.', REPRO_FAILED, FIX_FAILED],
    ['reproduced', 'Reproduced. The test failed on the current code. The fix could not be checked.', REPRO_FAILED, null],
    ['reproduced', 'Reproduced.', REPRO_FAILED, result({ phase: 'fix', exitCode: null, output: '', timedOut: true, durationMs: 30_000 })],
    ['not_reproduced', 'Not reproduced. The test passed on the current code, so it did not show the problem.', result({ passed: true, exitCode: 0, output: 'ok 1' }), null],
    ['inconclusive', 'Inconclusive. The sandbox gave no usable answer, so this proves nothing.', result({ exitCode: null, output: 'partial', timedOut: true, durationMs: 30_000 }), null],
    ['inconclusive', 'Inconclusive.', result({ exitCode: null, output: '' }), null],
    ['inconclusive', 'Inconclusive.', result({ exitCode: null, output: '', error: SANDBOX_ERROR_MESSAGES.create_failed }), FIX_PASSED],
  ] as const)('says what a %s proof means', (status, text, repro, fix) => {
    render(<SandboxProof findingId="f2" repro={repro} fix={fix} />);
    expect(proof()).toHaveAttribute('data-proof-status', status);
    expect(proof()).toHaveTextContent(text);
    if (status !== 'proven') expect(proof()).not.toHaveTextContent('Proven');
  });

  it('decides from exit codes, never from the passed flag', () => {
    // A fix run reported as `passed` but killed (no exit code) proves nothing: the proof stays "reproduced".
    render(<SandboxProof findingId="f2" repro={REPRO_FAILED} fix={KILLED_FIX} />);
    expect(proof()).toHaveAttribute('data-proof-status', 'reproduced');
    const after = run('After the fix');
    expect(within(after).getByText('Stopped')).toHaveAttribute('data-run-outcome', 'killed');
    expect(after).toHaveTextContent('no exit code, 1m 1s');
    expect(after).toHaveTextContent('No output');
    expect(within(after).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says that the fix is still being tested instead of that it could not be checked', () => {
    const { rerender } = render(<SandboxProof findingId="f2" repro={REPRO_FAILED} fixPending />);
    expect(proof()).toHaveTextContent('The suggested fix is being tested.');
    expect(proof()).toHaveTextContent('Running');
    expect(proof()).not.toHaveTextContent('could not be checked');
    rerender(<SandboxProof findingId="f2" repro={REPRO_FAILED} />);
    expect(proof()).toHaveTextContent('The fix could not be checked.');
    expect(proof()).toHaveTextContent('After the fixNot run');
  });

  it('notes a timeout and a sandbox error honestly as runs without an answer', () => {
    const timedOut = result({ exitCode: null, output: 'started…', timedOut: true, durationMs: 30_000 });
    const { rerender } = render(<SandboxProof findingId="f2" repro={timedOut} />);
    expect(within(run('Before the fix')).getByText('Timed out')).toHaveAttribute('data-run-outcome', 'timed out');
    expect(run('Before the fix')).toHaveTextContent('hit its time limit and was stopped, so this run gives no answer');
    expect(button('Output before the fix')).toBeInTheDocument();

    rerender(<SandboxProof findingId="f2" repro={result({ exitCode: null, output: '', durationMs: 0, error: SANDBOX_ERROR_MESSAGES.create_failed })} />);
    const before = run('Before the fix');
    expect(within(before).getByText('No result')).toHaveAttribute('data-run-outcome', 'no result');
    expect(before).toHaveTextContent('The sandbox failed: The sandbox could not be started.');
    expect(before).not.toHaveTextContent('No output');

    // An empty error is a failure too, whatever the exit code says.
    rerender(<SandboxProof findingId="f2" repro={result({ error: '' })} />);
    expect(proof()).toHaveAttribute('data-proof-status', 'inconclusive');
    expect(run('Before the fix')).toHaveTextContent('The sandbox failed, so this run gives no answer.');
    expect(run('Before the fix')).toHaveTextContent('no exit code');
  });

  it('works without the first run and without the optional details', () => {
    const { rerender } = render(<SandboxProof findingId="f2" fix={FIX_PASSED} />);
    expect(proof()).toHaveAttribute('data-proof-status', 'inconclusive');
    expect(proof()).toHaveTextContent('Before the fixNot run');
    // The test is read from the run that was recorded.
    expect(button('Show the test')).toBeInTheDocument();

    const bare = result({ language: undefined, command: undefined, testPath: undefined, testCode: undefined, timedOut: undefined });
    rerender(<SandboxProof findingId="f2" repro={bare} />);
    expect(proof()).toHaveAttribute('data-proof-status', 'reproduced');
    expect(proof().querySelector('code')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show the test' })).not.toBeInTheDocument();
  });

  it('renders HTML and script in the outputs, the test and the command as text', async () => {
    const user = userEvent.setup();
    const hostile = '<script>alert(1)</script><img src=x onerror="alert(2)"><b>bold</b>';
    const testCode = `// ${hostile}\n**markdown** [link](javascript:alert(3))`;
    const repro = result({ output: `FAIL ${hostile}`, testCode, command: 'node --test <b>x</b>', testPath: '<i>t</i>.test.js', language: 'javascript' });
    const { container } = render(<SandboxProof findingId="f2" repro={repro} />);
    await user.click(button('Output before the fix'));
    await user.click(button('Show the test'));

    expect(container.querySelector('script, img, b, i, a')).toBeNull();
    expect(block('Output before the fix').textContent).toBe(`FAIL ${hostile}`);
    expect(block('<i>t</i>.test.js').textContent).toBe(testCode);
    expect(screen.getByText('node --test <b>x</b>')).toBeInTheDocument();
  });

  it('caps oversized text again as a defence', async () => {
    const user = userEvent.setup();
    // Bypasses the schema on purpose: a hand-made event with texts over the 4,000-character cap.
    const huge = { ...REPRO_FAILED, output: 'x'.repeat(10_000), testCode: 'y '.repeat(5_000) };
    render(<SandboxProof findingId="f2" repro={huge} />);
    await user.click(button('Output before the fix'));
    await user.click(button('Show the test'));
    expect(block('Output before the fix').textContent!.length).toBeLessThanOrEqual(4_000);
    expect(block('src/auth/decode.sandbox.test.ts').textContent!.length).toBeLessThanOrEqual(4_000);
  });
});
