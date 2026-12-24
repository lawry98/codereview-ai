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
  GitMerge,
  Loader2,
  ShieldCheck,
  Users,
  Wrench,
  XCircle,
} from 'lucide-react';

import {
  truncateText,
  type RunEvent,
  type RunEventOf,
  type StepKind,
} from '@/core/events';
import { specialistById } from '@/core/agent/specialists';
import {
  FINDING_CATEGORIES,
  groupFindingsByCategory,
  type FindingWithId,
} from '@/core/review/schema';
import { sandboxProofStatus } from '@/core/sandbox/types';
import CategoryCard from '@/components/CategoryCard';
import SandboxProof, { SandboxProofBadge, formatDuration } from '@/components/SandboxProof';
import ScoreBadge from '@/components/ScoreBadge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { CATEGORY_CONFIG } from '@/lib/categories';
import { cn, getSeverityColor } from '@/lib/utils';

/**
 * Renders any run's `RunEvent[]` as a timeline: steps, tool calls with their result summaries, findings, verifier
 * verdicts, sandbox results and the final summary or error. Presentational only: the live run (SSE), recorded replays
 * and share links all pass their events here. Events are untrusted data (they quote repository code and model
 * output), so everything is rendered as plain text and unexpected shapes degrade to a generic row instead of throwing.
 *
 * Multi-agent runs (P4): steps whose `step_started` names an `agent` are grouped into one lane per specialist under
 * "Specialist reviewers"; findings attach to their `report_finding` call by `finding.callId` (older recordings without
 * it use the last open report call); verdicts read "Merged into fN", "Verified" or "Dropped by verifier"; the final
 * cards name the reporting specialist and the verdict, and dropped findings are listed apart. Each sandbox proof (a
 * finding's `sandbox_result` repro and fix events in one step) renders as one `SandboxProof` card, and a final card
 * shows its finding's proof status badge (from `sandboxProofStatus`). A run without agents, verdicts, sandbox results
 * or `done.mode` renders exactly as before.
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
  /** The step the call was made in (calls of parallel agents may share a `callId`, never a step). */
  stepId: string;
  name: string;
  /** `undefined` when a result arrived without its call. */
  input: unknown;
  result: ToolResultEvent | null;
  /** Findings recorded by this call (`report_finding`). */
  findings: FindingWithId[];
}

/** (P4) One sandbox proof attempt: a finding's `repro` run and the optional `fix` run that followed it in one step. */
interface ProofView {
  findingId: string;
  repro: SandboxResultEvent | null;
  fix: SandboxResultEvent | null;
}

type ProofItem = { type: 'proof'; proof: ProofView };

type StepItem =
  | CallView
  | { type: 'finding'; finding: FindingWithId }
  | { type: 'verdict'; event: VerdictEvent }
  | ProofItem;

interface StepView {
  stepId: string;
  label: string;
  kind: StepKind;
  /** (P4) The agent loop that ran this step (`step_started.agent`); absent in single-agent runs. */
  agent?: string;
  items: StepItem[];
}

/** (P4) One specialist's steps, in the order they started. */
interface LaneView {
  agent: string;
  label: string;
  steps: StepView[];
  /** Findings recorded in this lane's steps. */
  findingCount: number;
}

/** A top-level row of the step list: a step without an agent, or the one group of specialist lanes. */
type TimelineEntry = { type: 'step'; step: StepView; index: number } | { type: 'lanes'; lanes: LaneView[] };

interface TimelineView {
  steps: StepView[];
  /** `steps` with every agent step moved into its lane; the lanes group sits where the first agent step started. */
  entries: TimelineEntry[];
  /** Unique by id, in first-seen order. */
  findings: FindingWithId[];
  verdicts: Map<string, VerdictEvent>;
  /** (P4) The agent that reported each finding (its call's step's `agent`), when known. */
  findingAgents: Map<string, string>;
  /** (P4) Each finding's latest sandbox proof attempt. */
  proofs: Map<string, ProofView>;
  hasOpenCall: boolean;
  done: DoneEvent | null;
  error: ErrorEvent | null;
}

/** Holds events that arrive before any `step_started` (or carry no step id). */
const RUN_STEP_ID = '__run';

const SHORT_INPUT_CHARS = 80;
const FULL_INPUT_CHARS = 500;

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
  /** Every call per `callId`, in order: parallel agents (e.g. the Mock's `mock_<turn>_<n>`) may reuse an id. */
  const callsById = new Map<string, CallView[]>();
  const openReportCalls: CallView[] = [];
  const findings = new Map<string, FindingWithId>();
  const findingCalls = new Map<string, CallView>();
  const verdicts = new Map<string, VerdictEvent>();
  const proofs = new Map<string, ProofView>();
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
    const call: CallView = {
      type: 'call',
      callId: event.callId,
      stepId: step.stepId,
      name: event.name,
      input,
      result: null,
      findings: [],
    };
    step.items.push(call);
    const sameId = callsById.get(event.callId);
    if (sameId) sameId.push(call);
    else callsById.set(event.callId, [call]);
    return call;
  };

  /**
   * The call that reported a finding with `callId`. A loop emits `finding` and its call's `tool_result` back to back,
   * so when the next event is that result, its step picks the call even if parallel agents reused the id; otherwise
   * the last unanswered call with the id (preferring `report_finding`), then any call with it.
   */
  const reportingCall = (callId: string, next: RunEvent | undefined): CallView | null => {
    const sameId = callsById.get(callId) ?? [];
    if (next?.type === 'tool_result' && next.callId === callId) {
      const inStep = lastWhere(sameId, (call) => call.stepId === next.stepId && call.result === null);
      if (inStep) return inStep;
    }
    return (
      lastWhere(sameId, (call) => call.result === null && call.name === 'report_finding') ??
      lastWhere(sameId, (call) => call.result === null) ??
      sameId.at(-1) ??
      null
    );
  };

  events.forEach((event, index) => {
    switch (event.type) {
      case 'step_started': {
        const step = stepFor(event.stepId, event.label, event.kind);
        step.label = event.label;
        step.kind = event.kind;
        if (event.agent !== undefined) step.agent = event.agent;
        break;
      }
      case 'tool_call': {
        const call = addCall(stepFor(event.stepId), event, event.input);
        if (event.name === 'report_finding') openReportCalls.push(call);
        break;
      }
      case 'tool_result': {
        const step = stepFor(event.stepId);
        const sameId = callsById.get(event.callId) ?? [];
        const last = sameId.at(-1);
        const call =
          lastWhere(sameId, (candidate) => candidate.stepId === event.stepId && candidate.result === null) ??
          (last && last.result === null ? last : addCall(step, event, undefined));
        call.result = event;
        const open = openReportCalls.indexOf(call);
        if (open !== -1) openReportCalls.splice(open, 1);
        break;
      }
      case 'finding': {
        const { finding } = event;
        findings.set(finding.id, finding);
        // P4 events name their call; older recordings fall back to the last open report call.
        const owner =
          event.callId !== undefined ? reportingCall(event.callId, events[index + 1]) : openReportCalls.at(-1);
        if (owner) {
          owner.findings.push(finding);
          findingCalls.set(finding.id, owner);
        } else {
          currentStep().items.push({ type: 'finding', finding });
        }
        break;
      }
      case 'verdict':
        verdicts.set(event.findingId, event);
        currentStep().items.push({ type: 'verdict', event });
        break;
      case 'sandbox_result': {
        // A fix run joins the finding's last proof in this step; a repeated phase or a repro after a fix starts a new one.
        const step = currentStep();
        let proof = lastProof(step, event.findingId);
        if (!proof || proof[event.phase] !== null || (event.phase === 'repro' && proof.fix !== null)) {
          proof = { findingId: event.findingId, repro: null, fix: null };
          step.items.push({ type: 'proof', proof });
        }
        proof[event.phase] = event;
        proofs.set(event.findingId, proof);
        break;
      }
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
  });

  const stepList = [...steps.values()];
  const findingAgents = new Map<string, string>();
  for (const [findingId, call] of findingCalls) {
    const agent = steps.get(call.stepId)?.agent;
    if (agent !== undefined) findingAgents.set(findingId, agent);
  }

  return {
    steps: stepList,
    entries: groupLanes(stepList),
    findings: [...findings.values()],
    verdicts,
    findingAgents,
    proofs,
    hasOpenCall: [...callsById.values()].some((sameId) => sameId.some((call) => call.result === null)),
    done,
    error,
  };
}

/** Moves every step with an `agent` into its lane (lanes in first-seen order), placed where the first one started. */
function groupLanes(steps: readonly StepView[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const lanes = new Map<string, LaneView>();
  let group: Extract<TimelineEntry, { type: 'lanes' }> | null = null;
  steps.forEach((step, index) => {
    if (step.agent === undefined) {
      entries.push({ type: 'step', step, index });
      return;
    }
    if (group === null) {
      group = { type: 'lanes', lanes: [] };
      entries.push(group);
    }
    let lane = lanes.get(step.agent);
    if (!lane) {
      lane = { agent: step.agent, label: specialistLabel(step.agent), steps: [], findingCount: 0 };
      lanes.set(step.agent, lane);
      group.lanes.push(lane);
    }
    lane.steps.push(step);
    lane.findingCount += countStepFindings(step);
  });
  return entries;
}

/** The last proof of `findingId` in `step`, if any. */
function lastProof(step: StepView, findingId: string): ProofView | undefined {
  const item = lastWhere(step.items, (candidate) => candidate.type === 'proof' && candidate.proof.findingId === findingId);
  return item?.type === 'proof' ? item.proof : undefined;
}

function countStepFindings(step: StepView): number {
  let count = 0;
  for (const item of step.items) {
    if (item.type === 'call') count += item.findings.length;
    else if (item.type === 'finding') count += 1;
  }
  return count;
}

/** The roster label of a specialist (`Security`, ...), or the raw id for an agent this build does not know. */
function specialistLabel(agent: string): string {
  return specialistById(agent)?.label ?? agent;
}

function lastWhere<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index])) return items[index];
  }
  return undefined;
}

export default function RunTimeline({ events, status, label }: RunTimelineProps) {
  const view = useMemo(() => buildTimeline(events), [events]);

  if (status === 'idle' && events.length === 0) return null;

  const running = status === 'running';
  const lastStepIndex = view.steps.length - 1;
  const interrupted = !running && events.length > 0 && view.done === null && view.error === null;
  // Specialists run in parallel, so while the latest step is an agent step every unfinished lane is working.
  const specialistsRunning = running && view.steps.at(-1)?.agent !== undefined;
  const dropped = view.findings.filter((finding) => view.verdicts.get(finding.id)?.decision === 'dropped');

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
            {view.entries.map((entry) =>
              entry.type === 'step' ? (
                <StepRow
                  key={entry.step.stepId}
                  step={entry.step}
                  running={running}
                  active={running && entry.index === lastStepIndex && !view.hasOpenCall}
                  verdicts={view.verdicts}
                />
              ) : (
                <SpecialistLanes
                  key="specialist-lanes"
                  lanes={entry.lanes}
                  running={running}
                  specialistsRunning={specialistsRunning}
                  verdicts={view.verdicts}
                />
              ),
            )}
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
          dropped={dropped}
          counts={verificationCounts(view.findings.length, dropped, view.verdicts)}
          verdicts={view.verdicts}
          findingAgents={view.findingAgents}
          proofs={view.proofs}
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

/** (P4) The specialist reviewers of a multi-agent run: one lane per agent with its steps and a findings count. */
function SpecialistLanes({
  lanes,
  running,
  specialistsRunning,
  verdicts,
}: {
  lanes: LaneView[];
  running: boolean;
  specialistsRunning: boolean;
  verdicts: Map<string, VerdictEvent>;
}) {
  return (
    <li className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Users aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        <h3 className="text-sm font-medium">Specialist reviewers</h3>
        <span className="text-xs text-muted-foreground">{pluralise(lanes.length, 'specialist')} in parallel</span>
      </div>
      <ul aria-label="Specialist reviewers" className="ml-2 space-y-4 border-l border-border pl-4">
        {lanes.map((lane) => {
          const lastStep = lane.steps.length - 1;
          const working = specialistsRunning && !laneHasOpenCall(lane) && !laneFinished(lane);
          return (
            <li key={lane.agent} data-agent={lane.agent} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm font-semibold">{lane.label}</h4>
                <Badge variant="outline" className="text-muted-foreground">
                  {pluralise(lane.findingCount, 'finding')}
                </Badge>
              </div>
              <ol aria-label={`${lane.label} steps`} className="space-y-4">
                {lane.steps.map((step, index) => (
                  <StepRow
                    key={step.stepId}
                    step={step}
                    running={running}
                    active={working && index === lastStep}
                    verdicts={verdicts}
                  />
                ))}
              </ol>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

function laneCalls(lane: LaneView): CallView[] {
  return lane.steps.flatMap((step) => step.items.filter((item): item is CallView => item.type === 'call'));
}

function laneHasOpenCall(lane: LaneView): boolean {
  return laneCalls(lane).some((call) => call.result === null);
}

/** Whether the lane's loop called `finish` (a loop stopped by a limit keeps "working" until the next phase starts). */
function laneFinished(lane: LaneView): boolean {
  const last = laneCalls(lane).at(-1);
  return last?.name === 'finish' && last.result?.ok === true;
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
    case 'proof':
      return <SandboxProof findingId={item.proof.findingId} repro={item.proof.repro} fix={item.proof.fix} />;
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
            {verdict.stage === 'merge' ? 'merged' : 'dropped'}
          </Badge>
        )}
      </div>
      <p className={cn('break-words text-sm', dropped && 'line-through')}>{finding.issue}</p>
    </div>
  );
}

function VerdictRow({ event }: { event: VerdictEvent }) {
  const label = verdictLabel(event);
  const Icon = event.stage === 'merge' ? GitMerge : ShieldCheck;
  return (
    <div className="space-y-1" data-verdict-for={event.findingId}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="text-xs">
          Finding <code className="font-mono">{event.findingId}</code>
        </span>
        <VerdictBadge label={label} />
      </div>
      {event.reason && <p className="break-words text-xs text-muted-foreground">{event.reason}</p>}
    </div>
  );
}

type VerdictTone = 'verified' | 'unverified' | 'merged' | 'dropped';

interface VerdictLabel {
  text: string;
  tone: VerdictTone;
}

const VERDICT_TONE_CLASSES: Record<VerdictTone, string> = {
  verified: 'bg-green-500/10 text-green-500 border-green-500/20',
  unverified: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
  merged: 'bg-blue-500/10 text-blue-500 border-blue-500/20',
  dropped: 'bg-red-500/10 text-red-500 border-red-500/20',
};

/** Same text as `NOT_VERIFIED_PREFIX` in `core/agent/verifier.ts` (server-only): a finding kept without a check. */
const NOT_VERIFIED_PREFIX = 'Not verified: ';

/** The kept finding a merge reason names (`Duplicate of f1 (...)`, `core/agent/merge.ts`), or null. */
const MERGE_TARGET = /^Duplicate of ([A-Za-z0-9_-]{1,40})(?![A-Za-z0-9_-])/;

/**
 * The badge text of a verdict: "Merged into fN" (merge stage), "Verified" / "Dropped by verifier" (verify stage, the
 * default), or "Not verified" for a finding the verifier kept without judging it (fail-open, P4-plan-06).
 */
function verdictLabel(event: VerdictEvent): VerdictLabel {
  if (event.stage === 'merge') {
    if (event.decision === 'kept') return { text: 'Kept', tone: 'verified' };
    const target = MERGE_TARGET.exec(event.reason)?.[1];
    return { text: target ? `Merged into ${target}` : 'Merged as a duplicate', tone: 'merged' };
  }
  if (event.decision === 'dropped') return { text: 'Dropped by verifier', tone: 'dropped' };
  if (event.reason.startsWith(NOT_VERIFIED_PREFIX)) return { text: 'Not verified', tone: 'unverified' };
  return { text: 'Verified', tone: 'verified' };
}

function VerdictBadge({ label, title }: { label: VerdictLabel; title?: string }) {
  return (
    <Badge variant="outline" data-verdict={label.tone} className={VERDICT_TONE_CLASSES[label.tone]} title={title}>
      {label.text}
    </Badge>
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

const MULTI_AGENT_TITLE =
  'Specialist reviewers ran in parallel; duplicate findings were merged and a verifier re-checked the rest.';

/** (P4) What happened to the reported findings of a run; `reported = merged + dropped + kept`. */
interface VerificationCounts {
  reported: number;
  /** Dropped at the merge step as duplicates of another finding. */
  merged: number;
  /** Dropped by the verifier. */
  dropped: number;
  kept: number;
}

function verificationCounts(
  reported: number,
  dropped: readonly FindingWithId[],
  verdicts: Map<string, VerdictEvent>,
): VerificationCounts {
  const merged = dropped.filter((finding) => verdicts.get(finding.id)?.stage === 'merge').length;
  return { reported, merged, dropped: dropped.length - merged, kept: reported - dropped.length };
}

function DoneSummary({
  done,
  findings,
  dropped,
  counts,
  verdicts,
  findingAgents,
  proofs,
}: {
  done: DoneEvent;
  /** Kept findings with a known category: the final cards. */
  findings: FindingWithId[];
  /** Findings with a `dropped` verdict (merge or verifier), in first-seen order. */
  dropped: FindingWithId[];
  counts: VerificationCounts;
  verdicts: Map<string, VerdictEvent>;
  findingAgents: Map<string, string>;
  /** Each finding's latest sandbox proof attempt. */
  proofs: Map<string, ProofView>;
}) {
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
          {done.mode === 'multi-agent' && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <Badge
                variant="outline"
                className="bg-blue-500/10 text-blue-500 border-blue-500/20"
                title={MULTI_AGENT_TITLE}
              >
                Multi-agent
              </Badge>
              <dl className="flex flex-wrap gap-x-4 gap-y-1">
                <Stat term="Reported" value={numberFormat.format(counts.reported)} />
                <Stat term="Merged" value={numberFormat.format(counts.merged)} />
                <Stat term="Dropped" value={numberFormat.format(counts.dropped)} />
                <Stat term="Kept" value={numberFormat.format(counts.kept)} />
              </dl>
            </div>
          )}
          {done.sandbox === 'off' && (
            <p className="text-xs text-muted-foreground">
              Sandbox proofs did not run: no sandbox was available for this run.
            </p>
          )}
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
              itemBadges={(item) => (
                <FindingCardBadges
                  agent={findingAgents.get(item.id)}
                  verdict={verdicts.get(item.id)}
                  proof={proofs.get(item.id)}
                />
              )}
            />
          ))}
        </div>
      )}

      {dropped.length > 0 && (
        <details className="rounded-lg border border-border bg-card p-4 text-sm">
          <summary className="cursor-pointer font-medium">
            Dropped findings ({numberFormat.format(dropped.length)})
          </summary>
          <p className="mt-2 text-xs text-muted-foreground">
            Merged duplicates and findings the verifier dropped. They are left out of the results above.
          </p>
          <ul aria-label="Dropped findings" className="mt-3 space-y-3">
            {dropped.map((finding) => (
              <li key={finding.id}>
                <DroppedFindingRow
                  finding={finding}
                  verdict={verdicts.get(finding.id)}
                  agent={findingAgents.get(finding.id)}
                />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * (P4) Extra badges of a final finding card: the reporting specialist, the verdict and the sandbox proof status; none
 * in single-agent runs and in runs without verdicts or proofs.
 */
function FindingCardBadges({ agent, verdict, proof }: { agent?: string; verdict?: VerdictEvent; proof?: ProofView }) {
  if (agent === undefined && verdict === undefined && proof === undefined) return null;
  return (
    <>
      {agent !== undefined && <SpecialistBadge agent={agent} />}
      {verdict !== undefined && <VerdictBadge label={verdictLabel(verdict)} title={verdict.reason || undefined} />}
      {proof !== undefined && (
        <SandboxProofBadge status={sandboxProofStatus(proof.repro, proof.fix)} prefix="Sandbox: " />
      )}
    </>
  );
}

function SpecialistBadge({ agent }: { agent: string }) {
  return (
    <Badge variant="outline" className="text-xs text-muted-foreground" data-specialist={agent}>
      Reported by {specialistLabel(agent)}
    </Badge>
  );
}

function DroppedFindingRow({
  finding,
  verdict,
  agent,
}: {
  finding: FindingWithId;
  verdict?: VerdictEvent;
  agent?: string;
}) {
  const location = finding.file !== null ? formatLocation(finding.file, finding.line, finding.endLine) : null;
  const category = CATEGORY_CONFIG[finding.category]?.label ?? String(finding.category);
  return (
    <div data-dropped-finding-id={finding.id} className="space-y-1 rounded-md border border-border bg-muted/30 p-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <code className="font-mono text-xs text-muted-foreground">{finding.id}</code>
        <Badge variant="outline" className={getSeverityColor(finding.severity)}>
          {finding.severity}
        </Badge>
        <Badge variant="outline">{category}</Badge>
        {location && <code className="min-w-0 break-all font-mono text-xs">{location}</code>}
        {verdict && <VerdictBadge label={verdictLabel(verdict)} />}
        {agent !== undefined && <SpecialistBadge agent={agent} />}
      </div>
      <p className="break-words text-sm">{finding.issue}</p>
      {verdict?.reason && <p className="break-words text-xs text-muted-foreground">{verdict.reason}</p>}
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
