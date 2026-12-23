/**
 * The eval suite runner (ARCHITECTURE.md "Evals (P3)", DECISIONS P3-plan-04/06/09/10, P4-plan-15): every case goes
 * through the unchanged reviewer of the run's mode (`createExampleSource` -> `runAgentReview` for `single-agent`, or
 * `runMultiAgentReview` with no sandbox for `multi-agent`, exactly like the demo), is scored with `scoreCase`, and the
 * run becomes one validated `EvalResults`.
 *
 * - `runEvalCase` reviews one case and reports `done` (findings, usage, stop reason, steps, model, harness latency) or
 *   `error` (the error code). Budget refusals and caller aborts are rethrown, because they stop the whole suite. In
 *   multi-agent mode the scored findings are the ones the verifier kept, and `done` also carries what the merge step
 *   and the verifier changed (the merged set before the verifier is scored too, as the case's `verification`).
 * - `runEvalSuite` wraps the provider once with the budget guard, runs the cases sequentially, meters each case's
 *   spend, marks the cases a budget refusal or an abort prevented as `skipped`, aggregates the numbers and validates
 *   the result with `EvalResultsSchema` before returning it.
 *
 * Bias: nothing model-facing names a case. The source label is the PR title (no `label` is passed), the run id is
 * `eval-<n>` (never the case id), and the answer key is used only for scoring, after the review. The bias guard in
 * run.test.ts checks every request of every case in both modes (agent turns, specialist turns and verifier calls).
 *
 * No I/O and no SDK: cases come in already loaded (`loadEvalCases`, Node-only) and results go out as data (the
 * results writer decides where they are stored).
 */
import { runMultiAgentReview, type MultiAgentOutcome } from "../agent/multi-agent";
import { runAgentReview, type AgentClock } from "../agent/run-agent";
import { resolveAgentLimits, type AgentLimits, type AgentOutcome, type AgentStopReason } from "../agent/types";
import { createExampleSource } from "../demo/source";
import { ConfigError, formatIssues, InputError, toErrorInfo } from "../errors";
import { getModelPrice, ModelPriceSchema, type ModelPrice } from "../llm/pricing";
import type { LLMProvider, TokenUsage } from "../llm/types";
import type { FindingWithId } from "../review/schema";
import { createBudgetedProvider, isBudgetExceededError } from "./budget";
import type { EvalCase } from "./cases";
import { aggregateResults, scoreCase, scoreVerification, toEvalFinding, type VerificationCounts } from "./match";
import { LINE_TOLERANCE, MATCHING_RULE_VERSION } from "./rules";
import {
  EVAL_COMMIT_PATTERN,
  EVAL_RESULTS_VERSION,
  EvalConfigSchema,
  evalConfigId,
  evalResultsId,
  parseEvalResults,
  SuiteSummarySchema,
  type EvalCaseResult,
  type EvalConfig,
  type EvalExpectedBug,
  type EvalMode,
  type EvalResults,
  type EvalSkipReason,
  type SuiteSummary,
} from "./schema";

const defaultClock: AgentClock = () => performance.now();
const defaultNow = (): Date => new Date();

/** The run id of the case at 0-based position `index` of a suite run: `eval-1`, `eval-2`, ... (never the case id). */
export function evalRunId(index: number): string {
  return `eval-${index + 1}`;
}

export interface RunEvalCaseOptions {
  /** The provider under test (the suite passes its budget-guarded wrapper). */
  provider: LLMProvider;
  /** Overrides of `DEFAULT_AGENT_LIMITS` (resolved with `resolveAgentLimits`). */
  limits?: Partial<AgentLimits> | null;
  /** Caller cancellation: an abort is rethrown, not reported as an `error` case. */
  signal?: AbortSignal;
  /** Monotonic clock in ms for the latency and the agent's wall-time limit; defaults to `performance.now()`. */
  now?: AgentClock;
  /** 0-based position in the suite, for the run id `eval-<index + 1>` (default 0). */
  index?: number;
  /**
   * How the reviewer runs (default `single-agent`): `runAgentReview`, or `runMultiAgentReview` with no sandbox
   * (proofs off: they are not scored, DECISIONS P4-plan-15).
   */
  mode?: EvalMode;
}

/** What the merge step and the verifier changed in a multi-agent review; the merged set is scored as `before`. */
export type EvalCaseVerificationRun = VerificationCounts & { beforeVerifier: FindingWithId[] };

/** How one case's review ended. */
export type EvalCaseRun =
  | {
      status: "done";
      findings: FindingWithId[];
      usage: TokenUsage;
      stopReason: AgentStopReason;
      steps: number;
      /** Model id the provider reported (the provider's configured model when it reported none). */
      model: string;
      /** Harness wall time for the case (source + review), whole milliseconds. */
      latencyMs: number;
      /** Multi-agent only: `findings` are the kept ones; this is what the merge step and the verifier removed. */
      verification?: EvalCaseVerificationRun;
    }
  | {
      status: "error";
      /** `toErrorInfo(error).code`, e.g. `provider_overloaded`; `internal_error` for an unexpected failure. */
      errorCode: string;
    };

/**
 * The merged set and counts of a multi-agent review: `merged` = the reported findings with a merge verdict (cross-agent
 * duplicates), the merged set = the rest (what the verifier checked), `dropped` = the verifier's drops. The kept
 * findings (`result.findings`) are what is scored.
 */
function verificationOf(outcome: MultiAgentOutcome): EvalCaseVerificationRun {
  const duplicates = new Set(
    outcome.verdicts
      .filter((verdict) => verdict.stage === "merge" && verdict.decision === "dropped")
      .map((verdict) => verdict.findingId),
  );
  const dropped = outcome.verdicts.filter((verdict) => verdict.stage === "verify" && verdict.decision === "dropped");
  return {
    reported: outcome.reported.length,
    merged: duplicates.size,
    dropped: dropped.length,
    beforeVerifier: outcome.reported.filter((finding) => !duplicates.has(finding.id)),
  };
}

/**
 * Reviews one case with the unchanged reviewer of `mode`: `createExampleSource(example, { maxFileBytes })` ->
 * `runAgentReview`, or `runMultiAgentReview` without a sandbox (run id `eval-<n>`, no label, so the source label is the
 * PR title; every model call, specialists and verifier alike, goes through `provider`). A review that ends returns
 * `done` (multi-agent: the kept findings plus `verification`); one that fails returns `error` with its error code. A
 * budget refusal (`BudgetExceededError`) and a caller abort are rethrown so the suite can stop.
 */
export async function runEvalCase(evalCase: EvalCase, options: RunEvalCaseOptions): Promise<EvalCaseRun> {
  const { provider, signal } = options;
  const mode = options.mode ?? "single-agent";
  const clock = options.now ?? defaultClock;
  const limits = resolveAgentLimits(options.limits);
  const startedAt = clock();
  const done = (outcome: AgentOutcome) => ({
    status: "done" as const,
    findings: outcome.result.findings,
    usage: outcome.usage,
    stopReason: outcome.stopReason,
    steps: outcome.steps,
    model: outcome.model,
    latencyMs: Math.max(0, Math.round(clock() - startedAt)),
  });
  try {
    const source = createExampleSource(evalCase.example, { maxFileBytes: limits.maxFileBytes });
    const review = { provider, source, limits, signal, runId: evalRunId(options.index ?? 0), now: clock };
    if (mode === "multi-agent") {
      const outcome = await runMultiAgentReview(review);
      return { ...done(outcome), verification: verificationOf(outcome) };
    }
    return done(await runAgentReview(review));
  } catch (error) {
    if (isBudgetExceededError(error) || signal?.aborted) throw error;
    return { status: "error", errorCode: toErrorInfo(error).code };
  }
}

export interface RunEvalSuiteOptions {
  /** The cases to run, in order (`loadEvalCases()`, or part of it with `subset: true`). */
  cases: readonly EvalCase[];
  /** The full suite (`summarizeSuite(await loadEvalCases())`), also for a subset run. */
  suite: SuiteSummary;
  /** The provider under test; wrapped once with the budget guard for the whole run. */
  provider: LLMProvider;
  /** Price of the provider's model (`getModelPrice`); callers refuse unpriced models before calling. */
  price: ModelPrice;
  /** The spend cap in USD (`parseEvalBudgetUsd`). */
  budgetUsd: number;
  /** How every case is reviewed (default `single-agent`); recorded in `config.mode` and the config id. */
  mode?: EvalMode;
  /** True for a run over part of the suite (never published). */
  subset?: boolean;
  /** Overrides of `DEFAULT_AGENT_LIMITS` for every case; the resolved limits are recorded in the config. */
  limits?: Partial<AgentLimits> | null;
  /** Caller cancellation: the case in progress and every later case are marked `skipped` / `aborted`. */
  signal?: AbortSignal;
  /** Wall clock for `createdAt` / `finishedAt`; defaults to `new Date()`. */
  now?: () => Date;
  /** Monotonic clock in ms for each case's latency and wall-time limit; defaults to `performance.now()`. */
  clock?: AgentClock;
  /** Git commit the run was made at (7-64 lowercase hex), if known. */
  commit?: string | null;
  /**
   * Progress: called once per case (including skipped ones), in order, with its result, its 0-based index and the
   * number of cases. Errors it throws are ignored so a failing reporter cannot lose a run's results.
   */
  onCase?: (result: EvalCaseResult, index: number, total: number) => void;
}

/** USD to 6 decimals (results convention); never negative. */
function roundUsd(value: number): number {
  return Math.max(0, Math.round(value * 1e6) / 1e6);
}

/** A planted bug as a result lists it (no explanation or evidence). */
function expectedBugs(evalCase: EvalCase): EvalExpectedBug[] {
  return evalCase.example.answerKey.bugs.map(({ id, file, startLine, endLine, category, severity, title }) => ({
    id,
    file,
    startLine,
    endLine,
    category,
    severity,
    title,
  }));
}

/** The fields every case result has, whatever its status. */
function caseHeader(evalCase: EvalCase) {
  const expected = expectedBugs(evalCase);
  return {
    id: evalCase.id,
    origin: evalCase.origin,
    languages: [...evalCase.example.languages],
    clean: expected.length === 0,
    expected,
  };
}

function doneResult(evalCase: EvalCase, run: Extract<EvalCaseRun, { status: "done" }>, cost: number): EvalCaseResult {
  return {
    ...caseHeader(evalCase),
    status: "done",
    skipReason: null,
    errorCode: null,
    stopReason: run.stopReason,
    steps: run.steps,
    latencyMs: run.latencyMs,
    costUsd: cost,
    usage: run.usage,
    model: run.model,
    findings: run.findings.map(toEvalFinding),
    ...scoreCase(run.findings, evalCase.example.answerKey),
    // Only multi-agent cases have the key, so single-agent results keep their exact shape.
    ...(run.verification === undefined
      ? {}
      : { verification: scoreVerification(run.verification, evalCase.example.answerKey) }),
  };
}

/** A failed review: no findings, so every planted bug is missed (scored like an empty review). */
function errorResult(evalCase: EvalCase, errorCode: string, cost: number): EvalCaseResult {
  return {
    ...caseHeader(evalCase),
    status: "error",
    skipReason: null,
    errorCode,
    stopReason: null,
    steps: null,
    latencyMs: null,
    costUsd: cost,
    usage: null,
    model: null,
    findings: [],
    ...scoreCase([], evalCase.example.answerKey),
  };
}

/** A case the budget or an abort prevented: not scored (no misses), only its partial spend if it had started. */
function skippedResult(evalCase: EvalCase, skipReason: EvalSkipReason, cost: number): EvalCaseResult {
  return {
    ...caseHeader(evalCase),
    status: "skipped",
    skipReason,
    errorCode: null,
    stopReason: null,
    steps: null,
    latencyMs: null,
    costUsd: cost,
    usage: null,
    model: null,
    findings: [],
    matches: [],
    missed: [],
    falsePositives: [],
    neutral: [],
    tp: 0,
    fp: 0,
    fn: 0,
  };
}

/** Rejects a run that could only end in invalid results, before anything is spent. */
function checkRun(options: RunEvalSuiteOptions, config: EvalConfig, subset: boolean): void {
  const { cases, suite, price, provider } = options;
  const commit = options.commit ?? null;
  const invalid = (what: string, issues: string[]): never => {
    throw new InputError(`Invalid eval run: ${what}: ${issues[0] ?? "invalid"}`, { issues });
  };

  if (cases.length === 0) invalid("cases", ["An eval run needs at least one case."]);
  const ids = new Set<string>();
  for (const { id } of cases) {
    if (ids.has(id)) invalid("cases", [`Case id "${id}" is listed twice.`]);
    ids.add(id);
  }

  const parsedPrice = ModelPriceSchema.safeParse(price);
  if (!parsedPrice.success) invalid("price", formatIssues(parsedPrice.error.issues));
  if (price.provider !== provider.id) {
    throw new ConfigError(`The price row is for provider "${price.provider}" but the run uses "${provider.id}".`);
  }
  // A real model's spend must be metered at its own price (its row, or the row it is a dated snapshot of).
  const listed = getModelPrice(provider.id, provider.model);
  if (provider.id !== "mock" && price.model !== provider.model && listed?.model !== price.model) {
    throw new ConfigError(`The price row is for model "${price.model}" but the run uses "${provider.model}".`);
  }

  const parsedConfig = EvalConfigSchema.safeParse(config);
  if (!parsedConfig.success) invalid("config", formatIssues(parsedConfig.error.issues));
  const parsedSuite = SuiteSummarySchema.safeParse(suite);
  if (!parsedSuite.success) invalid("suite", formatIssues(parsedSuite.error.issues));
  if (!subset && cases.length !== suite.caseCount) {
    invalid("cases", [
      `A full run covers every case of the suite (${suite.caseCount}), not ${cases.length}; set subset for part of it.`,
    ]);
  }
  if (subset && cases.length > suite.caseCount) {
    invalid("cases", [`A subset cannot have more cases (${cases.length}) than the suite (${suite.caseCount}).`]);
  }
  if (commit !== null && !EVAL_COMMIT_PATTERN.test(commit)) invalid("commit", ["commit must be a git commit id"]);
}

/**
 * Runs `cases` through the reviewer of `mode` and returns one validated `EvalResults`.
 *
 * The provider is wrapped once with `createBudgetedProvider` (so the cap covers the whole run, every specialist and
 * verifier call included) and the cases run sequentially with `DEFAULT_AGENT_LIMITS` unless `limits` overrides them.
 * Each case's `costUsd` is the meter's delta over that case, an errored or interrupted case's partial spend included.
 * A budget refusal marks that case and every later one `skipped` / `budget` (`stoppedReason: 'budget'`, no further
 * provider call); an abort marks the case in progress and the rest `skipped` / `aborted`. Done cases are scored with
 * `scoreCase` (multi-agent: the kept findings, plus `verification` for the merged set before the verifier), error
 * cases count their bugs as missed, and `aggregateResults` gives the totals (`totals.costUsd` = the meter's total;
 * multi-agent adds `totals.verification`). `simulated` comes from the provider. Throws `InputError` / `ConfigError`
 * before any call for a run that could not produce valid results (no cases, duplicate ids, a price row of another
 * provider or model, a full run that does not match `suite`, an invalid budget).
 */
export async function runEvalSuite(options: RunEvalSuiteOptions): Promise<EvalResults> {
  const { cases, provider, price, budgetUsd, signal, onCase } = options;
  const mode = options.mode ?? "single-agent";
  const subset = options.subset ?? false;
  const now = options.now ?? defaultNow;
  const clock = options.clock ?? defaultClock;
  const limits = resolveAgentLimits(options.limits);

  const config: EvalConfig = {
    id: evalConfigId(mode, provider.id, provider.model),
    mode,
    provider: provider.id,
    model: provider.model,
    limits,
    budgetUsd,
  };
  // Wrapping throws ConfigError for a budget that is not a finite number > 0; nothing is called yet.
  const budgeted = createBudgetedProvider(provider, { price, budgetUsd });
  checkRun(options, config, subset);

  const createdAt = now();
  const results: EvalCaseResult[] = [];
  let stoppedReason: EvalSkipReason | null = null;

  for (const [index, evalCase] of cases.entries()) {
    let result: EvalCaseResult;
    if (stoppedReason === null && signal?.aborted) stoppedReason = "aborted";
    if (stoppedReason !== null) {
      result = skippedResult(evalCase, stoppedReason, 0);
    } else {
      const spentBefore = budgeted.spentUsd();
      const caseCost = () => roundUsd(budgeted.spentUsd() - spentBefore);
      try {
        const run = await runEvalCase(evalCase, {
          provider: budgeted.provider,
          limits,
          signal,
          now: clock,
          index,
          mode,
        });
        result =
          run.status === "done"
            ? doneResult(evalCase, run, caseCost())
            : errorResult(evalCase, run.errorCode, caseCost());
      } catch (error) {
        if (isBudgetExceededError(error)) stoppedReason = "budget";
        else if (signal?.aborted) stoppedReason = "aborted";
        else throw error;
        result = skippedResult(evalCase, stoppedReason, caseCost());
      }
    }
    results.push(result);
    try {
      onCase?.(result, index, cases.length);
    } catch {
      // A progress reporter must not lose the run's results (same rule as run event sinks).
    }
  }

  // Never before createdAt, even if the wall clock was set back during the run.
  const finishedAt = new Date(Math.max(createdAt.getTime(), now().getTime()));
  const createdAtIso = createdAt.toISOString();

  return parseEvalResults({
    v: EVAL_RESULTS_VERSION,
    id: evalResultsId(createdAtIso, config.id),
    createdAt: createdAtIso,
    finishedAt: finishedAt.toISOString(),
    simulated: provider.simulated,
    subset,
    commit: options.commit ?? null,
    config,
    price: { ...price },
    suite: options.suite,
    matching: { version: MATCHING_RULE_VERSION, lineTolerance: LINE_TOLERANCE },
    complete: stoppedReason === null && !subset,
    stoppedReason,
    ...aggregateResults(results, { costUsd: budgeted.spentUsd(), mode }),
    cases: results,
  } satisfies EvalResults);
}
