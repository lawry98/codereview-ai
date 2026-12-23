import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_DEMO_DAILY_LIMIT,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_RATE_LIMIT_PER_DAY,
  DEFAULT_SHARE_TTL_DAYS,
  getConfig,
  getSandboxConfig,
  MAX_SHARE_TTL_DAYS,
  MIN_DEMO_SIGNING_SECRET_LENGTH,
  SANDBOX_PROVIDER_SETTINGS,
  secretValues,
  type Env,
} from "./config";
import { ConfigError } from "./errors";

const ANTHROPIC_KEY = "sk-ant-test-secret";
const OPENAI_KEY = "sk-openai-test-secret";
const GITHUB_TOKEN = "ghp_test-secret-token";
const UPSTASH_TOKEN = "upstash-test-secret-token";
const SIGNING_SECRET = "demo-signing-secret-".padEnd(MIN_DEMO_SIGNING_SECRET_LENGTH + 4, "x");
const DAY_SECONDS = 86_400;
// Built at runtime (P2 rule): never real credentials.
const VERCEL_TOKEN = ["vercel", "test", "Tk3".repeat(8)].join("_");
const VERCEL_TEAM = ["team", "Qz7".repeat(6)].join("_");
const VERCEL_PROJECT = ["prj", "Xy9".repeat(6)].join("_");
const SANDBOX_DEFAULT = {
  provider: "auto",
  invalidProvider: null,
  onVercel: false,
  vercel: { token: null, teamId: null, projectId: null },
};

/** Calls getConfig expecting a ConfigError and returns it. */
function configError(env: Env): ConfigError {
  try {
    getConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error("expected getConfig to throw");
}

describe("getConfig provider resolution", () => {
  it("defaults to mock with no keys, default models, memory store and the default rate limit", () => {
    expect(getConfig({})).toEqual({
      provider: "mock",
      anthropic: { apiKey: null, model: DEFAULT_ANTHROPIC_MODEL },
      openai: { apiKey: null, model: DEFAULT_OPENAI_MODEL },
      store: { kind: "memory" },
      rateLimitPerDay: DEFAULT_RATE_LIMIT_PER_DAY,
      github: { token: null },
      demo: { signingSecret: null, dailyLimit: DEFAULT_DEMO_DAILY_LIMIT },
      share: { ttlSeconds: DEFAULT_SHARE_TTL_DAYS * DAY_SECONDS },
      sandbox: SANDBOX_DEFAULT,
    });
    expect(DEFAULT_ANTHROPIC_MODEL).toBe("claude-opus-5-5");
    expect(DEFAULT_OPENAI_MODEL).toBe("gpt-5");
    expect(DEFAULT_RATE_LIMIT_PER_DAY).toBe(3);
  });

  it.each<[string, Env, string]>([
    ["anthropic key only", { ANTHROPIC_API_KEY: ANTHROPIC_KEY }, "anthropic"],
    ["openai key only", { OPENAI_API_KEY: OPENAI_KEY }, "openai"],
    ["both keys (anthropic wins)", { ANTHROPIC_API_KEY: ANTHROPIC_KEY, OPENAI_API_KEY: OPENAI_KEY }, "anthropic"],
    ["explicit anthropic with key", { AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: ANTHROPIC_KEY }, "anthropic"],
    [
      "explicit openai over an anthropic key",
      { AI_PROVIDER: "openai", ANTHROPIC_API_KEY: ANTHROPIC_KEY, OPENAI_API_KEY: OPENAI_KEY },
      "openai",
    ],
    ["explicit mock despite keys", { AI_PROVIDER: "mock", ANTHROPIC_API_KEY: ANTHROPIC_KEY }, "mock"],
    ["explicit mock without keys", { AI_PROVIDER: "mock" }, "mock"],
    ["AI_PROVIDER is case- and space-insensitive", { AI_PROVIDER: " OpenAI ", OPENAI_API_KEY: OPENAI_KEY }, "openai"],
    ["empty AI_PROVIDER counts as unset", { AI_PROVIDER: "", ANTHROPIC_API_KEY: ANTHROPIC_KEY }, "anthropic"],
    ["empty or blank keys count as unset", { ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "   " }, "mock"],
  ])("%s", (_name, env, provider) => {
    expect(getConfig(env).provider).toBe(provider);
  });

  it("passes keys through (trimmed) for the provider factory", () => {
    const config = getConfig({ ANTHROPIC_API_KEY: ` ${ANTHROPIC_KEY}\n`, OPENAI_API_KEY: OPENAI_KEY });
    expect(config.anthropic.apiKey).toBe(ANTHROPIC_KEY);
    expect(config.openai.apiKey).toBe(OPENAI_KEY);
  });

  it.each<[string, Env, RegExp]>([
    ["AI_PROVIDER=openai without OPENAI_API_KEY", { AI_PROVIDER: "openai" }, /OPENAI_API_KEY is not set/],
    [
      "AI_PROVIDER=openai with only an anthropic key",
      { AI_PROVIDER: "openai", ANTHROPIC_API_KEY: ANTHROPIC_KEY },
      /OPENAI_API_KEY is not set/,
    ],
    ["AI_PROVIDER=anthropic without ANTHROPIC_API_KEY", { AI_PROVIDER: "anthropic" }, /ANTHROPIC_API_KEY is not set/],
    ["an unknown AI_PROVIDER", { AI_PROVIDER: "gemini", ANTHROPIC_API_KEY: ANTHROPIC_KEY }, /AI_PROVIDER/],
  ])("throws ConfigError for %s", (_name, env, message) => {
    const error = configError(env);
    expect(error.code).toBe("config_error");
    expect(error.message).toMatch(message);
  });

  it("never puts secret values in ConfigError messages", () => {
    const envs: Env[] = [
      { AI_PROVIDER: "openai", ANTHROPIC_API_KEY: ANTHROPIC_KEY },
      { AI_PROVIDER: "anthropic", OPENAI_API_KEY: OPENAI_KEY },
      { AI_PROVIDER: "gemini", ANTHROPIC_API_KEY: ANTHROPIC_KEY, OPENAI_API_KEY: OPENAI_KEY },
      { UPSTASH_REDIS_REST_URL: "not a url", UPSTASH_REDIS_REST_TOKEN: "upstash-secret-token" },
      { AI_PROVIDER: "openai", GITHUB_TOKEN },
      { AI_PROVIDER: "gemini", GITHUB_TOKEN },
      { UPSTASH_REDIS_REST_URL: "ftp://x", UPSTASH_REDIS_REST_TOKEN: "t", GITHUB_TOKEN },
    ];
    for (const env of envs) {
      const message = configError(env).message;
      for (const secret of [ANTHROPIC_KEY, OPENAI_KEY, GITHUB_TOKEN, "upstash-secret-token", "not a url"]) {
        expect(message).not.toContain(secret);
      }
    }
  });
});

describe("getConfig models, store and rate limit", () => {
  it("honours model overrides", () => {
    const config = getConfig({ ANTHROPIC_MODEL: "claude-sonnet-5", OPENAI_MODEL: "gpt-5-mini" });
    expect(config.anthropic.model).toBe("claude-sonnet-5");
    expect(config.openai.model).toBe("gpt-5-mini");
  });

  it("uses Upstash only when both UPSTASH vars are set", () => {
    const url = "https://eu1-example.upstash.io";
    expect(getConfig({ UPSTASH_REDIS_REST_URL: url }).store).toEqual({ kind: "memory" });
    expect(getConfig({ UPSTASH_REDIS_REST_TOKEN: "token" }).store).toEqual({ kind: "memory" });
    expect(getConfig({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: "" }).store).toEqual({
      kind: "memory",
    });
    expect(getConfig({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: "token" }).store).toEqual({
      kind: "upstash",
      url,
      token: "token",
    });
  });

  it("rejects a non-http(s) Upstash URL when both vars are set", () => {
    for (const url of ["not a url", "redis://example.upstash.io"]) {
      expect(configError({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: "t" }).message).toMatch(
        /UPSTASH_REDIS_REST_URL must be an http\(s\) URL/,
      );
    }
  });

  it.each<[string | undefined, number]>([
    [undefined, 3],
    ["10", 10],
    [" 25 ", 25],
    ["", 3],
    ["abc", 3],
    ["0", 3],
    ["-5", 3],
    ["2.5", 3],
  ])("RATE_LIMIT_PER_DAY=%j -> %d", (value, expected) => {
    expect(getConfig({ RATE_LIMIT_PER_DAY: value }).rateLimitPerDay).toBe(expected);
  });
});

describe("getConfig github", () => {
  it("is anonymous when GITHUB_TOKEN is unset", () => {
    expect(getConfig({}).github).toEqual({ token: null });
    expect(getConfig({ GITHUB_TOKEN: undefined }).github).toEqual({ token: null });
  });

  it.each(["", "   ", "\n\t"])("treats a blank GITHUB_TOKEN (%j) as unset", (value) => {
    expect(getConfig({ GITHUB_TOKEN: value }).github).toEqual({ token: null });
  });

  it("passes a set GITHUB_TOKEN through trimmed, without affecting provider resolution", () => {
    const config = getConfig({ GITHUB_TOKEN: `  ${GITHUB_TOKEN}\n` });
    expect(config.github).toEqual({ token: GITHUB_TOKEN });
    expect(config.provider).toBe("mock");
  });
});

describe("getConfig demo and share", () => {
  it("has the planned defaults", () => {
    expect(DEFAULT_DEMO_DAILY_LIMIT).toBe(30);
    expect(DEFAULT_SHARE_TTL_DAYS).toBe(30);
    expect(MAX_SHARE_TTL_DAYS).toBe(365);
    expect(MIN_DEMO_SIGNING_SECRET_LENGTH).toBe(32);
    const config = getConfig({});
    expect(config.demo).toEqual({ signingSecret: null, dailyLimit: 30 });
    expect(config.share).toEqual({ ttlSeconds: 30 * DAY_SECONDS });
  });

  it("passes a DEMO_SIGNING_SECRET of at least 32 characters through trimmed", () => {
    expect(getConfig({ DEMO_SIGNING_SECRET: ` ${SIGNING_SECRET}\n` }).demo.signingSecret).toBe(SIGNING_SECRET);
    const exact = "k".repeat(MIN_DEMO_SIGNING_SECRET_LENGTH);
    expect(getConfig({ DEMO_SIGNING_SECRET: exact }).demo.signingSecret).toBe(exact);
  });

  it.each(["", "   ", "\n\t"])("treats a blank DEMO_SIGNING_SECRET (%j) as unset", (value) => {
    expect(getConfig({ DEMO_SIGNING_SECRET: value }).demo.signingSecret).toBeNull();
  });

  it("rejects a set DEMO_SIGNING_SECRET under 32 characters, naming the variable but never the value", () => {
    const short = "short-secret-value-31-characters".slice(0, MIN_DEMO_SIGNING_SECRET_LENGTH - 1);
    expect(short).toHaveLength(31);
    const error = configError({ DEMO_SIGNING_SECRET: `  ${short}  ` });
    expect(error.message).toContain("DEMO_SIGNING_SECRET");
    expect(error.message).toContain("32");
    expect(error.message).not.toContain(short);
    expect(error.message).not.toContain(short.slice(0, 8));
  });

  it.each<[string | undefined, number]>([
    [undefined, 30],
    ["100", 100],
    [" 5 ", 5],
    ["1", 1],
    ["", 30],
    ["abc", 30],
    ["0", 30],
    ["-5", 30],
    ["2.5", 30],
  ])("DEMO_DAILY_LIMIT=%j -> %d", (value, expected) => {
    expect(getConfig({ DEMO_DAILY_LIMIT: value }).demo.dailyLimit).toBe(expected);
  });

  it.each<[string | undefined, number]>([
    [undefined, 30],
    ["1", 1],
    ["7", 7],
    [" 90 ", 90],
    ["365", 365],
    ["", 30],
    ["0", 30],
    ["366", 30],
    ["-1", 30],
    ["1.5", 30],
    ["forever", 30],
  ])("SHARE_TTL_DAYS=%j -> %d days", (value, days) => {
    expect(getConfig({ SHARE_TTL_DAYS: value }).share).toEqual({ ttlSeconds: days * DAY_SECONDS });
  });
});

describe("sandbox configuration", () => {
  it("defaults to auto, off Vercel, without Vercel credentials", () => {
    expect(getConfig({}).sandbox).toEqual(SANDBOX_DEFAULT);
    expect(getSandboxConfig({})).toEqual(SANDBOX_DEFAULT);
    expect(SANDBOX_PROVIDER_SETTINGS).toEqual(["auto", "docker", "vercel", "off"]);
  });

  it.each([
    ["auto", "auto"],
    ["docker", "docker"],
    ["vercel", "vercel"],
    ["off", "off"],
    ["  Docker ", "docker"],
    ["VERCEL", "vercel"],
    ["Off", "off"],
    ["", "auto"],
    ["   ", "auto"],
  ])("SANDBOX_PROVIDER=%j -> %s", (value, provider) => {
    expect(getConfig({ SANDBOX_PROVIDER: value }).sandbox).toMatchObject({ provider, invalidProvider: null });
  });

  it.each(["dockr", "true", "1", "aws", "docker,vercel", "on"])(
    "an invalid SANDBOX_PROVIDER=%j turns proofs off with invalidProvider, never a throw",
    (value) => {
      expect(getConfig({ SANDBOX_PROVIDER: ` ${value} ` }).sandbox).toMatchObject({
        provider: "off",
        invalidProvider: value,
      });
    },
  );

  it("reads VERCEL as on-Vercel when it is set and not blank", () => {
    expect(getSandboxConfig({ VERCEL: "1" }).onVercel).toBe(true);
    expect(getSandboxConfig({ VERCEL: " true " }).onVercel).toBe(true);
    expect(getSandboxConfig({ VERCEL: "" }).onVercel).toBe(false);
    expect(getSandboxConfig({ VERCEL: "  " }).onVercel).toBe(false);
  });

  it("reads the Vercel credentials trimmed, blank as unset", () => {
    expect(
      getConfig({ VERCEL_TOKEN: ` ${VERCEL_TOKEN} `, VERCEL_ORG_ID: VERCEL_TEAM, VERCEL_PROJECT_ID: VERCEL_PROJECT })
        .sandbox.vercel,
    ).toEqual({ token: VERCEL_TOKEN, teamId: VERCEL_TEAM, projectId: VERCEL_PROJECT });
    expect(getSandboxConfig({ VERCEL_TOKEN: "", VERCEL_ORG_ID: " ", VERCEL_PROJECT_ID: undefined }).vercel).toEqual({
      token: null,
      teamId: null,
      projectId: null,
    });
  });

  it("never throws for sandbox values, and other errors do not depend on them", () => {
    expect(() => getSandboxConfig({ SANDBOX_PROVIDER: "\u0000??", VERCEL: "x" })).not.toThrow();
    // getSandboxConfig alone works when the rest of the configuration is invalid (sandbox:check relies on it).
    const env = { AI_PROVIDER: "anthropic", SANDBOX_PROVIDER: "docker" };
    expect(() => getConfig(env)).toThrow(ConfigError);
    expect(getSandboxConfig(env).provider).toBe("docker");
  });

  it("reads a Vercel Sandbox setup on Vercel", () => {
    const config = getConfig({ SANDBOX_PROVIDER: "vercel", VERCEL: "1", VERCEL_TOKEN });
    expect(config.sandbox).toEqual({
      provider: "vercel",
      invalidProvider: null,
      onVercel: true,
      vercel: { token: VERCEL_TOKEN, teamId: null, projectId: null },
    });
  });
});

describe("secretValues", () => {
  it("is empty with no secrets configured", () => {
    expect(secretValues(getConfig({}))).toEqual([]);
  });

  it("returns every configured secret value and nothing else", () => {
    const config = getConfig({
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      OPENAI_API_KEY: OPENAI_KEY,
      GITHUB_TOKEN,
      UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: UPSTASH_TOKEN,
      DEMO_SIGNING_SECRET: SIGNING_SECRET,
      VERCEL_TOKEN,
      VERCEL_ORG_ID: VERCEL_TEAM,
      VERCEL_PROJECT_ID: VERCEL_PROJECT,
      ANTHROPIC_MODEL: "claude-test-model",
    });
    // The Vercel team and project ids are identifiers, not secrets.
    expect(secretValues(config).sort()).toEqual(
      [ANTHROPIC_KEY, OPENAI_KEY, GITHUB_TOKEN, UPSTASH_TOKEN, SIGNING_SECRET, VERCEL_TOKEN].sort(),
    );
  });

  it("includes the Vercel token alone (sandbox off or not)", () => {
    expect(secretValues(getConfig({ VERCEL_TOKEN }))).toEqual([VERCEL_TOKEN]);
    expect(secretValues(getConfig({ VERCEL_TOKEN, SANDBOX_PROVIDER: "off" }))).toEqual([VERCEL_TOKEN]);
  });

  it("ignores the Upstash token when the memory store is used", () => {
    expect(secretValues(getConfig({ UPSTASH_REDIS_REST_TOKEN: UPSTASH_TOKEN }))).toEqual([]);
  });

  it("deduplicates values shared by several variables", () => {
    const shared = "shared-secret-value-".padEnd(MIN_DEMO_SIGNING_SECRET_LENGTH, "y");
    const config = getConfig({ ANTHROPIC_API_KEY: shared, OPENAI_API_KEY: shared, DEMO_SIGNING_SECRET: shared });
    expect(secretValues(config)).toEqual([shared]);
  });
});

describe("getConfig purity", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads process.env at call time when no env is passed", () => {
    vi.stubEnv("AI_PROVIDER", "mock");
    vi.stubEnv("RATE_LIMIT_PER_DAY", "7");
    expect(getConfig()).toMatchObject({ provider: "mock", rateLimitPerDay: 7 });

    vi.stubEnv("RATE_LIMIT_PER_DAY", "9");
    expect(getConfig().rateLimitPerDay).toBe(9);
  });

  it("does not mutate the env it is given and returns fresh objects", () => {
    const env = Object.freeze({ ANTHROPIC_API_KEY: ANTHROPIC_KEY, AI_PROVIDER: "Anthropic" });
    const first = getConfig(env);
    expect(env).toEqual({ ANTHROPIC_API_KEY: ANTHROPIC_KEY, AI_PROVIDER: "Anthropic" });
    expect(getConfig(env)).toEqual(first);
    expect(getConfig(env)).not.toBe(first);
  });
});
