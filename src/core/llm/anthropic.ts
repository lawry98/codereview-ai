/**
 * Anthropic adapter: implements `LLMProvider` on `@anthropic-ai/sdk` (Messages API).
 *
 * Model rules (ARCHITECTURE.md "LLMProvider"): default `claude-opus-5-5`, `max_tokens` 16000, and the request never
 * carries `temperature`, `thinking` (always adaptive on this model) or a forced `tool_choice` (any/tool returns 400).
 * Structured output goes through `output_config.format`; validation and the repair retry live in `structured.ts`.
 *
 * The SDK client is built lazily on first use, so constructing a provider never needs network or a live key.
 * Tests inject a fake `client` with the same structural surface.
 */
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type {
  ContentBlock,
  ContentBlockParam,
  JSONOutputFormat,
  Message as AnthropicMessage,
  MessageCreateParamsNonStreaming,
  MessageParam,
  RawMessageStreamEvent,
  StopReason as AnthropicStopReason,
  Tool,
  ToolResultBlockParam,
  Usage,
} from "@anthropic-ai/sdk/resources/messages";
import { z } from "zod";

import { DEFAULT_ANTHROPIC_MODEL } from "../config";
import { ConfigError, CoreError, ProviderError, type ProviderErrorKind } from "../errors";
import type {
  AssistantMessage,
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

export const DEFAULT_ANTHROPIC_MAX_TOKENS = 16_000;

/**
 * Largest `max_tokens` the SDK accepts on a non-streaming request (it refuses requests expected to exceed its
 * 10-minute timeout, estimated at 128k tokens/hour). Above it, `chat()` streams and returns the final message.
 */
export const MAX_NON_STREAMING_TOKENS = 21_333;

/** Request options the adapter passes to the SDK (a subset of the SDK's `RequestOptions`). */
export type AnthropicRequestOptions = { signal?: AbortSignal };

/** The part of `MessageStream` the adapter uses: raw SSE events, then the accumulated final message. */
export interface AnthropicStreamLike extends AsyncIterable<RawMessageStreamEvent> {
  finalMessage(): Promise<AnthropicMessage>;
  abort?(): void;
}

/** The part of the SDK client the adapter uses. The real `Anthropic` client satisfies it; tests pass a fake. */
export interface AnthropicClientLike {
  messages: {
    create(body: MessageCreateParamsNonStreaming, options?: AnthropicRequestOptions): Promise<AnthropicMessage>;
    stream(body: MessageCreateParamsNonStreaming, options?: AnthropicRequestOptions): AnthropicStreamLike;
  };
}

export interface AnthropicProviderOptions {
  /** Required unless `client` is given. Never logged or included in error messages. */
  apiKey?: string | null;
  model?: string;
  /** Default `max_tokens`; a request's `maxTokens` overrides it. */
  maxTokens?: number;
  /** Injected SDK client (tests). When omitted, a real client is constructed on first use. */
  client?: AnthropicClientLike;
}

/**
 * Shape of `AssistantMessage.providerMeta` produced by this adapter: the raw content blocks (thinking blocks with
 * their signatures included), replayed verbatim when the message is sent back.
 */
export type AnthropicProviderMeta = { provider: "anthropic"; content: ContentBlock[] };

export function createAnthropicProvider(options: AnthropicProviderOptions): LLMProvider {
  const model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
  const defaultMaxTokens = options.maxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS;
  const apiKey = options.apiKey?.trim() ? options.apiKey : null;
  if (!options.client && !apiKey) {
    throw new ConfigError("ANTHROPIC_API_KEY is required for the Anthropic provider.");
  }

  let client: AnthropicClientLike | undefined = options.client;
  const getClient = (): AnthropicClientLike => {
    client ??= new Anthropic({ apiKey });
    return client;
  };

  return {
    id: "anthropic",
    model,
    simulated: false,

    async chat(req: ChatRequest, opts?: ChatOptions): Promise<ChatResponse> {
      const params = toAnthropicParams(req, model, defaultMaxTokens);
      try {
        const { messages } = getClient();
        const message =
          params.max_tokens > MAX_NON_STREAMING_TOKENS
            ? await messages.stream(params, requestOptions(opts)).finalMessage()
            : await messages.create(params, requestOptions(opts));
        return toChatResponse(message);
      } catch (error) {
        throw toProviderError(error);
      }
    },

    async *stream(req: ChatRequest, opts?: ChatOptions): AsyncIterable<StreamEvent> {
      const params = toAnthropicParams(req, model, defaultMaxTokens);
      let stream: AnthropicStreamLike | undefined;
      let finished = false;
      try {
        stream = getClient().messages.stream(params, requestOptions(opts));
        const blocks = new Map<number, PendingToolUse>();
        for await (const event of stream) {
          if (event.type === "content_block_start") {
            if (event.content_block.type === "tool_use") {
              const { id, name } = event.content_block;
              blocks.set(event.index, { id, name, json: "" });
            }
          } else if (event.type === "content_block_delta") {
            if (event.delta.type === "text_delta") {
              yield { type: "text_delta", text: event.delta.text };
            } else if (event.delta.type === "input_json_delta") {
              const pending = blocks.get(event.index);
              if (pending) pending.json += event.delta.partial_json;
            }
          } else if (event.type === "content_block_stop") {
            const pending = blocks.get(event.index);
            if (pending) {
              blocks.delete(event.index);
              yield { type: "tool_call", call: completeToolCall(pending) };
            }
          }
        }
        const message = await stream.finalMessage();
        finished = true;
        yield { type: "response", response: toChatResponse(message) };
      } catch (error) {
        finished = true;
        throw toProviderError(error);
      } finally {
        // The consumer stopped early (break/return): cancel the HTTP request instead of draining it.
        if (!finished) stream?.abort?.();
      }
    },
  };
}

type PendingToolUse = { id: string; name: string; json: string };

function requestOptions(opts?: ChatOptions): AnthropicRequestOptions | undefined {
  return opts?.signal ? { signal: opts.signal } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Request mapping
// ---------------------------------------------------------------------------------------------------------------

/** Builds Messages API params. Deliberately never sets `temperature`, `thinking`, `tool_choice` or sampling params. */
export function toAnthropicParams(
  req: ChatRequest,
  model: string,
  defaultMaxTokens: number = DEFAULT_ANTHROPIC_MAX_TOKENS,
): MessageCreateParamsNonStreaming {
  const params: MessageCreateParamsNonStreaming = {
    model,
    max_tokens: req.maxTokens ?? defaultMaxTokens,
    messages: req.messages.map(toAnthropicMessage),
  };
  if (req.system) params.system = req.system;
  if (req.tools && req.tools.length > 0) params.tools = req.tools.map(toAnthropicTool);
  if (req.responseFormat) {
    params.output_config = { format: toOutputFormat(req.responseFormat.schema) };
  }
  return params;
}

/**
 * Converts a strict-compatible Zod schema with the SDK helper. Only `type` and `schema` are sent: the helper's
 * `parse` function would make the SDK parse/validate (and throw) itself, bypassing core's repair retry.
 */
function toOutputFormat(schema: z.ZodType): JSONOutputFormat {
  const format = zodOutputFormat(schema);
  return { type: format.type, schema: format.schema };
}

function toAnthropicTool(tool: ToolDef): Tool {
  let json: Record<string, unknown>;
  try {
    json = { ...(z.toJSONSchema(tool.inputSchema, { io: "input" }) as Record<string, unknown>) };
  } catch (cause) {
    throw new ConfigError(`Tool "${tool.name}" has an input schema that cannot be converted to JSON Schema.`, {
      cause,
    });
  }
  delete json.$schema;
  if (json.type !== "object") {
    throw new ConfigError(`Tool "${tool.name}" must use a Zod object as its input schema.`);
  }
  return {
    name: tool.name,
    description: tool.description,
    input_schema: json as Tool.InputSchema,
  };
}

function toAnthropicMessage(message: Message): MessageParam {
  if (message.role === "user") {
    if (typeof message.content === "string") return { role: "user", content: message.content };
    // The API requires tool_result blocks to come before any other block in a user turn.
    const toolResults: ToolResultBlockParam[] = [];
    const others: ContentBlockParam[] = [];
    for (const part of message.content) {
      if (part.type === "tool_result") {
        toolResults.push({
          type: "tool_result",
          tool_use_id: part.callId,
          content: part.content,
          ...(part.isError ? { is_error: true } : {}),
        });
      } else {
        others.push({ type: "text", text: part.text });
      }
    }
    return { role: "user", content: [...toolResults, ...others] };
  }
  return { role: "assistant", content: toAssistantContent(message) };
}

function toAssistantContent(message: AssistantMessage): ContentBlockParam[] {
  const meta = readProviderMeta(message.providerMeta);
  // Replay what the API returned, unchanged: thinking blocks are tied to the conversation (DECISIONS P0-plan-08).
  if (meta) return meta.content as ContentBlockParam[];
  const blocks: ContentBlockParam[] = [];
  for (const part of message.content) {
    if (part.type === "text") {
      if (part.text) blocks.push({ type: "text", text: part.text }); // the API rejects empty text blocks
    } else {
      blocks.push({ type: "tool_use", id: part.call.id, name: part.call.name, input: part.call.input });
    }
  }
  return blocks;
}

function readProviderMeta(meta: unknown): AnthropicProviderMeta | null {
  if (typeof meta !== "object" || meta === null) return null;
  const candidate = meta as Partial<AnthropicProviderMeta>;
  return candidate.provider === "anthropic" && Array.isArray(candidate.content)
    ? (candidate as AnthropicProviderMeta)
    : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Response mapping
// ---------------------------------------------------------------------------------------------------------------

export function toChatResponse(message: AnthropicMessage): ChatResponse {
  const content: AssistantPart[] = [];
  const toolCalls: ToolCall[] = [];
  let text = "";
  for (const block of message.content) {
    if (block.type === "text") {
      text += block.text;
      content.push({ type: "text", text: block.text });
    } else if (block.type === "tool_use") {
      const call: ToolCall = { id: block.id, name: block.name, input: block.input };
      toolCalls.push(call);
      content.push({ type: "tool_call", call });
    }
    // thinking / redacted_thinking / server tool blocks: kept only in providerMeta.
  }
  const providerMeta: AnthropicProviderMeta = { provider: "anthropic", content: message.content };
  return {
    message: { role: "assistant", content, providerMeta },
    text,
    toolCalls,
    stopReason: toStopReason(message.stop_reason),
    usage: toTokenUsage(message.usage),
    model: message.model,
  };
}

function toStopReason(reason: AnthropicStopReason | null): StopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      // pause_turn, null, and values newer than this SDK's types.
      return "other";
  }
}

/** Provider values as reported: Anthropic's `input_tokens` excludes cache reads/writes, which are separate. */
function toTokenUsage(usage: Usage): TokenUsage {
  const result: TokenUsage = { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens };
  if (usage.cache_read_input_tokens != null) result.cacheReadTokens = usage.cache_read_input_tokens;
  if (usage.cache_creation_input_tokens != null) result.cacheWriteTokens = usage.cache_creation_input_tokens;
  return result;
}

function completeToolCall(pending: PendingToolUse): ToolCall {
  let input: unknown = {};
  if (pending.json.trim()) {
    try {
      input = JSON.parse(pending.json);
    } catch {
      // Leave the raw string: the caller's schema validation then fails cleanly.
      input = pending.json;
    }
  }
  return { id: pending.id, name: pending.name, input };
}

// ---------------------------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------------------------

/**
 * Maps SDK failures to `ProviderError` (401/403 auth, 429 rate_limit, 5xx/529 overloaded, else unknown).
 * Messages come from `ProviderError`'s fixed texts, never from the SDK, so neither keys nor response bodies leak.
 * A caller-initiated abort is rethrown unchanged.
 */
export function toProviderError(error: unknown): unknown {
  if (error instanceof CoreError) return error;
  if (error instanceof Anthropic.APIUserAbortError) return error;
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError("unknown", "Could not reach the AI provider. Please try again shortly.", {
      cause: error,
      retryable: true,
    });
  }
  if (error instanceof Anthropic.APIError) {
    const status = typeof error.status === "number" ? error.status : undefined;
    return new ProviderError(kindForStatus(status), undefined, { status, cause: error });
  }
  return new ProviderError("unknown", undefined, { cause: error });
}

function kindForStatus(status: number | undefined): ProviderErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status !== undefined && status >= 500) return "overloaded"; // includes 529 overloaded_error
  return "unknown";
}
