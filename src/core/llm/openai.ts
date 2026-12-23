/**
 * OpenAI adapter: implements `LLMProvider` on the `openai` SDK's Responses API.
 *
 * - System prompt -> `instructions`; messages -> input items; tools -> strict function tools;
 *   tool results -> `function_call_output`; `responseFormat` -> `text.format` (json_schema, strict).
 * - JSON Schemas come from the SDK's Zod helpers (strict normalisation, local rejection of non-strict schemas),
 *   copied into plain objects so the SDK never parses output itself: core `generateStructured` owns validation.
 * - Output items (including reasoning items) are kept in `providerMeta` and replayed verbatim when the assistant
 *   message is sent back, so tool loops keep the model's reasoning context.
 * - SDK errors become `ProviderError`s per ARCHITECTURE.md; messages and causes never carry the API key.
 * - The SDK client is built lazily on the first request; tests inject a fake client instead.
 */
import OpenAI, { APIConnectionError, APIError, APIUserAbortError } from "openai";
import { zodResponsesFunction, zodTextFormat } from "openai/helpers/zod";
import type {
  FunctionTool,
  Response as OpenAIResponse,
  ResponseCreateParams,
  ResponseCreateParamsNonStreaming,
  ResponseErrorEvent,
  ResponseFormatTextJSONSchemaConfig,
  ResponseFunctionToolCall,
  ResponseInputItem,
  ResponseOutputItem,
  ResponseStreamEvent,
  ResponseUsage,
} from "openai/resources/responses/responses";
import type { z } from "zod";

import { ConfigError, ProviderError, type ProviderErrorKind } from "../errors";
import type {
  AssistantPart,
  ChatOptions,
  ChatRequest,
  ChatResponse,
  LLMProvider,
  Message,
  StopReason,
  StreamEvent,
  TokenUsage,
  ToolCall,
  ToolDef,
} from "./types";

export const OPENAI_DEFAULT_MODEL = "gpt-5";
export const OPENAI_DEFAULT_MAX_TOKENS = 16_000;

/** The slice of the SDK client this adapter uses; the real `OpenAI` client satisfies it. */
export interface OpenAIClientLike {
  responses: {
    create(
      body: ResponseCreateParams,
      options?: { signal?: AbortSignal },
    ): PromiseLike<OpenAIResponse | AsyncIterable<ResponseStreamEvent>>;
  };
}

export interface OpenAIProviderOptions {
  /** Required unless `client` is injected. Kept in memory only; never logged or echoed. */
  apiKey?: string;
  model?: string;
  /** Default `max_output_tokens` when a request does not set `maxTokens`. */
  maxTokens?: number;
  /** Injected SDK client (tests). When omitted, an `OpenAI` client is constructed on first use. */
  client?: OpenAIClientLike;
}

/** What this adapter stores in `AssistantMessage.providerMeta`. Tagged so foreign metadata is never replayed. */
export type OpenAIProviderMeta = { provider: "openai"; output: ResponseOutputItem[] };

type CreateParams = Omit<ResponseCreateParamsNonStreaming, "stream">;

export function createOpenAIProvider(options: OpenAIProviderOptions = {}): LLMProvider {
  const { apiKey, model = OPENAI_DEFAULT_MODEL, maxTokens = OPENAI_DEFAULT_MAX_TOKENS } = options;
  if (!options.client && !apiKey) {
    throw new ConfigError("OPENAI_API_KEY is required for the OpenAI provider.");
  }

  let client = options.client;
  const getClient = (): OpenAIClientLike => (client ??= new OpenAI({ apiKey }));

  return {
    id: "openai",
    model,
    simulated: false,

    async chat(req: ChatRequest, opts?: ChatOptions): Promise<ChatResponse> {
      const params = buildParams(req, model, maxTokens);
      let response: OpenAIResponse;
      try {
        response = (await getClient().responses.create(params, requestOptions(opts))) as OpenAIResponse;
      } catch (err) {
        throw toProviderError(err);
      }
      return mapResponse(response, model);
    },

    async *stream(req: ChatRequest, opts?: ChatOptions): AsyncIterable<StreamEvent> {
      const params: ResponseCreateParams = { ...buildParams(req, model, maxTokens), stream: true };
      let final: ChatResponse | undefined;
      try {
        const events = await getClient().responses.create(params, requestOptions(opts));
        if (!isAsyncIterable(events)) {
          throw new ProviderError("unknown", "The AI provider did not return a stream.");
        }
        for await (const event of events) {
          switch (event.type) {
            case "response.output_text.delta":
              if (event.delta) yield { type: "text_delta", text: event.delta };
              break;
            case "response.output_item.done":
              if (event.item.type === "function_call") {
                yield { type: "tool_call", call: toToolCall(event.item) };
              }
              break;
            case "response.completed":
            case "response.incomplete":
              final = mapResponse(event.response, model);
              break;
            case "response.failed":
              throw responseFailure(event.response);
            case "error":
              throw streamErrorEvent(event);
            default:
              break;
          }
        }
      } catch (err) {
        throw toProviderError(err);
      }
      if (!final) {
        throw new ProviderError("unknown", "The AI provider ended the stream without a final response.");
      }
      yield { type: "response", response: final };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Request mapping

function buildParams(req: ChatRequest, model: string, defaultMaxTokens: number): CreateParams {
  // Never sends `temperature`, `tool_choice` or `reasoning`: model defaults apply (GPT-5 rejects temperature).
  const params: CreateParams = {
    model,
    input: toInputItems(req.messages),
    max_output_tokens: req.maxTokens ?? defaultMaxTokens,
  };
  if (req.system) params.instructions = req.system;
  if (req.tools && req.tools.length > 0) params.tools = req.tools.map(toFunctionTool);
  if (req.responseFormat) {
    params.text = { format: toTextFormat(req.responseFormat.name, req.responseFormat.schema) };
  }
  return params;
}

function toInputItems(messages: readonly Message[]): ResponseInputItem[] {
  const items: ResponseInputItem[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      if (typeof message.content === "string") {
        items.push({ role: "user", content: message.content });
        continue;
      }
      // Consecutive text parts become one user message; tool results become function_call_output items, in order.
      let texts: string[] = [];
      const flushTexts = () => {
        if (texts.length === 0) return;
        items.push({ role: "user", content: texts.map((text) => ({ type: "input_text" as const, text })) });
        texts = [];
      };
      for (const part of message.content) {
        if (part.type === "text") {
          texts.push(part.text);
        } else {
          flushTexts();
          items.push({
            type: "function_call_output",
            call_id: part.callId,
            output: part.isError ? `Error: ${part.content}` : part.content,
          });
        }
      }
      flushTexts();
      continue;
    }

    const replay = readProviderMeta(message.providerMeta);
    if (replay) {
      // Verbatim replay (reasoning items included); output items are valid input items in the Responses API.
      items.push(...(replay as unknown as ResponseInputItem[]));
      continue;
    }
    // No (or foreign) metadata: rebuild the turn from the neutral parts.
    for (const part of message.content) {
      if (part.type === "text") {
        items.push({ role: "assistant", content: part.text });
      } else {
        items.push({
          type: "function_call",
          call_id: part.call.id,
          name: part.call.name,
          arguments: typeof part.call.input === "string" ? part.call.input : JSON.stringify(part.call.input ?? {}),
        });
      }
    }
  }
  return items;
}

function readProviderMeta(meta: unknown): ResponseOutputItem[] | null {
  if (typeof meta !== "object" || meta === null) return null;
  const candidate = meta as Partial<OpenAIProviderMeta>;
  return candidate.provider === "openai" && Array.isArray(candidate.output) ? candidate.output : null;
}

function toFunctionTool(tool: ToolDef): FunctionTool {
  const generated = zodResponsesFunction({
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  });
  return {
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: stripUnsupportedKeywords(generated.parameters ?? {}),
    strict: true,
  };
}

function toTextFormat(name: string, schema: z.ZodType): ResponseFormatTextJSONSchemaConfig {
  const generated = zodTextFormat(schema, name);
  return { type: "json_schema", name, strict: true, schema: stripUnsupportedKeywords(generated.schema) };
}

/** JSON Schema keywords outside OpenAI's strict-mode subset. Core re-validates them with Zod after the call. */
const UNSUPPORTED_KEYWORDS = ["minLength", "maxLength"] as const;
const SCHEMA_MAP_KEYWORDS = ["properties", "definitions", "$defs", "patternProperties"] as const;
const SCHEMA_KEYWORDS = ["items", "additionalProperties", "not", "contains"] as const;
const SCHEMA_ARRAY_KEYWORDS = ["anyOf", "allOf", "oneOf", "prefixItems"] as const;

/**
 * Removes string-length keywords from a JSON Schema (ARCHITECTURE.md: adapters may strip limits; core enforces
 * them). Walks only schema positions, so a property that happens to be named `minLength` is kept.
 */
export function stripUnsupportedKeywords(schema: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(schema);
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return;
    const record = node as Record<string, unknown>;
    for (const keyword of UNSUPPORTED_KEYWORDS) {
      if (typeof record[keyword] === "number") delete record[keyword];
    }
    for (const keyword of SCHEMA_MAP_KEYWORDS) {
      const map = record[keyword];
      if (typeof map === "object" && map !== null) Object.values(map).forEach(visit);
    }
    for (const keyword of SCHEMA_KEYWORDS) visit(record[keyword]);
    for (const keyword of SCHEMA_ARRAY_KEYWORDS) {
      const list = record[keyword];
      if (Array.isArray(list)) list.forEach(visit);
    }
  };
  visit(copy);
  return copy;
}

function requestOptions(opts?: ChatOptions): { signal: AbortSignal } | undefined {
  return opts?.signal ? { signal: opts.signal } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Response mapping

function mapResponse(response: OpenAIResponse, fallbackModel: string): ChatResponse {
  if (response.status === "failed") throw responseFailure(response);

  const output = response.output ?? [];
  const content: AssistantPart[] = [];
  const toolCalls: ToolCall[] = [];
  let refused = false;

  for (const item of output) {
    if (item.type === "message") {
      for (const part of item.content) {
        if (part.type === "output_text") content.push({ type: "text", text: part.text });
        else if (part.type === "refusal") refused = true;
      }
    } else if (item.type === "function_call") {
      const call = toToolCall(item);
      toolCalls.push(call);
      content.push({ type: "tool_call", call });
    }
    // Reasoning and other items carry no neutral content; they live in providerMeta for replay.
  }

  const providerMeta: OpenAIProviderMeta = { provider: "openai", output };
  return {
    message: { role: "assistant", content, providerMeta },
    text: content.map((part) => (part.type === "text" ? part.text : "")).join(""),
    toolCalls,
    stopReason: toStopReason(response, refused, toolCalls.length > 0),
    usage: mapUsage(response.usage),
    model: response.model || fallbackModel,
  };
}

function toToolCall(item: ResponseFunctionToolCall): ToolCall {
  let input: unknown;
  try {
    input = JSON.parse(item.arguments);
  } catch {
    // Left as the raw string so the caller's schema validation fails cleanly instead of crashing here.
    input = item.arguments;
  }
  return { id: item.call_id, name: item.name, input };
}

function toStopReason(response: OpenAIResponse, refused: boolean, hasToolCalls: boolean): StopReason {
  const incompleteReason = response.incomplete_details?.reason;
  if (refused || incompleteReason === "content_filter") return "refusal";
  if (response.status === "incomplete") return incompleteReason === "max_output_tokens" ? "max_tokens" : "other";
  if (hasToolCalls) return "tool_use";
  return response.status === "completed" ? "end_turn" : "other";
}

/**
 * Normalised to the Anthropic convention used across providers: `inputTokens` excludes cache reads and writes,
 * which are reported separately (OpenAI's `input_tokens` includes them).
 */
function mapUsage(usage: ResponseUsage | null | undefined): TokenUsage {
  if (!usage) return { inputTokens: 0, outputTokens: 0 };
  const cacheReadTokens = usage.input_tokens_details?.cached_tokens ?? 0;
  const cacheWriteTokens = usage.input_tokens_details?.cache_write_tokens ?? 0;
  return {
    inputTokens: Math.max(0, usage.input_tokens - cacheReadTokens - cacheWriteTokens),
    outputTokens: usage.output_tokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Errors

function kindForStatus(status: number | undefined): ProviderErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status !== undefined && status >= 500) return "overloaded";
  return "unknown";
}

function kindForErrorCode(code: string | null | undefined): ProviderErrorKind {
  if (code === "rate_limit_exceeded") return "rate_limit";
  if (code === "server_error") return "overloaded";
  return "unknown";
}

/** Only identifier-like codes are copied into causes; anything else could echo request content. */
function safeCode(code: unknown): string | undefined {
  return typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : undefined;
}

/** A diagnostic cause with status/code/request id only: SDK messages can quote (part of) the API key. */
function sanitizedCause(status: number | undefined, code: unknown, requestId?: string | null): Error {
  const details = [`status ${status ?? "none"}`];
  const safe = safeCode(code);
  if (safe) details.push(`code ${safe}`);
  if (requestId && safeCode(requestId)) details.push(`request ${requestId}`);
  return new Error(`OpenAI API error (${details.join(", ")})`);
}

function responseFailure(response: OpenAIResponse): ProviderError {
  const code = response.error?.code;
  return new ProviderError(kindForErrorCode(code), undefined, { cause: sanitizedCause(undefined, code) });
}

function streamErrorEvent(event: ResponseErrorEvent): ProviderError {
  return new ProviderError(kindForErrorCode(event.code), undefined, { cause: sanitizedCause(undefined, event.code) });
}

/** Maps SDK errors to `ProviderError`; aborts and non-SDK errors (programming bugs) propagate unchanged. */
function toProviderError(err: unknown): unknown {
  if (err instanceof ProviderError || err instanceof APIUserAbortError) return err;
  if (err instanceof APIConnectionError) {
    return new ProviderError("unknown", "Could not reach the AI provider. Please try again shortly.", {
      retryable: true,
      cause: sanitizedCause(undefined, undefined),
    });
  }
  if (err instanceof APIError) {
    const kind = kindForStatus(err.status);
    // An exhausted quota also returns 429 but will not clear by retrying.
    const retryable = kind === "rate_limit" ? err.code !== "insufficient_quota" : undefined;
    return new ProviderError(kind, undefined, {
      status: err.status,
      retryable,
      cause: sanitizedCause(err.status, err.code, err.requestID),
    });
  }
  return err;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<ResponseStreamEvent> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}
