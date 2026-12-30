/**
 * `buildRunReport`, `failsThreshold` and `formatRunReportText` (P5-T02) over real Mock runs of the bundled demo
 * examples (events collected from `reviewTarget`), the bundled recordings, a scripted provider failure and
 * hand-written event streams. No network, no keys.
 */
import { describe, expect, it } from "vitest";

import { getDemoCatalog } from "../demo/catalog";
import { InputError, ProviderError } from "../errors";
import { createRunEmitter, REVIEW_MODES, type ReviewMode, type RunEvent, type RunEventOf } from "../events";
import { createMockProvider, MOCK_MODEL } from "../llm/mock";
import type { FindingWithId, Severity } from "../review/schema";
import {
  buildRunReport,
  FAIL_ON_LEVELS,
  failsThreshold,
  formatRunReportText,
  INVALID_RUN_EVENTS_MESSAGE,
  isFailOn,
  RUN_NOT_FINISHED_MESSAGE,
  RUN_REPORT_VERSION,
  type RunReport,
  RunReportSchema,
  SEVERITY_RANK,
  SIMULATED_REPORT_LINE,
  type FailOn,
} from "./report";
import { reviewTarget, type ReviewTargetOutcome } from "./review-target";

const DEMO_SLUG = "ts-sql-injection";
const MOCK_RUN_BY = { provider: "mock", model: MOCK_MODEL, simulated: true } as const;

async function demoRun(
  slug: string,
  mode: ReviewMode,
): Promise<{ outcome: ReviewTargetOutcome; events: RunEvent[]; done: RunEventOf<"done"> }> {
  const events: RunEvent[] = [];
  const outcome = await reviewTarget({ demo: slug }, {
    provider: createMockProvider(),
    mode,
    emit: (event) => events.push(event),
  });
  const done = events.at(-1);
  if (done?.type !== "done") throw new Error(`expected a done event, got ${done?.type}`);
  return { outcome, events, done };
}

/** The dropped finding ids of a stream, computed independently of `buildRunReport`. */
function droppedIds(events: readonly RunEvent[]): Set<string> {
  return new Set(
    events.flatMap((event) => (event.type === "verdict" && event.decision === "dropped" ? [event.findingId] : [])),
  );
}

function finding(id: string, severity: Severity, overrides: Partial<FindingWithId> = {}): FindingWithId {
  return {
    id,
    category: "bug",
    severity,
    file: "src/app.ts",
    line: 10,
    endLine: null,
    issue: `Issue ${id}`,
    suggestion: `Suggestion ${id}`,
    fixedCode: null,
    ...overrides,
  };
}

/** A hand-written stream through the real emitter (validated envelopes, seq 0..n-1). */
function stream(runId: string, build: (emit: ReturnType<typeof createRunEmitter>["emit"]) => void): RunEvent[] {
  const events: RunEvent[] = [];
  const emitter = createRunEmitter(runId, (event) => events.push(event));
  build((input) => emitter.emit(input));
  return events;
}

const USAGE = { inputTokens: 120, outputTokens: 30 };

function doneReport(findings: FindingWithId[], overrides: Partial<RunEventOf<"done">> = {}): RunReport {
  const events = stream("run-done", (emit) => {
    for (const item of findings) emit({ type: "finding", finding: item });
    emit({
      type: "done",
      summary: "Two problems.",
      overallScore: 6,
      findingCount: findings.length,
      usage: USAGE,
      provider: "anthropic",
      model: "claude-test",
      simulated: false,
      durationMs: 1234,
      stopReason: "finished",
      steps: 4,
      ...overrides,
    });
  });
  return buildRunReport(events, { label: "o/r#1", runBy: { provider: null, model: null, simulated: false } });
}

describe("buildRunReport on real Mock runs", () => {
  const examples = getDemoCatalog().examples;

  it.each(REVIEW_MODES)("matches the outcome and the done event of every demo example (%s)", async (mode) => {
    expect(examples.length).toBeGreaterThan(0);
    let droppedSeen = 0;
    for (const example of examples) {
      const { outcome, events, done } = await demoRun(example.slug, mode);
      droppedSeen += droppedIds(events).size;
      const report = buildRunReport(events, { label: outcome.label, runBy: MOCK_RUN_BY });

      expect(RunReportSchema.safeParse(report).success).toBe(true);
      expect(report.findings).toEqual(outcome.result.findings);
      expect(report.droppedCount).toBe(droppedIds(events).size);
      expect(report).toEqual({
        v: RUN_REPORT_VERSION,
        runId: done.runId,
        label: `demo/${example.slug}`,
        status: "done",
        provider: done.provider,
        model: done.model,
        simulated: true,
        mode,
        summary: done.summary,
        overallScore: done.overallScore,
        findings: outcome.result.findings,
        droppedCount: droppedIds(events).size,
        usage: done.usage,
        costUsd: null, // a simulated run costs nothing worth reporting
        durationMs: done.durationMs,
        stopReason: done.stopReason,
        sandbox: mode === "multi-agent" ? "off" : null,
        error: null,
      });
      expect(report.findings).toHaveLength(done.findingCount);
      if (mode === "multi-agent" && outcome.mode === "multi-agent") {
        const dropped = outcome.verdicts.filter((verdict) => verdict.decision === "dropped");
        expect(report.droppedCount).toBe(dropped.length);
        expect(report.findings.length + report.droppedCount).toBe(outcome.reported.length);
      } else {
        expect(report.droppedCount).toBe(0);
      }
    }
    // At least one multi-agent run exercises the dropped-verdict subtraction.
    if (mode === "multi-agent") expect(droppedSeen).toBeGreaterThan(0);
  });

  it("does not share objects with the events", async () => {
    const { outcome, events } = await demoRun(DEMO_SLUG, "single-agent");
    const report = buildRunReport(events, { label: outcome.label, runBy: MOCK_RUN_BY });
    expect(report.findings.length).toBeGreaterThan(0);
    report.findings[0].issue = "changed";
    const first = events.find((event) => event.type === "finding");
    expect(first?.type === "finding" && first.finding.issue).not.toBe("changed");
  });
});

describe("buildRunReport on the bundled recordings", () => {
  it("builds a valid report for every recording, simulated or not, with the dropped findings removed", () => {
    const recordings = getDemoCatalog().recordings;
    expect(recordings.length).toBeGreaterThan(0);
    for (const recording of recordings) {
      const report = buildRunReport(recording.events, {
        label: recording.label,
        runBy: { provider: recording.provider, model: recording.model, simulated: recording.simulated },
      });
      expect(RunReportSchema.safeParse(report).success).toBe(true);
      expect(report).toMatchObject({
        simulated: recording.simulated,
        provider: recording.provider,
        model: recording.model,
        status: "done",
        label: recording.label,
        error: null,
      });
      const dropped = droppedIds(recording.events);
      const kept = recording.events.flatMap((event) =>
        event.type === "finding" && !dropped.has(event.finding.id) ? [event.finding] : [],
      );
      expect(report.findings).toEqual(kept);
      expect(report.droppedCount).toBe(dropped.size);
    }
  });
});

describe("buildRunReport on error runs and unfinished streams", () => {
  it("reports a scripted provider failure as an error run with the runBy values", async () => {
    const events: RunEvent[] = [];
    const provider = createMockProvider({
      script: [
        () => {
          throw new ProviderError("rate_limit");
        },
      ],
    });
    await expect(
      reviewTarget({ demo: DEMO_SLUG }, { provider, emit: (event) => events.push(event) }),
    ).rejects.toBeInstanceOf(ProviderError);
    const errorEvent = events.at(-1);
    if (errorEvent?.type !== "error") throw new Error("expected an error event");

    const runBy = { provider: "openai", model: "gpt-test", simulated: false } as const;
    const report = buildRunReport(events, { label: `demo/${DEMO_SLUG}`, runBy });
    expect(RunReportSchema.safeParse(report).success).toBe(true);
    expect(report).toEqual({
      v: RUN_REPORT_VERSION,
      runId: errorEvent.runId,
      label: `demo/${DEMO_SLUG}`,
      status: "error",
      provider: "openai",
      model: "gpt-test",
      simulated: false,
      mode: "single-agent",
      summary: null,
      overallScore: null,
      findings: [],
      droppedCount: 0,
      usage: null,
      costUsd: null,
      durationMs: null,
      stopReason: null,
      sandbox: null,
      error: { code: errorEvent.code, message: errorEvent.message, retryable: errorEvent.retryable },
    });
    expect(report.error).toMatchObject({ code: "provider_rate_limit", retryable: true });
  });

  it("shows a multi-agent error run as multi-agent, from its events or from runBy.mode", async () => {
    const events: RunEvent[] = [];
    const provider = createMockProvider({
      script: [
        () => {
          throw new ProviderError("overloaded");
        },
      ],
    });
    await expect(
      reviewTarget({ demo: DEMO_SLUG }, { provider, mode: "multi-agent", emit: (event) => events.push(event) }),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(buildRunReport(events, { label: "x", runBy: MOCK_RUN_BY })).toMatchObject({
      status: "error",
      mode: "multi-agent",
      simulated: true,
      error: { code: "provider_overloaded" },
    });

    // A stream that failed before any specialist step: the caller's requested mode fills the gap.
    const early = stream("run-early", (emit) => {
      emit({ type: "step_started", stepId: "source", label: "Fetching x", kind: "tool" });
      emit({ type: "error", code: "source_not_found", message: "Not found.", retryable: false });
    });
    expect(buildRunReport(early, { label: "x", runBy: MOCK_RUN_BY }).mode).toBe("single-agent");
    expect(buildRunReport(early, { label: "x", runBy: { ...MOCK_RUN_BY, mode: "multi-agent" } }).mode).toBe(
      "multi-agent",
    );
  });

  it("keeps the findings reported before an error, minus dropped ones", () => {
    const events = stream("run-partial", (emit) => {
      emit({ type: "finding", finding: finding("f1", "critical") });
      emit({ type: "finding", finding: finding("f2", "warning") });
      emit({ type: "finding", finding: finding("f3", "info") });
      emit({ type: "verdict", findingId: "f2", decision: "dropped", reason: "Duplicate.", stage: "merge" });
      emit({ type: "verdict", findingId: "f1", decision: "kept", reason: "Confirmed." });
      emit({ type: "error", code: "provider_timeout", message: "Timed out.", retryable: true });
    });
    const runBy = { provider: "anthropic", model: null, simulated: false } as const;
    const report = buildRunReport(events, { label: "o/r", runBy });
    expect(report.findings.map((item) => item.id)).toEqual(["f1", "f3"]);
    expect(report.droppedCount).toBe(1);
    expect(report).toMatchObject({ status: "error", mode: "multi-agent", provider: "anthropic", model: null });
  });

  it("counts distinct dropped ids and ignores events after the terminal event", () => {
    const events = stream("run-tail", (emit) => {
      emit({ type: "finding", finding: finding("f1", "warning") });
      emit({ type: "verdict", findingId: "f1", decision: "dropped", reason: "Duplicate.", stage: "merge" });
      emit({ type: "verdict", findingId: "f1", decision: "dropped", reason: "Again." });
      emit({
        type: "done",
        summary: "None kept.",
        overallScore: 10,
        findingCount: 0,
        usage: USAGE,
        provider: "mock",
        model: MOCK_MODEL,
        simulated: true,
        durationMs: 5,
      });
      emit({ type: "finding", finding: finding("f9", "critical") });
    });
    const report = buildRunReport(events, { label: "x", runBy: MOCK_RUN_BY });
    expect(report.findings).toEqual([]);
    expect(report.droppedCount).toBe(1);
    // A done event without the agent fields (a snippet review): single-agent, no stop reason or sandbox.
    expect(report).toMatchObject({ status: "done", mode: "single-agent", stopReason: null, sandbox: null });
  });

  it("throws InputError for a stream without a terminal event", () => {
    const unfinished = stream("run-open", (emit) => {
      emit({ type: "step_started", stepId: "source", label: "Fetching x", kind: "tool" });
      emit({ type: "finding", finding: finding("f1", "critical") });
    });
    for (const events of [unfinished, []]) {
      expect(() => buildRunReport(events, { label: "x", runBy: MOCK_RUN_BY })).toThrow(InputError);
      expect(() => buildRunReport(events, { label: "x", runBy: MOCK_RUN_BY })).toThrow(RUN_NOT_FINISHED_MESSAGE);
    }
  });

  it("throws InputError for events that cannot form a valid report (unvalidated input)", () => {
    const events = stream("run-bad", (emit) => {
      emit({ type: "error", code: "internal_error", message: "x", retryable: false });
    });
    const forged = [{ ...events[0], runId: "" }] as RunEvent[];
    expect(() => buildRunReport(forged, { label: "x", runBy: MOCK_RUN_BY })).toThrow(INVALID_RUN_EVENTS_MESSAGE);
  });
});

describe("failsThreshold", () => {
  const sets: Record<string, FindingWithId[]> = {
    none: [],
    info: [finding("f1", "info")],
    warning: [finding("f1", "info"), finding("f2", "warning")],
    critical: [finding("f1", "info"), finding("f2", "warning"), finding("f3", "critical")],
  };
  // expected[failOn][highest severity present]
  const expected: Record<FailOn, Record<string, boolean>> = {
    none: { none: false, info: false, warning: false, critical: false },
    info: { none: false, info: true, warning: true, critical: true },
    warning: { none: false, info: false, warning: true, critical: true },
    critical: { none: false, info: false, warning: false, critical: true },
  };

  it("fails when any kept finding ranks at least the level, never for none", () => {
    expect(FAIL_ON_LEVELS).toEqual(["none", "info", "warning", "critical"]);
    expect(SEVERITY_RANK).toEqual({ critical: 3, warning: 2, info: 1 });
    for (const level of FAIL_ON_LEVELS) {
      for (const [name, findings] of Object.entries(sets)) {
        expect(failsThreshold(doneReport(findings), level), `${level} x ${name}`).toBe(expected[level][name]);
      }
    }
  });

  it("never fails an error run, whatever its findings", () => {
    for (const level of FAIL_ON_LEVELS) {
      for (const findings of Object.values(sets)) {
        const events = stream("run-err", (emit) => {
          for (const item of findings) emit({ type: "finding", finding: item });
          emit({ type: "error", code: "provider_timeout", message: "Timed out.", retryable: true });
        });
        const report = buildRunReport(events, { label: "x", runBy: MOCK_RUN_BY });
        expect(failsThreshold(report, level)).toBe(false);
      }
    }
  });

  it("isFailOn accepts exactly the levels", () => {
    for (const level of FAIL_ON_LEVELS) expect(isFailOn(level)).toBe(true);
    for (const bad of ["", "Warning", "error", null, undefined, 2, ["info"]]) expect(isFailOn(bad)).toBe(false);
  });
});

describe("formatRunReportText", () => {
  it("prints the SIMULATED line exactly when the run is simulated", async () => {
    const { outcome, events } = await demoRun(DEMO_SLUG, "single-agent");
    const simulated = formatRunReportText(buildRunReport(events, { label: outcome.label, runBy: MOCK_RUN_BY }));
    expect(simulated.split("\n")).toContain(SIMULATED_REPORT_LINE);
    expect(SIMULATED_REPORT_LINE).toBe("SIMULATED: Mock provider, pattern heuristics only - not a real AI review.");

    const real = formatRunReportText(doneReport([finding("f1", "warning")]));
    expect(real).not.toContain("SIMULATED");
  });

  it("lists every finding's location, grouped critical -> warning -> info, deterministically", async () => {
    const report = doneReport([
      finding("f1", "info", { file: "a.ts", line: 3 }),
      finding("f2", "critical", { file: "b.ts", line: 7, endLine: 9, category: "security" }),
      finding("f3", "warning", { file: "c.ts", line: 1 }),
      finding("f4", "critical", { file: "d.ts", line: 2, endLine: 2 }),
    ]);
    const text = formatRunReportText(report);
    expect(formatRunReportText(report)).toBe(text);
    expect(text).toContain("Review: o/r#1");
    expect(text).toContain("Status: done");
    expect(text).toContain("Provider: anthropic | Model: claude-test | Mode: single-agent");
    expect(text).toContain("Summary: Two problems.");
    expect(text).toContain("Score: 6/10");
    expect(text).toContain("- [critical] security b.ts:7-9 Issue f2");
    expect(text).toContain("    Suggestion: Suggestion f2");
    expect(text).toContain("- [critical] bug d.ts:2 Issue f4");
    expect(text).toContain("a.ts:3");
    expect(text).toContain("c.ts:1");
    const order = ["Issue f2", "Issue f4", "Issue f3", "Issue f1"].map((issue) => text.indexOf(issue));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toContain("No findings.");
    expect(text).not.toContain("Dropped");

    // Every finding of a real multi-agent run is present by its file:line.
    const { outcome, events } = await demoRun(DEMO_SLUG, "multi-agent");
    const real = buildRunReport(events, { label: outcome.label, runBy: MOCK_RUN_BY });
    const realText = formatRunReportText(real);
    expect(real.findings.length).toBeGreaterThan(0);
    for (const item of real.findings) expect(realText).toContain(`${item.file}:${item.line}`);
    expect(realText).toContain("Mode: multi-agent");
  });

  it("puts the title in the finding's line and the issue below it", () => {
    const report = doneReport([
      finding("f1", "critical", { file: "a.ts", line: 3, title: "SQL built from input", issue: "The id is\nconcatenated." }),
      finding("f2", "critical", { file: "b.ts", line: 4 }),
    ]);
    expect(report.findings[0].title).toBe("SQL built from input");
    expect("title" in report.findings[1]).toBe(false);
    const text = formatRunReportText(report);
    expect(text).toContain(
      [
        "- [critical] bug a.ts:3 SQL built from input",
        "    Issue: The id is concatenated.",
        "    Suggestion: Suggestion f1",
        "- [critical] bug b.ts:4 Issue f2",
        "    Suggestion: Suggestion f2",
        "",
      ].join("\n"),
    );
  });

  it("keeps an untrusted title on its line", () => {
    const esc = String.fromCharCode(27);
    const text = formatRunReportText(doneReport([finding("f1", "warning", { title: `a${esc}[2J\nb \u202ec` })]));
    expect(text).not.toContain(esc);
    expect(text).toMatch(/^- \[warning\] .* a \[2J b c$/m);
  });

  it.each([
    [undefined, null, null],
    [0.0375, 0.0375, "Cost: about $0.04 at list price"],
    [1.5, 1.5, "Cost: about $1.50 at list price"],
    [0.004, 0.004, "Cost: under $0.01 at list price"],
  ])("reports a cost of %s", (costUsd, reported, line) => {
    const report = doneReport([], { costUsd });
    expect(report.costUsd).toBe(reported);
    const lines = formatRunReportText(report).split("\n");
    expect(lines.filter((entry) => entry.startsWith("Cost:"))).toEqual(line === null ? [] : [line]);
    if (line !== null) expect(lines.indexOf(line)).toBe(lines.findIndex((entry) => entry.startsWith("Score:")) + 1);
  });

  it("says No findings., shows the dropped count and the error of an error run", () => {
    expect(formatRunReportText(doneReport([]))).toContain("\nNo findings.\n");

    const events = stream("run-err", (emit) => {
      emit({ type: "finding", finding: finding("f1", "warning") });
      emit({ type: "verdict", findingId: "f1", decision: "dropped", reason: "Duplicate.", stage: "merge" });
      emit({ type: "error", code: "provider_timeout", message: "The AI provider timed out.", retryable: true });
    });
    const text = formatRunReportText(buildRunReport(events, { label: "o/r", runBy: MOCK_RUN_BY }));
    expect(text).toContain("Status: error");
    expect(text).toContain("Error: provider_timeout - The AI provider timed out.");
    expect(text).toContain(SIMULATED_REPORT_LINE);
    expect(text).toContain("No findings.");
    expect(text).toMatch(/Dropped findings .*: 1\n/);
    expect(text).not.toContain("Summary:");
    expect(text).not.toContain("Score:");
  });

  it("strips terminal control and bidi characters from untrusted text and keeps each value on one line", () => {
    const esc = String.fromCharCode(27);
    const report = doneReport([
      finding("f1", "critical", {
        file: `src/${esc}[31mred.ts`,
        issue: `Bad${esc}]0;title${String.fromCharCode(7)} input\nsecond line \u202eevil`,
        suggestion: "Use\r\nparameters.",
      }),
    ]);
    const text = formatRunReportText(report);
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    const line = text.split("\n").find((entry) => entry.startsWith("- [critical]"));
    expect(line).toBe("- [critical] bug src/ [31mred.ts:10 Bad ]0;title input second line evil");
    expect(text).toContain("    Suggestion: Use parameters.");
  });
});
