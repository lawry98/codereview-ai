import { beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_AGENT_LIMITS } from "../agent/types";
import { DEMO_HEAD_REF } from "../demo/source";
import { ConfigError, InputError, ProviderError } from "../errors";
import { createMockProvider, MOCK_MODEL, mockToolCallResponse, type MockScriptEntry } from "../llm/mock";
import { costUsd, getModelPrice, type ModelPrice } from "../llm/pricing";
import type { ChatRequest, ChatResponse, ToolCall } from "../llm/types";
import type { Finding } from "../review/schema";
import { BudgetExceededError } from "./budget";
import { loadEvalCases, summarizeSuite, type EvalCase } from "./cases";
import { LINE_TOLERANCE, MATCHING_RULE_VERSION } from "./rules";
import { evalRunId, runEvalCase, runEvalSuite, type RunEvalSuiteOptions } from "./run";
import {
  EvalResultsSchema,
  evalConfigId,
  evalResultsId,
  type EvalResults,
  type SuiteSummary,
} from "./schema";

const FIXED_NOW = new Date("2026-12-23T10:00:00.000Z");

function mockPrice(): ModelPrice {
  const price = getModelPrice("mock", MOCK_MODEL);
  if (!price) throw new Error("no mock price");
  return { ...price };
}

/**
 * Output tokens only, at $100 per million: the guard's worst case per call is then the constant
 * `maxOutputTokensPerTurn` x rate, and spend grows with every response, so the refused call can be chosen exactly.
 */
const OUTPUT_ONLY_PRICE: ModelPrice = {
  provider: "mock",
  model: "*",
  inputPerMTok: 0,
  outputPerMTok: 100,
  cacheReadPerMTok: 0,
  cacheWritePerMTok: 0,
  asOf: "2026-12-10",
  source: "test price",
};

let callCounter = 0;
function call(name: string, input: unknown = {}): ToolCall {
  callCounter += 1;
  return { id: `call_${callCounter}`, name, input };
}
const finish = (summary = "Reviewed the change.", overallScore = 7) => call("finish", { summary, overallScore });
const tools = (...calls: ToolCall[]): ChatResponse => mockToolCallResponse(calls);

function finding(overrides: Partial<Finding>): Finding {
  return {
    category: "bug",
    severity: "warning",
    file: "src/app.js",
    line: 1,
    endLine: null,
    issue: "Something looks wrong here.",
    suggestion: "Change it.",
    fixedCode: null,
    ...overrides,
  };
}

/** Results without the fields that differ between identical runs: timestamps, the date-based id and latency. */
function comparable(results: EvalResults): unknown {
  return {
    ...results,
    id: "",
    createdAt: "",
    finishedAt: "",
    totals: { ...results.totals, latencyMs: null },
    cases: results.cases.map((result) => ({ ...result, latencyMs: null })),
  };
}

/** `text` and its JSON-escaped form (requests are checked as JSON, where quotes and backslashes are escaped). */
function forms(text: string): string[] {
  const escaped = JSON.stringify(text).slice(1, -1);
  return escaped === text ? [text] : [text, escaped];
}

let allCases: EvalCase[];
let suite: SuiteSummary;

function caseById(id: string): EvalCase {
  const found = allCases.find((evalCase) => evalCase.id === id);
  if (!found) throw new Error(`case ${id} not loaded`);
  return found;
}

beforeAll(async () => {
  allCases = await loadEvalCases();
  suite = summarizeSuite(allCases);
});

function suiteOptions(overrides: Partial<RunEvalSuiteOptions> & Pick<RunEvalSuiteOptions, "provider">) {
  return {
    cases: allCases,
    suite,
    price: mockPrice(),
    budgetUsd: 10,
    now: () => FIXED_NOW,
    ...overrides,
  } satisfies RunEvalSuiteOptions;
}

describe("runEvalSuite on the whole suite with the Mock", () => {
  let first: EvalResults;
  let second: EvalResults;
  let progress: [string, number, number][];
  let firstMock: ReturnType<typeof createMockProvider>;
  /** Index into `firstMock.requests` where each case's requests start (and the end, last). */
  let boundaries: number[];

  beforeAll(async () => {
    progress = [];
    firstMock = createMockProvider();
    boundaries = [0];
    first = await runEvalSuite(
      suiteOptions({
        provider: firstMock,
        onCase: (result, index, total) => {
          progress.push([result.id, index, total]);
          boundaries.push(firstMock.requests.length);
        },
      }),
    );
    second = await runEvalSuite(suiteOptions({ provider: createMockProvider() }));
  });

  it("gives one validated, simulated, zero-cost result per case, in order", () => {
    expect(allCases.length).toBeGreaterThan(0);
    expect(EvalResultsSchema.safeParse(first).success).toBe(true);
    expect(first.cases.map((result) => result.id)).toEqual(allCases.map((evalCase) => evalCase.id));
    expect(first.cases.map((result) => result.origin)).toEqual(allCases.map((evalCase) => evalCase.origin));
    expect(first.simulated).toBe(true);
    expect(first.subset).toBe(false);
    expect(first.complete).toBe(true);
    expect(first.stoppedReason).toBeNull();
    expect(first.totals.costUsd).toBe(0);
    expect(first.totals.casesRun).toBe(allCases.length);
    expect(first.totals.casesSkipped).toBe(0);
    for (const result of first.cases) {
      expect(result.status, result.id).toBe("done");
      expect(result.costUsd, result.id).toBe(0);
      expect(result.model, result.id).toBe(MOCK_MODEL);
      expect(result.stopReason, result.id).toBe("finished");
    }
    expect(progress).toEqual(allCases.map((evalCase, index) => [evalCase.id, index, allCases.length]));
  });

  it("records the config, price, suite, matching rule and ids", () => {
    const configId = evalConfigId("single-agent", "mock", MOCK_MODEL);
    expect(first.config).toEqual({
      id: configId,
      mode: "single-agent",
      provider: "mock",
      model: MOCK_MODEL,
      limits: { ...DEFAULT_AGENT_LIMITS },
      budgetUsd: 10,
    });
    expect(first.price).toEqual(mockPrice());
    expect(first.suite).toEqual(suite);
    expect(first.matching).toEqual({ version: MATCHING_RULE_VERSION, lineTolerance: LINE_TOLERANCE });
    expect(first.createdAt).toBe(FIXED_NOW.toISOString());
    expect(first.finishedAt).toBe(FIXED_NOW.toISOString());
    expect(first.id).toBe(evalResultsId(FIXED_NOW, configId));
    expect(first.commit).toBeNull();
  });

  it("lists planted bugs without explanations or evidence and keeps findings as EvalFindings", () => {
    for (const [index, result] of first.cases.entries()) {
      const { answerKey } = allCases[index]!.example;
      expect(result.expected).toEqual(
        answerKey.bugs.map(({ id, file, startLine, endLine, category, severity, title }) => ({
          id,
          file,
          startLine,
          endLine,
          category,
          severity,
          title,
        })),
      );
      expect(result.clean).toBe(answerKey.bugs.length === 0);
      expect(JSON.stringify(result)).not.toContain('"explanation"');
      expect(JSON.stringify(result)).not.toContain('"evidence"');
    }
  });

  it("is deterministic apart from timestamps and latency", () => {
    expect(comparable(second)).toEqual(comparable(first));
  });

  // Bias guard (DECISIONS P3-plan-10): nothing that labels a case may reach a model. Loops over every loaded case,
  // so new case batches are covered automatically.
  it("never sends a case id, gallery title, summary, bug title or explanation, zone reason or eval path", () => {
    expect(boundaries).toHaveLength(allCases.length + 1);
    // The guard must cover neutral-zone reasons too (js-jwt-decode has one).
    expect(allCases.some(({ example }) => (example.answerKey.neutral ?? []).length > 0)).toBe(true);
    for (const [index, { id, example }] of allCases.entries()) {
      const requests = firstMock.requests.slice(boundaries[index], boundaries[index + 1]);
      expect(requests.length, id).toBeGreaterThan(0);
      expect(
        requests[0]!.tools?.some((tool) => tool.name === "get_pr_diff"),
        `${id}: first request offers get_pr_diff`,
      ).toBe(true);
      assertNoLabels(id, example, requests);
    }
  });

  it("never sends them either when the model lists and reads every file of every case", async () => {
    // A scripted Mock that explores exhaustively: diff, listing and every file of the head tree, then finish.
    const script: MockScriptEntry[] = allCases.flatMap(({ example }) => [
      tools(
        call("get_pr_diff"),
        call("list_files", { path: null }),
        ...Object.keys(example.files).map((path) => call("read_file", { path, startLine: null, endLine: null })),
      ),
      tools(finish()),
    ]);
    const mock = createMockProvider({ script });
    const starts: number[] = [0];
    const results = await runEvalSuite(
      suiteOptions({ provider: mock, onCase: () => starts.push(mock.requests.length) }),
    );

    expect(results.cases.every((result) => result.status === "done" && result.stopReason === "finished")).toBe(true);
    for (const [index, { id, example }] of allCases.entries()) {
      const requests = mock.requests.slice(starts[index], starts[index + 1]);
      expect(requests, id).toHaveLength(2);
      // The second request holds every tool result: the diff, the listing and every file's content.
      const second = JSON.stringify(requests[1]);
      for (const path of Object.keys(example.files)) expect(second.includes(path), `${id}: ${path} read`).toBe(true);
      assertNoLabels(id, example, requests);
    }
  });
});

function assertNoLabels(id: string, example: EvalCase["example"], requests: readonly ChatRequest[]): void {
  const labels: [what: string, text: string][] = [
    ["case id", id],
    // `title` and `summary` are gallery-only (demo/README.md); the model sees the PR title instead.
    ["gallery title", example.title],
    ["summary", example.summary],
    ["eval cases path", "evals/cases"],
    ["answer key file", "answer-key"],
    ["demo ref", DEMO_HEAD_REF],
    ...example.answerKey.bugs.flatMap((bug): [string, string][] => [
      [`${bug.id} title`, bug.title],
      [`${bug.id} explanation`, bug.explanation],
    ]),
    ...(example.answerKey.neutral ?? []).map((zone): [string, string] => [`${zone.id} reason`, zone.reason]),
  ];
  for (const [n, request] of requests.entries()) {
    const json = JSON.stringify(request);
    for (const [what, text] of labels) {
      for (const form of forms(text)) {
        expect(json.includes(form), `${id}: ${what} in request ${n + 1}`).toBe(false);
      }
    }
  }
}

describe("runEvalSuite scoring", () => {
  it("scores scripted findings exactly: true positive, neutral, false positives and a miss", async () => {
    const jwt = caseById("js-jwt-decode");
    const auth = "src/middleware/auth.js";
    const mock = createMockProvider({
      script: [
        tools(
          call("report_finding", finding({ file: auth, line: 25, category: "security", severity: "critical" })),
          call("report_finding", finding({ file: auth, line: 6, category: "security", issue: "Zone finding." })),
          call("report_finding", finding({ file: "src/app.js", line: 1, issue: "Unrelated." })),
          call("report_finding", finding({ file: auth, line: 24, category: "security", issue: "Same bug again." })),
          finish(),
        ),
      ],
    });
    const results = await runEvalSuite(suiteOptions({ provider: mock, cases: [jwt], subset: true }));

    expect(results.subset).toBe(true);
    expect(results.complete).toBe(false);
    expect(results.stoppedReason).toBeNull();
    const [result] = results.cases;
    expect(result).toMatchObject({
      id: "js-jwt-decode",
      origin: "demo",
      status: "done",
      stopReason: "finished",
      steps: 1,
      matches: [{ bugId: "b1", findingId: "f1" }],
      neutral: ["f2"],
      falsePositives: ["f3", "f4"],
      missed: ["b2"],
      tp: 1,
      fp: 2,
      fn: 1,
    });
    expect(result!.findings.map((f) => [f.id, f.file, f.line, f.category])).toEqual([
      ["f1", auth, 25, "security"],
      ["f2", auth, 6, "security"],
      ["f3", "src/app.js", 1, "bug"],
      ["f4", auth, 24, "security"],
    ]);
    expect(results.totals).toMatchObject({ tp: 1, fp: 2, fn: 1, neutral: 1, precision: 0.3333, recall: 0.5 });
    expect(results.totals.f1).toBe(0.4);
  });

  it("reports a provider error as an error case whose bugs are missed, and continues", async () => {
    const [a, b, c] = [caseById("go-path-traversal"), caseById("js-jwt-decode"), caseById("ts-sql-injection")];
    const mock = createMockProvider({
      script: [
        tools(finish()),
        () => {
          throw new ProviderError("overloaded");
        },
        tools(finish()),
      ],
    });
    const results = await runEvalSuite(suiteOptions({ provider: mock, cases: [a!, b!, c!], subset: true }));

    expect(results.cases.map((result) => result.status)).toEqual(["done", "error", "done"]);
    const failed = results.cases[1]!;
    expect(failed).toMatchObject({
      status: "error",
      errorCode: "provider_overloaded",
      stopReason: null,
      steps: null,
      latencyMs: null,
      usage: null,
      model: null,
      findings: [],
      matches: [],
      tp: 0,
      fp: 0,
    });
    expect(failed.missed).toEqual(b!.example.answerKey.bugs.map((bug) => bug.id));
    expect(failed.fn).toBe(b!.example.answerKey.bugs.length);
    expect(results.totals.errors).toBe(1);
    expect(results.totals.casesRun).toBe(3);
    const bugCount = [a, b, c].reduce((n, evalCase) => n + evalCase!.example.answerKey.bugs.length, 0);
    expect(results.totals.fn).toBe(bugCount);
    expect(results.stoppedReason).toBeNull();
  });

  it("charges an errored case its partial spend", async () => {
    const mock = createMockProvider({
      script: [
        tools(call("get_pr_diff")),
        () => {
          throw new ProviderError("overloaded");
        },
      ],
    });
    const results = await runEvalSuite(
      suiteOptions({
        provider: mock,
        cases: [caseById("ts-sql-injection")],
        subset: true,
        price: OUTPUT_ONLY_PRICE,
        budgetUsd: 100,
      }),
    );
    const [failed] = results.cases;
    expect(failed).toMatchObject({ status: "error", errorCode: "provider_overloaded", usage: null });
    expect(failed!.costUsd).toBeGreaterThan(0);
    expect(results.totals.costUsd).toBe(failed!.costUsd);
    expect(results.totals.costPerReviewUsd).toBe(failed!.costUsd);
  });

  it("reports an unexpected failure as internal_error", async () => {
    const mock = createMockProvider({ script: [] }); // exhausted on the first call: a plain Error
    const results = await runEvalSuite(
      suiteOptions({ provider: mock, cases: [caseById("ts-sql-injection")], subset: true }),
    );
    expect(results.cases[0]).toMatchObject({ status: "error", errorCode: "internal_error" });
  });

  it("records the resolved limits and the commit", async () => {
    const results = await runEvalSuite(
      suiteOptions({
        provider: createMockProvider(),
        cases: [caseById("ts-sql-injection")],
        subset: true,
        limits: { maxSteps: 3, maxToolCalls: 10_000 },
        commit: "abc1234",
      }),
    );
    expect(results.config.limits).toEqual({ ...DEFAULT_AGENT_LIMITS, maxSteps: 3, maxToolCalls: 120 });
    expect(results.commit).toBe("abc1234");
    expect(results.cases[0]!.steps).toBeLessThanOrEqual(3);
  });
});

describe("runEvalSuite budget guard", () => {
  it("skips the case in progress and every later one once the guard refuses a call", async () => {
    // 1. Measure: the same run with an unreachable cap gives every call's metered cost and the case boundaries.
    const measured = createMockProvider();
    const calls: { usage: ChatResponse["usage"] }[] = [];
    const meteredMock: typeof measured = {
      ...measured,
      async chat(req, opts) {
        const response = await measured.chat(req, opts);
        calls.push({ usage: response.usage });
        return response;
      },
    };
    const starts: number[] = [0];
    await runEvalSuite(
      suiteOptions({
        provider: meteredMock,
        price: OUTPUT_ONLY_PRICE,
        budgetUsd: 1_000_000,
        onCase: () => starts.push(calls.length),
      }),
    );

    // 2. Choose a cap that refuses the second call of case k (k = 2): every earlier call passes
    //    (spent + worst case <= cap), that one does not.
    const k = 2;
    expect(starts[k + 1]! - starts[k]!).toBeGreaterThanOrEqual(2);
    const refused = starts[k]! + 1;
    const spentBefore = (n: number) =>
      calls.slice(0, n).reduce((sum, c) => sum + costUsd(c.usage, OUTPUT_ONLY_PRICE), 0);
    const worstCase = (DEFAULT_AGENT_LIMITS.maxOutputTokensPerTurn * OUTPUT_ONLY_PRICE.outputPerMTok) / 1_000_000;
    const budgetUsd = worstCase + (spentBefore(refused - 1) + spentBefore(refused)) / 2;

    // 3. Run with that cap.
    const mock = createMockProvider();
    const results = await runEvalSuite(suiteOptions({ provider: mock, price: OUTPUT_ONLY_PRICE, budgetUsd }));

    expect(EvalResultsSchema.safeParse(results).success).toBe(true);
    expect(mock.requests).toHaveLength(refused); // no provider call after the refusal
    const statuses = results.cases.map((result) => result.status);
    expect(statuses.slice(0, k)).toEqual(Array(k).fill("done"));
    expect(statuses.slice(k)).toEqual(Array(allCases.length - k).fill("skipped"));
    expect(results.cases.slice(k).every((result) => result.skipReason === "budget")).toBe(true);
    expect(results.complete).toBe(false);
    expect(results.stoppedReason).toBe("budget");
    expect(results.totals.casesRun).toBe(k);
    expect(results.totals.casesSkipped).toBe(allCases.length - k);
    expect(results.totals.costUsd).toBeLessThanOrEqual(budgetUsd);
    expect(results.totals.costUsd).toBeCloseTo(spentBefore(refused), 6);

    // Case k is charged its first (metered) call; the cases after it cost nothing.
    const interrupted = results.cases[k]!;
    expect(interrupted.costUsd).toBeCloseTo(spentBefore(refused) - spentBefore(starts[k]!), 6);
    expect(interrupted.costUsd).toBeGreaterThan(0);
    expect(interrupted).toMatchObject({ usage: null, findings: [], missed: [], tp: 0, fp: 0, fn: 0 });
    expect(results.cases.slice(k + 1).every((result) => result.costUsd === 0)).toBe(true);
    for (let i = 0; i < k; i += 1) {
      expect(results.cases[i]!.costUsd).toBeCloseTo(spentBefore(starts[i + 1]!) - spentBefore(starts[i]!), 6);
    }
  });

  it("skips every case when the first call is refused", async () => {
    const mock = createMockProvider();
    const results = await runEvalSuite(
      suiteOptions({ provider: mock, price: OUTPUT_ONLY_PRICE, budgetUsd: 0.000001 }),
    );
    expect(mock.requests).toHaveLength(0);
    expect(results.cases.every((result) => result.status === "skipped" && result.skipReason === "budget")).toBe(true);
    expect(results.totals).toMatchObject({ casesRun: 0, costUsd: 0, precision: null, recall: null, f1: null });
    expect(results.stoppedReason).toBe("budget");
  });
});

describe("runEvalSuite aborts", () => {
  it("marks every case after an abort as skipped / aborted", async () => {
    const controller = new AbortController();
    const mock = createMockProvider();
    let requestsAfterCase1 = -1;
    const results = await runEvalSuite(
      suiteOptions({
        provider: mock,
        signal: controller.signal,
        onCase: (_result, index) => {
          if (index === 0) {
            requestsAfterCase1 = mock.requests.length;
            controller.abort();
          }
        },
      }),
    );

    expect(results.cases[0]!.status).toBe("done");
    expect(results.cases.slice(1).every((r) => r.status === "skipped" && r.skipReason === "aborted")).toBe(true);
    expect(results.stoppedReason).toBe("aborted");
    expect(results.complete).toBe(false);
    expect(results.totals.casesRun).toBe(1);
    expect(mock.requests).toHaveLength(requestsAfterCase1);
  });

  it("marks the case in progress as aborted and keeps its partial spend", async () => {
    const controller = new AbortController();
    const [a, b] = [caseById("go-path-traversal"), caseById("ts-sql-injection")];
    const mock = createMockProvider({
      script: [
        tools(finish()),
        () => {
          controller.abort();
          return tools(call("get_pr_diff"));
        },
      ],
    });
    const results = await runEvalSuite(
      suiteOptions({
        provider: mock,
        cases: [a!, b!],
        subset: true,
        signal: controller.signal,
        price: OUTPUT_ONLY_PRICE,
        budgetUsd: 100,
      }),
    );

    expect(results.cases.map((result) => [result.status, result.skipReason])).toEqual([
      ["done", null],
      ["skipped", "aborted"],
    ]);
    const partial = results.cases[1]!.costUsd;
    expect(partial).toBeGreaterThan(0);
    expect(results.totals.costUsd).toBeCloseTo(results.cases[0]!.costUsd + partial, 6);
    expect(results.totals.costPerReviewUsd).toBe(results.cases[0]!.costUsd);
  });
});

describe("runEvalSuite refuses a run that cannot give valid results, before any call", () => {
  const anthropicPrice: ModelPrice = { ...OUTPUT_ONLY_PRICE, provider: "anthropic", model: "claude-test" };
  it.each<[string, () => Partial<RunEvalSuiteOptions>, typeof InputError | typeof ConfigError]>([
    ["no cases", () => ({ cases: [], subset: true }), InputError],
    ["a duplicate case", () => ({ cases: [allCases[0]!, allCases[0]!], subset: true }), InputError],
    ["a full run that is not the whole suite", () => ({ cases: allCases.slice(1) }), InputError],
    ["a price row of another provider", () => ({ price: anthropicPrice }), ConfigError],
    ["a budget of 0", () => ({ budgetUsd: 0 }), ConfigError],
    ["an invalid commit", () => ({ commit: "main" }), InputError],
  ])("%s", async (_name, overrides, errorClass) => {
    const mock = createMockProvider();
    await expect(runEvalSuite(suiteOptions({ provider: mock, ...overrides() }))).rejects.toBeInstanceOf(errorClass);
    expect(mock.requests).toHaveLength(0);
  });

  it("a price row of another model", async () => {
    // Never called: the Mock stands in for a real provider whose model is priced with another model's row.
    const mock = createMockProvider();
    const provider = { ...mock, id: "anthropic" as const, model: "claude-opus-5-5", simulated: false };
    const sonnet = getModelPrice("anthropic", "claude-sonnet-5-6");
    expect(sonnet).not.toBeNull();
    await expect(runEvalSuite(suiteOptions({ provider, price: { ...sonnet! } }))).rejects.toBeInstanceOf(ConfigError);
    expect(mock.requests).toHaveLength(0);
  });
});

describe("runEvalCase", () => {
  it("returns done with the findings, usage, stop reason, steps, model and the harness latency", async () => {
    let t = 1_000;
    const mock = createMockProvider({
      script: [
        () => {
          t += 1_234;
          return tools(
            call("report_finding", finding({ file: "src/routes/products.ts", line: 54, category: "security" })),
            finish(),
          );
        },
      ],
    });
    const run = await runEvalCase(caseById("ts-sql-injection"), { provider: mock, now: () => t, index: 4 });
    expect(run).toMatchObject({
      status: "done",
      stopReason: "finished",
      steps: 1,
      model: MOCK_MODEL,
      latencyMs: 1_234,
    });
    if (run.status !== "done") throw new Error("not done");
    expect(run.findings.map((f) => [f.id, f.file, f.line])).toEqual([["f1", "src/routes/products.ts", 54]]);
    expect(run.usage.outputTokens).toBeGreaterThan(0);
  });

  it("returns error with the error code of a failed review", async () => {
    const mock = createMockProvider({
      script: [
        () => {
          throw new ProviderError("rate_limit");
        },
      ],
    });
    expect(await runEvalCase(caseById("ts-sql-injection"), { provider: mock })).toEqual({
      status: "error",
      errorCode: "provider_rate_limit",
    });
  });

  it("rethrows budget refusals and caller aborts", async () => {
    const refusing = createMockProvider({
      script: [
        () => {
          throw new BudgetExceededError(1, 1);
        },
      ],
    });
    await expect(runEvalCase(caseById("ts-sql-injection"), { provider: refusing })).rejects.toBeInstanceOf(
      BudgetExceededError,
    );

    const controller = new AbortController();
    controller.abort();
    await expect(
      runEvalCase(caseById("ts-sql-injection"), { provider: createMockProvider(), signal: controller.signal }),
    ).rejects.toThrow();
  });

  it("names runs eval-<n>, never after the case", () => {
    expect([evalRunId(0), evalRunId(4)]).toEqual(["eval-1", "eval-5"]);
  });
});
