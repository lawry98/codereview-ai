/**
 * Multi-agent roster (P4): the four specialist reviewers as core constants, and the one rule that splits a run's limits
 * between the specialists and the verifier/prover stages that follow them.
 *
 * Every `focus` is fixed prose written here, never case, user or repository data: it reaches the model inside the
 * system prompt's `## Focus` section (`buildAgentSystemPrompt`), which must hold no untrusted text. Its last line,
 * `Use categories: <list>.`, is machine-readable: the Mock provider reads it to behave like that specialist.
 *
 * SDK-free (a type from `review/schema` and `agent/types`), so client components may import it directly
 * (`@/core/agent/specialists`), e.g. for specialist lane labels.
 */
import type { FindingCategory } from "../review/schema";
import { resolveAgentLimits, type AgentLimits } from "./types";

/** The specialists of a multi-agent run, in roster order (the order their results are combined in). */
export const SPECIALIST_IDS = ["security", "correctness", "performance", "maintainability"] as const;
export type SpecialistId = (typeof SPECIALIST_IDS)[number];

export interface Specialist {
  /** Also the loop's `agent` id (`step_started.agent`, `AGENT_ID_PATTERN`) and its step prefix (`<id>/`). */
  readonly id: SpecialistId;
  /** Display name, e.g. "Security". */
  readonly label: string;
  /** The finding categories this specialist owns; across the roster they partition `FINDING_CATEGORIES`. */
  readonly categories: readonly FindingCategory[];
  /** Fixed prose for the system prompt's `## Focus` section, ending with the `Use categories: ...` line. */
  readonly focus: string;
}

/** Starts the last line of every `focus`: `Use categories: <comma-separated categories>.` */
export const FOCUS_CATEGORIES_LABEL = "Use categories:";

/** The machine-readable last line of a focus for `categories`. */
export function focusCategoriesLine(categories: readonly FindingCategory[]): string {
  return `${FOCUS_CATEGORIES_LABEL} ${categories.join(", ")}.`;
}

function specialist(
  id: SpecialistId,
  label: string,
  categories: readonly FindingCategory[],
  prose: string,
): Readonly<Specialist> {
  return Object.freeze({
    id,
    label,
    categories: Object.freeze([...categories]),
    focus: `${prose}\n${focusCategoriesLine(categories)}`,
  });
}

/** The roster, frozen, in `SPECIALIST_IDS` order. */
export const SPECIALISTS: readonly Specialist[] = Object.freeze([
  specialist(
    "security",
    "Security",
    ["security"],
    "security vulnerabilities: injection (SQL, command, code, template or path traversal), cross-site scripting, missing or broken authentication and authorization checks, unvalidated untrusted input, hardcoded secrets or credentials, weak cryptography or randomness, unsafe deserialization, and exposure of sensitive data in responses, logs or errors.",
  ),
  specialist(
    "correctness",
    "Correctness",
    ["bug"],
    "correctness bugs: logic errors, wrong conditions and off-by-one mistakes, unhandled edge cases (empty, null, undefined or boundary values), incorrect or swallowed error handling, async mistakes such as missing awaits or unhandled rejections, race conditions and stale state, and behaviour that contradicts what the code evidently intends.",
  ),
  specialist(
    "performance",
    "Performance",
    ["performance"],
    "performance problems: inefficient algorithms or data structures, repeated or redundant work inside loops, N+1 queries and fetching more data than needed, blocking or synchronous calls on hot paths, memory leaks and unbounded growth of caches, timers or listeners, and unnecessary copies or allocations.",
  ),
  specialist(
    "maintainability",
    "Maintainability",
    ["best_practice", "refactoring"],
    "maintainability: error-handling and API conventions, unclear naming, dead or duplicated code, overly long or complex functions, tight coupling, missing or loose types, debug leftovers, and refactoring opportunities that make the code easier to read, test and change.",
  ),
]);

/** True when `id` is one of `SPECIALIST_IDS`. */
export function isSpecialistId(id: string): id is SpecialistId {
  return (SPECIALIST_IDS as readonly string[]).includes(id);
}

/** The roster entry for `id`, or null when `id` is not a specialist id (e.g. an agent id from a recording). */
export function specialistById(id: string): Specialist | null {
  return SPECIALISTS.find((entry) => entry.id === id) ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// Run-limit split (DECISIONS P4-plan-02)
// ---------------------------------------------------------------------------------------------------------------

/**
 * How a multi-agent run divides its per-run token and wall-time limits: the specialists together get 75% of the
 * tokens and run until 55% of the wall time; the verifier and prover use the rest, the verifier until 75% of the wall
 * time when a sandbox stage follows it.
 */
export const MULTI_AGENT_SHARES = Object.freeze({
  specialistTokens: 0.75,
  specialistTime: 0.55,
  verifyEndWithSandbox: 0.75,
});

/** What `splitRunLimits` returns. All times are milliseconds, offsets relative to the run's start. */
export interface RunLimitSplit {
  /** Limits for each specialist loop: the run's limits with a token and wall-time share (steps/tool calls per loop). */
  specialist: AgentLimits;
  /** Tokens left for the verifier and prover: maxTotalTokens minus every specialist's share (never negative). */
  verifierTokenPool: number;
  /** The specialists' deadline (= `specialist.maxWallTimeMs`). */
  specialistWallMs: number;
  /** The verifier's deadline: the whole wall time, or 75% of it when a sandbox stage follows. */
  verifyEndMs: number;
  /** The sandbox stage's deadline: the whole wall time. */
  sandboxEndMs: number;
}

/**
 * Splits a run's `limits` between `specialistCount` parallel specialist loops and the stages after them.
 *
 * `limits` is resolved first (`resolveAgentLimits`, idempotent for resolved limits). Each specialist gets
 * floor(0.75 x maxTotalTokens / n) tokens and floor(0.55 x maxWallTimeMs) of wall time (each at least 1), so its limits
 * pass `resolveAgentLimits` unchanged; every other limit is the run's. The verifier/prover token pool is the rest
 * (maxTotalTokens minus n specialist shares, so shares + pool = maxTotalTokens whenever maxTotalTokens >= n; with
 * fewer tokens than specialists the pool is 0). Deadlines never decrease: specialists <= verifier <= sandbox.
 *
 * @throws RangeError when `specialistCount` is not a positive integer (a programming error: callers pass the roster
 *   size).
 */
export function splitRunLimits(
  limits: Readonly<AgentLimits>,
  specialistCount: number,
  options: { sandbox: boolean },
): RunLimitSplit {
  if (!Number.isSafeInteger(specialistCount) || specialistCount < 1) {
    throw new RangeError(`specialistCount must be a positive integer, got ${specialistCount}`);
  }
  const run = resolveAgentLimits(limits);
  const totalTokens = run.maxTotalTokens;
  const wallMs = run.maxWallTimeMs;

  const specialistTokens = atLeastOne((MULTI_AGENT_SHARES.specialistTokens * totalTokens) / specialistCount);
  const specialistWallMs = atLeastOne(MULTI_AGENT_SHARES.specialistTime * wallMs);
  const verifyEndMs = options.sandbox ? atLeastOne(MULTI_AGENT_SHARES.verifyEndWithSandbox * wallMs) : wallMs;

  return {
    specialist: { ...run, maxTotalTokens: specialistTokens, maxWallTimeMs: specialistWallMs },
    verifierTokenPool: Math.max(0, totalTokens - specialistCount * specialistTokens),
    specialistWallMs,
    verifyEndMs,
    sandboxEndMs: wallMs,
  };
}

/** `value` floored to an integer, but at least 1. */
function atLeastOne(value: number): number {
  return Math.max(1, Math.floor(value));
}

