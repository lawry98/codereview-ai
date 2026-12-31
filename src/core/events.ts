/**
 * The typed run event stream. Every run (snippet review now; agent, verification and sandbox runs later)
 * reports progress as `RunEvent`s. The live UI (SSE), recordings, share links and evals all consume this one
 * stream, so its schema is versioned (`v`) and validated on emit.
 *
 * Producers must truncate large values before emitting (tool inputs, sandbox output) and never put secrets in them.
 */
import { z } from "zod";

import { PROVIDER_IDS } from "./config";
import type { TokenUsage } from "./llm/types";
import { FindingWithIdSchema } from "./review/schema";

export const RUN_EVENT_VERSION = 1;

/** Maximum length of a `tool_result` summary. Use `truncateText` before emitting. */
export const MAX_TOOL_RESULT_SUMMARY_CHARS = 500;

export const STEP_KINDS = ["review", "tool", "verify", "sandbox", "other"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/**
 * The one review-mode vocabulary (API body, `done.mode`, eval mode, config ids). `single-agent`: one `runAgentLoop`;
 * `multi-agent` (P4): parallel specialists, merge and verification. A `done` event without `mode` is single-agent.
 */
export const REVIEW_MODES = ["single-agent", "multi-agent"] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

/** Which step produced a `verdict`: `merge` (cross-agent duplicate) or `verify` (the verifier). Absent = `verify`. */
export const VERDICT_STAGES = ["merge", "verify"] as const;
export type VerdictStage = (typeof VERDICT_STAGES)[number];

/** Sandbox adapters (P4). `done.sandbox` adds `"off"` for a multi-agent run in which no sandbox was available. */
export const SANDBOX_KINDS = ["docker", "vercel"] as const;
export type SandboxKind = (typeof SANDBOX_KINDS)[number];

/** Values of `done.sandbox`: the adapter that ran proofs, or `off`. */
export const DONE_SANDBOX_VALUES = [...SANDBOX_KINDS, "off"] as const;
export type DoneSandbox = (typeof DONE_SANDBOX_VALUES)[number];

/** Languages a sandbox proof can run (`sandbox_result.language`). */
export const SANDBOX_LANGUAGES = ["javascript", "typescript", "python"] as const;
export type SandboxLanguage = (typeof SANDBOX_LANGUAGES)[number];

/**
 * Id of the agent loop that emitted a step (`step_started.agent`), e.g. a P4 specialist id: lowercase letters, digits
 * and hyphens, starting with a letter, at most 40 characters.
 */
export const AGENT_ID_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/** Maximum length of a `verdict` reason. Use `truncateText` before emitting. */
export const MAX_VERDICT_REASON_CHARS = 500;
/** Maximum length of `sandbox_result.output` (test output, truncated and redacted by the producer). */
export const MAX_SANDBOX_OUTPUT_CHARS = 4_000;
/** Maximum length of `sandbox_result.testCode` (the test file shown in the UI). */
export const MAX_SANDBOX_TEST_CODE_CHARS = 4_000;
/** Maximum length of the short `sandbox_result` texts: `command`, `testPath` and `error`. */
export const MAX_SANDBOX_META_CHARS = 300;

/**
 * Why an agent run stopped (`done.stopReason`). `finished`: the model called `finish`; `no_tool_call`: the model
 * answered without calling a tool; the `*_limit` reasons: a hard limit ended the run with the findings so far.
 */
export const RUN_STOP_REASONS = [
  "finished",
  "step_limit",
  "tool_call_limit",
  "token_limit",
  "time_limit",
  "no_tool_call",
] as const;
export type RunStopReason = (typeof RUN_STOP_REASONS)[number];

export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
}) satisfies z.ZodType<TokenUsage>;

/** Fields stamped on every event by `createRunEmitter`. */
export const RunEventEnvelopeSchema = z.object({
  v: z.literal(RUN_EVENT_VERSION),
  runId: z.string().min(1),
  /** 0, 1, 2... per run, in emission order. */
  seq: z.number().int().nonnegative(),
  /** ISO 8601 UTC timestamp. */
  ts: z.iso.datetime(),
});

const id = z.string().min(1);

export const StepStartedEventSchema = RunEventEnvelopeSchema.extend({
  type: z.literal("step_started"),
  stepId: id,
  label: z.string(),
  kind: z.enum(STEP_KINDS),
  /** (P4) The agent loop of this step (`AGENT_ID_PATTERN`), e.g. a specialist id; absent in single-agent runs. */
  agent: z.string().regex(AGENT_ID_PATTERN).optional(),
});

export const ToolCallEventSchema = RunEventEnvelopeSchema.extend({
  type: z.literal("tool_call"),
  stepId: id,
  callId: id,
  name: id,
  /** Tool input as sent by the model, truncated by the producer; never contains secrets. */
  input: z.unknown(),
});

export const ToolResultEventSchema = RunEventEnvelopeSchema.extend({
  type: z.literal("tool_result"),
  stepId: id,
  callId: id,
  name: id,
  ok: z.boolean(),
  summary: z.string().max(MAX_TOOL_RESULT_SUMMARY_CHARS),
});

export const FindingEventSchema = RunEventEnvelopeSchema.extend({
  type: z.literal("finding"),
  finding: FindingWithIdSchema,
  /** (P4) `callId` of the `report_finding` call that reported it; absent in older recordings and snippet reviews. */
  callId: id.optional(),
});

export const VerdictEventSchema = RunEventEnvelopeSchema.extend({
  type: z.literal("verdict"),
  findingId: id,
  decision: z.enum(["kept", "dropped"]),
  reason: z.string().max(MAX_VERDICT_REASON_CHARS),
  /** (P4) Which step decided; absent means `verify`. */
  stage: z.enum(VERDICT_STAGES).optional(),
});

export const SandboxResultEventSchema = RunEventEnvelopeSchema.extend({
  type: z.literal("sandbox_result"),
  findingId: id,
  phase: z.enum(["repro", "fix"]),
  passed: z.boolean(),
  /** Process exit code; `null` when the process was killed (timeout, resource limit). */
  exitCode: z.number().int().nullable(),
  /** Test output, truncated (and redacted) by the producer; empty when the sandbox itself failed (`error`). */
  output: z.string().max(MAX_SANDBOX_OUTPUT_CHARS),
  durationMs: z.number().nonnegative(),
  /** (P4) Language of the test. */
  language: z.enum(SANDBOX_LANGUAGES).optional(),
  /** (P4) The command that ran, as display text (the core-chosen argv joined by spaces). */
  command: z.string().max(MAX_SANDBOX_META_CHARS).optional(),
  /** (P4) Workspace-relative path of the test file. */
  testPath: z.string().max(MAX_SANDBOX_META_CHARS).optional(),
  /** (P4) The test file's code, truncated by the producer. */
  testCode: z.string().max(MAX_SANDBOX_TEST_CODE_CHARS).optional(),
  /** (P4) True when the command hit its time limit and was killed. */
  timedOut: z.boolean().optional(),
  /** (P4) Safe, fixed description of a sandbox failure; the result then proves nothing (output is empty). */
  error: z.string().max(MAX_SANDBOX_META_CHARS).optional(),
});

export const DoneEventSchema = RunEventEnvelopeSchema.extend({
  type: z.literal("done"),
  summary: z.string(),
  overallScore: z.number().int().min(1).max(10),
  findingCount: z.number().int().nonnegative(),
  usage: TokenUsageSchema,
  provider: z.enum(PROVIDER_IDS),
  model: z.string(),
  simulated: z.boolean(),
  durationMs: z.number().nonnegative(),
  /** Agent runs only (P1): why the run stopped. Snippet reviews omit it. */
  stopReason: z.enum(RUN_STOP_REASONS).optional(),
  /** Agent runs only (P1): model turns taken. */
  steps: z.number().int().nonnegative().optional(),
  /** (P4) Review mode; absent means `single-agent` (single-agent runs keep omitting it). */
  mode: z.enum(REVIEW_MODES).optional(),
  /** (P4, multi-agent only) The sandbox adapter that ran proofs, or `off` when none was available. */
  sandbox: z.enum(DONE_SANDBOX_VALUES).optional(),
  /**
   * What the tokens cost in USD at list price on the day of the run (`runCostUsd`). Absent when it is not fully known, and
   * for every simulated run.
   */
  costUsd: z.number().finite().nonnegative().optional(),
});

export const ErrorEventSchema = RunEventEnvelopeSchema.extend({
  type: z.literal("error"),
  /** A `CoreErrorCode` for engine errors (see `toErrorInfo`). */
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean(),
});

export const RunEventSchema = z.discriminatedUnion("type", [
  StepStartedEventSchema,
  ToolCallEventSchema,
  ToolResultEventSchema,
  FindingEventSchema,
  VerdictEventSchema,
  SandboxResultEventSchema,
  DoneEventSchema,
  ErrorEventSchema,
]);

export type RunEvent = z.infer<typeof RunEventSchema>;
export type RunEventType = RunEvent["type"];
export type RunEventOf<T extends RunEventType> = Extract<RunEvent, { type: T }>;

export const RUN_EVENT_TYPES = [
  "step_started",
  "tool_call",
  "tool_result",
  "finding",
  "verdict",
  "sandbox_result",
  "done",
  "error",
] as const satisfies readonly RunEventType[];

/** Event types that end a run: every run emits exactly one of them, last. */
export type TerminalEventType = "done" | "error";

/** True for the run's final event (`done` or `error`). Works on stamped events and on `RunEventInput`s. */
export function isTerminalEvent<E extends { type: RunEventType }>(
  event: E,
): event is Extract<E, { type: TerminalEventType }> {
  return event.type === "done" || event.type === "error";
}

type EnvelopeKey = keyof z.infer<typeof RunEventEnvelopeSchema>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An event as producers write it; the emitter adds `v`, `runId`, `seq` and `ts`. */
export type RunEventInput = DistributiveOmit<RunEvent, EnvelopeKey>;

/** Receives stamped events. Must not throw; async sinks handle their own errors. */
export type RunEventSink = (event: RunEvent) => void;

export interface RunEmitter {
  readonly runId: string;
  /** Stamps, validates and forwards an event to the sink; returns the stamped event. Throws on an invalid event. */
  emit(event: RunEventInput): RunEvent;
}

/**
 * Creates the emitter for one run. Each emitted event gets `v`, `runId`, the next `seq` (starting at 0) and an
 * ISO `ts`, is validated against `RunEventSchema` (a producer bug throws instead of reaching consumers), and is
 * passed to `sink`. An invalid event does not consume a sequence number.
 */
export function createRunEmitter(
  runId: string,
  sink: RunEventSink,
  opts: { now?: () => Date } = {},
): RunEmitter {
  const now = opts.now ?? (() => new Date());
  let seq = 0;
  return {
    runId,
    emit(event) {
      const stamped = RunEventSchema.parse({
        ...event,
        v: RUN_EVENT_VERSION,
        runId,
        seq,
        ts: now().toISOString(),
      });
      seq += 1;
      sink(stamped);
      return stamped;
    },
  };
}

/** Shortens `text` to at most `max` characters, marking the cut with an ellipsis. */
export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return text.slice(0, Math.max(0, max));
  return `${text.slice(0, max - 1)}\u2026`;
}
