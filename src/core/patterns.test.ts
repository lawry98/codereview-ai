import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { COMMIT_ID_PATTERN, UNSAFE_IN_LINE, UNSAFE_IN_TEXT } from "./patterns";

it.each(["./patterns.ts", "./runs/share-id.ts", "./review/category-labels.ts"])(
  "%s needs nothing at runtime, so any client component can import it",
  (file) => {
    const text = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
    expect((text.match(/^import .*$/gm) ?? []).filter((line) => !line.startsWith("import type "))).toEqual([]);
  },
);

describe("COMMIT_ID_PATTERN", () => {
  it.each(["a".repeat(40), "0123456789abcdef".repeat(4)])("takes %s", (id) => {
    expect(COMMIT_ID_PATTERN.test(id)).toBe(true);
  });
  it.each(["", "main", "a".repeat(39), "a".repeat(41), "A".repeat(40), "g".repeat(40), `${"a".repeat(40)}\n`])(
    "refuses %j",
    (id) => {
      expect(COMMIT_ID_PATTERN.test(id)).toBe(false);
    },
  );
});

describe("unsafe characters", () => {
  const codes = Array.from({ length: 0x3000 }, (_, code) => String.fromCharCode(code));
  const removedBy = (pattern: RegExp) => codes.filter((char) => char.replace(pattern, "") === "");

  it("are the control characters and what can reorder a line, and nothing else", () => {
    const isControl = (char: string) => /\p{Cc}/u.test(char);
    const reorders = ["\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"];
    expect(removedBy(UNSAFE_IN_LINE)).toEqual([...codes.filter(isControl), ...reorders]);
  });

  it("leave tab and line feed in text of several lines", () => {
    const inLine = removedBy(UNSAFE_IN_LINE);
    expect(removedBy(UNSAFE_IN_TEXT)).toEqual(inLine.filter((char) => char !== "\t" && char !== "\n"));
  });
});
