import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { runAgentReview } from "../agent/run-agent";
import { HARD_AGENT_LIMITS } from "../agent/types";
import { ConfigError, CoreError, ProviderError, toErrorInfo } from "../errors";
import type { RunEvent } from "../events";
import { createMockProvider, estimateTokens, MOCK_MODEL, mockTextResponse, type MockScriptEntry } from "../llm/mock";
import { serializeRequest } from "../llm/mock-agent";
import { costUsd, getModelPrice, type ModelPrice } from "../llm/pricing";
import type { ChatOptions, ChatRequest, ChatResponse, LLMProvider, Message, StreamEvent } from "../llm/types";
import { createMemorySource } from "../source/memory";
import type { ChangedFile, CodeSource } from "../source/types";
import {
  BUDGET_EXCEEDED_MESSAGE,
  BudgetExceededError,
  createBudgetedProvider,
  DEFAULT_EVAL_BUDGET_USD,
  estimateRequestTokens,
  isBudgetExceededError,
  parseEvalBudgetUsd,
  worstCaseCallUsd,
} from "./budget";

/** $1,000 per million tokens on every rate: makes small requests cost real money in tests. */
const FAKE_PRICE: ModelPrice = {
  provider: "anthropic",
  model: "claude-test",
  inputPerMTok: 1_000,
  outputPerMTok: 1_000,
  cacheReadPerMTok: 1_000,
  cacheWritePerMTok: 1_000,
  asOf: "2026-12-10",
  source: "test price",
};

function mockPrice(): ModelPrice {
  const price = getModelPrice("mock", MOCK_MODEL);
  if (!price) throw new Error("no mock price");
  return price;
}

const A_TS = [
  "export function run(input: string) {",
  "  if (input == 'x') {",
  "    return eval(input);",
  "  }",
  "  return input;",
  "}",
  "",
].join("\n");

const CHANGED: ChangedFile[] = [
  {
    path: "src/a.ts",
    previousPath: null,
    status: "modified",
    additions: 1,
    deletions: 1,
    patch: [
      "@@ -1,4 +1,4 @@",
      " export function run(input: string) {",
      "-  if (input === 'x') {",
      "+  if (input == 'x') {",
    ].join("\n"),
  },
];

function prSource(): CodeSource {
  return createMemorySource({
    info: { label: "acme/app#7", title: "Loosen the input check", kind: "github_pr" },
    files: { "src/a.ts": A_TS, "README.md": "# Demo\n" },
    changedFiles: CHANGED,
  });
}

/** A scripted reply whose usage is the Mock's own estimate for the request (chars / 4 in, chars / 4 out). */
function meteredReply(text: string): MockScriptEntry {
  return (req) =>
    mockTextResponse(text, {
      usage: { inputTokens: estimateTokens(serializeRequest(req)), outputTokens: estimateTokens(text) },
    });
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

/** Runs a default-policy Mock agent review (no budget) and returns the requests the Mock received. */
async function unbudgetedAgentRequests(): Promise<readonly ChatRequest[]> {
  const mock = createMockProvider();
  await runAgentReview({ provider: mock, source: prSource() });
  return mock.requests;
}

describe("parseEvalBudgetUsd", () => {
  it.each([
    [undefined, DEFAULT_EVAL_BUDGET_USD],
    ["", DEFAULT_EVAL_BUDGET_USD],
    ["   ", DEFAULT_EVAL_BUDGET_USD],
    ["5", 5],
    ["2.50", 2.5],
    [" 3 ", 3],
    ["0.01", 0.01],
    ["10", 10],
    ["250", 250],
  ])("%j -> %d", (raw, expected) => {
    expect(parseEvalBudgetUsd(raw)).toBe(expected);
  });

  it("defaults to 10 USD", () => {
    expect(DEFAULT_EVAL_BUDGET_USD).toBe(10);
  });

  it.each([
    "0",
    "0.0",
    "-1",
    "-0.5",
    "abc",
    "Infinity",
    "-Infinity",
    "NaN",
    "1e999",
    "1e3",
    "9".repeat(400),
    "+5",
    "0x10",
    "1,5",
    "1_000",
    "$5",
    "5 USD",
    ".5",
    "5.",
  ])("rejects %j with a ConfigError naming EVAL_BUDGET_USD (fails closed)", (raw) => {
    let thrown: unknown = null;
    try {
      parseEvalBudgetUsd(raw);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConfigError);
    expect((thrown as ConfigError).code).toBe("config_error");
    expect((thrown as ConfigError).message).toContain("EVAL_BUDGET_USD");
  });

  it("does not echo the rejected value", () => {
    expect(() => parseEvalBudgetUsd("not-a-budget-value")).toThrow(ConfigError);
    try {
      parseEvalBudgetUsd("not-a-budget-value");
    } catch (error) {
      expect((error as Error).message).not.toContain("not-a-budget-value");
    }
  });
});

describe("estimateRequestTokens", () => {
  it("is ceil(UTF-8 bytes / 2) of the serialised request", () => {
    expect(estimateRequestTokens({ messages: [] })).toBe(Math.ceil('{"messages":[]}'.length / 2));
  });

  it("counts UTF-8 bytes, not characters", () => {
    const text = "é".repeat(1_000); // 2 bytes each
    const estimate = estimateRequestTokens({ messages: [{ role: "user", content: text }] });
    expect(estimate).toBeGreaterThanOrEqual(1_000);
    expect(estimate).toBeGreaterThan(estimateTokens(text) * 2);
  });

  it("is at least the Mock's chars/4 estimate and grows with the history of an agent run", async () => {
    const requests = await unbudgetedAgentRequests();
    expect(requests.length).toBeGreaterThanOrEqual(3);
    let previous = 0;
    for (const req of requests) {
      const estimate = estimateRequestTokens(req);
      expect(estimate).toBeGreaterThanOrEqual(estimateTokens(serializeRequest(req)));
      expect(estimate).toBeGreaterThan(previous);
      previous = estimate;
    }
  });

  it("counts providerMeta, tool schemas and the response format", () => {
    const base: ChatRequest = { system: "Review.", messages: [{ role: "user", content: "Hi" }] };
    const baseline = estimateRequestTokens(base);

    const meta = "m".repeat(2_000);
    const withMeta: ChatRequest = {
      ...base,
      messages: [...base.messages, { role: "assistant", content: [], providerMeta: [{ type: "thinking", meta }] }],
    };
    expect(estimateRequestTokens(withMeta) - baseline).toBeGreaterThanOrEqual(1_000);

    const longName = "p".repeat(800);
    const withTool: ChatRequest = {
      ...base,
      tools: [{ name: "lookup", description: "Looks up.", inputSchema: z.object({ [longName]: z.string() }) }],
    };
    // The property name appears in both `properties` and `required` of the JSON Schema.
    expect(estimateRequestTokens(withTool) - baseline).toBeGreaterThanOrEqual(800);

    const withFormat: ChatRequest = {
      ...base,
      responseFormat: { name: "result", schema: z.object({ [longName]: z.number() }) },
    };
    expect(estimateRequestTokens(withFormat) - baseline).toBeGreaterThanOrEqual(800);
  });
});

describe("worstCaseCallUsd", () => {
  const price: ModelPrice = {
    ...FAKE_PRICE,
    inputPerMTok: 3,
    outputPerMTok: 15,
    cacheReadPerMTok: 0.3,
    cacheWritePerMTok: 3.75,
  };
  const req: ChatRequest = { system: "Review.", messages: [{ role: "user", content: "x".repeat(5_000) }] };

  it("prices the estimate at the highest input-side rate and maxTokens at the output rate", () => {
    const expected = (estimateRequestTokens(req) * 3.75 + 1_000 * 15) / 1_000_000;
    expect(worstCaseCallUsd({ ...req, maxTokens: 1_000 }, price)).toBeCloseTo(expected, 12);
  });

  it("assumes the hard per-turn output cap when maxTokens is unset", () => {
    const expected = (estimateRequestTokens(req) * 3.75 + HARD_AGENT_LIMITS.maxOutputTokensPerTurn * 15) / 1_000_000;
    expect(worstCaseCallUsd(req, price)).toBeCloseTo(expected, 12);
  });

  it("is 0 at the mock price", () => {
    expect(worstCaseCallUsd(req, mockPrice())).toBe(0);
  });
});

describe("BudgetExceededError", () => {
  it("is a non-retryable CoreError with a fixed message and the amounts", () => {
    const error = new BudgetExceededError(4.5, 5);
    expect(error).toBeInstanceOf(CoreError);
    expect(error.name).toBe("BudgetExceededError");
    expect(error.code).toBe("budget_exceeded");
    expect(error.retryable).toBe(false);
    expect(error.message).toBe("Eval budget reached: the next model call could exceed EVAL_BUDGET_USD.");
    expect(error.message).toBe(BUDGET_EXCEEDED_MESSAGE);
    expect(error.spentUsd).toBe(4.5);
    expect(error.budgetUsd).toBe(5);
    expect(toErrorInfo(error)).toEqual({ code: "budget_exceeded", message: BUDGET_EXCEEDED_MESSAGE, retryable: false });
  });

  it("isBudgetExceededError narrows only budget errors", () => {
    expect(isBudgetExceededError(new BudgetExceededError(0, 1))).toBe(true);
    expect(isBudgetExceededError(new ProviderError("rate_limit"))).toBe(false);
    expect(isBudgetExceededError(new Error(BUDGET_EXCEEDED_MESSAGE))).toBe(false);
    expect(isBudgetExceededError(null)).toBe(false);
  });
});

describe("createBudgetedProvider", () => {
  it("keeps the wrapped provider's id, model and simulated flag", () => {
    const mock = createMockProvider();
    const { provider } = createBudgetedProvider(mock, { price: mockPrice(), budgetUsd: 1 });
    expect(provider).toMatchObject({ id: "mock", model: MOCK_MODEL, simulated: true });

    const live: LLMProvider = {
      id: "anthropic",
      model: "claude-opus-5-5",
      simulated: false,
      chat: () => Promise.reject(new Error("unused")),
      stream: () => emptyStream(),
    };
    const wrapped = createBudgetedProvider(live, { price: FAKE_PRICE, budgetUsd: 1 }).provider;
    expect(wrapped).toMatchObject({ id: "anthropic", model: "claude-opus-5-5", simulated: false });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("rejects a budget of %d", (budgetUsd) => {
    expect(() => createBudgetedProvider(createMockProvider(), { price: FAKE_PRICE, budgetUsd })).toThrow(ConfigError);
  });

  it("stops calls before spend could pass the cap and meters exactly what the responses cost", async () => {
    const budgetUsd = 5;
    const mock = createMockProvider({ script: Array.from({ length: 100 }, () => meteredReply("Noted. ".repeat(20))) });
    const chatSpy = vi.spyOn(mock, "chat");
    const budgeted = createBudgetedProvider(mock, { price: FAKE_PRICE, budgetUsd });

    const messages: Message[] = [];
    const costs: number[] = [];
    let refused: unknown = null;
    for (let turn = 0; turn < 100 && refused === null; turn++) {
      messages.push({ role: "user", content: `Turn ${turn}:\n${"some context line\n".repeat(40)}` });
      const req: ChatRequest = { system: "You review code.", messages: [...messages], maxTokens: 200 };
      const before = budgeted.spentUsd();
      const worstCase = worstCaseCallUsd(req, FAKE_PRICE);
      try {
        const response = await budgeted.provider.chat(req);
        expect(before + worstCase).toBeLessThanOrEqual(budgetUsd);
        costs.push(costUsd(response.usage, FAKE_PRICE));
        messages.push(response.message);
      } catch (error) {
        refused = error;
        // Refused only when the worst case could really pass the cap.
        expect(before + worstCase).toBeGreaterThan(budgetUsd);
        expect(isBudgetExceededError(error)).toBe(true);
        expect(error).toMatchObject({ spentUsd: before, budgetUsd });
      }
      expect(budgeted.spentUsd()).toBeLessThanOrEqual(budgetUsd);
    }

    expect(refused).toBeInstanceOf(BudgetExceededError);
    expect(costs.length).toBeGreaterThanOrEqual(3);
    // The refused call never reached the wrapped provider.
    expect(chatSpy).toHaveBeenCalledTimes(costs.length);
    expect(mock.requests).toHaveLength(costs.length);
    expect(budgeted.calls()).toBe(costs.length);
    expect(budgeted.spentUsd()).toBe(costs.reduce((sum, cost) => sum + cost, 0));
    expect(budgeted.spentUsd()).toBeGreaterThan(0);

    // Refusal is sticky while nothing changes: the same request is refused again without reaching the Mock.
    await expect(
      budgeted.provider.chat({ system: "You review code.", messages: [...messages], maxTokens: 200 }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(chatSpy).toHaveBeenCalledTimes(costs.length);
  });

  it("never refuses at the mock price", async () => {
    const script = Array.from({ length: 30 }, () =>
      mockTextResponse("ok", { usage: { inputTokens: 1_000_000, outputTokens: 100_000, cacheWriteTokens: 50_000 } }),
    );
    const mock = createMockProvider({ script });
    const budgeted = createBudgetedProvider(mock, { price: mockPrice(), budgetUsd: 0.000001 });
    const req: ChatRequest = { messages: [{ role: "user", content: "x".repeat(200_000) }] };
    for (let i = 0; i < 15; i++) await budgeted.provider.chat(req);
    for (let i = 0; i < 15; i++) await collect(budgeted.provider.stream(req));
    expect(budgeted.calls()).toBe(30);
    expect(budgeted.spentUsd()).toBe(0);
  });

  it("lets a full Mock agent review run at the mock price and the default budget", async () => {
    const mock = createMockProvider();
    const budgeted = createBudgetedProvider(mock, { price: mockPrice(), budgetUsd: DEFAULT_EVAL_BUDGET_USD });
    const events: RunEvent[] = [];
    const outcome = await runAgentReview({
      provider: budgeted.provider,
      source: prSource(),
      emit: (event) => events.push(event),
    });
    expect(outcome.stopReason).toBe("finished");
    expect(outcome.simulated).toBe(true);
    expect(events.at(-1)?.type).toBe("done");
    expect(budgeted.calls()).toBe(mock.requests.length);
    expect(budgeted.spentUsd()).toBe(0);
  });

  it("propagates errors from the wrapped provider unchanged, without metering or retrying", async () => {
    const failure = new ProviderError("overloaded");
    const mock = createMockProvider({
      script: [
        () => {
          throw failure;
        },
        mockTextResponse("ok", { usage: { inputTokens: 10, outputTokens: 5 } }),
      ],
    });
    const budgeted = createBudgetedProvider(mock, { price: FAKE_PRICE, budgetUsd: 100 });
    const req: ChatRequest = { messages: [{ role: "user", content: "Hi" }], maxTokens: 100 };

    await expect(budgeted.provider.chat(req)).rejects.toBe(failure);
    expect(mock.requests).toHaveLength(1);
    expect(budgeted.calls()).toBe(1);
    expect(budgeted.spentUsd()).toBe(0);

    // The failed call's reservation is released: the next call goes through and is metered.
    const response = await budgeted.provider.chat(req);
    expect(budgeted.spentUsd()).toBe(costUsd(response.usage, FAKE_PRICE));
    expect(budgeted.calls()).toBe(2);
  });

  it("propagates stream errors unchanged", async () => {
    const failure = new ProviderError("rate_limit");
    const mock = createMockProvider({
      script: [
        () => {
          throw failure;
        },
      ],
    });
    const budgeted = createBudgetedProvider(mock, { price: FAKE_PRICE, budgetUsd: 100 });
    await expect(collect(budgeted.provider.stream({ messages: [], maxTokens: 10 }))).rejects.toBe(failure);
    expect(budgeted.calls()).toBe(1);
    expect(budgeted.spentUsd()).toBe(0);
  });

  it("streams events through unchanged and meters the final usage", async () => {
    const usage = { inputTokens: 120, outputTokens: 30, cacheReadTokens: 7 };
    const reply = (): ChatResponse => mockTextResponse("Looks fine to me overall.", { usage });
    const req: ChatRequest = { messages: [{ role: "user", content: "Review this." }], maxTokens: 100 };
    const expected = await collect(createMockProvider({ script: [reply()] }).stream(req));

    const budgeted = createBudgetedProvider(createMockProvider({ script: [reply()] }), {
      price: FAKE_PRICE,
      budgetUsd: 10,
    });
    const events = await collect(budgeted.provider.stream(req));
    expect(events).toEqual(expected);
    expect(events.filter((event) => event.type === "text_delta").length).toBeGreaterThan(1);
    expect(budgeted.spentUsd()).toBe(costUsd(reply().usage, FAKE_PRICE));
    expect(budgeted.calls()).toBe(1);
  });

  it("refuses a stream before it reaches the wrapped provider", async () => {
    const mock = createMockProvider({ script: [mockTextResponse("unused")] });
    const streamSpy = vi.spyOn(mock, "stream");
    const budgeted = createBudgetedProvider(mock, { price: FAKE_PRICE, budgetUsd: 0.01 });
    const req: ChatRequest = { messages: [{ role: "user", content: "x".repeat(1_000) }], maxTokens: 100 };
    expect(worstCaseCallUsd(req, FAKE_PRICE)).toBeGreaterThan(0.01);

    await expect(collect(budgeted.provider.stream(req))).rejects.toBeInstanceOf(BudgetExceededError);
    expect(streamSpy).not.toHaveBeenCalled();
    expect(mock.requests).toHaveLength(0);
    expect(budgeted.calls()).toBe(0);
  });

  it("reserves the worst case of calls in flight, so concurrent calls cannot pass the cap together", async () => {
    const req: ChatRequest = { messages: [{ role: "user", content: "Hi" }], maxTokens: 100 };
    const worstCase = worstCaseCallUsd(req, FAKE_PRICE);
    let openGate = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const response = mockTextResponse("ok", { usage: { inputTokens: 1, outputTokens: 1 } });
    const inner: LLMProvider = {
      id: "anthropic",
      model: "claude-test",
      simulated: false,
      chat: vi.fn(async () => {
        await gate;
        return response;
      }),
      stream: () => emptyStream(),
    };
    // Room for one worst case, not two.
    const budgeted = createBudgetedProvider(inner, { price: FAKE_PRICE, budgetUsd: worstCase * 1.5 });

    const first = budgeted.provider.chat(req);
    await expect(budgeted.provider.chat(req)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(inner.chat).toHaveBeenCalledTimes(1);

    openGate();
    await first;
    expect(budgeted.spentUsd()).toBe(costUsd(response.usage, FAKE_PRICE));
    // Once the first call settled, its reservation is replaced by its (much smaller) metered cost.
    await budgeted.provider.chat(req);
    expect(inner.chat).toHaveBeenCalledTimes(2);
  });

  it("keeps the worst case of an aborted call (possibly billed, never metered) counted against the cap", async () => {
    const req: ChatRequest = { messages: [{ role: "user", content: "Hi" }], maxTokens: 100 };
    const worstCase = worstCaseCallUsd(req, FAKE_PRICE);
    const response = mockTextResponse("ok", { usage: { inputTokens: 1, outputTokens: 1 } });
    const inner: LLMProvider = {
      id: "anthropic",
      model: "claude-test",
      simulated: false,
      chat: vi.fn(
        (_req: ChatRequest, opts?: ChatOptions) =>
          new Promise<ChatResponse>((resolve, reject) => {
            if (!opts?.signal) return resolve(response);
            opts.signal.addEventListener("abort", () => reject(opts.signal?.reason), { once: true });
          }),
      ),
      stream: () => emptyStream(),
    };
    // Room for one worst case, not two.
    const budgeted = createBudgetedProvider(inner, { price: FAKE_PRICE, budgetUsd: worstCase * 1.5 });

    const controller = new AbortController();
    const aborted = budgeted.provider.chat(req, { signal: controller.signal });
    controller.abort(new Error("deadline"));
    await expect(aborted).rejects.toThrow("deadline");
    expect(budgeted.spentUsd()).toBe(0);

    await expect(budgeted.provider.chat(req)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(inner.chat).toHaveBeenCalledTimes(1);
  });

  it("keeps the worst case of a stream closed before its response counted against the cap", async () => {
    const req: ChatRequest = { messages: [{ role: "user", content: "Review this." }], maxTokens: 100 };
    const worstCase = worstCaseCallUsd(req, FAKE_PRICE);
    const mock = createMockProvider({ script: [mockTextResponse("Looks fine to me overall."), mockTextResponse("ok")] });
    const budgeted = createBudgetedProvider(mock, { price: FAKE_PRICE, budgetUsd: worstCase * 1.5 });

    for await (const event of budgeted.provider.stream(req)) {
      expect(event.type).toBe("text_delta");
      break;
    }
    expect(budgeted.spentUsd()).toBe(0);
    await expect(budgeted.provider.chat(req)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(mock.requests).toHaveLength(1);
  });
});

describe("runAgentReview with a budgeted provider", () => {
  async function runBudgeted(budgetUsd: number) {
    const mock = createMockProvider();
    const budgeted = createBudgetedProvider(mock, { price: FAKE_PRICE, budgetUsd });
    const events: RunEvent[] = [];
    let thrown: unknown = null;
    try {
      await runAgentReview({ provider: budgeted.provider, source: prSource(), emit: (event) => events.push(event) });
    } catch (error) {
      thrown = error;
    }
    return { mock, budgeted, events, thrown };
  }

  function expectSingleBudgetError(events: RunEvent[], thrown: unknown) {
    expect(thrown).toBeInstanceOf(BudgetExceededError);
    const errors = events.filter((event) => event.type === "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: "budget_exceeded", message: BUDGET_EXCEEDED_MESSAGE, retryable: false });
    expect(events.at(-1)).toBe(errors[0]);
    expect(events.some((event) => event.type === "done")).toBe(false);
  }

  it("ends in exactly one budget_exceeded error event when the first call is refused", async () => {
    const { mock, budgeted, events, thrown } = await runBudgeted(1);
    expectSingleBudgetError(events, thrown);
    expect(mock.requests).toHaveLength(0);
    expect(budgeted.calls()).toBe(0);
    expect(budgeted.spentUsd()).toBe(0);
  });

  it("ends in exactly one budget_exceeded error event when a later call is refused", async () => {
    // A budget of exactly the first call's worst case: the first call fits, the second (longer history) cannot.
    const [firstRequest] = await unbudgetedAgentRequests();
    const budgetUsd = worstCaseCallUsd(firstRequest, FAKE_PRICE);

    const { mock, budgeted, events, thrown } = await runBudgeted(budgetUsd);
    expectSingleBudgetError(events, thrown);
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]).toEqual(firstRequest);
    expect(budgeted.calls()).toBe(1);
    expect(budgeted.spentUsd()).toBeGreaterThan(0);
    expect(budgeted.spentUsd()).toBeLessThanOrEqual(budgetUsd);
    expect(events.some((event) => event.type === "tool_call")).toBe(true);
  });
});

async function* emptyStream(): AsyncGenerator<StreamEvent> {
  // An empty stream for providers whose stream() a test never uses.
}
