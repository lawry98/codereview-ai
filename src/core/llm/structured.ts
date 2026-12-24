/**
 * Structured output: the one place where model text is turned into typed data.
 *
 * `generateStructured` asks the provider for provider-native structured output (`responseFormat`), then
 * `JSON.parse`s `response.text` and validates it with Zod. On a JSON or schema failure (or a response cut off
 * at the token limit) it appends the assistant turn plus one repair turn listing the issues and retries once;
 * a second failure throws `OutputValidationError`. A refusal throws `ProviderError('refusal')` immediately.
 * No regex or code-fence stripping: providers are asked for raw JSON, so anything else is a failed attempt.
 */
import type { z } from "zod";

import { formatIssues, OutputValidationError, ProviderError } from "../errors";
import type { AssistantMessage, ChatResponse, LLMProvider, Message, TokenUsage } from "./types";

/** First attempt plus exactly one repair retry. */
export const MAX_STRUCTURED_ATTEMPTS = 2;

/** Cap on the issues quoted in the repair turn and kept on `OutputValidationError`, to bound prompt size. */
export const MAX_REPAIR_ISSUES = 20;

export interface GenerateStructuredOptions<S extends z.ZodType> {
  provider: LLMProvider;
  /** Strict-compatible Zod schema (see ARCHITECTURE.md); sent as `responseFormat` and used for validation. */
  schema: S;
  /** Schema name passed to the provider (e.g. `"review_result"`). */
  name: string;
  system?: string;
  messages: readonly Message[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface StructuredResult<T> {
  value: T;
  /** Token usage summed over every attempt. */
  usage: TokenUsage;
  /** 1 when the first response was valid, 2 when the repair retry was needed. */
  attempts: number;
  /** Model that served the final (valid) response. */
  model: string;
}

type AttemptCheck<T> = { ok: true; value: T } | { ok: false; issues: string[]; cause?: unknown };

/** Adds two usage records; cache counters stay absent unless either side reports them. */
export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const sum: TokenUsage = {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
  if (a.cacheReadTokens !== undefined || b.cacheReadTokens !== undefined) {
    sum.cacheReadTokens = (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0);
  }
  if (a.cacheWriteTokens !== undefined || b.cacheWriteTokens !== undefined) {
    sum.cacheWriteTokens = (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0);
  }
  return sum;
}

/** Requests structured output, validates it and repairs once. See the module comment for the contract. */
export async function generateStructured<S extends z.ZodType>(
  options: GenerateStructuredOptions<S>,
): Promise<StructuredResult<z.output<S>>> {
  const { provider, schema, name, system, maxTokens, signal } = options;
  // Never mutate the caller's history; the repair turn only lives in this call.
  const messages: Message[] = [...options.messages];
  let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };

  for (let attempt = 1; ; attempt++) {
    const response = await provider.chat(
      { system, messages: [...messages], maxTokens, responseFormat: { name, schema } },
      { signal },
    );
    usage = addUsage(usage, response.usage);

    if (response.stopReason === "refusal") {
      throw new ProviderError("refusal");
    }

    const check = checkResponse(schema, response);
    if (check.ok) {
      return { value: check.value, usage, attempts: attempt, model: response.model };
    }

    if (attempt >= MAX_STRUCTURED_ATTEMPTS) {
      throw new OutputValidationError(
        "The AI provider returned a response that did not match the expected format.",
        { issues: capIssues(check.issues), attempts: attempt, cause: check.cause },
      );
    }

    if (hasContent(response.message)) messages.push(response.message);
    messages.push({ role: "user", content: buildRepairMessage(name, check.issues) });
  }
}

function checkResponse<S extends z.ZodType>(schema: S, response: ChatResponse): AttemptCheck<z.output<S>> {
  if (response.stopReason === "max_tokens") {
    return {
      ok: false,
      issues: ["(root): Response was cut off at the output token limit; send a shorter, complete JSON object"],
    };
  }

  let data: unknown;
  try {
    data = JSON.parse(response.text);
  } catch (error) {
    // The SyntaxError message quotes model output; keep it as `cause` only, never in the issue text.
    return { ok: false, issues: ["(root): Response was not valid JSON"], cause: error };
  }

  const parsed = schema.safeParse(data);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, issues: formatIssues(parsed.error.issues), cause: parsed.error };
}

/** An assistant turn with no parts would be rejected by providers, so it is not replayed. */
function hasContent(message: AssistantMessage): boolean {
  return message.content.length > 0;
}

function capIssues(issues: readonly string[]): string[] {
  if (issues.length <= MAX_REPAIR_ISSUES) return [...issues];
  return [...issues.slice(0, MAX_REPAIR_ISSUES), `...and ${issues.length - MAX_REPAIR_ISSUES} more`];
}

function buildRepairMessage(name: string, issues: readonly string[]): string {
  return [
    `Your previous response did not match the required JSON schema "${name}".`,
    "Problems:",
    ...capIssues(issues).map((issue) => `- ${issue}`),
    "Respond again with only one complete JSON object that matches the schema, with no other text.",
  ].join("\n");
}
