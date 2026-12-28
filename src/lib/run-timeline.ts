/**
 * The pure fold from a run's `RunEvent[]` to a timeline: steps, specialist lanes, tool calls with their results,
 * findings, verdicts and sandbox proofs. No React and no styling. `lib/review-model.ts` (the workspace's view model),
 * the Activity view and the old `RunTimeline` component all read this one structure.
 *
 * Events are untrusted data (they quote repository code and model output): unexpected shapes degrade to generic rows
 * instead of throwing, and every string must be rendered as plain text. Client-safe: SDK-free core imports only.
 */
import type { RunEvent, RunEventOf, StepKind } from '@/core/events';
import { specialistById } from '@/core/agent/specialists';
import type { FindingWithId } from '@/core/review/schema';
import { formatLocation } from '@/lib/format';

export type ToolCallEvent = RunEventOf<'tool_call'>;
export type ToolResultEvent = RunEventOf<'tool_result'>;
export type VerdictEvent = RunEventOf<'verdict'>;
export type SandboxResultEvent = RunEventOf<'sandbox_result'>;
export type DoneEvent = RunEventOf<'done'>;
export type ErrorEvent = RunEventOf<'error'>;
export type TokenUsage = DoneEvent['usage'];

export interface CallView {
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
export interface ProofView {
  findingId: string;
  repro: SandboxResultEvent | null;
  fix: SandboxResultEvent | null;
}

export type ProofItem = { type: 'proof'; proof: ProofView };

export type StepItem =
  | CallView
  | { type: 'finding'; finding: FindingWithId }
  | { type: 'verdict'; event: VerdictEvent }
  | ProofItem;

export interface StepView {
  stepId: string;
  label: string;
  kind: StepKind;
  /** (P4) The agent loop that ran this step (`step_started.agent`); absent in single-agent runs. */
  agent?: string;
  items: StepItem[];
}

/** (P4) One specialist's steps, in the order they started. */
export interface LaneView {
  agent: string;
  label: string;
  steps: StepView[];
  /** Findings recorded in this lane's steps. */
  findingCount: number;
}

/** A top-level row of the step list: a step without an agent, or the one group of specialist lanes. */
export type TimelineEntry = { type: 'step'; step: StepView; index: number } | { type: 'lanes'; lanes: LaneView[] };

export interface TimelineView {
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
export const RUN_STEP_ID = '__run';

/** Folds the event list into steps. Tolerates missing, repeated and out-of-place events. */
export function buildTimeline(events: readonly RunEvent[]): TimelineView {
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

export function countStepFindings(step: StepView): number {
  let count = 0;
  for (const item of step.items) {
    if (item.type === 'call') count += item.findings.length;
    else if (item.type === 'finding') count += 1;
  }
  return count;
}

/** The roster label of a specialist (`Security`, ...), or the raw id for an agent this build does not know. */
export function specialistLabel(agent: string): string {
  return specialistById(agent)?.label ?? agent;
}

export function lastWhere<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index])) return items[index];
  }
  return undefined;
}

export function laneCalls(lane: LaneView): CallView[] {
  return lane.steps.flatMap((step) => step.items.filter((item): item is CallView => item.type === 'call'));
}

export function laneHasOpenCall(lane: LaneView): boolean {
  return laneCalls(lane).some((call) => call.result === null);
}

/** Whether the lane's loop called `finish` (a loop stopped by a limit keeps "working" until the next phase starts). */
export function laneFinished(lane: LaneView): boolean {
  const last = laneCalls(lane).at(-1);
  return last?.name === 'finish' && last.result?.ok === true;
}

export type VerdictTone = 'verified' | 'unverified' | 'merged' | 'dropped';

export interface VerdictLabel {
  text: string;
  tone: VerdictTone;
}

/** Same text as `NOT_VERIFIED_PREFIX` in `core/agent/verifier.ts` (server-only): a finding kept without a check. */
export const NOT_VERIFIED_PREFIX = 'Not verified: ';

/** The kept finding a merge reason names (`Duplicate of f1 (...)`, `core/agent/merge.ts`), or null. */
export const MERGE_TARGET = /^Duplicate of ([A-Za-z0-9_-]{1,40})(?![A-Za-z0-9_-])/;

/**
 * The badge text of a verdict: "Merged into fN" (merge stage), "Verified" / "Dropped by verifier" (verify stage, the
 * default), or "Not verified" for a finding the verifier kept without judging it (fail-open, P4-plan-06).
 */
export function verdictLabel(event: VerdictEvent): VerdictLabel {
  if (event.stage === 'merge') {
    if (event.decision === 'kept') return { text: 'Kept', tone: 'verified' };
    const target = MERGE_TARGET.exec(event.reason)?.[1];
    return { text: target ? `Merged into ${target}` : 'Merged as a duplicate', tone: 'merged' };
  }
  if (event.decision === 'dropped') return { text: 'Dropped by verifier', tone: 'dropped' };
  if (event.reason.startsWith(NOT_VERIFIED_PREFIX)) return { text: 'Not verified', tone: 'unverified' };
  return { text: 'Verified', tone: 'verified' };
}

/** A one-line description of a tool call's input: the path, query or finding location it is about. */
export function describeToolInput(name: string, input: unknown): string {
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

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}
