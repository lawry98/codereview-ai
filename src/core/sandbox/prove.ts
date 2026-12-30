/**
 * The sandbox proof flow (DECISIONS P4-plan-12): for up to `limits.maxProofs` kept critical/warning findings in
 * JS/TS/Python files, ask the prover (one `generateStructured` call through the passed provider) for a failing test
 * plus minimal edits, run the test in a fresh sandbox (`repro`), and when it failed with an exit code apply the edits
 * and run it again (`fix`).
 *
 * Safety: PR code and the model-written test only ever run inside the injected `SandboxProvider`; the argv always
 * comes from `testCommand` (never plan text); the finding and workspace reach the model only fenced
 * (`buildProverUserPrompt`); test output is redacted (`redactText`) and truncated before it is emitted. Every sandbox
 * failure becomes a `sandbox_result` with a fixed `error` text and empty output, so it can never read as a reproduced
 * bug and never becomes a run error. Only a caller abort and a `budget_exceeded` error are rethrown (after the
 * sandbox is disposed). Every sandbox is disposed.
 *
 * Limits: before each finding the run deadline and the run's token pool are checked; before each prover call the
 * pool must cover a pessimistic estimate of the request plus its output cap. Prover usage is charged to the pool as
 * each response arrives (repair retries and failed attempts included).
 */
import { compareFindingIds } from "../agent/merge";
import type { TokenPool } from "../agent/verifier";
import { CoreError } from "../errors";
import { estimateRequestTokens } from "../evals/budget";
import {
  MAX_SANDBOX_OUTPUT_CHARS,
  MAX_SANDBOX_TEST_CODE_CHARS,
  truncateText,
  type RunEmitter,
  type SandboxLanguage,
} from "../events";
import { addUsage, generateStructured } from "../llm/structured";
import type { ChatRequest, LLMProvider, Message, TokenUsage } from "../llm/types";
import type { FindingWithId, Severity } from "../review/schema";
import { redactText } from "../runs/sanitize";
import { normaliseSourcePath } from "../source/paths";
import type { CodeSource } from "../source/types";
import {
  buildProverSystemPrompt,
  buildProverUserPrompt,
  PROVER_MAX_OUTPUT_TOKENS,
  SANDBOX_PLAN_FORMAT,
  SandboxPlanSchema,
  validateSandboxPlan,
  type SandboxPlan,
  type ValidSandboxPlan,
} from "./protocol";
import { runtimeFor, sandboxLanguageOf, testCommand } from "./runtimes";
import {
  DEFAULT_SANDBOX_LIMITS,
  sandboxErrorMessage,
  sandboxProofStatus,
  type Sandbox,
  type SandboxCommandResult,
  type SandboxFile,
  type SandboxLimits,
  type SandboxProof,
  type SandboxProvider,
  type SandboxRunOutcome,
} from "./types";
import { applyEdits, buildSandboxWorkspace } from "./workspace";

/** `not_testable` reason when the run's deadline passed before (or while) a finding's proof was prepared. */
export const PROOF_TIME_LIMIT_REASON = "The run's time limit was reached before this finding could be proven.";
/** `not_testable` reason when the run's token pool was spent before a finding's turn. */
export const PROOF_TOKENS_SPENT_REASON = "The run's token budget is used up, so this finding was not proven.";
/** `not_testable` reason when the pool cannot cover the prover call for this finding. */
export const PROOF_TOKENS_LOW_REASON =
  "The run's remaining token budget is too small for a sandbox proof of this finding.";
/** `not_testable` reason when the finding's file is not in the workspace (unreadable, too large or binary). */
export const PROOF_NO_FILE_REASON = "The finding's file could not be copied into the sandbox workspace.";
/** Proof `reason` when the repro failed but the deadline passed before the fix run. */
export const PROOF_FIX_TIME_LIMIT_REASON = "The run's time limit was reached before the fix could be tested.";
/** `sandbox_result.error` when the run's deadline cut a sandbox step short (not a sandbox failure). */
export const SANDBOX_DEADLINE_ERROR_MESSAGE = "The run's time limit was reached during the sandbox step.";

/** `not_testable` reason when the prover call failed with a core error (named by its code, never its message). */
export function proverFailureReason(code: string): string {
  return `The prover gave no usable plan (${code}).`;
}

/**
 * The run's shared token pool: the part of the verifier's `TokenPool` (agent/verifier.ts) the prover uses, so the
 * multi-agent run passes the pool the verifier charged unchanged.
 */
export type ProofTokenPool = Pick<TokenPool, "remaining" | "charge">;

export interface RunSandboxProofsOptions {
  /** Every prover call goes through this provider (already wrapped by the eval budget meter when there is one). */
  provider: LLMProvider;
  /** Creates one fresh sandbox per proof. */
  sandbox: SandboxProvider;
  /** The run's cached, file-read-budgeted source. */
  source: CodeSource;
  /** The kept findings (candidates are chosen from them). */
  findings: readonly FindingWithId[];
  emitter: RunEmitter;
  /** Caller abort: rethrown (after the sandbox is disposed). */
  signal?: AbortSignal;
  /** End of the sandbox stage, on the `now` clock (ms). */
  deadlineAt: number;
  /** Monotonic clock in ms. Defaults to `Date.now`. */
  now?: () => number;
  /** The run's remaining token pool, checked before each finding and each prover call, charged per response. */
  tokenPool: ProofTokenPool;
  limits?: SandboxLimits;
  /** The run's per-turn output cap; the prover gets at most `PROVER_MAX_OUTPUT_TOKENS`. */
  maxOutputTokens: number;
}

export interface SandboxProofsResult {
  /** One per candidate, in candidate order (skipped candidates are `not_testable` with a reason). */
  proofs: SandboxProof[];
  /** Usage of every prover request (repair retries and failed attempts included). */
  usage: TokenUsage;
  /** Prover requests made to the provider (repair retries and failed requests included). */
  calls: number;
  /** Those of them that gave no answer: `usage` does not know what they used. */
  unansweredCalls: number;
}

export interface ProofCandidate {
  finding: FindingWithId;
  language: SandboxLanguage;
  /** The finding's file, normalised (as the workspace names it). */
  path: string;
}

const PROVABLE_SEVERITY_RANK: Partial<Record<Severity, number>> = { critical: 0, warning: 1 };

/** Longest delay `setTimeout` accepts; longer ones fire at once. */
const MAX_TIMER_MS = 2_147_483_647;

function safePath(path: string): string | null {
  try {
    return normaliseSourcePath(path);
  } catch {
    return null;
  }
}

/**
 * The findings to prove: severity critical or warning, a valid file path whose language a sandbox runs
 * (`sandboxLanguageOf`), ordered by severity then id (`compareFindingIds`), at most `maxProofs` (floored; NaN or
 * negative is 0).
 */
export function selectProofCandidates(findings: readonly FindingWithId[], maxProofs: number): ProofCandidate[] {
  const max = Math.max(0, Math.floor(maxProofs)) || 0;
  const entries: (ProofCandidate & { rank: number; index: number })[] = [];
  for (const [index, finding] of findings.entries()) {
    const rank = PROVABLE_SEVERITY_RANK[finding.severity];
    if (rank === undefined || finding.file === null) continue;
    const path = safePath(finding.file);
    const language = path === null ? null : sandboxLanguageOf(path);
    if (path === null || language === null) continue;
    entries.push({ finding, language, path, rank, index });
  }
  entries.sort((a, b) => a.rank - b.rank || compareFindingIds(a.finding.id, b.finding.id) || a.index - b.index);
  return entries.slice(0, max).map(({ finding, language, path }) => ({ finding, language, path }));
}

function isBudgetExceeded(error: unknown): boolean {
  return error instanceof CoreError && error.code === "budget_exceeded";
}

function notTestable(findingId: string, reason: string): SandboxProof {
  return { findingId, status: "not_testable", reason };
}

/** A non-negative, finite duration (an adapter bug must not make the event invalid). */
function duration(ms: number): number {
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** Sees every prover response of the passed provider: sums usage and requests and charges the pool. */
function meterProver(provider: LLMProvider, pool: ProofTokenPool) {
  const state = { usage: { inputTokens: 0, outputTokens: 0 } as TokenUsage, calls: 0, unansweredCalls: 0 };
  const metered: LLMProvider = {
    id: provider.id,
    get model() {
      return provider.model;
    },
    simulated: provider.simulated,
    async chat(req, opts) {
      state.calls += 1;
      state.unansweredCalls += 1;
      const response = await provider.chat(req, opts);
      state.unansweredCalls -= 1;
      state.usage = addUsage(state.usage, response.usage);
      pool.charge(response.usage);
      return response;
    },
    stream: (req, opts) => provider.stream(req, opts),
  };
  return { provider: metered, state };
}

function startDeadline(ms: number): { signal: AbortSignal; clear(): void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException("The sandbox stage reached the run's time limit.", "TimeoutError")),
    Math.min(Math.max(0, ms), MAX_TIMER_MS),
  );
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

/**
 * Proves up to `limits.maxProofs` kept findings (`selectProofCandidates`). Per candidate: stop when the deadline has
 * passed or the pool is spent (that and every later candidate is `not_testable`); build the workspace; skip when
 * the finding's file is not in it or the pool cannot cover the prover call; call the prover; a declined or invalid
 * plan is `not_testable` with no events. Otherwise emit `step_started` (`sandbox-<id>`), create one sandbox, write
 * the workspace and the test, run `testCommand` (`sandbox_result` repro) and, only when it failed with an exit code
 * and no timeout, apply the edits, write the changed files and rerun (`sandbox_result` fix). The sandbox is always
 * disposed. Caller aborts and `budget_exceeded` are rethrown; non-core prover errors (bugs) are rethrown too.
 */
export async function runSandboxProofs(options: RunSandboxProofsOptions): Promise<SandboxProofsResult> {
  const { findings, signal, deadlineAt, tokenPool } = options;
  const now = options.now ?? Date.now;
  const limits = options.limits ?? DEFAULT_SANDBOX_LIMITS;
  const meter = meterProver(options.provider, tokenPool);
  const context: ProofContext = { ...options, now, limits, provider: meter.provider };

  const proofs: SandboxProof[] = [];
  const candidates = selectProofCandidates(findings, limits.maxProofs);
  for (const [index, candidate] of candidates.entries()) {
    signal?.throwIfAborted();
    const stop =
      now() >= deadlineAt ? PROOF_TIME_LIMIT_REASON : tokenPool.remaining() <= 0 ? PROOF_TOKENS_SPENT_REASON : null;
    if (stop !== null) {
      for (const rest of candidates.slice(index)) proofs.push(notTestable(rest.finding.id, stop));
      break;
    }
    proofs.push(await proveCandidate(candidate, context));
  }
  return { proofs, ...meter.state };
}

type ProofContext = Omit<RunSandboxProofsOptions, "now" | "limits"> & {
  now: () => number;
  limits: SandboxLimits;
};

async function proveCandidate(candidate: ProofCandidate, context: ProofContext): Promise<SandboxProof> {
  const { finding, language, path } = candidate;
  const { provider, source, signal, deadlineAt, now, tokenPool, limits } = context;
  const deadline = startDeadline(deadlineAt - now());
  const stepSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const timeUp = () => !signal?.aborted && (deadline.signal.aborted || now() >= deadlineAt);

  try {
    let workspace: SandboxFile[];
    try {
      workspace = await buildSandboxWorkspace(source, { finding: { file: path }, limits, signal: stepSignal });
    } catch (error) {
      if (timeUp()) return notTestable(finding.id, PROOF_TIME_LIMIT_REASON);
      throw error;
    }
    if (!workspace.some((file) => file.path === path)) return notTestable(finding.id, PROOF_NO_FILE_REASON);

    const maxTokens = Math.min(context.maxOutputTokens, PROVER_MAX_OUTPUT_TOKENS);
    const system = buildProverSystemPrompt(language);
    const messages: Message[] = [
      { role: "user", content: buildProverUserPrompt({ finding, files: workspace, language }) },
    ];
    const request: ChatRequest = {
      system,
      messages,
      maxTokens,
      responseFormat: { name: SANDBOX_PLAN_FORMAT, schema: SandboxPlanSchema },
    };
    if (tokenPool.remaining() < estimateRequestTokens(request) + maxTokens) {
      return notTestable(finding.id, PROOF_TOKENS_LOW_REASON);
    }
    if (timeUp()) return notTestable(finding.id, PROOF_TIME_LIMIT_REASON);

    let plan: SandboxPlan;
    try {
      const result = await generateStructured({
        provider,
        schema: SandboxPlanSchema,
        name: SANDBOX_PLAN_FORMAT,
        system,
        messages,
        maxTokens,
        signal: stepSignal,
      });
      plan = result.value;
    } catch (error) {
      if (signal?.aborted || isBudgetExceeded(error)) throw error;
      if (timeUp()) return notTestable(finding.id, PROOF_TIME_LIMIT_REASON);
      if (error instanceof CoreError) return notTestable(finding.id, proverFailureReason(error.code));
      throw error;
    }

    const validation = validateSandboxPlan(plan, { language, workspace });
    if (!validation.ok) return notTestable(finding.id, validation.reason);
    signal?.throwIfAborted();
    if (timeUp()) return notTestable(finding.id, PROOF_TIME_LIMIT_REASON);

    return await runProof({ candidate, plan: validation.plan, workspace, context, stepSignal, timeUp });
  } finally {
    deadline.clear();
  }
}

interface RunProofInput {
  candidate: ProofCandidate;
  plan: ValidSandboxPlan;
  workspace: SandboxFile[];
  context: ProofContext;
  stepSignal: AbortSignal;
  timeUp: () => boolean;
}

async function runProof({
  candidate,
  plan,
  workspace,
  context,
  stepSignal,
  timeUp,
}: RunProofInput): Promise<SandboxProof> {
  const { finding, language } = candidate;
  const { sandbox, emitter, signal, deadlineAt, now, limits } = context;
  const argv = testCommand(language, plan.testPath);
  const meta = {
    language,
    command: argv.join(" "),
    testPath: plan.testPath,
    testCode: truncateText(redactText(plan.testCode, []), MAX_SANDBOX_TEST_CODE_CHARS),
  };
  const timeoutMs = () => Math.max(1, Math.min(limits.commandTimeoutMs, deadlineAt - now()));

  /** Runs one sandbox step; any failure that is not a caller abort or `budget_exceeded` becomes an `error` run. */
  const step = async (run: () => Promise<SandboxCommandResult>): Promise<SandboxRunOutcome> => {
    const startedAt = now();
    try {
      const result = await run();
      return {
        passed: result.exitCode === 0,
        exitCode: result.exitCode,
        output: truncateText(redactText(result.output, []), MAX_SANDBOX_OUTPUT_CHARS),
        durationMs: duration(result.durationMs),
        ...meta,
        timedOut: result.timedOut,
      };
    } catch (error) {
      if (signal?.aborted || isBudgetExceeded(error)) throw error;
      return {
        passed: false,
        exitCode: null,
        output: "",
        durationMs: duration(now() - startedAt),
        ...meta,
        timedOut: false,
        error: timeUp() ? SANDBOX_DEADLINE_ERROR_MESSAGE : sandboxErrorMessage(error),
      };
    }
  };

  emitter.emit({
    type: "step_started",
    stepId: `sandbox-${finding.id}`,
    label: `Sandbox proof for ${finding.id}`,
    kind: "sandbox",
  });

  const held: { box: Sandbox | null } = { box: null };
  try {
    const repro = await step(async () => {
      const box = await sandbox.create({ runtime: runtimeFor(language), limits, signal: stepSignal });
      held.box = box;
      await box.writeFiles([...workspace, { path: plan.testPath, content: plan.testCode }], { signal: stepSignal });
      return box.run(argv, { timeoutMs: timeoutMs(), signal: stepSignal });
    });
    emitter.emit({ type: "sandbox_result", findingId: finding.id, phase: "repro", ...repro });

    let fix: SandboxRunOutcome | undefined;
    let reason: string | undefined;
    const box = held.box;
    if (box !== null && repro.exitCode !== null && repro.exitCode !== 0 && !repro.timedOut && !repro.error) {
      const applied = applyEdits(workspace, plan.edits);
      if (!applied.ok) {
        reason = `The fix could not be applied: ${applied.reason}`;
      } else if (timeUp()) {
        reason = PROOF_FIX_TIME_LIMIT_REASON;
      } else {
        fix = await step(async () => {
          await box.writeFiles(applied.changed, { signal: stepSignal });
          return box.run(argv, { timeoutMs: timeoutMs(), signal: stepSignal });
        });
        emitter.emit({ type: "sandbox_result", findingId: finding.id, phase: "fix", ...fix });
      }
    }

    const proof: SandboxProof = { findingId: finding.id, status: sandboxProofStatus(repro, fix), repro };
    if (fix !== undefined) proof.fix = fix;
    if (reason !== undefined) proof.reason = reason;
    return proof;
  } finally {
    await disposeQuietly(held.box);
  }
}

/** `dispose` never throws by contract; a broken adapter still must not turn a proof into a run error. */
async function disposeQuietly(box: Sandbox | null): Promise<void> {
  if (box === null) return;
  try {
    await box.dispose();
  } catch {
    // Ignored: the sandbox is gone or unreachable either way.
  }
}
