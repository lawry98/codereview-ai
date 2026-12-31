import { generateKeyPairSync } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  accountsCredentials,
  accountsEnabled,
  accountsOrigin,
  accountsStatus,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_DEMO_DAILY_LIMIT,
  DEFAULT_GITHUB_APP_DAILY_LIMIT,
  DEFAULT_GITHUB_APP_REVIEW_MODE,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_RATE_LIMIT_PER_DAY,
  DEFAULT_SHARE_TTL_DAYS,
  getConfig,
  getSandboxConfig,
  GITHUB_APP_REQUIRED_VARS,
  githubAppStatus,
  reviewsAutomatically,
  MAX_SHARE_TTL_DAYS,
  MIN_DEMO_SIGNING_SECRET_LENGTH,
  MIN_MCP_AUTH_TOKEN_LENGTH,
  MIN_REDACTED_SECRET_LENGTH,
  MIN_SESSION_SECRET_LENGTH,
  resetAccountsWarningForTests,
  SANDBOX_PROVIDER_SETTINGS,
  secretValues,
  type Env,
} from "./config";
import { ConfigError } from "./errors";

const ANTHROPIC_KEY = "sk-ant-test-secret-key";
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
const GITHUB_APP_DEFAULT = {
  appId: null,
  privateKey: null,
  webhookSecret: null,
  reviewMode: "single-agent",
  dailyLimit: 20,
};
const MCP_DEFAULT = { authToken: null, authTokenInvalid: false };
// The App private key is generated at runtime and never committed (P5 rule); GitHub hands out PKCS#1 PEM files.
const APP_KEY_PAIR = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const APP_PRIVATE_KEY = APP_KEY_PAIR.privateKey.trim();
const WEBHOOK_SECRET = ["webhook", "test", "Wh5".repeat(6)].join("-");
const MCP_TOKEN = ["mcp", "test", "Mc8".repeat(10)].join("-");
const CLIENT_ID = "Iv23.example-client";
const CLIENT_SECRET = ["client", "test", "Cs4".repeat(8)].join("-");
const SESSION_SECRET = ["session", "test", "Ss6".repeat(10)].join("-");
const ACCOUNTS_DEFAULT = { clientId: null, clientSecret: null, sessionSecret: null, appSlug: null, requested: false };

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
      githubApp: GITHUB_APP_DEFAULT,
      mcp: MCP_DEFAULT,
      publicBaseUrl: null,
      accounts: ACCOUNTS_DEFAULT,
      production: false,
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
      {
        AI_PROVIDER: "anthropic",
        GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_KEY,
        GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET,
        MCP_AUTH_TOKEN: MCP_TOKEN,
      },
    ];
    const secrets = [ANTHROPIC_KEY, OPENAI_KEY, GITHUB_TOKEN, "upstash-secret-token", "not a url"];
    secrets.push(APP_PRIVATE_KEY, WEBHOOK_SECRET, MCP_TOKEN);
    for (const env of envs) {
      const message = configError(env).message;
      for (const secret of secrets) {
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

describe("GitHub App, MCP and public URL configuration (P5)", () => {
  it("has the planned defaults when nothing is set", () => {
    expect(DEFAULT_GITHUB_APP_REVIEW_MODE).toBe("single-agent");
    expect(DEFAULT_GITHUB_APP_DAILY_LIMIT).toBe(20);
    expect(MIN_MCP_AUTH_TOKEN_LENGTH).toBe(32);
    const config = getConfig({});
    expect(config.githubApp).toEqual(GITHUB_APP_DEFAULT);
    expect(config.mcp).toEqual(MCP_DEFAULT);
    expect(config.publicBaseUrl).toBeNull();
  });

  it.each<[string | undefined, string | null]>([
    [undefined, null],
    ["123456", "123456"],
    [" 42 \n", "42"],
    ["0", "0"],
    ["", null],
    ["   ", null],
    ["12a", null],
    ["-1", null],
    ["1.5", null],
    ["1e3", null],
    ["0x1F", null],
    ["12 34", null],
  ])("GITHUB_APP_ID=%j -> %j", (value, appId) => {
    expect(getConfig({ GITHUB_APP_ID: value }).githubApp.appId).toBe(appId);
  });

  it("reads a PEM private key as it is, trimmed", () => {
    expect(getConfig({ GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_KEY }).githubApp.privateKey).toBe(APP_PRIVATE_KEY);
    expect(getConfig({ GITHUB_APP_PRIVATE_KEY: `\n  ${APP_PRIVATE_KEY}\n\n` }).githubApp.privateKey).toBe(
      APP_PRIVATE_KEY,
    );
  });

  it("turns literal \\n sequences (one-line env values) into real newlines", () => {
    const escaped = APP_PRIVATE_KEY.replaceAll("\n", "\\n");
    expect(escaped).not.toContain("\n");
    const privateKey = getConfig({ GITHUB_APP_PRIVATE_KEY: `${escaped}\\n` }).githubApp.privateKey;
    expect(privateKey).toBe(APP_PRIVATE_KEY);
    expect(privateKey?.split("\n").length).toBeGreaterThan(3);
  });

  it("accepts a PKCS#8 private key block too", () => {
    const pkcs8 = generateKeyPairSync("ec", {
      namedCurve: "P-256",
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    }).privateKey.trim();
    expect(getConfig({ GITHUB_APP_PRIVATE_KEY: pkcs8 }).githubApp.privateKey).toBe(pkcs8);
  });

  it("reads a private key without a PEM private key block as null", () => {
    const body = APP_PRIVATE_KEY.split("\n").slice(1, -1).join("\n");
    const begin = APP_PRIVATE_KEY.split("\n")[0];
    const mismatched = APP_PRIVATE_KEY.replace(/-----END RSA /, "-----END ");
    for (const value of [
      "",
      "   ",
      "not a key",
      body,
      `${begin}\n${body}`,
      mismatched,
      APP_KEY_PAIR.publicKey,
      APP_PRIVATE_KEY.replaceAll("-----", "----"),
    ]) {
      expect(getConfig({ GITHUB_APP_PRIVATE_KEY: value }).githubApp.privateKey).toBeNull();
    }
  });

  it("reads the webhook secret trimmed, blank as unset", () => {
    expect(getConfig({ GITHUB_APP_WEBHOOK_SECRET: ` ${WEBHOOK_SECRET}\n` }).githubApp.webhookSecret).toBe(
      WEBHOOK_SECRET,
    );
    for (const value of [undefined, "", "  ", "\n\t"]) {
      expect(getConfig({ GITHUB_APP_WEBHOOK_SECRET: value }).githubApp.webhookSecret).toBeNull();
    }
  });

  it.each<[string | undefined, string]>([
    [undefined, "single-agent"],
    ["single-agent", "single-agent"],
    ["multi-agent", "multi-agent"],
    ["MULTI-AGENT", "multi-agent"],
    [" Multi-Agent \n", "multi-agent"],
    ["Single-Agent", "single-agent"],
    ["", "single-agent"],
    ["parallel", "single-agent"],
    ["multi", "single-agent"],
    ["multi_agent", "single-agent"],
  ])("GITHUB_APP_REVIEW_MODE=%j -> %s", (value, reviewMode) => {
    expect(getConfig({ GITHUB_APP_REVIEW_MODE: value }).githubApp.reviewMode).toBe(reviewMode);
  });

  it.each<[string | undefined, number]>([
    [undefined, 20],
    ["1", 1],
    ["5", 5],
    [" 50 ", 50],
    ["", 20],
    ["0", 20],
    ["-3", 20],
    ["x", 20],
    ["2.5", 20],
  ])("GITHUB_APP_DAILY_LIMIT=%j -> %d", (value, dailyLimit) => {
    expect(getConfig({ GITHUB_APP_DAILY_LIMIT: value }).githubApp.dailyLimit).toBe(dailyLimit);
  });

  it("reads MCP_AUTH_TOKEN of at least 32 characters trimmed", () => {
    expect(getConfig({ MCP_AUTH_TOKEN: ` ${MCP_TOKEN}\n` }).mcp).toEqual({
      authToken: MCP_TOKEN,
      authTokenInvalid: false,
    });
    const exact = "t".repeat(MIN_MCP_AUTH_TOKEN_LENGTH);
    expect(getConfig({ MCP_AUTH_TOKEN: exact }).mcp).toEqual({ authToken: exact, authTokenInvalid: false });
  });

  it.each(["", "   ", "\n\t"])("treats a blank MCP_AUTH_TOKEN (%j) as unset, not invalid", (value) => {
    expect(getConfig({ MCP_AUTH_TOKEN: value }).mcp).toEqual(MCP_DEFAULT);
  });

  it("marks a set MCP_AUTH_TOKEN under 32 characters invalid and drops it (fail closed, never a throw)", () => {
    const short = "t".repeat(MIN_MCP_AUTH_TOKEN_LENGTH - 1);
    expect(short).toHaveLength(31);
    for (const value of [short, `  ${short}  `, "x"]) {
      expect(getConfig({ MCP_AUTH_TOKEN: value }).mcp).toEqual({ authToken: null, authTokenInvalid: true });
    }
  });

  it.each<[string | undefined, string | null]>([
    [undefined, null],
    ["https://review.example.com", "https://review.example.com"],
    ["https://review.example.com/", "https://review.example.com"],
    ["http://localhost:3000//", "http://localhost:3000"],
    ["  https://example.com/base/ \n", "https://example.com/base"],
    ["https://example.com/base/app", "https://example.com/base/app"],
    ["HTTPS://Review.Example.COM/", "https://review.example.com"],
    ["", null],
    ["   ", null],
    ["ftp://example.com", null],
    ["garbage", null],
    ["example.com", null],
    ["https://", null],
    ["javascript:alert(1)", null],
    ["https://user:pass@example.com", null],
    ["https://example.com/?ref=x", null],
    ["https://example.com/#top", null],
  ])("PUBLIC_BASE_URL=%j -> %j", (value, publicBaseUrl) => {
    expect(getConfig({ PUBLIC_BASE_URL: value }).publicBaseUrl).toBe(publicBaseUrl);
  });

  it("never throws for any P5 value", () => {
    const odd = ["", "  ", "\u0000", "x".repeat(100_000), "-----BEGIN PRIVATE KEY-----", "%%%", "\\n\\n", "null"];
    const names = [
      "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_WEBHOOK_SECRET",
      "GITHUB_APP_REVIEW_MODE",
      "GITHUB_APP_DAILY_LIMIT",
      "MCP_AUTH_TOKEN",
      "PUBLIC_BASE_URL",
    ];
    for (const value of odd) {
      for (const name of names) {
        expect(() => getConfig({ [name]: value })).not.toThrow();
      }
      expect(() => getConfig(Object.fromEntries(names.map((name) => [name, value])))).not.toThrow();
    }
  });
});

describe("reviewsAutomatically", () => {
  const pem = ["BEGIN", "END"].map((word) => `-----${word} RSA PRIVATE KEY-----`).join("\nbm90IGEga2V5\n");
  const app = { GITHUB_APP_ID: "4711", GITHUB_APP_PRIVATE_KEY: pem, GITHUB_APP_WEBHOOK_SECRET: "for tests" };

  it.each([undefined, "single-agent", "multi-agent", "off"])("is true with a webhook, in the mode %j too", (mode) => {
    expect(reviewsAutomatically(getConfig({ ...app, GITHUB_APP_REVIEW_MODE: mode }))).toBe(true);
  });

  it("is false when a part of it is missing, or with sign-in alone", () => {
    expect(reviewsAutomatically(getConfig({}))).toBe(false);
    for (const name of Object.keys(app)) expect(reviewsAutomatically(getConfig({ ...app, [name]: "" }))).toBe(false);
    expect(reviewsAutomatically(getConfig({ GITHUB_APP_CLIENT_ID: "Iv23.x", GITHUB_APP_SLUG: "x" }))).toBe(false);
  });
});

describe("githubAppStatus", () => {
  const complete: Env = {
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_KEY,
    GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET,
  };

  it("is configured when the id, private key and webhook secret are all valid", () => {
    expect(GITHUB_APP_REQUIRED_VARS).toEqual(["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_WEBHOOK_SECRET"]);
    expect(githubAppStatus(getConfig(complete))).toEqual({ configured: true });
  });

  it("lists every variable when nothing is set", () => {
    expect(githubAppStatus(getConfig({}))).toEqual({ configured: false, missing: [...GITHUB_APP_REQUIRED_VARS] });
  });

  it("lists the one missing variable", () => {
    expect(githubAppStatus(getConfig({ ...complete, GITHUB_APP_WEBHOOK_SECRET: " " }))).toEqual({
      configured: false,
      missing: ["GITHUB_APP_WEBHOOK_SECRET"],
    });
  });

  it("counts an invalid value as missing, by name only", () => {
    expect(githubAppStatus(getConfig({ ...complete, GITHUB_APP_ID: "12a" }))).toEqual({
      configured: false,
      missing: ["GITHUB_APP_ID"],
    });
    const status = githubAppStatus(getConfig({ ...complete, GITHUB_APP_ID: "x", GITHUB_APP_PRIVATE_KEY: "nope" }));
    expect(status).toEqual({ configured: false, missing: ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"] });
    expect(JSON.stringify(status)).not.toContain(WEBHOOK_SECRET);
  });

  it("does not depend on the review mode or the daily limit", () => {
    const env = { ...complete, GITHUB_APP_REVIEW_MODE: "bogus", GITHUB_APP_DAILY_LIMIT: "-1" };
    expect(githubAppStatus(getConfig(env))).toEqual({ configured: true });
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
      GITHUB_APP_ID: "123456",
      GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_KEY.replaceAll("\n", "\\n"),
      GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET,
      MCP_AUTH_TOKEN: MCP_TOKEN,
      PUBLIC_BASE_URL: "https://review.example.com",
      GITHUB_APP_CLIENT_ID: CLIENT_ID,
      GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET,
      GITHUB_APP_SLUG: "codereview-ai",
      SESSION_SECRET,
    });
    // The Vercel team and project ids, the App and client ids, its slug and the public URL are identifiers, not secrets.
    expect(secretValues(config).sort()).toEqual(
      [
        ANTHROPIC_KEY,
        OPENAI_KEY,
        GITHUB_TOKEN,
        UPSTASH_TOKEN,
        SIGNING_SECRET,
        VERCEL_TOKEN,
        APP_PRIVATE_KEY,
        WEBHOOK_SECRET,
        MCP_TOKEN,
        CLIENT_SECRET,
        SESSION_SECRET,
      ].sort(),
    );
  });

  it("includes the App private key (with real newlines), the webhook secret and the MCP token", () => {
    expect(secretValues(getConfig({ GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_KEY }))).toEqual([APP_PRIVATE_KEY]);
    expect(secretValues(getConfig({ GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET }))).toEqual([WEBHOOK_SECRET]);
    expect(secretValues(getConfig({ MCP_AUTH_TOKEN: MCP_TOKEN }))).toEqual([MCP_TOKEN]);
    // Values that read as missing or invalid are not in the config, so there is nothing to add.
    expect(secretValues(getConfig({ GITHUB_APP_ID: "123456", MCP_AUTH_TOKEN: "short" }))).toEqual([]);
  });

  it("includes the client secret and the session secret, also while accounts are off", () => {
    expect(secretValues(getConfig({ GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET }))).toEqual([CLIENT_SECRET]);
    expect(secretValues(getConfig({ SESSION_SECRET, NODE_ENV: "production" }))).toEqual([SESSION_SECRET]);
    expect(secretValues(getConfig({ GITHUB_APP_CLIENT_ID: CLIENT_ID, SESSION_SECRET: "too short" }))).toEqual([]);
  });

  it("includes the Vercel token alone (sandbox off or not)", () => {
    expect(secretValues(getConfig({ VERCEL_TOKEN }))).toEqual([VERCEL_TOKEN]);
    expect(secretValues(getConfig({ VERCEL_TOKEN, SANDBOX_PROVIDER: "off" }))).toEqual([VERCEL_TOKEN]);
  });

  it("ignores the Upstash token when the memory store is used", () => {
    expect(secretValues(getConfig({ UPSTASH_REDIS_REST_TOKEN: UPSTASH_TOKEN }))).toEqual([]);
  });

  it("leaves out values short enough to be guessed", () => {
    const secret = "w".repeat(MIN_REDACTED_SECRET_LENGTH);
    expect(secretValues(getConfig({ GITHUB_APP_WEBHOOK_SECRET: secret }))).toEqual([secret]);
    expect(secretValues(getConfig({ GITHUB_APP_WEBHOOK_SECRET: secret.slice(1) }))).toEqual([]);
  });

  it("deduplicates values shared by several variables", () => {
    const shared = "shared-secret-value-".padEnd(MIN_DEMO_SIGNING_SECRET_LENGTH, "y");
    const config = getConfig({ ANTHROPIC_API_KEY: shared, OPENAI_API_KEY: shared, DEMO_SIGNING_SECRET: shared });
    expect(secretValues(config)).toEqual([shared]);
    const p5 = getConfig({ GITHUB_APP_WEBHOOK_SECRET: shared, MCP_AUTH_TOKEN: shared, GITHUB_TOKEN: shared });
    expect(secretValues(p5)).toEqual([shared]);
  });
});

describe("accounts", () => {
  const COMPLETE = {
    GITHUB_APP_CLIENT_ID: CLIENT_ID,
    GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET,
    SESSION_SECRET,
    PUBLIC_BASE_URL: "https://review.example.com",
    UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: UPSTASH_TOKEN,
  };
  const NAMES = [
    "GITHUB_APP_CLIENT_ID",
    "GITHUB_APP_CLIENT_SECRET",
    "SESSION_SECRET",
    "PUBLIC_BASE_URL",
    "UPSTASH_REDIS_REST_URL",
  ] as const;
  const CREDENTIALS = NAMES.slice(0, 3);
  /** Every combination of settings, as the list of those that are missing. */
  const COMBINATIONS = Array.from({ length: 2 ** NAMES.length }, (_, bits) =>
    NAMES.filter((_name, index) => (bits & (1 << index)) !== 0),
  );
  const without = (missing: readonly string[], env: Env): Env =>
    Object.fromEntries(Object.entries(env).filter(([name]) => !missing.includes(name)));

  afterEach(() => {
    resetAccountsWarningForTests();
    vi.restoreAllMocks();
  });

  it.each(COMBINATIONS.map((missing) => [missing.join(", ") || "nothing", missing] as const))(
    "in production with %s missing",
    (_title, missing) => {
      const status = accountsStatus(getConfig({ ...without(missing, COMPLETE), NODE_ENV: "production" }));
      const nobodyAsked = CREDENTIALS.every((name) => missing.includes(name));
      if (missing.length === 0) expect(status).toEqual({ enabled: true });
      else expect(status).toEqual({ enabled: false, problems: nobodyAsked ? [] : missing });
    },
  );

  it.each(COMBINATIONS.map((missing) => [missing.join(", ") || "nothing", missing] as const))(
    "in development with %s missing: neither an address nor Upstash is needed",
    (_title, missing) => {
      for (const NODE_ENV of ["development", "test", undefined]) {
        const status = accountsStatus(getConfig({ ...without(missing, COMPLETE), NODE_ENV }));
        const problems = missing.filter((name) => (CREDENTIALS as readonly string[]).includes(name));
        if (problems.length === 0) expect(status).toEqual({ enabled: true });
        else expect(status).toEqual({ enabled: false, problems: problems.length === 3 ? [] : problems });
      }
    },
  );

  it.each([
    ["GITHUB_APP_CLIENT_ID", "Iv1.ab"],
    ["GITHUB_APP_CLIENT_ID", "Iv1 abcdef12345"],
    ["GITHUB_APP_CLIENT_ID", "x".repeat(65)],
    ["GITHUB_APP_CLIENT_SECRET", "x".repeat(19)],
    ["GITHUB_APP_CLIENT_SECRET", "x".repeat(201)],
    ["GITHUB_APP_CLIENT_SECRET", `${"x".repeat(20)} ${"x".repeat(20)}`],
    ["SESSION_SECRET", "x".repeat(MIN_SESSION_SECRET_LENGTH - 1)],
    ["PUBLIC_BASE_URL", "http://review.example.com"],
    ["PUBLIC_BASE_URL", "http://localhost.example.com"],
    ["PUBLIC_BASE_URL", "review.example.com"],
  ])("counts an invalid %s as missing (%j)", (name, value) => {
    const config = getConfig({ ...COMPLETE, [name]: value, NODE_ENV: "production" });
    expect(accountsStatus(config)).toEqual({ enabled: false, problems: [name] });
    expect(accountsCredentials(config)).toBeNull();
  });

  it("notices values that are all invalid, and takes blank ones for unset", () => {
    expect(accountsStatus(getConfig({ SESSION_SECRET: "short" }))).toEqual({
      enabled: false,
      problems: ["GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "SESSION_SECRET"],
    });
    const blank = getConfig({ GITHUB_APP_CLIENT_ID: "", GITHUB_APP_CLIENT_SECRET: "  ", SESSION_SECRET: "\n" });
    expect(blank.accounts).toEqual(ACCOUNTS_DEFAULT);
    expect(accountsStatus(blank)).toEqual({ enabled: false, problems: [] });
  });

  it("trims every value and hands out the three that sign-in works with", () => {
    const config = getConfig({
      GITHUB_APP_CLIENT_ID: ` ${CLIENT_ID} `,
      GITHUB_APP_CLIENT_SECRET: `${CLIENT_SECRET}\n`,
      SESSION_SECRET: ` ${SESSION_SECRET}`,
      GITHUB_APP_SLUG: " codereview-ai ",
    });
    expect(config.accounts).toEqual({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      sessionSecret: SESSION_SECRET,
      appSlug: "codereview-ai",
      requested: true,
    });
    expect(accountsCredentials(config)).toEqual({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      sessionSecret: SESSION_SECRET,
    });
    expect(accountsCredentials({ ...config, production: true })).toBeNull();
  });

  it.each(["Code Review", "-codereview", "codereview/ai", "x".repeat(101)])("drops the slug %j", (slug) => {
    const config = getConfig({ ...COMPLETE, GITHUB_APP_SLUG: slug });
    expect(config.accounts.appSlug).toBeNull();
    expect(accountsStatus(config)).toEqual({ enabled: true });
  });

  it.each([
    ["https://review.example.com", "https://review.example.com"],
    ["https://Review.Example.com:8443/some/path/", "https://review.example.com:8443"],
    ["http://localhost:3000", "http://localhost:3000"],
    ["http://127.0.0.1:3000/", "http://127.0.0.1:3000"],
    ["http://[::1]:3000", "http://[::1]:3000"],
    ["http://review.example.com", null],
    ["http://192.168.0.2:3000", null],
    ["https://user:pass@review.example.com", null],
    [undefined, null],
  ])("signs in at the origin of PUBLIC_BASE_URL=%j -> %j", (value, origin) => {
    expect(accountsOrigin(getConfig({ PUBLIC_BASE_URL: value }))).toBe(origin);
  });

  it("does not depend on the webhook credentials, nor they on it", () => {
    expect(githubAppStatus(getConfig(COMPLETE)).configured).toBe(false);
    const webhookOnly = getConfig({
      GITHUB_APP_ID: "123456",
      GITHUB_APP_PRIVATE_KEY: APP_PRIVATE_KEY,
      GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET,
      NODE_ENV: "production",
    });
    expect(githubAppStatus(webhookOnly)).toEqual({ configured: true });
    expect(accountsStatus(webhookOnly)).toEqual({ enabled: false, problems: [] });
  });

  it("tells the owner once what is missing, by name only", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(accountsEnabled(getConfig({}))).toBe(false);
    expect(accountsEnabled(getConfig(COMPLETE))).toBe(true);
    expect(warn).not.toHaveBeenCalled();

    const half = getConfig({ GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET, SESSION_SECRET: "short", NODE_ENV: "production" });
    expect(accountsEnabled(half)).toBe(false);
    expect(accountsEnabled(half)).toBe(false);
    expect(warn.mock.calls).toEqual([
      [
        "Sign-in is off: missing or invalid GITHUB_APP_CLIENT_ID, SESSION_SECRET, PUBLIC_BASE_URL, UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN",
      ],
    ]);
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
