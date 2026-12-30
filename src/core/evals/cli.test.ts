import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createProvider as createConfiguredProvider, type CreateProviderOptions } from "../llm";
import { createMockProvider } from "../llm/mock";
import type { ChatRequest, LLMProvider, ProviderId, TokenUsage } from "../llm/types";
import { loadEvalCases, type EvalCase, type LoadEvalCasesOptions } from "./cases";
import { SPECIALISTS } from "../agent/specialists";
import {
  DEFAULT_EVAL_MODE,
  describeEvalMode,
  EVAL_EXIT_CODES,
  EVAL_USAGE,
  INVALID_MODE_MESSAGE,
  LIVE_NEEDS_KEY_MESSAGE,
  readGitCommit,
  runEvalCommand,
  SIMULATED_NOTICE,
  type RunEvalCommandOptions,
} from "./cli";
import { DEFAULT_PUBLISHED_INDEX_PATH } from "./results-fs";
import {
  EVAL_COMMIT_PATTERN,
  EvalResultsSchema,
  PublishedEvalIndexSchema,
  PublishedEvalResultsSchema,
  type EvalResults,
} from "./schema";

// Every run here uses the Mock, either as itself (`simulated: true`) or behind a test-only wrapper that reports a
// real provider id and model with `simulated: false` set explicitly. Their numbers are synthetic. Every file is
// written to a temp dir (all paths are injected) and removed afterwards; no test uses the network or a real key.

// Every run loads the repository's suite: over 300 files, one after the other. On a busy machine each file waits for its
// turn, which takes a second or more per run. So all runs here share the first load; another suite is still read.
vi.mock("./cases", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cases")>();
  let suite: Promise<EvalCase[]> | undefined;
  return {
    ...actual,
    loadEvalCases: (options: LoadEvalCasesOptions = {}) =>
      options.demoRoot === undefined && options.casesRoot === undefined
        ? (suite ??= actual.loadEvalCases(options))
        : actual.loadEvalCases(options),
  };
});

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

/** A key-shaped value built at runtime (P2 rule: no credential-shaped literals in the repo). */
const FAKE_ANTHROPIC_KEY = ["sk", "ant", "test"].join("-") + "-" + "x".repeat(40);

let cases: EvalCase[];
let buggyId: string;
let cleanId: string;
/** `buggyId` and `cleanId` in suite order (cases are sorted by id). */
let firstId: string;
let secondId: string;
let committedIndex: string;

beforeAll(async () => {
  cases = await loadEvalCases();
  buggyId = (cases.find((evalCase) => evalCase.example.answerKey.bugs.length > 0) as EvalCase).id;
  cleanId = (cases.find((evalCase) => evalCase.example.answerKey.bugs.length === 0) as EvalCase).id;
  [firstId, secondId] = cases.map((evalCase) => evalCase.id).filter((id) => id === buggyId || id === cleanId);
  committedIndex = await readFile(DEFAULT_PUBLISHED_INDEX_PATH, "utf8");
});

afterAll(async () => {
  // No option combination used here may touch the repository's published index.
  expect(await readFile(DEFAULT_PUBLISHED_INDEX_PATH, "utf8")).toBe(committedIndex);
});

const tempDirs: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Harness {
  resultsDir: string;
  localDir: string;
  indexPath: string;
  stdout: string;
  stderr: string;
}

/** Temp results/local dirs (not created) and a temp index file holding a sentinel. */
async function harness(): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), "eval-cli-"));
  tempDirs.push(dir);
  const indexPath = join(dir, "published.generated.json");
  await writeFile(indexPath, "sentinel\n");
  return { resultsDir: join(dir, "results"), localDir: join(dir, "local"), indexPath, stdout: "", stderr: "" };
}

type RunOptions = Partial<Pick<RunEvalCommandOptions, "env" | "createProvider" | "gitCommit" | "signal">>;

async function run(h: Harness, argv: string[], options: RunOptions = {}): Promise<number> {
  return runEvalCommand({
    argv,
    env: options.env ?? {},
    stdout: { write: (text: string) => (h.stdout += text) },
    stderr: { write: (text: string) => (h.stderr += text) },
    paths: { resultsDir: h.resultsDir, localDir: h.localDir, indexPath: h.indexPath },
    createProvider: options.createProvider,
    gitCommit: options.gitCommit ?? (() => COMMIT),
    signal: options.signal,
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** The only file in `dir`, parsed and validated. */
async function onlyResults(dir: string): Promise<{ file: string; results: EvalResults }> {
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  const results = EvalResultsSchema.parse(JSON.parse(await readFile(join(dir, files[0]), "utf8")));
  expect(files[0]).toBe(`${results.id}.json`);
  return { file: files[0], results };
}

async function indexUntouched(h: Harness): Promise<void> {
  expect(await readFile(h.indexPath, "utf8")).toBe("sentinel\n");
}

function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

interface ScriptedProvider extends LLMProvider {
  /** Requests that reached the wrapped Mock. */
  readonly requests: ChatRequest[];
}

/**
 * Test-only: the Mock's behaviour under a real provider id and model, explicitly not simulated. `usage` replaces the
 * usage each response reports (synthetic numbers, to make the budget guard meter a cost).
 */
function scriptedProvider(
  options: { id?: ProviderId; model?: string; usage?: TokenUsage; onChat?: (calls: number) => void } = {},
): ScriptedProvider {
  const mock = createMockProvider();
  const model = options.model ?? "claude-opus-5-5";
  const requests: ChatRequest[] = [];
  return {
    id: options.id ?? "anthropic",
    model,
    simulated: false,
    requests,
    async chat(req, opts) {
      requests.push(req);
      options.onChat?.(requests.length);
      const response = await mock.chat(req, opts);
      return { ...response, model, usage: options.usage ?? response.usage };
    },
    stream: () => {
      throw new Error("not used by the agent");
    },
  };
}

/** A factory that serves `live` for `--live` and the real Mock otherwise, recording what it was asked for. */
function factory(live: LLMProvider): { create: (options: CreateProviderOptions) => LLMProvider; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    create: (options) => {
      asked.push(options.provider ?? "configured");
      return options.provider === "mock" ? createMockProvider() : live;
    },
  };
}

describe("runEvalCommand: arguments", () => {
  it("prints the usage for --help and exits 0 without running anything", async () => {
    const h = await harness();
    expect(await run(h, ["--help"])).toBe(EVAL_EXIT_CODES.complete);
    expect(h.stdout).toBe(`${EVAL_USAGE}\n`);
    expect(h.stdout).toContain("--live");
    expect(h.stdout).toContain("--case <id>");
    expect(h.stdout).toContain("--mode <mode>");
    expect(h.stdout).toContain("single-agent (default; one agent loop) or multi-agent (4 specialists in parallel");
    expect(h.stdout).toContain("EVAL_BUDGET_USD");
    expect(await exists(h.localDir)).toBe(false);
  });

  it.each([[["--fast"]], [["extra"]], [["--case"]], [["--live=yes"]]])(
    "exits 1 on a bad argument list %j",
    async (argv) => {
      const h = await harness();
      expect(await run(h, argv)).toBe(EVAL_EXIT_CODES.usage);
      expect(h.stderr).toContain("npm run eval -- --help");
      expect(h.stdout).toBe("");
      expect(await exists(h.localDir)).toBe(false);
      expect(await exists(h.resultsDir)).toBe(false);
    },
  );

  it("exits 1 on an unknown case id and lists the valid ids", async () => {
    const h = await harness();
    expect(await run(h, ["--case", buggyId, "--case", "no-such-case"])).toBe(EVAL_EXIT_CODES.usage);
    expect(h.stderr).toContain("Unknown case id: no-such-case.");
    for (const evalCase of cases) expect(h.stderr).toContain(evalCase.id);
    expect(h.stdout).toBe("");
    expect(await exists(h.localDir)).toBe(false);
  });

  it.each(["not-a-budget", "0", "-1", "1e3"])("exits 1 when EVAL_BUDGET_USD is %j, before anything runs", async (value) => {
    const h = await harness();
    const live = scriptedProvider();
    const { create } = factory(live);
    expect(await run(h, ["--live"], { env: { EVAL_BUDGET_USD: value }, createProvider: create })).toBe(1);
    expect(h.stderr).toContain("EVAL_BUDGET_USD must be a number of US dollars greater than 0");
    expect(h.stderr).not.toContain("not-a-budget");
    expect(live.requests).toHaveLength(0);
    expect(await exists(h.localDir)).toBe(false);
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);
  });

  it("exits 1 on an invalid configuration", async () => {
    const h = await harness();
    expect(await run(h, [], { env: { AI_PROVIDER: "anthropic" } })).toBe(EVAL_EXIT_CODES.usage);
    expect(h.stderr).toContain("ANTHROPIC_API_KEY is not set");
    expect(await exists(h.localDir)).toBe(false);
  });
});

describe("runEvalCommand: simulated (default)", () => {
  it("runs two cases on the Mock into localDir, labelled SIMULATED, and never touches results or the index", async () => {
    const h = await harness();
    const code = await run(h, ["--case", cleanId, "--case", buggyId, "--case", cleanId]);
    expect(h.stderr).toBe("");
    expect(code).toBe(EVAL_EXIT_CODES.complete);

    const { file, results } = await onlyResults(h.localDir);
    expect(results).toMatchObject({ simulated: true, subset: true, complete: false, stoppedReason: null });
    expect(results.commit).toBe(COMMIT);
    expect(results.config).toMatchObject({ provider: "mock", budgetUsd: 10, mode: "single-agent" });
    expect(file).toMatch(/^\d{4}-\d{2}-\d{2}-single-agent-mock-/);
    expect(results.totals.verification).toBeUndefined();
    // Duplicates are dropped and the cases keep their suite order.
    expect(results.cases.map((result) => result.id)).toEqual([firstId, secondId]);
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);

    // Header and footer carry the simulated notice; one line per case; the summary and the path.
    const lines = h.stdout.trimEnd().split("\n");
    expect(lines[0]).toBe(SIMULATED_NOTICE);
    expect(lines.at(-1)).toBe(SIMULATED_NOTICE);
    expect(occurrences(h.stdout, SIMULATED_NOTICE)).toBe(2);
    expect(h.stdout).toContain("Eval run SIMULATED: mock/");
    expect(h.stdout).toContain("\n  mode: single-agent (one agent loop)\n");
    expect(h.stdout).toMatch(/Summary \(SIMULATED, mock\/[^,]+, single-agent\)/);
    expect(h.stdout).not.toContain("verifier:");
    expect(h.stdout).not.toContain("LIVE");
    expect(h.stdout).toContain(`cases: 2 of ${cases.length} cases (1 clean), subset (--case): never published`);
    expect(h.stdout).toContain("budget: $10.00 (EVAL_BUDGET_USD)");
    expect(h.stdout).toContain("price: mock/*: $0 in, $0 out");
    for (const result of results.cases) {
      expect(h.stdout).toMatch(
        new RegExp(`\\n  ${result.id}: done  ${result.tp}/${result.fp}/${result.fn}  \\d+ findings?  \\$0\\.0000  `),
      );
    }
    expect(h.stdout).toMatch(/precision (\d\.\d{3}|n\/a) {2}recall (\d\.\d{3}|n\/a) {2}F1 (\d\.\d{3}|n\/a)/);
    expect(h.stdout).toContain("cost per review: $0.0000");
    expect(h.stdout).toMatch(/latency p50 \d+ ms, p95 \d+ ms/);
    expect(h.stdout).toContain("total spend: $0.000000 of $10.00 budget");
    expect(h.stdout).toContain(`results: ${join(h.localDir, file)}\n`);
    expect(h.stdout).not.toContain("stopped early");
  });

  it("runs the full suite on the Mock into localDir (complete) and never touches results or the index", async () => {
    const h = await harness();
    expect(await run(h, [], { gitCommit: () => null })).toBe(EVAL_EXIT_CODES.complete);
    const { results } = await onlyResults(h.localDir);
    expect(results).toMatchObject({ simulated: true, subset: false, complete: true, stoppedReason: null, commit: null });
    expect(results.cases).toHaveLength(cases.length);
    expect(PublishedEvalResultsSchema.safeParse(results).success).toBe(false);
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);
    expect(h.stdout).toContain(`cases: ${cases.length} cases (12 clean), full suite`);
    expect(occurrences(h.stdout, SIMULATED_NOTICE)).toBe(2);
  });

  it("refuses a provider that is not simulated without --live (fail closed)", async () => {
    const h = await harness();
    const live = scriptedProvider();
    const code = await run(h, ["--case", buggyId], { createProvider: () => live });
    expect(code).toBe(EVAL_EXIT_CODES.usage);
    expect(h.stderr).toContain("Without --live the eval must run on the Mock provider.");
    expect(live.requests).toHaveLength(0);
    expect(await exists(h.localDir)).toBe(false);
    expect(await exists(h.resultsDir)).toBe(false);
  });

  it("exits 2 with partial results when aborted, and writes them to localDir", async () => {
    const h = await harness();
    const controller = new AbortController();
    const mock = createMockProvider();
    let calls = 0;
    const aborting: LLMProvider = {
      id: mock.id,
      model: mock.model,
      simulated: true,
      chat: (req, opts) => {
        calls += 1;
        if (calls === 3) controller.abort();
        return mock.chat(req, opts);
      },
      stream: (req, opts) => mock.stream(req, opts),
    };
    const code = await run(h, [], { createProvider: () => aborting, signal: controller.signal });
    expect(code).toBe(EVAL_EXIT_CODES.stopped);
    const { results } = await onlyResults(h.localDir);
    expect(results).toMatchObject({ simulated: true, subset: false, complete: false, stoppedReason: "aborted" });
    expect(results.cases.filter((result) => result.status === "skipped").length).toBeGreaterThan(0);
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);
    expect(h.stdout).toContain(": skipped (aborted)");
    expect(h.stdout).toMatch(/stopped early \(aborted\): \d+ cases? skipped; the results are partial/);
    expect(h.stdout).toContain("(partial)");
    expect(h.stdout.trimEnd().split("\n").at(-1)).toBe(SIMULATED_NOTICE);
  });

  it("prints the numbers but exits 1 when the results cannot be written", async () => {
    const h = await harness();
    // The writer refuses a localDir that is the results dir (simulated output must never land there).
    h.localDir = h.resultsDir;
    expect(await run(h, ["--case", buggyId])).toBe(EVAL_EXIT_CODES.usage);
    expect(h.stdout).toContain("precision ");
    expect(h.stdout).toContain("total spend: $0.000000");
    expect(h.stderr).toContain("The results were not written:");
    expect(h.stdout).not.toContain("results: ");
    expect(await exists(h.resultsDir)).toBe(false);
    expect(h.stdout.trimEnd().split("\n").at(-1)).toBe(SIMULATED_NOTICE);
  });

  it.each<[string, NonNullable<RunOptions["gitCommit"]>, string | null]>([
    ["one with other case and spaces", () => ` ${COMMIT.toUpperCase()}\n`, COMMIT],
    ["text that is none", () => "not a commit", null],
    ["a rejection", () => Promise.reject(new Error("no git")), null],
    [
      "an error",
      () => {
        throw new Error("no git");
      },
      null,
    ],
  ])("records only a valid commit id: %s", async (_case, gitCommit, expected) => {
    const h = await harness();
    expect(await run(h, ["--case", cleanId], { gitCommit })).toBe(0);
    expect((await onlyResults(h.localDir)).results.commit).toBe(expected);
  });

  it("reads the commit with git rev-parse HEAD, or null", async () => {
    const commit = await readGitCommit();
    if (commit !== null) expect(commit).toMatch(EVAL_COMMIT_PATTERN);
  });
});

describe("runEvalCommand: --live", () => {
  it("exits 1 without a key (the configured provider is the Mock) and writes nothing", async () => {
    const h = await harness();
    expect(await run(h, ["--live"])).toBe(EVAL_EXIT_CODES.usage);
    expect(h.stderr).toContain(LIVE_NEEDS_KEY_MESSAGE);
    expect(h.stdout).toBe("");
    expect(await exists(h.localDir)).toBe(false);
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);
  });

  it("exits 1 for a model without a price row, before any request", async () => {
    const h = await harness();
    const fetchSpy = vi.fn(() => Promise.reject(new Error("no network in tests")));
    vi.stubGlobal("fetch", fetchSpy);
    const created: LLMProvider[] = [];
    const code = await run(h, ["--live"], {
      env: { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY, ANTHROPIC_MODEL: "unpriced-x" },
      createProvider: (options) => {
        const provider = createConfiguredProvider(options);
        created.push(provider);
        return provider;
      },
    });
    expect(code).toBe(EVAL_EXIT_CODES.usage);
    expect(created.map((provider) => `${provider.id}/${provider.model}`)).toEqual(["anthropic/unpriced-x"]);
    expect(h.stderr).toContain("no price for anthropic/unpriced-x in src/core/llm/pricing.ts");
    expect(h.stderr).not.toContain(FAKE_ANTHROPIC_KEY);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.stdout).toBe("");
    expect(await exists(h.localDir)).toBe(false);
    expect(await exists(h.resultsDir)).toBe(false);
  });

  it("writes a full live run to resultsDir and rebuilds the index with it", async () => {
    const h = await harness();
    const live = scriptedProvider();
    const { create, asked } = factory(live);
    const env = { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY, EVAL_BUDGET_USD: "25" };
    const code = await run(h, ["--live"], { env, createProvider: create });
    expect(h.stderr).toBe("");
    expect(code).toBe(EVAL_EXIT_CODES.complete);
    expect(asked).toEqual(["configured"]);
    expect(live.requests.length).toBeGreaterThanOrEqual(cases.length);

    const { file, results } = await onlyResults(h.resultsDir);
    expect(PublishedEvalResultsSchema.parse(results)).toEqual(results);
    expect(results).toMatchObject({ simulated: false, subset: false, complete: true, stoppedReason: null });
    expect(results.config).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", budgetUsd: 25 });
    expect(results.price).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5" });
    expect(results.commit).toBe(COMMIT);
    expect(results.cases).toHaveLength(cases.length);
    expect(results.totals.costUsd).toBeGreaterThan(0);
    expect(await exists(h.localDir)).toBe(false);

    const index = PublishedEvalIndexSchema.parse(JSON.parse(await readFile(h.indexPath, "utf8")));
    expect(index.results.map((result) => result.id)).toEqual([results.id]);
    expect(index.results[0]).toEqual(results);
    expect(index.suite).toEqual(results.suite);

    expect(h.stdout).toContain("Eval run LIVE: anthropic/claude-opus-5-5 (real tokens are spent)");
    expect(h.stdout).not.toContain("SIMULATED");
    expect(h.stdout).toContain("budget: $25.00 (EVAL_BUDGET_USD)");
    expect(h.stdout).toContain("price: anthropic/claude-opus-5-5: $4 in, $20 out");
    expect(h.stdout).toContain(`results: ${join(h.resultsDir, file)}\n`);
    expect(h.stdout).toContain("published index rebuilt: 1 result");
    expect(JSON.stringify(results)).not.toContain(FAKE_ANTHROPIC_KEY);
  });

  it("writes a live --case run to localDir and leaves results and the index alone", async () => {
    const h = await harness();
    const live = scriptedProvider();
    const { create } = factory(live);
    const code = await run(h, ["--live", "--case", buggyId], { createProvider: create });
    expect(code).toBe(EVAL_EXIT_CODES.complete);
    const { results } = await onlyResults(h.localDir);
    expect(results).toMatchObject({ simulated: false, subset: true, complete: false, stoppedReason: null });
    expect(results.cases.map((result) => result.id)).toEqual([buggyId]);
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);
    expect(h.stdout).toContain(`cases: 1 of ${cases.length} cases (0 clean), subset (--case): never published`);
  });

  it("exits 2 with a partial file when the budget stops the run", async () => {
    // Every response is metered at $0.50 (25,000 output tokens at $20 per million). A calibration run of the first
    // case counts its calls (k); with a budget of k x $0.50 + $0.05 every call of that case fits (a call's worst case
    // is under $0.55) and the second case's first call does not (its worst case is over $0.05).
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 25_000 };
    const calibration = scriptedProvider({ usage });
    const h1 = await harness();
    const calibrated = await run(h1, ["--live", "--case", firstId], {
      env: { EVAL_BUDGET_USD: "1000" },
      createProvider: factory(calibration).create,
    });
    expect(calibrated).toBe(EVAL_EXIT_CODES.complete);
    const k = calibration.requests.length;
    expect((await onlyResults(h1.localDir)).results.totals.costUsd).toBeCloseTo(k * 0.5, 6);

    const h = await harness();
    const live = scriptedProvider({ usage });
    const budget = (k * 0.5 + 0.05).toFixed(2);
    const code = await run(h, ["--live", "--case", firstId, "--case", secondId], {
      env: { EVAL_BUDGET_USD: budget },
      createProvider: factory(live).create,
    });
    expect(code).toBe(EVAL_EXIT_CODES.stopped);
    expect(live.requests).toHaveLength(k);

    const { results } = await onlyResults(h.localDir);
    expect(results).toMatchObject({ simulated: false, subset: true, complete: false, stoppedReason: "budget" });
    const byId = new Map(results.cases.map((result) => [result.id, result]));
    expect(byId.get(firstId)).toMatchObject({ status: "done" });
    expect(byId.get(secondId)).toMatchObject({ status: "skipped", skipReason: "budget", costUsd: 0 });
    expect(results.totals.costUsd).toBeCloseTo(k * 0.5, 6);
    expect(results.totals.costUsd).toBeLessThanOrEqual(Number(budget));
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);

    expect(h.stdout).toContain(`${secondId}: skipped (budget)`);
    expect(h.stdout).toContain(`total spend: $${(k * 0.5).toFixed(6)} of $${budget} budget`);
    expect(h.stdout).toContain("stopped early (budget): 1 case skipped; the results are partial");
  });

  it("keeps a written live run but exits 1 when the index cannot be rebuilt", async () => {
    const h = await harness();
    await mkdir(h.resultsDir, { recursive: true });
    await writeFile(join(h.resultsDir, "broken.json"), "{");
    const live = scriptedProvider();
    const code = await run(h, ["--live"], { env: { EVAL_BUDGET_USD: "25" }, createProvider: factory(live).create });
    expect(code).toBe(EVAL_EXIT_CODES.usage);
    expect((await readdir(h.resultsDir)).filter((name) => name !== "broken.json")).toHaveLength(1);
    expect(h.stdout).toContain(`results: ${h.resultsDir}`);
    expect(h.stderr).toContain("The published index was not rebuilt:");
    expect(h.stderr).toContain("npm run eval:index");
    await indexUntouched(h);
  });
});

describe("runEvalCommand: --mode", () => {
  it("defaults to single-agent and describes both modes from the roster", () => {
    expect(DEFAULT_EVAL_MODE).toBe("single-agent");
    expect(describeEvalMode("single-agent")).toBe("one agent loop");
    expect(SPECIALISTS).toHaveLength(4);
    expect(describeEvalMode("multi-agent")).toBe(
      "4 specialists in parallel: Security, Correctness, Performance, Maintainability; merge; then a verifier per " +
        "finding; sandbox off",
    );
  });

  it.each([
    [["--mode", "bogus"]],
    [["--mode=bogus"]],
    [["--mode", ""]],
    [["--mode", "Multi-Agent"]],
    [["--mode", "single-agent", "--mode", "multi-agent"]],
    [["--mode", "multi-agent", "--mode", "multi-agent"]],
    [["--live", "--mode", "bogus"]],
    [["--mode", "bogus", "--case", "no-such-case"]],
  ])("exits 1 on %j before any provider, model call or write, without echoing the value", async (argv) => {
    const h = await harness();
    const live = scriptedProvider();
    const { create, asked } = factory(live);
    const env = { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY, EVAL_BUDGET_USD: "not-a-budget" };
    expect(await run(h, argv, { env, createProvider: create })).toBe(EVAL_EXIT_CODES.usage);
    // The mode is checked first: before the budget, the config, the provider and the case ids.
    expect(h.stderr).toBe(`${INVALID_MODE_MESSAGE}\nRun npm run eval -- --help for usage.\n`);
    expect(h.stderr).not.toMatch(/bogus|Multi-Agent/);
    expect(h.stdout).toBe("");
    expect(asked).toEqual([]);
    expect(live.requests).toHaveLength(0);
    expect(await exists(h.localDir)).toBe(false);
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);
  });

  it("exits 1 when --mode has no value", async () => {
    const h = await harness();
    const { create, asked } = factory(scriptedProvider());
    expect(await run(h, ["--mode"], { createProvider: create })).toBe(EVAL_EXIT_CODES.usage);
    expect(h.stderr).toContain("npm run eval -- --help");
    expect(asked).toEqual([]);
    expect(await exists(h.localDir)).toBe(false);
  });

  it("runs --mode multi-agent on the Mock into localDir with the mode in the header, file name and results", async () => {
    const h = await harness();
    const code = await run(h, ["--mode", "multi-agent", "--case", buggyId, "--case", cleanId]);
    expect(h.stderr).toBe("");
    expect(code).toBe(EVAL_EXIT_CODES.complete);

    const { file, results } = await onlyResults(h.localDir);
    expect(results).toMatchObject({ simulated: true, subset: true, complete: false, stoppedReason: null });
    expect(results.config).toMatchObject({ mode: "multi-agent", provider: "mock" });
    expect(results.config.id).toMatch(/^multi-agent-mock-/);
    expect(file).toBe(`${results.id}.json`);
    expect(file).toMatch(/^\d{4}-\d{2}-\d{2}-multi-agent-mock-/);
    expect(results.cases.map((result) => result.id)).toEqual([firstId, secondId]);
    for (const result of results.cases) {
      expect(result).toMatchObject({ status: "done", costUsd: 0 });
      expect(result.verification).toBeDefined();
    }
    const verification = results.totals.verification;
    expect(verification).toBeDefined();
    expect(await exists(h.resultsDir)).toBe(false);
    await indexUntouched(h);

    const lines = h.stdout.trimEnd().split("\n");
    expect(lines[0]).toBe(SIMULATED_NOTICE);
    expect(lines.at(-1)).toBe(SIMULATED_NOTICE);
    expect(h.stdout).toContain(`\n  mode: multi-agent (${describeEvalMode("multi-agent")})\n`);
    expect(h.stdout).toMatch(/Summary \(SIMULATED, mock\/[^,]+, multi-agent\)/);
    expect(h.stdout).toMatch(
      /\n {2}verifier: \d+ findings? reported, \d+ merged as duplicates, \d+ dropped by the verifier; before the verifier: precision (\d\.\d{3}|n\/a) {2}recall (\d\.\d{3}|n\/a) {2}F1 (\d\.\d{3}|n\/a)\n/,
    );
    expect(h.stdout).toContain(
      `verifier: ${verification!.reported} finding${verification!.reported === 1 ? "" : "s"} reported, ` +
        `${verification!.merged} merged as duplicates, ${verification!.dropped} dropped by the verifier`,
    );
  });

  it("keeps the live guards in multi-agent mode", async () => {
    // No key: --live resolves to the Mock and is refused.
    const noKey = await harness();
    expect(await run(noKey, ["--live", "--mode", "multi-agent"])).toBe(EVAL_EXIT_CODES.usage);
    expect(noKey.stderr).toContain(LIVE_NEEDS_KEY_MESSAGE);
    expect(await exists(noKey.localDir)).toBe(false);

    // Fail closed: a provider that spends money without --live.
    const closed = await harness();
    const live = scriptedProvider();
    expect(await run(closed, ["--mode", "multi-agent"], { createProvider: () => live })).toBe(EVAL_EXIT_CODES.usage);
    expect(closed.stderr).toContain("Without --live the eval must run on the Mock provider.");
    expect(live.requests).toHaveLength(0);

    // No price row.
    const unpriced = await harness();
    const other = scriptedProvider({ model: "unpriced-x" });
    const code = await run(unpriced, ["--live", "--mode", "multi-agent"], {
      env: { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY },
      createProvider: factory(other).create,
    });
    expect(code).toBe(EVAL_EXIT_CODES.usage);
    expect(unpriced.stderr).toContain("no price for anthropic/unpriced-x in src/core/llm/pricing.ts");
    expect(other.requests).toHaveLength(0);
    for (const h of [closed, unpriced]) {
      expect(await exists(h.localDir)).toBe(false);
      expect(await exists(h.resultsDir)).toBe(false);
      await indexUntouched(h);
    }
  });

  it("exits 2 when the budget refuses the first multi-agent call (partial results, no request)", async () => {
    // Any call's worst case (its maximum output tokens alone) is far above $0.01.
    const h = await harness();
    const live = scriptedProvider();
    const code = await run(h, ["--live", "--mode", "multi-agent"], {
      env: { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY, EVAL_BUDGET_USD: "0.01" },
      createProvider: factory(live).create,
    });
    expect(code).toBe(EVAL_EXIT_CODES.stopped);
    expect(live.requests).toHaveLength(0);
    const { results } = await onlyResults(h.resultsDir);
    expect(results).toMatchObject({ simulated: false, complete: false, stoppedReason: "budget" });
    expect(results.config.mode).toBe("multi-agent");
    expect(results.cases.every((result) => result.status === "skipped" && result.skipReason === "budget")).toBe(true);
    expect(results.totals.costUsd).toBe(0);
    expect(h.stdout).toContain("stopped early (budget)");
  });

  it("publishes one result per mode of a model: a single-agent and a multi-agent live run side by side", async () => {
    const h = await harness();
    const env = { ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY, EVAL_BUDGET_USD: "500" };
    const single = scriptedProvider();
    expect(await run(h, ["--live"], { env, createProvider: factory(single).create })).toBe(EVAL_EXIT_CODES.complete);
    const multi = scriptedProvider();
    h.stdout = "";
    const code = await run(h, ["--live", "--mode", "multi-agent"], { env, createProvider: factory(multi).create });
    expect(h.stderr).toBe("");
    expect(code).toBe(EVAL_EXIT_CODES.complete);
    expect(multi.requests.length).toBeGreaterThan(single.requests.length);

    const files = (await readdir(h.resultsDir)).sort();
    expect(files).toHaveLength(2);
    expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}-multi-agent-anthropic-claude-opus-5-5\.json$/);
    expect(files[1]).toMatch(/^\d{4}-\d{2}-\d{2}-single-agent-anthropic-claude-opus-5-5\.json$/);

    const index = PublishedEvalIndexSchema.parse(JSON.parse(await readFile(h.indexPath, "utf8")));
    expect(index.results.map((result) => result.config.id).sort()).toEqual([
      "multi-agent-anthropic-claude-opus-5-5",
      "single-agent-anthropic-claude-opus-5-5",
    ]);
    const published = index.results.find((result) => result.config.mode === "multi-agent")!;
    expect(published.totals.verification).toBeDefined();
    expect(published.totals.costUsd).toBeGreaterThan(0);
    expect(index.results.find((result) => result.config.mode === "single-agent")!.totals.verification).toBeUndefined();

    expect(h.stdout).toContain("Eval run LIVE: anthropic/claude-opus-5-5 (real tokens are spent)");
    expect(h.stdout).toContain(`\n  mode: multi-agent (${describeEvalMode("multi-agent")})\n`);
    expect(h.stdout).toContain("published index rebuilt: 2 results");
    expect(h.stdout).not.toContain("SIMULATED");
    expect(h.stdout).not.toContain(FAKE_ANTHROPIC_KEY);
  });
});
