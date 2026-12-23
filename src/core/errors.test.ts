import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ConfigError,
  CoreError,
  formatIssues,
  InputError,
  OutputValidationError,
  ProviderError,
  SourceError,
  toErrorInfo,
  type ProviderErrorKind,
  type SourceErrorKind,
} from "./errors";

describe("error classes", () => {
  it("share the CoreError base with a stable code", () => {
    const errors: Array<[CoreError, string, string]> = [
      [new ConfigError("bad config"), "config_error", "ConfigError"],
      [new InputError("bad input", { issues: ["code: Code cannot be empty"] }), "input_error", "InputError"],
      [new OutputValidationError("bad output", { attempts: 2 }), "output_validation_error", "OutputValidationError"],
      [new ProviderError("auth"), "provider_auth", "ProviderError"],
      [new SourceError("not_found"), "source_not_found", "SourceError"],
    ];
    for (const [error, code, name] of errors) {
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(CoreError);
      expect(error.code).toBe(code);
      expect(error.name).toBe(name);
      expect(error.retryable).toBe(false);
    }
    expect(new InputError("x", { issues: ["a"] }).issues).toEqual(["a"]);
    expect(new OutputValidationError("x", { issues: ["b"], attempts: 2 })).toMatchObject({
      issues: ["b"],
      attempts: 2,
    });
  });

  it.each<[ProviderErrorKind, boolean]>([
    ["auth", false],
    ["rate_limit", true],
    ["overloaded", true],
    ["refusal", false],
    ["unknown", false],
  ])("ProviderError(%s) is retryable=%s by default with a default message", (kind, retryable) => {
    const error = new ProviderError(kind);
    expect(error.kind).toBe(kind);
    expect(error.code).toBe(`provider_${kind}`);
    expect(error.retryable).toBe(retryable);
    expect(error.message.length).toBeGreaterThan(0);
  });

  it("ProviderError keeps status, cause and explicit retryable", () => {
    const cause = new Error("socket hang up");
    const error = new ProviderError("unknown", "Network failure", { status: 502, cause, retryable: true });
    expect(error).toMatchObject({ status: 502, retryable: true, message: "Network failure" });
    expect(error.cause).toBe(cause);
    expect(new ProviderError("auth").status).toBeUndefined();
  });
});

describe("SourceError", () => {
  it.each<[SourceErrorKind, boolean]>([
    ["not_found", false],
    ["rate_limit", true],
    ["auth", false],
    ["too_large", false],
    ["binary", false],
    ["invalid_path", false],
    ["unavailable", true],
  ])("SourceError(%s) is retryable=%s by default with a safe default message", (kind, retryable) => {
    const error = new SourceError(kind);
    expect(error).toBeInstanceOf(CoreError);
    expect(error.kind).toBe(kind);
    expect(error.code).toBe(`source_${kind}`);
    expect(error.retryable).toBe(retryable);
    expect(error.status).toBeUndefined();
    expect(error.message.length).toBeGreaterThan(0);
    expect(error.message).not.toMatch(/https?:\/\//);
  });

  it("default messages point at GITHUB_TOKEN for rate limits and private repos", () => {
    expect(new SourceError("rate_limit").message).toMatch(/GITHUB_TOKEN/);
    expect(new SourceError("not_found").message).toMatch(/[Pp]rivate repositor.*GITHUB_TOKEN/);
  });

  it("keeps status, cause, a custom message and an explicit retryable", () => {
    const cause = new Error("upstream said: Bad credentials ghp_secret");
    const error = new SourceError("auth", "GitHub rejected the token.", { status: 401, cause, retryable: true });
    expect(error).toMatchObject({ kind: "auth", status: 401, retryable: true, message: "GitHub rejected the token." });
    expect(error.cause).toBe(cause);
    expect(new SourceError("unavailable", undefined, { retryable: false }).retryable).toBe(false);
  });
});

describe("formatIssues", () => {
  it("formats Zod issues as path: message lines", () => {
    const schema = z.object({ a: z.object({ b: z.number() }), list: z.array(z.string()) });
    const result = schema.safeParse({ a: { b: "x" }, list: [1] });
    expect(formatIssues(result.error!.issues)).toEqual([
      "a.b: Invalid input: expected number, received string",
      "list.0: Invalid input: expected string, received number",
    ]);
    expect(formatIssues([{ path: [], message: "Expected object" }])).toEqual(["(root): Expected object"]);
  });
});

describe("toErrorInfo", () => {
  it("passes CoreError details through", () => {
    expect(toErrorInfo(new ProviderError("rate_limit", "Slow down"))).toEqual({
      code: "provider_rate_limit",
      message: "Slow down",
      retryable: true,
    });
  });

  it("passes SourceError details through without its cause", () => {
    const error = new SourceError("rate_limit", undefined, {
      status: 403,
      cause: new Error("API rate limit exceeded for token ghp_secret-value"),
    });
    const info = toErrorInfo(error);
    expect(info).toEqual({ code: "source_rate_limit", message: error.message, retryable: true });
    expect(JSON.stringify(info)).not.toContain("ghp_secret-value");
  });

  it("passes budget_exceeded through, not retryable by default", () => {
    const error = new CoreError("budget_exceeded", "Eval budget reached.");
    expect(error.retryable).toBe(false);
    expect(toErrorInfo(error)).toEqual({ code: "budget_exceeded", message: "Eval budget reached.", retryable: false });
  });

  it("hides details of unexpected errors", () => {
    const info = toErrorInfo(new Error("connect ECONNREFUSED 10.0.0.1 with key sk-secret"));
    expect(info).toEqual({ code: "internal_error", message: "An unexpected error occurred.", retryable: false });
    expect(toErrorInfo("boom").code).toBe("internal_error");
  });
});
