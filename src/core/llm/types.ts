/**
 * Provider-neutral LLM contract (types only). Adapters in this folder translate it to each SDK;
 * core code (structured output, review engine, agent loop) only ever talks to `LLMProvider`.
 * See ARCHITECTURE.md "LLMProvider" for the rules every adapter follows.
 */
import type { z } from "zod";

export type ProviderId = "anthropic" | "openai" | "mock";

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

/** A tool the model may call. Adapters convert `inputSchema` with `z.toJSONSchema`. */
export type ToolDef = { name: string; description: string; inputSchema: z.ZodType };

/** A tool call requested by the model. `input` is unvalidated; the caller validates it against the tool schema. */
export type ToolCall = { id: string; name: string; input: unknown };

export type UserPart =
  | { type: "text"; text: string }
  | { type: "tool_result"; callId: string; content: string; isError?: boolean };

export type AssistantPart = { type: "text"; text: string } | { type: "tool_call"; call: ToolCall };

export type UserMessage = { role: "user"; content: string | UserPart[] };

export type AssistantMessage = {
  role: "assistant";
  content: AssistantPart[];
  /**
   * Opaque provider data (raw Anthropic content blocks incl. thinking, OpenAI output items incl. reasoning).
   * The adapter that produced it replays it verbatim when this message is sent back; histories are append-only.
   */
  providerMeta?: unknown;
};

export type Message = UserMessage | AssistantMessage;

export type ChatRequest = {
  system?: string;
  messages: Message[];
  tools?: ToolDef[];
  maxTokens?: number;
  /** Provider-native structured output. The schema must be strict-compatible (see ARCHITECTURE.md). */
  responseFormat?: { name: string; schema: z.ZodType };
};

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "other";

export type ChatResponse = {
  message: AssistantMessage;
  /** Concatenated text parts of `message` (thinking/reasoning excluded). */
  text: string;
  toolCalls: ToolCall[];
  stopReason: StopReason;
  usage: TokenUsage;
  /** Model that actually served the request. */
  model: string;
};

/** Streaming events; `response` is always the last event of a stream. */
export type StreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "response"; response: ChatResponse };

export type ChatOptions = { signal?: AbortSignal };

export interface LLMProvider {
  readonly id: ProviderId;
  readonly model: string;
  /** True only for the Mock provider: its output is simulated and must be labelled as such. */
  readonly simulated: boolean;
  chat(req: ChatRequest, opts?: ChatOptions): Promise<ChatResponse>;
  stream(req: ChatRequest, opts?: ChatOptions): AsyncIterable<StreamEvent>;
}
