/**
 * The one price table (USD per million tokens) and the one cost formula. The eval budget guard, eval results and the
 * `/evals` methodology all read prices from here; nothing else hard-codes a rate.
 *
 * SDK-free (zod and `PROVIDER_IDS` only), so client components may import it directly (`@/core/llm/pricing`).
 *
 * Every row carries `asOf` and `source`. Prices change: before a live run, check every row against the provider's
 * pricing page (FOLLOWUPS P3-F01). A model without a row is unpriced (`getModelPrice` returns `null`); callers refuse
 * to meter it instead of guessing.
 */
import { z } from "zod";

import { PROVIDER_IDS } from "../config";
import type { ProviderId, TokenUsage } from "./types";

const TOKENS_PER_MTOK = 1_000_000;

/** Wildcard model id; only the mock row may use it (every Mock model costs nothing). */
export const ANY_MODEL = "*";

export const MAX_PRICE_MODEL_LENGTH = 200;
export const MAX_PRICE_SOURCE_LENGTH = 500;

const usdPerMTok = z.number().finite().nonnegative();

/** One model's prices in USD per million tokens. `inputPerMTok` applies to input tokens that are not cache reads or writes. */
export const ModelPriceSchema = z
  .object({
    provider: z.enum(PROVIDER_IDS),
    /** Exact model id as the provider reports it; `'*'` only for the mock row. */
    model: z.string().min(1).max(MAX_PRICE_MODEL_LENGTH),
    inputPerMTok: usdPerMTok,
    outputPerMTok: usdPerMTok,
    cacheReadPerMTok: usdPerMTok,
    cacheWritePerMTok: usdPerMTok,
    /** Date the price was taken from `source` (YYYY-MM-DD). */
    asOf: z.iso.date(),
    /** Where the price comes from, and how far it is verified. */
    source: z.string().min(1).max(MAX_PRICE_SOURCE_LENGTH),
  })
  .refine((price) => price.model !== ANY_MODEL || price.provider === "mock", {
    message: `model "${ANY_MODEL}" is only allowed for the mock provider`,
    path: ["model"],
  });

export type ModelPrice = z.infer<typeof ModelPriceSchema>;

/** A price table: valid rows and at most one row per (provider, model). */
export const PriceTableSchema = z.array(ModelPriceSchema).superRefine((rows, ctx) => {
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const key = `${row.provider}\u0000${row.model}`;
    if (seen.has(key)) {
      ctx.addIssue({
        code: "custom",
        message: `duplicate price row for ${row.provider} ${row.model}`,
        path: [index, "model"],
      });
    }
    seen.add(key);
  });
});

const ANTHROPIC_AS_OF = "2026-12-10";
const ANTHROPIC_SOURCE =
  "Anthropic API pricing (claude-api model table cached 2026-12-10); cache write = 5-minute TTL, 1.25x input";

const OPENAI_GPT5_SOURCE =
  "OpenAI gpt-5 launch price (2025-08-07), not verified in this environment: confirm before a live run (P3-F01); " +
  "no cache-write premium, so cache write = input";

const MOCK_SOURCE = "Mock provider: simulated, costs nothing";

/** Every known price. Deeply frozen and validated at load, so an invalid or duplicate row can never ship. */
export const PRICE_TABLE: readonly Readonly<ModelPrice>[] = Object.freeze(
  PriceTableSchema.parse([
    {
      provider: "anthropic",
      model: "claude-opus-5-5",
      inputPerMTok: 4,
      outputPerMTok: 20,
      cacheReadPerMTok: 0.2,
      cacheWritePerMTok: 5,
      asOf: ANTHROPIC_AS_OF,
      source: ANTHROPIC_SOURCE,
    },
    {
      provider: "anthropic",
      model: "claude-opus-5-6",
      inputPerMTok: 4,
      outputPerMTok: 20,
      cacheReadPerMTok: 0.2,
      cacheWritePerMTok: 5,
      asOf: ANTHROPIC_AS_OF,
      source: ANTHROPIC_SOURCE,
    },
    {
      provider: "anthropic",
      model: "claude-sonnet-5-6",
      inputPerMTok: 2,
      outputPerMTok: 10,
      cacheReadPerMTok: 0.1,
      cacheWritePerMTok: 2.5,
      asOf: ANTHROPIC_AS_OF,
      source: ANTHROPIC_SOURCE,
    },
    {
      provider: "openai",
      model: "gpt-5",
      inputPerMTok: 1.25,
      outputPerMTok: 10,
      cacheReadPerMTok: 0.125,
      cacheWritePerMTok: 1.25,
      asOf: "2025-08-07",
      source: OPENAI_GPT5_SOURCE,
    },
    {
      provider: "mock",
      model: ANY_MODEL,
      inputPerMTok: 0,
      outputPerMTok: 0,
      cacheReadPerMTok: 0,
      cacheWritePerMTok: 0,
      asOf: ANTHROPIC_AS_OF,
      source: MOCK_SOURCE,
    },
  ] satisfies ModelPrice[]).map((row) => Object.freeze(row)),
);

/** A dated snapshot suffix: `-YYYY-MM-DD` or `-YYYYMMDD` (month 01-12, day 01-31). */
const SNAPSHOT_SUFFIX =
  /-(?:\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])|\d{4}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/;

function findRow(provider: ProviderId, model: string): Readonly<ModelPrice> | null {
  return PRICE_TABLE.find((row) => row.provider === provider && row.model === model) ?? null;
}

/**
 * The price of `model` on `provider`: the row with that exact id, else the row of the listed id that `model` is a dated
 * snapshot of (`<id>-YYYY-MM-DD` or `<id>-YYYYMMDD`). Never a bare prefix match (`gpt-5-mini` is not `gpt-5`). Every
 * Mock model gets the mock row. `null` when the model is unpriced.
 */
export function getModelPrice(provider: ProviderId, model: string): Readonly<ModelPrice> | null {
  if (provider === "mock") return findRow("mock", ANY_MODEL);

  const exact = findRow(provider, model);
  if (exact) return exact;

  const base = model.replace(SNAPSHOT_SUFFIX, "");
  return base === model ? null : findRow(provider, base);
}

/**
 * Cost in USD of one usage record, unrounded. One formula for every provider: both adapters report `inputTokens`
 * without cache reads or writes, which are billed at their own rates (missing cache counters count as 0).
 */
export function costUsd(usage: TokenUsage, price: ModelPrice): number {
  return (
    (usage.inputTokens * price.inputPerMTok +
      usage.outputTokens * price.outputPerMTok +
      (usage.cacheReadTokens ?? 0) * price.cacheReadPerMTok +
      (usage.cacheWriteTokens ?? 0) * price.cacheWritePerMTok) /
    TOKENS_PER_MTOK
  );
}

/**
 * What one finished run cost in USD at list price, rounded to 6 decimals. Undefined when that is not fully known: for a
 * simulated run (its tokens are estimates and cost nothing), without tokens, unless one price applies to every model that
 * answered, and when a call gave no answer (cut off by a limit, or failed): the provider may bill it, and its tokens are not
 * in `usage`. `models` names all that answered, as the provider reported them; snapshots of one model count as one.
 *
 * Store the result with the run. A price can change later, and then this is no longer what the run cost.
 */
export function runCostUsd(input: {
  provider: ProviderId;
  simulated: boolean;
  usage: TokenUsage;
  /** Calls that began and gave no answer. */
  unansweredCalls?: number;
  models: readonly string[];
}): number | undefined {
  const { provider, simulated, usage, unansweredCalls = 0, models } = input;
  if (simulated || provider === "mock" || unansweredCalls > 0) return undefined;
  if (usage.inputTokens === 0 && usage.outputTokens === 0) return undefined;
  const prices = new Set(models.map((model) => getModelPrice(provider, model)));
  const [price] = prices;
  if (prices.size !== 1 || !price) return undefined;
  const cost = Math.round(costUsd(usage, price) * 1e6) / 1e6;
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

/** Highest USD rate per single input-side token (plain input, cache read or cache write): the worst case for a request. */
export function maxInputRatePerToken(price: ModelPrice): number {
  return Math.max(price.inputPerMTok, price.cacheReadPerMTok, price.cacheWritePerMTok) / TOKENS_PER_MTOK;
}

/** USD rate per single output token. */
export function outputRatePerToken(price: ModelPrice): number {
  return price.outputPerMTok / TOKENS_PER_MTOK;
}
