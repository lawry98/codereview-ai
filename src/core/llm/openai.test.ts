import { APIConnectionError, APIError, APIUserAbortError } from "openai";
import type {
  Response as OpenAIResponse,
  ResponseCreateParams,
  ResponseOutputItem,
  ResponseStreamEvent,
} from "openai/resources/responses/responses";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { ConfigError, ProviderError } from "../errors";
import { ReviewResultSchema } from "../review/schema";
import {
  createOpenAIProvider,
  OPENAI_DEFAULT_MAX_TOKENS,
  OPENAI_DEFAULT_MODEL,
  stripUnsupportedKeywords,
  type OpenAIClientLike,
} from "./openai";
import type { ChatRequest, Message, StreamEvent, ToolDef } from "./types";

const API_KEY = "sk-test-secret-key-123";

type Reply = OpenAIResponse | ResponseStreamEvent[] | Error;
type Call = { body: ResponseCreateParams; options?: { signal?: AbortSignal } };

/** Fake SDK client: returns queued replies in order (event arrays become streams) and records every request. */
function fakeClient(...replies: Reply[]) {
  const calls: Call[] = [];
  const client: OpenAIClientLike = {
    responses: {
      async create(body, options) {
        calls.push({ body, options });
        const reply = replies.shift();
        if (reply === undefined) throw new Error("fake client: no reply queued");
        if (reply instanceof Error) throw reply;
        if (Array.isArray(reply)) {
          return (async function* () {
            for (const event of reply) yield event;
          })();
        }
        return reply;
      },
    },
  };
  return { client, calls };
}

function makeResponse(fields: Partial<OpenAIResponse> = {}): OpenAIResponse {
  return {
    id: "resp_1",
    object: "response",
    model: "gpt-5-2025-08-07",
    status: "completed",
    output: [],
    incomplete_details: null,
    error: null,
    usage: {
      input_tokens: 100,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 20,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 120,
    },
    ...fields,
  } as unknown as OpenAIResponse;
}

function textMessage(text: string, id = "msg_1"): ResponseOutputItem {
  return {
    type: "message",
    id,
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  } as ResponseOutputItem;
}

function functionCall(callId: string, name: string, args: string): ResponseOutputItem {
  return { type: "function_call", id: `fc_${callId}`, call_id: callId, name, arguments: args, status: "completed" };
}

const reasoningItem = {
  type: "reasoning",
  id: "rs_1",
  summary: [{ type: "summary_text", text: "Need to read the file first." }],
  encrypted_content: "opaque-blob",
} as unknown as ResponseOutputItem;

const readFileTool: ToolDef = {
  name: "read_file",
  description: "Read a file from the repository",
  inputSchema: z.object({ path: z.string().min(1), startLine: z.number().int().min(1).nullable() }),
};

const user = (content: string): Message => ({ role: "user", content });

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected the promise to reject");
}

describe("createOpenAIProvider", () => {
  it("exposes identity and defaults without constructing an SDK client", () => {
    const provider = createOpenAIProvider({ apiKey: API_KEY });
    expect(provider.id).toBe("openai");
    expect(provider.model).toBe(OPENAI_DEFAULT_MODEL);
    expect(OPENAI_DEFAULT_MODEL).toBe("gpt-5");
    expect(provider.simulated).toBe(false);
    expect(createOpenAIProvider({ apiKey: API_KEY, model: "gpt-5-mini" }).model).toBe("gpt-5-mini");
  });

  it("requires an API key unless a client is injected, without echoing values", () => {
    expect(() => createOpenAIProvider({})).toThrow(ConfigError);
    expect(() => createOpenAIProvider({ apiKey: "" })).toThrow(/OPENAI_API_KEY/);
    expect(() => createOpenAIProvider({ client: fakeClient().client })).not.toThrow();
  });
});

describe("request mapping", () => {
  it("maps system, messages and limits without forbidden params", async () => {
    const { client, calls } = fakeClient(makeResponse({ output: [textMessage("ok")] }));
    const provider = createOpenAIProvider({ client });

    await provider.chat({ system: "You review code.", messages: [user("Review this")] });

    const body = calls[0]!.body as unknown as Record<string, unknown>;
    expect(body).toEqual({
      model: "gpt-5",
      instructions: "You review code.",
      input: [{ role: "user", content: "Review this" }],
      max_output_tokens: OPENAI_DEFAULT_MAX_TOKENS,
    });
    for (const forbidden of ["temperature", "tool_choice", "reasoning", "text", "tools", "stream"]) {
      expect(body).not.toHaveProperty(forbidden);
    }
  });

  it("honours request maxTokens and the configured model", async () => {
    const { client, calls } = fakeClient(makeResponse());
    const provider = createOpenAIProvider({ client, model: "gpt-5-mini", maxTokens: 4000 });

    await provider.chat({ messages: [user("hi")], maxTokens: 1234 });
    expect(calls[0]!.body).toMatchObject({ model: "gpt-5-mini", max_output_tokens: 1234 });
  });

  it("maps responseFormat to a plain strict json_schema text format", async () => {
    const { client, calls } = fakeClient(makeResponse({ output: [textMessage("{}")] }));
    const provider = createOpenAIProvider({ client });

    await provider.chat({
      messages: [user("Review")],
      responseFormat: { name: "review_result", schema: ReviewResultSchema },
    });

    const format = (calls[0]!.body as { text?: { format?: Record<string, unknown> } }).text?.format;
    expect(format).toMatchObject({ type: "json_schema", name: "review_result", strict: true });
    // A plain object: the SDK's auto-parse brand is dropped so core owns validation.
    expect(Object.getOwnPropertyNames(format)).toEqual(["type", "name", "strict", "schema"]);

    const schema = format!.schema as {
      additionalProperties: boolean;
      required: string[];
      properties: Record<string, Record<string, unknown>>;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["summary", "overallScore", "findings", "improvedCode"]);
    // Numeric limits survive; string-length limits are stripped (enforced by core validation).
    expect(schema.properties.overallScore).toMatchObject({ type: "integer", minimum: 1, maximum: 10 });
    expect(JSON.stringify(schema)).not.toMatch(/minLength|maxLength/);
  });

  it("maps tools to strict function tools", async () => {
    const { client, calls } = fakeClient(makeResponse());
    const provider = createOpenAIProvider({ client });

    await provider.chat({ messages: [user("go")], tools: [readFileTool] });

    const tools = (calls[0]!.body as { tools?: unknown[] }).tools;
    expect(tools).toHaveLength(1);
    expect(tools![0]).toEqual({
      type: "function",
      name: "read_file",
      description: "Read a file from the repository",
      strict: true,
      parameters: expect.objectContaining({
        type: "object",
        additionalProperties: false,
        required: ["path", "startLine"],
      }),
    });
    expect(JSON.stringify(tools)).not.toContain("minLength");
  });

  it("rejects non-strict-compatible tool schemas before sending anything", async () => {
    const { client, calls } = fakeClient(makeResponse());
    const provider = createOpenAIProvider({ client });
    const loose: ToolDef = { name: "loose", description: "x", inputSchema: z.object({ a: z.string().optional() }) };

    await expect(provider.chat({ messages: [user("go")], tools: [loose] })).rejects.toThrow(/optional/);
    expect(calls).toHaveLength(0);
  });

  it("passes the abort signal through", async () => {
    const { client, calls } = fakeClient(makeResponse());
    const controller = new AbortController();
    await createOpenAIProvider({ client }).chat({ messages: [user("hi")] }, { signal: controller.signal });
    expect(calls[0]!.options?.signal).toBe(controller.signal);
  });
});

describe("tool round-trip", () => {
  it("maps function calls and replays output items (incl. reasoning) verbatim", async () => {
    const call = functionCall("call_1", "read_file", '{"path":"src/a.ts","startLine":null}');
    const { client, calls } = fakeClient(
      makeResponse({ output: [reasoningItem, call] }),
      makeResponse({ output: [textMessage("Done.")] }),
    );
    const provider = createOpenAIProvider({ client });

    const first = await provider.chat({ messages: [user("Review src/a.ts")], tools: [readFileTool] });
    expect(first.stopReason).toBe("tool_use");
    expect(first.toolCalls).toEqual([{ id: "call_1", name: "read_file", input: { path: "src/a.ts", startLine: null } }]);
    expect(first.message.content).toEqual([{ type: "tool_call", call: first.toolCalls[0] }]);
    expect(first.text).toBe("");
    expect(first.message.providerMeta).toEqual({ provider: "openai", output: [reasoningItem, call] });

    const history: Message[] = [
      user("Review src/a.ts"),
      first.message,
      {
        role: "user",
        content: [
          { type: "tool_result", callId: "call_1", content: "const a = 1;" },
          { type: "text", text: "Continue." },
        ],
      },
    ];
    const second = await provider.chat({ messages: history, tools: [readFileTool] });
    expect(second.text).toBe("Done.");
    expect(second.stopReason).toBe("end_turn");

    expect(calls[1]!.body.input).toEqual([
      { role: "user", content: "Review src/a.ts" },
      reasoningItem,
      call,
      { type: "function_call_output", call_id: "call_1", output: "const a = 1;" },
      { role: "user", content: [{ type: "input_text", text: "Continue." }] },
    ]);
  });

  it("marks failed tool results", async () => {
    const { client, calls } = fakeClient(makeResponse());
    await createOpenAIProvider({ client }).chat({
      messages: [{ role: "user", content: [{ type: "tool_result", callId: "c1", content: "ENOENT", isError: true }] }],
    });
    expect(calls[0]!.body.input).toEqual([{ type: "function_call_output", call_id: "c1", output: "Error: ENOENT" }]);
  });

  it("rebuilds assistant turns without (or with foreign) providerMeta", async () => {
    const { client, calls } = fakeClient(makeResponse());
    const assistant: Message = {
      role: "assistant",
      content: [
        { type: "text", text: "Reading." },
        { type: "tool_call", call: { id: "c1", name: "read_file", input: { path: "a.ts", startLine: 3 } } },
        { type: "tool_call", call: { id: "c2", name: "read_file", input: "{not json" } },
      ],
      providerMeta: [{ type: "thinking", thinking: "anthropic block" }],
    };
    await createOpenAIProvider({ client }).chat({ messages: [user("go"), assistant] });

    expect(calls[0]!.body.input).toEqual([
      { role: "user", content: "go" },
      { role: "assistant", content: "Reading." },
      { type: "function_call", call_id: "c1", name: "read_file", arguments: '{"path":"a.ts","startLine":3}' },
      { type: "function_call", call_id: "c2", name: "read_file", arguments: "{not json" },
    ]);
  });

  it("leaves unparseable arguments as the raw string", async () => {
    const { client } = fakeClient(makeResponse({ output: [functionCall("c9", "read_file", '{"path": "a.ts"')] }));
    const response = await createOpenAIProvider({ client }).chat({ messages: [user("go")] });
    expect(response.toolCalls).toEqual([{ id: "c9", name: "read_file", input: '{"path": "a.ts"' }]);
  });
});

describe("response mapping", () => {
  it("concatenates output_text parts and reports the serving model", async () => {
    const two = {
      type: "message",
      id: "msg_2",
      role: "assistant",
      status: "completed",
      content: [
        { type: "output_text", text: '{"a":', annotations: [] },
        { type: "output_text", text: "1}", annotations: [] },
      ],
    } as ResponseOutputItem;
    const { client } = fakeClient(makeResponse({ output: [reasoningItem, two] }));
    const response = await createOpenAIProvider({ client }).chat({ messages: [user("hi")] });

    expect(response.text).toBe('{"a":1}');
    expect(response.model).toBe("gpt-5-2025-08-07");
    expect(response.stopReason).toBe("end_turn");
    expect(response.message.content).toEqual([
      { type: "text", text: '{"a":' },
      { type: "text", text: "1}" },
    ]);
  });

  it("maps usage with cache reads/writes split out of input tokens", async () => {
    const usage = {
      input_tokens: 1000,
      input_tokens_details: { cached_tokens: 200, cache_write_tokens: 100 },
      output_tokens: 300,
      output_tokens_details: { reasoning_tokens: 120 },
      total_tokens: 1300,
    };
    const { client } = fakeClient(makeResponse({ usage }), makeResponse({ usage: undefined }));
    const provider = createOpenAIProvider({ client });

    expect((await provider.chat({ messages: [user("a")] })).usage).toEqual({
      inputTokens: 700,
      outputTokens: 300,
      cacheReadTokens: 200,
      cacheWriteTokens: 100,
    });
    expect((await provider.chat({ messages: [user("b")] })).usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it("preserves refusals", async () => {
    const refusal = {
      type: "message",
      id: "msg_r",
      role: "assistant",
      status: "completed",
      content: [{ type: "refusal", refusal: "I can't help with that." }],
    } as ResponseOutputItem;
    const { client } = fakeClient(
      makeResponse({ output: [refusal] }),
      makeResponse({ status: "incomplete", incomplete_details: { reason: "content_filter" } }),
    );
    const provider = createOpenAIProvider({ client });

    const first = await provider.chat({ messages: [user("a")] });
    expect(first.stopReason).toBe("refusal");
    expect(first.text).toBe("");
    expect((await provider.chat({ messages: [user("b")] })).stopReason).toBe("refusal");
  });

  it("maps incomplete responses", async () => {
    const { client } = fakeClient(
      makeResponse({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [textMessage('{"summary":')],
      }),
      makeResponse({ status: "incomplete", incomplete_details: { reason: "max_messages" } }),
    );
    const provider = createOpenAIProvider({ client });

    const cut = await provider.chat({ messages: [user("a")] });
    expect(cut.stopReason).toBe("max_tokens");
    expect(cut.text).toBe('{"summary":');
    expect((await provider.chat({ messages: [user("b")] })).stopReason).toBe("other");
  });

  it("throws ProviderError for a failed response", async () => {
    const { client } = fakeClient(
      makeResponse({ status: "failed", error: { code: "server_error", message: "boom" } }),
    );
    const err = await captureError(createOpenAIProvider({ client }).chat({ messages: [user("a")] }));
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe("overloaded");
  });
});

describe("error mapping", () => {
  const apiError = (status: number, code: string, message = `Incorrect API key provided: ${API_KEY}`) =>
    APIError.generate(
      status,
      { error: { message, code, type: "invalid_request_error" } },
      undefined,
      new Headers({ "x-request-id": "req_123" }),
    );

  it.each([
    [401, "invalid_api_key", "auth", false],
    [403, "unsupported_country", "auth", false],
    [429, "rate_limit_exceeded", "rate_limit", true],
    [429, "insufficient_quota", "rate_limit", false],
    [500, "server_error", "overloaded", true],
    [503, "server_error", "overloaded", true],
    [529, "overloaded", "overloaded", true],
    [400, "invalid_request", "unknown", false],
  ] as const)("maps HTTP %i (%s) to %s", async (status, code, kind, retryable) => {
    const sdkError = apiError(status, code);
    expect(sdkError.message).toContain(API_KEY); // the raw SDK message would leak the key
    const { client } = fakeClient(sdkError);
    const err = await captureError(createOpenAIProvider({ apiKey: API_KEY, client }).chat({ messages: [user("a")] }));

    expect(err).toBeInstanceOf(ProviderError);
    const providerError = err as ProviderError;
    expect(providerError.kind).toBe(kind);
    expect(providerError.status).toBe(status);
    expect(providerError.retryable).toBe(retryable);
    expect(providerError.message).not.toContain(API_KEY);
    expect((providerError.cause as Error).message).toBe(`OpenAI API error (status ${status}, code ${code}, request req_123)`);
    expect(JSON.stringify(providerError)).not.toContain(API_KEY);
  });

  it("maps connection failures to a retryable unknown error", async () => {
    const { client } = fakeClient(new APIConnectionError({ message: "socket hang up" }));
    const err = await captureError(createOpenAIProvider({ client }).chat({ messages: [user("a")] }));
    expect(err).toMatchObject({ kind: "unknown", retryable: true });
  });

  it("lets aborts and non-SDK errors propagate unchanged", async () => {
    const abort = new APIUserAbortError();
    const bug = new TypeError("bug");
    const { client } = fakeClient(abort, bug);
    const provider = createOpenAIProvider({ client });

    expect(await captureError(provider.chat({ messages: [user("a")] }))).toBe(abort);
    expect(await captureError(provider.chat({ messages: [user("b")] }))).toBe(bug);
  });
});

describe("stream()", () => {
  const call = functionCall("call_s", "read_file", '{"path":"b.ts","startLine":1}');
  const finalResponse = makeResponse({ output: [reasoningItem, textMessage("Hello world"), call] });
  const events = [
    { type: "response.created", sequence_number: 0, response: makeResponse({ status: "in_progress" }) },
    { type: "response.output_text.delta", sequence_number: 1, delta: "Hello", item_id: "msg_1" },
    { type: "response.output_text.delta", sequence_number: 2, delta: " world", item_id: "msg_1" },
    { type: "response.output_item.done", sequence_number: 3, output_index: 1, item: textMessage("Hello world") },
    { type: "response.output_item.done", sequence_number: 4, output_index: 2, item: call },
    { type: "response.completed", sequence_number: 5, response: finalResponse },
  ] as unknown as ResponseStreamEvent[];

  it("yields text deltas, tool calls and the final response last", async () => {
    const { client, calls } = fakeClient(events);
    const controller = new AbortController();
    const req: ChatRequest = { messages: [user("hi")], tools: [readFileTool] };

    const out = await collect(createOpenAIProvider({ client }).stream(req, { signal: controller.signal }));

    expect(out.map((event) => event.type)).toEqual(["text_delta", "text_delta", "tool_call", "response"]);
    expect(out[0]).toEqual({ type: "text_delta", text: "Hello" });
    expect(out[2]).toEqual({
      type: "tool_call",
      call: { id: "call_s", name: "read_file", input: { path: "b.ts", startLine: 1 } },
    });
    const last = out.at(-1)!;
    expect(last.type === "response" && last.response).toMatchObject({
      text: "Hello world",
      stopReason: "tool_use",
      toolCalls: [{ id: "call_s" }],
      message: { providerMeta: { provider: "openai", output: [reasoningItem, textMessage("Hello world"), call] } },
    });
    expect(calls[0]!.body).toMatchObject({ stream: true, model: "gpt-5" });
    expect(calls[0]!.options?.signal).toBe(controller.signal);
  });

  it("maps response.incomplete to a final response", async () => {
    const cut = makeResponse({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } });
    const { client } = fakeClient([
      { type: "response.incomplete", sequence_number: 0, response: cut },
    ] as unknown as ResponseStreamEvent[]);
    const out = await collect(createOpenAIProvider({ client }).stream({ messages: [user("a")] }));
    expect(out).toHaveLength(1);
    expect(out[0]!.type === "response" && out[0]!.response.stopReason).toBe("max_tokens");
  });

  it("throws ProviderError on response.failed and error events", async () => {
    const failed = makeResponse({ status: "failed", error: { code: "rate_limit_exceeded", message: "slow down" } });
    const { client } = fakeClient(
      [{ type: "response.failed", sequence_number: 0, response: failed }] as unknown as ResponseStreamEvent[],
      [
        { type: "response.output_text.delta", sequence_number: 0, delta: "partial" },
        { type: "error", sequence_number: 1, code: "server_error", message: "oops", param: null },
      ] as unknown as ResponseStreamEvent[],
    );
    const provider = createOpenAIProvider({ client });

    const first = await captureError(collect(provider.stream({ messages: [user("a")] })));
    expect(first).toMatchObject({ kind: "rate_limit", retryable: true });

    const seen: StreamEvent[] = [];
    const second = await captureError(
      (async () => {
        for await (const event of provider.stream({ messages: [user("b")] })) seen.push(event);
      })(),
    );
    expect(seen).toEqual([{ type: "text_delta", text: "partial" }]);
    expect(second).toBeInstanceOf(ProviderError);
    expect((second as ProviderError).kind).toBe("overloaded");
  });

  it("throws when the stream ends without a terminal event", async () => {
    const { client } = fakeClient([
      { type: "response.output_text.delta", sequence_number: 0, delta: "x" },
    ] as unknown as ResponseStreamEvent[]);
    const err = await captureError(collect(createOpenAIProvider({ client }).stream({ messages: [user("a")] })));
    expect(err).toMatchObject({ kind: "unknown" });
  });

  it("maps errors thrown when opening the stream", async () => {
    const { client } = fakeClient(
      APIError.generate(401, { error: { message: `bad key ${API_KEY}` } }, undefined, new Headers()),
    );
    const err = await captureError(collect(createOpenAIProvider({ client }).stream({ messages: [user("a")] })));
    expect(err).toMatchObject({ kind: "auth", status: 401 });
    expect((err as Error).message).not.toContain(API_KEY);
  });
});

describe("stripUnsupportedKeywords", () => {
  it("strips string-length keywords only at schema positions", () => {
    const schema = {
      type: "object",
      properties: {
        minLength: { type: "string", minLength: 1, maxLength: 5 },
        list: { type: "array", items: { type: "string", minLength: 2 }, minItems: 1 },
        choice: { anyOf: [{ type: "string", maxLength: 3 }, { type: "null" }] },
      },
      required: ["minLength", "list", "choice"],
      additionalProperties: false,
    };
    const stripped = stripUnsupportedKeywords(schema);

    expect(stripped).toEqual({
      type: "object",
      properties: {
        minLength: { type: "string" },
        list: { type: "array", items: { type: "string" }, minItems: 1 },
        choice: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
      required: ["minLength", "list", "choice"],
      additionalProperties: false,
    });
    // The input is not mutated.
    expect(schema.properties.minLength).toEqual({ type: "string", minLength: 1, maxLength: 5 });
  });
});
