import { describe, expect, it, vi } from "vitest";

import {
  BYOK_INVALID_MESSAGE,
  BYOK_KEY_MAX_LENGTH,
  BYOK_KEY_MIN_LENGTH,
  BYOK_PROVIDERS,
  ByokSchema,
  parseByok,
} from "./byok";
import { InputError } from "./errors";

// Key-shaped strings are assembled at runtime so the repo never contains a literal credential pattern.
const ANTHROPIC_KEY = "sk-" + "ant-" + "x".repeat(30);
const OPENAI_KEY = "sk-" + "proj-" + "Y".repeat(40);

/** Runs parseByok expecting an InputError and returns it. */
function byokError(value: unknown): InputError {
  try {
    parseByok(value);
  } catch (error) {
    expect(error).toBeInstanceOf(InputError);
    return error as InputError;
  }
  throw new Error("parseByok did not throw");
}

/** Every observable surface of an error: message, issues, cause, stack, JSON and string forms. */
function errorText(error: InputError): string {
  return [
    error.message,
    ...error.issues,
    String(error),
    error.stack ?? "",
    JSON.stringify(error),
    JSON.stringify(error.issues),
    error.cause === undefined ? "" : JSON.stringify(error.cause),
  ].join("\n");
}

describe("BYOK_PROVIDERS", () => {
  it("lists the providers a visitor can bring a key for", () => {
    expect(BYOK_PROVIDERS).toEqual(["anthropic", "openai"]);
  });
});

describe("parseByok", () => {
  it.each([undefined, null])("returns null for %s (no key)", (value) => {
    expect(parseByok(value)).toBeNull();
  });

  it.each([
    ["anthropic key", { provider: "anthropic", apiKey: ANTHROPIC_KEY }, ANTHROPIC_KEY],
    ["openai key", { provider: "openai", apiKey: OPENAI_KEY }, OPENAI_KEY],
    ["minimum length", { provider: "openai", apiKey: "k".repeat(BYOK_KEY_MIN_LENGTH) }, "k".repeat(BYOK_KEY_MIN_LENGTH)],
    ["maximum length", { provider: "openai", apiKey: "k".repeat(BYOK_KEY_MAX_LENGTH) }, "k".repeat(BYOK_KEY_MAX_LENGTH)],
    ["surrounding whitespace trimmed", { provider: "anthropic", apiKey: `  ${ANTHROPIC_KEY}\n` }, ANTHROPIC_KEY],
    ["printable punctuation", { provider: "openai", apiKey: "a!#$%&'()*+,-./:;<=>?@[]^_`{|}~" }, "a!#$%&'()*+,-./:;<=>?@[]^_`{|}~"],
  ])("accepts %s", (_name, value, apiKey) => {
    expect(parseByok(value)).toEqual({ provider: value.provider, apiKey });
  });

  it("drops unknown fields", () => {
    expect(parseByok({ provider: "anthropic", apiKey: ANTHROPIC_KEY, extra: "x" })).toEqual({
      provider: "anthropic",
      apiKey: ANTHROPIC_KEY,
    });
  });

  const secretish = "sk-" + "ant-" + "SECRETVALUE".repeat(3);
  it.each([
    ["mock provider", { provider: "mock", apiKey: secretish }],
    ["unknown provider", { provider: secretish, apiKey: secretish }],
    ["missing provider", { apiKey: secretish }],
    ["missing key", { provider: "anthropic" }],
    ["non-string key", { provider: "anthropic", apiKey: 12345678901234567890 }],
    ["too short", { provider: "anthropic", apiKey: secretish.slice(0, BYOK_KEY_MIN_LENGTH - 1) }],
    ["too short after trim", { provider: "anthropic", apiKey: `   ${secretish.slice(0, 10)}          ` }],
    ["too long", { provider: "openai", apiKey: secretish + "x".repeat(BYOK_KEY_MAX_LENGTH) }],
    ["inner space", { provider: "openai", apiKey: `${secretish} ${secretish}` }],
    ["inner tab", { provider: "openai", apiKey: `${secretish}\t${secretish}` }],
    ["newline", { provider: "openai", apiKey: `${secretish}\n${secretish}` }],
    ["non-ASCII", { provider: "openai", apiKey: `${secretish}é` }],
    ["control character", { provider: "openai", apiKey: `${secretish}\u0000` }],
    ["bare string", secretish],
    ["array", [secretish]],
    ["number", 42],
  ])("rejects %s with a fixed message that never contains the value", (_name, value) => {
    const error = byokError(value);
    expect(error.message).toBe(BYOK_INVALID_MESSAGE);
    expect(error.code).toBe("input_error");
    expect(error.issues.length).toBeGreaterThan(0);
    expect(error.cause).toBeUndefined();

    const text = errorText(error);
    expect(text).not.toContain(secretish);
    expect(text).not.toContain("SECRETVALUE");
    expect(text).not.toContain("12345678901234567890");
  });

  it("names the field in issues without echoing the key", () => {
    const key = "sk-" + "ant-" + "Z".repeat(25);
    const error = byokError({ provider: "anthropic", apiKey: `${key} ${key}` });
    expect(error.issues).toEqual(["apiKey: API key must be printable ASCII without spaces"]);
    expect(errorText(error)).not.toContain(key);
  });

  it("never echoes the value through the schema's own issues", () => {
    const key = "sk-" + "ant-" + "Q".repeat(600);
    const result = ByokSchema.safeParse({ provider: key, apiKey: key });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain("QQQQ");
  });

  it("never logs, valid or invalid", () => {
    const methods = ["log", "info", "warn", "error", "debug", "trace"] as const;
    const spies = methods.map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    try {
      parseByok({ provider: "anthropic", apiKey: ANTHROPIC_KEY });
      expect(() => parseByok({ provider: "anthropic", apiKey: `${ANTHROPIC_KEY} x` })).toThrow(InputError);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
