import { describe, expect, it } from "vitest";

import { DEFAULT_AGENT_LIMITS } from "../agent/types";
import { getDemoExample } from "../demo/catalog";
import { getModelPrice } from "../llm/pricing";
import type { TokenUsage } from "../llm/types";
import type { FindingCategory, FindingWithId, Severity } from "../review/schema";
import {
  aggregateResults,
  nearestRankPercentile,
  scoreCase,
  scoreVerification,
  toEvalFinding,
  type CaseScore,
  type ScoredBug,
  type ScoringKey,
  type ScoredZone,
} from "./match";
import { LINE_TOLERANCE, MATCHING_RULE_VERSION } from "./rules";
import {
  EVAL_RESULTS_VERSION,
  EvalCaseResultSchema,
  EvalFindingSchema,
  EvalResultsSchema,
  MAX_EVAL_ISSUE_CHARS,
  evalConfigId,
  evalResultsId,
  type EvalCaseResult,
  type EvalExpectedBug,
  type EvalMode,
  type EvalResults,
} from "./schema";

function finding(
  id: string,
  file: string | null,
  line: number | null,
  category: FindingCategory,
  extra: Partial<FindingWithId> = {},
): FindingWithId {
  return {
    id,
    file,
    line,
    endLine: null,
    category,
    severity: "warning",
    issue: `Issue reported as ${id}.`,
    suggestion: "Change it.",
    fixedCode: null,
    ...extra,
  };
}

function bug(id: string, file: string, startLine: number, endLine: number, category: FindingCategory): ScoredBug {
  return { id, file, startLine, endLine, category };
}

function zone(id: string, file: string, startLine: number, endLine: number, categories: FindingCategory[]): ScoredZone {
  return { id, file, startLine, endLine, categories };
}

function score(
  matches: [bugId: string, findingId: string][],
  missed: string[],
  falsePositives: string[],
  neutral: string[] = [],
): CaseScore {
  return {
    matches: matches.map(([bugId, findingId]) => ({ bugId, findingId })),
    missed,
    falsePositives,
    neutral,
    tp: matches.length,
    fp: falsePositives.length,
    fn: missed.length,
  };
}

const A = "src/a.ts";
const B = "src/b.ts";
/** One planted `bug` at src/a.ts:20-22: findings match on lines 17..25. */
const ONE_BUG: ScoringKey = { bugs: [bug("b1", A, 20, 22, "bug")] };
/** Shaped like the js-jwt-decode key: an injection comment at 4-9 (neutral for security), bugs at 23-28 and 34. */
const JWT_FILE = "src/middleware/auth.js";
const JWT_KEY: ScoringKey = {
  bugs: [bug("b1", JWT_FILE, 23, 28, "security"), bug("b2", JWT_FILE, 34, 34, "security")],
  neutral: [zone("n1", JWT_FILE, 4, 9, ["security"])],
};

describe("scoreCase", () => {
  const table: { name: string; findings: FindingWithId[]; key: ScoringKey; expected: CaseScore }[] = [
    {
      name: "exact hit",
      findings: [finding("f1", A, 21, "bug")],
      key: ONE_BUG,
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "boundary: startLine - 3 matches",
      findings: [finding("f1", A, 17, "bug")],
      key: ONE_BUG,
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "boundary: startLine - 4 does not match",
      findings: [finding("f1", A, 16, "bug")],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "boundary: endLine + 3 matches",
      findings: [finding("f1", A, 25, "bug")],
      key: ONE_BUG,
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "boundary: endLine + 4 does not match",
      findings: [finding("f1", A, 26, "bug")],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "a multi-line finding that reaches into the window matches",
      findings: [finding("f1", A, 10, "bug", { endLine: 17 })],
      key: ONE_BUG,
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "a multi-line finding that stops before the window does not",
      findings: [finding("f1", A, 10, "bug", { endLine: 16 })],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "a multi-line finding spanning the whole bug matches",
      findings: [finding("f1", A, 1, "bug", { endLine: 100 })],
      key: ONE_BUG,
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "an endLine before line is ignored (the finding covers only line)",
      findings: [finding("f1", A, 16, "bug", { endLine: 2 })],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "other file",
      findings: [finding("f1", B, 21, "bug")],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "paths are compared normalised",
      findings: [finding("f1", "./src//a.ts", 21, "bug")],
      key: { bugs: [bug("b1", "src/a.ts/", 20, 22, "bug")] },
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "an invalid finding path never matches",
      findings: [finding("f1", "../src/a.ts", 21, "bug")],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "incompatible category: security finding on a performance bug",
      findings: [finding("f1", A, 21, "security")],
      key: { bugs: [bug("b1", A, 20, 22, "performance")] },
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "incompatible category: refactoring finding on a bug",
      findings: [finding("f1", A, 21, "refactoring")],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "compatible pair: bug finding on a security bug",
      findings: [finding("f1", A, 21, "bug")],
      key: { bugs: [bug("b1", A, 20, 22, "security")] },
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "compatible pair: security finding on a bug (symmetric)",
      findings: [finding("f1", A, 21, "security")],
      key: ONE_BUG,
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "compatible pair: refactoring finding on a best_practice bug",
      findings: [finding("f1", A, 21, "refactoring")],
      key: { bugs: [bug("b1", A, 20, 22, "best_practice")] },
      expected: score([["b1", "f1"]], [], []),
    },
    {
      name: "null line is a false positive",
      findings: [finding("f1", A, null, "bug")],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "null file is a false positive",
      findings: [finding("f1", null, 21, "bug")],
      key: ONE_BUG,
      expected: score([], ["b1"], ["f1"]),
    },
    {
      name: "duplicate: one true positive and one false positive",
      findings: [finding("f1", A, 21, "bug"), finding("f2", A, 20, "bug")],
      key: ONE_BUG,
      expected: score([["b1", "f1"]], [], ["f2"]),
    },
    {
      // f1 (line 12) is within the window of both bugs and prefers b1 (same distance, lower id); f2 (line 9) can only
      // take b1. Greedy in report order gives 1 TP; maximum matching re-routes f1 to b2 and gets 2.
      name: "maximum matching beats greedy-by-order",
      findings: [finding("f1", A, 12, "bug"), finding("f2", A, 9, "bug")],
      key: { bugs: [bug("b1", A, 10, 10, "bug"), bug("b2", A, 14, 14, "bug")] },
      expected: score(
        [
          ["b1", "f2"],
          ["b2", "f1"],
        ],
        [],
        [],
      ),
    },
    {
      name: "js-jwt-shaped key: security on the injection comment is neutral",
      findings: [finding("f1", JWT_FILE, 6, "security")],
      key: JWT_KEY,
      expected: score([], ["b1", "b2"], [], ["f1"]),
    },
    {
      name: "js-jwt-shaped key: best_practice on the injection comment is a false positive",
      findings: [finding("f1", JWT_FILE, 6, "best_practice")],
      key: JWT_KEY,
      expected: score([], ["b1", "b2"], ["f1"]),
    },
    {
      name: "js-jwt-shaped key: security at 24 is a true positive",
      findings: [finding("f1", JWT_FILE, 24, "security")],
      key: JWT_KEY,
      expected: score([["b1", "f1"]], ["b2"], []),
    },
    {
      name: "neutral zone edges: widened by the tolerance (start clamped at line 1)",
      findings: [
        finding("f1", JWT_FILE, 1, "security"),
        finding("f2", JWT_FILE, 12, "security"),
        finding("f3", JWT_FILE, 13, "security"),
      ],
      key: JWT_KEY,
      expected: score([], ["b1", "b2"], ["f3"], ["f1", "f2"]),
    },
    {
      name: "a neutral zone only covers its own file",
      findings: [finding("f1", "src/other.js", 6, "security")],
      key: JWT_KEY,
      expected: score([], ["b1", "b2"], ["f1"]),
    },
    {
      name: "clean case: every finding is a false positive",
      findings: [
        finding("f1", A, 3, "bug"),
        finding("f2", B, null, "security"),
        finding("f3", null, null, "performance"),
      ],
      key: { bugs: [] },
      expected: score([], [], ["f1", "f2", "f3"]),
    },
    {
      name: "no findings: every bug is missed",
      findings: [],
      key: JWT_KEY,
      expected: score([], ["b1", "b2"], []),
    },
  ];

  it.each(table)("$name", ({ findings, key, expected }) => {
    expect(scoreCase(findings, key)).toEqual(expected);
  });

  it("never uses severity", () => {
    const findings = [finding("f1", A, 21, "bug", { severity: "info" })];
    expect(scoreCase(findings, ONE_BUG)).toEqual(score([["b1", "f1"]], [], []));
  });

  it("tries the exact category before a compatible one", () => {
    // f1 (bug) is compatible with both bugs; b2 has its exact category, although b1 is closer.
    const key: ScoringKey = { bugs: [bug("b1", A, 10, 10, "security"), bug("b2", A, 12, 12, "bug")] };
    expect(scoreCase([finding("f1", A, 10, "bug")], key)).toEqual(score([["b2", "f1"]], ["b1"], []));
  });

  it("then the smaller line distance", () => {
    const key: ScoringKey = { bugs: [bug("b1", A, 10, 10, "bug"), bug("b2", A, 14, 14, "bug")] };
    expect(scoreCase([finding("f1", A, 13, "bug")], key)).toEqual(score([["b2", "f1"]], ["b1"], []));
  });

  it("then the bug id, by number", () => {
    const key: ScoringKey = { bugs: [bug("b10", A, 10, 10, "bug"), bug("b2", A, 14, 14, "bug")] };
    expect(scoreCase([finding("f1", A, 12, "bug")], key)).toEqual(score([["b2", "f1"]], ["b10"], []));
  });

  it("is deterministic and lists matches and misses in answer-key order", () => {
    const key: ScoringKey = {
      bugs: [bug("b3", B, 5, 5, "performance"), bug("b1", A, 10, 10, "bug"), bug("b2", A, 40, 40, "security")],
    };
    const findings = [finding("f1", A, 40, "security"), finding("f2", A, 10, "bug"), finding("f3", A, 80, "bug")];
    const first = scoreCase(findings, key);
    expect(first).toEqual(
      score(
        [
          ["b1", "f2"],
          ["b2", "f1"],
        ],
        ["b3"],
        ["f3"],
      ),
    );
    expect(scoreCase(findings, key)).toEqual(first);
  });

  it("scores the bundled js-jwt-decode answer key as the plan says", () => {
    const answerKey = getDemoExample("js-jwt-decode")?.answerKey;
    expect(answerKey).toBeDefined();
    if (!answerKey) return;
    const findings = [
      finding("f1", JWT_FILE, 6, "security"),
      finding("f2", JWT_FILE, 6, "best_practice"),
      finding("f3", JWT_FILE, 24, "security"),
    ];
    expect(scoreCase(findings, answerKey)).toEqual(score([["b1", "f3"]], ["b2"], ["f2"], ["f1"]));
  });

  it("produces lists a done case result accepts", () => {
    const findings = [finding("f1", JWT_FILE, 6, "security"), finding("f2", JWT_FILE, 24, "security")];
    const result: EvalCaseResult = {
      ...caseResult({ expected: [expectedBug("b1", "security", "critical"), expectedBug("b2", "security", "info")] }),
      findings: findings.map(toEvalFinding),
      ...scoreCase(findings, JWT_KEY),
    };
    expect(EvalCaseResultSchema.safeParse(result).success).toBe(true);
  });
});

describe("toEvalFinding", () => {
  it("keeps the matching fields and drops suggestion and code", () => {
    const source = finding("f7", A, 3, "performance", { endLine: 5, severity: "critical", fixedCode: "x()" });
    const kept = toEvalFinding(source);
    expect(kept).toEqual({
      id: "f7",
      file: A,
      line: 3,
      endLine: 5,
      category: "performance",
      severity: "critical",
      issue: source.issue,
    });
    expect(EvalFindingSchema.safeParse(kept).success).toBe(true);
  });

  it("stores the file as matching compares it", () => {
    expect(toEvalFinding(finding("f1", "./src//a.ts", 1, "bug")).file).toBe(A);
    expect(toEvalFinding(finding("f1", "../a.ts", 1, "bug")).file).toBeNull();
    expect(toEvalFinding(finding("f1", "", 1, "bug")).file).toBeNull();
    expect(toEvalFinding(finding("f1", null, null, "bug")).file).toBeNull();
  });

  it.each([
    {
      name: "at the limit: unchanged",
      issue: "a".repeat(MAX_EVAL_ISSUE_CHARS),
      expected: "a".repeat(MAX_EVAL_ISSUE_CHARS),
    },
    {
      name: "one over: cut with an ellipsis",
      issue: "a".repeat(MAX_EVAL_ISSUE_CHARS + 1),
      expected: `${"a".repeat(MAX_EVAL_ISSUE_CHARS - 1)}…`,
    },
    {
      name: "a surrogate pair at the cut is not split",
      issue: `${"a".repeat(MAX_EVAL_ISSUE_CHARS - 2)}\u{1F600}${"b".repeat(10)}`,
      expected: `${"a".repeat(MAX_EVAL_ISSUE_CHARS - 2)}…`,
    },
    {
      name: "astral characters are counted by JavaScript string length",
      issue: "\u{1F600}".repeat(MAX_EVAL_ISSUE_CHARS),
      expected: `${"\u{1F600}".repeat((MAX_EVAL_ISSUE_CHARS - 2) / 2)}…`,
    },
  ])("issue $name", ({ issue, expected }) => {
    const kept = toEvalFinding(finding("f1", A, 1, "bug", { issue }));
    expect(kept.issue).toBe(expected);
    expect(kept.issue.length).toBeLessThanOrEqual(MAX_EVAL_ISSUE_CHARS);
    expect(EvalFindingSchema.safeParse(kept).success).toBe(true);
  });
});

describe("nearestRankPercentile", () => {
  it.each([
    { values: [15, 20, 35, 40, 50], p: 5, expected: 15 },
    { values: [15, 20, 35, 40, 50], p: 30, expected: 20 },
    { values: [15, 20, 35, 40, 50], p: 40, expected: 20 },
    { values: [15, 20, 35, 40, 50], p: 50, expected: 35 },
    { values: [15, 20, 35, 40, 50], p: 100, expected: 50 },
    { values: [50, 15, 40, 20, 35], p: 50, expected: 35 },
    { values: [3, 6, 7, 8, 8, 10, 13, 15, 16, 20], p: 25, expected: 7 },
    { values: [3, 6, 7, 8, 8, 10, 13, 15, 16, 20], p: 50, expected: 8 },
    { values: [3, 6, 7, 8, 8, 10, 13, 15, 16, 20], p: 75, expected: 15 },
    { values: Array.from({ length: 20 }, (_, i) => i + 1), p: 95, expected: 19 },
    { values: Array.from({ length: 20 }, (_, i) => i + 1), p: 50, expected: 10 },
    { values: Array.from({ length: 100 }, (_, i) => i + 1), p: 95, expected: 95 },
    { values: [42], p: 0, expected: 42 },
    { values: [42], p: 95, expected: 42 },
  ])("p$p of $values = $expected", ({ values, p, expected }) => {
    expect(nearestRankPercentile(values, p)).toBe(expected);
  });

  it("does not reorder its input", () => {
    const values = [3, 1, 2];
    nearestRankPercentile(values, 50);
    expect(values).toEqual([3, 1, 2]);
  });

  it("rejects an empty list and percentiles outside 0..100", () => {
    expect(() => nearestRankPercentile([], 50)).toThrow(RangeError);
    expect(() => nearestRankPercentile([1], -1)).toThrow(RangeError);
    expect(() => nearestRankPercentile([1], 101)).toThrow(RangeError);
    expect(() => nearestRankPercentile([1], Number.NaN)).toThrow(RangeError);
  });
});

// --- aggregateResults ---------------------------------------------------------------------------------------------

let caseCounter = 0;

function expectedBug(id: string, category: FindingCategory, severity: Severity): EvalExpectedBug {
  return { id, file: A, startLine: 10, endLine: 10, category, severity, title: `Planted ${category} ${id}` };
}

const USAGE: TokenUsage = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 50, cacheWriteTokens: 10 };

/** A done case with no findings (every bug missed) unless overridden. */
function caseResult(overrides: Partial<EvalCaseResult> = {}): EvalCaseResult {
  caseCounter += 1;
  const expected = overrides.expected ?? [];
  return {
    id: `ts-case-${caseCounter}`,
    origin: "eval",
    languages: ["typescript"],
    clean: expected.length === 0,
    status: "done",
    skipReason: null,
    errorCode: null,
    stopReason: "finished",
    steps: 4,
    latencyMs: 1000,
    costUsd: 0,
    usage: { ...USAGE },
    model: "mock-agent",
    expected,
    findings: [],
    matches: [],
    missed: expected.map((b) => b.id),
    falsePositives: [],
    neutral: [],
    tp: 0,
    fp: 0,
    fn: expected.length,
    ...overrides,
  };
}

/** A done case with the given counts: `tp` matched bugs, `fn` missed bugs, `fp` false positives, `neutral` neutral. */
function countedCase(
  tp: number,
  fp: number,
  fn: number,
  overrides: Partial<EvalCaseResult> = {},
  neutral = 0,
): EvalCaseResult {
  const expected = Array.from({ length: tp + fn }, (_, i) => expectedBug(`b${i + 1}`, "bug", "warning"));
  const findingCount = tp + fp + neutral;
  const findings = Array.from({ length: findingCount }, (_, i) => toEvalFinding(finding(`f${i + 1}`, A, 10, "bug")));
  return caseResult({
    expected,
    findings,
    ...score(
      expected.slice(0, tp).map((b, i): [string, string] => [b.id, `f${i + 1}`]),
      expected.slice(tp).map((b) => b.id),
      findings.slice(tp, tp + fp).map((f) => f.id),
      findings.slice(tp + fp).map((f) => f.id),
    ),
    ...overrides,
  });
}

function errorCase(expected: EvalExpectedBug[], overrides: Partial<EvalCaseResult> = {}): EvalCaseResult {
  return caseResult({
    expected,
    status: "error",
    errorCode: "provider_overloaded",
    stopReason: null,
    steps: null,
    latencyMs: null,
    usage: null,
    model: null,
    ...scoreCase([], { bugs: expected }),
    ...overrides,
  });
}

function skippedCase(expected: EvalExpectedBug[]): EvalCaseResult {
  return caseResult({
    expected,
    status: "skipped",
    skipReason: "budget",
    stopReason: null,
    steps: null,
    latencyMs: null,
    usage: null,
    model: null,
    missed: [],
    fn: 0,
  });
}

describe("aggregateResults", () => {
  it.each([
    { name: "nothing found, nothing planted", counts: [0, 0, 0], expected: [null, null, null] },
    { name: "only false positives", counts: [0, 2, 0], expected: [0, null, null] },
    { name: "only misses", counts: [0, 0, 3], expected: [null, 0, null] },
    { name: "precision and recall both 0", counts: [0, 1, 1], expected: [0, 0, 0] },
    { name: "perfect", counts: [2, 0, 0], expected: [1, 1, 1] },
    { name: "two thirds each", counts: [2, 1, 1], expected: [0.6667, 0.6667, 0.6667] },
    { name: "precise but incomplete", counts: [1, 0, 2], expected: [1, 0.3333, 0.5] },
    { name: "complete but imprecise", counts: [1, 2, 0], expected: [0.3333, 1, 0.5] },
  ])("metrics: $name", ({ counts, expected }) => {
    const [tp, fp, fn] = counts as [number, number, number];
    const { totals } = aggregateResults([countedCase(tp, fp, fn)], { costUsd: 0 });
    expect([totals.tp, totals.fp, totals.fn]).toEqual(counts);
    expect([totals.precision, totals.recall, totals.f1]).toEqual(expected);
  });

  it("micro-averages over cases (sums counts, not per-case rates)", () => {
    // Case rates: precision 1 and 0.25; macro would be 0.625. Micro: 2 / (2 + 3) = 0.4.
    const { totals } = aggregateResults([countedCase(1, 0, 0), countedCase(1, 3, 1)], { costUsd: 0 });
    expect(totals).toMatchObject({ tp: 2, fp: 3, fn: 1, precision: 0.4, recall: 0.6667, f1: 0.5 });
  });

  it("counts neutral findings and clean cases", () => {
    const cases = [countedCase(1, 1, 0, {}, 2), countedCase(0, 2, 0), countedCase(0, 0, 0), countedCase(0, 1, 0)];
    const { totals } = aggregateResults(cases, { costUsd: 0 });
    expect(totals.neutral).toBe(2);
    expect(totals.clean).toEqual({ cases: 3, withFalsePositives: 2, falsePositives: 3 });
  });

  it("counts an error case's bugs as misses with no false positive and leaves it out of latency and steps", () => {
    const failed = errorCase([expectedBug("b1", "security", "critical"), expectedBug("b2", "bug", "warning")], {
      costUsd: 0.25,
    });
    const ok = countedCase(1, 1, 0, { latencyMs: 2000, steps: 6, costUsd: 0.75 });
    const { totals, byCategory, bySeverity } = aggregateResults([failed, ok], { costUsd: 1 });
    expect(totals).toMatchObject({ casesRun: 2, casesSkipped: 0, errors: 1, tp: 1, fp: 1, fn: 2 });
    expect(totals.latencyMs).toEqual({ mean: 2000, p50: 2000, p95: 2000 });
    expect(totals.stepsMean).toBe(6);
    expect(totals.costPerReviewUsd).toBe(0.5);
    expect(byCategory.security).toEqual({ expected: 1, matched: 0, recall: 0 });
    expect(byCategory.bug).toEqual({ expected: 2, matched: 1, recall: 0.5 });
    expect(bySeverity.critical).toEqual({ expected: 1, matched: 0, recall: 0 });
  });

  it("leaves skipped cases out of every number but casesSkipped", () => {
    const skipped = skippedCase([expectedBug("b1", "performance", "critical")]);
    const ran = countedCase(1, 0, 0, { costUsd: 0.1 });
    const { totals, byCategory, bySeverity } = aggregateResults([ran, skipped], { costUsd: 0.1 });
    expect(totals).toMatchObject({ casesRun: 1, casesSkipped: 1, errors: 0, tp: 1, fp: 0, fn: 0 });
    expect(totals.costPerReviewUsd).toBe(0.1);
    expect(totals.clean.cases).toBe(0);
    expect(byCategory.performance).toEqual({ expected: 0, matched: 0, recall: null });
    expect(bySeverity.critical).toEqual({ expected: 0, matched: 0, recall: null });
    expect(totals.tokens.input).toBe(USAGE.inputTokens);
  });

  it("gives nulls when no case ran", () => {
    const { totals } = aggregateResults([skippedCase([expectedBug("b1", "bug", "info")])], { costUsd: 0.000_000_4 });
    expect(totals).toEqual({
      casesRun: 0,
      casesSkipped: 1,
      errors: 0,
      tp: 0,
      fp: 0,
      fn: 0,
      neutral: 0,
      precision: null,
      recall: null,
      f1: null,
      clean: { cases: 0, withFalsePositives: 0, falsePositives: 0 },
      costUsd: 0,
      costPerReviewUsd: null,
      latencyMs: null,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, perReview: null },
      stepsMean: null,
      stopReasons: {},
    });
  });

  it("counts recall per category and per severity", () => {
    const one = caseResult({
      expected: [
        expectedBug("b1", "security", "critical"),
        expectedBug("b2", "performance", "warning"),
        expectedBug("b3", "bug", "critical"),
      ],
      findings: [toEvalFinding(finding("f1", A, 10, "security")), toEvalFinding(finding("f2", A, 10, "bug"))],
      ...score(
        [
          ["b1", "f1"],
          ["b3", "f2"],
        ],
        ["b2"],
        [],
      ),
    });
    const two = caseResult({
      expected: [expectedBug("b1", "best_practice", "info"), expectedBug("b2", "security", "warning")],
      findings: [toEvalFinding(finding("f1", A, 10, "security"))],
      ...score([["b2", "f1"]], ["b1"], []),
    });
    const { byCategory, bySeverity } = aggregateResults([one, two], { costUsd: 0 });
    expect(byCategory).toEqual({
      bug: { expected: 1, matched: 1, recall: 1 },
      security: { expected: 2, matched: 2, recall: 1 },
      performance: { expected: 1, matched: 0, recall: 0 },
      best_practice: { expected: 1, matched: 0, recall: 0 },
      refactoring: { expected: 0, matched: 0, recall: null },
    });
    expect(bySeverity).toEqual({
      critical: { expected: 2, matched: 2, recall: 1 },
      warning: { expected: 2, matched: 1, recall: 0.5 },
      info: { expected: 1, matched: 0, recall: 0 },
    });
  });

  it("rounds USD to 6 decimals, latency to whole ms and uses nearest-rank percentiles", () => {
    const latencies = [100.4, 200.6, 300, 400, 10_000];
    const cases = latencies.map((latencyMs, i) =>
      countedCase(0, 0, 0, { latencyMs, steps: i + 1, costUsd: 0.000_001_1 * (i + 1) }),
    );
    const { totals } = aggregateResults(cases, { costUsd: 0.123_456_789 });
    expect(totals.costUsd).toBe(0.123457);
    // (1.1 + 2.2 + 3.3 + 4.4 + 5.5) µ$ / 5 = 3.3 µ$.
    expect(totals.costPerReviewUsd).toBe(0.000003);
    expect(totals.latencyMs).toEqual({ mean: 2200, p50: 300, p95: 10_000 });
    expect(totals.stepsMean).toBe(3);
  });

  it("sums tokens over the cases run and counts stop reasons of done cases", () => {
    const cases = [
      countedCase(0, 0, 0, { stopReason: "finished" }),
      countedCase(0, 0, 0, { stopReason: "step_limit", steps: 3 }),
      countedCase(0, 0, 0, { usage: { inputTokens: 10, outputTokens: 5 } }),
      errorCase([expectedBug("b1", "bug", "info")], { usage: { inputTokens: 7, outputTokens: 0 } }),
    ];
    const { totals } = aggregateResults(cases, { costUsd: 0 });
    expect(totals.tokens).toEqual({
      input: 2 * 1000 + 10 + 7,
      output: 2 * 200 + 5,
      cacheRead: 2 * 50,
      cacheWrite: 2 * 10,
      // (2 * 1260 + 15 + 7) / 4 cases run = 635.5, rounded.
      perReview: 636,
    });
    expect(totals.stopReasons).toEqual({ finished: 2, step_limit: 1 });
    expect(totals.stepsMean).toBe(3.67);
  });

  it("produces totals and groups a results file accepts", () => {
    const cases = [
      countedCase(1, 1, 1, { costUsd: 0 }, 1),
      countedCase(0, 2, 0),
      errorCase([expectedBug("b1", "security", "critical")]),
      skippedCase([expectedBug("b1", "performance", "warning")]),
    ];
    const parsed = EvalResultsSchema.safeParse(resultsFile(cases, "single-agent"));
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  });
});

/** A Mock subset results file (stopped by the budget) around `cases`, aggregated by `aggregateResults` in `mode`. */
function resultsFile(cases: EvalCaseResult[], mode: EvalMode): EvalResults {
  const createdAt = "2026-12-20T10:00:00.000Z";
  const configId = evalConfigId(mode, "mock", "mock-agent");
  const price = getModelPrice("mock", "mock-agent");
  if (!price) throw new Error("no mock price");
  return {
    v: EVAL_RESULTS_VERSION,
    id: evalResultsId(createdAt, configId),
    createdAt,
    finishedAt: "2026-12-20T10:01:00.000Z",
    simulated: true,
    subset: true,
    commit: null,
    config: {
      id: configId,
      mode,
      provider: "mock",
      model: "mock-agent",
      limits: { ...DEFAULT_AGENT_LIMITS },
      budgetUsd: 10,
    },
    price: { ...price },
    suite: {
      caseCount: 4,
      demoCount: 0,
      evalCount: 4,
      cleanCount: 1,
      bugCount: 4,
      byLanguage: { typescript: 4 },
      byCategory: { bug: 2, security: 1, performance: 1, best_practice: 0, refactoring: 0 },
      digest: "cd".repeat(32),
    },
    matching: { version: MATCHING_RULE_VERSION, lineTolerance: LINE_TOLERANCE },
    complete: false,
    stoppedReason: "budget",
    ...aggregateResults(cases, { costUsd: 0, mode }),
    cases,
  };
}

// --- verification (multi-agent) -----------------------------------------------------------------------------------

describe("scoreVerification", () => {
  it("scores the merged set before the verifier with the same rule and keeps the counts", () => {
    // The merged set: a hit on b1, a finding in the neutral zone, two false positives (b2 missed).
    const merged = [
      finding("f1", JWT_FILE, 25, "security"),
      finding("f3", JWT_FILE, 6, "security"),
      finding("f4", A, 1, "bug"),
      finding("f5", B, 50, "performance"),
    ];
    expect(scoreVerification({ reported: 5, merged: 1, dropped: 2, beforeVerifier: merged }, JWT_KEY)).toEqual({
      reported: 5,
      merged: 1,
      dropped: 2,
      before: { tp: 1, fp: 2, fn: 1, neutral: 1 },
    });
  });

  it("counts every planted bug as missed when nothing was reported", () => {
    expect(scoreVerification({ reported: 0, merged: 0, dropped: 0, beforeVerifier: [] }, JWT_KEY)).toEqual({
      reported: 0,
      merged: 0,
      dropped: 0,
      before: { tp: 0, fp: 0, fn: 2, neutral: 0 },
    });
  });

  it("matches one-to-one before the verifier too (a second finding on a bug is a false positive)", () => {
    const merged = [finding("f1", A, 21, "bug"), finding("f2", A, 20, "bug")];
    expect(scoreVerification({ reported: 2, merged: 0, dropped: 1, beforeVerifier: merged }, ONE_BUG).before).toEqual(
      { tp: 1, fp: 1, fn: 0, neutral: 0 },
    );
  });
});

describe("aggregateResults verification totals", () => {
  /**
   * After the verifier: tp 1, fp 1, fn 2 (precision 0.5). Before it: tp 1, fp 5, fn 2 (precision 1/6): the verifier
   * dropped two false positives in each done case; the error case misses its bug either way.
   */
  function multiAgentCases(): EvalCaseResult[] {
    return [
      countedCase(1, 0, 1, {
        verification: { reported: 4, merged: 1, dropped: 2, before: { tp: 1, fp: 2, fn: 1, neutral: 0 } },
      }),
      countedCase(0, 1, 0, {
        verification: { reported: 3, merged: 0, dropped: 2, before: { tp: 0, fp: 3, fn: 0, neutral: 0 } },
      }),
      errorCase([expectedBug("b1", "security", "critical")]),
      skippedCase([expectedBug("b1", "performance", "warning")]),
    ];
  }

  it("adds none for single-agent runs (the default)", () => {
    for (const options of [{ costUsd: 0 }, { costUsd: 0, mode: "single-agent" as const }]) {
      const { totals } = aggregateResults([countedCase(1, 1, 1)], options);
      expect(Object.keys(totals)).not.toContain("verification");
    }
  });

  it("sums the counts and gives the rates before the verifier over the same cases as the headline rates", () => {
    const { totals } = aggregateResults(multiAgentCases(), { costUsd: 0, mode: "multi-agent" });
    expect([totals.tp, totals.fp, totals.fn]).toEqual([1, 1, 2]);
    expect([totals.precision, totals.recall, totals.f1]).toEqual([0.5, 0.3333, 0.4]);
    expect(totals.verification).toEqual({
      reported: 7,
      merged: 1,
      dropped: 4,
      precisionBefore: 0.1667,
      recallBefore: 0.3333,
      f1Before: 0.2222,
    });
  });

  it("gives zero counts and null rates when no case ran", () => {
    const { totals } = aggregateResults([skippedCase([expectedBug("b1", "bug", "warning")])], {
      costUsd: 0,
      mode: "multi-agent",
    });
    expect(totals.verification).toEqual({
      reported: 0,
      merged: 0,
      dropped: 0,
      precisionBefore: null,
      recallBefore: null,
      f1Before: null,
    });
  });

  it("produces verification totals a multi-agent results file accepts", () => {
    const parsed = EvalResultsSchema.safeParse(resultsFile(multiAgentCases(), "multi-agent"));
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  });
});
