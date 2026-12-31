import { describe, expect, it } from "vitest";

import { InputError, OutputValidationError, ProviderError } from "../errors";
import { RunEventSchema, type RunEvent } from "../events";
import { createMockProvider, mockTextResponse } from "../llm/mock";
import { costUsd, getModelPrice } from "../llm/pricing";
import type { LLMProvider } from "../llm/types";
import { buildReviewSystemPrompt } from "./prompt";
import { REVIEW_RESULT_FORMAT_NAME, REVIEW_STEP_ID, reviewCode } from "./review-code";
import { type ReviewResult, ReviewResultSchema } from "./schema";
import { MAX_FINDING_TITLE_CHARS } from "./title";

const VALID_RESULT: ReviewResult = {
  summary: "Two issues found.",
  overallScore: 6,
  findings: [
    {
      category: "security",
      severity: "critical",
      file: null,
      line: 2,
      endLine: null,
      issue: "SQL built by string concatenation.",
      suggestion: "Use a parameterised query.",
      fixedCode: "cursor.execute('SELECT * FROM t WHERE id = %s', (id,))",
    },
    {
      category: "best_practice",
      severity: "info",
      file: null,
      line: null,
      endLine: null,
      issue: "Missing docstring.",
      suggestion: "Document the function.",
      fixedCode: null,
    },
  ],
  improvedCode: null,
};

const INPUT = { code: "def get(id):\n    q = 'SELECT * FROM t WHERE id=' + id\n", language: "python" };

function collect(): { events: RunEvent[]; sink: (event: RunEvent) => void } {
  const events: RunEvent[] = [];
  return { events, sink: (event) => events.push(event) };
}

function expectValidStream(events: RunEvent[], runId: string): void {
  events.forEach((event, index) => {
    expect(RunEventSchema.parse(event)).toEqual(event);
    expect(event.runId).toBe(runId);
    expect(event.seq).toBe(index);
  });
}

describe("reviewCode", () => {
  it("returns the validated result with finding ids and emits step_started, findings, done", async () => {
    const provider = createMockProvider({
      script: [mockTextResponse(JSON.stringify(VALID_RESULT), { usage: { inputTokens: 100, outputTokens: 40 } })],
    });
    const { events, sink } = collect();

    const outcome = await reviewCode(INPUT, { provider, emit: sink, runId: "run-1" });

    expect(outcome).toMatchObject({
      runId: "run-1",
      usage: { inputTokens: 100, outputTokens: 40 },
      provider: "mock",
      model: "mock-1",
      simulated: true,
    });
    expect(outcome.durationMs).toBeGreaterThanOrEqual(0);
    expect(outcome.result).toEqual({
      ...VALID_RESULT,
      findings: VALID_RESULT.findings.map((finding, index) => ({ ...finding, id: `f${index + 1}` })),
    });

    expectValidStream(events, "run-1");
    expect(events.map((event) => event.type)).toEqual(["step_started", "finding", "finding", "done"]);
    expect(events[0]).toMatchObject({ type: "step_started", stepId: REVIEW_STEP_ID, kind: "review" });
    expect(events[1]).toMatchObject({ type: "finding", finding: { id: "f1", category: "security", line: 2 } });
    expect(events[2]).toMatchObject({ type: "finding", finding: { id: "f2", category: "best_practice" } });
    expect(events[3]).toMatchObject({
      type: "done",
      summary: VALID_RESULT.summary,
      overallScore: 6,
      findingCount: 2,
      usage: { inputTokens: 100, outputTokens: 40 },
      provider: "mock",
      model: "mock-1",
      simulated: true,
      durationMs: outcome.durationMs,
    });
  });

  it("sends the system prompt, the fenced code and the structured-output schema to the provider", async () => {
    const provider = createMockProvider({ script: [mockTextResponse(JSON.stringify(VALID_RESULT))] });

    await reviewCode(INPUT, { provider });

    expect(provider.requests).toHaveLength(1);
    const [req] = provider.requests;
    expect(req.system).toBe(buildReviewSystemPrompt());
    expect(req.responseFormat).toEqual({ name: REVIEW_RESULT_FORMAT_NAME, schema: ReviewResultSchema });
    expect(req.messages).toHaveLength(1);
    expect(req.messages[0].role).toBe("user");
    expect(req.messages[0].content).toContain(`<untrusted_code language="python">\n${INPUT.code}\n</untrusted_code>`);
  });

  it("runs end to end on the default (heuristic) Mock provider", async () => {
    const provider = createMockProvider();
    const { events, sink } = collect();

    const outcome = await reviewCode({ code: "var total = eval(input);\n", language: "javascript" }, { provider, emit: sink });

    expect(outcome.simulated).toBe(true);
    expect(outcome.result.summary).toMatch(/^Simulated review/);
    expect(outcome.result.findings.length).toBeGreaterThan(0);
    expect(outcome.result.findings.map((finding) => finding.id)).toEqual(
      outcome.result.findings.map((_, index) => `f${index + 1}`),
    );
    expect(outcome.runId).toMatch(/^[0-9a-f-]{36}$/);
    expectValidStream(events, outcome.runId);
    expect(events.at(-1)).toMatchObject({ type: "done", findingCount: outcome.result.findings.length });
  });

  it("repairs an invalid first response once and sums usage across attempts", async () => {
    const invalid = { ...VALID_RESULT, overallScore: 11 };
    const provider = createMockProvider({
      script: [
        mockTextResponse(JSON.stringify(invalid), { usage: { inputTokens: 100, outputTokens: 40 } }),
        mockTextResponse(JSON.stringify(VALID_RESULT), { usage: { inputTokens: 150, outputTokens: 45 } }),
      ],
    });
    const { events, sink } = collect();

    const outcome = await reviewCode(INPUT, { provider, emit: sink, runId: "run-2" });

    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1].messages.at(-1)?.content).toContain("overallScore");
    expect(outcome.usage).toEqual({ inputTokens: 250, outputTokens: 85 });
    expect(outcome.result.overallScore).toBe(6);
    expectValidStream(events, "run-2");
    expect(events.map((event) => event.type)).toEqual(["step_started", "finding", "finding", "done"]);
    expect(events.at(-1)).toMatchObject({ type: "done", usage: { inputTokens: 250, outputTokens: 85 } });
  });

  it("emits only an error event and throws InputError when the input is invalid", async () => {
    const provider = createMockProvider({ script: [] });
    const { events, sink } = collect();

    const error = await reviewCode({ code: "   \n", language: "python" }, { provider, emit: sink, runId: "run-3" }).catch(
      (err: unknown) => err,
    );

    expect(error).toBeInstanceOf(InputError);
    expect((error as InputError).message).toBe("Code cannot be empty");
    expect((error as InputError).issues).toEqual(["code: Code cannot be empty"]);
    expect(provider.requests).toHaveLength(0);
    expectValidStream(events, "run-3");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", code: "input_error", message: "Code cannot be empty", retryable: false });
  });

  it.each([
    ["an unsupported language", { code: "x", language: "cobol" }],
    ["oversized code", { code: "x".repeat(10_001), language: "python" }],
    ["a non-object", null],
  ])("rejects %s", async (_label, input) => {
    const { events, sink } = collect();
    await expect(reviewCode(input, { provider: createMockProvider({ script: [] }), emit: sink })).rejects.toBeInstanceOf(
      InputError,
    );
    expect(events.map((event) => event.type)).toEqual(["error"]);
  });

  it("emits step_started then error and rethrows when the output is still invalid after the repair", async () => {
    const provider = createMockProvider({ script: [mockTextResponse("not json"), mockTextResponse("{}")] });
    const { events, sink } = collect();

    await expect(reviewCode(INPUT, { provider, emit: sink, runId: "run-4" })).rejects.toBeInstanceOf(
      OutputValidationError,
    );

    expectValidStream(events, "run-4");
    expect(events.map((event) => event.type)).toEqual(["step_started", "error"]);
    expect(events[1]).toMatchObject({ type: "error", code: "output_validation_error", retryable: false });
  });

  it("reports provider errors with their code and retryability", async () => {
    const provider = createMockProvider({
      script: [
        () => {
          throw new ProviderError("rate_limit");
        },
      ],
    });
    const { events, sink } = collect();

    await expect(reviewCode(INPUT, { provider, emit: sink })).rejects.toBeInstanceOf(ProviderError);

    expect(events.at(-1)).toMatchObject({ type: "error", code: "provider_rate_limit", retryable: true });
  });

  it("does not let a throwing sink break the review", async () => {
    const provider = createMockProvider({ script: [mockTextResponse(JSON.stringify(VALID_RESULT))] });

    const outcome = await reviewCode(INPUT, {
      provider,
      emit: () => {
        throw new Error("stream closed");
      },
    });

    expect(outcome.result.findings).toHaveLength(2);
  });

  it("forwards the abort signal to the provider", async () => {
    const provider = createMockProvider({ script: [mockTextResponse(JSON.stringify(VALID_RESULT))] });
    const controller = new AbortController();
    controller.abort();
    const { events, sink } = collect();

    await expect(reviewCode(INPUT, { provider, emit: sink, signal: controller.signal })).rejects.toThrow();

    expect(events.map((event) => event.type)).toEqual(["step_started", "error"]);
    expect(events[1]).toMatchObject({ code: "internal_error" });
  });
});

describe("reviewCode: titles", () => {
  /** `VALID_RESULT` with its first finding changed, as a model would send it. */
  async function firstFinding(extra: Record<string, unknown>) {
    const [first, ...rest] = VALID_RESULT.findings;
    const provider = createMockProvider({
      script: [mockTextResponse(JSON.stringify({ ...VALID_RESULT, findings: [{ ...first, ...extra }, ...rest] }))],
    });
    const { events, sink } = collect();
    const outcome = await reviewCode(INPUT, { provider, emit: sink, runId: "run-title" });
    // One request: a bad title is never a reason to ask the model again.
    expect(provider.requests).toHaveLength(1);
    expectValidStream(events, "run-title");
    expect(events[1]).toMatchObject({ type: "finding", finding: outcome.result.findings[0] });
    return outcome.result.findings[0];
  }

  it("cleans the title the model gave", async () => {
    expect((await firstFinding({ title: "# SQL is built\nfrom strings." })).title).toBe("SQL is built from strings");
  });

  it("shortens a title that is too long", async () => {
    const { title = "" } = await firstFinding({ title: "word ".repeat(1_000) });
    expect(title.length).toBeLessThanOrEqual(MAX_FINDING_TITLE_CHARS);
    expect(title.endsWith("\u2026")).toBe(true);
  });

  it.each([
    ["missing", {}],
    ["null", { title: null }],
    ["blank", { title: "  " }],
    ["a number", { title: 7 }],
    ["an object", { title: { a: 1 } }],
  ])("leaves the title out when it is %s", async (_name, extra) => {
    expect(await firstFinding(extra)).toStrictEqual({ ...VALID_RESULT.findings[0], id: "f1" });
  });
});

describe("reviewCode: cost", () => {
  const usage = { inputTokens: 3_000, outputTokens: 500 };

  async function review(provider: LLMProvider) {
    const { events, sink } = collect();
    const outcome = await reviewCode(INPUT, { provider, emit: sink, runId: "run-cost" });
    expectValidStream(events, "run-cost");
    return { outcome, done: events.at(-1) };
  }

  function provider(id: LLMProvider["id"], model: string, simulated = false): LLMProvider {
    const mock = createMockProvider({ script: [mockTextResponse(JSON.stringify(VALID_RESULT), { model, usage })] });
    return { id, model, simulated, chat: mock.chat, stream: mock.stream };
  }

  it("states what a review with a known price cost, in the outcome and on done", async () => {
    const price = getModelPrice("openai", "gpt-5");
    if (price === null) throw new Error("no price for the model under test");
    const { outcome, done } = await review(provider("openai", "gpt-5"));
    expect(outcome.costUsd).toBeCloseTo(costUsd(usage, price), 6);
    expect(done).toMatchObject({ type: "done", costUsd: outcome.costUsd });
  });

  it.each([
    ["an unknown model", provider("anthropic", "unpriced-model")],
    ["a simulated provider", provider("openai", "gpt-5", true)],
    ["the Mock provider", createMockProvider()],
  ])("leaves the cost out for %s", async (_name, given) => {
    const { outcome, done } = await review(given);
    expect(outcome).not.toHaveProperty("costUsd");
    expect(done).not.toHaveProperty("costUsd");
  });
});
