/**
 * Engine configuration resolved from environment variables. `getConfig` is pure and lazy: it reads only the
 * `env` it is given, at call time, so importing core never needs secrets (`next build`, CI and tests run with none).
 *
 * The returned object contains API keys and tokens: never log, serialise, return or emit it. Surfaces that
 * report modes (e.g. `/api/health`) read the provider id/model and store kind instead.
 */
import { z } from "zod";

import { ConfigError, formatIssues } from "./errors";
// Type-only: events.ts imports PROVIDER_IDS from this module at runtime, so a value import would be a cycle.
import type { ReviewMode } from "./events";
import type { ProviderId } from "./llm/types";
import type { StoreKind } from "./store/types";

export const PROVIDER_IDS = ["anthropic", "openai", "mock"] as const satisfies readonly ProviderId[];

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
export const DEFAULT_OPENAI_MODEL = "gpt-5";
export const DEFAULT_RATE_LIMIT_PER_DAY = 3;
export const DEFAULT_DEMO_DAILY_LIMIT = 30;
/** Shortest accepted `DEMO_SIGNING_SECRET` (HMAC key for the demo-credit visitor cookie). */
export const MIN_DEMO_SIGNING_SECRET_LENGTH = 32;
export const DEFAULT_SHARE_TTL_DAYS = 30;
export const MAX_SHARE_TTL_DAYS = 365;

const SECONDS_PER_DAY = 86_400;

/** `SANDBOX_PROVIDER` values: `auto` (unset) picks Docker off Vercel when it is usable; `off` turns proofs off. */
export const SANDBOX_PROVIDER_SETTINGS = ["auto", "docker", "vercel", "off"] as const;
export type SandboxProviderSetting = (typeof SANDBOX_PROVIDER_SETTINGS)[number];

/** Sandbox proofs (P4): which adapter `resolveSandbox` (`sandbox/detect.ts`) may use. Holds the Vercel token. */
export interface SandboxConfig {
  /** The setting; an invalid `SANDBOX_PROVIDER` resolves to `off` (see `invalidProvider`). */
  provider: SandboxProviderSetting;
  /** The trimmed `SANDBOX_PROVIDER` value when it is not a setting, else null. Never shown (names only). */
  invalidProvider: string | null;
  /** Running on Vercel (`VERCEL` set, as the platform does): Vercel Sandbox then authenticates with OIDC. */
  onVercel: boolean;
  /** Vercel Sandbox API credentials off Vercel (`VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`). */
  vercel: { token: string | null; teamId: string | null; projectId: string | null };
}

/** Default `GITHUB_APP_REVIEW_MODE` (P5-plan-03): one agent, cheaper and inside the webhook's time budget. */
export const DEFAULT_GITHUB_APP_REVIEW_MODE = "single-agent" satisfies ReviewMode;
/** Default `GITHUB_APP_DAILY_LIMIT`: App reviews per installation per UTC day (P5-plan-11). */
export const DEFAULT_GITHUB_APP_DAILY_LIMIT = 20;
/**
 * Configured secrets shorter than this (after trimming) are not in `secretValues`: short enough to be guessed, and
 * redacting a right guess in text an outsider wrote would confirm it. No real API key or token is this short.
 */
export const MIN_REDACTED_SECRET_LENGTH = 20;

/** Shortest accepted `MCP_AUTH_TOKEN`; a shorter one makes `/api/mcp` fail closed (P5-plan-13). */
export const MIN_MCP_AUTH_TOKEN_LENGTH = 32;
/** The variables a GitHub App needs, in the order `githubAppStatus` lists the missing ones. */
export const GITHUB_APP_REQUIRED_VARS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
] as const;
export type GithubAppVar = (typeof GITHUB_APP_REQUIRED_VARS)[number];

/**
 * Review modes `GITHUB_APP_REVIEW_MODE` accepts. A local tuple (not `REVIEW_MODES` from events.ts) so this module
 * keeps a type-only import of events.ts.
 */
const GITHUB_APP_REVIEW_MODES = ["single-agent", "multi-agent"] as const satisfies readonly ReviewMode[];

/**
 * GitHub App (P5): credentials and review settings. Holds the private key and the webhook secret. An invalid
 * credential reads as null (missing, see `githubAppStatus`); an invalid mode or limit reads as its default.
 */
export interface GithubAppConfig {
  /** `GITHUB_APP_ID`: digits only. An identifier, not a secret. */
  appId: string | null;
  /** `GITHUB_APP_PRIVATE_KEY`: PEM text with real newlines (literal `\n` sequences converted). */
  privateKey: string | null;
  /** `GITHUB_APP_WEBHOOK_SECRET`: HMAC key for `X-Hub-Signature-256`. */
  webhookSecret: string | null;
  /** `GITHUB_APP_REVIEW_MODE`; webhook runs never use a sandbox. */
  reviewMode: ReviewMode;
  /** `GITHUB_APP_DAILY_LIMIT`: App reviews per installation per UTC day. */
  dailyLimit: number;
}

/** MCP over HTTP (`/api/mcp`, P5). Holds the bearer token. */
export interface McpConfig {
  /** `MCP_AUTH_TOKEN` (>= 32 characters): `Authorization: Bearer` required. Null: unset or invalid. */
  authToken: string | null;
  /** `MCP_AUTH_TOKEN` is set but shorter than 32 characters: `/api/mcp` must answer 503, never run open. */
  authTokenInvalid: boolean;
}

/** Shortest accepted `SESSION_SECRET`: every key of the accounts (cookies, stored GitHub tokens) is derived from it. */
export const MIN_SESSION_SECRET_LENGTH = 32;

/**
 * Accounts: sign-in with the GitHub App. Holds the client secret and the session secret. An invalid value reads as null;
 * `accountsStatus` says whether sign-in can run.
 */
export interface AccountsConfig {
  /** `GITHUB_APP_CLIENT_ID`. An identifier, not a secret. */
  clientId: string | null;
  /** `GITHUB_APP_CLIENT_SECRET`. */
  clientSecret: string | null;
  /** `SESSION_SECRET` (>= 32 characters). */
  sessionSecret: string | null;
  /** `GITHUB_APP_SLUG`: the App's name in its address on GitHub, for the "Install" link. */
  appSlug: string | null;
  /** One of the first three variables has a value, valid or not: somebody wants accounts here. */
  requested: boolean;
}

/** What can keep sign-in off. `UPSTASH_REDIS_REST_URL` stands for both Upstash variables. */
export type AccountsProblem =
  | "GITHUB_APP_CLIENT_ID"
  | "GITHUB_APP_CLIENT_SECRET"
  | "SESSION_SECRET"
  | "PUBLIC_BASE_URL"
  | "UPSTASH_REDIS_REST_URL";

/** Whether sign-in can run. `problems` is empty when nobody asked for accounts, so there is nothing to report. */
export type AccountsStatus = { enabled: true } | { enabled: false; problems: AccountsProblem[] };

/** `githubAppStatus` result: configured, or the names (never values) of the missing or invalid variables. */
export type GithubAppStatus = { configured: true } | { configured: false; missing: GithubAppVar[] };

export type StoreConfig =
  | { kind: Extract<StoreKind, "memory"> }
  | { kind: Extract<StoreKind, "upstash">; url: string; token: string };

export interface CoreConfig {
  /** Provider used when a caller does not pick one explicitly. */
  provider: ProviderId;
  anthropic: { apiKey: string | null; model: string };
  openai: { apiKey: string | null; model: string };
  store: StoreConfig;
  /** Free live runs (demo credits) per visitor per UTC day. */
  rateLimitPerDay: number;
  /** GitHub API access. `token: null` means anonymous requests (public repos only, 60 requests/hour). */
  github: { token: string | null };
  /**
   * Demo credits. `signingSecret` is the HMAC key for the visitor cookie (null: callers use an ephemeral
   * per-process secret); `dailyLimit` caps live runs on the server's key across all visitors per UTC day.
   */
  demo: { signingSecret: string | null; dailyLimit: number };
  /** Share links: how long a stored run stays available, in seconds. */
  share: { ttlSeconds: number };
  /** Sandbox proofs (P4): the `SANDBOX_PROVIDER` setting, whether this runs on Vercel, Vercel Sandbox credentials. */
  sandbox: SandboxConfig;
  /** GitHub App (P5): credentials (private key, webhook secret), review mode and per-installation daily cap. */
  githubApp: GithubAppConfig;
  /** MCP over HTTP (P5): the bearer token for `/api/mcp`. */
  mcp: McpConfig;
  /** `PUBLIC_BASE_URL` (P5): origin (and optional path) for absolute share links, no trailing slash. */
  publicBaseUrl: string | null;
  /** Accounts: the GitHub App's client id and secret, and the session secret. */
  accounts: AccountsConfig;
  /** `NODE_ENV=production`. Accounts are stricter there: a public address and a shared store are required. */
  production: boolean;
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
  DEMO_SIGNING_SECRET: optionalString,
  DEMO_DAILY_LIMIT: z.coerce.number().int().positive().catch(DEFAULT_DEMO_DAILY_LIMIT),
  SHARE_TTL_DAYS: z.coerce.number().int().min(1).max(MAX_SHARE_TTL_DAYS).catch(DEFAULT_SHARE_TTL_DAYS),
});

const HttpUrlSchema = z.url({ protocol: /^https?$/ });

/** Optional trimmed text of one variable; blank or unset -> null. Never throws. */
function envText(env: Env, name: string): string | null {
  return optionalString.parse(env[name]) ?? null;
}

const isSandboxProviderSetting = (value: string): value is SandboxProviderSetting =>
  (SANDBOX_PROVIDER_SETTINGS as readonly string[]).includes(value);

/**
 * The sandbox part of the configuration; never throws (an invalid sandbox setting must not fail every route).
 * `SANDBOX_PROVIDER` is trimmed and lower-cased: unset or blank -> `auto`; one of `auto|docker|vercel|off` -> that;
 * anything else -> `off` with `invalidProvider` set. `VERCEL` (non-blank) -> `onVercel`. `VERCEL_TOKEN`,
 * `VERCEL_ORG_ID` (the team id) and `VERCEL_PROJECT_ID` are trimmed; blank means unset. `getConfig` uses it, and
 * `npm run sandbox:check` calls it alone so unrelated configuration errors cannot hide the sandbox state.
 */
export function getSandboxConfig(env: Env = process.env): SandboxConfig {
  const text = (name: string): string | null => envText(env, name);
  const setting = text("SANDBOX_PROVIDER");
  let provider: SandboxProviderSetting = "auto";
  let invalidProvider: string | null = null;
  if (setting !== null) {
    const lowered = setting.toLowerCase();
    if (isSandboxProviderSetting(lowered)) {
      provider = lowered;
    } else {
      provider = "off";
      invalidProvider = setting;
    }
  }
  return {
    provider,
    invalidProvider,
    onVercel: text("VERCEL") !== null,
    vercel: { token: text("VERCEL_TOKEN"), teamId: text("VERCEL_ORG_ID"), projectId: text("VERCEL_PROJECT_ID") },
  };
}

/** `-----BEGIN <label>PRIVATE KEY-----` ... `-----END <same label>PRIVATE KEY-----` (PKCS#1 `RSA `, PKCS#8, ...). */
const PEM_PRIVATE_KEY_BLOCK = /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]+?-----END \1PRIVATE KEY-----/;

/** Positive integer, else `fallback` (the `RATE_LIMIT_PER_DAY` tolerance). */
function positiveIntOr(value: string | undefined, fallback: number): number {
  return z.coerce.number().int().positive().catch(fallback).parse(value);
}

/**
 * The GitHub App part of the configuration; never throws (a bad App variable must not take `/api/review` down,
 * P5-plan-17). `GITHUB_APP_ID`: digits only, else null. `GITHUB_APP_PRIVATE_KEY`: literal `\n` sequences become
 * newlines, then trimmed; without a `-----BEGIN ... PRIVATE KEY-----` block -> null. `GITHUB_APP_WEBHOOK_SECRET`:
 * trimmed, blank -> null. `GITHUB_APP_REVIEW_MODE`: case-insensitive `single-agent` (default) or `multi-agent`,
 * anything else -> default. `GITHUB_APP_DAILY_LIMIT`: positive integer, else 20.
 */
function getGithubAppConfig(env: Env): GithubAppConfig {
  const appId = envText(env, "GITHUB_APP_ID");
  const rawKey = env.GITHUB_APP_PRIVATE_KEY;
  const privateKey = typeof rawKey === "string" ? rawKey.replaceAll("\\n", "\n").trim() : "";
  const mode = envText(env, "GITHUB_APP_REVIEW_MODE")?.toLowerCase();
  return {
    appId: appId !== null && /^\d+$/.test(appId) ? appId : null,
    privateKey: PEM_PRIVATE_KEY_BLOCK.test(privateKey) ? privateKey : null,
    webhookSecret: envText(env, "GITHUB_APP_WEBHOOK_SECRET"),
    reviewMode: GITHUB_APP_REVIEW_MODES.find((value) => value === mode) ?? DEFAULT_GITHUB_APP_REVIEW_MODE,
    dailyLimit: positiveIntOr(env.GITHUB_APP_DAILY_LIMIT, DEFAULT_GITHUB_APP_DAILY_LIMIT),
  };
}

/** `MCP_AUTH_TOKEN`, trimmed: blank -> no token; shorter than 32 characters -> no token and `authTokenInvalid`. */
function getMcpConfig(env: Env): McpConfig {
  const token = envText(env, "MCP_AUTH_TOKEN");
  if (token !== null && token.length < MIN_MCP_AUTH_TOKEN_LENGTH) return { authToken: null, authTokenInvalid: true };
  return { authToken: token, authTokenInvalid: false };
}

/**
 * `PUBLIC_BASE_URL`, trimmed: an absolute http(s) URL without credentials, query or fragment, returned normalised
 * (origin + path) with trailing slashes stripped; anything else -> null (it only builds links).
 */
function getPublicBaseUrl(env: Env): string | null {
  const text = envText(env, "PUBLIC_BASE_URL");
  if (text === null || !HttpUrlSchema.safeParse(text).success) return null;
  const url = new URL(text);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

const CLIENT_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;
const CLIENT_SECRET_PATTERN = /^\S{20,200}$/;
const APP_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,99}$/;

/** The accounts part of the configuration, every value trimmed; never throws, because a bad one must not stop reviews. */
function getAccountsConfig(env: Env): AccountsConfig {
  const clientId = envText(env, "GITHUB_APP_CLIENT_ID");
  const clientSecret = envText(env, "GITHUB_APP_CLIENT_SECRET");
  const sessionSecret = envText(env, "SESSION_SECRET");
  const appSlug = envText(env, "GITHUB_APP_SLUG");
  return {
    clientId: clientId !== null && CLIENT_ID_PATTERN.test(clientId) ? clientId : null,
    clientSecret: clientSecret !== null && CLIENT_SECRET_PATTERN.test(clientSecret) ? clientSecret : null,
    sessionSecret: sessionSecret !== null && sessionSecret.length >= MIN_SESSION_SECRET_LENGTH ? sessionSecret : null,
    appSlug: appSlug !== null && APP_SLUG_PATTERN.test(appSlug) ? appSlug : null,
    requested: clientId !== null || clientSecret !== null || sessionSecret !== null,
  };
}

/** Hosts a browser treats as safe without https. */
const LOCAL_HOSTS: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/**
 * The origin that sign-in runs on: the one of `PUBLIC_BASE_URL`, when that is https or this computer. Null otherwise; in
 * development the origin of the request takes its place, in production accounts are off then.
 */
export function accountsOrigin(config: Pick<CoreConfig, "publicBaseUrl">): string | null {
  if (config.publicBaseUrl === null) return null;
  const url = new URL(config.publicBaseUrl);
  return url.protocol === "https:" || LOCAL_HOSTS.includes(url.hostname) ? url.origin : null;
}

/**
 * Whether people can sign in. Needs a valid client id, client secret and session secret, and in production also a public
 * https address and Upstash, because the memory of one instance would forget everybody. `problems` holds names only.
 */
export function accountsStatus(
  config: Pick<CoreConfig, "accounts" | "publicBaseUrl" | "store" | "production">,
): AccountsStatus {
  const { accounts, production, store } = config;
  if (!accounts.requested) return { enabled: false, problems: [] };
  const problems: AccountsProblem[] = [];
  if (accounts.clientId === null) problems.push("GITHUB_APP_CLIENT_ID");
  if (accounts.clientSecret === null) problems.push("GITHUB_APP_CLIENT_SECRET");
  if (accounts.sessionSecret === null) problems.push("SESSION_SECRET");
  if (production && accountsOrigin(config) === null) problems.push("PUBLIC_BASE_URL");
  if (production && store.kind !== "upstash") problems.push("UPSTASH_REDIS_REST_URL");
  return problems.length === 0 ? { enabled: true } : { enabled: false, problems };
}

export interface AccountsCredentials {
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
}

/** What sign-in works with; null while accounts are off. Holds two secrets: never log or return it. */
export function accountsCredentials(
  config: Pick<CoreConfig, "accounts" | "publicBaseUrl" | "store" | "production">,
): AccountsCredentials | null {
  const { clientId, clientSecret, sessionSecret } = config.accounts;
  if (!accountsStatus(config).enabled || clientId === null || clientSecret === null || sessionSecret === null) {
    return null;
  }
  return { clientId, clientSecret, sessionSecret };
}

/** On `globalThis`, because Next.js bundles routes and pages apart and each copy would write the line again. */
const ACCOUNTS_WARNING_KEY = Symbol.for("codereview-ai.core.accounts-warning");
type GlobalWithWarning = typeof globalThis & { [ACCOUNTS_WARNING_KEY]?: true };

/**
 * `accountsStatus` as a yes or no, for routes and pages. When somebody set up only a part of it, one line per process
 * tells the owner of the server what is missing.
 */
export function accountsEnabled(
  config: Pick<CoreConfig, "accounts" | "publicBaseUrl" | "store" | "production">,
): boolean {
  const status = accountsStatus(config);
  if (status.enabled) return true;
  const holder = globalThis as GlobalWithWarning;
  if (status.problems.length > 0 && !holder[ACCOUNTS_WARNING_KEY]) {
    holder[ACCOUNTS_WARNING_KEY] = true;
    const names = status.problems.flatMap((name) =>
      name === "UPSTASH_REDIS_REST_URL" ? [name, "UPSTASH_REDIS_REST_TOKEN"] : [name],
    );
    console.warn(`Sign-in is off: missing or invalid ${names.join(", ")}`);
  }
  return false;
}

/** Lets the next half-configured `accountsEnabled` write its line again. Tests only. */
export function resetAccountsWarningForTests(): void {
  delete (globalThis as GlobalWithWarning)[ACCOUNTS_WARNING_KEY];
}

/**
 * Whether the GitHub App can run: every credential in `GITHUB_APP_REQUIRED_VARS` is set and valid. Lists the
 * missing or invalid variables by name only (safe to log or show; never values).
 */
export function githubAppStatus(config: Pick<CoreConfig, "githubApp">): GithubAppStatus {
  const { appId, privateKey, webhookSecret } = config.githubApp;
  const values: Record<GithubAppVar, string | null> = {
    GITHUB_APP_ID: appId,
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_WEBHOOK_SECRET: webhookSecret,
  };
  const missing = GITHUB_APP_REQUIRED_VARS.filter((name) => values[name] === null || values[name] === "");
  return missing.length === 0 ? { configured: true } : { configured: false, missing };
}

/**
 * Whether the GitHub App reviews every new pull request by itself wherever it is installed, and comments there. People who
 * install it for something else have to know that first. `GITHUB_APP_REVIEW_MODE` says only how it reviews: no value of it
 * turns this off, and a wrong one means the default.
 */
export function reviewsAutomatically(config: Pick<CoreConfig, "githubApp">): boolean {
  return githubAppStatus(config).configured;
}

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
 * Demo: `DEMO_SIGNING_SECRET` (trimmed; blank means unset; set but shorter than 32 characters throws `ConfigError`),
 * `DEMO_DAILY_LIMIT` (positive integer, default 30). Share: `SHARE_TTL_DAYS` (integer 1..365, default 30). Invalid
 * numbers fall back to their defaults, like `RATE_LIMIT_PER_DAY`. Sandbox: `getSandboxConfig` (never throws).
 * P5 (none of them ever throws, P5-plan-17): GitHub App `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`,
 * `GITHUB_APP_WEBHOOK_SECRET` (invalid -> null, see `githubAppStatus`), `GITHUB_APP_REVIEW_MODE` (default
 * single-agent), `GITHUB_APP_DAILY_LIMIT` (default 20); `MCP_AUTH_TOKEN` (shorter than 32 characters ->
 * `authTokenInvalid`, so `/api/mcp` fails closed); `PUBLIC_BASE_URL` (http(s), trailing slashes stripped; invalid ->
 * null). Accounts never throw either: `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `SESSION_SECRET` (at least 32
 * characters) and `GITHUB_APP_SLUG`, invalid -> null, see `accountsStatus`.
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

  const signingSecret = vars.DEMO_SIGNING_SECRET ?? null;
  if (signingSecret !== null && signingSecret.length < MIN_DEMO_SIGNING_SECRET_LENGTH) {
    throw new ConfigError(`DEMO_SIGNING_SECRET must be at least ${MIN_DEMO_SIGNING_SECRET_LENGTH} characters long.`);
  }

  return {
    provider,
    anthropic,
    openai,
    store,
    rateLimitPerDay: vars.RATE_LIMIT_PER_DAY,
    github: { token: vars.GITHUB_TOKEN ?? null },
    demo: { signingSecret, dailyLimit: vars.DEMO_DAILY_LIMIT },
    share: { ttlSeconds: vars.SHARE_TTL_DAYS * SECONDS_PER_DAY },
    sandbox: getSandboxConfig(env),
    githubApp: getGithubAppConfig(env),
    mcp: getMcpConfig(env),
    publicBaseUrl: getPublicBaseUrl(env),
    accounts: getAccountsConfig(env),
    production: env.NODE_ENV === "production",
  };
}

/**
 * Every secret value in `config` (Anthropic and OpenAI keys, GitHub token, Upstash token, demo signing secret, Vercel
 * token, GitHub App private key, webhook secret and client secret, session secret, MCP token) of at least
 * `MIN_REDACTED_SECRET_LENGTH` characters, deduplicated. Redaction (`redactSecrets`) uses it so no configured secret can
 * reach a stored run, a shared run, a stream, a posted review or printed output. Never pass it as `cutSecrets` (see
 * `RedactOptions`), log it or return it.
 */
export function secretValues(
  config: Pick<
    CoreConfig,
    "anthropic" | "openai" | "github" | "store" | "demo" | "sandbox" | "githubApp" | "mcp" | "accounts"
  >,
): string[] {
  const values = [
    config.anthropic.apiKey,
    config.openai.apiKey,
    config.github.token,
    config.store.kind === "upstash" ? config.store.token : null,
    config.demo.signingSecret,
    config.sandbox.vercel.token,
    config.githubApp.privateKey,
    config.githubApp.webhookSecret,
    config.mcp.authToken,
    config.accounts.clientSecret,
    config.accounts.sessionSecret,
  ];
  const long = (value: string | null): value is string => (value?.trim().length ?? 0) >= MIN_REDACTED_SECRET_LENGTH;
  return [...new Set(values.filter(long))];
}
