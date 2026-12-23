import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ANTHROPIC_MODEL, MOCK_MODEL, resetStoreForTests } from "@/core";

import { dynamic, GET } from "./route";

const SECRETS = {
  ANTHROPIC_API_KEY: "sk-ant-health-test-secret-1",
  OPENAI_API_KEY: "sk-openai-health-test-secret-2",
  UPSTASH_REDIS_REST_TOKEN: "upstash-health-test-secret-3",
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
  "VERCEL_GIT_COMMIT_SHA",
] as const;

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
    });
    expectNoSecrets(res.text, [UPSTASH_URL]);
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
