import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_DEMO_DAILY_LIMIT,
  DEFAULT_RATE_LIMIT_PER_DAY,
  DEFAULT_SHARE_TTL_DAYS,
  MOCK_MODEL,
  resetStoreForTests,
} from "@/core";
import catalogJson from "@/core/demo/catalog.generated.json";

import { dynamic, GET } from "./route";

const SECRETS = {
  ANTHROPIC_API_KEY: "sk-ant-health-test-secret-1",
  OPENAI_API_KEY: "sk-openai-health-test-secret-2",
  UPSTASH_REDIS_REST_TOKEN: "upstash-health-test-secret-3",
  GITHUB_TOKEN: "github_pat_health_test_secret_6",
  DEMO_SIGNING_SECRET: "demo-signing-health-test-secret-7-0123456789abcdef",
} as const;
const UPSTASH_URL = "https://health-test-db-4.upstash.io";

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
] as const;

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

function setEnv(vars: Partial<Record<(typeof ENV_VARS)[number], string>>): void {
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
}

async function callHealth(): Promise<{ status: number; cacheControl: string | null; text: string; body: unknown }> {
  const res = GET();
  const text = await res.text();
  return { status: res.status, cacheControl: res.headers.get("cache-control"), text, body: JSON.parse(text) };
}

function expectNoSecrets(text: string, extra: readonly string[] = []): void {
  for (const value of [...Object.values(SECRETS), ...extra]) expect(text).not.toContain(value);
}

beforeEach(() => {
  for (const name of ENV_VARS) vi.stubEnv(name, undefined);
  resetStoreForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetStoreForTests();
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
