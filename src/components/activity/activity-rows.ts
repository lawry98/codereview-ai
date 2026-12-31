/**
 * Turns a run's `TimelineView` into the rows the Activity view shows. Pure, no React.
 *
 * The trace reads like the code listing beside it: one row per tool call with the step number in the gutter, and long
 * runs of uneventful calls (reads, searches) folded in the middle, as unchanged lines are. Findings, failed calls,
 * verdicts and proofs are never folded. The folding is the same while a run is going and after it, a run of uneventful
 * calls takes four rows at most, and a list only grows at its end: a new event moves little and shuffles nothing.
 *
 * Events are untrusted: every string here is shown as plain text, and shapes this build does not know become generic
 * rows.
 */
import type { FindingWithId } from '@/core/review/schema';
import { sandboxProofStatus, type SandboxProofStatus } from '@/core/sandbox/types';
import { capitalise, pluralise } from '@/lib/format';
import { STATUS_LABELS } from '@/lib/review-model';
import {
  asString,
  describeToolInput,
  isRecord,
  laneFinished,
  MERGE_TARGET,
  NOT_VERIFIED_PREFIX,
  verdictLabel,
  type LaneView,
  type StepItem,
  type StepView,
  type TimelineView,
  type ToolResultEvent,
  type SandboxResultEvent,
  type VerdictEvent,
} from '@/lib/run-timeline';

/* ---- Rows --------------------------------------------------------------------------------------------------------- */

interface RowBase {
  /** Stable while the run goes on: a step's items are only ever added at the end. */
  id: string;
  /** The step's number, on the first row of a "Step N" step only. */
  step: string | null;
}

export interface CallRow extends RowBase {
  type: 'call';
  name: string;
  input: unknown;
  result: ToolResultEvent | null;
  /** The finding a `report_finding` call recorded. */
  finding: FindingWithId | null;
  verdict: VerdictEvent | null;
  /** The call waits for its result in a run that is still going. */
  pending: boolean;
}

/** A finding whose call is not known, or a further one of the same call. */
export interface FindingRow extends RowBase {
  type: 'finding';
  finding: FindingWithId;
  verdict: VerdictEvent | null;
}

export interface VerdictRow extends RowBase {
  type: 'verdict';
  event: VerdictEvent;
  /** The judged finding; null when the run never reported it. */
  finding: FindingWithId | null;
  /** The finding a duplicate was merged into, when this run reported it: only then is there something to link to. */
  mergedInto: string | null;
}

export interface ProofRow extends RowBase {
  type: 'proof';
  findingId: string;
  finding: FindingWithId | null;
  repro: SandboxResultEvent | null;
  fix: SandboxResultEvent | null;
}

/** A step that shows nothing else: its label, or what the reviewer is doing until its first call arrives. */
export interface TextRow extends RowBase {
  type: 'text';
  text: string;
  working: boolean;
}

export type TraceRow = CallRow | FindingRow | VerdictRow | ProofRow | TextRow;

/** Uneventful calls in the middle of a run of them. */
export interface FoldRow {
  type: 'fold';
  /** From the first hidden call, so an opened fold stays open while more calls join it. */
  id: string;
  rows: TraceRow[];
  /** "9 reads, 3 searches". */
  summary: string;
}

export type SectionRow = TraceRow | FoldRow;

/* ---- Sections ----------------------------------------------------------------------------------------------------- */

/** One mark of a specialist's strip: a plain tick for a call, or what made the call stand out. */
export type StripMark = { step: number; kind: 'call' | 'failed' | 'pending' | FindingWithId['severity'] };

export interface LaneSection {
  agent: string;
  label: string;
  rows: TraceRow[];
  strip: StripMark[];
  calls: number;
  failed: number;
  findings: number;
  /** `ended`: the reviewer was stopped, by a limit or with the run, before it called `finish`. */
  state: 'working' | 'finished' | 'ended';
}

export type ActivitySection =
  | { type: 'steps'; key: string; rows: TraceRow[]; working: boolean }
  | { type: 'lanes'; key: string; lanes: LaneSection[] }
  | { type: 'phase'; key: string; title: string; rows: TraceRow[]; summary: string | null; working: boolean };

const STEP_LABEL = /^Step (\d{1,6})$/;
const PROOF_STEP = /^sandbox-(.+)$/;

export const PROOFS_TITLE = 'Sandbox proofs';

/** The sections of a run in the order they started. */
export function activitySections(timeline: TimelineView, running: boolean): ActivitySection[] {
  const context = { timeline, running, findings: new Map(timeline.findings.map((finding) => [finding.id, finding])) };
  const lastStep = timeline.steps.at(-1);
  const sections: ActivitySection[] = [];

  for (const entry of timeline.entries) {
    if (entry.type === 'lanes') {
      const reviewing = running && lastStep?.agent !== undefined;
      sections.push({ type: 'lanes', key: 'lanes', lanes: entry.lanes.map((lane) => laneSection(lane, reviewing, context)) });
      continue;
    }
    const { step } = entry;
    const working = running && step === lastStep;
    // Only a step that something followed was finished: the run may have failed or been stopped in its last one.
    const over = step !== lastStep || timeline.done !== null;
    const rows = stepRows(step, working, context, over);
    const previous = sections.at(-1);
    if (step.kind === 'sandbox') {
      // One step per proof, each with one row: they share a heading.
      if (previous?.type === 'phase' && previous.key.startsWith('proofs:')) {
        previous.rows.push(...rows);
        previous.working = working;
        previous.summary = proofSummary(previous.rows);
      } else {
        sections.push({
          type: 'phase',
          key: `proofs:${step.stepId}`,
          title: PROOFS_TITLE,
          rows,
          summary: proofSummary(rows),
          working,
        });
      }
    } else if (step.kind === 'verify' || step.kind === 'other' || step.items.some(isJudgement)) {
      sections.push({
        type: 'phase',
        key: step.stepId,
        title: over ? finishedLabel(step) : step.label,
        // The heading already names the step.
        rows: rows.filter((row) => row.type !== 'text'),
        summary: verdictSummary(rows) ?? proofSummary(rows) ?? (over && isMerge(step) ? 'None found' : null),
        working,
      });
    } else if (previous?.type === 'steps') {
      previous.rows.push(...rows);
      previous.working = working;
    } else {
      sections.push({ type: 'steps', key: step.stepId, rows, working });
    }
  }
  return sections;
}

interface Context {
  timeline: TimelineView;
  running: boolean;
  findings: ReadonlyMap<string, FindingWithId>;
}

const isMerge = (step: StepView) => step.label.startsWith('Merging ');

/**
 * The label of a step that is over. Core writes it when the step starts, so it says "Fetching" for ever. A check is
 * called a check: "Verified 7 findings" beside "4 verified, 2 dropped" would claim two different things.
 */
function finishedLabel(step: StepView): string {
  if (isMerge(step)) return 'Checked for duplicates';
  return step.label.replace(/^Fetching /, 'Fetched ').replace(/^Verifying /, 'Checked ');
}

function isJudgement(item: StepItem): boolean {
  return item.type === 'verdict' || item.type === 'proof';
}

function laneSection(lane: LaneView, reviewing: boolean, context: Context): LaneSection {
  const finished = laneFinished(lane);
  const working = reviewing && !finished;
  const rows = lane.steps.flatMap((step, index) =>
    stepRows(step, working && index === lane.steps.length - 1, context),
  );
  const strip = lane.steps.flatMap((step, index) => stripMarks(step, index, context.running));
  return {
    agent: lane.agent,
    label: lane.label,
    rows,
    strip,
    calls: lane.steps.reduce((count, step) => count + step.items.filter((item) => item.type === 'call').length, 0),
    failed: strip.filter((mark) => mark.kind === 'failed').length,
    findings: lane.findingCount,
    state: finished ? 'finished' : working ? 'working' : 'ended',
  };
}

function stripMarks(step: StepView, index: number, running: boolean): StripMark[] {
  return step.items.flatMap((item): StripMark[] => {
    if (item.type === 'finding') return [{ step: index, kind: item.finding.severity }];
    if (item.type !== 'call') return [];
    if (item.findings.length > 0) return item.findings.map((finding) => ({ step: index, kind: finding.severity }));
    if (item.result === null) return [{ step: index, kind: running ? 'pending' : 'call' }];
    return [{ step: index, kind: item.result.ok ? 'call' : 'failed' }];
  });
}

/** The rows of one step. `working`: it is the step its reviewer is in right now. `over`: it came to its end. */
function stepRows(
  step: StepView,
  working: boolean,
  { timeline, running, findings }: Context,
  over = !working,
): TraceRow[] {
  const number = STEP_LABEL.exec(step.label)?.[1] ?? null;
  const rows: TraceRow[] = [];
  const add = (row: TraceRow) => rows.push(row);
  const base = (suffix: string | number): RowBase => ({
    id: `${step.stepId}#${suffix}`,
    step: rows.length === 0 ? number : null,
  });
  const verdictOf = (finding: FindingWithId) => timeline.verdicts.get(finding.id) ?? null;

  // A label that says more than "Step 4" ("Fetching acme/shop#7") is a row of its own.
  if (number === null && step.kind !== 'sandbox') {
    add({ ...base('label'), type: 'text', text: over ? finishedLabel(step) : step.label, working: false });
  }

  step.items.forEach((item, index) => {
    switch (item.type) {
      case 'call': {
        const [finding = null, ...more] = item.findings;
        add({
          ...base(index),
          type: 'call',
          name: item.name,
          input: item.input,
          result: item.result,
          finding,
          verdict: finding && verdictOf(finding),
          pending: running && item.result === null,
        });
        more.forEach((extra) => add({ ...base(`${index}.${extra.id}`), type: 'finding', finding: extra, verdict: verdictOf(extra) }));
        break;
      }
      case 'finding':
        add({ ...base(index), type: 'finding', finding: item.finding, verdict: verdictOf(item.finding) });
        break;
      case 'verdict': {
        const { event } = item;
        const target = event.stage === 'merge' ? MERGE_TARGET.exec(event.reason)?.[1] : undefined;
        add({
          ...base(index),
          type: 'verdict',
          event,
          finding: findings.get(event.findingId) ?? null,
          mergedInto: target !== undefined && target !== event.findingId && findings.has(target) ? target : null,
        });
        break;
      }
      case 'proof': {
        const { findingId, repro, fix } = item.proof;
        add({ ...base(index), type: 'proof', findingId, finding: findings.get(findingId) ?? null, repro, fix });
        break;
      }
    }
  });

  if (rows.length === 0) {
    // The first call takes this row's place, so the list does not jump when it arrives.
    const proved = PROOF_STEP.exec(step.stepId)?.[1];
    const text =
      step.kind === 'sandbox'
        ? working && proved !== undefined
          ? `Running the test for ${proved}`
          : step.label
        : working
          ? 'Waiting for the model'
          : 'No tool calls in this step';
    add({ ...base('empty'), type: 'text', text, working });
  } else if (working && rows.length === 1 && rows[0].type === 'text') {
    rows[0] = { ...rows[0], working: true };
  }
  return rows;
}

function verdictSummary(rows: readonly TraceRow[]): string | null {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.type !== 'verdict') continue;
    const { tone } = verdictLabel(row.event);
    counts.set(tone, (counts.get(tone) ?? 0) + 1);
  }
  return joinCounts([
    [counts.get('verified'), 'verified'],
    [counts.get('unverified'), 'not verified'],
    [counts.get('merged'), 'merged'],
    [counts.get('dropped'), 'dropped'],
  ]);
}

function proofSummary(rows: readonly TraceRow[]): string | null {
  const counts = new Map<SandboxProofStatus, number>();
  for (const row of rows) {
    if (row.type !== 'proof') continue;
    const status = sandboxProofStatus(row.repro, row.fix);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return joinCounts([...counts].map(([status, count]) => [count, STATUS_LABELS[status].toLowerCase()]));
}

function joinCounts(parts: readonly (readonly [number | undefined, string])[]): string | null {
  const shown = parts.flatMap(([count, word]) => (count ? [`${count} ${word}`] : []));
  return shown.length === 0 ? null : shown.join(', ');
}

/* ---- Folding ------------------------------------------------------------------------------------------------------ */

/** Uneventful calls kept in view before and after a fold: where the reviewer started, and what it did last. */
const FOLD_HEAD = 1;
const FOLD_TAIL = 2;
/** With two hidden rows a fold is one row shorter than the calls, just as the next one joins: the list never shrinks. */
const FOLD_MIN = 2;
/** Rows a run of uneventful calls takes at most. */
export const MAX_QUIET_ROWS = FOLD_HEAD + 1 + FOLD_TAIL;

function isQuiet(row: TraceRow): boolean {
  if (row.type === 'text') return row.working;
  return (
    row.type === 'call' &&
    row.finding === null &&
    row.name !== 'report_finding' &&
    row.name !== 'finish' &&
    row.result?.ok !== false
  );
}

/** Folds the middle of every long run of uneventful calls. */
export function foldRows(rows: readonly TraceRow[]): SectionRow[] {
  const out: SectionRow[] = [];
  let quiet: TraceRow[] = [];
  const flush = () => {
    if (quiet.length >= FOLD_HEAD + FOLD_MIN + FOLD_TAIL) {
      const hidden = quiet.slice(FOLD_HEAD, -FOLD_TAIL);
      out.push(
        ...quiet.slice(0, FOLD_HEAD),
        { type: 'fold', id: `fold:${hidden[0].id}`, rows: hidden, summary: foldSummary(hidden) },
        ...quiet.slice(-FOLD_TAIL),
      );
    } else {
      out.push(...quiet);
    }
    quiet = [];
  };
  for (const row of rows) {
    if (isQuiet(row)) quiet.push(row);
    else {
      flush();
      out.push(row);
    }
  }
  flush();
  return out;
}

function foldSummary(rows: readonly TraceRow[]): string {
  const counts = { read_file: 0, search_code: 0, list_files: 0, other: 0 };
  for (const row of rows) {
    const name = row.type === 'call' ? row.name : 'other';
    counts[name in counts ? (name as keyof typeof counts) : 'other'] += 1;
  }
  const parts = [
    counts.read_file > 0 && pluralise(counts.read_file, 'read'),
    counts.search_code > 0 && pluralise(counts.search_code, 'search', 'searches'),
    counts.list_files > 0 && pluralise(counts.list_files, 'file list'),
    counts.other > 0 && `${counts.other} other`,
  ];
  return parts.filter(Boolean).join(', ');
}

/** Tool calls of the whole run, and how many of them failed. */
export function countCalls(sections: readonly ActivitySection[]): { calls: number; failed: number } {
  let calls = 0;
  let failed = 0;
  const count = (rows: readonly TraceRow[]) => {
    for (const row of rows) {
      if (row.type !== 'call') continue;
      calls += 1;
      if (row.result?.ok === false) failed += 1;
    }
  };
  for (const section of sections) {
    if (section.type === 'lanes') section.lanes.forEach((lane) => count(lane.rows));
    else count(section.rows);
  }
  return { calls, failed };
}

/* ---- Words -------------------------------------------------------------------------------------------------------- */

/** What a call did, as "Read" + "src/db.js": `target` is code, `rest` the words after it. */
export interface CallText {
  action: string;
  target: string | null;
  /** The target is a path: cut it in its folders, never in the file name. */
  isPath: boolean;
  rest: string | null;
}

const MAX_TARGET_CHARS = 160;

/** The call in words; in the present tense while it waits for its result (`pending`). */
export function callText(name: string, input: unknown, result: ToolResultEvent | null, pending: boolean): CallText {
  const record = isRecord(input) ? input : {};
  const path = asString(record.path);
  const say = (done: string, doing: string, target: string | null = null, rest: string | null = null): CallText => ({
    action: pending ? doing : done,
    target: target === null ? null : clip(target),
    isPath: name === 'read_file' || name === 'list_files' || name === 'report_finding',
    rest: rest === null ? null : clip(rest),
  });
  switch (name) {
    case 'get_pr_diff':
      return say('Read the diff', 'Reading the diff');
    case 'list_files':
      return path ? say('Listed files in', 'Listing files in', path) : say('Listed the files', 'Listing the files');
    case 'read_file': {
      if (path === null) break;
      // A result says which lines came back. Until there is one, name the lines that were asked for.
      return say('Read', 'Reading', result?.ok ? path : describeToolInput(name, input));
    }
    case 'search_code': {
      const query = asString(record.query);
      if (query === null) break;
      return say('Searched for', 'Searching for', query, path ? `in ${path}` : null);
    }
    case 'report_finding':
      return say('Reported a finding', 'Reporting a finding', describeToolInput(name, input) || null);
    case 'finish':
      return say('Finished the review', 'Finishing the review');
  }
  // An unknown tool, or an input that does not fit its tool: the tool's own name, and the input as it is.
  return { action: pending ? 'Calling' : 'Called', target: name, isPath: false, rest: clip(describeToolInput(name, input)) || null };
}

/** The result without the words the row already says ("Read src/db.js lines 1-80 of 120" -> "Lines 1-80 of 120"). */
export function resultText(name: string, input: unknown, result: ToolResultEvent): string {
  const { ok, summary } = result;
  if (summary === '') return ok ? 'Done' : 'Failed';
  const path = isRecord(input) ? asString(input.path) : null;
  if (ok && name === 'read_file' && path !== null) {
    const prefix = `Read ${path} `;
    if (summary.startsWith(prefix) && summary.length > prefix.length) {
      return capitalise(summary.slice(prefix.length).replace(/^\((.+)\)$/, '$1'));
    }
  }
  if (ok && name === 'finish') return capitalise(summary.replace(/^Finished with /, ''));
  return summary;
}

/** A verdict's reason as a sentence, without the words its label already says. */
export function verdictReason(event: VerdictEvent): string {
  const { reason } = event;
  return capitalise(reason.startsWith(NOT_VERIFIED_PREFIX) ? reason.slice(NOT_VERIFIED_PREFIX.length) : reason);
}

/** What one test run of a proof gave, from its exit code and never from `passed`, as `sandboxProofStatus` reads it. */
export function runOutcomeText(run: SandboxResultEvent): string {
  if (run.error !== undefined && run.error !== null) return 'the sandbox failed';
  if (run.timedOut === true) return 'the test timed out';
  if (run.exitCode === null) return 'the test was killed';
  return run.exitCode === 0 ? 'the test passed' : 'the test failed';
}

function clip(text: string): string {
  return text.length > MAX_TARGET_CHARS ? `${text.slice(0, MAX_TARGET_CHARS - 1)}…` : text;
}
