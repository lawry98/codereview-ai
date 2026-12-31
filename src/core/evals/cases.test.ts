import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getDemoCatalog, getDemoExample } from "../demo/catalog";
import { DEFAULT_DEMO_EXAMPLES_ROOT } from "../demo/fs";
import { DemoExampleSchema } from "../demo/schema";
import { InputError } from "../errors";
import { FINDING_CATEGORIES, LANGUAGE_IDS } from "../review/schema";
import { DEFAULT_EVAL_CASES_ROOT, EVAL_CASES_LABEL, loadEvalCases, summarizeSuite, type EvalCase } from "./cases";
import { SuiteSummarySchema } from "./schema";

const BASE_FILE = "export const limit = 10;\n";
const CLEAN_HEAD = "export const limit = 10;\nexport const pageSize = Math.min(limit, 50);\n";
const BUGGY_HEAD = "export const limit = 10;\nexport const run = (input: string) => eval(input);\n";
const BUG = {
  id: "b1",
  file: "src/config.ts",
  startLine: 2,
  endLine: 2,
  category: "security",
  severity: "critical",
  title: "Untrusted text is executed",
  explanation: "Passing caller-supplied text to the evaluator lets the caller run arbitrary code.",
  evidence: "eval(input)",
};

interface CaseFixture {
  languages?: string[];
  bugs?: unknown[];
  head?: string;
  summary?: string;
}

async function writeCase(root: string, id: string, fixture: CaseFixture = {}): Promise<string> {
  const dir = join(root, id);
  await mkdir(join(dir, "base", "src"), { recursive: true });
  await mkdir(join(dir, "head", "src"), { recursive: true });
  await writeFile(
    join(dir, "example.json"),
    JSON.stringify({
      slug: id,
      title: "Fixture",
      summary: fixture.summary ?? "A fixture case.",
      languages: fixture.languages ?? ["typescript"],
      pr: { title: "Add the page size setting", description: "Derives the page size from the limit." },
      deleted: [],
    }),
  );
  await writeFile(join(dir, "answer-key.json"), JSON.stringify({ bugs: fixture.bugs ?? [] }, null, 2));
  await writeFile(join(dir, "base", "src", "config.ts"), BASE_FILE);
  await writeFile(join(dir, "head", "src", "config.ts"), fixture.head ?? CLEAN_HEAD);
  return dir;
}

async function loadError(options: Parameters<typeof loadEvalCases>[0]): Promise<InputError> {
  const error = await loadEvalCases(options).then(
    () => {
      throw new Error("expected loadEvalCases to reject");
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(InputError);
  return error as InputError;
}

describe("loadEvalCases (repository suite)", () => {
  /** Loaded once: over 300 files, one after the other, are slow to read on a busy machine. */
  let cases: EvalCase[];
  beforeAll(async () => {
    cases = await loadEvalCases();
  });

  it("loads every demo example (origin demo) and eval case with the one builder, ids unique and sorted", () => {
    const ids = cases.map((entry) => entry.id);
    const demoSlugs = getDemoCatalog().examples.map((example) => example.slug);

    expect(demoSlugs).toHaveLength(6);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort());
    expect(cases.filter((entry) => entry.origin === "demo").map((entry) => entry.id)).toEqual(demoSlugs);
    for (const entry of cases) {
      expect(entry.example.slug).toBe(entry.id);
      expect(() => DemoExampleSchema.parse(entry.example), entry.id).not.toThrow();
      if (entry.origin === "demo") {
        // The same builder as the bundled catalog: identical examples.
        expect(entry.example, entry.id).toEqual(getDemoExample(entry.id));
      } else {
        expect(entry.origin).toBe("eval");
        expect(demoSlugs).not.toContain(entry.id);
      }
    }
  });

  it("reads eval cases from <repo>/evals/cases", () => {
    expect(DEFAULT_EVAL_CASES_ROOT).toBe(join(DEFAULT_DEMO_EXAMPLES_ROOT, "..", "..", "evals", "cases"));
  });

  it("summarises the same suite to the same digest on every load", async () => {
    const first = summarizeSuite(cases);
    const second = summarizeSuite(await loadEvalCases());
    expect(second).toEqual(first);
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(first.demoCount).toBe(6);
    expect(first.caseCount).toBe(first.demoCount + first.evalCount);
  });

  it("summarises the repository suite to a valid SuiteSummarySchema value", () => {
    const summary = summarizeSuite(cases);
    expect(SuiteSummarySchema.parse(summary)).toEqual(summary);
  });
});

describe("loadEvalCases (fixtures)", () => {
  let root: string;
  let demoRoot: string;
  let casesRoot: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "eval-cases-"));
    demoRoot = join(root, "demo");
    casesRoot = join(root, "cases");
    await mkdir(demoRoot);
    await mkdir(casesRoot);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("merges both roots, sorted by id, with each case's origin", async () => {
    await writeCase(demoRoot, "ts-eval-input", { bugs: [BUG], head: BUGGY_HEAD });
    await writeCase(casesRoot, "clean-ts-page-size");
    await writeCase(casesRoot, "zz-ts-later");

    const cases = await loadEvalCases({ demoRoot, casesRoot });
    expect(cases.map(({ id, origin }) => [id, origin])).toEqual([
      ["clean-ts-page-size", "eval"],
      ["ts-eval-input", "demo"],
      ["zz-ts-later", "eval"],
    ]);
    const buggy = cases[1].example;
    expect(buggy.answerKey).toEqual({ bugs: [BUG] });
    expect(buggy.changedFiles.map((file) => [file.path, file.status])).toEqual([["src/config.ts", "modified"]]);
    expect(buggy.diff).toContain("+export const run = (input: string) => eval(input);");
  });

  it("treats a missing eval cases root as no eval cases", async () => {
    await writeCase(demoRoot, "ts-eval-input", { bugs: [BUG], head: BUGGY_HEAD });
    const cases = await loadEvalCases({ demoRoot, casesRoot: join(root, "missing") });
    expect(cases.map(({ id, origin }) => [id, origin])).toEqual([["ts-eval-input", "demo"]]);
  });

  it("rejects an eval cases root that is not a directory", async () => {
    const file = join(root, "not-a-dir");
    await writeFile(file, "x");
    const error = await loadError({ demoRoot, casesRoot: file });
    expect(error.message).toContain(`${EVAL_CASES_LABEL} is not a directory`);
  });

  it("rejects an id present in both roots, naming both paths", async () => {
    await writeCase(demoRoot, "ts-eval-input", { bugs: [BUG], head: BUGGY_HEAD });
    await writeCase(casesRoot, "ts-eval-input");
    await writeCase(casesRoot, "clean-ts-page-size");

    const error = await loadError({ demoRoot, casesRoot });
    expect(error.message).toContain("demo/examples/ts-eval-input");
    expect(error.message).toContain("evals/cases/ts-eval-input");
    expect(error.message).not.toContain("clean-ts-page-size");
    expect(error.issues).toEqual([
      'Case id "ts-eval-input" is in both demo/examples/ts-eval-input and evals/cases/ts-eval-input.',
    ]);
  });

  it("names evals/cases/<id> for an eval case that fails the schema or the builder", async () => {
    const dir = await writeCase(casesRoot, "ts-broken-key", { bugs: [{ id: "x" }] });
    const schemaError = await loadError({ demoRoot, casesRoot });
    expect(schemaError.message).toContain("evals/cases/ts-broken-key/answer-key.json is invalid");

    await writeFile(join(dir, "answer-key.json"), JSON.stringify({ bugs: [{ ...BUG, evidence: "Function(input)" }] }));
    const error = await loadError({ demoRoot, casesRoot });
    expect(error.message).toMatch(/^evals\/cases\/ts-broken-key: /);
    expect(error.message).toContain("bug b1");
    expect(error.message).toContain("evidence");
  });

  it("names demo/examples/<id> for a demo example that fails the builder", async () => {
    await writeCase(demoRoot, "ts-eval-input", { bugs: [BUG], head: CLEAN_HEAD });
    expect((await loadError({ demoRoot, casesRoot })).message).toMatch(/^demo\/examples\/ts-eval-input: /);
  });

  it("keeps the digest across loads and changes it on a one-line answer-key edit", async () => {
    await writeCase(demoRoot, "ts-eval-input", { bugs: [BUG], head: BUGGY_HEAD });
    await writeCase(casesRoot, "clean-ts-page-size");

    const before = summarizeSuite(await loadEvalCases({ demoRoot, casesRoot })).digest;
    expect(summarizeSuite(await loadEvalCases({ demoRoot, casesRoot })).digest).toBe(before);

    // `summary` is not part of the digest (it never reaches a model and does not affect scoring).
    await writeCase(casesRoot, "clean-ts-page-size", { summary: "Another summary." });
    expect(summarizeSuite(await loadEvalCases({ demoRoot, casesRoot })).digest).toBe(before);

    const keyPath = join(demoRoot, "ts-eval-input", "answer-key.json");
    await writeFile(keyPath, JSON.stringify({ bugs: [{ ...BUG, severity: "warning" }] }, null, 2));
    const edited = summarizeSuite(await loadEvalCases({ demoRoot, casesRoot })).digest;
    expect(edited).toMatch(/^[0-9a-f]{64}$/);
    expect(edited).not.toBe(before);
  });
});

describe("summarizeSuite", () => {
  async function fixtureCases(): Promise<EvalCase[]> {
    const root = await mkdtemp(join(tmpdir(), "eval-suite-"));
    try {
      await mkdir(join(root, "demo"));
      await mkdir(join(root, "cases"));
      await writeCase(join(root, "demo"), "ts-eval-input", { bugs: [BUG], head: BUGGY_HEAD });
      await writeCase(join(root, "cases"), "clean-py-page-size", { languages: ["python", "typescript"] });
      return await loadEvalCases({ demoRoot: join(root, "demo"), casesRoot: join(root, "cases") });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  it("counts cases, clean cases, planted bugs, languages and categories", async () => {
    const summary = summarizeSuite(await fixtureCases());

    expect(summary).toMatchObject({ caseCount: 2, demoCount: 1, evalCount: 1, cleanCount: 1, bugCount: 1 });
    expect(SuiteSummarySchema.parse(summary)).toEqual(summary);
    expect(Object.keys(summary.byLanguage)).toEqual([...LANGUAGE_IDS]);
    expect(Object.keys(summary.byCategory)).toEqual([...FINDING_CATEGORIES]);
    expect(Object.entries(summary.byLanguage).filter(([, count]) => (count ?? 0) > 0)).toEqual([
      ["typescript", 2],
      ["python", 1],
    ]);
    expect(summary.byCategory).toEqual({ bug: 0, security: 1, performance: 0, best_practice: 0, refactoring: 0 });
    expect(summarizeSuite([])).toMatchObject({ caseCount: 0, demoCount: 0, evalCount: 0, cleanCount: 0, bugCount: 0 });
    expect(() => SuiteSummarySchema.parse(summarizeSuite([]))).not.toThrow();
  });

  it("hashes canonical JSON: independent of case order and object key order", async () => {
    const cases = await fixtureCases();
    const digest = summarizeSuite(cases).digest;

    expect(summarizeSuite([...cases].reverse()).digest).toBe(digest);
    const reordered = cases.map((entry) => {
      const { answerKey, diff, files, pr, ...rest } = entry.example;
      const example = { answerKey, diff, files, pr: { description: pr.description, title: pr.title }, ...rest };
      return { example, origin: entry.origin, id: entry.id };
    });
    expect(summarizeSuite(reordered).digest).toBe(digest);

    const retitled = cases.map((entry) => ({
      ...entry,
      example: { ...entry.example, pr: { ...entry.example.pr, title: "X" } },
    }));
    expect(summarizeSuite(retitled).digest).not.toBe(digest);
  });
});
