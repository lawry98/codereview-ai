import { beforeAll, describe, expect, it } from "vitest";

import { SPECIALIST_IDS, SPECIALISTS, type Specialist, type SpecialistId } from "../agent/specialists";
import { DEFAULT_AGENT_LIMITS } from "../agent/types";
import { FINDING_VERDICT_FORMAT } from "../agent/verify-protocol";
import { DEMO_HEAD_REF } from "../demo/source";
import { ConfigError, InputError, ProviderError } from "../errors";
import {
  createMockProvider,
  MOCK_MODEL,
  mockTextResponse,
  mockToolCallResponse,
  type MockScriptEntry,
} from "../llm/mock";
import { costUsd, getModelPrice, type ModelPrice } from "../llm/pricing";
import type { ChatRequest, ChatResponse, LLMProvider, TokenUsage, ToolCall } from "../llm/types";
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

/** The specialist whose focus is in a request's system prompt, or null (a verifier request). */
function specialistOf(req: ChatRequest): Specialist | null {
  return SPECIALISTS.find((entry) => req.system?.includes(entry.focus)) ?? null;
}

function isVerifierRequest(req: ChatRequest): boolean {
  return req.responseFormat?.name === FINDING_VERDICT_FORMAT;
}

function verdict(decision: "kept" | "dropped", reason: string): ChatResponse {
  return mockTextResponse(JSON.stringify({ decision, reason }));
}

interface RoutedProviderOptions {
  /** Answers a specialist's turn (`turn` is 1-based, counted from the request's assistant messages). */
  specialist(specialist: Specialist, turn: number, req: ChatRequest): ChatResponse;
  /** Answers a verifier call; default: kept. */
  verifier?(req: ChatRequest): ChatResponse;
}

/**
 * A simulated provider for multi-agent runs that answers by who sent the request (the specialist focus in the system
 * prompt, or the verifier's response format), so the answers do not depend on how the parallel loops interleave.
 * Records every request.
 */
function routedProvider(options: RoutedProviderOptions): LLMProvider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  return {
    id: "mock",
    model: MOCK_MODEL,
    simulated: true,
    requests,
    async chat(req, opts) {
      opts?.signal?.throwIfAborted();
      requests.push(req);
      if (isVerifierRequest(req)) return options.verifier?.(req) ?? verdict("kept", "Scripted: the excerpt shows it.");
      const specialist = specialistOf(req);
      if (specialist === null) throw new Error("request from neither a specialist nor the verifier");
      const turn = req.messages.filter((message) => message.role === "assistant").length + 1;
      return options.specialist(specialist, turn, req);
    },
    stream() {
      throw new Error("stream is not used by the eval runner");
    },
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

  it("keeps the single-agent results shape: no verification anywhere, the same keys in the same order", () => {
    expect(JSON.stringify(first)).not.toContain('"verification"');
    expect(Object.keys(first)).toEqual([
      "v",
      "id",
      "createdAt",
      "finishedAt",
      "simulated",
      "subset",
      "commit",
      "config",
      "price",
      "suite",
      "matching",
      "complete",
      "stoppedReason",
      "totals",
      "byCategory",
      "bySeverity",
      "cases",
    ]);
    expect(Object.keys(first.totals)).toEqual([
      "casesRun",
      "casesSkipped",
      "errors",
      "tp",
      "fp",
      "fn",
      "neutral",
      "precision",
      "recall",
      "f1",
      "clean",
      "costUsd",
      "costPerReviewUsd",
      "latencyMs",
      "tokens",
      "stepsMean",
      "stopReasons",
    ]);
    for (const result of first.cases) {
      expect(Object.keys(result), result.id).toEqual([
        "id",
        "origin",
        "languages",
        "clean",
        "status",
        "skipReason",
        "errorCode",
        "stopReason",
        "steps",
        "latencyMs",
        "costUsd",
        "usage",
        "model",
        "expected",
        "findings",
        "matches",
        "missed",
        "falsePositives",
        "neutral",
        "tp",
        "fp",
        "fn",
      ]);
    }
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

describe("runEvalSuite on the whole suite in multi-agent mode with the Mock", () => {
  let first: EvalResults;
  let second: EvalResults;
  let firstMock: ReturnType<typeof createMockProvider>;
  /** Index into `firstMock.requests` where each case's requests start (and the end, last). */
  let boundaries: number[];

  beforeAll(async () => {
    firstMock = createMockProvider();
    boundaries = [0];
    first = await runEvalSuite(
      suiteOptions({
        provider: firstMock,
        mode: "multi-agent",
        onCase: () => boundaries.push(firstMock.requests.length),
      }),
    );
    second = await runEvalSuite(suiteOptions({ provider: createMockProvider(), mode: "multi-agent" }));
  });

  it("gives one validated, simulated, zero-cost result per case, with what merge and verifier changed", () => {
    expect(EvalResultsSchema.safeParse(first).success).toBe(true);
    expect(first.cases.map((result) => result.id)).toEqual(allCases.map((evalCase) => evalCase.id));
    expect(first.simulated).toBe(true);
    expect(first.subset).toBe(false);
    expect(first.complete).toBe(true);
    expect(first.totals.costUsd).toBe(0);
    const configId = evalConfigId("multi-agent", "mock", MOCK_MODEL);
    expect(configId).toBe(`multi-agent-mock-${MOCK_MODEL}`);
    expect(first.config).toEqual({
      id: configId,
      mode: "multi-agent",
      provider: "mock",
      model: MOCK_MODEL,
      limits: { ...DEFAULT_AGENT_LIMITS },
      budgetUsd: 10,
    });
    expect(first.id).toBe(evalResultsId(FIXED_NOW, configId));
    for (const result of first.cases) {
      expect(result.status, result.id).toBe("done");
      expect(result.costUsd, result.id).toBe(0);
      expect(result.model, result.id).toBe(MOCK_MODEL);
      expect(result.verification, result.id).toBeDefined();
    }
    const verification = first.totals.verification;
    expect(verification).toBeDefined();
    // The Mock specialists report overlapping findings, so the merge step has work to do.
    expect(verification!.reported).toBeGreaterThan(0);
    expect(verification!.merged).toBeGreaterThan(0);
  });

  it("is deterministic apart from timestamps and latency", () => {
    expect(comparable(second)).toEqual(comparable(first));
  });

  // Bias guard for the multi-agent path (P4-T16): specialist turns and verifier calls of every case.
  it("never sends a label in any specialist or verifier request; shows the four focuses and the verifier", () => {
    expect(boundaries).toHaveLength(allCases.length + 1);
    expect(firstMock.requests.some(isVerifierRequest)).toBe(true);
    for (const [index, { id, example }] of allCases.entries()) {
      const requests = firstMock.requests.slice(boundaries[index], boundaries[index + 1]);
      const result = first.cases[index]!;
      expect(
        requests.every((req) => specialistOf(req) !== null || isVerifierRequest(req)),
        `${id}: every request is a specialist turn or a verifier call`,
      ).toBe(true);
      const shown = new Set(requests.flatMap((req) => specialistOf(req)?.id ?? []));
      expect([...shown].sort(), `${id}: the four focus prompts`).toEqual([...SPECIALIST_IDS].sort());
      for (const specialist of SPECIALISTS) {
        const firstTurn = requests.find((req) => specialistOf(req) === specialist);
        expect(firstTurn?.tools?.some((tool) => tool.name === "get_pr_diff"), `${id}: ${specialist.id} tools`).toBe(
          true,
        );
      }
      // One verifier call per merged finding, so every case with findings shows verifier requests.
      const { reported, merged } = result.verification!;
      const verifierRequests = requests.filter(isVerifierRequest);
      expect(verifierRequests.length, `${id}: verifier requests`).toBe(reported - merged);
      if (reported > 0) expect(verifierRequests.length, `${id}: verifier requests`).toBeGreaterThan(0);
      assertNoLabels(id, example, requests);
    }
  });

  it("never sends them either when every specialist reads every file and the verifier checks every case", async () => {
    // Specialists explore exhaustively (diff, listing, every head file), then each reports one finding on the first
    // file, so the verifier sees an excerpt of every case, clean ones included.
    let current = 0;
    const provider = routedProvider({
      specialist(specialist, turn) {
        const paths = Object.keys(allCases[current]!.example.files);
        if (turn === 1) {
          return tools(
            call("get_pr_diff"),
            call("list_files", { path: null }),
            ...paths.map((path) => call("read_file", { path, startLine: null, endLine: null })),
          );
        }
        const category = specialist.categories[0]!;
        return tools(
          call("report_finding", finding({ file: paths[0]!, line: 1, category, issue: `Scripted ${specialist.id}.` })),
          finish(),
        );
      },
    });
    const starts: number[] = [0];
    const results = await runEvalSuite(
      suiteOptions({
        provider,
        mode: "multi-agent",
        onCase: () => {
          current += 1;
          starts.push(provider.requests.length);
        },
      }),
    );

    for (const [index, { id, example }] of allCases.entries()) {
      const result = results.cases[index]!;
      expect([result.status, result.stopReason], id).toEqual(["done", "finished"]);
      expect(result.verification?.reported, id).toBe(SPECIALISTS.length);
      const requests = provider.requests.slice(starts[index], starts[index + 1]);
      const turns = requests.filter((req) => specialistOf(req) !== null);
      expect(turns, `${id}: two turns per specialist`).toHaveLength(2 * SPECIALISTS.length);
      expect(requests.filter(isVerifierRequest).length, `${id}: verifier requests`).toBeGreaterThan(0);
      // Each specialist's second request holds every tool result: the diff, the listing and every file's content.
      for (const req of turns.filter((turn) => turn.messages.some((message) => message.role === "assistant"))) {
        const json = JSON.stringify(req);
        for (const path of Object.keys(example.files)) expect(json.includes(path), `${id}: ${path} read`).toBe(true);
      }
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

describe("runEvalSuite multi-agent scoring", () => {
  const auth = "src/middleware/auth.js";
  const DROP = "Scripted false positive";
  /**
   * js-jwt-decode, scripted: security hits b1 (auth.js:25) and reports in the neutral zone (auth.js:6); correctness
   * repeats the hit as a bug (merged as a duplicate) and adds a false positive; performance adds another false
   * positive; maintainability reports nothing. b2 is missed. 5 reported, 1 merged, 4 sent to the verifier.
   */
  const REPORTS: Readonly<Record<SpecialistId, Finding[]>> = {
    security: [
      finding({ file: auth, line: 25, category: "security", severity: "critical", issue: "Scripted hit." }),
      finding({ file: auth, line: 6, category: "security", issue: "Scripted zone finding." }),
    ],
    correctness: [
      finding({ file: auth, line: 25, category: "bug", issue: "Scripted duplicate of the hit." }),
      finding({ file: "src/app.js", line: 1, category: "bug", issue: `${DROP} one.` }),
    ],
    performance: [
      finding({ file: "src/routes/projects.js", line: 50, category: "performance", issue: `${DROP} two.` }),
    ],
    maintainability: [],
  };

  async function run(verifier: (req: ChatRequest) => ChatResponse) {
    const provider = routedProvider({
      specialist: (specialist) =>
        tools(...REPORTS[specialist.id].map((reported) => call("report_finding", reported)), finish()),
      verifier,
    });
    const results = await runEvalSuite(
      suiteOptions({ provider, mode: "multi-agent", cases: [caseById("js-jwt-decode")], subset: true }),
    );
    return { results, provider };
  }

  it("scores the kept findings and measures the verifier's drops against the merged set", async () => {
    const { results, provider } = await run((req) =>
      JSON.stringify(req.messages).includes(DROP)
        ? verdict("dropped", "Scripted: the excerpt does not show it.")
        : verdict("kept", "Scripted: the excerpt shows it."),
    );
    expect(provider.requests.filter(isVerifierRequest)).toHaveLength(4);
    const [result] = results.cases;
    expect(result).toMatchObject({
      status: "done",
      tp: 1,
      fp: 0,
      fn: 1,
      missed: ["b2"],
      falsePositives: [],
      verification: { reported: 5, merged: 1, dropped: 2, before: { tp: 1, fp: 2, fn: 1, neutral: 1 } },
    });
    expect(result!.neutral).toHaveLength(1);
    expect(result!.findings.map((f) => [f.file, f.line, f.category])).toEqual(
      expect.arrayContaining([
        [auth, 25, "security"],
        [auth, 6, "security"],
      ]),
    );
    expect(result!.findings).toHaveLength(2);
    // The drops raise precision from 1/3 to 1 and leave recall at 1/2.
    expect(results.totals).toMatchObject({ tp: 1, fp: 0, fn: 1, precision: 1, recall: 0.5, f1: 0.6667 });
    expect(results.totals.verification).toEqual({
      reported: 5,
      merged: 1,
      dropped: 2,
      precisionBefore: 0.3333,
      recallBefore: 0.5,
      f1Before: 0.4,
    });
  });

  it("gives the same numbers before and after when the verifier keeps everything", async () => {
    const { results } = await run(() => verdict("kept", "Scripted: the excerpt shows it."));
    expect(results.cases[0]).toMatchObject({ tp: 1, fp: 2, fn: 1, verification: { merged: 1, dropped: 0 } });
    const { totals } = results;
    expect(totals.verification).toMatchObject({
      precisionBefore: totals.precision,
      recallBefore: totals.recall,
      f1Before: totals.f1,
    });
    expect(totals.precision).toBe(0.3333);
  });
});

describe("runEvalSuite multi-agent budget guard", () => {
  const cases = () => [caseById("ts-sql-injection"), caseById("js-jwt-decode"), caseById("go-path-traversal")];

  it("meters every specialist and verifier call of every case through the one guard", async () => {
    const mock = createMockProvider();
    const perCase: { usage: TokenUsage[]; verifierUsd: number }[] = [{ usage: [], verifierUsd: 0 }];
    const metered: LLMProvider = {
      ...mock,
      async chat(req, opts) {
        const response = await mock.chat(req, opts);
        const bucket = perCase.at(-1)!;
        bucket.usage.push(response.usage);
        if (isVerifierRequest(req)) bucket.verifierUsd += costUsd(response.usage, OUTPUT_ONLY_PRICE);
        return response;
      },
    };
    const results = await runEvalSuite(
      suiteOptions({
        provider: metered,
        mode: "multi-agent",
        cases: cases(),
        subset: true,
        price: OUTPUT_ONLY_PRICE,
        budgetUsd: 1_000,
        onCase: () => perCase.push({ usage: [], verifierUsd: 0 }),
      }),
    );

    expect(results.cases.every((result) => result.status === "done")).toBe(true);
    let total = 0;
    for (const [index, result] of results.cases.entries()) {
      const spent = perCase[index]!.usage.reduce((sum, usage) => sum + costUsd(usage, OUTPUT_ONLY_PRICE), 0);
      total += spent;
      expect(result.costUsd, result.id).toBeCloseTo(spent, 6);
    }
    expect(results.totals.costUsd).toBeCloseTo(total, 6);
    // Verifier calls were made and are part of what the guard metered.
    expect(perCase.slice(0, 3).some((bucket) => bucket.verifierUsd > 1e-6)).toBe(true);
  });

  it("skips the case in progress and every later one when the guard refuses a specialist call", async () => {
    const mock = createMockProvider();
    let caseIndex = 0;
    let inflate = false;
    const seen: { caseIndex: number; req: ChatRequest }[] = [];
    const provider: LLMProvider = {
      ...mock,
      async chat(req, opts) {
        seen.push({ caseIndex, req });
        const response = await mock.chat(req, opts);
        if (inflate && specialistOf(req) !== null) {
          inflate = false;
          // One expensive specialist answer in case 1: 85,000 output tokens = $8.50 at the test price, so under the
          // $10 cap no further specialist call (worst case 16,000 output tokens = $1.60) fits.
          return { ...response, usage: { ...response.usage, outputTokens: 85_000 } };
        }
        return response;
      },
    };
    const results = await runEvalSuite(
      suiteOptions({
        provider,
        mode: "multi-agent",
        cases: cases(),
        subset: true,
        price: OUTPUT_ONLY_PRICE,
        budgetUsd: 10,
        onCase: (_result, index) => {
          caseIndex = index + 1;
          if (index === 0) inflate = true;
        },
      }),
    );

    expect(EvalResultsSchema.safeParse(results).success).toBe(true);
    expect(results.cases.map((result) => [result.status, result.skipReason])).toEqual([
      ["done", null],
      ["skipped", "budget"],
      ["skipped", "budget"],
    ]);
    expect(results.stoppedReason).toBe("budget");
    // Case 1 got only first specialist turns through: the refusal came during the specialists, before any verifier
    // call, and was not swallowed (no later call at all).
    const inCase1 = seen.filter((entry) => entry.caseIndex === 1).map((entry) => entry.req);
    expect(inCase1.length).toBeGreaterThanOrEqual(1);
    expect(inCase1.length).toBeLessThanOrEqual(SPECIALISTS.length);
    const firstTurn = (req: ChatRequest) => !req.messages.some((message) => message.role === "assistant");
    expect(inCase1.every((req) => specialistOf(req) !== null && firstTurn(req))).toBe(true);
    expect(seen.filter((entry) => entry.caseIndex === 2)).toHaveLength(0);
    expect(results.cases[1]!.costUsd).toBeGreaterThanOrEqual(8.5);
    expect(results.cases[2]!.costUsd).toBe(0);
    expect(results.totals.costUsd).toBeLessThanOrEqual(10);
    // The verification totals cover the done case only.
    expect(results.totals.verification).toMatchObject({
      reported: results.cases[0]!.verification!.reported,
      merged: results.cases[0]!.verification!.merged,
      dropped: results.cases[0]!.verification!.dropped,
    });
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
    expect(Object.keys(run)).not.toContain("verification");
  });

  it("multi-agent: returns the kept findings and what the merge step and the verifier removed", async () => {
    const provider = createMockProvider();
    const run = await runEvalCase(caseById("ts-sql-injection"), { provider, mode: "multi-agent" });
    if (run.status !== "done") throw new Error("not done");
    expect(run.model).toBe(MOCK_MODEL);
    const verification = run.verification;
    if (verification === undefined) throw new Error("no verification");
    const { reported, merged, dropped, beforeVerifier } = verification;
    expect(reported).toBe(run.findings.length + merged + dropped);
    expect(merged).toBeGreaterThan(0);
    expect(beforeVerifier).toHaveLength(reported - merged);
    // The kept findings are a subset of the merged set the verifier checked.
    const checked = new Set(beforeVerifier.map((f) => f.id));
    expect(run.findings.every((f) => checked.has(f.id))).toBe(true);
  });

  it("multi-agent: rethrows a budget refusal from a specialist turn or a verifier call", async () => {
    const refuse = (): never => {
      throw new BudgetExceededError(1, 1);
    };
    const report = finding({ file: "src/routes/products.ts", line: 54, category: "security" });
    for (const where of ["specialist", "verifier"] as const) {
      const provider = routedProvider({
        specialist: () => (where === "specialist" ? refuse() : tools(call("report_finding", report), finish())),
        verifier: () => refuse(),
      });
      await expect(
        runEvalCase(caseById("ts-sql-injection"), { provider, mode: "multi-agent" }),
        where,
      ).rejects.toBeInstanceOf(BudgetExceededError);
      expect(provider.requests.some(isVerifierRequest), where).toBe(where === "verifier");
    }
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
