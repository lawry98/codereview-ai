import { describe, expect, it } from "vitest";

import { getConfig, secretValues } from "../config";
import { redactPatch } from "./redact-patch";
import { createRedactor, REDACTED, redactText, TRUNCATION_MARKER } from "./redact";

// Credential-shaped strings are assembled at runtime so the repository never contains a literal key.
const VALUES = {
  ANTHROPIC_API_KEY: "sk-" + "ant-" + "api03-" + "Qw7Er9Ty3Ui5Op1As".repeat(3),
  OPENAI_API_KEY: "sk-" + "proj-" + "Zx2Cv4Bn6Mm8".repeat(3),
  GITHUB_TOKEN: "gh" + "p_" + "a1B2c3D4e5".repeat(4),
  DEMO_SIGNING_SECRET: "correct-horse-battery-staple-42-times",
  MCP_AUTH_TOKEN: "mcp-token-for-the-hosted-endpoint-0001",
};
const SECRETS = secretValues(getConfig(VALUES));

/** `text` with another last character of the same kind. */
const wrongGuess = (text: string) => text.slice(0, -1) + (text.endsWith("a") ? "b" : "a");

describe("server secrets are matched whole only", () => {
  it("covers every configured secret here", () => {
    expect([...SECRETS].sort()).toEqual(Object.values(VALUES).sort());
  });

  it.each(Object.entries(VALUES))("never tells whether a text holds the start of %s", (_name, secret) => {
    const redact = createRedactor(SECRETS);
    for (let length = 8; length < secret.length; length += 1) {
      const start = secret.slice(0, length);
      for (const [before, after] of [
        ["", ""],
        ["x", ""],
        ["", TRUNCATION_MARKER],
        ["x", TRUNCATION_MARKER],
        ["see ", " in the log"],
      ]) {
        const right = redact(before + start + after);
        const wrong = redact(before + wrongGuess(start) + after);
        // The same kind of answer: both as they were, or both replaced because of their shape.
        expect(right.includes(REDACTED), `${length} after "${before}"`).toBe(wrong.includes(REDACTED));
        if (!right.includes(REDACTED)) expect(right).toBe(before + start + after);
      }
    }
    expect(redact(`x${secret}`)).toBe(`x${REDACTED}`);
  });

});

describe("cutSecrets", () => {
  const OWN_KEY = ["visitor", "key", "Qw7Er9Ty3Ui5Op1As"].join("_");

  it("also redacts the start of a value at a cut, for that value only", () => {
    const text = `${OWN_KEY.slice(0, 12)}${TRUNCATION_MARKER} ${VALUES.DEMO_SIGNING_SECRET.slice(0, 12)}`;
    expect(redactText(text, [...SECRETS, OWN_KEY], { cutSecrets: [OWN_KEY] })).toBe(
      `${REDACTED}${TRUNCATION_MARKER} ${VALUES.DEMO_SIGNING_SECRET.slice(0, 12)}`,
    );
    expect(redactText(text, [...SECRETS, OWN_KEY])).toBe(text);
  });

  it("redacts the whole value without its being named twice", () => {
    expect(redactText(`a ${OWN_KEY} b`, [], { cutSecrets: [OWN_KEY] })).toBe(`a ${REDACTED} b`);
    expect(redactText("a pw-12345 b", [], { cutSecrets: ["pw-12345", null, undefined, "short"] })).toBe(`a ${REDACTED} b`);
  });
});

describe("text made to be slow", () => {
  const LINE = 20_000;
  const LINES = 13; // about 256 KiB
  const line = (part: string, end: string) => part.repeat(Math.floor(LINE / part.length)) + end;

  it.each([
    ["one character", ["+", "=", " ", "\\", '"', "-", "A"]],
    [
      "parts of what is looked for",
      ["bearer ", "Bearer\t\t", "sk-", "gh" + "p_", "-----BEGIN ", "-----END A B ", "A: ", "\\n", "/+", "a!", "'A+ "],
    ],
    ["starts of keys without an end", ["-----BEGIN PRIVATE KEY-----!", "-----BEGIN PRIVATE KEY-----AAAA", "-----END PRIVATE KEY-----"]],
  ])("%s", (_name, parts) => {
    const patches = parts.flatMap((part) =>
      ["", "!"].map((end) => ["@@ -0,0 +1,13 @@", ...Array.from({ length: LINES }, () => `+${line(part, end)}`)].join("\n")),
    );
    const started = performance.now();
    for (const patch of patches) {
      redactPatch(patch, SECRETS);
      redactText(patch, SECRETS, { cutSecrets: [VALUES.OPENAI_API_KEY] });
    }
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
