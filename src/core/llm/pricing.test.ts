import { describe, expect, it } from "vitest";

import { PROVIDER_IDS } from "../config";
import {
  ANY_MODEL,
  costUsd,
  getModelPrice,
  maxInputRatePerToken,
  ModelPriceSchema,
  outputRatePerToken,
  PRICE_TABLE,
  PriceTableSchema,
  runCostUsd,
  type ModelPrice,
} from "./pricing";

const MTOK = 1_000_000;

function price(provider: Parameters<typeof getModelPrice>[0], model: string): ModelPrice {
  const row = getModelPrice(provider, model);
  if (!row) throw new Error(`no price for ${provider} ${model}`);
  return row;
}

const validRow: ModelPrice = {
  provider: "anthropic",
  model: "claude-test-1",
  inputPerMTok: 1,
  outputPerMTok: 2,
  cacheReadPerMTok: 0.1,
  cacheWritePerMTok: 1.25,
  asOf: "2026-12-10",
  source: "test",
};

describe("PRICE_TABLE", () => {
  it("holds the planned rows with their exact rates", () => {
    const rates = PRICE_TABLE.map((row) => [
      row.provider,
      row.model,
      row.inputPerMTok,
      row.outputPerMTok,
      row.cacheReadPerMTok,
      row.cacheWritePerMTok,
      row.asOf,
    ]);
    expect(rates).toEqual([
      ["anthropic", "claude-opus-5-5", 4, 20, 0.2, 5, "2026-12-10"],
      ["anthropic", "claude-opus-5-6", 4, 20, 0.2, 5, "2026-12-10"],
      ["anthropic", "claude-sonnet-5-6", 2, 10, 0.1, 2.5, "2026-12-10"],
      ["openai", "gpt-5", 1.25, 10, 0.125, 1.25, "2025-08-07"],
      ["mock", "*", 0, 0, 0, 0, "2026-12-10"],
    ]);
  });

  it("validates every row and has no duplicate (provider, model)", () => {
    for (const row of PRICE_TABLE) expect(ModelPriceSchema.safeParse(row).success).toBe(true);
    expect(PriceTableSchema.safeParse(PRICE_TABLE).success).toBe(true);
    const keys = PRICE_TABLE.map((row) => `${row.provider}/${row.model}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("only uses known providers and carries a source on every row", () => {
    for (const row of PRICE_TABLE) {
      expect(PROVIDER_IDS).toContain(row.provider);
      expect(row.source.length).toBeGreaterThan(0);
    }
  });

  it("labels the Anthropic source, the unverified OpenAI price and the simulated mock", () => {
    expect(price("anthropic", "claude-opus-5-5").source).toBe(
      "Anthropic API pricing (claude-api model table cached 2026-12-10); cache write = 5-minute TTL, 1.25x input",
    );
    const openai = price("openai", "gpt-5").source;
    expect(openai).toMatch(/launch price/);
    expect(openai).toMatch(/not verified/);
    expect(openai).toMatch(/P3-F01/);
    expect(price("mock", "mock-1").source).toBe("Mock provider: simulated, costs nothing");
  });

  it("is frozen, rows included", () => {
    expect(Object.isFrozen(PRICE_TABLE)).toBe(true);
    for (const row of PRICE_TABLE) expect(Object.isFrozen(row)).toBe(true);
    expect(() => {
      (PRICE_TABLE as ModelPrice[]).push(validRow);
    }).toThrow(TypeError);
    expect(() => {
      (PRICE_TABLE[0] as ModelPrice).inputPerMTok = 0;
    }).toThrow(TypeError);
    expect(PRICE_TABLE[0].inputPerMTok).toBe(4);
  });
});

describe("ModelPriceSchema / PriceTableSchema", () => {
  it("accepts a valid row", () => {
    expect(ModelPriceSchema.safeParse(validRow).success).toBe(true);
  });

  it.each([
    ["negative rate", { inputPerMTok: -1 }],
    ["non-finite rate", { outputPerMTok: Number.POSITIVE_INFINITY }],
    ["NaN rate", { cacheReadPerMTok: Number.NaN }],
    ["negative cache write", { cacheWritePerMTok: -0.01 }],
    ["asOf not YYYY-MM-DD", { asOf: "2026-12-1" }],
    ["asOf with time", { asOf: "2026-12-10T00:00:00Z" }],
    ["asOf impossible date", { asOf: "2026-13-01" }],
    ["empty model", { model: "" }],
    ["empty source", { source: "" }],
    ["unknown provider", { provider: "gemini" }],
    ["wildcard model on a real provider", { model: ANY_MODEL }],
  ])("rejects %s", (_name, patch) => {
    expect(ModelPriceSchema.safeParse({ ...validRow, ...patch }).success).toBe(false);
  });

  it("allows the wildcard model for mock", () => {
    expect(ModelPriceSchema.safeParse({ ...validRow, provider: "mock", model: ANY_MODEL }).success).toBe(true);
  });

  it("rejects a table with a duplicate (provider, model)", () => {
    expect(PriceTableSchema.safeParse([validRow, { ...validRow, inputPerMTok: 9 }]).success).toBe(false);
    expect(PriceTableSchema.safeParse([validRow, { ...validRow, provider: "openai" }]).success).toBe(true);
  });
});

describe("getModelPrice", () => {
  it("finds every listed id exactly", () => {
    for (const row of PRICE_TABLE) {
      if (row.provider === "mock") continue;
      expect(getModelPrice(row.provider, row.model)).toBe(row);
    }
  });

  it.each([
    ["anthropic", "claude-opus-5-5-20260401", "claude-opus-5-5"],
    ["anthropic", "claude-sonnet-5-6-2026-09-30", "claude-sonnet-5-6"],
    ["openai", "gpt-5-2025-08-07", "gpt-5"],
    ["openai", "gpt-5-20250807", "gpt-5"],
  ] as const)("maps the dated snapshot %s/%s to %s", (provider, model, listed) => {
    expect(getModelPrice(provider, model)).toBe(price(provider, listed));
  });

  it.each([
    ["openai", "gpt-5-mini"],
    ["openai", "gpt-5-mini-2025-08-07"],
    ["openai", "gpt-5.1"],
    ["openai", "gpt-50"],
    ["openai", "gpt"],
    ["openai", "GPT-5"],
    ["openai", "gpt-5-2025-13-01"],
    ["openai", "gpt-5-20251301"],
    ["openai", "gpt-5-2025-08"],
    ["openai", "gpt-5-2025-0807"],
    ["openai", "-2025-08-07"],
    ["openai", "*"],
    ["openai", ""],
    ["anthropic", "claude-opus-5"],
    ["anthropic", "claude-opus-5-5-fast"],
    ["anthropic", "claude-fable-5-2"],
    ["anthropic", "*"],
    ["anthropic", "gpt-5"],
    ["openai", "claude-opus-5-5"],
  ] as const)("returns null for the unpriced %s/%s", (provider, model) => {
    expect(getModelPrice(provider, model)).toBeNull();
  });

  it("gives every mock model the free mock row", () => {
    for (const model of ["mock-1", "mock-agent", "*", "", "claude-opus-5-5"]) {
      const row = getModelPrice("mock", model);
      expect(row?.provider).toBe("mock");
      expect(row?.model).toBe(ANY_MODEL);
    }
  });
});

describe("costUsd", () => {
  it("charges 1M input tokens on claude-opus-5-5 at exactly $4", () => {
    expect(costUsd({ inputTokens: MTOK, outputTokens: 0 }, price("anthropic", "claude-opus-5-5"))).toBe(4);
  });

  it.each([
    ["anthropic", "claude-opus-5-5", 4, 20, 0.2, 5],
    ["anthropic", "claude-opus-5-6", 4, 20, 0.2, 5],
    ["anthropic", "claude-sonnet-5-6", 2, 10, 0.1, 2.5],
    ["openai", "gpt-5", 1.25, 10, 0.125, 1.25],
  ] as const)("charges each token kind on %s/%s at its own rate", (provider, model, input, output, read, write) => {
    const row = price(provider, model);
    expect(costUsd({ inputTokens: MTOK, outputTokens: 0 }, row)).toBeCloseTo(input, 12);
    expect(costUsd({ inputTokens: 0, outputTokens: MTOK }, row)).toBeCloseTo(output, 12);
    expect(costUsd({ inputTokens: 0, outputTokens: 0, cacheReadTokens: MTOK }, row)).toBeCloseTo(read, 12);
    expect(costUsd({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: MTOK }, row)).toBeCloseTo(write, 12);
  });

  it("sums a mixed usage with cache fields, unrounded", () => {
    const usage = { inputTokens: 12_345, outputTokens: 6_789, cacheReadTokens: 100_000, cacheWriteTokens: 2_000 };
    // (12345 x 4 + 6789 x 20 + 100000 x 0.2 + 2000 x 5) / 1e6 = 0.21516
    expect(costUsd(usage, price("anthropic", "claude-opus-5-5"))).toBeCloseTo(0.21516, 12);
    // (12345 x 1.25 + 6789 x 10 + 100000 x 0.125 + 2000 x 1.25) / 1e6 = 0.09832125
    expect(costUsd(usage, price("openai", "gpt-5"))).toBeCloseTo(0.09832125, 12);
    // A single token is a fraction of a cent, not rounded away.
    expect(costUsd({ inputTokens: 1, outputTokens: 0 }, price("anthropic", "claude-sonnet-5-6"))).toBeCloseTo(2e-6, 18);
  });

  it("counts missing cache fields as 0", () => {
    const row = price("anthropic", "claude-sonnet-5-6");
    const withoutCache = costUsd({ inputTokens: 1_000, outputTokens: 500 }, row);
    expect(withoutCache).toBeCloseTo((1_000 * 2 + 500 * 10) / MTOK, 12);
    expect(costUsd({ inputTokens: 1_000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 }, row)).toBe(
      withoutCache,
    );
  });

  it("charges nothing on the mock", () => {
    const usage = { inputTokens: 5 * MTOK, outputTokens: MTOK, cacheReadTokens: MTOK, cacheWriteTokens: MTOK };
    expect(costUsd(usage, price("mock", "mock-1"))).toBe(0);
  });
});

describe("runCostUsd", () => {
  const usage = { inputTokens: 84_210, outputTokens: 6_120, cacheReadTokens: 41_200, cacheWriteTokens: 1_000 };
  const run = (overrides: Partial<Parameters<typeof runCostUsd>[0]> = {}) =>
    runCostUsd({ provider: "anthropic", simulated: false, usage, models: ["claude-opus-5-5"], ...overrides });

  it("prices all tokens of a run, rounded to 6 decimals", () => {
    // 84,210 x 4 + 6,120 x 20 + 41,200 x 0.2 + 1,000 x 5, per million
    expect(run()).toBe(0.47248);
    expect(run({ usage: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 3 } })).toBe(0.000005);
    expect(run({ usage: { inputTokens: 100, outputTokens: 0 }, provider: "openai", models: ["gpt-5"] })).toBe(0.000125);
  });

  it("counts every model that answered, and snapshots of one model as one", () => {
    const models = ["claude-opus-5-5", "claude-opus-5-5-20261001", "claude-opus-5-5-2026-10-01", "claude-opus-5-5"];
    expect(run({ models })).toBe(run());
  });

  it.each([
    ["a simulated run", { simulated: true }],
    ["the Mock provider", { provider: "mock", models: ["mock-1"] }],
    ["no model", { models: [] }],
    ["an unknown model", { models: ["claude-next"] }],
    ["an unknown model next to a known one", { models: ["claude-opus-5-5", "claude-next"] }],
    ["another provider's model", { models: ["gpt-5"] }],
    ["a model that only starts like a known one", { provider: "openai", models: ["gpt-5-mini"] }],
    ["two models with different prices", { models: ["claude-opus-5-5", "claude-sonnet-5-6"] }],
    ["two models with their own price rows", { models: ["claude-opus-5-5", "claude-opus-5-6"] }],
    ["a run with a call that gave no answer", { unansweredCalls: 1 }],
    ["no tokens", { usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 10 } }],
    ["tokens that are no number", { usage: { inputTokens: Number.NaN, outputTokens: 1 } }],
  ] as const)("is unknown for %s", (_name, overrides) => {
    expect(run(overrides)).toBeUndefined();
  });
});

describe("per-token rates", () => {
  it("takes the highest input-side rate per token", () => {
    expect(maxInputRatePerToken(price("anthropic", "claude-opus-5-5"))).toBeCloseTo(5e-6, 18);
    expect(maxInputRatePerToken(price("anthropic", "claude-sonnet-5-6"))).toBeCloseTo(2.5e-6, 18);
    expect(maxInputRatePerToken(price("openai", "gpt-5"))).toBeCloseTo(1.25e-6, 18);
    expect(maxInputRatePerToken({ ...validRow, inputPerMTok: 3, cacheReadPerMTok: 0.3, cacheWritePerMTok: 1 })).toBe(
      3e-6,
    );
    expect(maxInputRatePerToken({ ...validRow, inputPerMTok: 1, cacheReadPerMTok: 7, cacheWritePerMTok: 1 })).toBe(7e-6);
    expect(maxInputRatePerToken(price("mock", "mock-1"))).toBe(0);
  });

  it("gives the output rate per token", () => {
    expect(outputRatePerToken(price("anthropic", "claude-opus-5-5"))).toBeCloseTo(20e-6, 18);
    expect(outputRatePerToken(price("openai", "gpt-5"))).toBeCloseTo(10e-6, 18);
    expect(outputRatePerToken(price("mock", "mock-1"))).toBe(0);
  });

  it("agrees with costUsd", () => {
    const row = price("anthropic", "claude-opus-5-6");
    expect(outputRatePerToken(row) * 1_234).toBeCloseTo(costUsd({ inputTokens: 0, outputTokens: 1_234 }, row), 15);
  });
});
