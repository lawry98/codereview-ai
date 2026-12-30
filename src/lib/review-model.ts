/**
 * The one view model of a review: everything the workspace shows about a run, derived from its events (live, replayed
 * or saved) or from a snippet result. Pure, no React, client-safe: from core only types and modules without the schema
 * library, because a saved review shows its result without checking anything in the browser.
 *
 * Rules that must hold for every surface:
 * - The first `done` or `error` event ends a run. Events after it are ignored, as the live hook and core's
 *   `buildRunReport` do.
 * - Every reported finding is in exactly one of `kept` and `leftOut`, so `tally.reported` always equals
 *   `merged + dropped + kept`. Events that name a finding the run never reported change nothing here.
 * - A finding is "verified" only when the verifier judged it. One the verifier kept without an answer, or never
 *   reached before the run ended, is "not verified".
 * - A proof's status comes from `sandboxProofStatus` (exit codes), never from the `passed` flag.
 *
 * Finding text, paths and reasons are untrusted: render them as plain text only.
 */
import type { RunEvent, RunEventOf } from '@/core/events';
import type { TokenUsage } from '@/core/llm/types';
import type { FindingWithId, Severity } from '@/core/review/schema';
import {
  SANDBOX_PROOF_STATUSES,
  sandboxProofStatus,
  type SandboxProofStatus,
} from '@/core/sandbox/types';
import { SPECIALIST_IDS } from '@/core/agent/specialists';
import type { FindingStatus } from '@/lib/account-protocol';
import { CATEGORIES, categoryLabel, SEVERITIES, SEVERITY_LABELS } from '@/lib/categories';
import { fileName, pluralise, stopReasonNote } from '@/lib/format';
import {
  asString,
  buildTimeline,
  isRecord,
  laneFinished,
  MERGE_TARGET,
  NOT_VERIFIED_PREFIX,
  specialistLabel,
  type CallView,
  type ProofView,
  type StepView,
  type TimelineView,
  type VerdictEvent,
} from '@/lib/run-timeline';
import type { AnalyzeResponse } from '@/types';

export type ReviewPhase =
  | 'running'
  | 'done'
  /** `done`, but something other than the reviewer's own finish ended it (a limit, or a reply without a tool call). */
  | 'stopped_early'
  /** The run's own `error` event. */
  | 'failed'
  /** Events, no terminal event, hook status `error`: the connection was lost. */
  | 'interrupted'
  /** Events, no terminal event, hook status `idle`: stopped by the visitor. */
  | 'cancelled';

/**
 * `unchecked`: no verdict yet, in a run that is still going. `not_verified`: kept without a usable verifier answer, or
 * the run ended before the verifier reached it. `none`: this run has no verification step.
 */
export type Verification = 'verified' | 'not_verified' | 'merged' | 'dropped' | 'unchecked' | 'none';

export interface FindingProof {
  status: SandboxProofStatus;
  repro: RunEventOf<'sandbox_result'> | null;
  fix: RunEventOf<'sandbox_result'> | null;
  /** The test failed on the current code and the run with the fix may still arrive: do not say the fix was not checked. */
  fixPending: boolean;
}

export interface FindingView {
  finding: FindingWithId;
  agentId: string | null;
  agentLabel: string | null;
  verification: Verification;
  /** The finding a duplicate was merged into; null when the reason names no finding of this run. */
  mergedInto: string | null;
  /** The verdict's reason without the "Not verified: " prefix; null without a verdict. */
  reason: string | null;
  proof: FindingProof | null;
}

/**
 * A file the reviewer opened, one entry per path in the order the reads started. It is listed as soon as a read starts,
 * with `reading` set until the first one succeeds, and not at all once every read of it failed. The lines cover every
 * read of the file when those reads join up; both are null when they do not, or are not known.
 */
export interface OpenedFile {
  path: string;
  startLine: number | null;
  endLine: number | null;
  /** Only while the run goes on: nothing of the file has been read yet. */
  reading?: boolean;
}

/** What one reviewer is doing: "Reading" + "projects.js". `target` is short, ready to show in the code font. */
export interface AgentStatus {
  id: string;
  label: string;
  action: string;
  target: string | null;
  findingCount: number;
  finished: boolean;
}

export interface LiveStatus {
  stage: 'starting' | 'reviewing' | 'merging' | 'verifying' | 'proving';
  /** "Verifying 7 findings". */
  label: string;
  /** What comes after this stage, as a sentence, when it is known. */
  next: string | null;
  /** One entry per specialist (roster order), or one called "Reviewer". Empty until the first review step, and for snippets. */
  agents: AgentStatus[];
}

export interface ReviewModel {
  phase: ReviewPhase;
  multiAgent: boolean;
  /** Findings in the result, in `compareFindings` order. */
  kept: FindingView[];
  /** Merged and dropped findings, in the order they were reported. */
  leftOut: FindingView[];
  /** Severity counts of `kept`. */
  counts: Record<Severity, number>;
  tally: { reported: number; merged: number; dropped: number; kept: number };
  openedFiles: OpenedFile[];
  /** Only while running. */
  live: LiveStatus | null;
  /** Null for snippets. */
  timeline: TimelineView | null;
  done: RunEventOf<'done'> | null;
  /** Set for `failed` (the run's error) and `interrupted` (the hook's message). */
  failure: { message: string; code: string | null; retryable: boolean } | null;
  summary: string | null;
  /** As the run gave it. Show `judgedScore`. */
  score: number | null;
  simulated: boolean;
  /** Who wrote the result: known once it is finished, for runs and snippets alike. */
  reviewer: { provider: RunEventOf<'done'>['provider']; model: string } | null;
  /** What the review took, for runs and snippets alike. Null before the end, and when it was not said. */
  usage: TokenUsage | null;
  /** US dollars at list price; null when that is not fully known. */
  costUsd: number | null;
}

export interface BuildReviewModelInput {
  events: readonly RunEvent[];
  status: 'idle' | 'running' | 'done' | 'error';
  error: string | null;
  /**
   * What is already known about the run's provider: `useReviewRun().simulated` or `recording.simulated`. A replay must
   * say "Simulated" from its first event, and a recorded run that failed has no `done` event to say it.
   */
  simulated?: boolean | null;
}

const NO_RESULT_MESSAGE = 'The run ended before it finished, so there is no final result.';

const NEXT_AFTER_REVIEW = 'Next: merge duplicates, verify each finding, run proofs if a sandbox is available.';
const NEXT_AFTER_MERGE = 'Next: verify each finding, run proofs if a sandbox is available.';
const NEXT_AFTER_VERIFY = 'Next: run proofs if a sandbox is available.';

/** The model of an agent run, from the events seen so far and the hook's (or a saved run's) status. */
export function buildReviewModel(input: BuildReviewModelInput): ReviewModel {
  const terminal = input.events.findIndex(({ type }) => type === 'done' || type === 'error');
  const events = terminal === -1 ? input.events : input.events.slice(0, terminal + 1);
  const timeline = buildTimeline(events);
  const { done, error } = timeline;
  const phase = phaseOf(timeline, input.status);
  const running = phase === 'running';

  const hasAgents = timeline.steps.some((step) => step.agent !== undefined);
  const multiAgent = done?.mode === 'multi-agent' || hasAgents || (done === null && timeline.verdicts.size > 0);
  const hasVerification =
    multiAgent || timeline.verdicts.size > 0 || timeline.steps.some((step) => step.kind === 'verify');

  const reportedIds = new Set(timeline.findings.map((finding) => finding.id));
  const kept: FindingView[] = [];
  const leftOut: FindingView[] = [];
  for (const finding of timeline.findings) {
    const agentId = timeline.findingAgents.get(finding.id) ?? null;
    const view = stableView({
      finding,
      agentId,
      agentLabel: agentId === null ? null : specialistLabel(agentId),
      ...verificationOf(finding.id, timeline.verdicts.get(finding.id), { hasVerification, running, reportedIds }),
      proof: proofOf(timeline.proofs.get(finding.id), running ? timeline.steps.at(-1) : undefined),
    });
    (isLeftOut(view) ? leftOut : kept).push(view);
  }
  kept.sort(compareFindings);
  const merged = leftOut.filter((view) => view.verification === 'merged').length;

  return {
    phase,
    multiAgent,
    kept,
    leftOut,
    counts: countSeverities(kept),
    tally: {
      reported: timeline.findings.length,
      merged,
      dropped: leftOut.length - merged,
      kept: kept.length,
    },
    openedFiles: openedFilesOf(events, timeline, running),
    live: running ? liveStatus(timeline, { multiAgent, merged }) : null,
    timeline,
    done,
    failure: failureOf(phase, error, input.error),
    summary: done === null ? null : textOrNull(done.summary),
    score: done?.overallScore ?? null,
    simulated: done?.simulated ?? input.simulated ?? false,
    reviewer: done === null ? null : { provider: done.provider, model: done.model },
    usage: done?.usage ?? null,
    costUsd: done?.costUsd ?? null,
  };
}

/** The score to show: none for a simulated review that found nothing, because patterns that did not match judge no code. */
export function judgedScore({
  score,
  simulated,
  done,
  tally,
}: Pick<ReviewModel, 'score' | 'simulated' | 'done' | 'tally'>): number | null {
  return simulated && (done?.findingCount ?? tally.kept) === 0 ? null : score;
}

/** The model of a finished snippet review (`POST /api/analyze`): no events, no verification, no left-out findings. */
export function modelFromAnalysis(analysis: AnalyzeResponse): ReviewModel {
  const kept = analysis.findings
    .map((finding) =>
      stableView({
        finding,
        agentId: null,
        agentLabel: null,
        verification: 'none',
        mergedInto: null,
        reason: null,
        proof: null,
      }),
    )
    .sort(compareFindings);
  return {
    ...EMPTY_MODEL,
    phase: 'done',
    kept,
    counts: countSeverities(kept),
    tally: { reported: kept.length, merged: 0, dropped: 0, kept: kept.length },
    summary: textOrNull(analysis.summary),
    score: analysis.overallScore,
    simulated: analysis.simulated,
    reviewer: { provider: analysis.provider, model: analysis.model },
    usage: analysis.usage ?? null,
    costUsd: analysis.costUsd ?? null,
  };
}

/** The model while a snippet request is in flight: it has no events, so only the phase is known. */
export function runningSnippetModel(): ReviewModel {
  return {
    ...EMPTY_MODEL,
    phase: 'running',
    live: { stage: 'reviewing', label: 'Reviewing your code', next: null, agents: [] },
  };
}

const EMPTY_MODEL: Omit<ReviewModel, 'phase'> = {
  multiAgent: false,
  kept: [],
  leftOut: [],
  counts: { critical: 0, warning: 0, info: 0 },
  tally: { reported: 0, merged: 0, dropped: 0, kept: 0 },
  openedFiles: [],
  live: null,
  timeline: null,
  done: null,
  failure: null,
  summary: null,
  score: null,
  simulated: false,
  reviewer: null,
  usage: null,
  costUsd: null,
};

/* ---- Order -------------------------------------------------------------------------------------------------------- */

/**
 * List order: severity (critical first), then file, then line. A finding without a file or line comes before those
 * that have one, because it is about the whole review or the whole file. Paths compare by code unit, never by locale,
 * so the server and the browser sort alike; ids settle ties in the order they were given (f2 before f10).
 */
export function compareFindings(a: FindingView, b: FindingView): number {
  return (
    severityRank(a.finding.severity) - severityRank(b.finding.severity) ||
    compareText(a.finding.file ?? '', b.finding.file ?? '') ||
    (a.finding.line ?? 0) - (b.finding.line ?? 0) ||
    a.finding.id.length - b.finding.id.length ||
    compareText(a.finding.id, b.finding.id)
  );
}

function severityRank(severity: string): number {
  const rank = (SEVERITIES as readonly string[]).indexOf(severity);
  return rank === -1 ? SEVERITIES.length : rank;
}

function compareText(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function countSeverities(views: readonly FindingView[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, warning: 0, info: 0 };
  for (const { finding } of views) {
    if (Object.hasOwn(counts, finding.severity)) counts[finding.severity] += 1;
  }
  return counts;
}

/* ---- Phase, verdicts and proofs ----------------------------------------------------------------------------------- */

function phaseOf({ done, error }: TimelineView, status: BuildReviewModelInput['status']): ReviewPhase {
  if (done !== null) return stopReasonNote(done.stopReason) === null ? 'done' : 'stopped_early';
  if (error !== null) return 'failed';
  if (status === 'running') return 'running';
  if (status === 'idle') return 'cancelled';
  // `done` without a terminal event cannot come from the hook; if it does, there is still no result to show.
  return 'interrupted';
}

function failureOf(
  phase: ReviewPhase,
  error: RunEventOf<'error'> | null,
  hookError: string | null,
): ReviewModel['failure'] {
  if (phase === 'failed' && error !== null) {
    return { message: error.message || 'Something went wrong.', code: error.code, retryable: error.retryable };
  }
  if (phase === 'interrupted') return { message: hookError || NO_RESULT_MESSAGE, code: null, retryable: true };
  return null;
}

function verificationOf(
  findingId: string,
  verdict: VerdictEvent | undefined,
  run: { hasVerification: boolean; running: boolean; reportedIds: ReadonlySet<string> },
): Pick<FindingView, 'verification' | 'mergedInto' | 'reason'> {
  if (verdict?.decision === 'dropped') {
    if (verdict.stage !== 'merge') {
      return { verification: 'dropped', mergedInto: null, reason: textOrNull(verdict.reason) };
    }
    // The reason is text: only link to a finding this run reported, and never to the duplicate itself.
    const target = MERGE_TARGET.exec(verdict.reason)?.[1];
    const mergedInto = target !== undefined && target !== findingId && run.reportedIds.has(target) ? target : null;
    return { verification: 'merged', mergedInto, reason: textOrNull(verdict.reason) };
  }
  // A finding the merge step kept has not been through the verifier yet, so only its `verify` verdict counts.
  if (verdict !== undefined && verdict.stage !== 'merge') {
    return verdict.reason.startsWith(NOT_VERIFIED_PREFIX)
      ? {
          verification: 'not_verified',
          mergedInto: null,
          reason: textOrNull(verdict.reason.slice(NOT_VERIFIED_PREFIX.length)),
        }
      : { verification: 'verified', mergedInto: null, reason: textOrNull(verdict.reason) };
  }
  if (!run.hasVerification) return { verification: 'none', mergedInto: null, reason: null };
  return { verification: run.running ? 'unchecked' : 'not_verified', mergedInto: null, reason: null };
}

/** `currentStep` is the run's latest step while it is running. */
function proofOf(proof: ProofView | undefined, currentStep: StepView | undefined): FindingProof | null {
  if (proof === undefined) return null;
  const status = sandboxProofStatus(proof.repro, proof.fix);
  const inCurrentStep = currentStep?.items.some((item) => item.type === 'proof' && item.proof === proof) ?? false;
  return {
    status,
    repro: proof.repro,
    fix: proof.fix,
    fixPending: inCurrentStep && proof.fix === null && status === 'reproduced',
  };
}

function isLeftOut(view: FindingView): boolean {
  return view.verification === 'merged' || view.verification === 'dropped';
}

function textOrNull(text: string): string | null {
  return text.trim() === '' ? null : text;
}

/**
 * Hands out the previous object while nothing about a finding changed, so memoised rows skip the events that do not
 * concern them. Keyed by the finding object, which the event list keeps from one event to the next.
 */
const previousViews = new WeakMap<FindingWithId, FindingView>();

function stableView(next: FindingView): FindingView {
  const previous = previousViews.get(next.finding);
  if (previous !== undefined && sameView(previous, next)) return previous;
  previousViews.set(next.finding, next);
  return next;
}

function sameView(a: FindingView, b: FindingView): boolean {
  return (
    a.agentId === b.agentId &&
    a.verification === b.verification &&
    a.mergedInto === b.mergedInto &&
    a.reason === b.reason &&
    a.proof?.repro === b.proof?.repro &&
    a.proof?.fix === b.proof?.fix &&
    a.proof?.fixPending === b.proof?.fixPending
  );
}

/* ---- Files the reviewer opened ------------------------------------------------------------------------------------ */

/** `Read <path> lines 1-80 of 120`, `Read <path> line 1 of 1 (cut, output limit)`: the summary core writes. */
const READ_SUMMARY = /^Read (.+) lines? (\d{1,9})(?:-(\d{1,9}))? of \d+(?: \([^()]*\))?$/;

function openedFilesOf(events: readonly RunEvent[], timeline: TimelineView, running: boolean): OpenedFile[] {
  const calls = new Map<RunEvent, CallView>();
  const reading = new Set<string | null>();
  for (const step of timeline.steps) {
    for (const item of step.items) {
      if (item.type !== 'call') continue;
      if (item.result !== null) calls.set(item.result, item);
      else if (running && item.name === 'read_file') reading.add(inputPath(item.input));
    }
  }

  // Null: named by a call, but not read (yet). Its place in the list is where the first read of it started.
  const files = new Map<string, OpenedFile | null>();
  for (const event of events) {
    if (event.type === 'tool_call' && event.name === 'read_file') {
      const path = inputPath(event.input);
      if (path !== null && !files.has(path)) files.set(path, null);
      continue;
    }
    if (event.type !== 'tool_result' || event.name !== 'read_file' || !event.ok) continue;
    const read = readTarget(event.summary, calls.get(event)?.input);
    if (read === null) continue;
    const known = files.get(read.path) ?? null;
    files.set(read.path, known === null ? read : joinReads(known, read));
  }
  return [...files].flatMap(([path, file]) => {
    if (file !== null) return [file];
    return reading.has(path) ? [{ path, startLine: null, endLine: null, reading: true }] : [];
  });
}

/** The path and lines of one read: from the result's summary (normalised path, lines really shown), else the input. */
function readTarget(summary: string, input: unknown): OpenedFile | null {
  const match = READ_SUMMARY.exec(summary);
  if (match) {
    const startLine = Number(match[2]);
    return { path: match[1], startLine, endLine: match[3] === undefined ? startLine : Number(match[3]) };
  }
  const path = inputPath(input);
  return path === null ? null : { path, startLine: null, endLine: null };
}

/** The path a `read_file` call asks for, without a leading `./`. */
function inputPath(input: unknown): string | null {
  const path = isRecord(input) ? asString(input.path) : null;
  return path ? path.replace(/^(?:\.\/)+/, '') : null;
}

/** One range for two reads of a file, when it would not claim lines nobody read; otherwise no range. */
function joinReads(a: OpenedFile, b: OpenedFile): OpenedFile {
  const unknown = { path: a.path, startLine: null, endLine: null };
  if (a.startLine === null || a.endLine === null || b.startLine === null || b.endLine === null) return unknown;
  if (b.startLine > a.endLine + 1 || a.startLine > b.endLine + 1) return unknown;
  return {
    path: a.path,
    startLine: Math.min(a.startLine, b.startLine),
    endLine: Math.max(a.endLine, b.endLine),
  };
}

/* ---- Live status -------------------------------------------------------------------------------------------------- */

const SINGLE_REVIEWER = { id: 'reviewer', label: 'Reviewer' } as const;

function liveStatus(timeline: TimelineView, run: { multiAgent: boolean; merged: number }): LiveStatus {
  const { stage, step } = currentStage(timeline.steps);
  const agents = stage === 'starting' ? [] : agentStatuses(timeline, stage !== 'reviewing');
  switch (stage) {
    case 'starting':
      return { stage, label: 'Starting', next: null, agents };
    case 'reviewing':
      return { stage, label: 'Reviewing', next: run.multiAgent ? NEXT_AFTER_REVIEW : null, agents };
    case 'merging':
      return { stage, label: 'Merging duplicates', next: NEXT_AFTER_MERGE, agents };
    case 'verifying': {
      const count = timeline.findings.length - run.merged;
      return {
        stage,
        label: count > 0 ? `Verifying ${pluralise(count, 'finding')}` : 'Verifying findings',
        next: NEXT_AFTER_VERIFY,
        agents,
      };
    }
    case 'proving': {
      const id = step === null ? null : provedFinding(step, timeline);
      return { stage, label: id === null ? 'Running a proof' : `Running the proof for ${id}`, next: null, agents };
    }
  }
}

/** The stage of the latest step that says one. Steps of a kind this build does not know leave the stage as it was. */
function currentStage(steps: readonly StepView[]): { stage: LiveStatus['stage']; step: StepView | null } {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step.agent !== undefined || step.kind === 'review') return { stage: 'reviewing', step };
    if (step.kind === 'verify') return { stage: 'verifying', step };
    if (step.kind === 'sandbox') return { stage: 'proving', step };
    if (step.kind === 'other' && (step.stepId === 'merge' || step.label.startsWith('Merging'))) {
      return { stage: 'merging', step };
    }
  }
  return { stage: 'starting', step: null };
}

/** The finding a sandbox step is about (`sandbox-f2`, or its results), when the run reported it. */
function provedFinding(step: StepView, timeline: TimelineView): string | null {
  const named = step.stepId.startsWith('sandbox-') ? step.stepId.slice('sandbox-'.length) : null;
  const shown = step.items.findLast((item) => item.type === 'proof');
  const id = named ?? (shown?.type === 'proof' ? shown.proof.findingId : null);
  return timeline.findings.some((finding) => finding.id === id) ? id : null;
}

function agentStatuses(timeline: TimelineView, reviewOver: boolean): AgentStatus[] {
  const lanes = timeline.entries.flatMap((entry) => (entry.type === 'lanes' ? entry.lanes : []));
  if (lanes.length === 0) {
    const steps = timeline.steps.filter((step) => step.agent === undefined && step.kind === 'review');
    const lane = { agent: SINGLE_REVIEWER.id, label: SINGLE_REVIEWER.label, steps, findingCount: 0 };
    const finished = reviewOver || laneFinished(lane);
    return [
      { ...SINGLE_REVIEWER, ...actionOf(steps, finished), findingCount: timeline.findings.length, finished },
    ];
  }
  return [...lanes]
    .sort((a, b) => rosterRank(a.agent) - rosterRank(b.agent))
    .map((lane) => {
      // A reviewer stopped by a limit never calls `finish`; once the next stage starts, all of them are finished.
      const finished = reviewOver || laneFinished(lane);
      return {
        id: lane.agent,
        label: lane.label,
        ...actionOf(lane.steps, finished),
        findingCount: lane.findingCount,
        finished,
      };
    });
}

/** Roster order, then (the sort is stable) the order unknown agents started in. */
function rosterRank(agent: string): number {
  const rank = (SPECIALIST_IDS as readonly string[]).indexOf(agent);
  return rank === -1 ? SPECIALIST_IDS.length : rank;
}

/** The latest tool call in words. It stays until the next one, because the model is thinking about its answer. */
function actionOf(steps: readonly StepView[], finished: boolean): Pick<AgentStatus, 'action' | 'target'> {
  if (finished) return { action: 'Finished', target: null };
  const call = steps
    .flatMap((step) => step.items)
    .findLast((item): item is CallView => item.type === 'call');
  if (call === undefined) return { action: 'Starting', target: null };
  const input = isRecord(call.input) ? call.input : {};
  switch (call.name) {
    case 'get_pr_diff':
      return { action: 'Reading the diff', target: null };
    case 'list_files':
      return { action: 'Listing files', target: null };
    case 'read_file': {
      const path = asString(input.path);
      return { action: path ? 'Reading' : 'Reading a file', target: path ? fileName(path) : null };
    }
    case 'search_code': {
      const query = asString(input.query)?.trim();
      return { action: query ? 'Searching' : 'Searching the code', target: query || null };
    }
    case 'report_finding':
      return { action: 'Reporting a finding', target: null };
    case 'finish':
      return { action: 'Finishing', target: null };
    default:
      return { action: 'Running', target: call.name };
  }
}

/* ---- Filters ------------------------------------------------------------------------------------------------------ */

export type StatusFilter = SandboxProofStatus | Exclude<Verification, 'none'>;

/** An empty set means "no filter" for that control. Values inside one control are alternatives. */
export interface FindingFilters {
  severity: ReadonlySet<Severity>;
  category: ReadonlySet<string>;
  /** Paths; `NO_FILE` stands for findings that name no file. */
  file: ReadonlySet<string>;
  status: ReadonlySet<StatusFilter>;
  /** What the owner of the review made of a finding. It counts only where the statuses are given. */
  handled: ReadonlySet<FindingStatus>;
}

/** The status a finding has in the account of the review's owner. */
export type StatusOf = (findingId: string) => FindingStatus;

export const NO_FILTERS: FindingFilters = Object.freeze({
  severity: new Set<Severity>(),
  category: new Set<string>(),
  file: new Set<string>(),
  status: new Set<StatusFilter>(),
  handled: new Set<FindingStatus>(),
});

/** The file-filter value of findings without a file. */
export const NO_FILE = '';

export type FilterOption = { value: string; label: string; count: number };

/** `status: []`, `file: []` and `handled: []` mean there is nothing to choose: hide that menu. */
export interface FilterOptions {
  severity: FilterOption[];
  category: FilterOption[];
  file: FilterOption[];
  status: FilterOption[];
  handled: FilterOption[];
}

/** The word for each status, in menu order. */
export const STATUS_LABELS: Readonly<Record<StatusFilter, string>> = {
  proven: 'Proven',
  reproduced: 'Reproduced',
  fix_failed: 'Fix failed',
  not_reproduced: 'Not reproduced',
  inconclusive: 'Inconclusive',
  verified: 'Verified',
  not_verified: 'Not verified',
  unchecked: 'Not checked yet',
  merged: 'Merged',
  dropped: 'Dropped by verifier',
};

/** The word for each status an owner can give, in menu order. */
export const HANDLED_LABELS: Readonly<Record<FindingStatus, string>> = {
  open: 'Open',
  resolved: 'Resolved',
  dismissed: 'Dismissed',
};

const STATUS_ORDER: readonly StatusFilter[] = [
  ...SANDBOX_PROOF_STATUSES,
  'verified',
  'not_verified',
  'unchecked',
  'merged',
  'dropped',
];

/** The verdict of a finding in words: "Verified", "Merged into f2"; null when the run has no verification step. */
export function verificationLabel(view: Pick<FindingView, 'verification' | 'mergedInto'>): string | null {
  if (view.verification === 'none') return null;
  if (view.verification === 'merged') {
    return view.mergedInto === null ? 'Merged as a duplicate' : `Merged into ${view.mergedInto}`;
  }
  return STATUS_LABELS[view.verification];
}

/**
 * Rows to show: kept, plus merged or dropped ones only when `status` names them. In `compareFindings` order. Without
 * `statusOf` there is no account, and `handled` narrows nothing.
 */
export function filterFindings(model: ReviewModel, filters: FindingFilters, statusOf?: StatusOf): FindingView[] {
  const { handled } = filters;
  const byOwner = statusOf !== undefined && handled.size > 0;
  const kept = model.kept.filter(
    (view) =>
      matches(view, filters) &&
      matchesStatus(view, filters.status) &&
      (!byOwner || handled.has(statusOf(view.finding.id))),
  );
  // Only a finding that was kept can be handled.
  if (byOwner) return kept;
  const leftOut = model.leftOut.filter((view) => matches(view, filters) && matchesStatus(view, filters.status));
  return leftOut.length === 0 ? kept : [...kept, ...leftOut].sort(compareFindings);
}

/**
 * Option counts per control, each ignoring its own filter. Severity and category list every value, zeros included;
 * file and status list the values that occur, plus any that is still selected, so it can always be cleared.
 */
export function filterOptions(model: ReviewModel, filters: FindingFilters, statusOf?: StatusOf): FilterOptions {
  const shown = (change: Partial<FindingFilters>) => filterFindings(model, { ...filters, ...change }, statusOf);
  const all = [...model.kept, ...model.leftOut];

  const bySeverity = shown({ severity: NO_FILTERS.severity });
  const severity = SEVERITIES.map((value) => ({
    value,
    label: SEVERITY_LABELS[value],
    count: countWhere(bySeverity, (view) => view.finding.severity === value),
  }));

  const byCategory = shown({ category: NO_FILTERS.category });
  const categories = new Set<string>([...CATEGORIES, ...all.map((view) => view.finding.category)]);
  const category = [...categories].map((value) => ({
    value,
    label: categoryLabel(value),
    count: countWhere(byCategory, (view) => view.finding.category === value),
  }));

  const byFile = shown({ file: NO_FILTERS.file });
  const listed = filterFindings(model, { ...NO_FILTERS, status: leftOutOnly(filters.status) });
  const files = new Set<string>([...[...model.kept, ...listed].map(fileOf), ...filters.file]);
  const hasPaths = [...files].some((path) => path !== NO_FILE);
  const file = hasPaths
    ? [...files].sort(compareText).map((value) => ({
        value,
        label: value === NO_FILE ? 'No file' : value,
        count: countWhere(byFile, (view) => fileOf(view) === value),
      }))
    : [];

  const occurs = (value: StatusFilter) =>
    filters.status.has(value) || all.some((view) => matchesStatus(view, new Set([value])));
  const values = STATUS_ORDER.filter(occurs);
  // "Not checked yet" alone is no choice: the run has no verdicts or proofs so far.
  const status = values.every((value) => value === 'unchecked')
    ? []
    : values.map((value) => ({
        value,
        label: STATUS_LABELS[value],
        count: shown({ status: new Set([value]) }).length,
      }));

  const handled =
    statusOf === undefined
      ? []
      : (Object.keys(HANDLED_LABELS) as FindingStatus[]).map((value) => ({
          value,
          label: HANDLED_LABELS[value],
          count: shown({ handled: new Set([value]) }).length,
        }));

  return { severity, category, file, status, handled };
}

function matches(view: FindingView, { severity, category, file }: FindingFilters): boolean {
  return (
    (severity.size === 0 || severity.has(view.finding.severity)) &&
    (category.size === 0 || category.has(view.finding.category)) &&
    (file.size === 0 || file.has(fileOf(view)))
  );
}

function matchesStatus(view: FindingView, status: ReadonlySet<StatusFilter>): boolean {
  const verdict = view.verification !== 'none' && status.has(view.verification);
  // A finding that left the result shows up only under its own verdict, whatever its proof said.
  if (isLeftOut(view)) return verdict;
  return status.size === 0 || verdict || (view.proof !== null && status.has(view.proof.status));
}

function leftOutOnly(status: ReadonlySet<StatusFilter>): ReadonlySet<StatusFilter> {
  return new Set([...status].filter((value) => value === 'merged' || value === 'dropped'));
}

function fileOf(view: FindingView): string {
  return view.finding.file ?? NO_FILE;
}

function countWhere(views: readonly FindingView[], predicate: (view: FindingView) => boolean): number {
  return views.reduce((count, view) => (predicate(view) ? count + 1 : count), 0);
}
