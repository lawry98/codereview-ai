import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { InputError } from "../errors";
import { createRunEmitter, RunEventSchema, type RunEvent, type RunEventInput } from "../events";
import { DEFAULT_DEMO_RECORDINGS_ROOT } from "../demo/fs";
import { createMockProvider } from "../llm/mock";
import { reviewCode } from "../review/review-code";
import type { ReviewedSource } from "../source/reviewed";
import {
  createRunRecorder,
  MAX_RECORDING_BYTES,
  MAX_RECORDING_EVENTS,
  parseRecording,
  recordingByteLength,
  RUN_RECORDING_VERSION,
  RunRecordingSchema,
  type RunRecording,
} from "./recording";

const T0 = Date.parse("2026-12-23T10:00:00.000Z");

const done: RunEventInput = {
  type: "done",
  summary: "Simulated review: one issue found.",
  overallScore: 6,
  findingCount: 1,
  usage: { inputTokens: 10, outputTokens: 5 },
  provider: "mock",
  model: "mock-1",
  simulated: true,
  durationMs: 12,
  stopReason: "finished",
  steps: 1,
};

const body: RunEventInput[] = [
  { type: "step_started", stepId: "step-1", label: "Step 1", kind: "tool" },
  { type: "tool_call", stepId: "step-1", callId: "c1", name: "read_file", input: { path: "src/a.ts" } },
  {
    type: "finding",
    finding: {
      id: "f1",
      category: "security",
      severity: "critical",
      file: "src/a.ts",
      line: 3,
      endLine: 4,
      issue: "SQL built from user input",
      suggestion: "Use a parameterised query",
      fixedCode: null,
    },
  },
  { type: "tool_result", stepId: "step-1", callId: "c1", name: "read_file", ok: true, summary: "Read 12 lines" },
];

/** Stamps events the way a real run does (one runId, seq 0.., one second apart). */
function stamp(inputs: RunEventInput[], runId = "run_1"): RunEvent[] {
  const events: RunEvent[] = [];
  let tick = 0;
  const emitter = createRunEmitter(runId, (event) => events.push(event), { now: () => new Date(T0 + tick++ * 1000) });
  for (const input of inputs) emitter.emit(input);
  return events;
}

function recording(events: RunEvent[], overrides: Partial<RunRecording> = {}): RunRecording {
  return {
    v: RUN_RECORDING_VERSION,
    id: "rec_1",
    createdAt: "2026-12-23T10:00:00.000Z",
    expiresAt: null,
    target: { kind: "demo", slug: "ts-sql-injection" },
    label: "demo/ts-sql-injection",
    provider: "mock",
    model: "mock-1",
    simulated: true,
    events,
    ...overrides,
  };
}

function issuesOf(value: unknown): string[] {
  const result = RunRecordingSchema.safeParse(value);
  expect(result.success).toBe(false);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

describe("the reviewed source and finding titles", () => {
  const source: ReviewedSource = {
    headSha: "3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394",
    title: "Sign users in with a JWT",
    files: [
      {
        path: "src/a.ts",
        previousPath: null,
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -1 +1 @@\n-a\n+b",
        omitted: null,
        truncated: false,
      },
    ],
    moreFiles: false,
  };
  const meta = {
    id: "rec_1",
    target: { kind: "github_pr", owner: "o", repo: "r", number: 1 },
    label: "o/r#1",
    provider: "mock",
    model: "mock-1",
    simulated: true,
  } as const;

  it("keeps recordings from before byte for byte", async () => {
    const old = JSON.stringify(recording(stamp([...body, done])));
    expect(JSON.stringify(parseRecording(JSON.parse(old)))).toBe(old);

    const names = (await readdir(DEFAULT_DEMO_RECORDINGS_ROOT)).filter((name) => name.endsWith(".json"));
    expect(names.length).toBeGreaterThanOrEqual(6);
    for (const name of names) {
      const raw: unknown = JSON.parse(await readFile(join(DEFAULT_DEMO_RECORDINGS_ROOT, name), "utf8"));
      expect(JSON.stringify(parseRecording(raw)), name).toBe(JSON.stringify(raw));
    }
  });

  it("holds the source next to the events", () => {
    const valid = recording(stamp([...body, done]), { source });
    expect(parseRecording(valid)).toEqual(valid);
    expect(JSON.stringify(parseRecording(JSON.parse(JSON.stringify(valid))))).toBe(JSON.stringify(valid));
    expect(parseRecording({ ...valid, source: { ...source, headSha: "main" } })).toBeNull();
    expect(parseRecording({ ...valid, source: null })).toBeNull();
  });

  it("is written by the recorder only when there is one", () => {
    const recorder = createRunRecorder();
    for (const event of stamp([...body, done])) recorder.sink(event);
    expect(recorder.toRecording({ ...meta, source }).source).toEqual(source);
    expect("source" in recorder.toRecording(meta)).toBe(false);
    expect("source" in recorder.toRecording({ ...meta, source: null })).toBe(false);
    expect("source" in recorder.toRecording({ ...meta, source: undefined })).toBe(false);
  });

  it("is dropped by a server that does not know it yet, and the rest still loads", () => {
    const older = RunRecordingSchema.safeParse({ ...recording(stamp([...body, done])), later: { any: 1 } });
    expect(older.success && "later" in older.data).toBe(false);
  });
});

describe("RunRecordingSchema", () => {
  it("accepts a complete, consistent run", () => {
    const valid = recording(stamp([...body, done]));
    expect(RunRecordingSchema.parse(valid)).toEqual(valid);
    expect(parseRecording(valid)).toEqual(valid);
  });

  it("accepts a run that ended with an error (no done fields to match)", () => {
    const events = stamp([body[0], { type: "error", code: "provider_auth", message: "Rejected", retryable: false }]);
    expect(parseRecording(recording(events, { provider: "anthropic", model: "claude-opus-5-5", simulated: false })))
      .not.toBeNull();
  });

  it("rejects events from more than one run", () => {
    const events = stamp([...body, done]);
    events[2] = { ...events[2], runId: "run_2" };
    expect(issuesOf(recording(events))).toEqual(["events.2.runId: Every event must belong to the same run"]);
  });

  it("rejects a seq gap and out-of-order events", () => {
    const events = stamp([...body, done]);
    const gap = events.map((event, index) => (index >= 2 ? { ...event, seq: event.seq + 1 } : event));
    expect(issuesOf(recording(gap))).toEqual([expect.stringMatching(/^events\.2\.seq: Expected seq 2/)]);

    const swapped = [events[1], events[0], ...events.slice(2)];
    expect(issuesOf(recording(swapped))).toEqual([expect.stringMatching(/^events\.0\.seq: Expected seq 0/)]);

    const notFromZero = stamp([...body, done]).map((event) => ({ ...event, seq: event.seq + 1 }));
    expect(issuesOf(recording(notFromZero))[0]).toMatch(/^events\.0\.seq/);
  });

  it("rejects a run without a terminal event", () => {
    expect(issuesOf(recording(stamp(body)))).toEqual(["events: The run has no terminal (done or error) event"]);
  });

  it("rejects a run with two terminal events", () => {
    const events = stamp([...body, done, { type: "error", code: "internal_error", message: "x", retryable: false }]);
    expect(issuesOf(recording(events))).toEqual([
      "events.5: The run has more than one terminal (done or error) event",
    ]);
  });

  it("rejects a terminal event that is not last", () => {
    const events = stamp([body[0], done, body[1]]);
    expect(issuesOf(recording(events))).toEqual(["events.1: The terminal (done or error) event must be the last event"]);
  });

  it("rejects metadata that disagrees with the done event", () => {
    const events = stamp([...body, done]);
    expect(issuesOf(recording(events, { simulated: false }))).toEqual(["simulated: Must equal the done event's simulated"]);
    expect(issuesOf(recording(events, { provider: "anthropic" }))).toEqual([
      "provider: Must equal the done event's provider",
    ]);
    expect(issuesOf(recording(events, { model: "claude-opus-5-5" }))).toEqual(["model: Must equal the done event's model"]);
  });

  it("rejects more than MAX_RECORDING_EVENTS events", () => {
    const steps: RunEventInput[] = Array.from({ length: MAX_RECORDING_EVENTS }, (_, index) => ({
      type: "step_started",
      stepId: `step-${index}`,
      label: "Step",
      kind: "tool",
    }));
    const atMax = stamp([...steps.slice(1), done]);
    expect(atMax).toHaveLength(MAX_RECORDING_EVENTS);
    expect(parseRecording(recording(atMax))).not.toBeNull();

    const overMax = stamp([...steps, done]);
    expect(issuesOf(recording(overMax))).toEqual([expect.stringMatching(/^events: Too big/)]);
  });

  it("rejects invalid metadata and an empty run", () => {
    const events = stamp([...body, done]);
    expect(parseRecording(recording(events, { id: "../etc" }))).toBeNull();
    expect(parseRecording(recording(events, { id: "x".repeat(65) }))).toBeNull();
    expect(parseRecording(recording(events, { label: "" }))).toBeNull();
    expect(parseRecording(recording(events, { label: "x".repeat(201) }))).toBeNull();
    expect(parseRecording(recording(events, { createdAt: "yesterday" }))).toBeNull();
    expect(parseRecording({ ...recording(events), v: 2 })).toBeNull();
    expect(parseRecording(recording([]))).toBeNull();
    expect(parseRecording(null)).toBeNull();
    expect(parseRecording("{}")).toBeNull();
  });
});

describe("recordingByteLength", () => {
  it("counts UTF-8 bytes of the JSON", () => {
    const ascii = recording(stamp([...body, done]));
    expect(recordingByteLength(ascii)).toBe(JSON.stringify(ascii).length);

    const accented = recording(stamp([...body, done]), { label: "Revisi\u00f3n \u2713" });
    const bytes = recordingByteLength(accented);
    expect(bytes).toBe(Buffer.byteLength(JSON.stringify(accented), "utf8"));
    expect(bytes).toBe(JSON.stringify(accented).length + 1 + 2);
    expect(bytes).toBeLessThan(MAX_RECORDING_BYTES);
  });
});

describe("createRunRecorder", () => {
  it("records a real Mock run as a valid recording", async () => {
    const provider = createMockProvider();
    const recorder = createRunRecorder();

    const outcome = await reviewCode(
      { code: "def f(items):\n    for i in range(len(items)):\n        print(items[i])\n", language: "python" },
      { provider, emit: recorder.sink, runId: "rec_mock" },
    );

    const result = recorder.toRecording({
      id: "rec_mock",
      target: null,
      label: "Python snippet",
      provider: provider.id,
      model: provider.model,
      simulated: provider.simulated,
    });

    expect(parseRecording(result)).toEqual(result);
    expect(result).toMatchObject({ v: 1, id: "rec_mock", expiresAt: null, target: null, simulated: true });
    expect(result.createdAt).toBe(result.events[0].ts);
    expect(result.events.every((event) => RunEventSchema.safeParse(event).success)).toBe(true);
    expect(result.events.at(-1)).toMatchObject({ type: "done", provider: "mock", simulated: true });
    expect(result.events.filter((event) => event.type === "finding")).toHaveLength(outcome.result.findings.length);
  });

  it("uses explicit createdAt and expiresAt", () => {
    const recorder = createRunRecorder();
    for (const event of stamp([...body, done])) recorder.sink(event);
    const result = recorder.toRecording({
      id: "rec_1",
      target: { kind: "github_pr", owner: "o", repo: "r", number: 1 },
      label: "o/r#1",
      provider: "mock",
      model: "mock-1",
      simulated: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      expiresAt: "2027-01-23T00:00:00.000Z",
    });
    expect(result).toMatchObject({ createdAt: "2026-12-24T00:00:00.000Z", expiresAt: "2027-01-23T00:00:00.000Z" });
  });

  it("returns a copy of the captured events", () => {
    const recorder = createRunRecorder();
    const events = stamp([...body, done]);
    for (const event of events) recorder.sink(event);

    const copy = recorder.events();
    expect(copy).toEqual(events);
    copy.length = 0;
    expect(recorder.events()).toHaveLength(events.length);
  });

  it("throws InputError with issues for an incomplete or inconsistent run", () => {
    const meta = { id: "rec_1", target: null, label: "x", provider: "mock", model: "mock-1", simulated: true } as const;

    const incomplete = createRunRecorder();
    for (const event of stamp(body)) incomplete.sink(event);
    const error = (() => {
      try {
        incomplete.toRecording(meta);
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(InputError);
    expect((error as InputError).issues).toEqual(["events: The run has no terminal (done or error) event"]);

    expect(() => createRunRecorder().toRecording(meta)).toThrow(InputError);

    const mismatched = createRunRecorder();
    for (const event of stamp([...body, done])) mismatched.sink(event);
    expect(() => mismatched.toRecording({ ...meta, simulated: false })).toThrow(InputError);
  });

  it("never throws from its sink and stops growing past the event cap", () => {
    const recorder = createRunRecorder();
    const [event] = stamp([body[0]]);
    expect(() => {
      for (let i = 0; i < MAX_RECORDING_EVENTS + 50; i += 1) recorder.sink({ ...event, seq: i });
    }).not.toThrow();
    expect(recorder.events()).toHaveLength(MAX_RECORDING_EVENTS + 1);
  });
});
