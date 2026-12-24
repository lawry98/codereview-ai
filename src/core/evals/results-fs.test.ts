import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { InputError } from "../errors";
import { createMockProvider, MOCK_MODEL } from "../llm/mock";
import { getModelPrice, type ModelPrice } from "../llm/pricing";
import type { LLMProvider, ProviderId } from "../llm/types";
import { REDACTED } from "../runs/sanitize";
import { loadEvalCases, summarizeSuite, type EvalCase } from "./cases";
import {
  buildPublishedIndex,
  DEFAULT_EVAL_LOCAL_DIR,
  DEFAULT_EVAL_RESULTS_DIR,
  DEFAULT_PUBLISHED_INDEX_PATH,
  readPublishedResults,
  serializePublishedIndex,
  writeEvalResults,
  writePublishedIndex,
} from "./results-fs";
import { runEvalSuite } from "./run";
import {
  EvalResultsSchema,
  MAX_EVAL_ISSUE_CHARS,
  PublishedEvalIndexSchema,
  PublishedEvalResultsSchema,
  type EvalResults,
  type PublishedEvalResults,
  type SuiteSummary,
} from "./schema";

// Every results object here comes from a run in this file: the Mock (`simulated: true`) or a test-only wrapper around
// the Mock that reports a real provider id (`simulated: false`, set explicitly). Its numbers are synthetic and it is
// written only to temp dirs.

const NOT_PUBLISHABLE = "simulated or subset results must never be in evals/results";

let cases: EvalCase[];
let suite: SuiteSummary;

function priceOf(provider: ProviderId, model: string): ModelPrice {
  const price = getModelPrice(provider, model);
  if (!price) throw new Error(`no price for ${provider}/${model}`);
  return price;
}

/** Test-only: the Mock's behaviour under a real provider id and model, explicitly not simulated. */
function nonSimulatedProvider(id: ProviderId, model: string): LLMProvider {
  const mock = createMockProvider();
  return {
    id,
    model,
    simulated: false,
    chat: (req, opts) => mock.chat(req, opts),
    stream: (req, opts) => mock.stream(req, opts),
  };
}

interface RunOptions {
  provider?: ProviderId;
  model?: string;
  at?: string;
  subset?: number;
  /** Abort after this many cases (a partial run, `complete: false`). */
  stopAfter?: number;
}

async function mockRun(options: { at?: string; subset?: number } = {}): Promise<EvalResults> {
  const selected = options.subset === undefined ? cases : cases.slice(0, options.subset);
  return runEvalSuite({
    cases: selected,
    suite,
    provider: createMockProvider(),
    price: priceOf("mock", MOCK_MODEL),
    budgetUsd: 10,
    subset: options.subset !== undefined,
    now: () => new Date(options.at ?? "2026-12-23T10:00:00.000Z"),
  });
}

async function realRun(options: RunOptions = {}): Promise<EvalResults> {
  const provider = options.provider ?? "anthropic";
  const model = options.model ?? "claude-opus-5-5";
  const selected = options.subset === undefined ? cases : cases.slice(0, options.subset);
  const controller = new AbortController();
  return runEvalSuite({
    cases: selected,
    suite,
    provider: nonSimulatedProvider(provider, model),
    price: priceOf(provider, model),
    budgetUsd: 10,
    subset: options.subset !== undefined,
    signal: controller.signal,
    now: () => new Date(options.at ?? "2026-12-20T10:00:00.000Z"),
    onCase: (_result, index) => {
      if (options.stopAfter !== undefined && index + 1 >= options.stopAfter) controller.abort();
    },
  });
}

function published(results: EvalResults): PublishedEvalResults {
  return PublishedEvalResultsSchema.parse(results);
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

const tempDirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eval-results-"));
  tempDirs.push(dir);
  return dir;
}

/** Fresh, not yet created `results` and `local` directories under a temp root. */
async function dirs(): Promise<{ resultsDir: string; localDir: string }> {
  const root = await tempDir();
  return { resultsDir: join(root, "results"), localDir: join(root, "local") };
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}

let mockFull: EvalResults;
let realFull: EvalResults;

beforeAll(async () => {
  cases = await loadEvalCases();
  suite = summarizeSuite(cases);
  mockFull = await mockRun();
  realFull = await realRun();
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("default paths", () => {
  it("point at evals/results, evals/local and the generated index in the repository", () => {
    expect(DEFAULT_EVAL_RESULTS_DIR.replaceAll("\\", "/")).toMatch(/\/evals\/results$/);
    expect(DEFAULT_EVAL_LOCAL_DIR.replaceAll("\\", "/")).toMatch(/\/evals\/local$/);
    expect(DEFAULT_PUBLISHED_INDEX_PATH.replaceAll("\\", "/")).toMatch(/\/src\/core\/evals\/published\.generated\.json$/);
  });
});

describe("writeEvalResults", () => {
  it("writes a Mock run under localDir and never creates resultsDir", async () => {
    expect(mockFull).toMatchObject({ simulated: true, subset: false, complete: true });
    const { resultsDir, localDir } = await dirs();

    const path = await writeEvalResults(mockFull, { resultsDir, localDir });

    expect(path).toBe(join(localDir, `${mockFull.id}.json`));
    expect(await readFile(path, "utf8")).toBe(`${JSON.stringify(mockFull, null, 2)}\n`);
    expect(EvalResultsSchema.parse(await readJson(path))).toEqual(mockFull);
    expect(await exists(resultsDir)).toBe(false);
  });

  it("writes a Mock subset under localDir", async () => {
    const subset = await mockRun({ subset: 2 });
    expect(subset).toMatchObject({ simulated: true, subset: true, complete: false });
    const { resultsDir, localDir } = await dirs();

    expect(await writeEvalResults(subset, { resultsDir, localDir })).toBe(join(localDir, `${subset.id}.json`));
    expect(await exists(resultsDir)).toBe(false);
  });

  it("writes a non-simulated full-suite run under resultsDir, where the published reader accepts it", async () => {
    expect(realFull).toMatchObject({ simulated: false, subset: false, complete: true });
    const { resultsDir, localDir } = await dirs();

    const path = await writeEvalResults(realFull, { resultsDir, localDir });

    expect(path).toBe(join(resultsDir, `${realFull.id}.json`));
    expect(await exists(localDir)).toBe(false);
    expect(await readPublishedResults(resultsDir)).toEqual([realFull]);
  });

  it("writes a non-simulated subset under localDir: a subset is never published", async () => {
    const subset = await realRun({ subset: 2 });
    expect(subset).toMatchObject({ simulated: false, subset: true });
    const { resultsDir, localDir } = await dirs();

    expect(await writeEvalResults(subset, { resultsDir, localDir })).toBe(join(localDir, `${subset.id}.json`));
    expect(await exists(resultsDir)).toBe(false);
  });

  it("suffixes same-day name collisions with -2, -3 and updates the id to match", async () => {
    const { resultsDir, localDir } = await dirs();
    const base = realFull.id;

    const paths = [
      await writeEvalResults(realFull, { resultsDir, localDir }),
      await writeEvalResults(realFull, { resultsDir, localDir }),
      await writeEvalResults(realFull, { resultsDir, localDir }),
    ];

    expect(paths).toEqual([`${base}.json`, `${base}-2.json`, `${base}-3.json`].map((name) => join(resultsDir, name)));
    const ids = await Promise.all(paths.map(async (path) => EvalResultsSchema.parse(await readJson(path)).id));
    expect(ids).toEqual([base, `${base}-2`, `${base}-3`]);
    expect((await readPublishedResults(resultsDir)).map((result) => result.id)).toEqual(ids);
    expect(realFull.id).toBe(base); // the input is not mutated
  });

  it("redacts a key-shaped string in a finding issue and the configured secrets", async () => {
    const index = mockFull.cases.findIndex((result) => result.findings.length > 0);
    expect(index).toBeGreaterThanOrEqual(0);
    const fakeKey = ["sk", "ant", "api03", "Zx9".repeat(10)].join("-"); // built at runtime, never a real key
    const exact = ["local", "eval", "secret", "value"].join("_");
    const results = structuredClone(mockFull);
    results.cases[index].findings[0].issue = `Leaks ${fakeKey} to the log.`;
    results.price = { ...results.price, source: `table with ${exact}` };
    const { resultsDir, localDir } = await dirs();

    const path = await writeEvalResults(results, { resultsDir, localDir, secrets: [exact] });

    const text = await readFile(path, "utf8");
    expect(text).not.toContain(fakeKey);
    expect(text).not.toContain(exact);
    const written = EvalResultsSchema.parse(JSON.parse(text));
    expect(written.cases[index].findings[0].issue).toBe(`Leaks ${REDACTED} to the log.`);
    expect(written.price.source).toBe(`table with ${REDACTED}`);
    expect(results.cases[index].findings[0].issue).toContain(fakeKey); // the input is not mutated
  });

  it("cuts an issue back to the schema limit when redaction lengthens it", async () => {
    const index = mockFull.cases.findIndex((result) => result.findings.length > 0);
    const shortSecret = ["q7w9", "e2r4"].join(""); // 8 characters: "[REDACTED]" is longer
    const results = structuredClone(mockFull);
    const issue = `${"x".repeat(MAX_EVAL_ISSUE_CHARS - shortSecret.length)}${shortSecret}`;
    expect(issue).toHaveLength(MAX_EVAL_ISSUE_CHARS);
    results.cases[index].findings[0].issue = issue;
    const { resultsDir, localDir } = await dirs();

    const path = await writeEvalResults(results, { resultsDir, localDir, secrets: [shortSecret] });

    const written = EvalResultsSchema.parse(await readJson(path));
    const cut = written.cases[index].findings[0].issue;
    expect(cut).toHaveLength(MAX_EVAL_ISSUE_CHARS);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut).not.toContain(shortSecret);
  });

  it("refuses invalid results and writes nothing", async () => {
    const results = structuredClone(realFull);
    results.totals.tp += 1;
    const { resultsDir, localDir } = await dirs();

    await expect(writeEvalResults(results, { resultsDir, localDir })).rejects.toThrow(InputError);
    expect(await exists(resultsDir)).toBe(false);
    expect(await exists(localDir)).toBe(false);
  });

  it("refuses a Mock run relabelled as real: the schema ties simulated to the provider", async () => {
    const relabelled = { ...structuredClone(mockFull), simulated: false };
    const { resultsDir, localDir } = await dirs();

    await expect(writeEvalResults(relabelled, { resultsDir, localDir })).rejects.toThrow(/simulated/);
    expect(await exists(resultsDir)).toBe(false);
  });
});

describe("writeEvalResults directory guard", () => {
  it("refuses a localDir that is the results directory, so a Mock run cannot land there", async () => {
    const { resultsDir } = await dirs();

    await expect(writeEvalResults(mockFull, { resultsDir, localDir: resultsDir })).rejects.toThrow(NOT_PUBLISHABLE);
    await expect(
      writeEvalResults(mockFull, { resultsDir, localDir: join(DEFAULT_EVAL_RESULTS_DIR, ".") }),
    ).rejects.toThrow(InputError);
    expect(await exists(resultsDir)).toBe(false);
  });
});

describe("readPublishedResults", () => {
  it("returns [] for a missing directory", async () => {
    expect(await readPublishedResults(join(await tempDir(), "absent"))).toEqual([]);
  });

  it("reads every *.json sorted by stem and ignores other files", async () => {
    const dir = await tempDir();
    const later = published(await realRun({ at: "2026-12-21T09:00:00.000Z" }));
    await writeFile(join(dir, `${later.id}.json`), JSON.stringify(later), "utf8");
    await writeFile(join(dir, `${realFull.id}.json`), JSON.stringify(realFull), "utf8");
    await writeFile(join(dir, "notes.txt"), "not a result", "utf8");

    expect(await readPublishedResults(dir)).toEqual([realFull, later]);
  });

  it("rejects a simulated file, naming it", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, `${mockFull.id}.json`), JSON.stringify(mockFull), "utf8");

    const read = readPublishedResults(dir);
    await expect(read).rejects.toThrow(InputError);
    await expect(read).rejects.toThrow(`${mockFull.id}.json`);
    await expect(read).rejects.toThrow(NOT_PUBLISHABLE);
  });

  it("rejects a subset file, naming it", async () => {
    const dir = await tempDir();
    const subset = await realRun({ subset: 2 });
    await writeFile(join(dir, `${subset.id}.json`), JSON.stringify(subset), "utf8");

    const read = readPublishedResults(dir);
    await expect(read).rejects.toThrow(`${subset.id}.json`);
    await expect(read).rejects.toThrow(NOT_PUBLISHABLE);
  });

  it("rejects a file whose name is not its id", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "renamed.json"), JSON.stringify(realFull), "utf8");

    const read = readPublishedResults(dir);
    await expect(read).rejects.toThrow(InputError);
    await expect(read).rejects.toThrow(/renamed\.json: the file name must match the result id/);
  });

  it("rejects invalid JSON and a *.json entry that is not a regular file", async () => {
    const broken = await tempDir();
    await writeFile(join(broken, "2026-12-20-x.json"), "{", "utf8");
    await expect(readPublishedResults(broken)).rejects.toThrow(/2026-12-20-x\.json is not valid JSON/);

    const nested = await tempDir();
    await mkdir(join(nested, "folder.json"));
    await expect(readPublishedResults(nested)).rejects.toThrow(/folder\.json is not a regular file/);
  });

  it("rejects a path that is not a directory", async () => {
    const file = join(await tempDir(), "file");
    await writeFile(file, "", "utf8");
    await expect(readPublishedResults(file)).rejects.toThrow(/is not a directory/);
  });
});

describe("buildPublishedIndex", () => {
  it("is empty without results", () => {
    expect(buildPublishedIndex(suite, [])).toEqual({ v: 1, suite, results: [] });
  });

  it("keeps per config the newest complete run over a newer partial one, newest first", async () => {
    const completeOld = published(realFull); // anthropic, 2026-12-20, complete
    const partialNew = published(await realRun({ at: "2026-12-22T10:00:00.000Z", stopAfter: 2 }));
    const completeOlder = published(await realRun({ at: "2026-12-18T10:00:00.000Z" }));
    const otherOld = published(
      await realRun({ provider: "openai", model: "gpt-5", at: "2026-12-21T10:00:00.000Z", stopAfter: 2 }),
    );
    const otherNew = published(
      await realRun({ provider: "openai", model: "gpt-5", at: "2026-12-23T10:00:00.000Z", stopAfter: 3 }),
    );
    expect(partialNew).toMatchObject({ complete: false, stoppedReason: "aborted" });
    expect(otherNew).toMatchObject({ complete: false, stoppedReason: "aborted" });

    const index = buildPublishedIndex(suite, [completeOlder, otherOld, partialNew, completeOld, otherNew]);

    // openai has only partial runs: the newest one; anthropic: the newest complete one, not the newer partial run.
    expect(index.results.map((result) => result.id)).toEqual([otherNew.id, completeOld.id]);
    expect(index.results[1]).toEqual(completeOld);
    expect(PublishedEvalIndexSchema.parse(index)).toEqual(index);
  });

  it("serializes deterministically, whatever the order of the inputs", async () => {
    const other = published(await realRun({ model: "claude-sonnet-5-6", at: "2026-12-22T10:00:00.000Z" }));
    const a = serializePublishedIndex(buildPublishedIndex(suite, [published(realFull), other]));
    const b = serializePublishedIndex(buildPublishedIndex(suite, [other, published(realFull)]));
    expect(a).toBe(b);
    expect(a.endsWith("}\n")).toBe(true);
    expect(a).toContain('\n  "suite": {\n    "caseCount"');
  });

  it("refuses results the published schema rejects", () => {
    const simulated = mockFull as unknown as PublishedEvalResults;
    expect(() => buildPublishedIndex(suite, [simulated])).toThrow(InputError);
  });
});

describe("writePublishedIndex", () => {
  it("writes the serialized index to the given path", async () => {
    const path = join(await tempDir(), "published.json");
    const index = buildPublishedIndex(suite, [published(realFull)]);

    await writePublishedIndex(index, path);

    expect(await readFile(path, "utf8")).toBe(serializePublishedIndex(index));
    expect(PublishedEvalIndexSchema.parse(await readJson(path))).toEqual(index);
  });

  it("refuses an invalid index and writes nothing", async () => {
    const dir = await tempDir();
    const index = { v: 1, suite, results: [mockFull] } as unknown as Parameters<typeof writePublishedIndex>[0];

    await expect(writePublishedIndex(index, join(dir, "published.json"))).rejects.toThrow(InputError);
    expect(await readdir(dir)).toEqual([]);
  });
});
