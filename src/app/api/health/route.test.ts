import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ConfigError,
  type CoreConfig,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_DEMO_DAILY_LIMIT,
  DEFAULT_RATE_LIMIT_PER_DAY,
  DEFAULT_SHARE_TTL_DAYS,
  MOCK_MODEL,
  resetAccountsWarningForTests,
  resetSandboxDetection,
  resetStoreForTests,
  type SandboxAvailability,
  type SandboxKind,
  type SandboxProvider,
} from "@/core";
import catalogJson from "@/core/demo/catalog.generated.json";

// Records every resolveSandbox call and lets a test answer it instead; by default the real detection runs, which with
// `SANDBOX_PROVIDER=off` (vitest.setup.ts and beforeEach) or an invalid value answers at once and starts nothing.
const sandboxOverride = vi.hoisted(() => ({
  current: null as null | ((config: Pick<CoreConfig, "sandbox">) => Promise<SandboxAvailability>),
  calls: [] as Pick<CoreConfig, "sandbox">[],
}));
// When set, `createProvider` throws it: a ConfigError raised after `getConfig` succeeded.
const providerFailure = vi.hoisted(() => ({ current: null as Error | null }));

vi.mock("@/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/core")>();
  return {
    ...actual,
    resolveSandbox: (config: Pick<CoreConfig, "sandbox">) => {
      sandboxOverride.calls.push(config);
      return sandboxOverride.current ? sandboxOverride.current(config) : actual.resolveSandbox(config);
    },
    createProvider: (...args: Parameters<typeof actual.createProvider>) => {
      if (providerFailure.current) throw providerFailure.current;
      return actual.createProvider(...args);
    },
  };
});

import { dynamic, GET, HEALTH_SANDBOX_WAIT_MS } from "./route";

const SECRETS = {
  ANTHROPIC_API_KEY: "sk-ant-health-test-secret-1",
  OPENAI_API_KEY: "sk-openai-health-test-secret-2",
  UPSTASH_REDIS_REST_TOKEN: "upstash-health-test-secret-3",
  GITHUB_TOKEN: "github_pat_health_test_secret_6",
  DEMO_SIGNING_SECRET: "demo-signing-health-test-secret-7-0123456789abcdef",
} as const;
const UPSTASH_URL = "https://health-test-db-4.upstash.io";
// Built at runtime so the repo never holds a credential-shaped literal (P2 rule).
const VERCEL_TOKEN = ["vercel", "health", "test", "token", "9Kd2Lm4Np6"].join("_");
// GitHub App and MCP credentials, runtime-only (P5 rules): a generated RSA key and `join`-built secrets.
const APP_PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const APP_KEY_LINES = APP_PRIVATE_KEY.split("\n").filter((line) => line !== "" && !line.startsWith("-----"));
const APP_ENV = {
  GITHUB_APP_ID: "736251",
  GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_KEY,
  GITHUB_APP_WEBHOOK_SECRET: ["health", "webhook", "secret", "Hw4".repeat(5)].join("-"),
} as const;
const MCP_TOKEN = ["health", "mcp", "token", "Mt8".repeat(10)].join("-");
const SHORT_MCP_TOKEN = ["short", "mcp", "Mt8"].join("-");

/** Every variable the route reads; each test starts with all of them unset, whatever the host environment has. */
const ENV_VARS = [
  "AI_PROVIDER",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "OPENAI_API_KEY",
  "OPENAI_MODEL",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "RATE_LIMIT_PER_DAY",
  "GITHUB_TOKEN",
  "DEMO_SIGNING_SECRET",
  "DEMO_DAILY_LIMIT",
  "SHARE_TTL_DAYS",
  "VERCEL_GIT_COMMIT_SHA",
  "VERCEL",
  "VERCEL_TOKEN",
  "VERCEL_ORG_ID",
  "VERCEL_PROJECT_ID",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_APP_REVIEW_MODE",
  "GITHUB_APP_DAILY_LIMIT",
  "MCP_AUTH_TOKEN",
  "PUBLIC_BASE_URL",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_APP_SLUG",
  "SESSION_SECRET",
  "NODE_ENV",
] as const;

/** What the body reports when no sandbox can be used. */
const NO_SANDBOX = { available: false, kind: null } as const;
/** What the body reports with no App credentials and no MCP token (zero-secret mode). */
const NO_APP = { configured: false } as const;
const MCP_CREDITS = { auth: "credits" } as const;
const NO_ACCOUNTS = { enabled: false } as const;

/** Counts read straight from the generated catalog file, independently of the route's use of the barrel. */
function expectedDemo(): { examples: number; recordings: number; simulatedRecordings: number } {
  return {
    examples: catalogJson.examples.length,
    recordings: catalogJson.recordings.length,
    simulatedRecordings: catalogJson.recordings.filter((recording) => recording.simulated).length,
  };
}

const DEFAULT_CREDITS = {
  perVisitor: DEFAULT_RATE_LIMIT_PER_DAY,
  perIp: 3 * DEFAULT_RATE_LIMIT_PER_DAY,
  globalDaily: DEFAULT_DEMO_DAILY_LIMIT,
} as const;

/** A sandbox provider that must never be used by the health route: it only reports its kind. */
function fakeSandboxProvider(kind: SandboxKind): SandboxProvider {
  return {
    kind,
    create: () => Promise.reject(new Error("the health route must not create a sandbox")),
  };
}

function setEnv(vars: Partial<Record<(typeof ENV_VARS)[number] | "SANDBOX_PROVIDER", string>>): void {
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
}

async function callHealth(): Promise<{ status: number; cacheControl: string | null; text: string; body: unknown }> {
  const res = await GET();
  const text = await res.text();
  return { status: res.status, cacheControl: res.headers.get("cache-control"), text, body: JSON.parse(text) };
}

function expectNoSecrets(text: string, extra: readonly string[] = []): void {
  for (const value of [...Object.values(SECRETS), ...extra]) expect(text).not.toContain(value);
}

beforeEach(() => {
  for (const name of ENV_VARS) vi.stubEnv(name, undefined);
  // Never `auto` here: that would ask a real Docker daemon (tests that need another setting answer detection).
  vi.stubEnv("SANDBOX_PROVIDER", "off");
  resetStoreForTests();
  resetSandboxDetection();
  sandboxOverride.current = null;
  sandboxOverride.calls = [];
  providerFailure.current = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  resetStoreForTests();
  resetSandboxDetection();
});

describe("GET /api/health", () => {
  it("is always rendered at request time", () => {
    expect(dynamic).toBe("force-dynamic");
  });

  it("reports zero-key simulated mode with no env vars", async () => {
    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.cacheControl).toBe("no-store");
    expect(res.body).toEqual({
      status: "ok",
      provider: "mock",
      model: MOCK_MODEL,
      simulated: true,
      store: "memory",
      commit: null,
      demo: expectedDemo(),
      credits: { ...DEFAULT_CREDITS, signingSecret: "ephemeral" },
      shareTtlDays: DEFAULT_SHARE_TTL_DAYS,
      sandbox: NO_SANDBOX,
      githubApp: NO_APP,
      mcp: MCP_CREDITS,
      accounts: NO_ACCOUNTS,
    });
  });

  it("reports the live provider and Upstash store without echoing any secret", async () => {
    setEnv({ ...SECRETS, UPSTASH_REDIS_REST_URL: UPSTASH_URL });

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: "ok",
      provider: "anthropic",
      model: DEFAULT_ANTHROPIC_MODEL,
      simulated: false,
      store: "upstash",
      commit: null,
      demo: expectedDemo(),
      credits: { ...DEFAULT_CREDITS, signingSecret: "configured" },
      shareTtlDays: DEFAULT_SHARE_TTL_DAYS,
      sandbox: NO_SANDBOX,
      githubApp: NO_APP,
      mcp: MCP_CREDITS,
      accounts: NO_ACCOUNTS,
    });
    expectNoSecrets(res.text, [UPSTASH_URL]);
  });

  it("reports the bundled demo catalog", async () => {
    const { demo } = (await callHealth()).body as { demo: ReturnType<typeof expectedDemo> };

    expect(demo).toEqual(expectedDemo());
    expect(demo.examples).toBeGreaterThanOrEqual(6);
    expect(demo.recordings).toBeLessThanOrEqual(demo.examples);
    expect(demo.simulatedRecordings).toBeLessThanOrEqual(demo.recordings);
  });

  it("reports the configured credit caps and share TTL, and only the signing-secret mode", async () => {
    setEnv({
      RATE_LIMIT_PER_DAY: "5",
      DEMO_DAILY_LIMIT: "120",
      SHARE_TTL_DAYS: "7",
      DEMO_SIGNING_SECRET: SECRETS.DEMO_SIGNING_SECRET,
      GITHUB_TOKEN: SECRETS.GITHUB_TOKEN,
    });

    const res = await callHealth();

    expect(res.body).toMatchObject({
      status: "ok",
      credits: { perVisitor: 5, perIp: 15, globalDaily: 120, signingSecret: "configured" },
      shareTtlDays: 7,
    });
    const { credits } = res.body as { credits: object };
    expect(Object.keys(credits).sort()).toEqual(["globalDaily", "perIp", "perVisitor", "signingSecret"]);
    expectNoSecrets(res.text);
  });

  it("falls back to the default caps and TTL for invalid numbers", async () => {
    setEnv({ RATE_LIMIT_PER_DAY: "0", DEMO_DAILY_LIMIT: "lots", SHARE_TTL_DAYS: "9999" });

    expect((await callHealth()).body).toMatchObject({
      status: "ok",
      credits: { ...DEFAULT_CREDITS, signingSecret: "ephemeral" },
      shareTtlDays: DEFAULT_SHARE_TTL_DAYS,
    });
  });

  it("answers 200 degraded on a too-short DEMO_SIGNING_SECRET, without echoing it or any other secret", async () => {
    const shortSecret = "short-signing-health-8";
    setEnv({ ...SECRETS, DEMO_SIGNING_SECRET: shortSecret });

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: "degraded",
      provider: null,
      model: null,
      simulated: null,
      store: null,
      commit: null,
      demo: null,
      credits: null,
      shareTtlDays: null,
      sandbox: null,
      githubApp: null,
      mcp: null,
      accounts: null,
      error: expect.stringContaining("DEMO_SIGNING_SECRET"),
    });
    expectNoSecrets(res.text, [shortSecret]);
  });

  it("follows AI_PROVIDER and the model override", async () => {
    setEnv({ ...SECRETS, AI_PROVIDER: "openai", OPENAI_MODEL: "gpt-test-model" });

    const res = await callHealth();

    expect(res.body).toMatchObject({ status: "ok", provider: "openai", model: "gpt-test-model", simulated: false });
    expectNoSecrets(res.text);
  });

  it("returns the deployed commit from VERCEL_GIT_COMMIT_SHA", async () => {
    setEnv({ VERCEL_GIT_COMMIT_SHA: " 0123456789abcdef0123456789abcdef01234567 " });

    expect((await callHealth()).body).toMatchObject({ commit: "0123456789abcdef0123456789abcdef01234567" });

    setEnv({ VERCEL_GIT_COMMIT_SHA: "" });

    expect((await callHealth()).body).toMatchObject({ commit: null });
  });

  it("answers 200 degraded when the selected provider has no key, without leaking other secrets", async () => {
    setEnv({
      AI_PROVIDER: "anthropic",
      OPENAI_API_KEY: SECRETS.OPENAI_API_KEY,
      UPSTASH_REDIS_REST_URL: UPSTASH_URL,
      UPSTASH_REDIS_REST_TOKEN: SECRETS.UPSTASH_REDIS_REST_TOKEN,
      VERCEL_GIT_COMMIT_SHA: "abc123",
    });

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.cacheControl).toBe("no-store");
    expect(res.body).toEqual({
      status: "degraded",
      provider: null,
      model: null,
      simulated: null,
      store: null,
      commit: "abc123",
      demo: null,
      credits: null,
      shareTtlDays: null,
      sandbox: null,
      githubApp: null,
      mcp: null,
      accounts: null,
      error: expect.stringContaining("ANTHROPIC_API_KEY"),
    });
    expectNoSecrets(res.text, [UPSTASH_URL]);
  });

  it("answers 200 degraded on an invalid AI_PROVIDER or Upstash URL, without echoing the values", async () => {
    setEnv({ ...SECRETS, AI_PROVIDER: "not-a-provider-value" });

    let res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "degraded", provider: null, store: null });
    expectNoSecrets(res.text, ["not-a-provider-value"]);

    const badUrl = "ftp://user:pass-health-test-5@db.example";
    setEnv({ AI_PROVIDER: "", UPSTASH_REDIS_REST_URL: badUrl });

    res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "degraded",
      provider: null,
      error: expect.stringContaining("UPSTASH_REDIS_REST_URL"),
    });
    expectNoSecrets(res.text, [badUrl, "pass-health-test-5"]);
  });
});

describe("GET /api/health GitHub App and MCP", () => {
  it("reports a configured GitHub App without any App value or variable name", async () => {
    setEnv(APP_ENV);

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", githubApp: { configured: true }, mcp: MCP_CREDITS });
    expect(Object.keys((res.body as { githubApp: object }).githubApp)).toEqual(["configured"]);
    expectNoSecrets(res.text, [...Object.values(APP_ENV), ...APP_KEY_LINES]);
    expect(res.text).not.toMatch(/GITHUB_APP|PRIVATE KEY/);
  });

  it.each([
    ["no App variable", {}],
    ["the App id missing", { ...APP_ENV, GITHUB_APP_ID: "" }],
    ["an invalid private key", { ...APP_ENV, GITHUB_APP_PRIVATE_KEY: "not-a-pem-health-key" }],
    ["the webhook secret missing", { ...APP_ENV, GITHUB_APP_WEBHOOK_SECRET: " " }],
  ])("reports an unconfigured GitHub App for %s, without naming what is missing", async (_name, vars) => {
    setEnv(vars);

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", githubApp: NO_APP });
    expect(res.text).not.toMatch(/GITHUB_APP|missing/i);
    expectNoSecrets(res.text, [...Object.values(APP_ENV), ...APP_KEY_LINES, "not-a-pem-health-key"]);
  });

  it.each([
    ["token", { MCP_AUTH_TOKEN: MCP_TOKEN }],
    ["credits", {}],
    ["credits", { MCP_AUTH_TOKEN: "   " }],
    ["misconfigured", { MCP_AUTH_TOKEN: SHORT_MCP_TOKEN }],
  ] as const)("reports the MCP auth mode %s, never the token", async (auth, vars) => {
    setEnv(vars);

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", mcp: { auth } });
    expect(Object.keys((res.body as { mcp: object }).mcp)).toEqual(["auth"]);
    expectNoSecrets(res.text, [MCP_TOKEN, SHORT_MCP_TOKEN]);
    expect(res.text).not.toContain("MCP_AUTH_TOKEN");
  });

  it("reports App and MCP state in a degraded body when the configuration was read", async () => {
    setEnv({ ...APP_ENV, MCP_AUTH_TOKEN: MCP_TOKEN });
    providerFailure.current = new ConfigError("AI_PROVIDER health-test provider failure.");

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "degraded",
      provider: null,
      githubApp: { configured: true },
      mcp: { auth: "token" },
      error: "AI_PROVIDER health-test provider failure.",
    });
    expectNoSecrets(res.text, [...Object.values(APP_ENV), ...APP_KEY_LINES, MCP_TOKEN]);
  });

  it("reports App and MCP as null when the configuration cannot be read", async () => {
    setEnv({ ...APP_ENV, MCP_AUTH_TOKEN: MCP_TOKEN, DEMO_SIGNING_SECRET: "short-health-app-9" });

    const res = await callHealth();

    expect(res.body).toMatchObject({ status: "degraded", githubApp: null, mcp: null });
    expectNoSecrets(res.text, [...Object.values(APP_ENV), ...APP_KEY_LINES, MCP_TOKEN, "short-health-app-9"]);
  });
});

describe("GET /api/health accounts", () => {
  const ACCOUNTS_ENV = {
    GITHUB_APP_CLIENT_ID: "Iv23.health-test-client",
    GITHUB_APP_CLIENT_SECRET: ["health", "client", "secret", "Hc7".repeat(6)].join("-"),
    SESSION_SECRET: ["health", "session", "secret", "Hs8".repeat(8)].join("-"),
    GITHUB_APP_SLUG: "health-test-app",
  } as const;
  const warn = vi.fn();

  beforeEach(() => {
    warn.mockReset();
    vi.spyOn(console, "warn").mockImplementation(warn);
    resetAccountsWarningForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAccountsWarningForTests();
  });

  it("says that people can sign in, and nothing about how", async () => {
    setEnv({
      ...ACCOUNTS_ENV,
      NODE_ENV: "production",
      PUBLIC_BASE_URL: "https://health-test.example.com",
      UPSTASH_REDIS_REST_URL: UPSTASH_URL,
      UPSTASH_REDIS_REST_TOKEN: SECRETS.UPSTASH_REDIS_REST_TOKEN,
    });

    const res = await callHealth();

    expect((res.body as { accounts: object }).accounts).toEqual({ enabled: true });
    expectNoSecrets(res.text, [...Object.values(ACCOUNTS_ENV), "health-test.example.com", UPSTASH_URL]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("says no when only a part is set, and tells the log once what is missing, by name", async () => {
    setEnv({ ...ACCOUNTS_ENV, GITHUB_APP_CLIENT_SECRET: "short" });

    const res = await callHealth();
    await callHealth();

    expect(res.body).toMatchObject({ status: "ok", accounts: NO_ACCOUNTS });
    expect(res.text).not.toMatch(/CLIENT_SECRET|SESSION_SECRET|missing/i);
    expect(warn.mock.calls).toEqual([["Sign-in is off: missing or invalid GITHUB_APP_CLIENT_SECRET"]]);
  });

  it("is reported in a degraded body when the configuration was read", async () => {
    setEnv(ACCOUNTS_ENV);
    providerFailure.current = new ConfigError("AI_PROVIDER health-test provider failure.");

    expect((await callHealth()).body).toMatchObject({ status: "degraded", accounts: { enabled: true } });
  });
});

describe("GET /api/health sandbox", () => {
  it("reports no sandbox with SANDBOX_PROVIDER=off, without the reason text", async () => {
    const res = await callHealth();

    expect(res.body).toMatchObject({ status: "ok", sandbox: NO_SANDBOX });
    expect(Object.keys((res.body as { sandbox: object }).sandbox).sort()).toEqual(["available", "kind"]);
    expect(sandboxOverride.calls).toHaveLength(1);
    expect(sandboxOverride.calls[0].sandbox).toMatchObject({ provider: "off", invalidProvider: null });
    expect(res.text).not.toMatch(/SANDBOX_PROVIDER|turned off|reason/);
  });

  it("reports no sandbox for an invalid SANDBOX_PROVIDER, without echoing the value", async () => {
    setEnv({ SANDBOX_PROVIDER: "not-a-sandbox-value" });

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", sandbox: NO_SANDBOX });
    expect(res.text).not.toContain("not-a-sandbox-value");
    expect(res.text).not.toContain("SANDBOX_PROVIDER");
  });

  it.each(["docker", "vercel"] as const)("reports an available %s sandbox by kind only", async (kind) => {
    setEnv({
      ...SECRETS,
      SANDBOX_PROVIDER: kind,
      VERCEL_TOKEN,
      VERCEL_ORG_ID: "team_health",
      VERCEL_PROJECT_ID: "prj_health",
    });
    sandboxOverride.current = async () => ({ available: true, provider: fakeSandboxProvider(kind) });

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", sandbox: { available: true, kind } });
    expect(Object.keys((res.body as { sandbox: object }).sandbox).sort()).toEqual(["available", "kind"]);
    // Detection got the configured setting; the body carries none of its credentials.
    expect(sandboxOverride.calls).toHaveLength(1);
    expect(sandboxOverride.calls[0].sandbox.provider).toBe(kind);
    expectNoSecrets(res.text, [VERCEL_TOKEN, "team_health", "prj_health"]);
  });

  it("reports an unavailable sandbox without its reason", async () => {
    setEnv({ SANDBOX_PROVIDER: "docker" });
    const reason = "Docker sandbox unavailable: the health-test daemon did not answer.";
    sandboxOverride.current = async () => ({ available: false, reason });

    const res = await callHealth();

    expect(res.body).toMatchObject({ status: "ok", sandbox: NO_SANDBOX });
    expect(res.text).not.toContain("health-test daemon");
  });

  it("reports no sandbox when detection rejects, and still answers ok", async () => {
    setEnv({ SANDBOX_PROVIDER: "docker" });
    sandboxOverride.current = () => Promise.reject(new Error("health-test detection bug"));

    const res = await callHealth();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", sandbox: NO_SANDBOX });
    expect(res.text).not.toContain("health-test detection bug");
  });

  it("waits at most HEALTH_SANDBOX_WAIT_MS for detection, then says that it is not known yet", async () => {
    vi.useFakeTimers();
    setEnv({ SANDBOX_PROVIDER: "docker" });
    sandboxOverride.current = () => new Promise<never>(() => {});

    let settled = false;
    const pending = GET().then((res) => {
      settled = true;
      return res;
    });
    await vi.advanceTimersByTimeAsync(HEALTH_SANDBOX_WAIT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", sandbox: { available: null, kind: null } });
    expect(HEALTH_SANDBOX_WAIT_MS).toBeLessThanOrEqual(5_000);
  });

  it("clears its wait timer when detection answers in time", async () => {
    vi.useFakeTimers();
    setEnv({ SANDBOX_PROVIDER: "docker" });
    sandboxOverride.current = async () => ({ available: true, provider: fakeSandboxProvider("docker") });

    const res = await GET();

    expect(await res.json()).toMatchObject({ sandbox: { available: true, kind: "docker" } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not detect a sandbox when the configuration is invalid (degraded: sandbox null)", async () => {
    setEnv({ AI_PROVIDER: "anthropic", SANDBOX_PROVIDER: "docker" });

    const res = await callHealth();

    expect(res.body).toMatchObject({ status: "degraded", sandbox: null });
    expect(sandboxOverride.calls).toHaveLength(0);
  });
});
