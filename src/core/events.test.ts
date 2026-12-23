import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

import {
  createRunEmitter,
  DoneEventSchema,
  isTerminalEvent,
  MAX_TOOL_RESULT_SUMMARY_CHARS,
  RUN_EVENT_TYPES,
  RUN_EVENT_VERSION,
  RUN_STOP_REASONS,
  RunEventSchema,
  TokenUsageSchema,
  truncateText,
  type RunEvent,
  type RunEventInput,
  type RunEventOf,
  type RunStopReason,
} from "./events";
import type { TokenUsage } from "./llm/types";

const envelope = { v: 1, runId: "run_1", seq: 0, ts: "2026-12-23T10:00:00.000Z" } as const;

const finding = {
  id: "f1",
  category: "security",
  severity: "critical",
  file: null,
  line: 4,
  endLine: 6,
  issue: "SQL built from user input",
  suggestion: "Use a parameterised query",
  fixedCode: null,
} as const;

/** One valid payload per event type. */
const samples: Record<RunEvent["type"], RunEventInput> = {
  step_started: { type: "step_started", stepId: "s1", label: "Reviewing code", kind: "review" },
  tool_call: { type: "tool_call", stepId: "s2", callId: "c1", name: "read_file", input: { path: "src/a.ts" } },
  tool_result: { type: "tool_result", stepId: "s2", callId: "c1", name: "read_file", ok: true, summary: "42 lines" },
  finding: { type: "finding", finding },
  verdict: { type: "verdict", findingId: "f1", decision: "dropped", reason: "Input is validated upstream" },
  sandbox_result: {
    type: "sandbox_result",
    findingId: "f1",
    phase: "repro",
    passed: false,
    exitCode: 1,
    output: "1 failing",
    durationMs: 1200,
  },
  done: {
    type: "done",
    summary: "One critical issue.",
    overallScore: 4,
    findingCount: 1,
    usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 10 },
    provider: "mock",
    model: "mock-1",
    simulated: true,
    durationMs: 15,
  },
  error: { type: "error", code: "provider_rate_limit", message: "Try again shortly.", retryable: true },
};

describe("RunEventSchema", () => {
  it("covers exactly the eight event types", () => {
    expect(RUN_EVENT_TYPES).toHaveLength(8);
    expect(RunEventSchema.options.map((option) => option.shape.type.value)).toEqual([...RUN_EVENT_TYPES]);
    expect(Object.keys(samples).sort()).toEqual([...RUN_EVENT_TYPES].sort());
  });

  it.each(RUN_EVENT_TYPES)("parses a %s event", (type) => {
    const event = { ...envelope, ...samples[type] };
    const parsed = RunEventSchema.parse(event);
    expect(parsed.type).toBe(type);
    expect(parsed).toEqual(event);
  });

  it("rejects an unknown event type", () => {
    expect(RunEventSchema.safeParse({ ...envelope, type: "progress", label: "x" }).success).toBe(false);
  });

  it("rejects events with a bad or missing envelope", () => {
    const base = { ...envelope, ...samples.step_started };
    expect(RunEventSchema.safeParse({ ...base, v: 2 }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...base, runId: "" }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...base, seq: -1 }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...base, seq: 1.5 }).success).toBe(false);
    expect(RunEventSchema.safeParse({ ...base, ts: "yesterday" }).success).toBe(false);
    const withoutTs: Partial<typeof base> = { ...base };
    delete withoutTs.ts;
    expect(RunEventSchema.safeParse(withoutTs).success).toBe(false);
  });

  it("validates payloads", () => {
    const withEnvelope = (event: object) => ({ ...envelope, ...event });
    expect(
      RunEventSchema.safeParse(
        withEnvelope({ ...samples.tool_result, summary: "x".repeat(MAX_TOOL_RESULT_SUMMARY_CHARS + 1) }),
      ).success,
    ).toBe(false);
    expect(RunEventSchema.safeParse(withEnvelope({ ...samples.step_started, kind: "think" })).success).toBe(false);
    expect(RunEventSchema.safeParse(withEnvelope({ ...samples.done, provider: "gemini" })).success).toBe(false);
    expect(RunEventSchema.safeParse(withEnvelope({ ...samples.done, overallScore: 0 })).success).toBe(false);
    expect(
      RunEventSchema.safeParse(withEnvelope({ type: "finding", finding: { ...finding, id: undefined } })).success,
    ).toBe(false);
    expect(RunEventSchema.safeParse(withEnvelope({ ...samples.sandbox_result, exitCode: null })).success).toBe(true);
  });

  it("TokenUsageSchema matches the provider TokenUsage type", () => {
    expectTypeOf<z.infer<typeof TokenUsageSchema>>().toEqualTypeOf<TokenUsage>();
    expect(TokenUsageSchema.safeParse({ inputTokens: 1, outputTokens: 2 }).success).toBe(true);
    expect(TokenUsageSchema.safeParse({ inputTokens: -1, outputTokens: 2 }).success).toBe(false);
  });
});

describe("done event agent fields (P1)", () => {
  const done = { ...envelope, ...samples.done };

  it("keeps the event version at 1", () => {
    expect(RUN_EVENT_VERSION).toBe(1);
  });

  it("lists the run stop reasons", () => {
    expect([...RUN_STOP_REASONS]).toEqual([
      "finished",
      "step_limit",
      "tool_call_limit",
      "token_limit",
      "time_limit",
      "no_tool_call",
    ]);
    expectTypeOf<RunStopReason>().toEqualTypeOf<(typeof RUN_STOP_REASONS)[number]>();
    expectTypeOf<RunEventOf<"done">["stopReason"]>().toEqualTypeOf<RunStopReason | undefined>();
  });

  it("accepts a done event without stopReason and steps (snippet reviews)", () => {
    const parsed = DoneEventSchema.parse(done);
    expect(parsed).toEqual(done);
    expect(parsed).not.toHaveProperty("stopReason");
    expect(parsed).not.toHaveProperty("steps");
  });

  it.each(RUN_STOP_REASONS)("accepts a done event with stopReason %s and steps", (stopReason) => {
    const event = { ...done, stopReason, steps: 3 };
    expect(RunEventSchema.parse(event)).toEqual(event);
  });

  it("accepts zero steps", () => {
    expect(RunEventSchema.safeParse({ ...done, stopReason: "no_tool_call", steps: 0 }).success).toBe(true);
  });

  it.each<[string, object]>([
    ["an unknown stopReason", { stopReason: "budget_limit" }],
    ["an empty stopReason", { stopReason: "" }],
    ["a null stopReason", { stopReason: null }],
    ["negative steps", { steps: -1 }],
    ["fractional steps", { steps: 1.5 }],
    ["string steps", { steps: "2" }],
  ])("rejects a done event with %s", (_name, extra) => {
    expect(RunEventSchema.safeParse({ ...done, ...extra }).success).toBe(false);
  });

  it("emits a done event with the new fields through createRunEmitter", () => {
    const emitter = createRunEmitter("run_1", () => {});
    const doneInput = samples.done as Extract<RunEventInput, { type: "done" }>;
    const event = emitter.emit({ ...doneInput, stopReason: "step_limit", steps: 12 });
    expect(event).toMatchObject({ type: "done", stopReason: "step_limit", steps: 12, seq: 0 });
  });
});

describe("isTerminalEvent", () => {
  it.each(RUN_EVENT_TYPES)("classifies %s events", (type) => {
    const expected = type === "done" || type === "error";
    expect(isTerminalEvent(samples[type])).toBe(expected);
    expect(isTerminalEvent(RunEventSchema.parse({ ...envelope, ...samples[type] }))).toBe(expected);
  });

  it("narrows the event type", () => {
    const event: RunEvent = RunEventSchema.parse({ ...envelope, ...samples.error });
    if (isTerminalEvent(event)) {
      expectTypeOf(event).toEqualTypeOf<RunEventOf<"done"> | RunEventOf<"error">>();
    } else {
      expectTypeOf(event.type).toEqualTypeOf<Exclude<RunEvent["type"], "done" | "error">>();
    }
    expect(isTerminalEvent(event)).toBe(true);
  });
});

describe("createRunEmitter", () => {
  it("stamps v, runId, increasing seq and ISO ts, and forwards to the sink", () => {
    const received: RunEvent[] = [];
    const emitter = createRunEmitter("run_abc", (event) => received.push(event));

    const first = emitter.emit(samples.step_started);
    emitter.emit(samples.finding);
    emitter.emit(samples.done);

    expect(emitter.runId).toBe("run_abc");
    expect(received).toHaveLength(3);
    expect(received[0]).toBe(first);
    expect(received.map((event) => event.seq)).toEqual([0, 1, 2]);
    expect(received.map((event) => event.type)).toEqual(["step_started", "finding", "done"]);
    for (const event of received) {
      expect(event.v).toBe(1);
      expect(event.runId).toBe("run_abc");
      expect(new Date(event.ts).toISOString()).toBe(event.ts);
      expect(RunEventSchema.safeParse(event).success).toBe(true);
    }
    const times = received.map((event) => Date.parse(event.ts));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("uses the injected clock", () => {
    let ms = Date.UTC(2026, 11, 23, 10, 0, 0);
    const emitter = createRunEmitter("run_clock", () => {}, { now: () => new Date((ms += 1000)) });
    expect(emitter.emit(samples.step_started).ts).toBe("2026-12-23T10:00:01.000Z");
    expect(emitter.emit(samples.done).ts).toBe("2026-12-23T10:00:02.000Z");
  });

  it("ignores envelope fields supplied by the producer", () => {
    const emitter = createRunEmitter("run_real", () => {});
    const forged = { ...samples.step_started, runId: "run_forged", seq: 99, v: 2 } as unknown as RunEventInput;
    const event = emitter.emit(forged);
    expect(event).toMatchObject({ runId: "run_real", seq: 0, v: 1 });
  });

  it("throws on an invalid event without calling the sink or consuming a seq", () => {
    const sink = vi.fn();
    const emitter = createRunEmitter("run_bad", sink);
    const invalid = { ...samples.tool_result, summary: "x".repeat(MAX_TOOL_RESULT_SUMMARY_CHARS + 1) };

    expect(() => emitter.emit(invalid)).toThrow();
    expect(() => emitter.emit({ type: "nope" } as unknown as RunEventInput)).toThrow();
    expect(sink).not.toHaveBeenCalled();
    expect(emitter.emit(samples.step_started).seq).toBe(0);
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it("keeps separate sequences per emitter", () => {
    const a = createRunEmitter("run_a", () => {});
    const b = createRunEmitter("run_b", () => {});
    a.emit(samples.step_started);
    a.emit(samples.step_started);
    expect(b.emit(samples.step_started).seq).toBe(0);
  });
});

describe("truncateText", () => {
  it("leaves short text alone and caps long text with an ellipsis", () => {
    expect(truncateText("short", 10)).toBe("short");
    expect(truncateText("x".repeat(10), 10)).toBe("x".repeat(10));
    const cut = truncateText("x".repeat(600), MAX_TOOL_RESULT_SUMMARY_CHARS);
    expect(cut).toHaveLength(MAX_TOOL_RESULT_SUMMARY_CHARS);
    expect(cut.endsWith("\u2026")).toBe(true);
    expect(truncateText("abc", 1)).toBe("a");
    expect(truncateText("abc", 0)).toBe("");
  });
});
