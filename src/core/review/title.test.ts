import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { findingHeadline, MAX_FINDING_TITLE_CHARS, normaliseTitle } from "./title";

describe("normaliseTitle", () => {
  it.each([
    ["a plain title", "Token signature is never checked", "Token signature is never checked"],
    ["line breaks, tabs and runs of spaces", "  Token\n\tsignature \r\n is   never checked ", "Token signature is never checked"],
    ["control characters", "Token\u0000\u001b[31m signature\u0085", "Token [31m signature"],
    ["bidirectional controls", "Token \u202egnp.exe\u202c \u2066x\u2069", "Token gnp.exe x"],
    ["a final period", "The key is logged.", "The key is logged"],
    ["an ellipsis", "The key is logged...", "The key is logged..."],
    ["a heading", "## SQL injection", "SQL injection"],
    ["a bullet", "- SQL injection", "SQL injection"],
    ["a bullet with bold text", "* **SQL injection.**", "SQL injection"],
    ["bold text with a period behind it", "**SQL injection**.", "SQL injection"],
    ["quotes", '"SQL injection"', "SQL injection"],
    ["quotes and bold text, either way round", '"**SQL injection**"', "SQL injection"],
    ["bold text and quotes, either way round", '**"SQL injection"**', "SQL injection"],
    ["quotes that do not go together", '"a" is compared with "b"', '"a" is compared with "b"'],
    ["bold text that does not go together", "**a** differs from **b**", "**a** differs from **b**"],
    ["marks that mean something in code", "--force skips the check", "--force skips the check"],
    ["a sign", "-1 is returned for a missing user", "-1 is returned for a missing user"],
    ["an argument list", "*args is unpacked twice", "*args is unpacked twice"],
    ["other scripts", "\u7f72\u540d\u304c\u691c\u8a3c\u3055\u308c\u306a\u3044", "\u7f72\u540d\u304c\u691c\u8a3c\u3055\u308c\u306a\u3044"],
    ["markup, which stays text", "<b>x</b> [a](javascript:1)", "<b>x</b> [a](javascript:1)"],
  ])("cleans up %s", (_name, raw, title) => {
    expect(normaliseTitle(raw)).toBe(title);
    expect(normaliseTitle(title)).toBe(title);
  });

  it.each([undefined, null, 42, {}, ["x"], "", "   ", "\n", "**", "##", "- ", '""', "****", ".", "\u200b", "\u202e"])(
    "finds nothing usable in %j",
    (raw) => {
      expect(normaliseTitle(raw)).toBeUndefined();
    },
  );

  it("cuts a long title at a space, within the limit", () => {
    const exact = "x".repeat(MAX_FINDING_TITLE_CHARS);
    expect(normaliseTitle(exact)).toBe(exact);
    expect(normaliseTitle(`${exact}.`)).toBe(exact);

    const long = "The token is read with decode which never checks the signature so that any user can sign in as admin";
    const cut = normaliseTitle(long);
    expect(cut).toBe("The token is read with decode which never checks the signature so that any user\u2026");
    expect(cut).toHaveLength(MAX_FINDING_TITLE_CHARS);
    expect(normaliseTitle(cut)).toBe(cut);
  });

  it("cuts inside a word when the last space is far away", () => {
    expect(normaliseTitle("x".repeat(200))).toBe(`${"x".repeat(79)}\u2026`);
    expect(normaliseTitle(`In ${"deep/".repeat(40)}`)).toBe(`In ${"deep/".repeat(40).slice(0, 76)}\u2026`);
  });

  it("never cuts between the halves of a surrogate pair", () => {
    for (const lead of ["", "x"]) {
      const title = normaliseTitle(lead + "\u{1f600}a".repeat(60)) ?? "";
      expect(title.length).toBeLessThanOrEqual(MAX_FINDING_TITLE_CHARS);
      expect(title.isWellFormed()).toBe(true);
    }
    expect(normaliseTitle("a" + "\u{1f511}".repeat(60))?.isWellFormed()).toBe(true);
  });

  it("stays fast on text made to be slow", () => {
    const started = performance.now();
    for (const part of ["# ", "#", "* ", "**", '"', ".", " .", " ", "\u0000", "-"]) {
      normaliseTitle(part.repeat(100_000));
      normaliseTitle(`${part.repeat(100_000)}x`);
    }
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("findingHeadline", () => {
  it("is the title, or the issue without one", () => {
    expect(findingHeadline({ title: "Short", issue: "Long" })).toBe("Short");
    expect(findingHeadline({ issue: "Long" })).toBe("Long");
  });
});

it("needs nothing at runtime but constants, so any client component can import it", () => {
  const text = readFileSync(fileURLToPath(new URL("./title.ts", import.meta.url)), "utf8");
  const imports = text.match(/^import .*$/gm) ?? [];
  // `patterns.test.ts` sees to it that this one needs nothing itself.
  expect(imports.filter((line) => !line.startsWith("import type "))).toEqual(['import { UNSAFE_IN_LINE } from "../patterns";']);
});
