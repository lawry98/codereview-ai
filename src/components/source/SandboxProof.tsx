'use client';

import { useId, useState } from 'react';
import { Check, X } from 'lucide-react';

import type { RunEventOf } from '@/core/events';
import { sandboxProofStatus, type SandboxProofStatus } from '@/core/sandbox/types';
import CodeBlock from '@/components/review/CodeBlock';
import HighlightedCode from '@/components/source/HighlightedCode';
import {
  MAX_SANDBOX_META_CHARS,
  MAX_SANDBOX_OUTPUT_CHARS,
  MAX_SANDBOX_TEST_CODE_CHARS,
  truncateText,
} from '@/components/source/proof-limits';
import { Button } from '@/components/ui/button';
import { RunningDot } from '@/components/ui/running-dot';
import { formatDuration } from '@/lib/format';
import { STATUS_LABELS } from '@/lib/review-model';
import { cn } from '@/lib/utils';

type SandboxResultEvent = RunEventOf<'sandbox_result'>;

export interface SandboxProofProps {
  /** The finding the proof is about. */
  findingId: string;
  /** The run on the current code; missing when none was recorded. */
  repro?: SandboxResultEvent | null;
  /** The run after the suggested edits; missing when the fix did not run. */
  fix?: SandboxResultEvent | null;
  /** The run with the fix may still arrive, so nothing is said about it yet. */
  fixPending?: boolean;
  /** Puts the boxes on the frame colour, for a proof that itself sits on the colour of code. */
  onPlainSurface?: boolean;
  /** Whether long lines of the test and its output go on below. Default true. */
  wrap?: boolean;
}

/** What each status means. An unanswered run proves nothing, and says so. */
const SENTENCES: Readonly<Record<SandboxProofStatus, string>> = {
  proven: 'The test failed on the current code and passed after the suggested fix.',
  reproduced: 'The test failed on the current code. The fix could not be checked.',
  fix_failed: 'The test failed on the current code and still failed after the suggested fix.',
  not_reproduced: 'The test passed on the current code, so it did not show the problem.',
  inconclusive: 'The sandbox gave no usable answer, so this proves nothing.',
};
const FIX_PENDING_SENTENCE = 'The test failed on the current code. The suggested fix is being tested.';

const PHASES = [
  { phase: 'repro', title: 'Before the fix', output: 'Output before the fix' },
  { phase: 'fix', title: 'After the fix', output: 'Output after the fix' },
] as const;

type Panel = 'repro' | 'fix' | 'test';

/**
 * The sandbox proof of a finding: the same test on the current code and with the suggested fix. The status comes only
 * from the shared `sandboxProofStatus` (exit codes decide, the `passed` flag is not read), so it says "Proven" only when
 * the first run failed with an exit code and the second passed.
 *
 * The test, its command and its output are untrusted (a model wrote the test, and the output may quote the code under
 * review): they render as plain text. The producer caps their sizes; they are capped here again as a defence.
 */
export default function SandboxProof({
  findingId,
  repro = null,
  fix = null,
  fixPending = false,
  onPlainSurface = false,
  wrap = true,
}: SandboxProofProps) {
  const [open, setOpen] = useState<ReadonlySet<Panel>>(() => new Set());
  const id = useId();
  const status = sandboxProofStatus(repro, fix);
  const pending = fixPending && fix === null && status === 'reproduced';
  const runs = { repro, fix };
  // Both runs execute the same test, so it is read from whichever run was recorded.
  const test = repro ?? fix;
  const command = test?.command ? truncateText(test.command, MAX_SANDBOX_META_CHARS) : null;
  const testPath = test?.testPath ? truncateText(test.testPath, MAX_SANDBOX_META_CHARS) : null;
  const testCode = test?.testCode ? truncateText(test.testCode, MAX_SANDBOX_TEST_CODE_CHARS) : null;
  const surface = onPlainSurface ? 'bg-background' : 'bg-surface-code';

  const toggle = (panel: Panel) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(panel)) next.add(panel);
      return next;
    });
  const panelProps = (panel: Panel) => ({
    'aria-expanded': open.has(panel),
    'aria-controls': open.has(panel) ? `${id}-${panel}` : undefined,
    onClick: () => toggle(panel),
  });

  return (
    <div role="group" aria-label={`Proof for ${findingId}`} data-sandbox-proof={findingId} data-proof-status={status}>
      <p className="max-w-[74ch]">
        <strong className="font-semibold">{STATUS_LABELS[status]}.</strong>{' '}
        {pending ? FIX_PENDING_SENTENCE : SENTENCES[status]}
      </p>

      <div
        className={cn(
          'mt-2.5 grid grid-cols-2 divide-x divide-border rounded-md border border-border @max-[600px]/pane:grid-cols-1 @max-[600px]/pane:divide-x-0 @max-[600px]/pane:divide-y',
          surface,
        )}
      >
        {PHASES.map(({ phase, title, output }) => {
          const run = runs[phase];
          return run === null ? (
            <div key={phase} className="px-3 py-2.5 text-sm text-muted-foreground">
              <p className="text-xs">{title}</p>
              <p className="mt-0.5 flex items-center gap-1.5">
                {phase === 'fix' && pending ? (
                  <>
                    <RunningDot /> Running
                  </>
                ) : (
                  'Not run'
                )}
              </p>
            </div>
          ) : (
            <ProofRun key={phase} run={run} title={title}>
              {run.output !== '' ? (
                <Button type="button" variant="link" size="sm" aria-label={output} {...panelProps(phase)}>
                  Output
                </Button>
              ) : (
                !hasSandboxError(run) && <span className="text-muted-foreground">No output</span>
              )}
            </ProofRun>
          );
        })}
      </div>

      {PHASES.map(({ phase, output }) => {
        const run = runs[phase];
        return (
          run !== null &&
          open.has(phase) && (
            <div key={phase} id={`${id}-${phase}`} className="mt-2.5 animate-disclose">
              <CodeBlock
                code={truncateText(run.output, MAX_SANDBOX_OUTPUT_CHARS)}
                label={output}
                variant="output"
                wrap={wrap}
                className={surface}
              />
            </div>
          )
        );
      })}

      {(command !== null || testCode !== null) && (
        <p className="mt-2 flex flex-wrap gap-x-3.5 gap-y-1 text-sm text-muted-foreground">
          {command !== null && <code className="font-mono text-[12px]">{command}</code>}
          {testCode !== null && (
            <Button type="button" variant="link" size="sm" {...panelProps('test')}>
              {open.has('test') ? 'Hide the test' : 'Show the test'}
            </Button>
          )}
        </p>
      )}
      {testCode !== null && open.has('test') && (
        <div id={`${id}-test`} className="mt-2.5 animate-disclose">
          <CodeBlock code={testCode} label={testPath ?? 'Test'} wrap={wrap} className={surface}>
            <HighlightedCode code={testCode} language={test?.language ?? null} />
          </CodeBlock>
        </div>
      )}
      <p className="mt-2 text-sm text-muted-foreground">
        The test was written by the AI model and run in an isolated sandbox.
      </p>
    </div>
  );
}

/** Any `error`, even an empty one, is a sandbox failure, as `sandboxProofStatus` reads it. */
function hasSandboxError(run: SandboxResultEvent): boolean {
  return run.error !== undefined && run.error !== null;
}

/** What one run gave, from its exit code and flags (never from `passed`), matching `sandboxProofStatus`. */
function outcomeOf(run: SandboxResultEvent): { hook: string; label: string; exit: string; note?: string } {
  if (hasSandboxError(run)) {
    return {
      hook: 'no result',
      label: 'No result',
      exit: 'no exit code',
      note: run.error
        ? `The sandbox failed: ${truncateText(run.error, MAX_SANDBOX_META_CHARS)}`
        : 'The sandbox failed, so this run gives no answer.',
    };
  }
  if (run.timedOut === true) {
    return {
      hook: 'timed out',
      label: 'Timed out',
      exit: 'stopped',
      note: 'The test hit its time limit and was stopped, so this run gives no answer.',
    };
  }
  if (run.exitCode === null) {
    return { hook: 'killed', label: 'Stopped', exit: 'no exit code', note: 'The test was stopped before it finished, so this run gives no answer.' };
  }
  return run.exitCode === 0
    ? { hook: 'passed', label: 'Test passed', exit: 'exit 0' }
    : { hook: 'failed', label: 'Test failed', exit: `exit ${run.exitCode}` };
}

/**
 * One run. A test that fails before the fix is good evidence, so a failure is ink with a cross, never the colour of an
 * error.
 */
function ProofRun({ run, title, children }: { run: SandboxResultEvent; title: string; children: React.ReactNode }) {
  const titleId = useId();
  const { hook, label, exit, note } = outcomeOf(run);
  const passed = hook === 'passed';
  const Icon = passed ? Check : hook === 'failed' ? X : null;
  return (
    <div role="group" aria-labelledby={titleId} data-proof-phase={run.phase} className="min-w-0 px-3 py-2.5 text-sm">
      <p id={titleId} className="text-xs text-muted-foreground">
        {title}
      </p>
      <p
        data-run-outcome={hook}
        className={cn('mt-0.5 flex items-center gap-1.5 font-semibold', passed && 'text-pass')}
      >
        {Icon !== null && <Icon aria-hidden className="size-4 shrink-0" />}
        {label}
      </p>
      <div className="mt-0.5 flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">
          {exit}, {formatDuration(run.durationMs)}
        </span>
        {children}
      </div>
      {note !== undefined && <p className="mt-1 text-muted-foreground">{note}</p>}
    </div>
  );
}
