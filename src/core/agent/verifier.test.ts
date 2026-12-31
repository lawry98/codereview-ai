import { describe, expect, it } from "vitest";

import { CoreError, ProviderError } from "../errors";
import { BudgetExceededError } from "../evals/budget";
import { createRunEmitter, type RunEvent, type RunEventOf } from "../events";
import { createMockProvider, MOCK_MODEL, mockTextResponse } from "../llm/mock";
import { MOCK_VERDICT_PREFIX } from "../llm/mock-verify";
import type { ChatOptions, ChatRequest, ChatResponse, LLMProvider, TokenUsage } from "../llm/types";
import type { FindingWithId } from "../review/schema";
import { cachedSource } from "../source/cache";
import { createMemorySource } from "../source/memory";
import type { ChangedFile, CodeSource } from "../source/types";
import { UNTRUSTED_CODE_TAG } from "../untrusted";
import { totalTokens } from "./run-agent";
import {
  createTokenPool,
  DEFAULT_VERIFIER_CONCURRENCY,
  NOT_VERIFIED_PREFIX,
  verifyFindings,
  verifyStepLabel,
  VERIFY_STEP_ID,
  type TokenPool,
  type VerifyFindingsOptions,
} from "./verifier";
import {
  buildVerifierSystemPrompt,
  FINDING_VERDICT_FORMAT,
  UNTRUSTED_DIFF_TAG,
  UNTRUSTED_FINDING_TAG,
  VERIFIER_MAX_OUTPUT_TOKENS,
} from "./verify-protocol";

// ---------------------------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------------------------

const A_TS = [
  "export function run(input: string) {",
  "  if (input == 'x') {",
  "    return eval(input);",
  "  }",
  "  return input;",
  "}",
  "",
].join("\n");

/** 100 lines, `line N` each, so excerpt bounds are easy to read. */
const BIG_TS = Array.from({ length: 100 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n");

const BIG_PATCH = ["@@ -48,3 +48,3 @@", " const line48 = 48;", "-const line49 = 0;", "+const line49 = 49;", " const line50 = 50;"].join(
  "\n",
);

const FILES: Record<string, string> = {
  "src/a.ts": A_TS,
  "src/big.ts": BIG_TS,
  "src/util.ts": "export const id = (v: unknown) => v;\n",
};

const CHANGED: ChangedFile[] = [
  { path: "src/big.ts", previousPath: null, status: "modified", additions: 1, deletions: 1, patch: BIG_PATCH },
];

function memorySource(changedFiles: ChangedFile[] | null = CHANGED): CodeSource {
  return createMemorySource({ info: { label: "test" }, files: FILES, changedFiles });
}

/** Wraps a source and counts the `readFile` calls that reach it. */
function countingSource(inner: CodeSource): CodeSource & { reads: string[] } {
  const reads: string[] = [];
  return {
    kind: inner.kind,
    reads,
    info: (o) => inner.info(o),
    changedFiles: (o) => inner.changedFiles(o),
    listFiles: (o) => inner.listFiles(o),
    readFile: (path, o) => {
      reads.push(path);
      return inner.readFile(path, o);
    },
  };
}

function finding(id: string, overrides: Partial<FindingWithId> = {}): FindingWithId {
  return {
    id,
    category: "security",
    severity: "critical",
    file: "src/a.ts",
    line: 3,
    endLine: null,
    issue: `Issue text of ${id}: eval on user input.`,
    suggestion: `Suggestion of ${id}.`,
    fixedCode: null,
    ...overrides,
  };
}

function verdictResponse(decision: "kept" | "dropped", reason: string, usage?: TokenUsage): ChatResponse {
  return mockTextResponse(JSON.stringify({ decision, reason }), usage ? { usage } : {});
}

/** The verifier prompt (first user message) of a request. */
function promptOf(req: ChatRequest): string {
  const first = req.messages[0];
  if (first?.role !== "user" || typeof first.content !== "string") throw new Error("unexpected request shape");
  return first.content;
}

/** The body of the first `<tag ...>` fence in `text`. */
function fenceBody(text: string, tag: string): { open: string; body: string } {
  const start = text.indexOf(`<${tag}`);
  const openEnd = text.indexOf(">\n", start);
  const close = text.indexOf(`</${tag}>`, openEnd);
  if (start < 0 || openEnd < 0 || close < 0) throw new Error(`no ${tag} fence`);
  return { open: text.slice(start, openEnd + 1), body: text.slice(openEnd + 2, close) };
}

interface Harness {
  events: RunEvent[];
  verdictEvents(): RunEventOf<"verdict">[];
  options: VerifyFindingsOptions;
}

function harness(overrides: Partial<VerifyFindingsOptions> & { findings: readonly FindingWithId[] }): Harness {
  const events: RunEvent[] = [];
  const options: VerifyFindingsOptions = {
    provider: createMockProvider(),
    source: cachedSource(memorySource(), { maxFileReads: 50 }),
    emitter: createRunEmitter("run-verify", (event) => events.push(event)),
    deadlineAt: 1_000_000,
    now: () => 0,
    tokenPool: createTokenPool(1_000_000),
    maxOutputTokens: 4_096,
    ...overrides,
  };
  return {
    events,
    verdictEvents: () => events.filter((e): e is RunEventOf<"verdict"> => e.type === "verdict"),
    options,
  };
}

interface Pending {
  req: ChatRequest;
  resolve(response: ChatResponse): void;
  reject(error: unknown): void;
}

/** A provider whose calls stay pending until the test settles them; aborts reject them. */
function deferredProvider(): LLMProvider & { pending: Pending[]; requests: ChatRequest[]; maxInFlight(): number } {
  const pending: Pending[] = [];
  const requests: ChatRequest[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  return {
    id: "mock",
    model: MOCK_MODEL,
    simulated: true,
    pending,
    requests,
    maxInFlight: () => maxInFlight,
    chat(req: ChatRequest, opts?: ChatOptions) {
      opts?.signal?.throwIfAborted();
      requests.push(req);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<ChatResponse>((resolve, reject) => {
        let settled = false;
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          inFlight -= 1;
          fn();
        };
        opts?.signal?.addEventListener("abort", () => settle(() => reject(opts.signal?.reason)), { once: true });
        pending.push({
          req,
          resolve: (response) => settle(() => resolve(response)),
          reject: (error) => settle(() => reject(error)),
        });
      });
    },
    stream() {
      throw new Error("stream is not used by the verifier");
    },
  };
}

/** Lets pending timers and promise chains run for `n` macrotask turns. */
async function ticks(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Lets pending promise chains (file reads, provider calls) run until `done()` or a bound is reached. */
async function waitFor(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  if (!done()) throw new Error("condition not reached");
}

/** The pending call whose prompt is about finding `id` (by its issue text). */
function takePending(pending: Pending[], id: string): Pending {
  const index = pending.findIndex((p) => promptOf(p.req).includes(`Issue text of ${id}:`));
  if (index < 0) throw new Error(`no pending call for ${id}`);
  const [entry] = pending.splice(index, 1);
  return entry;
}

// ---------------------------------------------------------------------------------------------------------------
// Token pool
// ---------------------------------------------------------------------------------------------------------------

describe("createTokenPool", () => {
  it("charges total tokens (cache reads and writes included) and can go negative", () => {
    const pool = createTokenPool(100);
    expect(pool.remaining()).toBe(100);
    pool.charge({ inputTokens: 30, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 5 });
    expect(pool.used()).toBe(50);
    expect(pool.remaining()).toBe(50);
    pool.charge({ inputTokens: 60, outputTokens: 0 });
    expect(pool.remaining()).toBe(-10);
  });

  it("treats NaN and negative totals as 0 and Infinity as unbounded", () => {
    expect(createTokenPool(Number.NaN).remaining()).toBe(0);
    expect(createTokenPool(-5).remaining()).toBe(0);
    const unbounded = createTokenPool(Number.POSITIVE_INFINITY);
    unbounded.charge({ inputTokens: 1_000, outputTokens: 1_000 });
    expect(unbounded.remaining()).toBe(Number.POSITIVE_INFINITY);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// verifyFindings
// ---------------------------------------------------------------------------------------------------------------

describe("verifyFindings", () => {
  it("with zero findings emits no events, makes no calls and reads nothing", async () => {
    const provider = createMockProvider();
    const source = countingSource(memorySource());
    const h = harness({ findings: [], provider, source });
    const result = await verifyFindings(h.options);
    const usage = { inputTokens: 0, outputTokens: 0 };
    expect(result).toEqual({ verdicts: [], usage, calls: 0, unansweredCalls: 0, model: null });
    expect(h.events).toEqual([]);
    expect(provider.requests).toHaveLength(0);
    expect(source.reads).toHaveLength(0);
  });

  it("emits the verify step and the scripted kept/dropped verdicts in id order, through the passed provider", async () => {
    const usage1: TokenUsage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 7 };
    const usage2: TokenUsage = { inputTokens: 90, outputTokens: 10 };
    const provider = createMockProvider({
      script: [
        verdictResponse("kept", "Line 3 passes user input to eval.", usage1),
        verdictResponse("dropped", "Line 5 only returns the input.", usage2),
      ],
    });
    const pool = createTokenPool(10_000);
    const h = harness({
      findings: [finding("f2", { line: 5 }), finding("f1")],
      provider,
      tokenPool: pool,
      concurrency: 1,
    });
    const result = await verifyFindings(h.options);

    expect(h.events.map(({ type }) => type)).toEqual(["step_started", "verdict", "verdict"]);
    expect(h.events[0]).toMatchObject({
      type: "step_started",
      stepId: VERIFY_STEP_ID,
      label: "Verifying 2 findings",
      kind: "verify",
    });
    expect(h.events[0]).not.toHaveProperty("agent");
    const verdicts = [
      { findingId: "f1", decision: "kept", reason: "Line 3 passes user input to eval.", stage: "verify" },
      { findingId: "f2", decision: "dropped", reason: "Line 5 only returns the input.", stage: "verify" },
    ];
    expect(h.verdictEvents()).toMatchObject(verdicts);
    expect(result.verdicts).toEqual(verdicts);
    expect(result.calls).toBe(2);
    expect(result.model).toBe(MOCK_MODEL);
    expect(result.usage).toEqual({ inputTokens: 190, outputTokens: 30, cacheReadTokens: 7 });
    expect(pool.used()).toBe(totalTokens(usage1) + totalTokens(usage2));
    expect(pool.remaining()).toBe(10_000 - 227);

    expect(provider.requests).toHaveLength(2);
    for (const req of provider.requests) {
      expect(req.system).toBe(buildVerifierSystemPrompt());
      expect(req.responseFormat?.name).toBe(FINDING_VERDICT_FORMAT);
      expect(req.maxTokens).toBe(VERIFIER_MAX_OUTPUT_TOKENS);
      expect(req.tools).toBeUndefined();
      expect(req.messages).toHaveLength(1);
    }
    // The calls follow id order too (concurrency 1).
    expect(promptOf(provider.requests[0])).toContain("Issue text of f1:");
    expect(promptOf(provider.requests[1])).toContain("Issue text of f2:");
  });

  it("uses min(maxOutputTokens, VERIFIER_MAX_OUTPUT_TOKENS) as each call's maxTokens", async () => {
    const provider = createMockProvider();
    await verifyFindings(harness({ findings: [finding("f1")], provider, maxOutputTokens: 300 }).options);
    expect(provider.requests[0].maxTokens).toBe(300);
  });

  it("labels a single finding's step in the singular", () => {
    expect(verifyStepLabel(1)).toBe("Verifying 1 finding");
    expect(verifyStepLabel(3)).toBe("Verifying 3 findings");
  });

  it("passes the default Mock's simulated verdicts through unchanged", async () => {
    const provider = createMockProvider();
    const h = harness({
      findings: [finding("f1"), finding("f2", { line: 5 })],
      provider,
    });
    const result = await verifyFindings(h.options);
    expect(result.verdicts.map(({ findingId, decision }) => [findingId, decision])).toEqual([
      ["f1", "kept"],
      ["f2", "dropped"],
    ]);
    for (const verdict of result.verdicts) expect(verdict.reason.startsWith(MOCK_VERDICT_PREFIX)).toBe(true);
    expect(result.calls).toBe(2);
    expect(h.verdictEvents().map((e) => e.reason)).toEqual(result.verdicts.map((v) => v.reason));
  });

  it("emits verdicts in id order when the calls finish out of order", async () => {
    const provider = deferredProvider();
    const h = harness({ findings: [finding("f10"), finding("f2"), finding("f1")], provider });
    const run = verifyFindings(h.options);
    await waitFor(() => provider.pending.length === 3);

    takePending(provider.pending, "f10").resolve(verdictResponse("kept", "Reason for f10."));
    takePending(provider.pending, "f2").resolve(verdictResponse("dropped", "Reason for f2."));
    await ticks(20);
    expect(h.verdictEvents()).toEqual([]);

    takePending(provider.pending, "f1").resolve(verdictResponse("kept", "Reason for f1."));
    const result = await run;
    expect(h.verdictEvents().map((e) => [e.findingId, e.decision])).toEqual([
      ["f1", "kept"],
      ["f2", "dropped"],
      ["f10", "kept"],
    ]);
    expect(result.verdicts.map((v) => v.findingId)).toEqual(["f1", "f2", "f10"]);
    expect(h.events.map((e) => e.seq)).toEqual([0, 1, 2, 3]);
  });

  it("never has more than `concurrency` calls in flight (default 4)", async () => {
    for (const concurrency of [undefined, 2]) {
      const provider = deferredProvider();
      const findings = Array.from({ length: 10 }, (_, i) => finding(`f${i + 1}`));
      const h = harness({ findings, provider, ...(concurrency === undefined ? {} : { concurrency }) });
      const run = verifyFindings(h.options);
      const limit = concurrency ?? DEFAULT_VERIFIER_CONCURRENCY;
      let answered = 0;
      while (answered < 10) {
        await waitFor(() => provider.pending.length > 0);
        expect(provider.pending.length).toBeLessThanOrEqual(limit);
        // Settle the newest call first, so completion order differs from start order.
        const entry = provider.pending.pop();
        entry?.resolve(verdictResponse("kept", "Supported."));
        answered += 1;
      }
      const result = await run;
      expect(provider.maxInFlight()).toBe(limit);
      expect(result.verdicts.map((v) => v.findingId)).toEqual(findings.map((f) => f.id));
      expect(h.verdictEvents()).toHaveLength(10);
    }
  });

  it("keeps a finding as not verified after invalid output twice, charging both attempts", async () => {
    const usage: TokenUsage = { inputTokens: 40, outputTokens: 5 };
    const provider = createMockProvider({
      script: [mockTextResponse("not json", { usage }), mockTextResponse('{"decision":"maybe"}', { usage })],
    });
    const pool = createTokenPool(1_000);
    const h = harness({ findings: [finding("f1")], provider, tokenPool: pool });
    const result = await verifyFindings(h.options);
    expect(result.verdicts).toEqual([
      {
        findingId: "f1",
        decision: "kept",
        reason: `${NOT_VERIFIED_PREFIX}the verifier's answer did not match the verdict format after a retry (output_validation_error).`,
        stage: "verify",
      },
    ]);
    expect(result.calls).toBe(2);
    expect(result.usage).toEqual({ inputTokens: 80, outputTokens: 10 });
    expect(pool.used()).toBe(90);
  });

  it("sends no repair retry once the first attempt has used up the pool", async () => {
    const provider = createMockProvider({
      script: [
        mockTextResponse("not json", { usage: { inputTokens: 40, outputTokens: 20 } }),
        verdictResponse("kept", "never requested"),
      ],
    });
    const pool = createTokenPool(50);
    const result = await verifyFindings(harness({ findings: [finding("f1")], provider, tokenPool: pool }).options);
    expect(result.verdicts.map((v) => [v.decision, v.reason])).toEqual([
      ["kept", `${NOT_VERIFIED_PREFIX}the run's token budget is used up.`],
    ]);
    expect(provider.requests).toHaveLength(1);
    expect(result.calls).toBe(1);
    expect(pool.remaining()).toBe(-10);
  });

  it("keeps a finding with the provider error's code and goes on with the next one", async () => {
    const provider = createMockProvider({
      script: [
        () => {
          throw new ProviderError("rate_limit");
        },
        verdictResponse("dropped", "Not supported by line 3."),
      ],
    });
    const h = harness({ findings: [finding("f1"), finding("f2")], provider, concurrency: 1 });
    const result = await verifyFindings(h.options);
    expect(result.verdicts[0]).toEqual({
      findingId: "f1",
      decision: "kept",
      reason: `${NOT_VERIFIED_PREFIX}the AI provider call failed (provider_rate_limit).`,
      stage: "verify",
    });
    expect(result.verdicts[1]).toMatchObject({ findingId: "f2", decision: "dropped" });
  });

  it("keeps a refused verdict and an unexpected CoreError, naming their codes", async () => {
    const provider = createMockProvider({
      script: [
        mockTextResponse("", { stopReason: "refusal" }),
        () => {
          throw new CoreError("internal_error", "Something failed.");
        },
      ],
    });
    const result = await verifyFindings(
      harness({ findings: [finding("f1"), finding("f2")], provider, concurrency: 1 }).options,
    );
    expect(result.verdicts.map((v) => v.reason)).toEqual([
      `${NOT_VERIFIED_PREFIX}the AI provider call failed (provider_refusal).`,
      `${NOT_VERIFIED_PREFIX}verification failed (internal_error).`,
    ]);
    expect(result.verdicts.every((v) => v.decision === "kept")).toBe(true);
  });

  it("keeps findings whose file cannot be read (missing file, file-read budget) without a call", async () => {
    const raw = countingSource(memorySource());
    const provider = createMockProvider();
    const h = harness({
      findings: [
        finding("f1"),
        finding("f2", { file: "src/missing.ts" }),
        finding("f3", { file: "src/big.ts", line: 50 }),
        finding("f4", { line: 2 }),
      ],
      provider,
      source: cachedSource(raw, { maxFileReads: 2 }),
      concurrency: 1,
    });
    const result = await verifyFindings(h.options);
    expect(result.verdicts.map((v) => [v.findingId, v.decision, v.reason])).toEqual([
      ["f1", "kept", expect.stringContaining(MOCK_VERDICT_PREFIX)],
      ["f2", "kept", `${NOT_VERIFIED_PREFIX}the cited code could not be read (source_not_found).`],
      [
        "f3",
        "kept",
        `${NOT_VERIFIED_PREFIX}the run's file-read budget is used up, so the cited code could not be read.`,
      ],
      ["f4", "dropped", expect.stringContaining(MOCK_VERDICT_PREFIX)],
    ]);
    // The cached source served f4's file again without a raw read; only f1 and f4 reached the provider.
    expect(raw.reads).toEqual(["src/a.ts", "src/missing.ts"]);
    expect(provider.requests).toHaveLength(2);
  });

  it("keeps a finding with no file or line without reading or calling", async () => {
    const provider = createMockProvider();
    const source = countingSource(memorySource());
    const result = await verifyFindings(
      harness({
        findings: [finding("f1", { file: null }), finding("f2", { line: null })],
        provider,
        source,
      }).options,
    );
    expect(result.verdicts.map((v) => v.reason)).toEqual([
      `${NOT_VERIFIED_PREFIX}the finding names no file and line to check.`,
      `${NOT_VERIFIED_PREFIX}the finding names no file and line to check.`,
    ]);
    expect(provider.requests).toHaveLength(0);
    expect(source.reads).toHaveLength(0);
  });

  it.each([
    ["BudgetExceededError", () => new BudgetExceededError(1.2, 1)],
    ["CoreError budget_exceeded", () => new CoreError("budget_exceeded", "Eval budget reached.")],
  ])("rethrows %s unchanged and starts no further call", async (_name, makeError) => {
    const error = makeError();
    const provider = createMockProvider({
      script: [
        verdictResponse("kept", "Supported by line 3."),
        () => {
          throw error;
        },
        verdictResponse("kept", "Never asked."),
      ],
    });
    const h = harness({ findings: [finding("f1"), finding("f2"), finding("f3")], provider, concurrency: 1 });
    await expect(verifyFindings(h.options)).rejects.toBe(error);
    expect(provider.requests).toHaveLength(2);
    expect(h.verdictEvents().map((e) => e.findingId)).toEqual(["f1"]);
  });

  it("rethrows an error that is not a CoreError", async () => {
    const error = new TypeError("bug");
    const provider = createMockProvider({
      script: [
        () => {
          throw error;
        },
      ],
    });
    const h = harness({ findings: [finding("f1"), finding("f2")], provider, concurrency: 1 });
    await expect(verifyFindings(h.options)).rejects.toBe(error);
    expect(h.verdictEvents()).toEqual([]);
  });

  it("rethrows a caller abort between calls and starts no further call", async () => {
    const controller = new AbortController();
    const provider = createMockProvider({
      script: [
        () => {
          controller.abort();
          return verdictResponse("kept", "Supported by line 3.");
        },
        verdictResponse("kept", "Never asked."),
      ],
    });
    const h = harness({
      findings: [finding("f1"), finding("f2"), finding("f3")],
      provider,
      signal: controller.signal,
      concurrency: 1,
    });
    const error: unknown = await verifyFindings(h.options).catch((e: unknown) => e);
    expect(controller.signal.aborted).toBe(true);
    expect(error).toBe(controller.signal.reason);
    expect(provider.requests).toHaveLength(1);
    expect(h.verdictEvents().map((e) => e.findingId)).toEqual(["f1"]);
  });

  it("rethrows a caller abort during calls once the calls in flight settle, with no further verdicts", async () => {
    const controller = new AbortController();
    const provider = deferredProvider();
    const findings = Array.from({ length: 6 }, (_, i) => finding(`f${i + 1}`));
    const h = harness({ findings, provider, signal: controller.signal });
    const run = verifyFindings(h.options);
    await waitFor(() => provider.pending.length === 4);
    takePending(provider.pending, "f2").resolve(verdictResponse("kept", "Supported."));
    controller.abort();
    await expect(run).rejects.toBe(controller.signal.reason);
    expect(provider.requests).toHaveLength(4);
    expect(h.verdictEvents()).toEqual([]);
  });

  it("throws an abort that happened before the start, with no events", async () => {
    const controller = new AbortController();
    controller.abort();
    const provider = createMockProvider();
    const h = harness({ findings: [finding("f1")], provider, signal: controller.signal });
    await expect(verifyFindings(h.options)).rejects.toBe(controller.signal.reason);
    expect(h.events).toEqual([]);
    expect(provider.requests).toHaveLength(0);
  });

  it("keeps the rest as 'token budget' once the pool is used up after the first call", async () => {
    const provider = createMockProvider({
      script: [verdictResponse("dropped", "Line 3 is fine.", { inputTokens: 80, outputTokens: 30 })],
    });
    const pool = createTokenPool(100);
    const source = countingSource(memorySource());
    const h = harness({
      findings: [finding("f1"), finding("f2", { file: "src/big.ts", line: 9 }), finding("f3")],
      provider,
      tokenPool: pool,
      source,
      concurrency: 1,
    });
    const result = await verifyFindings(h.options);
    expect(result.verdicts.map((v) => [v.findingId, v.decision, v.reason])).toEqual([
      ["f1", "dropped", "Line 3 is fine."],
      ["f2", "kept", `${NOT_VERIFIED_PREFIX}the run's token budget is used up.`],
      ["f3", "kept", `${NOT_VERIFIED_PREFIX}the run's token budget is used up.`],
    ]);
    expect(result.calls).toBe(1);
    expect(pool.remaining()).toBe(-10);
    // No file is read for a finding that will not be verified.
    expect(source.reads).toEqual(["src/a.ts"]);
  });

  it("re-checks the pool right before each call (calls in flight may spend it while a file is read)", async () => {
    const pool: TokenPool & { checks: number } = {
      checks: 0,
      remaining() {
        this.checks += 1;
        // Before the read: tokens left; right before the call: spent by someone else.
        return this.checks === 1 ? 10 : 0;
      },
      used: () => 0,
      charge: () => undefined,
    };
    const provider = createMockProvider();
    const result = await verifyFindings(harness({ findings: [finding("f1")], provider, tokenPool: pool }).options);
    expect(result.verdicts[0].reason).toBe(`${NOT_VERIFIED_PREFIX}the run's token budget is used up.`);
    expect(provider.requests).toHaveLength(0);
  });

  it("makes no calls and reads nothing when the deadline has already passed", async () => {
    const provider = createMockProvider();
    const source = countingSource(memorySource());
    const h = harness({
      findings: [finding("f1"), finding("f2")],
      provider,
      source,
      now: () => 5_000,
      deadlineAt: 5_000,
    });
    const result = await verifyFindings(h.options);
    expect(result.verdicts.map((v) => [v.decision, v.reason])).toEqual([
      ["kept", `${NOT_VERIFIED_PREFIX}the run's time limit was reached.`],
      ["kept", `${NOT_VERIFIED_PREFIX}the run's time limit was reached.`],
    ]);
    expect(h.events[0]).toMatchObject({ type: "step_started", label: "Verifying 2 findings" });
    expect(provider.requests).toHaveLength(0);
    expect(source.reads).toHaveLength(0);
  });

  it("keeps a finding whose call is cut off by the deadline, then starts no further call", async () => {
    let clock = 0;
    const provider = deferredProvider();
    const h = harness({
      findings: [finding("f1"), finding("f2")],
      provider,
      now: () => clock,
      deadlineAt: 20,
      concurrency: 1,
    });
    const run = verifyFindings(h.options);
    await waitFor(() => provider.pending.length === 1);
    // The real timer aborts the pending call after 20 ms; the fake clock then reads past the deadline.
    clock = 25;
    const result = await run;
    expect(result.verdicts.map((v) => [v.findingId, v.decision, v.reason])).toEqual([
      ["f1", "kept", `${NOT_VERIFIED_PREFIX}the run's time limit was reached.`],
      ["f2", "kept", `${NOT_VERIFIED_PREFIX}the run's time limit was reached.`],
    ]);
    expect(provider.requests).toHaveLength(1);
  });

  it("fences the finding and a bounded excerpt, with only that finding in each request", async () => {
    const provider = createMockProvider();
    const findings = [
      finding("f1", { file: "src/big.ts", line: 50, endLine: 52, category: "bug" }),
      finding("f2", { file: "src/big.ts", line: 3, category: "bug" }),
    ];
    await verifyFindings(harness({ findings, provider }).options);
    expect(provider.requests).toHaveLength(2);

    const prompts = provider.requests.map(promptOf);
    const p1 = prompts.find((p) => p.includes("Issue text of f1:"));
    const p2 = prompts.find((p) => p.includes("Issue text of f2:"));
    if (p1 === undefined || p2 === undefined) throw new Error("missing prompts");

    // Each finding sits inside its own untrusted_finding fence; the other finding appears nowhere.
    expect(fenceBody(p1, UNTRUSTED_FINDING_TAG).body).toContain("Issue text of f1:");
    expect(p1).not.toContain("f2");
    expect(fenceBody(p2, UNTRUSTED_FINDING_TAG).body).toContain("Issue text of f2:");
    expect(p2).not.toContain("Issue text of f1");
    expect(p1).not.toContain('"id"');

    // Excerpt: the cited lines +-20, clamped to the file, inside the code fence.
    const code1 = fenceBody(p1, UNTRUSTED_CODE_TAG);
    expect(code1.open).toBe('<untrusted_code path="src/big.ts" lines="30-72">');
    expect(code1.body).toContain("const line30 = 30;");
    expect(code1.body).toContain("const line72 = 72;");
    expect(code1.body).not.toContain("const line29 = 29;");
    expect(code1.body).not.toContain("const line73 = 73;");
    expect(fenceBody(p2, UNTRUSTED_CODE_TAG).open).toBe('<untrusted_code path="src/big.ts" lines="1-23">');

    // The file's diff hunk near the cited lines (f1) or the "No diff" line (f2, far from the hunk).
    expect(fenceBody(p1, UNTRUSTED_DIFF_TAG).body.trimEnd()).toBe(BIG_PATCH);
    expect(p2).not.toContain(`<${UNTRUSTED_DIFF_TAG}`);
    expect(p2).toContain("No diff:");

    // No code or finding text outside the fences.
    const outside = p1
      .replace(/<untrusted_finding>[\s\S]*?<\/untrusted_finding>/, "")
      .replace(/<untrusted_code[^>]*>[\s\S]*?<\/untrusted_code>/, "")
      .replace(/<untrusted_diff[^>]*>[\s\S]*?<\/untrusted_diff>/, "");
    expect(outside).not.toContain("Issue text");
    expect(outside).not.toContain("const line");
  });

  it("verifies through a whole-repository source (no diff at all)", async () => {
    const provider = createMockProvider();
    const result = await verifyFindings(
      harness({ findings: [finding("f1")], provider, source: memorySource(null) }).options,
    );
    expect(result.verdicts[0].decision).toBe("kept");
    expect(promptOf(provider.requests[0])).toContain("No diff:");
  });

  it("rejects an invalid concurrency, maxOutputTokens or deadline before any event", async () => {
    for (const bad of [
      { concurrency: 0 },
      { concurrency: 1.5 },
      { maxOutputTokens: 0 },
      { maxOutputTokens: Number.NaN },
      { deadlineAt: Number.NaN },
    ]) {
      const h = harness({ findings: [finding("f1")], ...bad });
      await expect(verifyFindings(h.options)).rejects.toThrow(RangeError);
      expect(h.events).toEqual([]);
    }
  });

  it("emits only schema-valid verdicts whose reasons fit the event bound", async () => {
    const reason = "x".repeat(500);
    const provider = createMockProvider({ script: [verdictResponse("kept", `  ${reason}  `)] });
    const h = harness({ findings: [finding("f1")], provider });
    const result = await verifyFindings(h.options);
    expect(result.verdicts[0].reason).toBe(reason);
    expect(h.verdictEvents()[0].reason).toBe(reason);
  });

  it("returns the provider's model only once a response was received", async () => {
    const provider = createMockProvider({ script: [verdictResponse("kept", "Supported by line 3.")] });
    const served = await verifyFindings(
      harness({ findings: [finding("f1")], provider: wrapModel(provider, "served-model") }).options,
    );
    expect(served.model).toBe("served-model");

    const none = await verifyFindings(
      harness({ findings: [finding("f1")], provider: createMockProvider(), tokenPool: createTokenPool(0) }).options,
    );
    expect(none.model).toBeNull();
    expect(none.calls).toBe(0);
  });
});

/** A provider that forwards to `inner` and reports `model` as the serving model. */
function wrapModel(inner: LLMProvider, model: string): LLMProvider {
  return {
    id: inner.id,
    model: inner.model,
    simulated: inner.simulated,
    chat: async (req, opts) => ({ ...(await inner.chat(req, opts)), model }),
    stream: (req, opts) => inner.stream(req, opts),
  };
}
