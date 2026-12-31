import { readdir } from "node:fs/promises";

import { beforeAll, describe, expect, it, vi } from "vitest";

import { countLines } from "../demo/build";
import { FINDING_CATEGORIES } from "../review/schema";
import { loadEvalCases, summarizeSuite, type EvalCase } from "./cases";
import { getPublishedEvals } from "./published";
import publishedJson from "./published.generated.json";
import { buildPublishedIndex, DEFAULT_EVAL_RESULTS_DIR, readPublishedResults } from "./results-fs";
import { PublishedEvalIndexSchema } from "./schema";

const STALE = "src/core/evals/published.generated.json is stale: run npm run eval:index and commit the result.";

/** Loaded once: over 300 files, one after the other, are slow to read on a busy machine. */
let cases: EvalCase[];
beforeAll(async () => {
  cases = await loadEvalCases();
});

/** `*.json` files under evals/results/ (a missing directory holds none). */
async function resultFiles(): Promise<string[]> {
  try {
    return (await readdir(DEFAULT_EVAL_RESULTS_DIR)).filter((name) => name.endsWith(".json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

describe("generated published index", () => {
  it("matches a rebuild from the suite and evals/results", async () => {
    const rebuilt = buildPublishedIndex(summarizeSuite(cases), await readPublishedResults());
    expect(publishedJson, STALE).toEqual(rebuilt);
  });

  it("has results exactly when evals/results holds a results file", async () => {
    const files = await resultFiles();
    expect(publishedJson.results.length === 0, STALE).toBe(files.length === 0);
  });

  it("parses with PublishedEvalIndexSchema", () => {
    expect(PublishedEvalIndexSchema.safeParse(publishedJson).success).toBe(true);
  });
});

describe("getPublishedEvals", () => {
  it("returns the committed index as a fresh copy on every call", () => {
    const first = getPublishedEvals();
    expect(first).toEqual(PublishedEvalIndexSchema.parse(publishedJson));

    first.suite.caseCount = -1;
    first.suite.byCategory.bug = 0;
    const second = getPublishedEvals();
    expect(second).not.toBe(first);
    expect(second).toEqual(PublishedEvalIndexSchema.parse(publishedJson));
  });

  it("throws, pointing at npm run eval:index, when the generated JSON is invalid", async () => {
    vi.resetModules();
    vi.doMock("./published.generated.json", () => ({ default: { v: 1, suite: {}, results: [] } }));
    try {
      const { getPublishedEvals: getBroken } = await import("./published");
      expect(() => getBroken()).toThrow("run npm run eval:index");
    } finally {
      vi.doUnmock("./published.generated.json");
      vi.resetModules();
    }
  });
});

// The planned suite (TASKS.md Phase 3): 6 demo examples reused in place + 34 eval cases, 12 clean (all eval cases),
// 10 languages, 41 planted bugs (security 10, bug 18, performance 8, best_practice 5, no refactoring).
describe("suite shape", () => {
  it("has the planned composition", () => {
    const suite = summarizeSuite(cases);

    expect(suite).toMatchObject({ caseCount: 40, demoCount: 6, evalCount: 34, cleanCount: 12, bugCount: 41 });
    expect(suite.byCategory).toEqual({ bug: 18, security: 10, performance: 8, best_practice: 5, refactoring: 0 });

    const languages = Object.entries(suite.byLanguage).filter(([, count]) => (count ?? 0) > 0);
    expect(languages.length).toBe(10);
    expect(languages.length).toBeGreaterThanOrEqual(8);
    for (const category of FINDING_CATEGORIES.filter((name) => name !== "refactoring")) {
      expect(suite.byCategory[category], category).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps every clean case an eval case and every buggy eval case at 1-3 planted bugs", () => {
    const clean = cases.filter((evalCase) => evalCase.example.answerKey.bugs.length === 0);
    expect(clean).toHaveLength(12);
    for (const evalCase of clean) expect(evalCase.origin, evalCase.id).toBe("eval");

    for (const evalCase of cases.filter((candidate) => candidate.origin === "eval")) {
      const bugs = evalCase.example.answerKey.bugs.length;
      if (bugs > 0) expect(bugs, evalCase.id).toBeLessThanOrEqual(3);
    }
  });

  it("keeps every eval case's head tree at 150 lines or fewer", () => {
    for (const evalCase of cases.filter((candidate) => candidate.origin === "eval")) {
      const lines = Object.values(evalCase.example.files).reduce((total, content) => total + countLines(content), 0);
      expect(lines, `${evalCase.id}: ${lines} head lines`).toBeLessThanOrEqual(150);
    }
  });
});
