import { inspect } from "node:util";

import { describe, expect, it } from "vitest";

import { deriveAccountKeys, keyedHash, openSealed, randomId, sameText, seal, sha256Hex } from "./crypto";
import { RECORD_ID_PATTERN, SESSION_HASH_PATTERN } from "./keys";

const SECRET = "crypto-test-session-secret-".padEnd(48, "x");
const keys = deriveAccountKeys(SECRET);

describe("deriveAccountKeys", () => {
  it("gives the same keys for the same secret, others for another one, and four different ones", () => {
    const bytes = (secret: string) => Object.values(deriveAccountKeys(secret)).map((key) => key.export().toString("hex"));
    expect(bytes(SECRET)).toEqual(bytes(SECRET));
    expect(new Set([...bytes(SECRET), ...bytes(`${SECRET}.`)]).size).toBe(8);
    expect(bytes(SECRET).every((key) => key.length === 64)).toBe(true);
  });

  it("shows nothing of a key when it is printed or serialised", () => {
    const shown = inspect(keys, { depth: 9, showHidden: true }) + JSON.stringify(keys) + String(keys.tokenSeal);
    for (const key of Object.values(keys)) {
      expect(shown).not.toContain(key.export().toString("hex"));
      expect(shown).not.toContain(key.export().toString("base64"));
    }
  });
});

describe("seal and openSealed", () => {
  it("opens with the same key and context", () => {
    for (const text of ["", "token", "ü €\n\0", "x".repeat(9_000)]) {
      // An empty text has no data part, which is refused like every other text that is cut short.
      expect(openSealed(keys.tokenSeal, seal(keys.tokenSeal, text, "a"), "a")).toBe(text === "" ? null : text);
    }
  });

  it("never gives the same text twice and does not contain the plain one", () => {
    const sealed = Array.from({ length: 50 }, () => seal(keys.tokenSeal, "plain-text", "a"));
    expect(new Set(sealed).size).toBe(50);
    expect(new Set(sealed.map((text) => text.split(".")[1])).size).toBe(50);
    expect(sealed.join()).not.toContain("plain-text");
    expect(sealed.join()).not.toContain(Buffer.from("plain-text").toString("base64url"));
  });

  it("does not open with another key or for another place", () => {
    const sealed = seal(keys.tokenSeal, "token", "token:one");
    expect(openSealed(keys.tokenSeal, sealed, "token:two")).toBeNull();
    expect(openSealed(keys.tokenSeal, sealed, "")).toBeNull();
    expect(openSealed(keys.flowSeal, sealed, "token:one")).toBeNull();
    expect(openSealed(deriveAccountKeys(`${SECRET}.`).tokenSeal, sealed, "token:one")).toBeNull();
  });

  it("does not open when any character was changed, or anything was cut off or added", () => {
    const sealed = seal(keys.tokenSeal, "a token of some length", "a");
    const [version, iv, tag, data] = sealed.split(".");
    for (let i = 0; i < sealed.length; i += 1) {
      // The last character of a part can hold bits that do not count; only a real change must be noticed.
      if (sealed[i + 1] === "." || i === sealed.length - 1) continue;
      const changed = sealed.slice(0, i) + (sealed[i] === "A" ? "B" : "A") + sealed.slice(i + 1);
      expect(openSealed(keys.tokenSeal, changed, "a"), `character ${i}`).toBeNull();
    }
    for (const wrong of [
      sealed.slice(0, -4),
      `${sealed}AAAA`,
      `${sealed}=`,
      `v2.${iv}.${tag}.${data}`,
      `${version}.${iv}.${tag}`,
      // A shorter tag would be easier to guess.
      `${version}.${iv}.${tag.slice(0, 6)}.${data}`,
      `${version}.${iv}.${tag}.`,
      "",
      null,
      undefined,
      12,
      { sealed },
    ]) {
      expect(openSealed(keys.tokenSeal, wrong, "a")).toBeNull();
    }
  });
});

describe("ids and hashes", () => {
  it("fit the patterns of the store keys", () => {
    expect(randomId()).toMatch(RECORD_ID_PATTERN);
    expect(randomId(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sha256Hex("a")).toMatch(SESSION_HASH_PATTERN);
    expect(keyedHash(keys.ipHash, "203.0.113.7")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Set(Array.from({ length: 200 }, () => randomId())).size).toBe(200);
  });

  it("compares texts of any length", () => {
    expect(sameText("abc", "abc")).toBe(true);
    expect(sameText("abc", "abd")).toBe(false);
    expect(sameText("abc", "abcd")).toBe(false);
    expect(sameText("", "")).toBe(true);
  });
});
