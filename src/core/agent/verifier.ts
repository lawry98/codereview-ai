/**
 * The verifier runner of a multi-agent run (ARCHITECTURE.md "Multi-agent and verification (P4)", DECISIONS
 * P4-plan-05/06): one `generateStructured` call per merged finding (`finding_verdict`, no tools, at most `concurrency`
 * at a time) on the fenced finding, a numbered excerpt of its file and the file's diff hunk (verify-protocol.ts), and
 * exactly one `verdict { stage: "verify" }` per finding, emitted in id order whatever order the calls finish in.
 *
 * Limits: every model request goes to the `provider` passed in (so an eval budget wrapper and metering apply), and
 * its usage is charged to the run's `tokenPool` as soon as it returns (repair attempts and failed answers included).
 * Before each call the run deadline and the pool's remaining tokens are checked; a call also aborts when the deadline
 * passes. File reads go through the `source` passed in, which must be the run's cached, budgeted source (it is not
 * wrapped here).
 *
 * Fail-open (P4-plan-06): a finding the verifier could not judge is kept with a reason starting "Not verified: " (time
 * or tokens spent, no file/line, unreadable code, invalid output after the repair retry, any other `CoreError`). A
 * caller abort stops new calls and is rethrown; a `CoreError` with code `budget_exceeded` (the eval budget) is
 * rethrown; any other error (not a `CoreError`: a bug) is rethrown. After a rethrow no further verdict is emitted.
 *
 * Mock runs: the Mock answers these calls itself ("Simulated check ..." reasons, mock-verify.ts); reasons are passed
 * through unchanged (only cut to the event bound), so they stay labelled simulated. Nothing here reads case, gallery
 * or answer-key data.
 */
import { CoreError, OutputValidationError, ProviderError, SourceError } from "../errors";
import { MAX_VERDICT_REASON_CHARS, truncateText, type RunEmitter } from "../events";
import { addUsage, generateStructured } from "../llm/structured";
import type { LLMProvider, TokenUsage } from "../llm/types";
import type { FindingWithId } from "../review/schema";
import { isFileReadBudgetError } from "../source/cache";
import type { CodeSource } from "../source/types";
import { compareFindingIds } from "./merge";
import { totalTokens, type AgentClock } from "./run-agent";
import {
  buildVerifierSystemPrompt,
  buildVerifierUserPrompt,
  FINDING_VERDICT_FORMAT,
  FindingVerdictSchema,
  numberedExcerpt,
  selectDiffHunks,
  VERIFIER_MAX_OUTPUT_TOKENS,
  type FindingVerdictDecision,
} from "./verify-protocol";

/** Id of the verifier's step. */
export const VERIFY_STEP_ID = "verify";

/** Verifier calls in flight at once by default. */
export const DEFAULT_VERIFIER_CONCURRENCY = 4;

/** Start of the reason of every finding the verifier kept without judging it. */
export const NOT_VERIFIED_PREFIX = "Not verified: ";

/** Longest timer `setTimeout` accepts (about 24.8 days); longer deadlines are clamped to it. */
const MAX_TIMER_MS = 2_147_483_647;

/** Tokens the verifier and prover of one run may still spend (P4-plan-02). Shared by both stages. */
export interface TokenPool {
  /** Tokens left: the pool's total minus every charge. Can go negative when calls in flight overshoot it. */
  remaining(): number;
  /** Tokens charged so far. */
  used(): number;
  /** Charges one response's usage (input + output + cache reads and writes, as `maxTotalTokens` counts them). */
  charge(usage: TokenUsage): void;
}

/**
 * A token pool holding `total` tokens. NaN and negative totals mean 0; `Infinity` is an unbounded pool. A multi-agent
 * run creates it with the run's `maxTotalTokens` minus the specialists' actual usage.
 */
export function createTokenPool(total: number): TokenPool {
  const start = Math.max(0, total) || 0;
  let used = 0;
  return {
    remaining: () => start - used,
    used: () => used,
    charge(usage) {
      used += totalTokens(usage);
    },
  };
}

/** One finding's verifier verdict, as emitted in its `verdict` event. */
export interface VerifierVerdict {
  findingId: string;
  decision: FindingVerdictDecision;
  /** The model's reason, or `Not verified: ...` when the finding was kept without a usable answer; <= 500 chars. */
  reason: string;
  stage: "verify";
}

export interface VerifyFindingsOptions {
  /** Every verifier request goes to this provider (the eval harness's budgeted provider, in evals). */
  provider: LLMProvider;
  /** The run's cached, budgeted source (`cachedSource(..., { maxFileReads })`, shared by the whole run). */
  source: CodeSource;
  /** The merged findings to verify; each gets exactly one verdict, in id order (`compareFindingIds`). */
  findings: readonly FindingWithId[];
  /** Receives the `verify` step and the verdicts. */
  emitter: RunEmitter;
  /** Caller cancellation: no further call starts and the abort is rethrown. */
  signal?: AbortSignal;
  /** The verifier's deadline, in `now()` time: no call starts at or after it and a call in flight aborts at it. */
  deadlineAt: number;
  /** The run's clock (the one `deadlineAt` was computed with). */
  now: AgentClock;
  /** The run's remaining tokens; checked before each call and charged with every response's usage. */
  tokenPool: TokenPool;
  /** The run's `maxOutputTokens`; each call uses min(this, `VERIFIER_MAX_OUTPUT_TOKENS`). Positive integer. */
  maxOutputTokens: number;
  /** Most calls in flight at once (default 4). Positive integer. */
  concurrency?: number;
}

export interface VerifyFindingsResult {
  /** One verdict per finding, in id order. */
  verdicts: VerifierVerdict[];
  /** Usage of every verifier request, summed (also charged to the token pool). */
  usage: TokenUsage;
  /** Requests sent to the provider, repair retries included. */
  calls: number;
  /** Those of them that gave no answer: `usage` does not know what they used. */
  unansweredCalls: number;
  /** Model that served the last verifier response; null when no response was received. */
  model: string | null;
}

/** Why a finding was not sent to the verifier, or null when it may be. */
type LimitReason = string | null;

const REASON_TIME = `${NOT_VERIFIED_PREFIX}the run's time limit was reached.`;
const REASON_TOKENS = `${NOT_VERIFIED_PREFIX}the run's token budget is used up.`;
const REASON_NO_LOCATION = `${NOT_VERIFIED_PREFIX}the finding names no file and line to check.`;
const REASON_FILE_READ_BUDGET = `${NOT_VERIFIED_PREFIX}the run's file-read budget is used up, so the cited code could not be read.`;

/** Thrown by the metering view instead of sending a request (a repair retry) once the pool is spent; never escapes. */
class TokenPoolSpentError extends Error {
  constructor() {
    super("The run's token pool is used up.");
    this.name = "TokenPoolSpentError";
  }
}

/** What stops the whole run (caller abort, eval budget, a bug): the original error, rethrown unchanged. */
interface Fatal {
  fatal: unknown;
}

/** The step label: "Verifying 1 finding" / "Verifying N findings". */
export function verifyStepLabel(count: number): string {
  return `Verifying ${count} ${count === 1 ? "finding" : "findings"}`;
}

/**
 * Verifies `findings` (see the module comment). With none: no events, no calls. Otherwise emits `step_started {
 * stepId: "verify", kind: "verify" }`, then one `verdict { stage: "verify" }` per finding in id order.
 *
 * @throws the caller's abort error, a `CoreError` with code `budget_exceeded`, or any non-`CoreError` (after the
 *   calls already in flight settle; no verdict is emitted after it). `RangeError` for an invalid `concurrency`,
 *   `maxOutputTokens` or a NaN `deadlineAt` (programming errors).
 */
export async function verifyFindings(options: VerifyFindingsOptions): Promise<VerifyFindingsResult> {
  const { provider, source, emitter, signal, deadlineAt, now, tokenPool } = options;
  const concurrency = options.concurrency ?? DEFAULT_VERIFIER_CONCURRENCY;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }
  if (!Number.isSafeInteger(options.maxOutputTokens) || options.maxOutputTokens < 1) {
    throw new RangeError(`maxOutputTokens must be a positive integer, got ${options.maxOutputTokens}`);
  }
  if (Number.isNaN(deadlineAt)) throw new RangeError("deadlineAt must be a number, got NaN");
  const maxTokens = Math.min(options.maxOutputTokens, VERIFIER_MAX_OUTPUT_TOKENS);

  signal?.throwIfAborted();
  const findings = [...options.findings].sort((a, b) => compareFindingIds(a.id, b.id));
  let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let calls = 0;
  let unansweredCalls = 0;
  let model: string | null = null;
  if (findings.length === 0) return { verdicts: [], usage, calls, unansweredCalls, model };

  // Every request still goes to `provider`; this view only meters it (and charges the pool) as each response returns.
  // A repair retry is a request of its own, so the deadline and the pool are checked again before each one.
  const metered: LLMProvider = {
    id: provider.id,
    model: provider.model,
    simulated: provider.simulated,
    chat: async (req, opts) => {
      opts?.signal?.throwIfAborted();
      if (tokenPool.remaining() <= 0) throw new TokenPoolSpentError();
      calls += 1;
      unansweredCalls += 1;
      const response = await provider.chat(req, opts);
      unansweredCalls -= 1;
      usage = addUsage(usage, response.usage);
      tokenPool.charge(response.usage);
      model = response.model;
      return response;
    },
    stream: (req, opts) => provider.stream(req, opts),
  };
  const system = buildVerifierSystemPrompt();

  const limitReason = (): LimitReason => {
    if (deadlineAt - now() <= 0) return REASON_TIME;
    if (tokenPool.remaining() <= 0) return REASON_TOKENS;
    return null;
  };

  /** One finding's verdict, or the error that stops the run. */
  const verifyOne = async (finding: FindingWithId): Promise<VerifierVerdict | Fatal> => {
    const verdict = (decision: FindingVerdictDecision, reason: string): VerifierVerdict => ({
      findingId: finding.id,
      decision,
      reason: truncateText(reason, MAX_VERDICT_REASON_CHARS),
      stage: "verify",
    });
    if (signal?.aborted) return { fatal: signal.reason };
    const before = limitReason();
    if (before !== null) return verdict("kept", before);
    const path = finding.file;
    const line = finding.line;
    const endLine = finding.endLine;
    if (path === null || line === null) return verdict("kept", REASON_NO_LOCATION);

    const remaining = deadlineAt - now();
    const deadline = startDeadline(Math.min(remaining, MAX_TIMER_MS));
    const callSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    try {
      const file = await source.readFile(path, { signal: callSignal });
      const changed = await source.changedFiles({ signal: callSignal });
      const excerpt = { path: file.path, ...numberedExcerpt(file.content, line, endLine) };
      const hunk = selectDiffHunks(changed?.find((c) => c.path === file.path)?.patch, line, endLine);
      const user = buildVerifierUserPrompt({ finding, excerpt, hunk });
      // Calls in flight elsewhere may have spent the pool (or the time) while this file was read.
      const beforeCall = limitReason();
      if (beforeCall !== null) return verdict("kept", beforeCall);
      const result = await generateStructured({
        provider: metered,
        schema: FindingVerdictSchema,
        name: FINDING_VERDICT_FORMAT,
        system,
        messages: [{ role: "user", content: user }],
        maxTokens,
        signal: callSignal,
      });
      return verdict(result.value.decision, result.value.reason);
    } catch (error) {
      if (signal?.aborted) return { fatal: error };
      if (error instanceof CoreError && error.code === "budget_exceeded") return { fatal: error };
      if (deadline.signal.aborted) return verdict("kept", REASON_TIME);
      if (error instanceof TokenPoolSpentError) return verdict("kept", REASON_TOKENS);
      const reason = notVerifiedReason(error);
      return reason === null ? { fatal: error } : verdict("kept", reason);
    } finally {
      deadline.clear();
    }
  };

  const results: (VerifierVerdict | undefined)[] = new Array<VerifierVerdict | undefined>(findings.length);
  let next = 0;
  let emitted = 0;
  let fatal: Fatal | null = null;

  /** Emits every verdict whose predecessors are all emitted (so the events follow id order). */
  const flush = () => {
    for (let result = results[emitted]; fatal === null && result !== undefined; result = results[emitted]) {
      emitter.emit({ type: "verdict", ...result });
      emitted += 1;
    }
  };

  const worker = async (): Promise<void> => {
    while (fatal === null && next < findings.length) {
      const index = next;
      next += 1;
      try {
        const outcome = await verifyOne(findings[index]);
        if ("fatal" in outcome) {
          fatal ??= outcome;
        } else {
          results[index] = outcome;
          flush();
        }
      } catch (error) {
        // Only an emitter failure (a producer bug) gets here; verifyOne reports its own errors.
        fatal ??= { fatal: error };
      }
    }
  };

  emitter.emit({
    type: "step_started",
    stepId: VERIFY_STEP_ID,
    label: verifyStepLabel(findings.length),
    kind: "verify",
  });
  await Promise.all(Array.from({ length: Math.min(concurrency, findings.length) }, worker));
  // `fatal` is assigned inside the workers; TypeScript cannot see that across the awaits.
  const stop = fatal as Fatal | null;
  if (stop !== null) throw stop.fatal;

  return { verdicts: results as VerifierVerdict[], usage, calls, unansweredCalls, model };
}

/** The fail-open reason for a failed verification, or null when the error must be rethrown (not a `CoreError`). */
function notVerifiedReason(error: unknown): string | null {
  if (isFileReadBudgetError(error)) return REASON_FILE_READ_BUDGET;
  if (error instanceof SourceError) return `${NOT_VERIFIED_PREFIX}the cited code could not be read (${error.code}).`;
  if (error instanceof OutputValidationError) {
    return `${NOT_VERIFIED_PREFIX}the verifier's answer did not match the verdict format after a retry (${error.code}).`;
  }
  if (error instanceof ProviderError) return `${NOT_VERIFIED_PREFIX}the AI provider call failed (${error.code}).`;
  if (error instanceof CoreError) return `${NOT_VERIFIED_PREFIX}verification failed (${error.code}).`;
  return null;
}

/** A signal that aborts after `ms` milliseconds (the verifier's remaining time). Call `clear` when the call ends. */
function startDeadline(ms: number): { signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException("The verifier reached the run's time limit.", "TimeoutError"));
  }, ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}
