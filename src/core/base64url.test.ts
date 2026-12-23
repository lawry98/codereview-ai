import { describe, expect, it } from "vitest";

import { base64UrlEncode } from "./base64url";

/** Reference encoding through Node's `Buffer` (test-only; the helper itself must not use it). */
function reference(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

describe("base64UrlEncode", () => {
  it("matches the RFC 4648 test vectors without padding", () => {
    const vectors: Array<[string, string]> = [
      ["", ""],
      ["f", "Zg"],
      ["fo", "Zm8"],
      ["foo", "Zm9v"],
      ["foob", "Zm9vYg"],
      ["fooba", "Zm9vYmE"],
      ["foobar", "Zm9vYmFy"],
    ];
    for (const [input, expected] of vectors) {
      expect(base64UrlEncode(new TextEncoder().encode(input))).toBe(expected);
    }
  });

  it("uses the URL-safe alphabet for bytes that map to + and /", () => {
    expect(base64UrlEncode(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe("-_-_");
  });

  it("agrees with Buffer for every length up to 64 and the id sizes in use", () => {
    for (let length = 0; length <= 64; length += 1) {
      const bytes = crypto.getRandomValues(new Uint8Array(length));
      expect(base64UrlEncode(bytes)).toBe(reference(bytes));
    }
    expect(base64UrlEncode(new Uint8Array(16))).toHaveLength(22);
    expect(base64UrlEncode(new Uint8Array(32))).toHaveLength(43);
  });
});
