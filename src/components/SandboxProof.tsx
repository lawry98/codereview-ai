'use client';

import { useId, type ReactNode } from 'react';
import { FlaskConical } from 'lucide-react';

import {
  MAX_SANDBOX_META_CHARS,
  MAX_SANDBOX_OUTPUT_CHARS,
  MAX_SANDBOX_TEST_CODE_CHARS,
  truncateText,
  type RunEventOf,
} from '@/core/events';
import { sandboxProofStatus, type SandboxProofStatus } from '@/core/sandbox/types';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/**
 * (P4) One sandbox proof of a finding, built from its `sandbox_result` events: the `repro` run on the current code and
 * the optional `fix` run after the model's suggested edits. The status comes only from the shared `sandboxProofStatus`
 * (exit codes decide; the `passed` flag is not read), so a card says "Proven" only when the repro failed with an exit
 * code and the fix run passed; sandbox failures, timeouts and killed processes read as inconclusive.
 *
 * The test code, the command, the paths and the outputs are untrusted (the test was written by a model and its output
 * may quote PR code): everything renders as React text in scrollable `<pre>` blocks, never as HTML or markdown. Sizes
 * are capped by the producer and the event schema; they are capped again here as a defence.
 */

export type SandboxResultEvent = RunEventOf<'sandbox_result'>;

export interface SandboxProofProps {
  /** The finding the proof is about. */
  findingId: string;
  /** The `sandbox_result` event of the run on the current code; missing when none was recorded. */
  repro?: SandboxResultEvent | null;
  /** The `sandbox_result` event of the run after the suggested edits; missing when the fix did not run. */
  fix?: SandboxResultEvent | null;
}

/** Badge text of each proof status. */
export const SANDBOX_PROOF_LABELS: Readonly<Record<SandboxProofStatus, string>> = Object.freeze({
  proven: 'Proven',
  reproduced: 'Reproduced, fix not verified',
  fix_failed: 'Fix failed',
  not_reproduced: 'Not reproduced',
  inconclusive: 'Inconclusive',
});

/** What each status means, shown under the card title and as the badge's `title`. */
const STATUS_DESCRIPTIONS: Readonly<Record<SandboxProofStatus, string>> = {
  proven: 'The test failed on the current code and passed after the suggested fix was applied.',
  reproduced: 'The test failed on the current code. The suggested fix could not be checked, so it is not verified.',
  fix_failed: 'The test failed on the current code and still failed after the suggested fix was applied.',
  not_reproduced: 'The test passed on the current code, so it did not show the problem.',
  inconclusive:
    'The sandbox gave no usable answer (a sandbox failure, a timeout or a killed process), so this proves nothing.',
};

const STATUS_TONE_CLASSES: Readonly<Record<SandboxProofStatus, string>> = {
  proven: 'bg-green-500/10 text-green-500 border-green-500/20',
  reproduced: 'bg-blue-500/10 text-blue-500 border-blue-500/20',
  fix_failed: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
  not_reproduced: 'text-muted-foreground',
  inconclusive: 'text-muted-foreground',
};

const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  python: 'Python',
};

const PHASE_TITLES: Readonly<Record<SandboxResultEvent['phase'], { title: string; context: string }>> = {
  repro: { title: 'Reproduction test', context: 'on the current code' },
  fix: { title: 'Fix test', context: 'after the suggested fix' },
};

/** A proof status badge; `prefix` (e.g. "Sandbox: ") names the feature where the badge stands alone. */
export function SandboxProofBadge({ status, prefix }: { status: SandboxProofStatus; prefix?: string }) {
  return (
    <Badge
      variant="outline"
      data-proof-status={status}
      className={STATUS_TONE_CLASSES[status]}
      title={STATUS_DESCRIPTIONS[status]}
    >
      {prefix}
      {SANDBOX_PROOF_LABELS[status]}
    </Badge>
  );
}

export default function SandboxProof({ findingId, repro = null, fix = null }: SandboxProofProps) {
  const titleId = useId();
  const status = sandboxProofStatus(repro, fix);
  // Both runs execute the same test, so its metadata is read from whichever run was recorded.
  const meta = repro ?? fix;
  const language = meta?.language !== undefined ? (LANGUAGE_LABELS[meta.language] ?? meta.language) : null;
  const command = meta?.command ? truncateText(meta.command, MAX_SANDBOX_META_CHARS) : null;
  const testPath = meta?.testPath ? truncateText(meta.testPath, MAX_SANDBOX_META_CHARS) : null;
  const testCode = meta?.testCode ? truncateText(meta.testCode, MAX_SANDBOX_TEST_CODE_CHARS) : null;

  return (
    <article
      aria-labelledby={titleId}
      data-sandbox-proof={findingId}
      className="space-y-3 rounded-md border border-border bg-muted/30 p-3"
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <FlaskConical aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span id={titleId} className="text-xs font-medium">
            Sandbox proof for finding <code className="font-mono">{findingId}</code>
          </span>
          <SandboxProofBadge status={status} />
        </div>
        <p className="text-xs text-muted-foreground">{STATUS_DESCRIPTIONS[status]}</p>
      </div>

      {(language !== null || command !== null || testPath !== null) && (
        <dl className="space-y-1 text-xs">
          {language !== null && (
            <MetaRow term="Language">
              <span>{language}</span>
            </MetaRow>
          )}
          {command !== null && (
            <MetaRow term="Command">
              <code className="break-all font-mono">{command}</code>
            </MetaRow>
          )}
          {testPath !== null && (
            <MetaRow term="Test file">
              <code className="break-all font-mono">{testPath}</code>
            </MetaRow>
          )}
        </dl>
      )}

      {testCode !== null && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Test code</summary>
          <TextBlock text={testCode} />
        </details>
      )}

      {repro !== null ? (
        <ProofRun run={repro} />
      ) : (
        <p className="text-xs text-muted-foreground">No reproduction run was recorded.</p>
      )}
      {fix !== null && <ProofRun run={fix} />}

      <p className="text-xs text-muted-foreground">
        The test was written by the AI model and run in an isolated sandbox. Its code and output are shown as plain
        text.
      </p>
    </article>
  );
}

function MetaRow({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-muted-foreground">{term}:</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** True when the run hit a sandbox failure (any `error`, even an empty one, as `sandboxProofStatus` reads it). */
function hasSandboxError(run: SandboxResultEvent): boolean {
  return run.error !== undefined && run.error !== null;
}

/** What one run gave, from its exit code and flags (never from `passed`), matching `sandboxProofStatus`. */
function runOutcome(run: SandboxResultEvent): { label: string; answered: boolean } {
  if (hasSandboxError(run)) return { label: 'no result', answered: false };
  if (run.timedOut === true) return { label: 'timed out', answered: false };
  if (run.exitCode === null) return { label: 'killed', answered: false };
  return { label: run.exitCode === 0 ? 'passed' : 'failed', answered: true };
}

function ProofRun({ run }: { run: SandboxResultEvent }) {
  const headingId = useId();
  const { title, context } = PHASE_TITLES[run.phase] ?? { title: 'Test run', context: '' };
  const outcome = runOutcome(run);
  const sandboxError = hasSandboxError(run);
  const exit = sandboxError ? 'no exit code' : run.exitCode === null ? 'killed' : `exit ${run.exitCode}`;
  const output = truncateText(run.output, MAX_SANDBOX_OUTPUT_CHARS);

  return (
    <div role="group" aria-labelledby={headingId} data-proof-phase={run.phase} className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span id={headingId} className="text-xs font-medium">
          {title} {context && <span className="font-normal text-muted-foreground">({context})</span>}
        </span>
        <Badge
          variant="outline"
          data-run-outcome={outcome.label}
          className={cn(!outcome.answered && 'bg-amber-500/10 text-amber-500 border-amber-500/20')}
        >
          {outcome.label}
        </Badge>
        <span className="text-xs text-muted-foreground">
          {exit} · {formatDuration(run.durationMs)}
        </span>
      </div>
      {run.timedOut === true && (
        <p className="text-xs text-amber-500">
          Timed out: the command hit its time limit and was killed, so this run gives no answer.
        </p>
      )}
      {sandboxError && (
        <p className="break-words text-xs text-amber-500">
          {run.error
            ? `Sandbox failure, so this run gives no answer: ${truncateText(run.error, MAX_SANDBOX_META_CHARS)}`
            : 'Sandbox failure, so this run gives no answer.'}
        </p>
      )}
      {output ? (
        <TextBlock text={output} />
      ) : (
        !sandboxError && <p className="text-xs text-muted-foreground">No output.</p>
      )}
    </div>
  );
}

/** Untrusted multi-line text: plain React text in a scrollable, keyboard-focusable `<pre>`. */
function TextBlock({ text }: { text: string }) {
  return (
    <pre
      tabIndex={0}
      className="custom-scrollbar mt-1 max-h-64 overflow-auto rounded-md border border-border bg-muted p-2 text-xs"
    >
      <code>{text}</code>
    </pre>
  );
}

/** A duration for people: `850 ms`, `2.3 s`, `1m 1s`; `n/a` for a value that is not a finite, non-negative number. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'n/a';
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}m ${whole % 60}s`;
}
