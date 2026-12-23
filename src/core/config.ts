/**
 * Engine configuration resolved from environment variables. `getConfig` is pure and lazy: it reads only the
 * `env` it is given, at call time, so importing core never needs secrets (`next build`, CI and tests run with none).
 *
 * The returned object contains API keys and tokens: never log, serialise, return or emit it. Surfaces that
 * report modes (e.g. `/api/health`) read the provider id/model and store kind instead.
 */
import { z } from "zod";

import { ConfigError, formatIssues } from "./errors";
import type { ProviderId } from "./llm/types";
import type { StoreKind } from "./store/types";

export const PROVIDER_IDS = ["anthropic", "openai", "mock"] as const satisfies readonly ProviderId[];

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
export const DEFAULT_OPENAI_MODEL = "gpt-5";
export const DEFAULT_RATE_LIMIT_PER_DAY = 3;

export type StoreConfig =
  | { kind: Extract<StoreKind, "memory"> }
  | { kind: Extract<StoreKind, "upstash">; url: string; token: string };

export interface CoreConfig {
  /** Provider used when a caller does not pick one explicitly. */
  provider: ProviderId;
  anthropic: { apiKey: string | null; model: string };
  openai: { apiKey: string | null; model: string };
  store: StoreConfig;
  /** Reviews allowed per client per UTC day. */
  rateLimitPerDay: number;
  /** GitHub API access. `token: null` means anonymous requests (public repos only, 60 requests/hour). */
  github: { token: string | null };
}

/** Environment shape accepted by `getConfig` (`process.env` fits). */
export type Env = Readonly<Record<string, string | undefined>>;

/** Trims a value and treats empty strings as unset (`ANTHROPIC_API_KEY=` in a .env file means "no key"). */
const optionalString = z.preprocess((value) => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}, z.string().optional());

const EnvSchema = z.object({
  AI_PROVIDER: z.preprocess(
    (value) => (typeof value === "string" && value.trim() !== "" ? value.trim().toLowerCase() : undefined),
    z.enum(PROVIDER_IDS, { error: `must be one of: ${PROVIDER_IDS.join(", ")}` }).optional(),
  ),
  ANTHROPIC_API_KEY: optionalString,
  ANTHROPIC_MODEL: optionalString,
  OPENAI_API_KEY: optionalString,
  OPENAI_MODEL: optionalString,
  UPSTASH_REDIS_REST_URL: optionalString,
  UPSTASH_REDIS_REST_TOKEN: optionalString,
  GITHUB_TOKEN: optionalString,
  // Same tolerance as the original limiter: a missing, invalid or non-positive value falls back to the default.
  RATE_LIMIT_PER_DAY: z.coerce.number().int().positive().catch(DEFAULT_RATE_LIMIT_PER_DAY),
});

const HttpUrlSchema = z.url({ protocol: /^https?$/ });

const KEY_VARS: Record<Exclude<ProviderId, "mock">, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

/**
 * Resolves the engine configuration.
 *
 * Provider rule: an explicit `AI_PROVIDER` wins, and naming `anthropic`/`openai` without its key throws
 * `ConfigError`. Unset: `anthropic` if `ANTHROPIC_API_KEY`, else `openai` if `OPENAI_API_KEY`, else `mock`.
 * Store: Upstash only when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set, else memory.
 * GitHub: `GITHUB_TOKEN` (trimmed; blank means unset) authenticates Octokit, else requests are anonymous.
 *
 * Error messages name variables, never their values.
 */
export function getConfig(env: Env = process.env): CoreConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration: ${formatIssues(parsed.error.issues).join("; ")}`);
  }
  const vars = parsed.data;

  const anthropic = {
    apiKey: vars.ANTHROPIC_API_KEY ?? null,
    model: vars.ANTHROPIC_MODEL ?? DEFAULT_ANTHROPIC_MODEL,
  };
  const openai = {
    apiKey: vars.OPENAI_API_KEY ?? null,
    model: vars.OPENAI_MODEL ?? DEFAULT_OPENAI_MODEL,
  };

  let provider: ProviderId;
  if (vars.AI_PROVIDER) {
    provider = vars.AI_PROVIDER;
    if (provider !== "mock" && !(provider === "anthropic" ? anthropic.apiKey : openai.apiKey)) {
      throw new ConfigError(`AI_PROVIDER is "${provider}" but ${KEY_VARS[provider]} is not set.`);
    }
  } else if (anthropic.apiKey) {
    provider = "anthropic";
  } else if (openai.apiKey) {
    provider = "openai";
  } else {
    provider = "mock";
  }

  let store: StoreConfig = { kind: "memory" };
  if (vars.UPSTASH_REDIS_REST_URL && vars.UPSTASH_REDIS_REST_TOKEN) {
    if (!HttpUrlSchema.safeParse(vars.UPSTASH_REDIS_REST_URL).success) {
      throw new ConfigError("UPSTASH_REDIS_REST_URL must be an http(s) URL.");
    }
    store = { kind: "upstash", url: vars.UPSTASH_REDIS_REST_URL, token: vars.UPSTASH_REDIS_REST_TOKEN };
  }

  return {
    provider,
    anthropic,
    openai,
    store,
    rateLimitPerDay: vars.RATE_LIMIT_PER_DAY,
    github: { token: vars.GITHUB_TOKEN ?? null },
  };
}
