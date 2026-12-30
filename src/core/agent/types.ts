/**
 * Agent contracts: tool names, hard limits and the outcome of an agent run.
 *
 * SDK-free with type-only imports, so client components may import it directly (`@/core/agent/types`).
 * The runner (`run-agent.ts`), the tools (`tools.ts`), every surface and later phases (P4 specialists, P3 evals)
 * share these shapes instead of redefining them.
 */
import type { ReviewMode, RunStopReason } from "../events";
import type { TokenUsage } from "../llm/types";
import type { ReviewOutcome, ReviewResultWithIds } from "../review/review-code";

/** Every tool the review agent can call. `get_pr_diff` is offered only when the target has a diff. */
export const AGENT_TOOL_NAMES = [
  "get_pr_diff",
  "list_files",
  "read_file",
  "search_code",
  "report_finding",
  "finish",
] as const;
export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

/** True when `name` is one of `AGENT_TOOL_NAMES` (model-supplied tool names are untrusted). */
export function isAgentToolName(name: string): name is AgentToolName {
  return (AGENT_TOOL_NAMES as readonly string[]).includes(name);
}

/** Hard limits on one agent run. All values are positive integers. */
export interface AgentLimits {
  /** Model turns (provider calls). */
  maxSteps: number;
  /** Tool calls over the whole run; calls beyond it are answered with an error and not executed. */
  maxToolCalls: number;
  /** Input + output + cache tokens summed over every turn, checked after each response. */
  maxTotalTokens: number;
  /** Wall-clock budget for the run, in milliseconds. */
  maxWallTimeMs: number;
  /** Largest file a source will read, in bytes. */
  maxFileBytes: number;
  /** Largest tool result content returned to the model, in characters. */
  maxToolResultChars: number;
  /** Findings the run may report. */
  maxFindings: number;
  /** Text files one `search_code` call may scan. */
  maxSearchFiles: number;
  /**
   * Distinct files the whole run may load from its source (each a GitHub request); rereading a file already read is
   * free. Enforced by `cachedSource`, so parallel loops sharing one cached source share the budget.
   */
  maxFileReads: number;
  /** `maxTokens` sent with each provider call. */
  maxOutputTokensPerTurn: number;
}

export type AgentLimitName = keyof AgentLimits;

/** Limits used when the caller sets none. */
export const DEFAULT_AGENT_LIMITS: Readonly<AgentLimits> = Object.freeze({
  maxSteps: 20,
  maxToolCalls: 60,
  maxTotalTokens: 400_000,
  maxWallTimeMs: 240_000,
  maxFileBytes: 200_000,
  maxToolResultChars: 24_000,
  maxFindings: 30,
  maxSearchFiles: 60,
  maxFileReads: 200,
  maxOutputTokensPerTurn: 16_000,
});

/** Ceilings no caller can exceed: twice the defaults. */
export const HARD_AGENT_LIMITS: Readonly<AgentLimits> = Object.freeze({
  maxSteps: 40,
  maxToolCalls: 120,
  maxTotalTokens: 800_000,
  maxWallTimeMs: 480_000,
  maxFileBytes: 400_000,
  maxToolResultChars: 48_000,
  maxFindings: 60,
  maxSearchFiles: 120,
  maxFileReads: 400,
  maxOutputTokensPerTurn: 32_000,
});

/** The names of every limit, in declaration order. */
export const AGENT_LIMIT_NAMES = Object.freeze(Object.keys(DEFAULT_AGENT_LIMITS)) as readonly AgentLimitName[];

/**
 * Resolves caller overrides into a complete set of limits. Each value is floored to an integer; a missing,
 * non-numeric, NaN or (after flooring) non-positive value falls back to the default, and a value above
 * `HARD_AGENT_LIMITS` (including `Infinity`) is clamped to the hard cap. Unknown keys are ignored, so overrides
 * from untrusted input (CLI flags, MCP arguments) are safe to pass through.
 */
export function resolveAgentLimits(overrides?: Partial<AgentLimits> | null): AgentLimits {
  const limits: AgentLimits = { ...DEFAULT_AGENT_LIMITS };
  if (!overrides) return limits;
  for (const name of AGENT_LIMIT_NAMES) {
    const value: unknown = overrides[name];
    if (typeof value !== "number" || Number.isNaN(value)) continue;
    const whole = Math.floor(value);
    if (whole < 1) continue;
    limits[name] = Math.min(whole, HARD_AGENT_LIMITS[name]);
  }
  return limits;
}

/** `single-agent` | `multi-agent` (`REVIEW_MODES` in `events.ts`, the one mode vocabulary). */
export type { ReviewMode };

/** Why an agent run stopped; the same values as `done.stopReason` (`RUN_STOP_REASONS`). */
export type AgentStopReason = RunStopReason;

/** What `runAgentLoop` returns. It emits no `done`/`error` event; `runAgentReview` (or a P4 orchestrator) does. */
export interface AgentLoopResult {
  /** Summary passed to `finish`; null when the run stopped before the model called it. */
  summary: string | null;
  /** Score (1..10) passed to `finish`; null when the run stopped before the model called it. */
  overallScore: number | null;
  /** Token usage summed over every provider call of this loop. */
  usage: TokenUsage;
  /** Calls to the model that began and gave no answer, at most the last one. The provider may bill them all the same. */
  unansweredCalls: number;
  /** Model turns taken. */
  steps: number;
  /** Tool calls received from the model, including any refused after `maxToolCalls`. */
  toolCalls: number;
  stopReason: AgentStopReason;
  /** Model that served the last response; `provider.model` when no response was received. */
  model: string;
}

/**
 * The outcome of a whole agent review (`runAgentReview`, `reviewTarget`). Shares `ReviewOutcome`'s fields so every
 * surface renders snippet and agent results alike; `result.improvedCode` is always null for agent runs.
 */
export type AgentOutcome = Omit<ReviewOutcome, "result"> & {
  result: ReviewResultWithIds;
  /** `SourceInfo.label` of the reviewed target, e.g. `owner/repo#12`. */
  label: string;
  steps: number;
  stopReason: AgentStopReason;
};
