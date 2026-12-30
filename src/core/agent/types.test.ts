import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, expectTypeOf, it } from "vitest";

import { RUN_STOP_REASONS, type RunStopReason } from "../events";
import {
  AGENT_LIMIT_NAMES,
  AGENT_TOOL_NAMES,
  DEFAULT_AGENT_LIMITS,
  HARD_AGENT_LIMITS,
  isAgentToolName,
  resolveAgentLimits,
  type AgentLimits,
  type AgentLoopResult,
  type AgentOutcome,
  type AgentStopReason,
} from "./types";

describe("agent tool names", () => {
  it("lists the six tools", () => {
    expect(AGENT_TOOL_NAMES).toEqual([
      "get_pr_diff",
      "list_files",
      "read_file",
      "search_code",
      "report_finding",
      "finish",
    ]);
  });

  it("recognises only known tool names", () => {
    for (const name of AGENT_TOOL_NAMES) expect(isAgentToolName(name)).toBe(true);
    expect(isAgentToolName("write_file")).toBe(false);
    expect(isAgentToolName("Finish")).toBe(false);
    expect(isAgentToolName("")).toBe(false);
  });
});

describe("agent limits", () => {
  it("uses the documented defaults", () => {
    expect(DEFAULT_AGENT_LIMITS).toEqual({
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
    expect(HARD_AGENT_LIMITS.maxFileReads).toBe(400);
    expect(AGENT_LIMIT_NAMES).toContain("maxFileReads");
  });

  it("caps every limit at twice its default", () => {
    expect(Object.keys(HARD_AGENT_LIMITS)).toEqual(Object.keys(DEFAULT_AGENT_LIMITS));
    expect([...AGENT_LIMIT_NAMES]).toEqual(Object.keys(DEFAULT_AGENT_LIMITS));
    for (const name of AGENT_LIMIT_NAMES) {
      expect(HARD_AGENT_LIMITS[name]).toBe(DEFAULT_AGENT_LIMITS[name] * 2);
    }
  });

  it("freezes the shared limit objects", () => {
    expect(Object.isFrozen(DEFAULT_AGENT_LIMITS)).toBe(true);
    expect(Object.isFrozen(HARD_AGENT_LIMITS)).toBe(true);
  });
});

describe("resolveAgentLimits", () => {
  it("returns a fresh copy of the defaults without overrides", () => {
    for (const overrides of [undefined, null, {}]) {
      const limits = resolveAgentLimits(overrides);
      expect(limits).toEqual(DEFAULT_AGENT_LIMITS);
      expect(limits).not.toBe(DEFAULT_AGENT_LIMITS);
    }
    const limits = resolveAgentLimits();
    limits.maxSteps = 1;
    expect(DEFAULT_AGENT_LIMITS.maxSteps).toBe(20);
  });

  it("lets callers lower limits", () => {
    expect(resolveAgentLimits({ maxSteps: 2, maxToolCalls: 1, maxWallTimeMs: 50 })).toEqual({
      ...DEFAULT_AGENT_LIMITS,
      maxSteps: 2,
      maxToolCalls: 1,
      maxWallTimeMs: 50,
    });
  });

  it("allows values up to the hard cap and clamps anything above it", () => {
    expect(resolveAgentLimits({ maxSteps: 40 }).maxSteps).toBe(40);
    expect(resolveAgentLimits({ maxSteps: 41 }).maxSteps).toBe(40);
    expect(resolveAgentLimits({ maxTotalTokens: 10_000_000 }).maxTotalTokens).toBe(800_000);
    expect(resolveAgentLimits({ maxWallTimeMs: Number.POSITIVE_INFINITY }).maxWallTimeMs).toBe(480_000);
  });

  it("resolves the file-read budget like the other limits", () => {
    expect(resolveAgentLimits().maxFileReads).toBe(200);
    expect(resolveAgentLimits({ maxFileReads: 25.7 }).maxFileReads).toBe(25);
    expect(resolveAgentLimits({ maxFileReads: 400 }).maxFileReads).toBe(400);
    expect(resolveAgentLimits({ maxFileReads: 5_000 }).maxFileReads).toBe(400);
    expect(resolveAgentLimits({ maxFileReads: Number.POSITIVE_INFINITY }).maxFileReads).toBe(400);
    expect(resolveAgentLimits({ maxFileReads: 0 }).maxFileReads).toBe(200);
    expect(resolveAgentLimits({ maxFileReads: "9" } as unknown as Partial<AgentLimits>).maxFileReads).toBe(200);
  });

  it.each([0, -1, -0.5, Number.NaN, Number.NEGATIVE_INFINITY, 0.9])("falls back to the default for %s", (value) => {
    expect(resolveAgentLimits({ maxFindings: value }).maxFindings).toBe(DEFAULT_AGENT_LIMITS.maxFindings);
  });

  it("floors fractional values to integers", () => {
    expect(resolveAgentLimits({ maxSteps: 2.9 }).maxSteps).toBe(2);
    expect(resolveAgentLimits({ maxFindings: 1.5 }).maxFindings).toBe(1);
    for (const value of Object.values(resolveAgentLimits({ maxSteps: 3.3, maxFileBytes: 1234.56 }))) {
      expect(Number.isInteger(value)).toBe(true);
    }
  });

  it("ignores non-numeric values and unknown keys from untrusted input", () => {
    const untrusted = { maxSteps: "5", maxToolCalls: null, maxFindings: true, unknownLimit: 3 } as unknown as Partial<AgentLimits>;
    const limits = resolveAgentLimits(untrusted);
    expect(limits).toEqual(DEFAULT_AGENT_LIMITS);
    expect(limits).not.toHaveProperty("unknownLimit");
  });
});

describe("agent outcome types", () => {
  it("reuses the run stop reasons", () => {
    expectTypeOf<AgentStopReason>().toEqualTypeOf<RunStopReason>();
    const reasons: readonly AgentStopReason[] = RUN_STOP_REASONS;
    expect(reasons).toContain("finished");
  });

  it("describes loop results and outcomes", () => {
    const loop: AgentLoopResult = {
      summary: null,
      overallScore: null,
      usage: { inputTokens: 10, outputTokens: 5 },
      unansweredCalls: 1,
      steps: 2,
      toolCalls: 3,
      stopReason: "step_limit",
      model: "mock-model",
    };
    const outcome: AgentOutcome = {
      runId: "run-1",
      result: { summary: "Simulated review", overallScore: 9, findings: [], improvedCode: null },
      usage: loop.usage,
      provider: "mock",
      model: loop.model,
      simulated: true,
      durationMs: 12,
      label: "o/r#1",
      steps: loop.steps,
      stopReason: loop.stopReason,
    };
    expect(outcome.stopReason).toBe("step_limit");
    expectTypeOf<AgentOutcome["result"]["improvedCode"]>().toEqualTypeOf<string | null>();
  });

  it("stays SDK-free with type-only imports so client components can import it", () => {
    const text = readFileSync(fileURLToPath(new URL("./types.ts", import.meta.url)), "utf8");
    const imports = [...text.matchAll(/^import\s[^;]*?;/gm)].map((match) => match[0]);
    expect(imports.length).toBeGreaterThan(0);
    for (const statement of imports) expect(statement).toMatch(/^import type /);
  });
});
