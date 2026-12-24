import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { AGENT_LIMIT_NAMES, DEFAULT_AGENT_LIMITS, HARD_AGENT_LIMITS, type AgentLimits } from "../agent/types";
import { formatIssues, InputError } from "../errors";
import { REVIEW_MODES, RUN_STOP_REASONS } from "../events";
import { getModelPrice, type ModelPrice } from "../llm/pricing";
import type { ProviderId } from "../llm/types";
import { FINDING_CATEGORIES, SEVERITIES } from "../review/schema";
import { LINE_TOLERANCE, MATCHING_RULE_VERSION } from "./rules";
import {
  AgentLimitsSchema,
  EVAL_MODES,
  EVAL_RESULTS_VERSION,
  evalConfigId,
  evalResultsId,
  EvalResultsSchema,
  MAX_EVAL_ISSUE_CHARS,
  MAX_EVAL_RESULTS_BYTES,
  parseEvalResults,
  PUBLISHED_EVAL_INDEX_VERSION,
  PublishedEvalIndexSchema,
  PublishedEvalResultsSchema,
  SuiteSummarySchema,
  type EvalCaseResult,
  type EvalExpectedBug,
  type EvalGroupRecall,
  type EvalResults,
  type PublishedEvalIndex,
  type SuiteSummary,
} from "./schema";

// Every results object below is built in test code with `simulated` set explicitly. The numbers are synthetic
// fixtures for the schema rules, not measurements, and nothing here is written to disk.

function priceOf(provider: ProviderId, model: string): ModelPrice {
  const row = getModelPrice(provider, model);
  if (!row) throw new Error(`no price for ${provider} ${model}`);
  return { ...row };
}

function suite(): SuiteSummary {
  return {
    caseCount: 3,
    demoCount: 1,
    evalCount: 2,
    cleanCount: 1,
    bugCount: 3,
    byLanguage: { typescript: 2, python: 1 },
    byCategory: { bug: 1, security: 1, performance: 1, best_practice: 0, refactoring: 0 },
    digest: "ab".repeat(32),
  };
}

/** Demo case, two planted bugs: one matched, one missed; findings: one match, one false positive, one neutral. */
function buggyDoneCase(): EvalCaseResult {
  return {
    id: "ts-cache-key",
    origin: "demo",
    languages: ["typescript"],
    clean: false,
    status: "done",
    skipReason: null,
    errorCode: null,
    stopReason: "finished",
    steps: 4,
    latencyMs: 1200,
    costUsd: 0.012,
    usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 50 },
    model: "claude-opus-5-5",
    expected: [
      {
        id: "b1",
        file: "src/auth.ts",
        startLine: 10,
        endLine: 12,
        category: "security",
        severity: "critical",
        title: "Fixture bug one",
      },
      {
        id: "b2",
        file: "src/cache.ts",
        startLine: 30,
        endLine: 30,
        category: "performance",
        severity: "warning",
        title: "Fixture bug two",
      },
    ],
    findings: [
      {
        id: "f1",
        file: "src/auth.ts",
        line: 11,
        endLine: null,
        category: "security",
        severity: "critical",
        issue: "Fixture finding one.",
      },
      {
        id: "f2",
        file: "src/util.ts",
        line: 5,
        endLine: null,
        category: "bug",
        severity: "warning",
        issue: "Fixture finding two.",
      },
      {
        id: "f3",
        file: "src/auth.ts",
        line: 40,
        endLine: 42,
        category: "security",
        severity: "info",
        issue: "Fixture finding three.",
      },
    ],
    matches: [{ bugId: "b1", findingId: "f1" }],
    missed: ["b2"],
    falsePositives: ["f2"],
    neutral: ["f3"],
    tp: 1,
    fp: 1,
    fn: 1,
  };
}

/** Clean eval case with one false positive. */
function cleanDoneCase(): EvalCaseResult {
  return {
    id: "clean-ts-range",
    origin: "eval",
    languages: ["typescript"],
    clean: true,
    status: "done",
    skipReason: null,
    errorCode: null,
    stopReason: "no_tool_call",
    steps: 2,
    latencyMs: 800,
    costUsd: 0.004,
    usage: { inputTokens: 500, outputTokens: 100 },
    model: "claude-opus-5-5",
    expected: [],
    findings: [
      {
        id: "f1",
        file: "src/range.ts",
        line: 3,
        endLine: null,
        category: "refactoring",
        severity: "info",
        issue: "Fixture finding four.",
      },
    ],
    matches: [],
    missed: [],
    falsePositives: ["f1"],
    neutral: [],
    tp: 0,
    fp: 1,
    fn: 0,
  };
}

/** Buggy eval case whose review failed: its bug counts as missed. */
function errorCase(): EvalCaseResult {
  return {
    id: "py-sql-filter",
    origin: "eval",
    languages: ["python"],
    clean: false,
    status: "error",
    skipReason: null,
    errorCode: "output_validation_error",
    stopReason: null,
    steps: null,
    latencyMs: 300,
    costUsd: 0.001,
    usage: null,
    model: null,
    expected: [
      {
        id: "b1",
        file: "app/db.py",
        startLine: 7,
        endLine: 9,
        category: "bug",
        severity: "critical",
        title: "Fixture bug three",
      },
    ],
    findings: [],
    matches: [],
    missed: ["b1"],
    falsePositives: [],
    neutral: [],
    tp: 0,
    fp: 0,
    fn: 1,
  };
}

/** `errorCase` as a case the budget guard skipped: not run, not scored. */
function skippedCase(reason: "budget" | "aborted" = "budget"): EvalCaseResult {
  return {
    ...errorCase(),
    status: "skipped",
    skipReason: reason,
    errorCode: null,
    latencyMs: null,
    costUsd: 0,
    missed: [],
    fn: 0,
  };
}

function sum<T>(items: readonly T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

/** Test-only aggregate: recomputes totals, byCategory and bySeverity from the cases (no rounding). */
function withTotals(results: EvalResults): EvalResults {
  const ran = results.cases.filter((c) => c.status !== "skipped");
  const done = ran.filter((c) => c.status === "done");
  const cleanRan = ran.filter((c) => c.clean);
  const tp = sum(ran, (c) => c.tp);
  const fp = sum(ran, (c) => c.fp);
  const fn = sum(ran, (c) => c.fn);
  const ratio = (n: number, d: number) => (d === 0 ? null : n / d);
  const latencies = ran.flatMap((c) => (c.latencyMs === null ? [] : [c.latencyMs])).sort((a, b) => a - b);
  const steps = ran.flatMap((c) => (c.steps === null ? [] : [c.steps]));
  const tokens = {
    input: sum(ran, (c) => c.usage?.inputTokens ?? 0),
    output: sum(ran, (c) => c.usage?.outputTokens ?? 0),
    cacheRead: sum(ran, (c) => c.usage?.cacheReadTokens ?? 0),
    cacheWrite: sum(ran, (c) => c.usage?.cacheWriteTokens ?? 0),
  };
  const stopReasons: EvalResults["totals"]["stopReasons"] = {};
  for (const c of done) if (c.stopReason) stopReasons[c.stopReason] = (stopReasons[c.stopReason] ?? 0) + 1;

  const bugs = ran.flatMap((c) => c.expected);
  const matched = ran.flatMap((c) => c.expected.filter((bug) => c.matches.some((m) => m.bugId === bug.id)));
  const group = (of: (bug: EvalExpectedBug) => boolean): EvalGroupRecall => {
    const expected = bugs.filter(of).length;
    const found = matched.filter(of).length;
    return { expected, matched: found, recall: ratio(found, expected) };
  };

  return {
    ...results,
    totals: {
      casesRun: ran.length,
      casesSkipped: results.cases.length - ran.length,
      errors: ran.filter((c) => c.status === "error").length,
      tp,
      fp,
      fn,
      neutral: sum(ran, (c) => c.neutral.length),
      precision: ratio(tp, tp + fp),
      recall: ratio(tp, tp + fn),
      f1: tp + fp === 0 || tp + fn === 0 ? null : (2 * tp) / (2 * tp + fp + fn),
      clean: {
        cases: cleanRan.length,
        withFalsePositives: cleanRan.filter((c) => c.fp > 0).length,
        falsePositives: sum(cleanRan, (c) => c.fp),
      },
      costUsd: sum(results.cases, (c) => c.costUsd),
      costPerReviewUsd: ran.length === 0 ? null : sum(ran, (c) => c.costUsd) / ran.length,
      latencyMs:
        latencies.length === 0
          ? null
          : {
              mean: Math.round(sum(latencies, (l) => l) / latencies.length),
              p50: latencies[Math.ceil(0.5 * latencies.length) - 1],
              p95: latencies[Math.ceil(0.95 * latencies.length) - 1],
            },
      tokens: {
        ...tokens,
        perReview:
          ran.length === 0
            ? null
            : (tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite) / ran.length,
      },
      stepsMean: steps.length === 0 ? null : sum(steps, (s) => s) / steps.length,
      stopReasons,
      ...(results.config.mode === "multi-agent" ? { verification: verificationTotals(ran) } : {}),
    },
    byCategory: Object.fromEntries(
      FINDING_CATEGORIES.map((category) => [category, group((bug) => bug.category === category)]),
    ) as EvalResults["byCategory"],
    bySeverity: Object.fromEntries(
      SEVERITIES.map((severity) => [severity, group((bug) => bug.severity === severity)]),
    ) as EvalResults["bySeverity"],
  };
}

/** Test-only: multi-agent verification totals (before counts: a done case's `before`, an error case's own score). */
function verificationTotals(ran: readonly EvalCaseResult[]): NonNullable<EvalResults["totals"]["verification"]> {
  const tp = sum(ran, (c) => c.verification?.before.tp ?? c.tp);
  const fp = sum(ran, (c) => c.verification?.before.fp ?? c.fp);
  const fn = sum(ran, (c) => c.verification?.before.fn ?? c.fn);
  return {
    reported: sum(ran, (c) => c.verification?.reported ?? 0),
    merged: sum(ran, (c) => c.verification?.merged ?? 0),
    dropped: sum(ran, (c) => c.verification?.dropped ?? 0),
    precisionBefore: tp + fp === 0 ? null : tp / (tp + fp),
    recallBefore: tp + fn === 0 ? null : tp / (tp + fn),
    f1Before: tp + fp === 0 || tp + fn === 0 ? null : (2 * tp) / (2 * tp + fp + fn),
  };
}

const CREATED_AT = "2026-12-20T10:00:00.000Z";

/** A complete full-suite run against a real provider id (test-built; `simulated: false` set explicitly). */
function realResults(): EvalResults {
  const configId = evalConfigId("single-agent", "anthropic", "claude-opus-5-5");
  const base: EvalResults = {
    v: EVAL_RESULTS_VERSION,
    id: evalResultsId(CREATED_AT, configId),
    createdAt: CREATED_AT,
    finishedAt: "2026-12-20T10:05:00.000Z",
    simulated: false,
    subset: false,
    commit: "0123456789abcdef0123456789abcdef01234567",
    config: {
      id: configId,
      mode: "single-agent",
      provider: "anthropic",
      model: "claude-opus-5-5",
      limits: { ...DEFAULT_AGENT_LIMITS },
      budgetUsd: 10,
    },
    price: priceOf("anthropic", "claude-opus-5-5"),
    suite: suite(),
    matching: { version: MATCHING_RULE_VERSION, lineTolerance: LINE_TOLERANCE },
    complete: true,
    stoppedReason: null,
    // Filled by withTotals.
    totals: undefined as unknown as EvalResults["totals"],
    byCategory: undefined as unknown as EvalResults["byCategory"],
    bySeverity: undefined as unknown as EvalResults["bySeverity"],
    cases: [buggyDoneCase(), cleanDoneCase(), errorCase()],
  };
  return withTotals(base);
}

/** The same run on the Mock provider: simulated. */
function mockResults(): EvalResults {
  const results = realResults();
  const configId = evalConfigId("single-agent", "mock", "mock-agent");
  return {
    ...results,
    id: evalResultsId(CREATED_AT, configId),
    simulated: true,
    config: { ...results.config, id: configId, provider: "mock", model: "mock-agent" },
    price: priceOf("mock", "mock-agent"),
    cases: results.cases.map((c) => (c.model === null ? c : { ...c, model: "mock-agent" })),
  };
}

/**
 * `realResults` as a multi-agent run: each done case says what the merge step and the verifier removed. Buggy case:
 * 6 reported, 2 merged, 1 dropped (3 kept); before the verifier tp 1 / fp 2 / fn 1 / neutral 1. Clean case: 3 reported,
 * 0 merged, 2 dropped (1 kept); before fp 3. The error case has none.
 */
function multiAgentResults(): EvalResults {
  const results = realResults();
  const configId = evalConfigId("multi-agent", "anthropic", "claude-opus-5-5");
  const [buggy, clean, failed] = results.cases as [EvalCaseResult, EvalCaseResult, EvalCaseResult];
  return withTotals({
    ...results,
    id: evalResultsId(CREATED_AT, configId),
    config: { ...results.config, id: configId, mode: "multi-agent" },
    cases: [
      { ...buggy, verification: { reported: 6, merged: 2, dropped: 1, before: { tp: 1, fp: 2, fn: 1, neutral: 1 } } },
      { ...clean, verification: { reported: 3, merged: 0, dropped: 2, before: { tp: 0, fp: 3, fn: 0, neutral: 0 } } },
      failed,
    ],
  });
}

/** A run whose last case was skipped by the budget guard. */
function partialResults(reason: "budget" | "aborted" = "budget"): EvalResults {
  const results = realResults();
  return withTotals({
    ...results,
    complete: false,
    stoppedReason: reason,
    cases: [buggyDoneCase(), cleanDoneCase(), skippedCase(reason)],
  });
}

/** A `--case` run over one case of the suite. */
function subsetResults(): EvalResults {
  return withTotals({ ...realResults(), subset: true, complete: false, cases: [buggyDoneCase()] });
}

function issuesOf(value: unknown, schema: z.ZodType = EvalResultsSchema): string[] {
  const parsed = schema.safeParse(value);
  return parsed.success ? [] : formatIssues(parsed.error.issues);
}

function expectIssue(value: unknown, path: string, schema: z.ZodType = EvalResultsSchema): void {
  const issues = issuesOf(value, schema);
  expect(issues, `expected an issue at "${path}"`).toEqual(
    expect.arrayContaining([expect.stringMatching(new RegExp(`^${path.replace(/\./g, "\\.")}: `))]),
  );
}

type Mutation = [name: string, mutate: (results: EvalResults) => void, path: string];

function mutated(make: () => EvalResults, mutate: (results: EvalResults) => void): EvalResults {
  const results = structuredClone(make());
  mutate(results);
  return results;
}

describe("constants", () => {
  it("has the planned values", () => {
    expect(EVAL_RESULTS_VERSION).toBe(1);
    expect(PUBLISHED_EVAL_INDEX_VERSION).toBe(1);
    expect(MAX_EVAL_RESULTS_BYTES).toBe(2 * 1024 * 1024);
    expect(EVAL_MODES).toBe(REVIEW_MODES);
    expect(EVAL_MODES).toEqual(["single-agent", "multi-agent"]);
    expect(MAX_EVAL_ISSUE_CHARS).toBe(300);
  });
});

describe("evalConfigId", () => {
  it.each([
    ["single-agent", "anthropic", "claude-opus-5-5", "single-agent-anthropic-claude-opus-5-5"],
    ["single-agent", "openai", "gpt-5", "single-agent-openai-gpt-5"],
    ["single-agent", "openai", "org/Model.v2", "single-agent-openai-org-model-v2"],
    ["single-agent", "openai", "a//..b", "single-agent-openai-a-b"],
    ["single-agent", "openai", "  GPT 5.1 (Preview)  ", "single-agent-openai-gpt-5-1-preview"],
    ["single-agent", "mock", "--/..", "single-agent-mock"],
  ] as const)("%s %s %j -> %s", (mode, provider, model, expected) => {
    expect(evalConfigId(mode, provider, model)).toBe(expected);
  });
});

describe("evalResultsId", () => {
  const configId = "single-agent-anthropic-claude-opus-5-5";

  it("prefixes the UTC date of createdAt", () => {
    expect(evalResultsId("2026-12-23T23:59:59.999Z", configId)).toBe(`2026-12-23-${configId}`);
    expect(evalResultsId(new Date(Date.UTC(2026, 0, 2, 0, 0, 0)), configId)).toBe(`2026-01-02-${configId}`);
  });

  it("uses the UTC date, not the local date of an offset timestamp", () => {
    expect(evalResultsId("2026-12-23T22:30:00-05:00", configId)).toBe(`2026-12-24-${configId}`);
    expect(evalResultsId("2026-12-24T01:30:00+05:00", configId)).toBe(`2026-12-23-${configId}`);
  });

  it("builds ids for models with / and .", () => {
    const id = evalConfigId("single-agent", "openai", "org/gpt-5.1");
    expect(evalResultsId(CREATED_AT, id)).toBe("2026-12-20-single-agent-openai-org-gpt-5-1");
  });

  it("rejects an invalid date", () => {
    expect(() => evalResultsId("not a date", configId)).toThrow(RangeError);
    expect(() => evalResultsId(new Date(Number.NaN), configId)).toThrow(RangeError);
  });
});

describe("AgentLimitsSchema", () => {
  it("accepts the default and hard limits and has exactly the AgentLimits keys", () => {
    expect(AgentLimitsSchema.parse(DEFAULT_AGENT_LIMITS)).toEqual(DEFAULT_AGENT_LIMITS);
    expect(AgentLimitsSchema.parse(HARD_AGENT_LIMITS)).toEqual(HARD_AGENT_LIMITS);
    expect(Object.keys(AgentLimitsSchema.shape).sort()).toEqual([...AGENT_LIMIT_NAMES].sort());
  });

  it("rejects non-positive, fractional, missing and unknown limits", () => {
    expect(AgentLimitsSchema.safeParse({ ...DEFAULT_AGENT_LIMITS, maxSteps: 0 }).success).toBe(false);
    expect(AgentLimitsSchema.safeParse({ ...DEFAULT_AGENT_LIMITS, maxSteps: 1.5 }).success).toBe(false);
    const missing: Partial<AgentLimits> = { ...DEFAULT_AGENT_LIMITS };
    delete missing.maxSteps;
    expect(AgentLimitsSchema.safeParse(missing).success).toBe(false);
    expect(AgentLimitsSchema.safeParse({ ...DEFAULT_AGENT_LIMITS, extra: 1 }).success).toBe(false);
  });
});

describe("SuiteSummarySchema", () => {
  it("accepts a consistent summary, with byLanguage listing every language or only some", () => {
    expect(SuiteSummarySchema.parse(suite())).toEqual(suite());
    const everyLanguage = {
      ...suite(),
      byLanguage: { ...Object.fromEntries(["javascript", "java"].map((l) => [l, 0])), typescript: 2, python: 1 },
    };
    expect(issuesOf(everyLanguage, SuiteSummarySchema)).toEqual([]);
  });

  it.each([
    ["caseCount", { caseCount: 4 }],
    ["cleanCount", { cleanCount: 4 }],
    ["bugCount", { bugCount: 4 }],
    ["byLanguage.typescript", { byLanguage: { typescript: 4 } }],
    ["digest", { digest: "AB".repeat(32) }],
    ["digest", { digest: "ab".repeat(31) }],
    ["byCategory.security", { byCategory: { bug: 3 } }],
  ])("rejects an inconsistent %s", (path, patch) => {
    expectIssue({ ...suite(), ...patch }, path, SuiteSummarySchema);
  });
});

describe("EvalResultsSchema", () => {
  it("accepts a hand-built complete run", () => {
    const results = realResults();
    expect(issuesOf(results)).toEqual([]);
    expect(EvalResultsSchema.parse(results)).toEqual(results);
    expect(results.totals).toMatchObject({ casesRun: 3, errors: 1, tp: 1, fp: 2, fn: 2, neutral: 1 });
    expect(results.totals.clean).toEqual({ cases: 1, withFalsePositives: 1, falsePositives: 1 });
    expect(results.byCategory.security).toEqual({ expected: 1, matched: 1, recall: 1 });
    expect(results.byCategory.refactoring).toEqual({ expected: 0, matched: 0, recall: null });
    expect(results.bySeverity.critical).toEqual({ expected: 2, matched: 1, recall: 0.5 });
  });

  it("accepts a simulated Mock run, a partial run, an aborted run and a subset run", () => {
    expect(issuesOf(mockResults())).toEqual([]);
    expect(issuesOf(partialResults("budget"))).toEqual([]);
    expect(issuesOf(partialResults("aborted"))).toEqual([]);
    expect(issuesOf(subsetResults())).toEqual([]);
  });

  it("accepts rates rounded to 4 dp and rejects rates that differ by more than rounding", () => {
    const rounded = mutated(realResults, (r) => {
      r.totals.precision = 0.3333;
      r.totals.recall = 0.3333;
      r.totals.f1 = 0.3333;
    });
    expect(issuesOf(rounded)).toEqual([]);
    expectIssue(
      mutated(realResults, (r) => {
        r.totals.precision = 0.334;
      }),
      "totals.precision",
    );
  });

  it("accepts a same-day collision suffix (n >= 2) and rejects other suffixes", () => {
    const base = realResults().id;
    expect(issuesOf({ ...realResults(), id: `${base}-2` })).toEqual([]);
    expect(issuesOf({ ...realResults(), id: `${base}-13` })).toEqual([]);
    for (const id of [`${base}-1`, `${base}-0`, `${base}-02`, `${base}-x`]) expectIssue({ ...realResults(), id }, "id");
  });

  it("accepts a null commit and an issue of exactly MAX_EVAL_ISSUE_CHARS", () => {
    expect(issuesOf({ ...realResults(), commit: null })).toEqual([]);
    const long = mutated(realResults, (r) => {
      r.cases[0].findings[0].issue = "x".repeat(MAX_EVAL_ISSUE_CHARS);
    });
    expect(issuesOf(long)).toEqual([]);
  });

  it("accepts an F1 of 0 when precision and recall are both 0", () => {
    // Only the clean false positive and the errored case's miss: tp 0, fp 1, fn 1.
    const cases = [cleanDoneCase(), errorCase()];
    const results = withTotals({ ...realResults(), subset: true, complete: false, cases });
    expect(results.totals).toMatchObject({ precision: 0, recall: 0, f1: 0 });
    expect(issuesOf(results)).toEqual([]);
  });

  it("requires null rates when they are undefined", () => {
    // A clean case with no findings: tp = fp = fn = 0.
    const quiet = { ...cleanDoneCase(), findings: [], falsePositives: [], fp: 0 };
    const results = withTotals({ ...realResults(), subset: true, complete: false, cases: [quiet] });
    expect(results.totals).toMatchObject({ precision: null, recall: null, f1: null });
    expect(issuesOf(results)).toEqual([]);
    expectIssue({ ...results, totals: { ...results.totals, precision: 0 } }, "totals.precision");
    expectIssue({ ...results, totals: { ...results.totals, recall: 1 } }, "totals.recall");
    expectIssue({ ...results, totals: { ...results.totals, f1: 0 } }, "totals.f1");
  });

  const caseMutations: Mutation[] = [
    ["tp differs from matches", (r) => void (r.cases[0].tp = 2), "cases.0.tp"],
    ["fp differs from falsePositives", (r) => void (r.cases[0].fp = 0), "cases.0.fp"],
    ["fn differs from missed", (r) => void (r.cases[0].fn = 2), "cases.0.fn"],
    [
      "match names an unknown finding",
      (r) => void (r.cases[0].matches[0].findingId = "f9"),
      "cases.0.matches.0.findingId",
    ],
    ["match names an unknown bug", (r) => void (r.cases[0].matches[0].bugId = "b9"), "cases.0.matches.0.bugId"],
    ["missed names an unknown bug", (r) => void (r.cases[0].missed[0] = "b9"), "cases.0.missed.0"],
    ["unknown false positive", (r) => void (r.cases[0].falsePositives[0] = "f9"), "cases.0.falsePositives.0"],
    ["neutral names an unknown finding", (r) => void (r.cases[0].neutral[0] = "f9"), "cases.0.neutral.0"],
    ["duplicate bug id", (r) => void (r.cases[0].expected[1].id = "b1"), "cases.0.expected.1.id"],
    ["duplicate finding id", (r) => void (r.cases[0].findings[2].id = "f2"), "cases.0.findings.2.id"],
    [
      "a finding both neutral and a false positive",
      (r) => {
        r.cases[0].neutral = ["f3", "f2"];
      },
      "cases.0.matches",
    ],
    [
      "a bug both matched and missed",
      (r) => {
        r.cases[0].missed = ["b2", "b1"];
        r.cases[0].fn = 2;
      },
      "cases.0.matches",
    ],
    [
      "a finding matched to two bugs",
      (r) => {
        r.cases[0].matches.push({ bugId: "b2", findingId: "f1" });
        r.cases[0].missed = [];
        r.cases[0].tp = 2;
        r.cases[0].fn = 0;
      },
      "cases.0.matches",
    ],
    [
      "an unclassified finding",
      (r) => {
        r.cases[0].neutral = [];
      },
      "cases.0.falsePositives",
    ],
    [
      "an unclassified bug",
      (r) => {
        r.cases[0].missed = [];
        r.cases[0].fn = 0;
      },
      "cases.0.missed",
    ],
    ["clean with planted bugs", (r) => void (r.cases[0].clean = true), "cases.0.clean"],
    ["not clean without planted bugs", (r) => void (r.cases[1].clean = false), "cases.1.clean"],
    ["done without usage", (r) => void (r.cases[0].usage = null), "cases.0.usage"],
    ["done without model", (r) => void (r.cases[0].model = null), "cases.0.model"],
    ["done without steps", (r) => void (r.cases[0].steps = null), "cases.0.steps"],
    ["done without latency", (r) => void (r.cases[0].latencyMs = null), "cases.0.latencyMs"],
    ["done without stopReason", (r) => void (r.cases[0].stopReason = null), "cases.0.stopReason"],
    ["done with an errorCode", (r) => void (r.cases[0].errorCode = "internal_error"), "cases.0.errorCode"],
    ["done with a skipReason", (r) => void (r.cases[0].skipReason = "budget"), "cases.0.skipReason"],
    ["error without errorCode", (r) => void (r.cases[2].errorCode = null), "cases.2.errorCode"],
    ["error with a stopReason", (r) => void (r.cases[2].stopReason = "finished"), "cases.2.stopReason"],
    [
      "error with findings",
      (r) => {
        r.cases[2].findings = [{ ...buggyDoneCase().findings[1] }];
        r.cases[2].falsePositives = ["f2"];
        r.cases[2].fp = 1;
      },
      "cases.2.findings",
    ],
    ["error code not code-shaped", (r) => void (r.cases[2].errorCode = "Provider failed!"), "cases.2.errorCode"],
    [
      "issue over 300 characters",
      (r) => void (r.cases[0].findings[0].issue = "x".repeat(301)),
      "cases.0.findings.0.issue",
    ],
    ["bug endLine before startLine", (r) => void (r.cases[0].expected[0].endLine = 9), "cases.0.expected.0.endLine"],
    ["duplicate case id", (r) => void (r.cases[2].id = "ts-cache-key"), "cases.2.id"],
  ];

  it.each(caseMutations)("rejects a case: %s", (_name, mutate, path) => {
    expectIssue(mutated(realResults, mutate), path);
  });

  const skippedMutations: Mutation[] = [
    [
      "skipped with findings",
      (r) => {
        r.cases[2].findings = [{ ...buggyDoneCase().findings[1] }];
        r.cases[2].falsePositives = ["f2"];
        r.cases[2].fp = 1;
      },
      "cases.2.findings",
    ],
    ["skipped with usage", (r) => void (r.cases[2].usage = { inputTokens: 1, outputTokens: 1 }), "cases.2.usage"],
    [
      "skipped and scored as missed",
      (r) => {
        r.cases[2].missed = ["b1"];
        r.cases[2].fn = 1;
      },
      "cases.2.missed",
    ],
    ["skipped without skipReason", (r) => void (r.cases[2].skipReason = null), "cases.2.skipReason"],
    ["skipReason other than stoppedReason", (r) => void (r.cases[2].skipReason = "aborted"), "cases.2.skipReason"],
    ["complete with a skipped case", (r) => void (r.complete = true), "complete"],
    ["no stoppedReason with a skipped case", (r) => void (r.stoppedReason = null), "stoppedReason"],
    ["skipped case counted as run", (r) => void (r.totals.casesRun = 3), "totals.casesRun"],
    ["skipped count wrong", (r) => void (r.totals.casesSkipped = 0), "totals.casesSkipped"],
  ];

  it.each(skippedMutations)("rejects a partial run: %s", (_name, mutate, path) => {
    expectIssue(mutated(() => partialResults("budget"), mutate), path);
  });

  const runMutations: Mutation[] = [
    ["simulated with a real provider", (r) => void (r.simulated = true), "simulated"],
    ["not complete although nothing was skipped", (r) => void (r.complete = false), "complete"],
    ["a stoppedReason although nothing was skipped", (r) => void (r.stoppedReason = "budget"), "stoppedReason"],
    ["a config id other than evalConfigId", (r) => void (r.config.id = "single-agent-anthropic-x"), "config.id"],
    ["an id with another date", (r) => void (r.id = r.id.replace("2026-12-20", "2026-12-21")), "id"],
    ["an id with another config", (r) => void (r.id = "2026-12-20-single-agent-openai-gpt-5"), "id"],
    ["finishedAt before createdAt", (r) => void (r.finishedAt = "2026-12-20T09:59:59.000Z"), "finishedAt"],
    ["a price row of another provider", (r) => void (r.price = priceOf("openai", "gpt-5")), "price.provider"],
    ["a full run missing a case", (r) => void r.cases.pop(), "cases"],
    ["a full run whose clean count differs from the suite", (r) => void (r.suite.cleanCount = 0), "suite.cleanCount"],
    [
      "a full run whose bug count differs from the suite",
      (r) => {
        r.suite.bugCount = 4;
        r.suite.byCategory.bug = 2;
      },
      "suite.bugCount",
    ],
    ["a commit that is not a commit id", (r) => void (r.commit = "main"), "commit"],
    ["an unknown mode", (r) => void ((r.config as { mode: string }).mode = "swarm"), "config.mode"],
    ["a non-positive budget", (r) => void (r.config.budgetUsd = 0), "config.budgetUsd"],
    ["invalid limits", (r) => void (r.config.limits.maxSteps = 0), "config.limits.maxSteps"],
    ["no cases", (r) => void (r.cases = []), "cases"],
    ["an unknown top-level key", (r) => void ((r as unknown as Record<string, unknown>).extra = 1), ""],
    ["another version", (r) => void ((r as unknown as { v: number }).v = 2), "v"],
    ["a wrong total tp", (r) => void (r.totals.tp = 2), "totals.tp"],
    ["a wrong total fp", (r) => void (r.totals.fp = 1), "totals.fp"],
    ["a wrong total fn", (r) => void (r.totals.fn = 1), "totals.fn"],
    ["a wrong neutral total", (r) => void (r.totals.neutral = 0), "totals.neutral"],
    ["a wrong error count", (r) => void (r.totals.errors = 0), "totals.errors"],
    ["a wrong clean case count", (r) => void (r.totals.clean.cases = 2), "totals.clean.cases"],
    ["a wrong clean fp count", (r) => void (r.totals.clean.falsePositives = 0), "totals.clean.falsePositives"],
    [
      "a wrong clean cases-with-fp count",
      (r) => void (r.totals.clean.withFalsePositives = 0),
      "totals.clean.withFalsePositives",
    ],
    ["a wrong input-token total", (r) => void (r.totals.tokens.input += 1), "totals.tokens.input"],
    ["a wrong cache-read total", (r) => void (r.totals.tokens.cacheRead = 0), "totals.tokens.cacheRead"],
    ["a wrong stop-reason count", (r) => void (r.totals.stopReasons.finished = 2), "totals.stopReasons.finished"],
    [
      "a missing stop-reason count",
      (r) => void delete r.totals.stopReasons.no_tool_call,
      "totals.stopReasons.no_tool_call",
    ],
    ["a precision that does not follow from the counts", (r) => void (r.totals.precision = 0.5), "totals.precision"],
    ["a null recall although defined", (r) => void (r.totals.recall = null), "totals.recall"],
    ["an F1 that does not follow from the counts", (r) => void (r.totals.f1 = 0.9), "totals.f1"],
    ["a wrong per-category expected count", (r) => void (r.byCategory.bug.expected = 0), "byCategory.bug.expected"],
    [
      "a wrong per-category matched count",
      (r) => void (r.byCategory.performance.matched = 1),
      "byCategory.performance.matched",
    ],
    ["a wrong per-category recall", (r) => void (r.byCategory.security.recall = 0.5), "byCategory.security.recall"],
    [
      "a recall for a category with no bugs",
      (r) => void (r.byCategory.refactoring.recall = 0),
      "byCategory.refactoring.recall",
    ],
    ["a wrong per-severity count", (r) => void (r.bySeverity.warning.expected = 2), "bySeverity.warning.expected"],
    ["a wrong per-severity recall", (r) => void (r.bySeverity.critical.recall = 1), "bySeverity.critical.recall"],
    [
      "a missing severity",
      (r) => void delete (r.bySeverity as Partial<Record<string, unknown>>).info,
      "bySeverity.info",
    ],
  ];

  it.each(runMutations)("rejects a run with %s", (_name, mutate, path) => {
    const results = mutated(realResults, mutate);
    if (path === "") expect(issuesOf(results)).not.toEqual([]);
    else expectIssue(results, path);
  });

  it("rejects a Mock run that is not labelled simulated", () => {
    expectIssue({ ...mockResults(), simulated: false }, "simulated");
  });

  it("rejects a subset with more cases than the suite", () => {
    const results = withTotals({
      ...subsetResults(),
      suite: { ...suite(), caseCount: 1, demoCount: 1, evalCount: 0, cleanCount: 0, bugCount: 2, byLanguage: {} },
      cases: [buggyDoneCase(), { ...cleanDoneCase(), id: "clean-ts-other" }],
    });
    // byCategory of that suite no longer sums to bugCount either; only the subset rule matters here.
    expectIssue(results, "cases");
  });

  it("rejects a run marked complete although it is a subset", () => {
    expectIssue({ ...subsetResults(), complete: true }, "complete");
  });
});

describe("multi-agent verification", () => {
  it("accepts a multi-agent run with verification on every done case and in the totals", () => {
    const results = multiAgentResults();
    expect(issuesOf(results)).toEqual([]);
    expect(EvalResultsSchema.parse(results)).toEqual(results);
    // After the verifier: tp 1 / fp 2 / fn 2. Before it: tp 1 / fp 5 / fn 2 (the error case's miss counts in both).
    expect(results.totals).toMatchObject({ tp: 1, fp: 2, fn: 2 });
    expect(results.totals.verification).toEqual({
      reported: 9,
      merged: 2,
      dropped: 3,
      precisionBefore: 1 / 6,
      recallBefore: 1 / 3,
      f1Before: 2 / 9,
    });
    expect(issuesOf(results, PublishedEvalResultsSchema)).toEqual([]);
  });

  it("accepts a multi-agent run in which no case ran (zero counts, null rates)", () => {
    const results = withTotals({
      ...multiAgentResults(),
      subset: true,
      complete: false,
      stoppedReason: "budget",
      cases: [skippedCase("budget")],
    });
    expect(issuesOf(results)).toEqual([]);
    expect(results.totals.verification).toEqual({
      reported: 0,
      merged: 0,
      dropped: 0,
      precisionBefore: null,
      recallBefore: null,
      f1Before: null,
    });
  });

  it("still parses results written before multi-agent mode (no verification anywhere, v 1)", () => {
    // A v1 file as P3 wrote it: JSON round trip of a single-agent run, which has no verification key.
    const v1 = JSON.parse(JSON.stringify(realResults())) as Record<string, unknown>;
    expect(JSON.stringify(v1)).not.toContain('"verification"');
    expect(v1.v).toBe(1);
    expect(issuesOf(v1)).toEqual([]);
    expect(issuesOf(v1, PublishedEvalResultsSchema)).toEqual([]);
    expect(Object.keys(EvalResultsSchema.parse(v1).totals)).not.toContain("verification");
  });

  it("keeps verification out of a parsed single-agent run", () => {
    const parsed = EvalResultsSchema.parse(realResults());
    expect(JSON.stringify(parsed)).not.toContain('"verification"');
  });

  const multiAgentMutations: Mutation[] = [
    ["no verification totals", (r) => void delete r.totals.verification, "totals.verification"],
    ["a done case without verification", (r) => void delete r.cases[0].verification, "cases.0.verification"],
    [
      "verification on an error case",
      (r) => {
        r.cases[2].verification = { reported: 0, merged: 0, dropped: 0, before: { tp: 0, fp: 0, fn: 1, neutral: 0 } };
      },
      "cases.2.verification",
    ],
    [
      "reported that does not add up with the kept findings, merged and dropped",
      (r) => {
        r.cases[0].verification!.reported = 7;
      },
      "cases.0.verification.reported",
    ],
    [
      "before that does not score every merged finding",
      (r) => {
        r.cases[0].verification!.before.fp = 3;
      },
      "cases.0.verification.before",
    ],
    [
      "before that does not count every planted bug",
      (r) => {
        r.cases[0].verification!.before.fn = 0;
      },
      "cases.0.verification.before",
    ],
    [
      "an unknown key in a case's verification",
      (r) => void ((r.cases[0].verification as unknown as Record<string, unknown>).kept = 3),
      "cases.0.verification",
    ],
    ["a negative merged count", (r) => void (r.cases[1].verification!.merged = -1), "cases.1.verification.merged"],
    ["a wrong reported total", (r) => void (r.totals.verification!.reported = 8), "totals.verification.reported"],
    ["a wrong merged total", (r) => void (r.totals.verification!.merged = 0), "totals.verification.merged"],
    ["a wrong dropped total", (r) => void (r.totals.verification!.dropped = 1), "totals.verification.dropped"],
    [
      "a precisionBefore that does not follow from the counts",
      (r) => void (r.totals.verification!.precisionBefore = 1 / 3),
      "totals.verification.precisionBefore",
    ],
    [
      "a null recallBefore although defined",
      (r) => void (r.totals.verification!.recallBefore = null),
      "totals.verification.recallBefore",
    ],
    [
      "an f1Before that does not follow from the counts",
      (r) => void (r.totals.verification!.f1Before = 0.4),
      "totals.verification.f1Before",
    ],
    [
      "an unknown key in the verification totals",
      (r) => void ((r.totals.verification as unknown as Record<string, unknown>).neutralBefore = 1),
      "totals.verification",
    ],
  ];

  it.each(multiAgentMutations)("rejects a multi-agent run with %s", (_name, mutate, path) => {
    expectIssue(mutated(multiAgentResults, mutate), path);
  });

  it("rejects verification in a skipped case of a multi-agent run", () => {
    const results = withTotals({
      ...multiAgentResults(),
      complete: false,
      stoppedReason: "budget",
      cases: [
        multiAgentResults().cases[0]!,
        multiAgentResults().cases[1]!,
        {
          ...skippedCase("budget"),
          verification: { reported: 0, merged: 0, dropped: 0, before: { tp: 0, fp: 0, fn: 0, neutral: 0 } },
        },
      ],
    });
    expectIssue(results, "cases.2.verification");
  });

  it("rejects verification in single-agent results, in a case or in the totals", () => {
    const multi = multiAgentResults();
    expectIssue(
      mutated(realResults, (r) => void (r.cases[0].verification = structuredClone(multi.cases[0]!.verification))),
      "cases.0.verification",
    );
    expectIssue(
      mutated(realResults, (r) => void (r.totals.verification = structuredClone(multi.totals.verification))),
      "totals.verification",
    );
  });

  it("lets the published index hold one model's single-agent and multi-agent results side by side", () => {
    const index: PublishedEvalIndex = {
      v: PUBLISHED_EVAL_INDEX_VERSION,
      suite: suite(),
      results: [realResults(), multiAgentResults()] as PublishedEvalIndex["results"],
    };
    expect(issuesOf(index, PublishedEvalIndexSchema)).toEqual([]);
  });
});

describe("parseEvalResults", () => {
  it("returns the parsed results", () => {
    expect(parseEvalResults(realResults())).toEqual(realResults());
  });

  it("throws InputError listing every issue", () => {
    const invalid = mutated(realResults, (r) => {
      r.cases[0].tp = 5;
      r.simulated = true;
    });
    let caught: unknown;
    try {
      parseEvalResults(invalid);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InputError);
    const issues = (caught as InputError).issues;
    expect(issues).toEqual(
      expect.arrayContaining([expect.stringMatching(/^cases\.0\.tp: /), expect.stringMatching(/^simulated: /)]),
    );
    expect((caught as InputError).message).toMatch(/^Invalid eval results: /);
    expect(() => parseEvalResults("nope")).toThrow(InputError);
  });
});

describe("PublishedEvalResultsSchema", () => {
  it("accepts a real full-suite run, complete or partial", () => {
    expect(issuesOf(realResults(), PublishedEvalResultsSchema)).toEqual([]);
    expect(issuesOf(partialResults(), PublishedEvalResultsSchema)).toEqual([]);
  });

  it("rejects simulated results", () => {
    expectIssue(mockResults(), "simulated", PublishedEvalResultsSchema);
    // Even when every other rule would hold for the flag.
    expectIssue({ ...realResults(), simulated: true }, "simulated", PublishedEvalResultsSchema);
  });

  it("rejects subset results", () => {
    expectIssue(subsetResults(), "subset", PublishedEvalResultsSchema);
  });

  it("applies every results rule too", () => {
    expectIssue(mutated(realResults, (r) => void (r.totals.tp = 9)), "totals.tp", PublishedEvalResultsSchema);
  });
});

describe("PublishedEvalIndexSchema", () => {
  function index(results: EvalResults[]): PublishedEvalIndex {
    return {
      v: PUBLISHED_EVAL_INDEX_VERSION,
      suite: suite(),
      results: results as PublishedEvalIndex["results"],
    };
  }

  it("accepts an index with no results and one with one result per config", () => {
    expect(issuesOf(index([]), PublishedEvalIndexSchema)).toEqual([]);
    const gpt = realResults();
    const configId = evalConfigId("single-agent", "openai", "gpt-5");
    const other = {
      ...gpt,
      id: evalResultsId(CREATED_AT, configId),
      config: { ...gpt.config, id: configId, provider: "openai" as const, model: "gpt-5" },
      price: priceOf("openai", "gpt-5"),
    };
    expect(issuesOf(index([realResults(), other]), PublishedEvalIndexSchema)).toEqual([]);
  });

  it("rejects simulated or subset results, two results of one config and another version", () => {
    expectIssue(index([mockResults()]), "results.0.simulated", PublishedEvalIndexSchema);
    expectIssue(index([subsetResults()]), "results.0.subset", PublishedEvalIndexSchema);
    const later = { ...realResults(), id: `${realResults().id}-2` };
    expectIssue(index([realResults(), later]), "results.1.config.id", PublishedEvalIndexSchema);
    expectIssue(index([realResults(), realResults()]), "results.1.id", PublishedEvalIndexSchema);
    expectIssue({ ...index([]), v: 2 }, "v", PublishedEvalIndexSchema);
  });
});

describe("stop reasons", () => {
  it("counts every agent stop reason the results may hold", () => {
    const results = realResults();
    for (const reason of RUN_STOP_REASONS) {
      const c = { ...buggyDoneCase(), stopReason: reason };
      const run = withTotals({ ...results, subset: true, complete: false, cases: [c] });
      expect(issuesOf(run)).toEqual([]);
      expect(run.totals.stopReasons).toEqual({ [reason]: 1 });
    }
  });
});
