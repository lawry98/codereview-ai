'use client';

import { memo, useState, type MouseEvent, type ReactNode } from 'react';
import { ChevronRight, X } from 'lucide-react';

import CodeBlock from '@/components/review/CodeBlock';
import SeverityMark from '@/components/review/SeverityMark';
import SandboxProof from '@/components/source/SandboxProof';
import { RunningDot } from '@/components/ui/running-dot';
import type { FindingWithId } from '@/core/review/schema';
import { findingHeadline } from '@/core/review/title';
import { sandboxProofStatus } from '@/core/sandbox/types';
import { SEVERITY_LABELS } from '@/lib/categories';
import { formatDuration, formatLocation, formatShortLocation, pluralise } from '@/lib/format';
import { STATUS_LABELS } from '@/lib/review-model';
import { verdictLabel, type SandboxResultEvent, type VerdictEvent } from '@/lib/run-timeline';
import { cn } from '@/lib/utils';

import {
  callText,
  foldRows,
  resultText,
  runOutcomeText,
  verdictReason,
  type CallRow,
  type FindingRow,
  type FoldRow,
  type ProofRow,
  type StripMark,
  type TextRow,
  type TraceRow,
  type VerdictRow,
} from './activity-rows';

type OpenFinding = ((id: string) => void) | undefined;

/* ---- Lists -------------------------------------------------------------------------------------------------------- */

export function Rows({
  id,
  label,
  rows,
  dots,
  showAll,
  openFolds,
  onToggleFold,
  onOpenFinding,
}: {
  id: string;
  label?: string;
  rows: readonly TraceRow[];
  /** Marks what is going on with the running dot. Off under a heading that already does. */
  dots: boolean;
  showAll: boolean;
  openFolds: ReadonlySet<string>;
  onToggleFold: (key: string) => void;
  onOpenFinding: OpenFinding;
}) {
  const shown = showAll ? rows : foldRows(rows);
  return (
    <ol id={id} aria-label={label}>
      {shown.flatMap((row) => {
        if (row.type !== 'fold') return [traceRow(row, dots, onOpenFinding)];
        const open = openFolds.has(row.id);
        return [
          <Fold key={row.id} fold={row} open={open} onToggle={onToggleFold} />,
          ...(open ? row.rows.map((hidden) => traceRow(hidden, dots, onOpenFinding)) : []),
        ];
      })}
    </ol>
  );
}

/**
 * The rows are rebuilt for every event, but what they show is not: each prop below keeps its identity (or is a
 * primitive), so `memo` skips every row an event did not touch.
 */
function traceRow(row: TraceRow, dots: boolean, onOpenFinding: OpenFinding): ReactNode {
  switch (row.type) {
    case 'call':
      return <CallItem key={row.id} {...row} dot={dots && row.pending} onOpenFinding={onOpenFinding} />;
    case 'finding':
      return <FindingItem key={row.id} {...row} onOpenFinding={onOpenFinding} />;
    case 'verdict':
      return <VerdictItem key={row.id} {...row} onOpenFinding={onOpenFinding} />;
    case 'proof':
      return <ProofItem key={row.id} {...row} onOpenFinding={onOpenFinding} />;
    case 'text':
      return <TextItem key={row.id} {...row} dot={dots && row.working} />;
  }
}

/* ---- Section headers ---------------------------------------------------------------------------------------------- */

/** The heading of a specialist or a phase: the same sticky bar as a file's, with what came out of it on the right. */
export function SectionHeader({
  level,
  sectionKey,
  controls,
  title,
  open,
  onToggle,
  middle,
  meta,
  empty = false,
}: {
  level: 3 | 4;
  sectionKey: string;
  controls: string;
  title: string;
  open: boolean;
  onToggle: (key: string) => void;
  middle?: ReactNode;
  meta: ReactNode;
  /** Nothing to open yet. */
  empty?: boolean;
}) {
  const Heading = level === 3 ? 'h3' : 'h4';
  return (
    <div className="stays-in-view sticky top-[calc(var(--header-h)+var(--panebar-h))] z-5 flex min-h-9 items-center gap-x-4 border-b border-border bg-surface-code pr-(--pane-end) text-sm max-md:min-h-11 max-md:flex-wrap pointer-coarse:min-h-11 short:static">
      <Heading className="flex min-w-0 md:min-w-36">
        {empty ? (
          <span className="flex h-9 items-center truncate pl-(--gutter-mark) font-semibold max-md:h-11">{title}</span>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? controls : undefined}
            onClick={() => onToggle(sectionKey)}
            className="flex h-9 min-w-0 items-center pr-1 text-left font-semibold outline-offset-[-2px] max-md:h-11"
          >
            <ChevronRight
              aria-hidden
              className={cn('mx-1 size-4 shrink-0 text-muted-foreground max-md:mx-px', open && 'rotate-90')}
            />
            <span className="truncate">{title}</span>
          </button>
        )}
      </Heading>
      {middle}
      <div className="ml-auto flex shrink-0 items-center gap-3 whitespace-nowrap text-muted-foreground max-md:pb-0.5">
        {meta}
      </div>
    </div>
  );
}

/**
 * A specialist's run at a glance: one tick per tool call in order, with a gap between steps, and the calls that
 * mattered drawn as what they were. The numbers beside it say the same in words, so it is hidden from screen readers.
 */
export const TraceStrip = memo(function TraceStrip({ marks }: { marks: readonly StripMark[] }) {
  return (
    <div aria-hidden data-trace-strip className="flex h-3 min-w-0 flex-1 items-center gap-[3px] overflow-hidden max-md:hidden">
      {marks.map((mark, index) => {
        const newStep = index > 0 && marks[index - 1].step !== mark.step;
        const space = newStep && 'ml-1';
        switch (mark.kind) {
          case 'call':
            return <span key={index} className={cn('h-2.5 w-0.5 shrink-0 bg-border-strong forced-colors:bg-[CanvasText]', space)} />;
          case 'pending':
            return <span key={index} className={cn('h-2.5 w-0.5 shrink-0 bg-border', space)} />;
          case 'failed':
            return <X key={index} strokeWidth={3} className={cn('size-2.5 shrink-0 text-fail', space)} />;
          default:
            return <SeverityMark key={index} severity={mark.kind} className={cn('size-2.5', space)} />;
        }
      })}
    </div>
  );
});

/* ---- Rows --------------------------------------------------------------------------------------------------------- */

/** One line of the trace: a mark, then the step number or the finding's id, then the text, all on the listing's grid. */
function Line({
  mark,
  number,
  children,
  below,
  ...props
}: Omit<React.ComponentProps<'li'>, 'children' | 'className'> & {
  mark?: ReactNode;
  number?: ReactNode;
  children: ReactNode;
  below?: ReactNode;
}) {
  return (
    <li className="group/line text-sm" {...props}>
      {/* The arrow of `DetailsToggle` ends where the counts in the headings end; it has 7px of its own beside it. */}
      <div className="relative grid min-h-7 grid-cols-[var(--gutter-mark)_var(--gutter-num)_calc(var(--gutter-sign)+2px)_minmax(0,1fr)] py-[5px] pr-[calc(var(--pane-end)-7px)] group-hover/line:bg-background max-md:min-h-11 max-md:py-1.5 pointer-coarse:min-h-11 pointer-coarse:md:py-[13px]">
        <span className="flex h-(--lh-sm) items-center justify-center">{mark}</span>
        <span className="h-(--lh-sm) pr-1.5 text-right font-mono text-xs leading-(--lh-sm) text-line-number">
          {number}
        </span>
        <span />
        {children}
      </div>
      {below}
    </li>
  );
}

function StepNumber({ step }: { step: string | null }) {
  if (step === null) return null;
  return (
    <>
      <span className="sr-only">Step </span>
      {step}
    </>
  );
}

const COLUMNS =
  'grid min-w-0 gap-x-6 md:grid-cols-[minmax(0,11fr)_minmax(0,9fr)_1.75rem] max-md:grid-cols-[minmax(0,1fr)_1.75rem] max-md:gap-x-2';
/** A finding needs its words more than a column: they take the row, and what else there is to say follows them. */
const FINDING_COLUMNS = 'grid min-w-0 grid-cols-[minmax(0,1fr)_1.75rem] gap-x-2';
const RESULT_CELL = 'min-w-0 text-muted-foreground max-md:col-start-1 max-md:row-start-2 [overflow-wrap:anywhere]';

const CallItem = memo(function CallItem({
  step,
  name,
  input,
  result,
  finding,
  verdict,
  pending,
  dot,
  onOpenFinding,
}: CallRow & { dot: boolean; onOpenFinding: OpenFinding }) {
  const [open, setOpen] = useState(false);
  const failed = result?.ok === false;
  const text = callText(name, input, result, pending);
  const spoken = finding ? `reported ${finding.id}` : [text.action, text.target, text.rest].filter(Boolean).join(' ');
  return (
    <Line
      data-ok={result ? String(result.ok) : undefined}
      data-reported={finding?.id}
      number={<StepNumber step={step} />}
      mark={
        dot ? (
          <RunningDot />
        ) : failed ? (
          <X aria-hidden strokeWidth={2.5} className="size-3.5 text-fail" />
        ) : finding ? (
          <SeverityMark severity={finding.severity} />
        ) : null
      }
      below={open && <CallDetails name={name} input={input} result={result} pending={pending} finding={finding} />}
    >
      <div className={finding ? FINDING_COLUMNS : COLUMNS}>
        {finding ? (
          <ReportedFinding finding={finding} verdict={verdict} onOpenFinding={onOpenFinding} />
        ) : (
          <>
            <span className="flex min-w-0 whitespace-nowrap">
              <span className={cn('shrink-0', pending && 'text-muted-foreground')}>{text.action}</span>{' '}
              {text.target !== null && <Target text={text.target} isPath={text.isPath} />}{' '}
              {text.rest !== null && <span className="min-w-0 truncate pl-1.5 text-muted-foreground">{text.rest}</span>}
            </span>
            <span className={RESULT_CELL}>
              {result ? (
                <>
                  <span className="sr-only">{result.ok ? 'Succeeded: ' : 'Failed: '}</span>
                  <span className={cn(failed ? 'text-fail' : 'block truncate')}>{resultText(name, input, result)}</span>
                </>
              ) : pending ? null : (
                'No result, the run ended first'
              )}
            </span>
          </>
        )}
        <DetailsToggle open={open} onToggle={() => setOpen(!open)} label={`Details: ${spoken}`} />
      </div>
    </Line>
  );
});

/**
 * What the call was about, on one line. A long path loses its folders, not its file name; the details hold all of it.
 */
function Target({ text, isPath }: { text: string; isPath: boolean }) {
  const cut = isPath ? text.lastIndexOf('/', text.length - 2) + 1 : 0;
  return (
    <code className="flex min-w-0 pl-1.5 font-mono text-[0.95em] leading-(--lh-sm) text-code-foreground">
      {cut > 0 && <span className="truncate">{text.slice(0, cut)}</span>}
      <span className={cut > 0 ? 'shrink-0' : 'truncate'}>{text.slice(cut)}</span>
    </code>
  );
}

/** The arrow at the end of a row, 24px high at least. Its hit area is the whole row; links in the row lie above it. */
function DetailsToggle({ open, onToggle, label }: { open: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
      className="-my-[3px] flex h-[calc(var(--lh-sm)+6px)] items-center justify-center rounded-sm text-border-strong group-hover/line:text-foreground after:absolute after:inset-0 after:content-[''] focus-visible:text-foreground max-md:col-start-2 max-md:row-start-1"
    >
      <ChevronRight aria-hidden className={cn('size-3.5', open && 'rotate-90')} />
    </button>
  );
}

const MAX_INPUT_CHARS = 4_000;

/** The call as it was recorded: the tool's own name, its whole input and its whole result. */
function CallDetails({
  name,
  input,
  result,
  pending,
  finding,
}: Pick<CallRow, 'name' | 'input' | 'result' | 'pending' | 'finding'>) {
  const json = input === undefined ? null : inputJson(input);
  return (
    <div className="animate-disclose pt-1 pr-(--pane-end) pb-3 pl-(--pane-text)">
      <dl className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm max-md:gap-x-2">
        <dt className="text-muted-foreground">Tool</dt>
        <dd>
          <code className="font-mono text-code">{name}</code>
        </dd>
        {finding && (
          <>
            <dt className="text-muted-foreground">Finding</dt>
            <dd className="max-w-[74ch] [overflow-wrap:anywhere]">{findingHeadline(finding)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Input</dt>
        <dd className="min-w-0">
          {json === null ? (
            'Not recorded'
          ) : json === '{}' ? (
            'None'
          ) : (
            <CodeBlock code={json} label="Input" variant="output" hideLabel />
          )}
        </dd>
        <dt className="text-muted-foreground">Result</dt>
        <dd className="[overflow-wrap:anywhere]">
          {result ? result.summary || (result.ok ? 'Done' : 'Failed') : pending ? 'Not here yet' : 'None'}
        </dd>
      </dl>
    </div>
  );
}

function inputJson(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2) ?? String(input);
  } catch {
    text = String(input);
  }
  return text.length > MAX_INPUT_CHARS ? `${text.slice(0, MAX_INPUT_CHARS)}\n… cut` : text;
}

const FindingItem = memo(function FindingItem({
  step,
  finding,
  verdict,
  onOpenFinding,
}: FindingRow & { onOpenFinding: OpenFinding }) {
  return (
    <Line
      data-reported={finding.id}
      number={<StepNumber step={step} />}
      mark={<SeverityMark severity={finding.severity} />}
    >
      <div className={FINDING_COLUMNS}>
        <ReportedFinding finding={finding} verdict={verdict} onOpenFinding={onOpenFinding} />
      </div>
    </Line>
  );
});

/** "Reported f1", a link to the finding, what it says as far as there is room, and right after it where it is. */
function ReportedFinding({
  finding,
  verdict,
  onOpenFinding,
}: {
  finding: FindingWithId;
  verdict: VerdictEvent | null;
  onOpenFinding: OpenFinding;
}) {
  return (
    <span className="flex min-w-0 gap-x-3 max-md:flex-wrap">
      {/* Only the text is cut: a box that cuts the link would cut its focus ring too. */}
      <span className="shrink-0">
        <FindingLink id={finding.id} onOpenFinding={onOpenFinding}>
          Reported {finding.id}
        </FindingLink>
        <span className="sr-only">, {SEVERITY_LABELS[finding.severity] ?? finding.severity}</span>
      </span>{' '}
      <span className="min-w-0 max-md:line-clamp-2 max-md:basis-full md:truncate">{findingHeadline(finding)}</span>{' '}
      <FindingFacts finding={finding} verdict={verdict} />
    </span>
  );
}

/** Where the finding is, and how it left the result if it did: kept findings need no word here. */
function FindingFacts({ finding, verdict }: { finding: FindingWithId; verdict: VerdictEvent | null }) {
  const { file, line, endLine } = finding;
  return (
    <span className="flex shrink-0 flex-wrap gap-x-3 text-muted-foreground max-md:shrink">
      {file !== null && (
        <code className="inline-block font-mono text-[0.95em] leading-(--lh-sm)" title={formatLocation(file, line, endLine)}>
          {formatShortLocation(file, line)}
        </code>
      )}
      {verdict?.decision === 'dropped' && <span>{verdictLabel(verdict).text}</span>}
    </span>
  );
}

/** A link to `#f1`, which works without the workspace; with it, the workspace opens the finding. */
function FindingLink({
  id,
  onOpenFinding,
  className,
  children,
}: {
  id: string;
  onOpenFinding: OpenFinding;
  className?: string;
  children: ReactNode;
}) {
  const open = (event: MouseEvent) => {
    if (!onOpenFinding || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenFinding(id);
  };
  return (
    <a
      href={`#${encodeURIComponent(id)}`}
      onClick={open}
      className={cn(
        'touch-target relative z-1 rounded-sm text-foreground underline decoration-border-strong underline-offset-3 hover:decoration-current',
        className,
      )}
    >
      {children}
    </a>
  );
}

/** The id of the finding a verdict or a proof is about, in the gutter. Plain text when the run never reported it. */
function FindingId({ id, known, onOpenFinding }: { id: string; known: boolean; onOpenFinding: OpenFinding }) {
  if (!known) return <span className="block truncate">{id}</span>;
  return (
    <FindingLink id={id} onOpenFinding={onOpenFinding}>
      {id}
    </FindingLink>
  );
}

const JUDGEMENT_COLUMNS =
  'grid min-w-0 gap-x-4 md:grid-cols-[9.5rem_minmax(0,1fr)_1.75rem] max-md:grid-cols-[minmax(0,1fr)_1.75rem] max-md:gap-x-2';

const VerdictItem = memo(function VerdictItem({
  event,
  finding,
  mergedInto,
  onOpenFinding,
}: VerdictRow & { onOpenFinding: OpenFinding }) {
  const label = verdictLabel(event);
  const reason = verdictReason(event);
  return (
    <Line
      data-verdict-for={event.findingId}
      mark={finding && <SeverityMark severity={finding.severity} />}
      number={<FindingId id={event.findingId} known={finding !== null} onOpenFinding={onOpenFinding} />}
    >
      <div className={JUDGEMENT_COLUMNS}>
        <span data-verdict={label.tone} className="font-medium">
          {mergedInto === null ? (
            label.text
          ) : (
            <FindingLink id={mergedInto} onOpenFinding={onOpenFinding}>
              {label.text}
            </FindingLink>
          )}
        </span>
        {reason && (
          <span className="max-w-[80ch] text-muted-foreground max-md:col-span-2 [overflow-wrap:anywhere]">{reason}</span>
        )}
      </div>
    </Line>
  );
});

const ProofItem = memo(function ProofItem({
  findingId,
  finding,
  repro,
  fix,
  onOpenFinding,
}: ProofRow & { onOpenFinding: OpenFinding }) {
  const [open, setOpen] = useState(false);
  const status = sandboxProofStatus(repro, fix);
  return (
    <Line
      data-proof-for={findingId}
      mark={finding && <SeverityMark severity={finding.severity} />}
      number={<FindingId id={findingId} known={finding !== null} onOpenFinding={onOpenFinding} />}
      below={
        open && (
          <div className="animate-disclose pt-1 pr-(--pane-end) pb-4 pl-(--pane-text)">
            <div className="max-w-[60rem]">
              <SandboxProof findingId={findingId} repro={repro} fix={fix} />
            </div>
          </div>
        )
      }
    >
      <div className={JUDGEMENT_COLUMNS}>
        <span data-proof-status={status} className={cn('font-medium', status === 'proven' && 'font-semibold text-pass')}>
          {STATUS_LABELS[status]}
        </span>
        <span className="text-muted-foreground max-md:col-start-1 max-md:row-start-2">
          {repro ? `On the current code ${runFacts(repro)}` : 'There was no run on the current code'}
          {fix ? `; with the suggested fix ${runFacts(fix)}` : ''}
        </span>
        <DetailsToggle open={open} onToggle={() => setOpen(!open)} label={`Details: proof for ${findingId}`} />
      </div>
    </Line>
  );
});

/** "the test failed (exit 1, 2.3 s)". */
function runFacts(run: SandboxResultEvent): string {
  const answered = run.exitCode !== null && run.timedOut !== true && (run.error === undefined || run.error === null);
  const facts = [answered && `exit ${run.exitCode}`, run.durationMs > 0 && formatDuration(run.durationMs)].filter(Boolean);
  return facts.length === 0 ? runOutcomeText(run) : `${runOutcomeText(run)} (${facts.join(', ')})`;
}

const TextItem = memo(function TextItem({ step, text, working, dot }: TextRow & { dot: boolean }) {
  return (
    <Line number={<StepNumber step={step} />} mark={dot && <RunningDot />}>
      <span className={cn('min-w-0 [overflow-wrap:anywhere]', (step !== null || working) && 'text-muted-foreground')}>
        {text}
      </span>
    </Line>
  );
});

/** "14 more calls": folded reads and searches, opened in place. */
function Fold({ fold, open, onToggle }: { fold: FoldRow; open: boolean; onToggle: (key: string) => void }) {
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(fold.id)}
        className="grid min-h-7 w-full grid-cols-[calc(var(--gutter-mark)+var(--gutter-num))_calc(var(--gutter-sign)+2px)_minmax(0,1fr)] items-center pr-(--pane-end) text-left text-xs text-muted-foreground outline-offset-[-2px] hover:bg-background hover:text-foreground max-md:min-h-11 pointer-coarse:min-h-11"
      >
        <span className="flex justify-end pr-1.5">
          <ChevronRight aria-hidden className={cn('size-3.5', open && 'rotate-90')} />
        </span>
        <span />
        <span>
          {pluralise(fold.rows.length, 'more call')}: {fold.summary}
        </span>
      </button>
    </li>
  );
}
