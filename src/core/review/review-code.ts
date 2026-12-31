/**
 * The review engine for a single snippet. Every surface (web route, MCP server, CLI) calls `reviewCode`; none
 * of them builds prompts, parses model output or numbers findings itself.
 *
 * Event contract (Phase 0): invalid input emits only `error`; otherwise `step_started`, one `finding` per finding,
 * then `done`, or `error` as the last event when the review fails. The error is always rethrown after it is emitted.
 */
import { formatIssues, InputError, toErrorInfo } from "../errors";
import { createRunEmitter, type RunEventSink } from "../events";
import { runCostUsd } from "../llm/pricing";
import { generateStructured } from "../llm/structured";
import type { LLMProvider, ProviderId, TokenUsage } from "../llm/types";
import { buildReviewSystemPrompt, buildReviewUserPrompt } from "./prompt";
import { type FindingWithId, type ReviewResult, ReviewInputSchema, ReviewResultSchema, toFinding } from "./schema";

/** Name of the structured-output schema sent to providers. */
export const REVIEW_RESULT_FORMAT_NAME = "review_result";

/** Step id of the single review step emitted by `reviewCode`. */
export const REVIEW_STEP_ID = "review";

/** A validated review result whose findings carry their run-unique ids (`f1`, `f2`, ...). */
export type ReviewResultWithIds = Omit<ReviewResult, "findings"> & { findings: FindingWithId[] };

export interface ReviewOutcome {
  /** Id of this run; the same value is stamped on every emitted event. */
  runId: string;
  result: ReviewResultWithIds;
  /** Token usage summed over every provider call, including a repair retry. */
  usage: TokenUsage;
  provider: ProviderId;
  /** Model that served the final response. */
  model: string;
  /** True when the result comes from the Mock provider and must be labelled as simulated. */
  simulated: boolean;
  durationMs: number;
  /** What `usage` cost in USD at list price; absent when that is not known, and for simulated reviews. */
  costUsd?: number;
}

export interface ReviewCodeOptions {
  provider: LLMProvider;
  /** Receives the run's events in order. Errors thrown by the sink are ignored so they cannot break a review. */
  emit?: RunEventSink;
  signal?: AbortSignal;
  /** Run id stamped on events; defaults to a random UUID. */
  runId?: string;
}

/**
 * Reviews one snippet. `input` is untrusted and validated with `ReviewInputSchema` (`InputError` on failure).
 * Throws the provider's or the engine's typed error (`ProviderError`, `OutputValidationError`, ...) after emitting
 * an `error` event.
 */
export async function reviewCode(input: unknown, options: ReviewCodeOptions): Promise<ReviewOutcome> {
  const { provider, signal } = options;
  const startedAt = performance.now();
  const runId = options.runId ?? globalThis.crypto.randomUUID();
  const sink = options.emit;
  const emitter = createRunEmitter(runId, (event) => {
    try {
      sink?.(event);
    } catch {
      // Sinks must not throw (see RunEventSink); a failing consumer (e.g. a closed stream) must not fail the review.
    }
  });
  const { emit } = emitter;

  try {
    const parsed = ReviewInputSchema.safeParse(input);
    if (!parsed.success) {
      const issues = formatIssues(parsed.error.issues);
      throw new InputError(parsed.error.issues[0]?.message ?? "Invalid review input.", { issues });
    }
    const { code, language } = parsed.data;

    emit({ type: "step_started", stepId: REVIEW_STEP_ID, label: `Reviewing ${language} code`, kind: "review" });

    const { value, usage, model } = await generateStructured({
      provider,
      schema: ReviewResultSchema,
      name: REVIEW_RESULT_FORMAT_NAME,
      system: buildReviewSystemPrompt(),
      messages: [{ role: "user", content: buildReviewUserPrompt(code, language) }],
      signal,
    });

    const findings: FindingWithId[] = value.findings.map((finding, index) => ({
      ...toFinding(finding),
      id: `f${index + 1}`,
    }));
    for (const finding of findings) emit({ type: "finding", finding });

    const costUsd = runCostUsd({ provider: provider.id, simulated: provider.simulated, usage, models: [model] });
    const cost = costUsd === undefined ? {} : { costUsd };
    const outcome: ReviewOutcome = {
      runId,
      result: { ...value, findings },
      usage,
      provider: provider.id,
      model,
      simulated: provider.simulated,
      durationMs: Math.round(performance.now() - startedAt),
      ...cost,
    };
    emit({
      type: "done",
      summary: value.summary,
      overallScore: value.overallScore,
      findingCount: findings.length,
      usage,
      provider: outcome.provider,
      model,
      simulated: outcome.simulated,
      durationMs: outcome.durationMs,
      ...cost,
    });
    return outcome;
  } catch (error) {
    try {
      emit({ type: "error", ...toErrorInfo(error) });
    } catch {
      // Never let a failure to report the error replace the original error.
    }
    throw error;
  }
}
