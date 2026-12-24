import Anthropic from "@anthropic-ai/sdk";
import type {
  ContentBlock,
  Message as AnthropicMessage,
  MessageCreateParamsNonStreaming,
  RawMessageStreamEvent,
  StopReason as AnthropicStopReason,
  Usage,
} from "@anthropic-ai/sdk/resources/messages";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ConfigError, InputError, ProviderError } from "../errors";
import { ReviewResultSchema } from "../review/schema";
import {
  createAnthropicProvider,
  type AnthropicClientLike,
  type AnthropicRequestOptions,
  type AnthropicStreamLike,
} from "./anthropic";
import type { ChatRequest, Message, StreamEvent } from "./types";

// The real SDK client (used only when no fake client is injected) gets a fake `fetch`, so nothing reaches the network.
const sdk = vi.hoisted(() => ({
  constructed: 0,
  fetch: undefined as undefined | ((url: string, init: RequestInit) => Promise<Response>),
}));

vi.mock("@anthropic-ai/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@anthropic-ai/sdk")>();
  class TestAnthropic extends actual.default {
    constructor(options: ConstructorParameters<typeof actual.default>[0]) {
      super({
        ...options,
        maxRetries: 0,
        fetch: (url, init) => {
          if (!sdk.fetch) throw new Error("unexpected network call");
          return sdk.fetch(String(url), init ?? {});
        },
      });
      sdk.constructed += 1;
    }
  }
  return { ...actual, default: TestAnthropic };
});

const API_KEY = "sk-ant-test-SECRET-123";
const FORBIDDEN_PARAMS = ["temperature", "top_p", "top_k", "thinking", "tool_choice", "stream"];

function usage(overrides: Partial<Usage> = {}): Usage {
  return {
    cache_creation: null,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    inference_geo: null,
    input_tokens: 100,
    output_tokens: 50,
    server_tool_use: null,
    service_tier: "standard",
    ...overrides,
  };
}

function apiMessage(
  content: ContentBlock[],
  stopReason: AnthropicStopReason | null = "end_turn",
  overrides: Partial<AnthropicMessage> = {},
): AnthropicMessage {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: usage(),
    ...overrides,
  };
}

const text = (value: string): ContentBlock => ({ type: "text", text: value, citations: null });
const thinking = (signature: string): ContentBlock => ({ type: "thinking", thinking: "", signature });
const toolUse = (id: string, name: string, input: unknown): ContentBlock => ({ type: "tool_use", id, name, input });

type FakeCall = { body: MessageCreateParamsNonStreaming; options?: AnthropicRequestOptions };

/** Fake SDK client: returns scripted messages / streams in order and records every request. */
function fakeClient(script: {
  create?: Array<AnthropicMessage | Error>;
  stream?: Array<{ events: RawMessageStreamEvent[]; final: AnthropicMessage; failAfter?: number }>;
}) {
  const createCalls: FakeCall[] = [];
  const streamCalls: FakeCall[] = [];
  const aborts = { count: 0 };
  const client: AnthropicClientLike = {
    messages: {
      async create(body, options) {
        createCalls.push({ body: structuredClone(body), options });
        const next = script.create?.shift();
        if (!next) throw new Error("fake client: no scripted response");
        if (next instanceof Error) throw next;
        return next;
      },
      stream(body, options): AnthropicStreamLike {
        streamCalls.push({ body: structuredClone(body), options });
        const next = script.stream?.shift();
        if (!next) throw new Error("fake client: no scripted stream");
        return {
          async *[Symbol.asyncIterator]() {
            for (const [i, event] of next.events.entries()) {
              if (next.failAfter === i) throw Anthropic.APIError.generate(529, undefined, "Overloaded", new Headers());
              yield event;
            }
          },
          finalMessage: async () => next.final,
          abort: () => {
            aborts.count += 1;
          },
        };
      },
    },
  };
  return { client, createCalls, streamCalls, aborts };
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const ReadFileInput = z.object({
  path: z.string().max(500).describe("Repository-relative path"),
  startLine: z.number().int().min(1).optional(),
});

const baseRequest: ChatRequest = {
  system: "You are a code reviewer.",
  messages: [{ role: "user", content: "Review this." }],
};

beforeEach(() => {
  sdk.constructed = 0;
  sdk.fetch = undefined;
});

describe("createAnthropicProvider", () => {
  it("exposes id, default model and non-simulated flag", () => {
    const provider = createAnthropicProvider({ client: fakeClient({}).client });
    expect(provider.id).toBe("anthropic");
    expect(provider.model).toBe("claude-opus-5-5");
    expect(provider.simulated).toBe(false);
    expect(createAnthropicProvider({ client: fakeClient({}).client, model: "claude-x" }).model).toBe("claude-x");
  });

  it("throws ConfigError without an API key or client, never echoing a value", () => {
    expect(() => createAnthropicProvider({})).toThrow(ConfigError);
    expect(() => createAnthropicProvider({ apiKey: "   " })).toThrow(/ANTHROPIC_API_KEY/);
  });

  it("constructs the SDK client lazily, once, with the given key", async () => {
    const requests: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    sdk.fetch = async (url, init) => {
      requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
      return Response.json(apiMessage([text("ok")]));
    };
    const provider = createAnthropicProvider({ apiKey: API_KEY });
    expect(sdk.constructed).toBe(0);

    await provider.chat(baseRequest);
    await provider.chat(baseRequest);
    expect(sdk.constructed).toBe(1);
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toMatch(/\/v1\/messages$/);
    expect(requests[0].headers.get("x-api-key")).toBe(API_KEY);
  });
});

describe("request mapping", () => {
  it("sends model, max_tokens, system and messages with no forbidden params", async () => {
    const fake = fakeClient({ create: [apiMessage([text("ok")])] });
    await createAnthropicProvider({ client: fake.client }).chat(baseRequest);

    const { body } = fake.createCalls[0];
    expect(body).toEqual({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      system: "You are a code reviewer.",
      messages: [{ role: "user", content: "Review this." }],
    });
    for (const key of FORBIDDEN_PARAMS) expect(body).not.toHaveProperty(key);
    expect(body).not.toHaveProperty("output_config");
    expect(body).not.toHaveProperty("tools");
  });

  it("uses the request maxTokens, then the provider default", async () => {
    const fake = fakeClient({ create: [apiMessage([text("a")]), apiMessage([text("b")])] });
    const provider = createAnthropicProvider({ client: fake.client, maxTokens: 4000 });
    await provider.chat(baseRequest);
    await provider.chat({ ...baseRequest, maxTokens: 123 });
    expect(fake.createCalls.map((c) => c.body.max_tokens)).toEqual([4000, 123]);
  });

  it("maps responseFormat to output_config.format via the SDK zod helper, without a parse function", async () => {
    const fake = fakeClient({ create: [apiMessage([text("{}")])] });
    await createAnthropicProvider({ client: fake.client }).chat({
      ...baseRequest,
      responseFormat: { name: "review_result", schema: ReviewResultSchema },
    });

    const { body } = fake.createCalls[0];
    const format = body.output_config?.format;
    expect(format?.type).toBe("json_schema");
    expect(Object.keys(format ?? {}).sort()).toEqual(["schema", "type"]);
    expect(format?.schema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: expect.arrayContaining(["findings"]),
    });
    for (const key of FORBIDDEN_PARAMS) expect(body).not.toHaveProperty(key);
  });

  it("converts tool input schemas with z.toJSONSchema (input side, so defaults stay optional)", async () => {
    const fake = fakeClient({ create: [apiMessage([text("ok")])] });
    await createAnthropicProvider({ client: fake.client }).chat({
      ...baseRequest,
      tools: [{ name: "read_file", description: "Read a file", inputSchema: ReadFileInput }],
    });

    const tool = fake.createCalls[0].body.tools?.[0];
    expect(tool).toEqual({
      name: "read_file",
      description: "Read a file",
      input_schema: {
        type: "object",
        properties: {
          path: { type: "string", maxLength: 500, description: "Repository-relative path" },
          startLine: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        },
        required: ["path"],
      },
    });
    expect(fake.createCalls[0].body).not.toHaveProperty("tool_choice");
  });

  it("rejects a tool whose input schema is not an object", async () => {
    const fake = fakeClient({ create: [apiMessage([text("ok")])] });
    const provider = createAnthropicProvider({ client: fake.client });
    await expect(
      provider.chat({ ...baseRequest, tools: [{ name: "bad", description: "x", inputSchema: z.string() }] }),
    ).rejects.toBeInstanceOf(ConfigError);
    expect(fake.createCalls).toHaveLength(0);
  });

  it("streams under the hood when max_tokens exceeds the SDK's non-streaming limit", async () => {
    const fake = fakeClient({ stream: [{ events: [], final: apiMessage([text("long answer")]) }] });
    const controller = new AbortController();
    const response = await createAnthropicProvider({ client: fake.client }).chat(
      { ...baseRequest, maxTokens: 64_000 },
      { signal: controller.signal },
    );
    expect(response.text).toBe("long answer");
    expect(fake.createCalls).toHaveLength(0);
    expect(fake.streamCalls[0].body.max_tokens).toBe(64_000);
    expect(fake.streamCalls[0].options?.signal).toBe(controller.signal);
  });

  it("passes the abort signal to the SDK", async () => {
    const fake = fakeClient({ create: [apiMessage([text("ok")])] });
    const controller = new AbortController();
    await createAnthropicProvider({ client: fake.client }).chat(baseRequest, { signal: controller.signal });
    expect(fake.createCalls[0].options?.signal).toBe(controller.signal);
  });

  it("serialises through the real SDK with the same shape (no parse function, no forbidden params)", async () => {
    let sent: Record<string, unknown> = {};
    sdk.fetch = async (_url, init) => {
      sent = JSON.parse(String(init.body));
      return Response.json(apiMessage([text("{}")]));
    };
    await createAnthropicProvider({ apiKey: API_KEY }).chat({
      ...baseRequest,
      tools: [{ name: "read_file", description: "Read a file", inputSchema: ReadFileInput }],
      responseFormat: { name: "review_result", schema: ReviewResultSchema },
    });
    expect(sent.model).toBe("claude-opus-5-5");
    expect(sent.max_tokens).toBe(16000);
    expect(sent.output_config).toEqual({ format: { type: "json_schema", schema: expect.any(Object) } });
    for (const key of FORBIDDEN_PARAMS) expect(sent).not.toHaveProperty(key);
  });
});

describe("response mapping", () => {
  it("concatenates text blocks, ignores thinking, keeps raw blocks in providerMeta", async () => {
    const content = [thinking("sig-1"), text("Hello, "), text("world")];
    const fake = fakeClient({ create: [apiMessage(content)] });
    const response = await createAnthropicProvider({ client: fake.client }).chat(baseRequest);

    expect(response.text).toBe("Hello, world");
    expect(response.toolCalls).toEqual([]);
    expect(response.stopReason).toBe("end_turn");
    expect(response.model).toBe("claude-opus-5-5");
    expect(response.message).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "Hello, " },
        { type: "text", text: "world" },
      ],
      providerMeta: { provider: "anthropic", content },
    });
  });

  it("maps usage including cache read/write, omitting absent cache fields", async () => {
    const fake = fakeClient({
      create: [
        apiMessage([text("a")], "end_turn", {
          usage: usage({
            input_tokens: 12,
            output_tokens: 34,
            cache_read_input_tokens: 56,
            cache_creation_input_tokens: 78,
          }),
        }),
        apiMessage([text("b")]),
      ],
    });
    const provider = createAnthropicProvider({ client: fake.client });
    expect((await provider.chat(baseRequest)).usage).toEqual({
      inputTokens: 12,
      outputTokens: 34,
      cacheReadTokens: 56,
      cacheWriteTokens: 78,
    });
    expect((await provider.chat(baseRequest)).usage).toEqual({ inputTokens: 100, outputTokens: 50 });
  });

  it.each<[AnthropicStopReason | null | string, string]>([
    ["end_turn", "end_turn"],
    ["stop_sequence", "end_turn"],
    ["tool_use", "tool_use"],
    ["max_tokens", "max_tokens"],
    ["refusal", "refusal"],
    ["pause_turn", "other"],
    [null, "other"],
    ["some_future_reason", "other"],
  ])("maps stop_reason %s to %s", async (reason, expected) => {
    const fake = fakeClient({ create: [apiMessage([], reason as AnthropicStopReason)] });
    const response = await createAnthropicProvider({ client: fake.client }).chat(baseRequest);
    expect(response.stopReason).toBe(expected);
  });

  it("returns a refusal as a response (stopReason preserved), not an error", async () => {
    const fake = fakeClient({ create: [apiMessage([], "refusal")] });
    const response = await createAnthropicProvider({ client: fake.client }).chat(baseRequest);
    expect(response).toMatchObject({ stopReason: "refusal", text: "", toolCalls: [] });
  });
});

describe("tool round-trip", () => {
  it("maps tool_use to ToolCall and replays providerMeta verbatim with tool results first", async () => {
    const firstContent = [thinking("sig-abc"), text("Let me look."), toolUse("toolu_1", "read_file", { path: "a.ts" })];
    const fake = fakeClient({
      create: [apiMessage(firstContent, "tool_use"), apiMessage([text("Done")])],
    });
    const provider = createAnthropicProvider({ client: fake.client });

    const first = await provider.chat(baseRequest);
    expect(first.stopReason).toBe("tool_use");
    expect(first.toolCalls).toEqual([{ id: "toolu_1", name: "read_file", input: { path: "a.ts" } }]);
    expect(first.message.content).toEqual([
      { type: "text", text: "Let me look." },
      { type: "tool_call", call: { id: "toolu_1", name: "read_file", input: { path: "a.ts" } } },
    ]);

    const history: Message[] = [
      ...baseRequest.messages,
      first.message,
      {
        role: "user",
        content: [
          { type: "text", text: "Keep going." },
          { type: "tool_result", callId: "toolu_1", content: "file contents" },
          { type: "tool_result", callId: "toolu_2", content: "not found", isError: true },
        ],
      },
    ];
    await provider.chat({ ...baseRequest, messages: history });

    const sent = fake.createCalls[1].body.messages;
    expect(sent[1]).toEqual({ role: "assistant", content: firstContent });
    expect(sent[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_1", content: "file contents" },
        { type: "tool_result", tool_use_id: "toolu_2", content: "not found", is_error: true },
        { type: "text", text: "Keep going." },
      ],
    });
  });

  it("rebuilds assistant content from parts when providerMeta is absent or from another provider", async () => {
    const fake = fakeClient({ create: [apiMessage([text("ok")])] });
    const call = { id: "call_1", name: "search_code", input: { query: "eval(" } };
    await createAnthropicProvider({ client: fake.client }).chat({
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "" },
            { type: "text", text: "Searching." },
            { type: "tool_call", call },
          ],
          providerMeta: { provider: "openai", items: [] },
        },
        { role: "user", content: [{ type: "tool_result", callId: "call_1", content: "no matches" }] },
      ],
    });
    expect(fake.createCalls[0].body.messages[1]).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "Searching." },
        { type: "tool_use", id: "call_1", name: "search_code", input: { query: "eval(" } },
      ],
    });
  });
});

describe("error mapping", () => {
  const sdkError = (status: number) =>
    Anthropic.APIError.generate(
      status,
      { type: "error", error: { type: "x", message: `bad key ${API_KEY}` } },
      `bad key ${API_KEY}`,
      new Headers(),
    );

  it.each([
    [401, "auth", false],
    [403, "auth", false],
    [429, "rate_limit", true],
    [500, "overloaded", true],
    [503, "overloaded", true],
    [529, "overloaded", true],
    [400, "unknown", false],
    [404, "unknown", false],
  ] as const)("maps HTTP %i to ProviderError(%s)", async (status, kind, retryable) => {
    const fake = fakeClient({ create: [sdkError(status)] });
    const error = await createAnthropicProvider({ client: fake.client })
      .chat(baseRequest)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind, status, retryable, code: `provider_${kind}` });
    expect((error as Error).message).not.toContain(API_KEY);
    expect(String((error as Error).stack)).not.toContain(API_KEY);
  });

  it("maps connection failures to a retryable unknown error", async () => {
    const fake = fakeClient({ create: [new Anthropic.APIConnectionTimeoutError()] });
    const error = await createAnthropicProvider({ client: fake.client })
      .chat(baseRequest)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "unknown", retryable: true });
  });

  it("rethrows caller aborts and core errors unchanged, wraps anything else", async () => {
    const abort = new Anthropic.APIUserAbortError();
    const core = new InputError("bad input");
    const fake = fakeClient({ create: [abort, core, new TypeError(`boom ${API_KEY}`)] });
    const provider = createAnthropicProvider({ client: fake.client });
    await expect(provider.chat(baseRequest)).rejects.toBe(abort);
    await expect(provider.chat(baseRequest)).rejects.toBe(core);
    const other = await provider.chat(baseRequest).catch((e: unknown) => e);
    expect(other).toMatchObject({ kind: "unknown", retryable: false });
    expect((other as Error).message).not.toContain(API_KEY);
  });

  it("maps a real SDK 401 response without leaking the key", async () => {
    sdk.fetch = async () =>
      Response.json(
        { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } },
        { status: 401 },
      );
    const error = await createAnthropicProvider({ apiKey: API_KEY })
      .chat(baseRequest)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: "auth", status: 401 });
    expect((error as Error).message).not.toContain(API_KEY);
  });
});

describe("stream", () => {
  const streamEvents: RawMessageStreamEvent[] = [
    { type: "message_start", message: apiMessage([], null) },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "", citations: null } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hel" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "lo" } },
    { type: "content_block_stop", index: 1 },
    { type: "content_block_start", index: 2, content_block: toolUse("toolu_1", "read_file", {}) },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":' } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"a.ts"}' } },
    { type: "content_block_stop", index: 2 },
    { type: "content_block_start", index: 3, content_block: toolUse("toolu_2", "list_files", {}) },
    { type: "content_block_stop", index: 3 },
    { type: "content_block_start", index: 4, content_block: toolUse("toolu_3", "search_code", {}) },
    { type: "content_block_delta", index: 4, delta: { type: "input_json_delta", partial_json: '{"query": "x' } },
    { type: "content_block_stop", index: 4 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
        server_tool_use: null,
      },
    },
    { type: "message_stop" },
  ];
  const finalContent = [
    thinking("sig-1"),
    text("Hello"),
    toolUse("toolu_1", "read_file", { path: "a.ts" }),
    toolUse("toolu_2", "list_files", {}),
    toolUse("toolu_3", "search_code", {}),
  ];

  it("yields text deltas, tool calls on block completion, then the final response last", async () => {
    const fake = fakeClient({ stream: [{ events: streamEvents, final: apiMessage(finalContent, "tool_use") }] });
    const controller = new AbortController();
    const events = await collect(
      createAnthropicProvider({ client: fake.client }).stream(
        { ...baseRequest, responseFormat: { name: "r", schema: ReviewResultSchema } },
        { signal: controller.signal },
      ),
    );

    expect(events.map((e) => e.type)).toEqual([
      "text_delta",
      "text_delta",
      "tool_call",
      "tool_call",
      "tool_call",
      "response",
    ]);
    expect(events.slice(0, 5)).toEqual([
      { type: "text_delta", text: "Hel" },
      { type: "text_delta", text: "lo" },
      { type: "tool_call", call: { id: "toolu_1", name: "read_file", input: { path: "a.ts" } } },
      { type: "tool_call", call: { id: "toolu_2", name: "list_files", input: {} } },
      // Unparseable arguments are passed through raw so the caller's validation fails cleanly.
      { type: "tool_call", call: { id: "toolu_3", name: "search_code", input: '{"query": "x' } },
    ]);
    const last = events[5];
    expect(last.type === "response" && last.response).toMatchObject({
      text: "Hello",
      stopReason: "tool_use",
      usage: { inputTokens: 100, outputTokens: 50 },
      message: { providerMeta: { provider: "anthropic", content: finalContent } },
    });

    const { body, options } = fake.streamCalls[0];
    expect(options?.signal).toBe(controller.signal);
    expect(body.output_config?.format?.type).toBe("json_schema");
    for (const key of FORBIDDEN_PARAMS) expect(body).not.toHaveProperty(key);
    expect(fake.aborts.count).toBe(0);
  });

  it("maps errors raised mid-stream to ProviderError", async () => {
    const fake = fakeClient({ stream: [{ events: streamEvents, final: apiMessage([]), failAfter: 6 }] });
    const seen: StreamEvent[] = [];
    const error = await (async () => {
      for await (const event of createAnthropicProvider({ client: fake.client }).stream(baseRequest)) seen.push(event);
    })().catch((e: unknown) => e);
    expect(seen).toEqual([{ type: "text_delta", text: "Hel" }]);
    expect(error).toMatchObject({ kind: "overloaded", status: 529, retryable: true });
  });

  it("aborts the underlying request when the consumer stops early", async () => {
    const fake = fakeClient({ stream: [{ events: streamEvents, final: apiMessage(finalContent) }] });
    for await (const event of createAnthropicProvider({ client: fake.client }).stream(baseRequest)) {
      if (event.type === "text_delta") break;
    }
    expect(fake.aborts.count).toBe(1);
  });

  it("works with the real SDK MessageStream over SSE", async () => {
    const sse = (events: object[]) =>
      events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
    let sent: Record<string, unknown> = {};
    sdk.fetch = async (_url, init) => {
      sent = JSON.parse(String(init.body));
      return new Response(
        sse([
          { type: "message_start", message: apiMessage([], null, { usage: usage({ input_tokens: 9 }) }) },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Checking" } },
          { type: "content_block_stop", index: 0 },
          { type: "content_block_start", index: 1, content_block: toolUse("toolu_9", "read_file", {}) },
          {
            type: "content_block_delta",
            index: 1,
            delta: { type: "input_json_delta", partial_json: '{"path":"src/a.ts"}' },
          },
          { type: "content_block_stop", index: 1 },
          {
            type: "message_delta",
            delta: { stop_reason: "tool_use", stop_sequence: null },
            usage: { output_tokens: 20 },
          },
          { type: "message_stop" },
        ]),
        { headers: { "content-type": "text/event-stream" } },
      );
    };

    const events = await collect(createAnthropicProvider({ apiKey: API_KEY }).stream(baseRequest));
    expect(sent.stream).toBe(true);
    for (const key of FORBIDDEN_PARAMS.filter((k) => k !== "stream")) expect(sent).not.toHaveProperty(key);
    expect(events.map((e) => e.type)).toEqual(["text_delta", "tool_call", "response"]);
    expect(events[1]).toEqual({
      type: "tool_call",
      call: { id: "toolu_9", name: "read_file", input: { path: "src/a.ts" } },
    });
    const last = events[2];
    expect(last.type === "response" && last.response).toMatchObject({
      text: "Checking",
      stopReason: "tool_use",
      toolCalls: [{ id: "toolu_9", name: "read_file", input: { path: "src/a.ts" } }],
      usage: { inputTokens: 9, outputTokens: 20 },
    });
  });
});
