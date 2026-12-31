/**
 * GET /api/health
 *
 * Reports the modes this server runs in: provider id, model, whether review output is simulated (Mock provider),
 * the shared store kind, the deployed commit, the bundled demo catalog (example and recording counts), the demo
 * credit caps, whether the credit cookie's signing secret is configured or ephemeral (never the secret itself), the
 * share-link lifetime, whether multi-agent runs get a sandbox for proofs (`sandbox: { available, kind }`: the
 * adapter kind only, never the reason, a token or an env value), whether the GitHub App webhook can run
 * (`githubApp: { configured }`, never which variable is missing) and how `/api/mcp` authenticates (`mcp: { auth }`:
 * `token` with a valid `MCP_AUTH_TOKEN`, `credits` without one, `misconfigured` for a set but too short token), and
 * whether people can sign in (`accounts: { enabled }`, never what is missing). Only those fields are read from the
 * configuration and nothing else is serialised: `CoreConfig` holds API keys, tokens, the App private key, the webhook,
 * client and session secrets and the signing secret.
 *
 * The sandbox comes from `resolveSandbox` (memoised for 60 s, shared with `/api/review`). A cold Docker check can take
 * up to 25 s, so the route waits at most `HEALTH_SANDBOX_WAIT_MS` and otherwise answers `available: null`; the check
 * keeps running and the next call reports its result.
 *
 * A configuration error (e.g. `AI_PROVIDER=anthropic` without `ANTHROPIC_API_KEY`, a malformed Upstash URL or a
 * `DEMO_SIGNING_SECRET` shorter than 32 characters) still answers 200, with `status: "degraded"`, the same keys set
 * to null and the `ConfigError` message, so monitors can tell "up but misconfigured" from "down". `githubApp`, `mcp` and
 * `accounts` are still reported when the configuration itself was read (the error came later), else null. Core error
 * messages name variables, never values.
 */
import { NextResponse } from "next/server";

import {
  accountsEnabled,
  ConfigError,
  type CoreConfig,
  createProvider,
  creditLimitsFromConfig,
  type CreditLimits,
  getConfig,
  getStore,
  githubAppStatus,
  listDemoExamples,
  type ProviderId,
  resolveSandbox,
  type SandboxAvailability,
  type SandboxKind,
  type StoreKind,
} from "@/core";

// Modes come from runtime env vars, so the response must never be prerendered or cached at build time.
export const dynamic = "force-dynamic";

const SECONDS_PER_DAY = 86_400;

/** How long the route waits for sandbox detection before answering `available: null`. */
export const HEALTH_SANDBOX_WAIT_MS = 2_000;

/** The bundled demo catalog: examples, their recordings, and how many of those were made with the Mock provider. */
interface DemoHealth {
  examples: number;
  recordings: number;
  simulatedRecordings: number;
}

/** Demo-credit caps, and whether `DEMO_SIGNING_SECRET` is set (`configured`) or a per-process secret is used. */
type CreditsHealth = CreditLimits & { signingSecret: "configured" | "ephemeral" };

/** Whether multi-agent runs get a sandbox for proofs (null: the check has not finished), and which adapter. */
interface SandboxHealth {
  available: boolean | null;
  kind: SandboxKind | null;
}

/** Whether every GitHub App credential is set and valid; never which one is missing, never a value. */
interface GithubAppHealth {
  configured: boolean;
}

/** How `/api/mcp` authenticates: Bearer token, demo credits (no token), or refused (token set but too short). */
interface McpHealth {
  auth: "token" | "credits" | "misconfigured";
}

/** Whether people can sign in; a server set up only halfway says no, and its log says why. */
interface AccountsHealth {
  enabled: boolean;
}

type HealthBody =
  | {
      status: "ok";
      provider: ProviderId;
      model: string;
      simulated: boolean;
      store: StoreKind;
      commit: string | null;
      demo: DemoHealth;
      credits: CreditsHealth;
      shareTtlDays: number;
      sandbox: SandboxHealth;
      githubApp: GithubAppHealth;
      mcp: McpHealth;
      accounts: AccountsHealth;
    }
  | {
      status: "degraded";
      provider: null;
      model: null;
      simulated: null;
      store: null;
      commit: string | null;
      demo: null;
      credits: null;
      shareTtlDays: null;
      sandbox: null;
      githubApp: GithubAppHealth | null;
      mcp: McpHealth | null;
      accounts: AccountsHealth | null;
      error: string;
    };

function demoHealth(): DemoHealth {
  const examples = listDemoExamples();
  return {
    examples: examples.length,
    recordings: examples.filter((example) => example.recordingId !== null).length,
    simulatedRecordings: examples.filter((example) => example.recordingSimulated === true).length,
  };
}

/** Caps and the signing-secret mode only: the secret itself is never read into the body. */
function creditsHealth(config: CoreConfig): CreditsHealth {
  const { perVisitor, perIp, globalDaily } = creditLimitsFromConfig(config);
  return {
    perVisitor,
    perIp,
    globalDaily,
    signingSecret: config.demo.signingSecret === null ? "ephemeral" : "configured",
  };
}

/** The configured flag only: `githubAppStatus` also lists missing variable names, which stay out of the body. */
function githubAppHealth(config: CoreConfig): GithubAppHealth {
  return { configured: githubAppStatus(config).configured };
}

/** The auth mode only, never the token. */
function mcpHealth(config: CoreConfig): McpHealth {
  if (config.mcp.authTokenInvalid) return { auth: "misconfigured" };
  return { auth: config.mcp.authToken === null ? "credits" : "token" };
}

/**
 * Availability and kind only: the reason text and the provider object are dropped. Never throws; a detection that does
 * not answer within `HEALTH_SANDBOX_WAIT_MS` reports null, because nothing is known yet; one that fails, unavailable.
 */
async function sandboxHealth(config: CoreConfig): Promise<SandboxHealth> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"checking">((resolve) => {
    timer = setTimeout(() => resolve("checking"), HEALTH_SANDBOX_WAIT_MS);
  });
  try {
    const availability: SandboxAvailability | "checking" | null = await Promise.race([
      resolveSandbox(config).catch(() => null),
      timeout,
    ]);
    if (availability === "checking") return { available: null, kind: null };
    return availability?.available
      ? { available: true, kind: availability.provider.kind }
      : { available: false, kind: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(): Promise<NextResponse<HealthBody>> {
  // Set by Vercel for Git-linked deployments; absent locally, in Docker and for some CLI deployments.
  const commit = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || null;

  let body: HealthBody;
  let config: CoreConfig | null = null;
  try {
    config = getConfig();
    // Adapters and the store are lazy: this builds no SDK client and makes no network call.
    const provider = createProvider({ config });
    body = {
      status: "ok",
      provider: provider.id,
      model: provider.model,
      simulated: provider.simulated,
      store: getStore(config).kind,
      commit,
      demo: demoHealth(),
      credits: creditsHealth(config),
      shareTtlDays: Math.round(config.share.ttlSeconds / SECONDS_PER_DAY),
      sandbox: await sandboxHealth(config),
      githubApp: githubAppHealth(config),
      mcp: mcpHealth(config),
      accounts: { enabled: accountsEnabled(config) },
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
      demo: null,
      credits: null,
      shareTtlDays: null,
      sandbox: null,
      githubApp: config === null ? null : githubAppHealth(config),
      mcp: config === null ? null : mcpHealth(config),
      accounts: config === null ? null : { enabled: accountsEnabled(config) },
      error: error.message,
    };
  }

  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
