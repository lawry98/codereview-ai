import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ConfigError,
  CoreError,
  formatIssues,
  InputError,
  OutputValidationError,
  ProviderError,
  toErrorInfo,
  type ProviderErrorKind,
} from "./errors";

describe("error classes", () => {
  it("share the CoreError base with a stable code", () => {
    const errors: Array<[CoreError, string, string]> = [
      [new ConfigError("bad config"), "config_error", "ConfigError"],
      [new InputError("bad input", { issues: ["code: Code cannot be empty"] }), "input_error", "InputError"],
      [new OutputValidationError("bad output", { attempts: 2 }), "output_validation_error", "OutputValidationError"],
      [new ProviderError("auth"), "provider_auth", "ProviderError"],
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

  it("hides details of unexpected errors", () => {
    const info = toErrorInfo(new Error("connect ECONNREFUSED 10.0.0.1 with key sk-secret"));
    expect(info).toEqual({ code: "internal_error", message: "An unexpected error occurred.", retryable: false });
    expect(toErrorInfo("boom").code).toBe("internal_error");
  });
});
