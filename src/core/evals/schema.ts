/**
 * The one eval results format (`evals/results/*.json`, `evals/local/*.json`) and the published index the `/evals` page
 * reads (`published.generated.json`). ARCHITECTURE.md "Evals (P3)", DECISIONS P3-plan-04/07/08.
 *
 * A results object checks itself: per-case counts equal their lists, every referenced id exists, totals equal the sums
 * over the cases that ran, the headline rates follow from those counts, and `simulated` / `complete` follow from the
 * provider and the cases. So a file cannot claim numbers its cases do not support, and a Mock run cannot be labelled
 * as a real one. `PublishedEvalResultsSchema` accepts only real (non-simulated) full-suite runs.
 *
 * Matches are not re-checked against the current matching rule: a result keeps the rule version it was scored under
 * (`matching`), and the page flags results from another rule or suite instead of rejecting them.
 *
 * Multi-agent runs (P4, DECISIONS P4-plan-15) add `verification` to every done case and to the totals: what the merge
 * step and the verifier removed, and the scores before the verifier. Both fields are optional and present exactly in
 * multi-agent results, so single-agent results and every older file keep their shape and still parse (`v` stays 1).
 *
 * SDK-free (zod and other SDK-free core modules only), so the `/evals` page may import it directly
 * (`@/core/evals/schema`).
 */
import { z } from "zod";

import type { AgentLimits } from "../agent/types";
import { PROVIDER_IDS } from "../config";
import { MAX_BUG_TITLE_LENGTH, MAX_DEMO_LANGUAGES, PLANTED_BUG_ID_PATTERN } from "../demo/schema";
import { formatIssues, InputError } from "../errors";
import { REVIEW_MODES, RUN_STOP_REASONS, TokenUsageSchema } from "../events";
import { MAX_PRICE_MODEL_LENGTH, ModelPriceSchema } from "../llm/pricing";
import type { ProviderId, TokenUsage } from "../llm/types";
import { FINDING_CATEGORIES, LANGUAGE_IDS, SEVERITIES } from "../review/schema";
import { MAX_SOURCE_PATH_LENGTH } from "../source/paths";
import { DEMO_SLUG_PATTERN, MAX_DEMO_SLUG_LENGTH } from "../source/types";

export const EVAL_RESULTS_VERSION = 1;
export const PUBLISHED_EVAL_INDEX_VERSION = 1;

/** Largest results file, as written (UTF-8 JSON). */
export const MAX_EVAL_RESULTS_BYTES = 2 * 1024 * 1024;

/** How the reviewer under test is run: the one mode vocabulary (`REVIEW_MODES`, DECISIONS P4-plan-01). */
export const EVAL_MODES = REVIEW_MODES;
export type EvalMode = (typeof EVAL_MODES)[number];

/** Longest finding `issue` kept in a result (`toEvalFinding` cuts longer ones), in UTF-16 code units (zod's `max`). */
export const MAX_EVAL_ISSUE_CHARS = 300;

/** Where a case comes from: a reused `demo/examples/<slug>/` or an `evals/cases/<id>/`. */
export const EVAL_CASE_ORIGINS = ["demo", "eval"] as const;
export type EvalCaseOrigin = (typeof EVAL_CASE_ORIGINS)[number];

/** `done`: the review finished; `error`: it failed (its bugs count as missed); `skipped`: not run, not scored. */
export const EVAL_CASE_STATUSES = ["done", "error", "skipped"] as const;
export type EvalCaseStatus = (typeof EVAL_CASE_STATUSES)[number];

/** Why a suite stopped early (`stoppedReason`), which is also why its remaining cases were skipped (`skipReason`). */
export const EVAL_SKIP_REASONS = ["budget", "aborted"] as const;
export type EvalSkipReason = (typeof EVAL_SKIP_REASONS)[number];

/** `evalConfigId` output: lowercase `[a-z0-9]` runs joined by single hyphens. */
export const EVAL_CONFIG_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** `<YYYY-MM-DD>-<configId>`, plus `-<n>` (n >= 2) after a same-day collision. */
export const EVAL_RESULTS_ID_PATTERN = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Keeps `<id>.json` within the common 255-byte file-name limit (the longest config id is 223 characters). */
export const MAX_EVAL_ID_LENGTH = 240;
/** A git commit id (abbreviated or full, SHA-1 or SHA-256). */
export const EVAL_COMMIT_PATTERN = /^[0-9a-f]{7,64}$/;
/** SHA-256 hex. */
export const SUITE_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

const FINDING_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const ERROR_CODE_PATTERN = /^[a-z0-9_]{1,64}$/;

/**
 * How far a stored rate may be from the one its counts give. Rates are stored rounded (4 dp); this allows rounding,
 * not a different value.
 */
const RATE_TOLERANCE = 5e-4;

const Count = z.number().int().nonnegative();
const Usd = z.number().finite().nonnegative();
const Rate = z.number().min(0).max(1);
const Ms = z.number().finite().nonnegative();
const Line = z.number().int().min(1);
const PathSchema = z.string().min(1).max(MAX_SOURCE_PATH_LENGTH);
const ModelIdSchema = z.string().min(1).max(MAX_PRICE_MODEL_LENGTH);
const BugIdSchema = z.string().regex(PLANTED_BUG_ID_PATTERN, { error: "Bug ids look like b1, b2, ..." });
const FindingIdSchema = z.string().regex(FINDING_ID_PATTERN, { error: "Invalid finding id" });
const ConfigIdSchema = z.string().max(MAX_EVAL_ID_LENGTH).regex(EVAL_CONFIG_ID_PATTERN, { error: "Invalid config id" });
const CaseIdSchema = z
  .string()
  .max(MAX_DEMO_SLUG_LENGTH)
  .regex(DEMO_SLUG_PATTERN, { error: "Invalid case id" });

type Ctx = z.RefinementCtx;

function issue(ctx: Ctx, path: PropertyKey[], message: string): void {
  ctx.addIssue({ code: "custom", path, message });
}

/** Reports every repeated id in `ids` (paths built by `pathOf`). */
function checkUnique(ctx: Ctx, ids: readonly string[], pathOf: (index: number) => PropertyKey[], what: string): void {
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (seen.has(id)) issue(ctx, pathOf(index), `Duplicate ${what} ${id}`);
    seen.add(id);
  });
}

/** Lowercase, every run of characters outside `[a-z0-9]` becomes one `-`, no leading or trailing `-`. */
function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * The config id of a run, from its mode, provider and model:
 * `evalConfigId('single-agent', 'anthropic', 'claude-opus-5-5')` = `single-agent-anthropic-claude-opus-5-5`.
 */
export function evalConfigId(mode: EvalMode, provider: ProviderId, model: string): string {
  return slugify(`${mode}-${provider}-${model}`);
}

/** The id (and file stem) of a run's results: the UTC date of `createdAt`, then the config id. */
export function evalResultsId(createdAt: string | Date, configId: string): string {
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  if (Number.isNaN(date.getTime())) throw new RangeError("evalResultsId: createdAt is not a valid date");
  return `${date.toISOString().slice(0, 10)}-${configId}`;
}

/** The limits a run used (`resolveAgentLimits` output). All positive integers. */
export const AgentLimitsSchema = z.strictObject({
  maxSteps: z.number().int().positive(),
  maxToolCalls: z.number().int().positive(),
  maxTotalTokens: z.number().int().positive(),
  maxWallTimeMs: z.number().int().positive(),
  maxFileBytes: z.number().int().positive(),
  maxToolResultChars: z.number().int().positive(),
  maxFindings: z.number().int().positive(),
  maxSearchFiles: z.number().int().positive(),
  maxFileReads: z.number().int().positive(),
  maxOutputTokensPerTurn: z.number().int().positive(),
}) satisfies z.ZodType<AgentLimits>;

/**
 * The composition of a suite (`summarizeSuite`). `byLanguage` counts the cases that list each language (a missing
 * language counts 0, so adding a language id never invalidates stored results); `byCategory` counts planted bugs.
 */
export const SuiteSummarySchema = z
  .strictObject({
    caseCount: Count,
    demoCount: Count,
    evalCount: Count,
    /** Cases without planted bugs. */
    cleanCount: Count,
    bugCount: Count,
    byLanguage: z.partialRecord(z.enum(LANGUAGE_IDS), Count),
    byCategory: z.record(z.enum(FINDING_CATEGORIES), Count),
    /** SHA-256 hex of everything a review or a score depends on: results from another suite are flagged by it. */
    digest: z.string().regex(SUITE_DIGEST_PATTERN, { error: "digest must be 64 lowercase hex characters" }),
  })
  .superRefine((suite, ctx) => {
    if (suite.demoCount + suite.evalCount !== suite.caseCount) {
      issue(ctx, ["caseCount"], "caseCount must equal demoCount + evalCount");
    }
    if (suite.cleanCount > suite.caseCount) issue(ctx, ["cleanCount"], "cleanCount must be <= caseCount");
    const bugs = FINDING_CATEGORIES.reduce((sum, category) => sum + suite.byCategory[category], 0);
    if (bugs !== suite.bugCount) issue(ctx, ["bugCount"], "bugCount must equal the sum of byCategory");
    for (const language of LANGUAGE_IDS) {
      if ((suite.byLanguage[language] ?? 0) > suite.caseCount) {
        issue(ctx, ["byLanguage", language], "A language cannot count more cases than the suite has");
      }
    }
  });
export type SuiteSummary = z.infer<typeof SuiteSummarySchema>;

/** A planted bug as reported in a result (no explanation or evidence). */
export const EvalExpectedBugSchema = z
  .strictObject({
    id: BugIdSchema,
    file: PathSchema,
    startLine: Line,
    endLine: Line,
    category: z.enum(FINDING_CATEGORIES),
    severity: z.enum(SEVERITIES),
    title: z.string().min(1).max(MAX_BUG_TITLE_LENGTH),
  })
  .refine((bug) => bug.endLine >= bug.startLine, { error: "endLine must be >= startLine", path: ["endLine"] });
export type EvalExpectedBug = z.infer<typeof EvalExpectedBugSchema>;

/** A reported finding as kept in a result (`toEvalFinding`): no suggestion or code, `issue` cut to 300 characters. */
export const EvalFindingSchema = z.strictObject({
  id: FindingIdSchema,
  file: PathSchema.nullable(),
  line: Line.nullable(),
  endLine: Line.nullable(),
  category: z.enum(FINDING_CATEGORIES),
  severity: z.enum(SEVERITIES),
  issue: z.string().min(1).max(MAX_EVAL_ISSUE_CHARS),
});
export type EvalFinding = z.infer<typeof EvalFindingSchema>;

export const EvalMatchSchema = z.strictObject({ bugId: BugIdSchema, findingId: FindingIdSchema });
export type EvalMatch = z.infer<typeof EvalMatchSchema>;

/**
 * What the merge step and the verifier changed in one done multi-agent case (`scoreVerification`). The specialists
 * `reported` findings; `merged` of them were dropped as cross-agent duplicates and the verifier `dropped` more; the
 * case's `findings` are the rest (kept), so `reported` = findings + merged + dropped. `before` scores the merged set
 * (reported minus duplicates) with the same matching rule, so the verifier's effect on precision and recall is
 * measured: tp + fp + neutral = reported - merged and tp + fn = the planted bugs.
 */
export const EvalCaseVerificationSchema = z.strictObject({
  reported: Count,
  merged: Count,
  dropped: Count,
  before: z.strictObject({ tp: Count, fp: Count, fn: Count, neutral: Count }),
});
export type EvalCaseVerification = z.infer<typeof EvalCaseVerificationSchema>;

const EvalCaseResultObject = z.strictObject({
  id: CaseIdSchema,
  origin: z.enum(EVAL_CASE_ORIGINS),
  languages: z
    .array(z.enum(LANGUAGE_IDS))
    .min(1)
    .max(MAX_DEMO_LANGUAGES)
    .refine((languages) => new Set(languages).size === languages.length, { error: "Languages must be unique" }),
  /** True exactly when `expected` is empty. */
  clean: z.boolean(),
  status: z.enum(EVAL_CASE_STATUSES),
  /** Set exactly when `status` is `skipped`. */
  skipReason: z.enum(EVAL_SKIP_REASONS).nullable(),
  /** The `CoreErrorCode` of a failed review; set exactly when `status` is `error`. */
  errorCode: z.string().regex(ERROR_CODE_PATTERN, { error: "Invalid error code" }).nullable(),
  /** Why the agent stopped; set exactly when `status` is `done`. */
  stopReason: z.enum(RUN_STOP_REASONS).nullable(),
  /** Model turns taken (required when done). */
  steps: Count.nullable(),
  /** Harness wall time for the case (required when done). */
  latencyMs: Ms.nullable(),
  /** Metered spend of the case, including the partial spend of an errored or interrupted case. */
  costUsd: Usd,
  /** Tokens the review used (required when done, null when skipped). */
  usage: TokenUsageSchema.nullable(),
  /** Model id the provider reported (required when done). */
  model: ModelIdSchema.nullable(),
  expected: z.array(EvalExpectedBugSchema),
  findings: z.array(EvalFindingSchema),
  /** One-to-one pairs of a planted bug and the finding that found it (true positives). */
  matches: z.array(EvalMatchSchema),
  /** Planted bugs no finding matched (false negatives). */
  missed: z.array(BugIdSchema),
  /** Unmatched findings outside every neutral zone. */
  falsePositives: z.array(FindingIdSchema),
  /** Unmatched findings inside a neutral zone: neither true nor false positives. */
  neutral: z.array(FindingIdSchema),
  tp: Count,
  fp: Count,
  fn: Count,
  /** Present exactly in done cases of multi-agent results (older and single-agent results have none). */
  verification: EvalCaseVerificationSchema.optional(),
});
export type EvalCaseResult = z.infer<typeof EvalCaseResultObject>;

function checkCase(result: EvalCaseResult, ctx: Ctx): void {
  const { status } = result;

  checkUnique(ctx, result.expected.map((bug) => bug.id), (i) => ["expected", i, "id"], "bug id");
  checkUnique(ctx, result.findings.map((finding) => finding.id), (i) => ["findings", i, "id"], "finding id");

  if (result.clean !== (result.expected.length === 0)) {
    issue(ctx, ["clean"], "clean must be true exactly when expected is empty");
  }

  if ((result.skipReason !== null) !== (status === "skipped")) {
    issue(ctx, ["skipReason"], "skipReason must be set exactly when status is skipped");
  }
  if ((result.errorCode !== null) !== (status === "error")) {
    issue(ctx, ["errorCode"], "errorCode must be set exactly when status is error");
  }
  if ((result.stopReason !== null) !== (status === "done")) {
    issue(ctx, ["stopReason"], "stopReason must be set exactly when status is done");
  }
  if (status === "done") {
    for (const field of ["steps", "latencyMs", "usage", "model"] as const) {
      if (result[field] === null) issue(ctx, [field], `A done case must have ${field}`);
    }
  } else if (result.findings.length > 0) {
    // A failed review finds nothing (its bugs count as missed); a skipped case was never reviewed.
    issue(ctx, ["findings"], `A ${status} case has no findings`);
  }
  if (status === "skipped") {
    if (result.usage !== null) issue(ctx, ["usage"], "A skipped case has no usage");
    if (result.missed.length > 0) issue(ctx, ["missed"], "A skipped case is not scored: missed must be empty");
  }

  const bugIds = new Set(result.expected.map((bug) => bug.id));
  const findingIds = new Set(result.findings.map((finding) => finding.id));
  const bugUses = new Map<string, number>();
  const findingUses = new Map<string, number>();
  const useBug = (id: string, path: PropertyKey[]) => {
    if (!bugIds.has(id)) issue(ctx, path, `Unknown bug id ${id}`);
    bugUses.set(id, (bugUses.get(id) ?? 0) + 1);
  };
  const useFinding = (id: string, path: PropertyKey[]) => {
    if (!findingIds.has(id)) issue(ctx, path, `Unknown finding id ${id}`);
    findingUses.set(id, (findingUses.get(id) ?? 0) + 1);
  };
  result.matches.forEach((match, i) => {
    useBug(match.bugId, ["matches", i, "bugId"]);
    useFinding(match.findingId, ["matches", i, "findingId"]);
  });
  result.missed.forEach((id, i) => useBug(id, ["missed", i]));
  result.falsePositives.forEach((id, i) => useFinding(id, ["falsePositives", i]));
  result.neutral.forEach((id, i) => useFinding(id, ["neutral", i]));

  for (const [id, uses] of bugUses) {
    if (uses > 1) issue(ctx, ["matches"], `Bug ${id} must be matched or missed exactly once`);
  }
  for (const [id, uses] of findingUses) {
    if (uses > 1) issue(ctx, ["matches"], `Finding ${id} must be matched, neutral or a false positive exactly once`);
  }
  if (status !== "skipped") {
    for (const id of bugIds) {
      if (!bugUses.has(id)) issue(ctx, ["missed"], `Bug ${id} must be matched or missed`);
    }
    for (const id of findingIds) {
      if (!findingUses.has(id)) {
        issue(ctx, ["falsePositives"], `Finding ${id} must be matched, neutral or a false positive`);
      }
    }
  }

  if (result.tp !== result.matches.length) issue(ctx, ["tp"], "tp must equal the number of matches");
  if (result.fp !== result.falsePositives.length) issue(ctx, ["fp"], "fp must equal the number of falsePositives");
  if (result.fn !== result.missed.length) issue(ctx, ["fn"], "fn must equal the number of missed bugs");

  checkCaseVerification(result, ctx);
}

/** A case's `verification` (when present) must belong to a done case and add up with its findings and bugs. */
function checkCaseVerification(result: EvalCaseResult, ctx: Ctx): void {
  const { verification } = result;
  if (verification === undefined) return;
  if (result.status !== "done") {
    issue(ctx, ["verification"], `A ${result.status} case has no verification`);
    return;
  }
  const { reported, merged, dropped, before } = verification;
  if (reported !== result.findings.length + merged + dropped) {
    issue(ctx, ["verification", "reported"], "reported must equal the kept findings + merged + dropped");
  }
  if (before.tp + before.fp + before.neutral !== reported - merged) {
    issue(ctx, ["verification", "before"], "before must score every merged finding (reported - merged) exactly once");
  }
  if (before.tp + before.fn !== result.expected.length) {
    issue(ctx, ["verification", "before"], "before must count every planted bug as matched or missed exactly once");
  }
}

/**
 * One case of a run. `clean` iff there are no planted bugs; `skipReason`, `errorCode` and `stopReason` are set exactly
 * for skipped, error and done cases; a done case has steps, latency, usage and model; error and skipped cases have no
 * findings, and a skipped case has no usage and is not scored. Ids are unique and every referenced id exists; in a case
 * that ran, every bug is in exactly one of matches / missed and every finding in exactly one of matches /
 * falsePositives / neutral; tp, fp and fn equal the list lengths. `verification` only in a done case, adding up with
 * its findings and bugs (whether the run's mode needs it is checked by `EvalResultsSchema`).
 */
export const EvalCaseResultSchema = EvalCaseResultObject.superRefine(checkCase);

/** Recall for one category or severity over the cases that ran. */
export const EvalGroupRecallSchema = z
  .strictObject({ expected: Count, matched: Count, recall: Rate.nullable() })
  .refine((group) => group.matched <= group.expected, { error: "matched must be <= expected", path: ["matched"] });
export type EvalGroupRecall = z.infer<typeof EvalGroupRecallSchema>;

/**
 * What the merge step and the verifier changed over a multi-agent run. Counts are sums of the done cases'
 * `verification`; the rates before the verifier are micro-averaged over the same cases as `precision` / `recall` (the
 * cases that ran: a done case counts its `verification.before`, an error case its own empty-review score, which the
 * verifier never saw), so they compare directly. Null when undefined, as for the headline rates.
 */
export const EvalVerificationTotalsSchema = z.strictObject({
  reported: Count,
  merged: Count,
  dropped: Count,
  precisionBefore: Rate.nullable(),
  recallBefore: Rate.nullable(),
  /** Null when precisionBefore or recallBefore is; 0 when both are 0. */
  f1Before: Rate.nullable(),
});
export type EvalVerificationTotals = z.infer<typeof EvalVerificationTotalsSchema>;

/** Suite-level numbers. Counts are sums over the cases that ran (not skipped); derived numbers are rounded. */
export const EvalTotalsSchema = z.strictObject({
  casesRun: Count,
  casesSkipped: Count,
  errors: Count,
  tp: Count,
  fp: Count,
  fn: Count,
  neutral: Count,
  /** Micro-averaged; null when undefined (0/0). */
  precision: Rate.nullable(),
  recall: Rate.nullable(),
  /** Null when precision or recall is; 0 when both are 0. */
  f1: Rate.nullable(),
  clean: z.strictObject({
    cases: Count,
    withFalsePositives: Count,
    falsePositives: Count,
  }),
  /** Metered spend of the whole run. */
  costUsd: Usd,
  costPerReviewUsd: Usd.nullable(),
  latencyMs: z.strictObject({ mean: Ms, p50: Ms, p95: Ms }).nullable(),
  tokens: z.strictObject({
    input: Count,
    output: Count,
    cacheRead: Count,
    cacheWrite: Count,
    perReview: z.number().finite().nonnegative().nullable(),
  }),
  stepsMean: z.number().finite().nonnegative().nullable(),
  /** Done cases per agent stop reason (a missing reason counts 0). */
  stopReasons: z.partialRecord(z.enum(RUN_STOP_REASONS), Count),
  /** Present exactly in multi-agent results (older and single-agent results have none). */
  verification: EvalVerificationTotalsSchema.optional(),
});
export type EvalTotals = z.infer<typeof EvalTotalsSchema>;

export const EvalConfigSchema = z
  .strictObject({
    /** `evalConfigId(mode, provider, model)`: the published index keeps the latest result per config id. */
    id: ConfigIdSchema,
    mode: z.enum(EVAL_MODES),
    provider: z.enum(PROVIDER_IDS),
    model: ModelIdSchema,
    limits: AgentLimitsSchema,
    budgetUsd: z.number().finite().positive(),
  })
  .refine((config) => config.id === evalConfigId(config.mode, config.provider, config.model), {
    error: "id must equal evalConfigId(mode, provider, model)",
    path: ["id"],
  });
export type EvalConfig = z.infer<typeof EvalConfigSchema>;

const EvalResultsObject = z.strictObject({
  v: z.literal(EVAL_RESULTS_VERSION),
  /** `evalResultsId(createdAt, config.id)`, plus `-<n>` (n >= 2) after a same-day collision; the file stem. */
  id: z.string().max(MAX_EVAL_ID_LENGTH).regex(EVAL_RESULTS_ID_PATTERN, { error: "Invalid results id" }),
  /** ISO 8601 UTC timestamps. */
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  /** True exactly for Mock runs: labelled "simulated", written only to `evals/local/`, never published. */
  simulated: z.boolean(),
  /** True for a `--case` run over part of the suite: never published. */
  subset: z.boolean(),
  commit: z.string().regex(EVAL_COMMIT_PATTERN, { error: "commit must be a git commit id" }).nullable(),
  config: EvalConfigSchema,
  /** The price row the run was metered with. */
  price: ModelPriceSchema,
  /** The full suite, also for a subset run. */
  suite: SuiteSummarySchema,
  matching: z.strictObject({ version: z.number().int().positive(), lineTolerance: Count }),
  /** True exactly when no case was skipped and the run is not a subset. */
  complete: z.boolean(),
  /** Why the run stopped early; null exactly when no case was skipped. */
  stoppedReason: z.enum(EVAL_SKIP_REASONS).nullable(),
  totals: EvalTotalsSchema,
  byCategory: z.record(z.enum(FINDING_CATEGORIES), EvalGroupRecallSchema),
  bySeverity: z.record(z.enum(SEVERITIES), EvalGroupRecallSchema),
  cases: z.array(EvalCaseResultSchema).min(1),
});
export type EvalResults = z.infer<typeof EvalResultsObject>;

function checkRate(ctx: Ctx, path: PropertyKey[], actual: number | null, numerator: number, denominator: number): void {
  if (denominator === 0) {
    if (actual !== null) issue(ctx, path, "must be null when undefined (0/0)");
  } else if (actual === null || Math.abs(actual - numerator / denominator) > RATE_TOLERANCE) {
    issue(ctx, path, `must equal ${numerator}/${denominator}`);
  }
}

/** F1 = 2tp / (2tp + fp + fn): null when precision or recall is undefined. */
function checkF1(ctx: Ctx, path: PropertyKey[], actual: number | null, tp: number, fp: number, fn: number): void {
  if (tp + fp === 0 || tp + fn === 0) {
    if (actual !== null) issue(ctx, path, "must be null when precision or recall is undefined");
  } else {
    checkRate(ctx, path, actual, 2 * tp, 2 * tp + fp + fn);
  }
}

function checkCount(ctx: Ctx, path: PropertyKey[], actual: number, expected: number, what: string): void {
  if (actual !== expected) issue(ctx, path, `must equal ${what} (${expected})`);
}

function sum<T>(items: readonly T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

function checkIds(results: EvalResults, ctx: Ctx): void {
  const created = Date.parse(results.createdAt);
  const finished = Date.parse(results.finishedAt);
  if (finished < created) issue(ctx, ["finishedAt"], "finishedAt must not be before createdAt");

  if (!Number.isNaN(created)) {
    const base = evalResultsId(results.createdAt, results.config.id);
    const suffix = results.id.startsWith(`${base}-`) ? results.id.slice(base.length + 1) : null;
    const validSuffix = suffix !== null && /^[1-9]\d*$/.test(suffix) && Number(suffix) >= 2;
    if (results.id !== base && !validSuffix) {
      issue(ctx, ["id"], `id must be ${base} (or ${base}-<n> with n >= 2)`);
    }
  }
}

function checkTotals(results: EvalResults, ran: readonly EvalCaseResult[], ctx: Ctx): void {
  const { totals } = results;
  const at = (...path: PropertyKey[]) => ["totals", ...path];
  const cleanRan = ran.filter((result) => result.clean);
  const done = ran.filter((result) => result.status === "done");

  const count = (items: readonly EvalCaseResult[], test: (r: EvalCaseResult) => boolean) => items.filter(test).length;
  const tokens = (field: keyof TokenUsage) => sum(ran, (r) => r.usage?.[field] ?? 0);
  const expected: [path: PropertyKey[], actual: number, expected: number, what: string][] = [
    [["casesRun"], totals.casesRun, ran.length, "the cases not skipped"],
    [["casesSkipped"], totals.casesSkipped, results.cases.length - ran.length, "the skipped cases"],
    [["errors"], totals.errors, count(ran, (r) => r.status === "error"), "the error cases"],
    [["tp"], totals.tp, sum(ran, (r) => r.tp), "the sum of case tp"],
    [["fp"], totals.fp, sum(ran, (r) => r.fp), "the sum of case fp"],
    [["fn"], totals.fn, sum(ran, (r) => r.fn), "the sum of case fn"],
    [["neutral"], totals.neutral, sum(ran, (r) => r.neutral.length), "the sum of case neutral findings"],
    [["clean", "cases"], totals.clean.cases, cleanRan.length, "the clean cases run"],
    [
      ["clean", "withFalsePositives"],
      totals.clean.withFalsePositives,
      count(cleanRan, (r) => r.fp > 0),
      "the clean cases with a false positive",
    ],
    [["clean", "falsePositives"], totals.clean.falsePositives, sum(cleanRan, (r) => r.fp), "the clean-case fp"],
    [["tokens", "input"], totals.tokens.input, tokens("inputTokens"), "the input tokens"],
    [["tokens", "output"], totals.tokens.output, tokens("outputTokens"), "the output tokens"],
    [["tokens", "cacheRead"], totals.tokens.cacheRead, tokens("cacheReadTokens"), "the cache-read tokens"],
    [["tokens", "cacheWrite"], totals.tokens.cacheWrite, tokens("cacheWriteTokens"), "the cache-write tokens"],
    ...RUN_STOP_REASONS.map((reason): [PropertyKey[], number, number, string] => [
      ["stopReasons", reason],
      totals.stopReasons[reason] ?? 0,
      count(done, (r) => r.stopReason === reason),
      `the done cases that stopped with ${reason}`,
    ]),
  ];
  for (const [path, actual, value, what] of expected) checkCount(ctx, at(...path), actual, value, what);

  const { tp, fp, fn } = totals;
  checkRate(ctx, at("precision"), totals.precision, tp, tp + fp);
  checkRate(ctx, at("recall"), totals.recall, tp, tp + fn);
  checkF1(ctx, at("f1"), totals.f1, tp, fp, fn);

  if (totals.verification !== undefined) checkVerificationTotals(totals.verification, ran, ctx);
}

/** Verification totals: sums of the done cases' `verification`, rates before the verifier over the cases that ran. */
function checkVerificationTotals(totals: EvalVerificationTotals, ran: readonly EvalCaseResult[], ctx: Ctx): void {
  const at = (...path: PropertyKey[]) => ["totals", "verification", ...path];
  for (const field of ["reported", "merged", "dropped"] as const) {
    const expected = sum(ran, (r) => r.verification?.[field] ?? 0);
    checkCount(ctx, at(field), totals[field], expected, `the sum of the cases' verification ${field}`);
  }

  const tp = sum(ran, (r) => r.verification?.before.tp ?? r.tp);
  const fp = sum(ran, (r) => r.verification?.before.fp ?? r.fp);
  const fn = sum(ran, (r) => r.verification?.before.fn ?? r.fn);
  checkRate(ctx, at("precisionBefore"), totals.precisionBefore, tp, tp + fp);
  checkRate(ctx, at("recallBefore"), totals.recallBefore, tp, tp + fn);
  checkF1(ctx, at("f1Before"), totals.f1Before, tp, fp, fn);
}

function checkGroups(results: EvalResults, ran: readonly EvalCaseResult[], ctx: Ctx): void {
  const bugs = ran.flatMap((result) => result.expected);
  const matched = ran.flatMap((result) => {
    const matchedIds = new Set(result.matches.map((match) => match.bugId));
    return result.expected.filter((bug) => matchedIds.has(bug.id));
  });
  const check = (path: PropertyKey[], group: EvalGroupRecall, of: (bug: EvalExpectedBug) => boolean) => {
    const expected = bugs.filter(of).length;
    const found = matched.filter(of).length;
    checkCount(ctx, [...path, "expected"], group.expected, expected, "the planted bugs in the cases run");
    checkCount(ctx, [...path, "matched"], group.matched, found, "the matched planted bugs");
    checkRate(ctx, [...path, "recall"], group.recall, found, expected);
  };
  for (const category of FINDING_CATEGORIES) {
    check(["byCategory", category], results.byCategory[category], (bug) => bug.category === category);
  }
  for (const severity of SEVERITIES) {
    check(["bySeverity", severity], results.bySeverity[severity], (bug) => bug.severity === severity);
  }
}

function checkResults(results: EvalResults, ctx: Ctx): void {
  const { cases, suite } = results;
  checkUnique(ctx, cases.map((result) => result.id), (i) => ["cases", i, "id"], "case id");
  checkIds(results, ctx);

  if (results.simulated !== (results.config.provider === "mock")) {
    issue(ctx, ["simulated"], "simulated must be true exactly when the provider is mock");
  }
  if (results.price.provider !== results.config.provider) {
    issue(ctx, ["price", "provider"], "price must be a row of the run's provider");
  }
  checkVerificationPresence(results, ctx);

  const skipped = cases.filter((result) => result.status === "skipped");
  if (results.complete !== (skipped.length === 0 && !results.subset)) {
    issue(ctx, ["complete"], "complete must be true exactly when no case is skipped and the run is not a subset");
  }
  if ((results.stoppedReason !== null) !== (skipped.length > 0)) {
    issue(ctx, ["stoppedReason"], "stoppedReason must be set exactly when a case is skipped");
  }
  cases.forEach((result, i) => {
    if (result.skipReason !== null && results.stoppedReason !== null && result.skipReason !== results.stoppedReason) {
      issue(ctx, ["cases", i, "skipReason"], "skipReason must equal the run's stoppedReason");
    }
  });

  if (results.subset) {
    if (cases.length > suite.caseCount) issue(ctx, ["cases"], "A subset cannot have more cases than the suite");
  } else {
    // A full run covers the whole suite it describes.
    checkCount(ctx, ["cases"], cases.length, suite.caseCount, "suite.caseCount in a full run");
    const demo = cases.filter((r) => r.origin === "demo").length;
    checkCount(ctx, ["suite", "demoCount"], suite.demoCount, demo, "the demo cases");
    checkCount(ctx, ["suite", "evalCount"], suite.evalCount, cases.length - demo, "the eval cases");
    checkCount(ctx, ["suite", "cleanCount"], suite.cleanCount, cases.filter((r) => r.clean).length, "the clean cases");
    checkCount(ctx, ["suite", "bugCount"], suite.bugCount, sum(cases, (r) => r.expected.length), "the planted bugs");
  }

  const ran = cases.filter((result) => result.status !== "skipped");
  checkTotals(results, ran, ctx);
  checkGroups(results, ran, ctx);
}

/**
 * `verification` is present exactly in multi-agent results: in the totals, and in every done case (`checkCase` rejects
 * it in other cases). Single-agent and older results have none.
 */
function checkVerificationPresence(results: EvalResults, ctx: Ctx): void {
  const multiAgent = results.config.mode === "multi-agent";
  if (multiAgent && results.totals.verification === undefined) {
    issue(ctx, ["totals", "verification"], "Multi-agent results must have verification totals");
  } else if (!multiAgent && results.totals.verification !== undefined) {
    issue(ctx, ["totals", "verification"], `${results.config.mode} results have no verification`);
  }
  results.cases.forEach((result, i) => {
    if (multiAgent && result.status === "done" && result.verification === undefined) {
      issue(ctx, ["cases", i, "verification"], "A done multi-agent case must have verification");
    } else if (!multiAgent && result.verification !== undefined) {
      issue(ctx, ["cases", i, "verification"], `${results.config.mode} results have no verification`);
    }
  });
}

/** One run of the suite (or of a `--case` subset): what a results file holds. */
export const EvalResultsSchema = EvalResultsObject.superRefine(checkResults);

/**
 * Results that may be published: a real (non-simulated) run of the full suite. A run the budget or an abort stopped
 * early (`complete: false`) may be, and is shown as partial.
 */
export const PublishedEvalResultsSchema = EvalResultsObject.extend({
  simulated: z.literal(false, { error: "Published results must not be simulated" }),
  subset: z.literal(false, { error: "Published results must cover the full suite (not a subset)" }),
}).superRefine(checkResults);
export type PublishedEvalResults = z.infer<typeof PublishedEvalResultsSchema>;

/** `published.generated.json`: the current suite and the latest published result per config id. */
export const PublishedEvalIndexSchema = z
  .strictObject({
    v: z.literal(PUBLISHED_EVAL_INDEX_VERSION),
    suite: SuiteSummarySchema,
    results: z.array(PublishedEvalResultsSchema),
  })
  .superRefine((index, ctx) => {
    const { results } = index;
    checkUnique(ctx, results.map((result) => result.id), (i) => ["results", i, "id"], "results id");
    checkUnique(ctx, results.map((result) => result.config.id), (i) => ["results", i, "config", "id"], "config id");
  });
export type PublishedEvalIndex = z.infer<typeof PublishedEvalIndexSchema>;

/** Validates an untrusted results value (a file, a run's output). Throws `InputError` listing every issue. */
export function parseEvalResults(value: unknown): EvalResults {
  const parsed = EvalResultsSchema.safeParse(value);
  if (!parsed.success) {
    const issues = formatIssues(parsed.error.issues);
    throw new InputError(`Invalid eval results: ${issues[0] ?? "unknown problem"}`, { issues });
  }
  return parsed.data;
}
