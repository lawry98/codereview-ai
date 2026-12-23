/**
 * The eval budget guard: a hard USD cap (`EVAL_BUDGET_USD`) for metered providers, and exact metering of the spend.
 *
 * `createBudgetedProvider` wraps an `LLMProvider`. Before every call it computes a deliberately pessimistic worst case
 * for that call (request bytes / 2 tokens at the highest input-side rate, plus `maxTokens` at the output rate) and
 * refuses the call with `BudgetExceededError` when the spend so far plus that worst case could pass the cap. Calls it
 * lets through are metered with `costUsd(response.usage, price)`. The cap therefore holds before a call is made, not
 * after (see DECISIONS P3-plan-06). A call that ends without a response for any reason but an error from the provider
 * (it was aborted, e.g. by the agent's wall-time deadline, or a stream was closed early) may still be billed, so its
 * worst case stays counted against the cap for the rest of the run (DECISIONS P3-gate-01).
 *
 * SDK-free apart from zod; reads prices only through `llm/pricing.ts`.
 */
import { z } from "zod";

import { HARD_AGENT_LIMITS } from "../agent/types";
import { ConfigError, CoreError } from "../errors";
import { costUsd, maxInputRatePerToken, outputRatePerToken, type ModelPrice } from "../llm/pricing";
import type { ChatOptions, ChatRequest, ChatResponse, LLMProvider, StreamEvent } from "../llm/types";

/** Name of the environment variable that caps eval spend in USD. */
export const EVAL_BUDGET_ENV_VAR = "EVAL_BUDGET_USD";

/** Budget used when `EVAL_BUDGET_USD` is unset or blank. */
export const DEFAULT_EVAL_BUDGET_USD = 10;

/** A plain decimal: digits with an optional fractional part (no sign, exponent, separators or `Infinity`). */
const DECIMAL = /^\d+(?:\.\d+)?$/;

/**
 * Parses `EVAL_BUDGET_USD`. Unset or blank -> `DEFAULT_EVAL_BUDGET_USD`; a finite decimal greater than 0 -> that value.
 * Anything else (0, a negative number, `abc`, `Infinity`, `1e999`, ...) throws a `ConfigError` naming the variable:
 * a spend cap fails closed and never falls back to the default. The message does not echo the value.
 */
export function parseEvalBudgetUsd(raw: string | undefined): number {
  const text = raw?.trim() ?? "";
  if (text === "") return DEFAULT_EVAL_BUDGET_USD;
  const value = DECIMAL.test(text) ? Number(text) : Number.NaN;
  if (!Number.isFinite(value) || value <= 0) {
    throw new ConfigError(
      `${EVAL_BUDGET_ENV_VAR} must be a number of US dollars greater than 0, for example 10 or 2.50.`,
    );
  }
  return value;
}

const encoder = new TextEncoder();

/**
 * Deliberately pessimistic token estimate for a request: ceil(UTF-8 bytes / 2) of the JSON of its system prompt,
 * messages (including opaque `providerMeta`), tools (name, description and input JSON Schema, as the adapters send
 * them) and response format (its JSON Schema). Real tokenizers average well above 2 bytes per token for code and prose.
 */
export function estimateRequestTokens(req: ChatRequest): number {
  const serialised = JSON.stringify({
    system: req.system,
    messages: req.messages,
    tools: req.tools?.map((tool) => ({
      name: tool.name,
      description: tool.description,
      schema: z.toJSONSchema(tool.inputSchema, { io: "input" }),
    })),
    responseFormat: req.responseFormat && {
      name: req.responseFormat.name,
      schema: z.toJSONSchema(req.responseFormat.schema),
    },
  });
  return Math.ceil(encoder.encode(serialised).length / 2);
}

/**
 * Worst-case USD cost of one call: `estimateRequestTokens(req)` at the highest input-side rate (plain input, cache
 * read or cache write) plus `req.maxTokens` (or the hard per-turn output cap when unset) at the output rate.
 */
export function worstCaseCallUsd(req: ChatRequest, price: ModelPrice): number {
  const maxOutputTokens = req.maxTokens ?? HARD_AGENT_LIMITS.maxOutputTokensPerTurn;
  return estimateRequestTokens(req) * maxInputRatePerToken(price) + maxOutputTokens * outputRatePerToken(price);
}

/** Fixed message of `BudgetExceededError` (no amounts, so it reads the same in every surface). */
export const BUDGET_EXCEEDED_MESSAGE = "Eval budget reached: the next model call could exceed EVAL_BUDGET_USD.";

/** A model call was refused before it was made, because it could have pushed spend past the eval budget. */
export class BudgetExceededError extends CoreError {
  /** Metered spend in USD when the call was refused. */
  readonly spentUsd: number;
  /** The cap in USD. */
  readonly budgetUsd: number;

  constructor(spentUsd: number, budgetUsd: number) {
    super("budget_exceeded", BUDGET_EXCEEDED_MESSAGE);
    this.name = "BudgetExceededError";
    this.spentUsd = spentUsd;
    this.budgetUsd = budgetUsd;
  }
}

export function isBudgetExceededError(error: unknown): error is BudgetExceededError {
  return error instanceof BudgetExceededError;
}

export interface BudgetOptions {
  /** Price of the wrapped provider's model (`getModelPrice`); callers refuse unpriced models before wrapping. */
  price: ModelPrice;
  /** The cap in USD (`parseEvalBudgetUsd`); a finite number greater than 0. */
  budgetUsd: number;
}

export interface BudgetedProvider {
  /** The guarded provider: same `id`, `model` and `simulated` as the wrapped one. */
  provider: LLMProvider;
  /** USD metered so far: the sum of `costUsd` over every response received. */
  spentUsd(): number;
  /** Calls passed on to the wrapped provider (refused calls excluded; failed calls included). */
  calls(): number;
}

/**
 * Wraps `provider` with the budget guard. `chat` and `stream` throw `BudgetExceededError` without calling the wrapped
 * provider when the spend so far, plus the worst case of calls still in flight, plus the worst case of this call could
 * pass `budgetUsd`; otherwise they call it and meter the response's usage (for `stream`, the final `response` event).
 * Errors from the wrapped provider propagate unchanged and are not metered (their usage is unknown); nothing retries.
 * A call that ends without a response while its signal is aborted, or a stream closed before its `response` event, is
 * not metered either, but it may still be billed: its worst case is held against the cap (never added to
 * `spentUsd()`), so later calls cannot spend that headroom.
 */
export function createBudgetedProvider(provider: LLMProvider, options: BudgetOptions): BudgetedProvider {
  const { price, budgetUsd } = options;
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    throw new ConfigError(`The eval budget (${EVAL_BUDGET_ENV_VAR}) must be a finite number of USD greater than 0.`);
  }

  let spent = 0;
  let calls = 0;
  // Worst cases reserved by calls in flight, so concurrent calls sharing this guard cannot pass the cap together.
  let reserved = 0;
  let inFlight = 0;
  // Worst cases of calls that ended without a response other than by a provider error: possibly billed, never metered.
  let held = 0;

  /**
   * Reserves the call's worst case and returns its release (call it once, when the call settles, with whether its
   * worst case must stay held), or refuses the call. Written as `!(... <= cap)` so a NaN amount also refuses.
   */
  function reserve(req: ChatRequest): (hold: boolean) => void {
    const worstCase = worstCaseCallUsd(req, price);
    if (!(spent + held + reserved + worstCase <= budgetUsd)) throw new BudgetExceededError(spent, budgetUsd);
    reserved += worstCase;
    inFlight += 1;
    calls += 1;
    return (hold) => {
      inFlight -= 1;
      // Reset at zero so repeated add/subtract never leaves floating-point residue behind.
      reserved = inFlight === 0 ? 0 : reserved - worstCase;
      if (hold) held += worstCase;
    };
  }

  /** Whether a call that settled without a metered response may still have been billed. */
  const mayBeBilled = (failedWithProviderError: boolean, opts?: ChatOptions) =>
    !failedWithProviderError || opts?.signal?.aborted === true;

  function meter(response: ChatResponse): void {
    spent += costUsd(response.usage, price);
  }

  const guarded: LLMProvider = {
    id: provider.id,
    model: provider.model,
    simulated: provider.simulated,
    async chat(req: ChatRequest, opts?: ChatOptions): Promise<ChatResponse> {
      const release = reserve(req);
      let metered = false;
      let failed = false;
      try {
        const response = await provider.chat(req, opts);
        meter(response);
        metered = true;
        return response;
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        release(!metered && mayBeBilled(failed, opts));
      }
    },
    async *stream(req: ChatRequest, opts?: ChatOptions): AsyncGenerator<StreamEvent> {
      const release = reserve(req);
      let metered = false;
      let failed = false;
      try {
        for await (const event of provider.stream(req, opts)) {
          if (event.type === "response") {
            meter(event.response);
            metered = true;
          }
          yield event;
        }
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        release(!metered && mayBeBilled(failed, opts));
      }
    },
  };

  return { provider: guarded, spentUsd: () => spent, calls: () => calls };
}
