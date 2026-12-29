import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

import type { ReviewMode as AgentReviewMode } from "./agent/types";
import { DEFAULT_DEMO_RECORDINGS_ROOT } from "./demo/fs";
import {
  AGENT_ID_PATTERN,
  createRunEmitter,
  DONE_SANDBOX_VALUES,
  DoneEventSchema,
  isTerminalEvent,
  MAX_SANDBOX_META_CHARS,
  MAX_SANDBOX_OUTPUT_CHARS,
  MAX_SANDBOX_TEST_CODE_CHARS,
  MAX_TOOL_RESULT_SUMMARY_CHARS,
  MAX_VERDICT_REASON_CHARS,
  REVIEW_MODES,
  RUN_EVENT_TYPES,
  RUN_EVENT_VERSION,
  RUN_STOP_REASONS,
  RunEventSchema,
  SANDBOX_KINDS,
  SANDBOX_LANGUAGES,
  TokenUsageSchema,
  truncateText,
  VERDICT_STAGES,
  type DoneSandbox,
  type ReviewMode,
  type RunEvent,
  type RunEventInput,
  type RunEventOf,
  type RunStopReason,
  type SandboxKind,
  type SandboxLanguage,
  type VerdictStage,
} from "./events";
import type { TokenUsage } from "./llm/types";
import { parseRecording } from "./runs/recording";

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

type InputOf<T extends RunEvent["type"]> = Extract<RunEventInput, { type: T }>;

describe("P4 event fields", () => {
  const withEnvelope = (event: object) => ({ ...envelope, ...event });
  const accepts = (event: object) => RunEventSchema.safeParse(withEnvelope(event)).success;

  it("defines the P4 vocabularies and bounds", () => {
    expect([...REVIEW_MODES]).toEqual(["single-agent", "multi-agent"]);
    expect([...VERDICT_STAGES]).toEqual(["merge", "verify"]);
    expect([...SANDBOX_KINDS]).toEqual(["docker", "vercel"]);
    expect([...DONE_SANDBOX_VALUES]).toEqual(["docker", "vercel", "off"]);
    expect([...SANDBOX_LANGUAGES]).toEqual(["javascript", "typescript", "python"]);
    expect(AGENT_ID_PATTERN.source).toBe("^[a-z][a-z0-9-]{0,39}$");
    expect(MAX_VERDICT_REASON_CHARS).toBe(500);
    expect(MAX_SANDBOX_OUTPUT_CHARS).toBe(4_000);
    expect(MAX_SANDBOX_TEST_CODE_CHARS).toBe(4_000);
    expect(MAX_SANDBOX_META_CHARS).toBe(300);
    expect(RUN_EVENT_VERSION).toBe(1);

    expectTypeOf<ReviewMode>().toEqualTypeOf<"single-agent" | "multi-agent">();
    expectTypeOf<AgentReviewMode>().toEqualTypeOf<ReviewMode>();
    expectTypeOf<VerdictStage>().toEqualTypeOf<"merge" | "verify">();
    expectTypeOf<SandboxKind>().toEqualTypeOf<"docker" | "vercel">();
    expectTypeOf<DoneSandbox>().toEqualTypeOf<SandboxKind | "off">();
    expectTypeOf<SandboxLanguage>().toEqualTypeOf<"javascript" | "typescript" | "python">();
    expectTypeOf<RunEventOf<"step_started">["agent"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<RunEventOf<"finding">["callId"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<RunEventOf<"verdict">["stage"]>().toEqualTypeOf<VerdictStage | undefined>();
    expectTypeOf<RunEventOf<"sandbox_result">["language"]>().toEqualTypeOf<SandboxLanguage | undefined>();
    expectTypeOf<RunEventOf<"done">["mode"]>().toEqualTypeOf<ReviewMode | undefined>();
    expectTypeOf<RunEventOf<"done">["sandbox"]>().toEqualTypeOf<DoneSandbox | undefined>();
  });

  describe("step_started.agent", () => {
    it.each(["security", "maintainability", "a", "agent-2", `a${"b".repeat(39)}`])("accepts %s", (agent) => {
      const event = withEnvelope({ ...samples.step_started, agent });
      expect(RunEventSchema.parse(event)).toEqual(event);
    });

    it.each<[string, unknown]>([
      ["an empty id", ""],
      ["upper case", "Security"],
      ["a leading digit", "1security"],
      ["a leading hyphen", "-security"],
      ["an underscore", "code_quality"],
      ["a slash", "security/step"],
      ["a space", "sec urity"],
      ["41 characters", `a${"b".repeat(40)}`],
      ["a number", 7],
      ["null", null],
    ])("rejects %s", (_name, agent) => {
      expect(accepts({ ...samples.step_started, agent })).toBe(false);
    });
  });

  describe("finding.callId", () => {
    it("accepts the reporting call id", () => {
      const event = withEnvelope({ ...samples.finding, callId: "call_7" });
      expect(RunEventSchema.parse(event)).toEqual(event);
    });

    it.each<[string, unknown]>([
      ["an empty id", ""],
      ["a number", 7],
      ["null", null],
    ])("rejects %s", (_name, callId) => {
      expect(accepts({ ...samples.finding, callId })).toBe(false);
    });
  });

  describe("verdict", () => {
    it.each(VERDICT_STAGES)("accepts stage %s", (stage) => {
      const event = withEnvelope({ ...samples.verdict, stage });
      expect(RunEventSchema.parse(event)).toEqual(event);
    });

    it("accepts a reason of exactly 500 characters and rejects 501", () => {
      expect(accepts({ ...samples.verdict, reason: "r".repeat(MAX_VERDICT_REASON_CHARS) })).toBe(true);
      expect(accepts({ ...samples.verdict, reason: "r".repeat(MAX_VERDICT_REASON_CHARS + 1) })).toBe(false);
    });

    it.each<[string, unknown]>([
      ["an unknown stage", "dedupe"],
      ["an empty stage", ""],
      ["a null stage", null],
    ])("rejects %s", (_name, stage) => {
      expect(accepts({ ...samples.verdict, stage })).toBe(false);
    });
  });

  describe("sandbox_result", () => {
    const extras = {
      language: "typescript",
      command: "node --experimental-strip-types --test src/a.test.ts",
      testPath: "src/a.test.ts",
      testCode: "import test from 'node:test';\n",
      timedOut: false,
    } as const;

    it("accepts every extra field", () => {
      const event = withEnvelope({ ...samples.sandbox_result, ...extras });
      expect(RunEventSchema.parse(event)).toEqual(event);
    });

    it.each(SANDBOX_LANGUAGES)("accepts language %s", (language) => {
      expect(accepts({ ...samples.sandbox_result, language })).toBe(true);
    });

    it("accepts a sandbox failure: error, killed, timed out and empty output", () => {
      const failure = {
        ...samples.sandbox_result,
        exitCode: null,
        output: "",
        timedOut: true,
        error: "The sandbox could not run the test.",
      };
      const event = withEnvelope(failure);
      expect(RunEventSchema.parse(event)).toEqual(event);
    });

    it("bounds output, testCode and the short texts", () => {
      const at = (field: string, length: number) => accepts({ ...samples.sandbox_result, [field]: "x".repeat(length) });
      expect(at("output", MAX_SANDBOX_OUTPUT_CHARS)).toBe(true);
      expect(at("output", MAX_SANDBOX_OUTPUT_CHARS + 1)).toBe(false);
      expect(at("testCode", MAX_SANDBOX_TEST_CODE_CHARS)).toBe(true);
      expect(at("testCode", MAX_SANDBOX_TEST_CODE_CHARS + 1)).toBe(false);
      for (const field of ["command", "testPath", "error"]) {
        expect(at(field, MAX_SANDBOX_META_CHARS), field).toBe(true);
        expect(at(field, MAX_SANDBOX_META_CHARS + 1), field).toBe(false);
      }
    });

    it.each<[string, object]>([
      ["an unknown language", { language: "ruby" }],
      ["a language alias", { language: "ts" }],
      ["a string timedOut", { timedOut: "yes" }],
      ["a numeric command", { command: 1 }],
      ["a null testPath", { testPath: null }],
    ])("rejects %s", (_name, extra) => {
      expect(accepts({ ...samples.sandbox_result, ...extra })).toBe(false);
    });
  });

  describe("done.mode and done.sandbox", () => {
    it.each(REVIEW_MODES)("accepts mode %s", (mode) => {
      const event = withEnvelope({ ...samples.done, mode });
      expect(RunEventSchema.parse(event)).toEqual(event);
    });

    it.each(DONE_SANDBOX_VALUES)("accepts sandbox %s", (sandbox) => {
      const event = withEnvelope({ ...samples.done, mode: "multi-agent", sandbox });
      expect(RunEventSchema.parse(event)).toEqual(event);
    });

    it.each<[string, object]>([
      ["an unknown mode", { mode: "solo" }],
      ["an empty mode", { mode: "" }],
      ["a null mode", { mode: null }],
      ["an unknown sandbox kind", { sandbox: "podman" }],
      ["a boolean sandbox", { sandbox: false }],
    ])("rejects %s", (_name, extra) => {
      expect(accepts({ ...samples.done, ...extra })).toBe(false);
    });
  });

  it("emits events with every new field through createRunEmitter", () => {
    const received: RunEvent[] = [];
    const emitter = createRunEmitter("run_p4", (event) => received.push(event));
    const step = { type: "step_started", stepId: "security/step-1", label: "Step 1", kind: "review" } as const;
    emitter.emit({ ...step, agent: "security" });
    emitter.emit({ type: "finding", finding, callId: "call_1" });
    emitter.emit({ type: "verdict", findingId: "f1", decision: "dropped", reason: "Duplicate of f2", stage: "merge" });
    emitter.emit({ ...(samples.sandbox_result as InputOf<"sandbox_result">), language: "python", timedOut: false });
    emitter.emit({ ...(samples.done as InputOf<"done">), mode: "multi-agent", sandbox: "off" });
    expect(received).toMatchObject([
      { seq: 0, agent: "security" },
      { seq: 1, callId: "call_1" },
      { seq: 2, stage: "merge" },
      { seq: 3, language: "python", timedOut: false },
      { seq: 4, mode: "multi-agent", sandbox: "off" },
    ]);
    const verdict = samples.verdict as InputOf<"verdict">;
    expect(() => emitter.emit({ ...verdict, reason: "r".repeat(MAX_VERDICT_REASON_CHARS + 1) })).toThrow();
  });
});

describe("fields added after the first recordings", () => {
  it("accepts a cost on a done event, from 0 up", () => {
    const base = { ...envelope, ...samples.done };
    for (const costUsd of [0, 0.000001, 12.5]) {
      expect(RunEventSchema.parse({ ...base, costUsd })).toMatchObject({ costUsd });
    }
    for (const costUsd of [-1, Number.POSITIVE_INFINITY, Number.NaN, null, "1"]) {
      expect(RunEventSchema.safeParse({ ...base, costUsd }).success).toBe(false);
    }
    expect("costUsd" in RunEventSchema.parse(base)).toBe(false);
  });

  it("accepts a title on a finding, and leaves the key out without one", () => {
    const base = { ...envelope, type: "finding" };
    const titled = { ...finding, title: "SQL built from input" };
    expect(RunEventSchema.parse({ ...base, finding: titled })).toMatchObject({ finding: titled });
    const parsed = RunEventSchema.parse({ ...base, finding });
    expect(parsed.type === "finding" && "title" in parsed.finding).toBe(false);
    expect(RunEventSchema.safeParse({ ...base, finding: { ...finding, title: "x".repeat(81) } }).success).toBe(false);
  });
});

describe("older recordings keep parsing (P4 adds optional fields only)", () => {
  /** A hand-written v1 recording as a pre-P4 build stored it: none of the P4 fields on any event. */
  const legacyEvents = [
    { type: "step_started", stepId: "source", label: "Fetching acme/app#7", kind: "tool" },
    { type: "step_started", stepId: "step-1", label: "Step 1", kind: "review" },
    { type: "tool_call", stepId: "step-1", callId: "call_1", name: "report_finding", input: { line: 4 } },
    { type: "finding", finding },
    { type: "tool_result", stepId: "step-1", callId: "call_1", name: "report_finding", ok: true, summary: "f1" },
    { type: "verdict", findingId: "f1", decision: "kept", reason: "The query concatenates user input." },
    { ...samples.sandbox_result },
    { ...samples.done, stopReason: "finished", steps: 1 },
  ];
  const legacy = {
    v: 1,
    id: "legacy-run",
    createdAt: "2026-12-23T10:00:00.000Z",
    expiresAt: null,
    target: null,
    label: "acme/app#7",
    provider: "mock",
    model: "mock-1",
    simulated: true,
    events: legacyEvents.map((event, seq) => ({ ...envelope, seq, ...event })),
  };

  /** The P4 fields per event type; none may appear (not even as `undefined`) when parsing an older run. */
  const p4Fields: Partial<Record<RunEvent["type"], string[]>> = {
    step_started: ["agent"],
    finding: ["callId"],
    verdict: ["stage"],
    sandbox_result: ["language", "command", "testPath", "testCode", "timedOut", "error"],
    done: ["mode", "sandbox", "costUsd"],
  };

  it("parses a hand-written v1 recording without the new fields to an identical object", () => {
    const parsed = parseRecording(legacy);
    expect(parsed).not.toBeNull();
    expect(parsed).toStrictEqual(legacy);
    for (const event of parsed?.events ?? []) {
      for (const field of p4Fields[event.type] ?? []) expect(event, `${event.type}.${field}`).not.toHaveProperty(field);
    }
  });

  it("parses every bundled demo recording to an identical object", async () => {
    const names = (await readdir(DEFAULT_DEMO_RECORDINGS_ROOT)).filter((name) => name.endsWith(".json")).sort();
    expect(names.length).toBeGreaterThanOrEqual(6);
    for (const name of names) {
      const raw: unknown = JSON.parse(await readFile(join(DEFAULT_DEMO_RECORDINGS_ROOT, name), "utf8"));
      expect(parseRecording(raw), name).toStrictEqual(raw);
    }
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
