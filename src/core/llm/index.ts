/**
 * Provider factory: the one place that turns configuration into an `LLMProvider`. Surfaces call
 * `createProvider()` instead of constructing adapters, so `AI_PROVIDER` and the model env vars apply everywhere.
 *
 * Nothing here runs at import time and no SDK client is built until the first request (adapters are lazy), so a
 * provider can be created, and its id/model reported, without any network call.
 */
import { getConfig, type CoreConfig } from "../config";
import { ConfigError } from "../errors";
import { createAnthropicProvider } from "./anthropic";
import { createMockProvider } from "./mock";
import { createOpenAIProvider } from "./openai";
import type { LLMProvider, ProviderId } from "./types";

export interface CreateProviderOptions {
  /** Provider to use; defaults to the configured one (`AI_PROVIDER`, else whichever key is set, else mock). */
  provider?: ProviderId;
  /**
   * API key that replaces the configured key for this provider instance (bring-your-own-key). It is passed
   * straight to the adapter and kept in memory only: never logged, stored or emitted. Not accepted for `mock`.
   */
  apiKey?: string;
  /**
   * Model override; defaults to the configured model (`ANTHROPIC_MODEL` / `OPENAI_MODEL`). Blank values fall back
   * to the default. Ignored by mock.
   */
  model?: string;
  /** Resolved configuration; defaults to `getConfig()` (reads `process.env` at call time). */
  config?: CoreConfig;
}

/**
 * Creates the adapter for the selected provider.
 *
 * Throws `ConfigError` when the configuration is invalid, when the selected provider has no API key (neither
 * `apiKey` nor its env var), or when `apiKey` is empty or given for the mock provider (which would silently
 * return simulated output to someone who supplied a real key).
 */
export function createProvider(opts: CreateProviderOptions = {}): LLMProvider {
  const config = opts.config ?? getConfig();
  const id = opts.provider ?? config.provider;
  const model = opts.model?.trim() || undefined;

  let apiKey: string | undefined;
  if (opts.apiKey !== undefined) {
    apiKey = opts.apiKey.trim();
    if (apiKey === "") throw new ConfigError("The provided API key is empty.");
    if (id === "mock") throw new ConfigError("An API key was provided, but the selected AI provider is mock.");
  }

  switch (id) {
    case "anthropic":
      return createAnthropicProvider({
        apiKey: apiKey ?? config.anthropic.apiKey,
        model: model ?? config.anthropic.model,
      });
    case "openai":
      return createOpenAIProvider({
        apiKey: apiKey ?? config.openai.apiKey ?? undefined,
        model: model ?? config.openai.model,
      });
    case "mock":
      return createMockProvider();
    default: {
      // Reachable only from untyped callers; the value is not echoed because it may come from a request.
      const unknown: never = id;
      void unknown;
      throw new ConfigError("Unknown AI provider.");
    }
  }
}
