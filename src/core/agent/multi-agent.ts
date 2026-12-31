/**
 * The multi-agent orchestrator (P4; ARCHITECTURE.md "Multi-agent and verification", DECISIONS P4-plan-02..08):
 * `runMultiAgentReview` is the multi-agent counterpart of `runAgentReview` and owns one run's event stream.
 *
 * Flow: source step (same label rules as `runAgentReview`) -> one `runAgentLoop` per specialist, all started together
 * on one emitter (`stepPrefix` `<id>/`, `agent: <id>`, the specialist's `focus`, a scoped view of one shared finding
 * collector) -> `mergeFindings` (step `merge`, one `verdict { dropped, stage: "merge" }` per duplicate) ->
 * `verifyFindings` on the kept set (step `verify`, one `verdict { stage: "verify" }` each) -> with an injected
 * `sandbox`, `runSandboxProofs` on the verifier's kept set (per proof: step `sandbox-<id>`, `sandbox_result repro`,
 * optional `sandbox_result fix`) -> exactly one `done`. Every reported finding ends with exactly one verdict. With no
 * finding there is no merge, verify or sandbox step.
 *
 * Limits stay per run (P4-plan-02): the source is wrapped once with the run's `maxFileReads` budget and shared by
 * every specialist and the verifier (each loop's own re-wrap with the same value is a no-op; no specialist gets a
 * smaller `maxFileReads`, which would tighten the shared budget); findings share one collector cap; each specialist
 * gets its token and wall-time share from `splitRunLimits`; the verifier and then the prover draw on one token pool
 * (the run's tokens minus the specialists' actual usage, charged by both), the verifier until the run deadline, or
 * until 75% of it when a sandbox stage follows, the sandbox stage until the run deadline. Steps and tool calls stay per
 * loop; `done.usage` and `done.steps` include every verifier and prover call.
 *
 * Sandbox (P4-plan-11/12): the `SandboxProvider` is injected by the surface (`resolveSandbox` in `sandbox/detect.ts`);
 * nothing here detects, constructs or configures one. Without it (`null`/absent) there is no sandbox stage and
 * `done.sandbox` is `off`; with it `done.sandbox` is its kind even when no finding is a proof candidate (then no
 * sandbox is created). Every sandbox-step failure becomes a `sandbox_result` with a fixed `error` text inside
 * `runSandboxProofs`, never a run error, and every sandbox it creates is disposed there.
 *
 * Errors: the first specialist loop to throw aborts its siblings; the run emits one `error` and rethrows that error
 * unchanged (a `BudgetExceededError` stays one). A caller abort, a source failure or an error the verifier or the
 * proof stage rethrows (abort, `budget_exceeded`, a bug) ends the run the same way. Every model call (specialists,
 * verifier, prover) goes to the `provider` passed in, so an eval budget wrapper and metering see all of them; nothing
 * here constructs a provider.
 *
 * The `done` summary is deterministic, counts only, and says "Simulated" for a simulated provider. Nothing here reads
 * case, gallery or answer-key data: the only model-facing text added is the core-written specialist focus (the
 * verifier and prover prompts are core constants plus fenced run data).
 */
import { InputError, toErrorInfo } from "../errors";
import {
  createRunEmitter,
  MAX_VERDICT_REASON_CHARS,
  truncateText,
  type DoneSandbox,
  type RunEmitter,
  type VerdictStage,
} from "../events";
import { runCostUsd } from "../llm/pricing";
import { addUsage } from "../llm/structured";
import type { LLMProvider, TokenUsage } from "../llm/types";
import type { FindingWithId } from "../review/schema";
import { runSandboxProofs, type SandboxProofsResult } from "../sandbox/prove";
import type { SandboxProof, SandboxProvider } from "../sandbox/types";
import { cachedSource } from "../source/cache";
import type { CodeSource } from "../source/types";
import { createFindingCollector, scoreFromFindings, type FindingCollector } from "./findings";
import { mergeFindings } from "./merge";
import {
  knownFileCheck,
  runAgentLoop,
  SOURCE_STEP_ID,
  totalTokens,
  type AgentClock,
  type RunAgentReviewOptions,
} from "./run-agent";
import { isSpecialistId, SPECIALISTS, splitRunLimits, type Specialist, type SpecialistId } from "./specialists";
import {
  resolveAgentLimits,
  type AgentLimits,
  type AgentLoopResult,
  type AgentOutcome,
  type AgentStopReason,
} from "./types";
import { createTokenPool, verifyFindings, type VerifyFindingsResult } from "./verifier";

/** Step id of the merge step. */
export const MERGE_STEP_ID = "merge";

/** Label of the merge step. */
export const MERGE_STEP_LABEL = "Merging specialist findings";

export interface RunMultiAgentReviewOptions extends RunAgentReviewOptions {
  /**
   * The specialists to run (default: the whole roster). They always run in roster order (`SPECIALIST_IDS`); repeats
   * are ignored. An empty list or an unknown id ends the run with an `InputError` before any source or model call.
   */
  specialists?: readonly SpecialistId[] | null;
  /**
   * The sandbox for proofs, injected by the surface (`resolveSandbox`); `null`/absent turns the sandbox stage off
   * (`done.sandbox: "off"`). Core never detects or builds one itself.
   */
  sandbox?: SandboxProvider | null;
}

/** One finding's verdict, as emitted in its `verdict` event. */
export interface MultiAgentVerdict {
  findingId: string;
  decision: "kept" | "dropped";
  /** Fixed merge text, the verifier's reason, or `Not verified: ...`; <= 500 chars. */
  reason: string;
  stage: VerdictStage;
}

/**
 * The outcome of a multi-agent review. `result.findings` holds the kept findings (merged and verified, id order) and
 * `result.improvedCode` is null; `reported` holds every finding the specialists reported (id order); `verdicts` holds
 * one verdict per reported finding, in event order (merge verdicts, then verify verdicts, each in id order); `proofs`
 * holds one proof per sandbox candidate (empty without a sandbox or a candidate) and `sandbox` is the injected
 * provider's kind, or `off` without one.
 */
export type MultiAgentOutcome = AgentOutcome & {
  mode: "multi-agent";
  reported: FindingWithId[];
  verdicts: MultiAgentVerdict[];
  proofs: SandboxProof[];
  sandbox: DoneSandbox;
};

/** The counts of a multi-agent run's `done` summary. */
export interface MultiAgentSummaryCounts {
  simulated: boolean;
  /** Specialists that ran. */
  specialists: number;
  /** Findings the specialists reported. */
  reported: number;
  /** Findings dropped as duplicates by the merge step. */
  merged: number;
  /** Findings the verifier kept (judged or not). */
  kept: number;
  /** Findings the verifier dropped. */
  dropped: number;
}

const ZERO_USAGE: TokenUsage = Object.freeze({ inputTokens: 0, outputTokens: 0 });

const defaultClock: AgentClock = () => performance.now();

/**
 * The deterministic `done` summary (P4-plan-08), e.g. "Simulated multi-agent review: 4 specialists reported 9
 * findings; 3 merged as duplicates; the verifier kept 5 and dropped 1." ("Simulated ..." iff `simulated`).
 */
export function multiAgentSummary(counts: MultiAgentSummaryCounts): string {
  const lead = counts.simulated ? "Simulated multi-agent review" : "Multi-agent review";
  const specialists = plural(counts.specialists, "specialist", "specialists");
  const reported = plural(counts.reported, "finding", "findings");
  const merged = `${counts.merged} merged as ${counts.merged === 1 ? "a duplicate" : "duplicates"}`;
  return (
    `${lead}: ${specialists} reported ${reported}; ${merged}; ` +
    `the verifier kept ${counts.kept} and dropped ${counts.dropped}.`
  );
}

/** The run's stop reason: `finished` when every loop finished, else the first other reason in roster order. */
export function multiAgentStopReason(loops: readonly Pick<AgentLoopResult, "stopReason">[]): AgentStopReason {
  return loops.find((loop) => loop.stopReason !== "finished")?.stopReason ?? "finished";
}

/**
 * The roster entries to run, in roster order. `null`/`undefined` means the whole roster.
 *
 * @throws InputError for an empty list or an id that is not a specialist id.
 */
export function resolveSpecialists(ids?: readonly string[] | null): Specialist[] {
  if (ids === undefined || ids === null) return [...SPECIALISTS];
  const unknown = ids.filter((id) => !isSpecialistId(id));
  if (ids.length === 0 || unknown.length > 0) {
    throw new InputError("Invalid specialists.", {
      issues: [`specialists: Choose one or more of ${SPECIALISTS.map((entry) => entry.id).join(", ")}`],
    });
  }
  return SPECIALISTS.filter((entry) => ids.includes(entry.id));
}

/**
 * Reviews a whole target with parallel specialists, a merge step and the verifier, and owns its event stream (see the
 * module comment). Exactly one terminal event per run: `done` (mode `multi-agent`, sandbox = the injected provider's
 * kind or `off`) or `error`, after which the error is rethrown unchanged.
 */
export async function runMultiAgentReview(options: RunMultiAgentReviewOptions): Promise<MultiAgentOutcome> {
  const { provider, signal } = options;
  const sandbox = options.sandbox ?? null;
  const sandboxKind: DoneSandbox = sandbox === null ? "off" : sandbox.kind;
  const now = options.now ?? defaultClock;
  const startedAt = now();
  const runId = options.runId ?? globalThis.crypto.randomUUID();
  const sink = options.emit;
  const emitter = createRunEmitter(runId, (event) => {
    try {
      sink?.(event);
    } catch {
      // Sinks must not throw (see RunEventSink); a failing consumer (e.g. a closed stream) must not fail the run.
    }
  });
  let terminalEmitted = false;

  try {
    const roster = resolveSpecialists(options.specialists);
    const limits = resolveAgentLimits(options.limits);
    // Wrapped once per run: every specialist and the verifier share this source, its cache and its file-read budget.
    const source = cachedSource(options.source, { maxFileReads: limits.maxFileReads });
    const emitSourceStep = (label: string) =>
      emitter.emit({ type: "step_started", stepId: SOURCE_STEP_ID, label: `Fetching ${label}`, kind: "tool" });

    const presetLabel = options.label?.trim() || null;
    if (presetLabel) emitSourceStep(presetLabel);
    signal?.throwIfAborted();
    const info = await source.info({ signal });
    if (!presetLabel) emitSourceStep(info.label);
    // Loaded here so a failing source surfaces in the source step; the loops read the cached value.
    await source.changedFiles({ signal });

    const split = splitRunLimits(limits, roster.length, { sandbox: sandbox !== null });
    const collector = createFindingCollector({
      maxFindings: limits.maxFindings,
      isKnownFile: knownFileCheck(source, signal),
    });
    const loops = await runSpecialists({
      roster,
      provider,
      source,
      emitter,
      collector,
      limits: split.specialist,
      signal,
      now,
    });
    const specialistUsage = loops.reduce<TokenUsage>((sum, loop) => addUsage(sum, loop.usage), ZERO_USAGE);
    signal?.throwIfAborted();

    const reported = collector.list();
    const verdicts: MultiAgentVerdict[] = [];
    let kept: FindingWithId[] = [];
    let merged = 0;
    let verify: VerifyFindingsResult = { verdicts: [], usage: ZERO_USAGE, calls: 0, unansweredCalls: 0, model: null };
    let proofs: SandboxProofsResult = { proofs: [], usage: ZERO_USAGE, calls: 0, unansweredCalls: 0 };
    if (reported.length > 0) {
      const merge = mergeFindings(reported);
      emitter.emit({ type: "step_started", stepId: MERGE_STEP_ID, label: MERGE_STEP_LABEL, kind: "other" });
      for (const duplicate of merge.duplicates) {
        const verdict: MultiAgentVerdict = {
          findingId: duplicate.findingId,
          decision: "dropped",
          reason: truncateText(duplicate.reason, MAX_VERDICT_REASON_CHARS),
          stage: "merge",
        };
        emitter.emit({ type: "verdict", ...verdict });
        verdicts.push(verdict);
      }
      merged = merge.duplicates.length;

      // The run's tokens minus what the specialists actually spent (createTokenPool floors a negative rest at 0). The
      // verifier and the prover share this one pool: each charges it per response, so the prover sees what is left.
      const tokenPool = createTokenPool(limits.maxTotalTokens - totalTokens(specialistUsage));
      verify = await verifyFindings({
        provider,
        source,
        findings: merge.kept,
        emitter,
        signal,
        deadlineAt: startedAt + split.verifyEndMs,
        now,
        tokenPool,
        maxOutputTokens: limits.maxOutputTokensPerTurn,
      });
      verdicts.push(...verify.verdicts);
      const keptIds = new Set(verify.verdicts.filter((v) => v.decision === "kept").map((v) => v.findingId));
      kept = merge.kept.filter((finding) => keptIds.has(finding.id));

      if (sandbox !== null) {
        // Sandbox-step failures come back as proofs and `sandbox_result.error`; only a caller abort,
        // `budget_exceeded` or a bug is rethrown. No candidate -> no event and no sandbox created.
        proofs = await runSandboxProofs({
          provider,
          sandbox,
          source,
          findings: kept,
          emitter,
          signal,
          deadlineAt: startedAt + split.sandboxEndMs,
          now,
          tokenPool,
          maxOutputTokens: limits.maxOutputTokensPerTurn,
        });
      }
    }

    const summary = multiAgentSummary({
      simulated: provider.simulated,
      specialists: roster.length,
      reported: reported.length,
      merged,
      kept: kept.length,
      dropped: verify.verdicts.length - kept.length,
    });
    const overallScore = scoreFromFindings(kept);
    // The pool was charged inside the verifier and the proof stage; here their usage is only summed for `done`.
    const usage = addUsage(addUsage(specialistUsage, verify.usage), proofs.usage);
    const steps = loops.reduce((sum, loop) => sum + loop.steps, 0) + verify.calls + proofs.calls;
    const stopReason = multiAgentStopReason(loops);
    // The verifier's model (the prover reports none); without a verifier response, the last specialist in roster
    // order (deterministic).
    const model = verify.model ?? loops[loops.length - 1].model;
    const durationMs = Math.max(0, Math.round(now() - startedAt));
    // Every model that answered: one without a known price, or with another price, leaves the cost out.
    const costUsd = runCostUsd({
      provider: provider.id,
      simulated: provider.simulated,
      usage,
      unansweredCalls: [...loops, verify, proofs].reduce((sum, stage) => sum + stage.unansweredCalls, 0),
      models: [
        ...loops.map((loop) => loop.model),
        ...(verify.model === null ? [] : [verify.model]),
        ...(proofs.calls > 0 ? [provider.model] : []),
      ],
    });

    const outcome: MultiAgentOutcome = {
      runId,
      result: { summary, overallScore, findings: kept, improvedCode: null },
      usage,
      provider: provider.id,
      model,
      simulated: provider.simulated,
      durationMs,
      label: info.label,
      steps,
      stopReason,
      mode: "multi-agent",
      reported,
      verdicts,
      proofs: proofs.proofs,
      sandbox: sandboxKind,
    };
    emitter.emit({
      type: "done",
      summary,
      overallScore,
      findingCount: kept.length,
      usage,
      provider: provider.id,
      model,
      simulated: provider.simulated,
      durationMs,
      stopReason,
      steps,
      mode: "multi-agent",
      sandbox: sandboxKind,
      ...(costUsd === undefined ? {} : { costUsd }),
    });
    terminalEmitted = true;
    return outcome;
  } catch (error) {
    if (!terminalEmitted) {
      try {
        emitter.emit({ type: "error", ...toErrorInfo(error) });
      } catch {
        // Never let a failure to report the error replace the original error.
      }
    }
    throw error;
  }
}

interface RunSpecialistsOptions {
  roster: readonly Specialist[];
  provider: LLMProvider;
  /** The run's cached, budgeted source. */
  source: CodeSource;
  emitter: RunEmitter;
  /** The run's base collector; each loop gets `scoped(<id>)`. */
  collector: FindingCollector;
  /** Each specialist's limits (`splitRunLimits(...).specialist`). */
  limits: AgentLimits;
  signal?: AbortSignal;
  now: AgentClock;
}

/** What made the specialist stage fail: the first error a loop threw, rethrown unchanged. */
interface Failure {
  error: unknown;
}

/**
 * Starts one `runAgentLoop` per specialist at once and waits for all of them. The loops share a child signal linked to
 * the caller's: the first loop to throw aborts the others, which are left to settle (no dangling work), and then its
 * error is thrown. Results are in roster order.
 */
async function runSpecialists(options: RunSpecialistsOptions): Promise<AgentLoopResult[]> {
  const { roster, provider, source, emitter, collector, limits, signal, now } = options;
  const siblings = new AbortController();
  const loopSignal = signal ? AbortSignal.any([signal, siblings.signal]) : siblings.signal;
  let failure: Failure | null = null;

  const settled = await Promise.allSettled(
    roster.map((specialist) =>
      runAgentLoop({
        provider,
        source,
        emitter,
        findings: collector.scoped(specialist.id),
        limits,
        signal: loopSignal,
        focus: specialist.focus,
        stepPrefix: `${specialist.id}/`,
        agent: specialist.id,
        now,
      }).catch((error: unknown) => {
        if (failure === null) {
          failure = { error };
          siblings.abort(new DOMException("Another specialist failed, so this one was stopped.", "AbortError"));
        }
        throw error;
      }),
    ),
  );
  // `failure` is assigned inside the callbacks; TypeScript cannot see that across the await.
  const stop = failure as Failure | null;
  if (stop !== null) throw stop.error;
  return settled.map((result) => {
    if (result.status === "rejected") throw result.reason; // Unreachable: any rejection sets `failure`.
    return result.value;
  });
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
