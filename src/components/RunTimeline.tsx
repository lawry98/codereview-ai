'use client';

import { useMemo, type ReactNode } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Circle,
  FileSearch,
  FlaskConical,
  Flag,
  Loader2,
  ShieldCheck,
  Wrench,
  XCircle,
} from 'lucide-react';

import {
  truncateText,
  type RunEvent,
  type RunEventOf,
  type StepKind,
} from '@/core/events';
import {
  FINDING_CATEGORIES,
  groupFindingsByCategory,
  type FindingCategory,
  type FindingWithId,
} from '@/core/review/schema';
import CategoryCard from '@/components/CategoryCard';
import ScoreBadge from '@/components/ScoreBadge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { cn, getSeverityColor } from '@/lib/utils';

/**
 * Renders any run's `RunEvent[]` as a timeline: steps, tool calls with their result summaries, findings, verifier
 * verdicts, sandbox results and the final summary or error. Presentational only: the live run (SSE), recorded replays
 * and share links all pass their events here. Events are untrusted data (they quote repository code and model
 * output), so everything is rendered as plain text and unexpected shapes degrade to a generic row instead of throwing.
 */

export type RunTimelineStatus = 'idle' | 'running' | 'done' | 'error';

export interface RunTimelineProps {
  events: readonly RunEvent[];
  status: RunTimelineStatus;
  /** What is being reviewed, e.g. `owner/repo#12`. */
  label?: string;
}

type ToolCallEvent = RunEventOf<'tool_call'>;
type ToolResultEvent = RunEventOf<'tool_result'>;
type VerdictEvent = RunEventOf<'verdict'>;
type SandboxResultEvent = RunEventOf<'sandbox_result'>;
type DoneEvent = RunEventOf<'done'>;
type ErrorEvent = RunEventOf<'error'>;
type TokenUsage = DoneEvent['usage'];

interface CallView {
  type: 'call';
  callId: string;
  name: string;
  /** `undefined` when a result arrived without its call. */
  input: unknown;
  result: ToolResultEvent | null;
  /** Findings recorded by this call (`report_finding`). */
  findings: FindingWithId[];
}

type StepItem =
  | CallView
  | { type: 'finding'; finding: FindingWithId }
  | { type: 'verdict'; event: VerdictEvent }
  | { type: 'sandbox'; event: SandboxResultEvent };

interface StepView {
  stepId: string;
  label: string;
  kind: StepKind;
  items: StepItem[];
}

interface TimelineView {
  steps: StepView[];
  /** Unique by id, in first-seen order. */
  findings: FindingWithId[];
  verdicts: Map<string, VerdictEvent>;
  hasOpenCall: boolean;
  done: DoneEvent | null;
  error: ErrorEvent | null;
}

/** Holds events that arrive before any `step_started` (or carry no step id). */
const RUN_STEP_ID = '__run';

const SHORT_INPUT_CHARS = 80;
const FULL_INPUT_CHARS = 500;
const MAX_SANDBOX_OUTPUT_CHARS = 4_000;

const CATEGORY_CONFIG: Record<FindingCategory, { title: string; label: string; icon: string }> = {
  bug: { title: 'Bugs', label: 'Bug', icon: '🐛' },
  security: { title: 'Security', label: 'Security', icon: '🔒' },
  performance: { title: 'Performance', label: 'Performance', icon: '⚡' },
  best_practice: { title: 'Best Practices', label: 'Best practice', icon: '📝' },
  refactoring: { title: 'Refactoring', label: 'Refactoring', icon: '♻️' },
};

const STOP_REASON_LABELS: Record<string, string> = {
  step_limit: 'step limit',
  tool_call_limit: 'tool-call limit',
  token_limit: 'token limit',
  time_limit: 'time limit',
};

const numberFormat = new Intl.NumberFormat('en-US');

/** Folds the event list into steps. Tolerates missing, repeated and out-of-place events. */
function buildTimeline(events: readonly RunEvent[]): TimelineView {
  const steps = new Map<string, StepView>();
  const calls = new Map<string, CallView>();
  const openReportCalls: CallView[] = [];
  const findings = new Map<string, FindingWithId>();
  const verdicts = new Map<string, VerdictEvent>();
  let currentStepId: string | null = null;
  let done: DoneEvent | null = null;
  let error: ErrorEvent | null = null;

  const stepFor = (stepId: string, label?: string, kind?: StepKind): StepView => {
    let step = steps.get(stepId);
    if (!step) {
      step = { stepId, label: label ?? stepId, kind: kind ?? 'other', items: [] };
      steps.set(stepId, step);
    }
    currentStepId = stepId;
    return step;
  };
  const currentStep = (): StepView =>
    currentStepId === null ? stepFor(RUN_STEP_ID, 'Run') : stepFor(currentStepId);

  const addCall = (step: StepView, event: ToolCallEvent | ToolResultEvent, input: unknown): CallView => {
    const call: CallView = { type: 'call', callId: event.callId, name: event.name, input, result: null, findings: [] };
    step.items.push(call);
    calls.set(event.callId, call);
    return call;
  };

  for (const event of events) {
    switch (event.type) {
      case 'step_started': {
        const step = stepFor(event.stepId, event.label, event.kind);
        step.label = event.label;
        step.kind = event.kind;
        break;
      }
      case 'tool_call': {
        const call = addCall(stepFor(event.stepId), event, event.input);
        if (event.name === 'report_finding') openReportCalls.push(call);
        break;
      }
      case 'tool_result': {
        const step = stepFor(event.stepId);
        const existing = calls.get(event.callId);
        const call = existing && existing.result === null ? existing : addCall(step, event, undefined);
        call.result = event;
        const open = openReportCalls.indexOf(call);
        if (open !== -1) openReportCalls.splice(open, 1);
        break;
      }
      case 'finding': {
        const { finding } = event;
        findings.set(finding.id, finding);
        const owner = openReportCalls.at(-1);
        if (owner) owner.findings.push(finding);
        else currentStep().items.push({ type: 'finding', finding });
        break;
      }
      case 'verdict':
        verdicts.set(event.findingId, event);
        currentStep().items.push({ type: 'verdict', event });
        break;
      case 'sandbox_result':
        currentStep().items.push({ type: 'sandbox', event });
        break;
      case 'done':
        done = event;
        break;
      case 'error':
        error = event;
        break;
      default:
        // An event type this build does not know (newer recording): ignore it.
        break;
    }
  }

  return {
    steps: [...steps.values()],
    findings: [...findings.values()],
    verdicts,
    hasOpenCall: [...calls.values()].some((call) => call.result === null),
    done,
    error,
  };
}

export default function RunTimeline({ events, status, label }: RunTimelineProps) {
  const view = useMemo(() => buildTimeline(events), [events]);

  if (status === 'idle' && events.length === 0) return null;

  const running = status === 'running';
  const lastStepIndex = view.steps.length - 1;
  const interrupted = !running && events.length > 0 && view.done === null && view.error === null;

  return (
    <section aria-label="Review run" className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">Agent run</h2>
          {label && <p className="break-all font-mono text-sm text-muted-foreground">{label}</p>}
        </div>
        <StatusBadge status={status} />
      </div>

      <Card className="bg-card border-border py-0">
        <CardContent className="p-4 sm:p-6">
          <ol aria-live="polite" aria-label="Run steps" className="space-y-4">
            {view.steps.length === 0 && running && (
              <li>
                <Spinner label="Starting…" />
              </li>
            )}
            {view.steps.map((step, index) => (
              <StepRow
                key={step.stepId}
                step={step}
                running={running}
                active={running && index === lastStepIndex && !view.hasOpenCall}
                verdicts={view.verdicts}
              />
            ))}
            {view.done && <DoneRow done={view.done} />}
            {view.error && (
              <li className="flex items-center gap-2 text-sm font-medium text-red-500">
                <XCircle aria-hidden className="h-4 w-4 shrink-0" />
                <span>Run failed</span>
              </li>
            )}
          </ol>
        </CardContent>
      </Card>

      {view.error && <ErrorAlert error={view.error} />}

      {interrupted &&
        (status === 'error' ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden />
            <AlertTitle>Run interrupted</AlertTitle>
            <AlertDescription>The run stopped before it finished, so there is no final result.</AlertDescription>
          </Alert>
        ) : (
          <p className="text-sm text-muted-foreground">The run ended before it finished, so there is no final result.</p>
        ))}

      {view.done && (
        <DoneSummary
          done={view.done}
          findings={view.findings.filter(
            (finding) =>
              view.verdicts.get(finding.id)?.decision !== 'dropped' &&
              (FINDING_CATEGORIES as readonly string[]).includes(finding.category),
          )}
        />
      )}
    </section>
  );
}

function StatusBadge({ status }: { status: RunTimelineStatus }) {
  switch (status) {
    case 'running':
      return (
        <Badge variant="outline" className="gap-1.5">
          <Loader2 aria-hidden className="animate-spin" />
          Running
        </Badge>
      );
    case 'done':
      return (
        <Badge variant="outline" className="bg-green-500/10 text-green-500 border-green-500/20">
          Finished
        </Badge>
      );
    case 'error':
      return (
        <Badge variant="outline" className="bg-red-500/10 text-red-500 border-red-500/20">
          Failed
        </Badge>
      );
    default:
      return null;
  }
}

function Spinner({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin" />
      {label}
    </span>
  );
}

const STEP_ICONS: Record<StepKind, typeof Bot> = {
  review: Bot,
  tool: FileSearch,
  verify: ShieldCheck,
  sandbox: FlaskConical,
  other: Circle,
};

function StepRow({
  step,
  running,
  active,
  verdicts,
}: {
  step: StepView;
  running: boolean;
  active: boolean;
  verdicts: Map<string, VerdictEvent>;
}) {
  const Icon = STEP_ICONS[step.kind] ?? Circle;
  return (
    <li className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Icon aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="break-words text-sm font-medium">{step.label}</span>
        {active && <Spinner label="Working…" />}
      </div>
      {step.items.length > 0 && (
        <ol className="ml-2 space-y-3 border-l border-border pl-4">
          {step.items.map((item, index) => (
            <li key={index} className="text-sm">
              <StepItemRow item={item} running={running} verdicts={verdicts} />
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function StepItemRow({
  item,
  running,
  verdicts,
}: {
  item: StepItem;
  running: boolean;
  verdicts: Map<string, VerdictEvent>;
}): ReactNode {
  switch (item.type) {
    case 'call':
      return <CallRow call={item} running={running} verdicts={verdicts} />;
    case 'finding':
      return <FindingInline finding={item.finding} verdict={verdicts.get(item.finding.id)} />;
    case 'verdict':
      return <VerdictRow event={item.event} />;
    case 'sandbox':
      return <SandboxRow event={item.event} />;
  }
}

function CallRow({
  call,
  running,
  verdicts,
}: {
  call: CallView;
  running: boolean;
  verdicts: Map<string, VerdictEvent>;
}) {
  const fullInput = call.input === undefined ? '' : describeToolInput(call.name, call.input);
  const shortInput = truncateText(fullInput, SHORT_INPUT_CHARS);
  const { result } = call;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Wrench aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <code className="font-mono text-xs font-semibold">{call.name}</code>
        {shortInput && (
          <span
            className="min-w-0 break-all font-mono text-xs text-muted-foreground"
            title={fullInput.length > SHORT_INPUT_CHARS ? truncateText(fullInput, FULL_INPUT_CHARS) : undefined}
          >
            {shortInput}
          </span>
        )}
      </div>
      {result ? (
        <p
          data-ok={String(result.ok)}
          className={cn('flex items-start gap-1.5 text-xs', result.ok ? 'text-muted-foreground' : 'text-red-500')}
        >
          {result.ok ? (
            <CheckCircle2 aria-hidden className="mt-px h-3.5 w-3.5 shrink-0 text-green-500" />
          ) : (
            <XCircle aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
          )}
          <span className="sr-only">{result.ok ? 'Succeeded:' : 'Failed:'}</span>
          <span className="min-w-0 break-words">{result.summary || (result.ok ? 'Done' : 'Failed')}</span>
        </p>
      ) : running ? (
        <Spinner label="Running…" />
      ) : (
        <p className="text-xs text-muted-foreground">No result (the run ended first).</p>
      )}
      {call.findings.map((finding) => (
        <FindingInline key={finding.id} finding={finding} verdict={verdicts.get(finding.id)} />
      ))}
    </div>
  );
}

function FindingInline({ finding, verdict }: { finding: FindingWithId; verdict?: VerdictEvent }) {
  const dropped = verdict?.decision === 'dropped';
  const location = finding.file !== null ? formatLocation(finding.file, finding.line, finding.endLine) : null;
  const category = CATEGORY_CONFIG[finding.category]?.label ?? String(finding.category);
  return (
    <div
      data-finding-id={finding.id}
      className={cn('space-y-1 rounded-md border border-border bg-muted/30 p-2', dropped && 'opacity-60')}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={getSeverityColor(finding.severity)}>
          {finding.severity}
        </Badge>
        <Badge variant="outline">{category}</Badge>
        {location && <code className="min-w-0 break-all font-mono text-xs">{location}</code>}
        {dropped && (
          <Badge variant="outline" className="text-muted-foreground">
            dropped
          </Badge>
        )}
      </div>
      <p className={cn('break-words text-sm', dropped && 'line-through')}>{finding.issue}</p>
    </div>
  );
}

function VerdictRow({ event }: { event: VerdictEvent }) {
  const kept = event.decision === 'kept';
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-xs">
          Verifier {kept ? 'kept' : 'dropped'} finding <code className="font-mono">{event.findingId}</code>
        </span>
        <Badge
          variant="outline"
          className={
            kept
              ? 'bg-green-500/10 text-green-500 border-green-500/20'
              : 'bg-red-500/10 text-red-500 border-red-500/20'
          }
        >
          {kept ? 'kept' : 'dropped'}
        </Badge>
      </div>
      {event.reason && <p className="break-words text-xs text-muted-foreground">{event.reason}</p>}
    </div>
  );
}

function SandboxRow({ event }: { event: SandboxResultEvent }) {
  const test = event.phase === 'repro' ? 'Reproduction test' : 'Fix test';
  const exit = event.exitCode === null ? 'killed' : `exit ${event.exitCode}`;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <FlaskConical aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-xs">
          {test} for finding <code className="font-mono">{event.findingId}</code>
        </span>
        <Badge variant="outline">{event.passed ? 'passed' : 'failed'}</Badge>
        <span className="text-xs text-muted-foreground">
          {exit} · {formatDuration(event.durationMs)}
        </span>
      </div>
      {event.output && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Test output</summary>
          <pre className="custom-scrollbar mt-1 max-h-64 overflow-auto rounded-md border border-border bg-muted p-2">
            <code>{truncateText(event.output, MAX_SANDBOX_OUTPUT_CHARS)}</code>
          </pre>
        </details>
      )}
    </div>
  );
}

function DoneRow({ done }: { done: DoneEvent }) {
  const stopped = done.stopReason !== undefined && done.stopReason !== 'finished';
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm font-medium">
      <Flag aria-hidden className={cn('h-4 w-4 shrink-0', stopped ? 'text-amber-500' : 'text-green-500')} />
      <span>
        {stopped ? 'Stopped early' : 'Review finished'}: score {done.overallScore}/10,{' '}
        {pluralise(done.findingCount, 'finding')}
      </span>
    </li>
  );
}

function DoneSummary({ done, findings }: { done: DoneEvent; findings: FindingWithId[] }) {
  const stopNote = stopReasonNote(done.stopReason);
  const groups = groupFindingsByCategory(findings);
  const categories = FINDING_CATEGORIES.filter((category) => groups[category].length > 0);

  return (
    <div className="space-y-4">
      {/* Simulated (Mock provider) results are always labelled as such (same wording as AnalysisResults). */}
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
        {done.simulated && (
          <Badge
            variant="outline"
            className="bg-amber-500/10 text-amber-500 border-amber-500/20"
            title="Produced by the built-in mock reviewer because no AI provider is in use. Illustrative only, not a real AI review."
          >
            Simulated
          </Badge>
        )}
        {done.simulated ? (
          <span>Mock reviewer, no AI provider in use: results are illustrative only.</span>
        ) : (
          <span>
            Reviewed by {done.provider} <span className="font-mono">{done.model}</span>
          </span>
        )}
      </div>

      <div className="flex items-start gap-4 rounded-lg border border-border bg-card p-6">
        <ScoreBadge score={done.overallScore} size="lg" />
        <div className="min-w-0 flex-1 space-y-2">
          <h3 className="text-lg font-semibold">Overall Score</h3>
          <p className="whitespace-pre-line break-words text-muted-foreground">{done.summary}</p>
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <Stat term="Findings" value={numberFormat.format(done.findingCount)} />
            <Stat term="Duration" value={formatDuration(done.durationMs)} />
            <Stat term="Tokens" value={formatUsage(done.usage)} />
            {done.steps !== undefined && <Stat term="Steps" value={numberFormat.format(done.steps)} />}
          </dl>
          {stopNote && <p className="text-sm text-amber-500">{stopNote}</p>}
        </div>
      </div>

      {categories.length > 0 && (
        <div className="grid gap-4">
          {categories.map((category) => (
            <CategoryCard
              key={category}
              title={CATEGORY_CONFIG[category].title}
              icon={CATEGORY_CONFIG[category].icon}
              items={groups[category]}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Stat({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex gap-1">
      <dt>{term}:</dt>
      <dd className="font-medium text-foreground">{value}</dd>
    </div>
  );
}

function ErrorAlert({ error }: { error: ErrorEvent }) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden />
      <AlertTitle>Review failed</AlertTitle>
      <AlertDescription>
        <p className="break-words">{error.message || 'Something went wrong.'}</p>
        <p className="font-mono text-xs">
          {error.code}
          {error.retryable ? ' · you can try again' : ''}
        </p>
      </AlertDescription>
    </Alert>
  );
}

function stopReasonNote(reason: string | undefined): string | null {
  if (reason === undefined || reason === 'finished') return null;
  if (reason === 'no_tool_call') {
    return 'Stopped early: the model replied without calling a tool, so the review may be incomplete.';
  }
  const limit = STOP_REASON_LABELS[reason];
  if (limit) {
    return `Stopped early: the ${limit} was reached, so the review may be incomplete. Findings reported before the limit are kept.`;
  }
  return `Stopped early (${reason}), so the review may be incomplete.`;
}

/** A one-line description of a tool call's input: the path, query or finding location it is about. */
function describeToolInput(name: string, input: unknown): string {
  const record = isRecord(input) ? input : null;
  let text: string | null = null;
  switch (name) {
    case 'get_pr_diff':
      text = '';
      break;
    case 'list_files':
      text = record ? (asString(record.path) ?? '') : null;
      break;
    case 'read_file': {
      const path = record ? asString(record.path) : null;
      if (path === null) break;
      const start = asInt(record?.startLine);
      const end = asInt(record?.endLine);
      text = start === null && end === null ? path : `${path}:${start ?? 1}-${end ?? 'end'}`;
      break;
    }
    case 'search_code': {
      const query = record ? asString(record.query) : null;
      if (query === null) break;
      const path = asString(record?.path);
      text = path ? `"${query}" in ${path}` : `"${query}"`;
      break;
    }
    case 'report_finding': {
      const file = record ? asString(record.file) : null;
      if (file === null) break;
      text = formatLocation(file, asInt(record?.line), asInt(record?.endLine));
      break;
    }
    case 'finish': {
      const score = asInt(record?.overallScore);
      if (score === null) break;
      text = `score ${score}/10`;
      break;
    }
  }
  return collapseWhitespace(text ?? genericInput(input));
}

function genericInput(input: unknown): string {
  if (input === null || input === undefined) return '';
  if (typeof input === 'string') return input;
  if (typeof input === 'number' || typeof input === 'boolean') return String(input);
  if (isRecord(input)) {
    for (const key of ['path', 'file', 'query', 'findingId']) {
      const value = asString(input[key]);
      if (value) return value;
    }
  }
  try {
    const json = JSON.stringify(input);
    return json === undefined || json === '{}' || json === '[]' ? '' : json;
  } catch {
    return '';
  }
}

function formatLocation(file: string, line: number | null, endLine: number | null): string {
  if (line === null) return file;
  return endLine !== null && endLine > line ? `${file}:${line}-${endLine}` : `${file}:${line}`;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'n/a';
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}m ${whole % 60}s`;
}

function formatUsage(usage: TokenUsage): string {
  const parts = [
    `${numberFormat.format(usage.inputTokens)} in`,
    `${numberFormat.format(usage.outputTokens)} out`,
  ];
  const cached = (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  if (cached > 0) parts.push(`${numberFormat.format(cached)} cache`);
  return parts.join(' · ');
}

function pluralise(count: number, noun: string): string {
  return `${numberFormat.format(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}
