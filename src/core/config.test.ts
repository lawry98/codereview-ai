import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_RATE_LIMIT_PER_DAY,
  getConfig,
  type Env,
} from "./config";
import { ConfigError } from "./errors";

const ANTHROPIC_KEY = "sk-ant-test-secret";
const OPENAI_KEY = "sk-openai-test-secret";
const GITHUB_TOKEN = "ghp_test-secret-token";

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
