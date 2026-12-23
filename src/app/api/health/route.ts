/**
 * GET /api/health
 *
 * Reports the modes this server runs in: provider id, model, whether review output is simulated (Mock provider),
 * the shared store kind and the deployed commit. Only those fields are read from the configuration and nothing
 * else is serialised: `CoreConfig` holds API keys and tokens.
 *
 * A configuration error (e.g. `AI_PROVIDER=anthropic` without `ANTHROPIC_API_KEY`, or a malformed Upstash URL)
 * still answers 200, with `status: "degraded"`, null modes and the `ConfigError` message, so monitors and the
 * deploy workflow can tell "up but misconfigured" from "down". Core error messages name variables, never values.
 */
import { NextResponse } from "next/server";

import { ConfigError, createProvider, getConfig, getStore, type ProviderId, type StoreKind } from "@/core";

// Modes come from runtime env vars, so the response must never be prerendered or cached at build time.
export const dynamic = "force-dynamic";

type HealthBody =
  | {
      status: "ok";
      provider: ProviderId;
      model: string;
      simulated: boolean;
      store: StoreKind;
      commit: string | null;
    }
  | {
      status: "degraded";
      provider: null;
      model: null;
      simulated: null;
      store: null;
      commit: string | null;
      error: string;
    };

export function GET(): NextResponse<HealthBody> {
  // Set by Vercel for Git-linked deployments; absent locally, in Docker and for some CLI deployments.
  const commit = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || null;

  let body: HealthBody;
  try {
    const config = getConfig();
    // Adapters and the store are lazy: this builds no SDK client and makes no network call.
    const provider = createProvider({ config });
    body = {
      status: "ok",
      provider: provider.id,
      model: provider.model,
      simulated: provider.simulated,
      store: getStore(config).kind,
      commit,
    };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    body = {
      status: "degraded",
      provider: null,
      model: null,
      simulated: null,
      store: null,
      commit,
      error: error.message,
    };
  }

  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
