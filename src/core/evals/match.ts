/**
 * The one implementation of the eval matching rule and of the metric arithmetic (ARCHITECTURE.md "Evals (P3)",
 * DECISIONS P3-plan-03/04). The rule's constants live in `rules.ts`, which the builder and the `/evals` methodology
 * read too.
 *
 * `scoreCase` pairs a review's findings with a case's planted bugs: a finding may match a bug when it is on the same
 * (normalised) file, its lines `[line, max(line, endLine ?? line)]` overlap the bug's lines widened by
 * `LINE_TOLERANCE`, and the categories are compatible. Pairs are one-to-one (maximum bipartite matching); unmatched
 * bugs are false negatives; an unmatched finding is neutral inside an answer-key `neutral` zone (widened the same way,
 * listed category), otherwise a false positive. Severity is never part of matching.
 *
 * `aggregateResults` turns case results into the suite numbers of an `EvalResults` file (micro-averaged over the cases
 * that ran; skipped cases are excluded; undefined ratios are null), rounded so they satisfy `EvalResultsSchema`.
 * `scoreVerification` scores a multi-agent case's merged set (before the verifier) with the same rule, and
 * `aggregateResults` sums it into the multi-agent `verification` totals (DECISIONS P4-plan-15).
 *
 * Pure and SDK-free (no I/O, no clock), so the runner, tests and pages may all use it.
 */
import { PLANTED_BUG_ID_PATTERN, type NeutralZone, type PlantedBug } from "../demo/schema";
import { RUN_STOP_REASONS, type RunStopReason } from "../events";
import { FINDING_CATEGORIES, SEVERITIES, type FindingWithId } from "../review/schema";
import { normaliseSourcePath } from "../source/paths";
import { categoriesCompatible, expandRange, LINE_TOLERANCE, rangesOverlap, type LineRange } from "./rules";
import {
  MAX_EVAL_ISSUE_CHARS,
  type EvalCaseResult,
  type EvalCaseVerification,
  type EvalExpectedBug,
  type EvalFinding,
  type EvalGroupRecall,
  type EvalMode,
  type EvalResults,
  type EvalTotals,
  type EvalVerificationTotals,
} from "./schema";

/** What scoring reads from a finding (a `FindingWithId`, or an `EvalFinding` when re-scoring a stored result). */
export type ScoredFinding = Pick<FindingWithId, "id" | "file" | "line" | "endLine" | "category">;

/** What scoring reads from a planted bug (an answer-key `PlantedBug`). */
export type ScoredBug = Pick<PlantedBug, "id" | "file" | "startLine" | "endLine" | "category">;

/** What scoring reads from a neutral zone (an answer-key `NeutralZone`). */
export type ScoredZone = Pick<NeutralZone, "id" | "file" | "startLine" | "endLine" | "categories">;

/** What scoring reads from an answer key (an `AnswerKey` fits). */
export interface ScoringKey {
  bugs: readonly ScoredBug[];
  neutral?: readonly ScoredZone[];
}

/**
 * How one case scored. `matches` and `missed` follow the answer key's bug order; `falsePositives` and `neutral` follow
 * the report order. tp, fp and fn are the lengths of `matches`, `falsePositives` and `missed`.
 */
export type CaseScore = Pick<EvalCaseResult, "matches" | "missed" | "falsePositives" | "neutral" | "tp" | "fp" | "fn">;

/** A repository path as matching compares it; null when there is none or it is not a valid relative path. */
function comparablePath(path: string | null): string | null {
  if (path === null) return null;
  try {
    return normaliseSourcePath(path);
  } catch {
    return null;
  }
}

/** The lines a finding covers, or null when it is not tied to a line. An `endLine` before `line` is ignored. */
function findingRange(finding: ScoredFinding): LineRange | null {
  if (finding.line === null) return null;
  return { startLine: finding.line, endLine: Math.max(finding.line, finding.endLine ?? finding.line) };
}

/** Lines between two ranges: 0 when they overlap. */
function lineDistance(a: LineRange, b: LineRange): number {
  return Math.max(0, b.startLine - a.endLine, a.startLine - b.endLine);
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Bug ids by number (`b2` before `b10`); ids that do not look like `b<n>` last, then by code unit order. */
function compareBugIds(a: string, b: string): number {
  const rank = (id: string) => (PLANTED_BUG_ID_PATTERN.test(id) ? Number(id.slice(1)) : Number.POSITIVE_INFINITY);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  return compareStrings(a, b);
}

interface PreparedFinding {
  file: string | null;
  range: LineRange | null;
  finding: ScoredFinding;
}

/**
 * Indexes of the bugs `finding` may match, in the order matching tries them: exact category first, then the smaller
 * line distance to the bug's own (unwidened) lines, then bug id.
 */
function candidateBugs(prepared: PreparedFinding, bugs: readonly ScoredBug[], bugFiles: (string | null)[]): number[] {
  const { file, range, finding } = prepared;
  if (file === null || range === null) return [];
  const candidates: { index: number; exact: boolean; distance: number; id: string }[] = [];
  bugs.forEach((bug, index) => {
    if (bugFiles[index] !== file) return;
    if (!rangesOverlap(range, expandRange(bug, LINE_TOLERANCE))) return;
    if (!categoriesCompatible(finding.category, bug.category)) return;
    const exact = finding.category === bug.category;
    candidates.push({ index, exact, distance: lineDistance(range, bug), id: bug.id });
  });
  candidates.sort((a, b) => Number(b.exact) - Number(a.exact) || a.distance - b.distance || compareBugIds(a.id, b.id));
  return candidates.map((candidate) => candidate.index);
}

/** Whether an unmatched finding lies in a neutral zone of its file (zone widened by the tolerance, listed category). */
function inNeutralZone(prepared: PreparedFinding, zones: readonly ScoredZone[]): boolean {
  const { file, range, finding } = prepared;
  if (file === null || range === null) return false;
  return zones.some(
    (zone) =>
      comparablePath(zone.file) === file &&
      zone.categories.includes(finding.category) &&
      rangesOverlap(range, expandRange(zone, LINE_TOLERANCE)),
  );
}

/**
 * Scores one review against a case's answer key. Pure and deterministic.
 *
 * Matching is a one-to-one maximum bipartite matching found with augmenting paths (Kuhn's algorithm): findings are
 * taken in report order and each tries its candidate bugs in `candidateBugs` order, re-routing earlier pairs when that
 * frees a bug, so the number of true positives never depends on the report order (only which finding gets a bug may).
 * A second finding on an already matched bug (a duplicate), a finding without a line or a usable file, and a
 * finding on no bug are false positives unless they lie in a neutral zone.
 */
export function scoreCase(findings: readonly ScoredFinding[], answerKey: ScoringKey): CaseScore {
  const bugs = answerKey.bugs;
  const zones = answerKey.neutral ?? [];
  const bugFiles = bugs.map((bug) => comparablePath(bug.file));
  const prepared: PreparedFinding[] = findings.map((finding) => ({
    file: comparablePath(finding.file),
    range: findingRange(finding),
    finding,
  }));
  const candidates = prepared.map((item) => candidateBugs(item, bugs, bugFiles));

  /** Finding index matched to each bug, or -1. */
  const matchedFinding: number[] = bugs.map(() => -1);
  const augment = (findingIndex: number, visited: boolean[]): boolean => {
    for (const bugIndex of candidates[findingIndex] ?? []) {
      if (visited[bugIndex]) continue;
      visited[bugIndex] = true;
      const holder = matchedFinding[bugIndex] ?? -1;
      if (holder === -1 || augment(holder, visited)) {
        matchedFinding[bugIndex] = findingIndex;
        return true;
      }
    }
    return false;
  };
  candidates.forEach((list, findingIndex) => {
    if (list.length > 0) augment(findingIndex, bugs.map(() => false));
  });

  const matches: CaseScore["matches"] = [];
  const missed: string[] = [];
  const matchedFindings = new Set<number>();
  bugs.forEach((bug, bugIndex) => {
    const findingIndex = matchedFinding[bugIndex] ?? -1;
    const finding = findingIndex === -1 ? undefined : findings[findingIndex];
    if (finding === undefined) {
      missed.push(bug.id);
    } else {
      matches.push({ bugId: bug.id, findingId: finding.id });
      matchedFindings.add(findingIndex);
    }
  });

  const falsePositives: string[] = [];
  const neutral: string[] = [];
  prepared.forEach((item, findingIndex) => {
    if (matchedFindings.has(findingIndex)) return;
    (inNeutralZone(item, zones) ? neutral : falsePositives).push(item.finding.id);
  });

  return { matches, missed, falsePositives, neutral, tp: matches.length, fp: falsePositives.length, fn: missed.length };
}

/** What a multi-agent review reports about its merge step and verifier (`runEvalCase` gives it). */
export interface VerificationCounts {
  /** Findings the specialists reported. */
  reported: number;
  /** Reported findings the merge step dropped as cross-agent duplicates. */
  merged: number;
  /** Merged findings the verifier dropped. */
  dropped: number;
  /** The merged set the verifier checked: the reported findings minus the duplicates, in report order. */
  beforeVerifier: readonly ScoredFinding[];
}

/**
 * A multi-agent case's `verification`: the counts, and `before` = `scoreCase` of the merged set (what the case would
 * have scored without the verifier), as counts. Pure and deterministic.
 */
export function scoreVerification(counts: VerificationCounts, answerKey: ScoringKey): EvalCaseVerification {
  const before = scoreCase(counts.beforeVerifier, answerKey);
  return {
    reported: counts.reported,
    merged: counts.merged,
    dropped: counts.dropped,
    before: { tp: before.tp, fp: before.fp, fn: before.fn, neutral: before.neutral.length },
  };
}

/** `text` cut to `max` UTF-16 code units, ending with "…" when cut; never splits a surrogate pair. */
function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/**
 * A finding as kept in a result: no suggestion or code, `issue` cut to `MAX_EVAL_ISSUE_CHARS` (by JavaScript string
 * length, ending with "…"). `file` is stored as matching compared it: normalised, or null when it is not a valid
 * repository path (agent findings always carry a normalised path, so for them it is unchanged).
 */
export function toEvalFinding(finding: FindingWithId): EvalFinding {
  return {
    id: finding.id,
    file: comparablePath(finding.file),
    line: finding.line,
    endLine: finding.endLine,
    category: finding.category,
    severity: finding.severity,
    issue: clipText(finding.issue, MAX_EVAL_ISSUE_CHARS),
  };
}

/**
 * The nearest-rank percentile of `values` (unsorted is fine): the smallest value with at least `percentile`% of the
 * values at or below it, i.e. the value at 1-based rank `ceil(percentile / 100 * n)` (at least 1) of the sorted list.
 * Throws `RangeError` for an empty list or a percentile outside 0..100.
 */
export function nearestRankPercentile(values: readonly number[], percentile: number): number {
  if (values.length === 0) throw new RangeError("nearestRankPercentile: no values");
  if (!(percentile >= 0 && percentile <= 100)) throw new RangeError("nearestRankPercentile: percentile must be 0..100");
  const sorted = [...values].sort((a, b) => a - b);
  // `percentile * n` first keeps integer percentiles exact (0.95 * 20 is not exactly 19 in floating point).
  const rank = Math.max(1, Math.ceil((percentile * sorted.length) / 100));
  return sorted[rank - 1] as number;
}

/** `value` (non-negative here) rounded half up to `digits` decimals. */
function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** USD amounts: 6 decimals. */
const roundUsd = (value: number) => round(value, 6);

/** `numerator / denominator` to 4 decimals, or null when undefined (0/0). */
function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : round(numerator / denominator, 4);
}

/** F1 = 2tp / (2tp + fp + fn) to 4 decimals; null when precision or recall is undefined, 0 when tp = 0. */
function f1(tp: number, fp: number, fn: number): number | null {
  return tp + fp === 0 || tp + fn === 0 ? null : rate(2 * tp, 2 * tp + fp + fn);
}

function sum<T>(items: readonly T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : sum(values, (value) => value) / values.length;
}

/** Multi-agent `totals.verification` over the cases that ran (see `aggregateResults`). */
function verificationTotals(ran: readonly EvalCaseResult[]): EvalVerificationTotals {
  const tp = sum(ran, (result) => result.verification?.before.tp ?? result.tp);
  const fp = sum(ran, (result) => result.verification?.before.fp ?? result.fp);
  const fn = sum(ran, (result) => result.verification?.before.fn ?? result.fn);
  return {
    reported: sum(ran, (result) => result.verification?.reported ?? 0),
    merged: sum(ran, (result) => result.verification?.merged ?? 0),
    dropped: sum(ran, (result) => result.verification?.dropped ?? 0),
    precisionBefore: rate(tp, tp + fp),
    recallBefore: rate(tp, tp + fn),
    f1Before: f1(tp, fp, fn),
  };
}

export interface AggregateOptions {
  /** The suite's metered spend (the budget meter's total), which includes a case interrupted mid-review. */
  costUsd: number;
  /** The run's mode (default `single-agent`): multi-agent totals add `verification`. */
  mode?: EvalMode;
}

/** The suite-level numbers of an `EvalResults` file. */
export interface AggregatedResults {
  totals: EvalTotals;
  byCategory: EvalResults["byCategory"];
  bySeverity: EvalResults["bySeverity"];
}

/**
 * Suite numbers from case results, micro-summed over the cases that ran (done or error; skipped cases only count in
 * `casesSkipped`). A scored error case has no findings, so it adds its bugs as false negatives and no false positive.
 *
 * - precision = tp / (tp + fp), recall = tp / (tp + fn): null when 0/0; F1 = 2tp / (2tp + fp + fn): null when
 *   precision or recall is, 0 when tp = 0 (both 0). Group recalls (per category, per severity) likewise.
 * - costUsd = `options.costUsd`; cost per review = the run cases' `costUsd` / casesRun (null when none ran).
 * - latency (mean, nearest-rank p50/p95) and stepsMean over the done cases (completed reviews; null when none).
 * - tokens are summed over the run cases; perReview = all their tokens (input, output, cache reads and writes) /
 *   casesRun.
 * - Rounding: USD 6 decimals, rates 4, milliseconds and tokens per review to integers, steps 2.
 * - Multi-agent (`options.mode`) only: `totals.verification` sums the done cases' reported / merged / dropped and
 *   gives precision, recall and F1 before the verifier over the same cases as the headline rates (a done case adds its
 *   `verification.before`, an error case its own empty-review score), so before and after compare directly.
 */
export function aggregateResults(cases: readonly EvalCaseResult[], options: AggregateOptions): AggregatedResults {
  const ran = cases.filter((result) => result.status !== "skipped");
  const done = ran.filter((result) => result.status === "done");
  const cleanRan = ran.filter((result) => result.clean);

  const tp = sum(ran, (result) => result.tp);
  const fp = sum(ran, (result) => result.fp);
  const fn = sum(ran, (result) => result.fn);

  const latencies = done.flatMap((result) => (result.latencyMs === null ? [] : [result.latencyMs]));
  const steps = done.flatMap((result) => (result.steps === null ? [] : [result.steps]));
  const latencyMean = mean(latencies);
  const stepsMean = mean(steps);

  const tokens = {
    input: sum(ran, (result) => result.usage?.inputTokens ?? 0),
    output: sum(ran, (result) => result.usage?.outputTokens ?? 0),
    cacheRead: sum(ran, (result) => result.usage?.cacheReadTokens ?? 0),
    cacheWrite: sum(ran, (result) => result.usage?.cacheWriteTokens ?? 0),
  };
  const allTokens = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;

  const stopReasons: Partial<Record<RunStopReason, number>> = {};
  for (const reason of RUN_STOP_REASONS) {
    const count = done.filter((result) => result.stopReason === reason).length;
    if (count > 0) stopReasons[reason] = count;
  }

  const totals: EvalTotals = {
    casesRun: ran.length,
    casesSkipped: cases.length - ran.length,
    errors: ran.filter((result) => result.status === "error").length,
    tp,
    fp,
    fn,
    neutral: sum(ran, (result) => result.neutral.length),
    precision: rate(tp, tp + fp),
    recall: rate(tp, tp + fn),
    f1: f1(tp, fp, fn),
    clean: {
      cases: cleanRan.length,
      withFalsePositives: cleanRan.filter((result) => result.fp > 0).length,
      falsePositives: sum(cleanRan, (result) => result.fp),
    },
    costUsd: roundUsd(options.costUsd),
    costPerReviewUsd: ran.length === 0 ? null : roundUsd(sum(ran, (result) => result.costUsd) / ran.length),
    latencyMs:
      latencyMean === null
        ? null
        : {
            mean: Math.round(latencyMean),
            p50: Math.round(nearestRankPercentile(latencies, 50)),
            p95: Math.round(nearestRankPercentile(latencies, 95)),
          },
    tokens: { ...tokens, perReview: ran.length === 0 ? null : Math.round(allTokens / ran.length) },
    stepsMean: stepsMean === null ? null : round(stepsMean, 2),
    stopReasons,
    ...(options.mode === "multi-agent" ? { verification: verificationTotals(ran) } : {}),
  };

  // Planted bugs of the cases that ran, each with whether a finding matched it.
  const bugs = ran.flatMap((result) => {
    const matched = new Set(result.matches.map((match) => match.bugId));
    return result.expected.map((bug) => ({ bug, matched: matched.has(bug.id) }));
  });
  const group = (of: (bug: EvalExpectedBug) => boolean): EvalGroupRecall => {
    const members = bugs.filter((item) => of(item.bug));
    const matched = members.filter((item) => item.matched).length;
    return { expected: members.length, matched, recall: rate(matched, members.length) };
  };
  const byCategory = Object.fromEntries(
    FINDING_CATEGORIES.map((category) => [category, group((bug) => bug.category === category)]),
  ) as AggregatedResults["byCategory"];
  const bySeverity = Object.fromEntries(
    SEVERITIES.map((severity) => [severity, group((bug) => bug.severity === severity)]),
  ) as AggregatedResults["bySeverity"];

  return { totals, byCategory, bySeverity };
}
