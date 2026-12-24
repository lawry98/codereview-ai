import { describe, expect, it } from "vitest";

import { FINDING_CATEGORIES, type FindingCategory } from "../review/schema";
import {
  categoriesCompatible,
  COMPATIBLE_CATEGORY_PAIRS,
  expandRange,
  LINE_TOLERANCE,
  MATCHING_RULE_VERSION,
  rangesOverlap,
} from "./rules";

describe("matching rule constants", () => {
  it("are version 1 with a tolerance of three lines and four compatible pairs", () => {
    expect(MATCHING_RULE_VERSION).toBe(1);
    expect(LINE_TOLERANCE).toBe(3);
    expect(COMPATIBLE_CATEGORY_PAIRS).toEqual([
      ["bug", "security"],
      ["bug", "performance"],
      ["bug", "best_practice"],
      ["best_practice", "refactoring"],
    ]);
  });
});

describe("categoriesCompatible", () => {
  // Rows: finding category; columns: bug category, both in FINDING_CATEGORIES order
  // (bug, security, performance, best_practice, refactoring).
  const TABLE: Record<FindingCategory, readonly boolean[]> = {
    bug: [true, true, true, true, false],
    security: [true, true, false, false, false],
    performance: [true, false, true, false, false],
    best_practice: [true, false, false, true, true],
    refactoring: [false, false, false, true, true],
  };

  it("matches the full 5x5 table", () => {
    expect(FINDING_CATEGORIES).toEqual(["bug", "security", "performance", "best_practice", "refactoring"]);
    for (const a of FINDING_CATEGORIES) {
      FINDING_CATEGORIES.forEach((b, column) => {
        expect(categoriesCompatible(a, b), `${a} ~ ${b}`).toBe(TABLE[a][column]);
      });
    }
  });

  it("is reflexive and symmetric", () => {
    for (const a of FINDING_CATEGORIES) {
      expect(categoriesCompatible(a, a), a).toBe(true);
      for (const b of FINDING_CATEGORIES) {
        expect(categoriesCompatible(a, b), `${a} ~ ${b}`).toBe(categoriesCompatible(b, a));
      }
    }
  });

  it("allows only the listed pairs between distinct categories", () => {
    const distinctCompatible = FINDING_CATEGORIES.flatMap((a) =>
      FINDING_CATEGORIES.filter((b) => a < b && categoriesCompatible(a, b)).map((b) => [a, b].join("~")),
    ).sort();
    const listed = COMPATIBLE_CATEGORY_PAIRS.map(([a, b]) => [a, b].sort().join("~")).sort();
    expect(distinctCompatible).toEqual(listed);
  });
});

describe("expandRange", () => {
  it("widens both sides by the given number of lines", () => {
    expect(expandRange({ startLine: 10, endLine: 12 }, LINE_TOLERANCE)).toEqual({ startLine: 7, endLine: 15 });
    expect(expandRange({ startLine: 10, endLine: 12 }, 0)).toEqual({ startLine: 10, endLine: 12 });
  });

  it("floors the start at line 1", () => {
    expect(expandRange({ startLine: 4, endLine: 4 }, 3)).toEqual({ startLine: 1, endLine: 7 });
    expect(expandRange({ startLine: 2, endLine: 5 }, 3)).toEqual({ startLine: 1, endLine: 8 });
    expect(expandRange({ startLine: 1, endLine: 1 }, 6)).toEqual({ startLine: 1, endLine: 7 });
  });

  it("does not mutate its input", () => {
    const range = { startLine: 5, endLine: 6 };
    expandRange(range, 3);
    expect(range).toEqual({ startLine: 5, endLine: 6 });
  });
});

describe("rangesOverlap", () => {
  it("is inclusive: ranges sharing a line overlap, in either order", () => {
    expect(rangesOverlap({ startLine: 1, endLine: 3 }, { startLine: 3, endLine: 5 })).toBe(true);
    expect(rangesOverlap({ startLine: 3, endLine: 5 }, { startLine: 1, endLine: 3 })).toBe(true);
    expect(rangesOverlap({ startLine: 4, endLine: 4 }, { startLine: 4, endLine: 4 })).toBe(true);
    expect(rangesOverlap({ startLine: 1, endLine: 10 }, { startLine: 4, endLine: 5 })).toBe(true);
    expect(rangesOverlap({ startLine: 4, endLine: 5 }, { startLine: 1, endLine: 10 })).toBe(true);
  });

  it("does not overlap across a gap of one or more lines", () => {
    // Adjacent ranges share no line.
    expect(rangesOverlap({ startLine: 1, endLine: 3 }, { startLine: 4, endLine: 6 })).toBe(false);
    expect(rangesOverlap({ startLine: 4, endLine: 6 }, { startLine: 1, endLine: 3 })).toBe(false);
    // Line 4 lies between them.
    expect(rangesOverlap({ startLine: 1, endLine: 3 }, { startLine: 5, endLine: 7 })).toBe(false);
    expect(rangesOverlap({ startLine: 5, endLine: 7 }, { startLine: 1, endLine: 3 })).toBe(false);
  });

  it("combines with expandRange into the tolerance rule", () => {
    const bug = { startLine: 20, endLine: 22 };
    const zone = expandRange(bug, LINE_TOLERANCE);
    expect(rangesOverlap({ startLine: 17, endLine: 17 }, zone)).toBe(true);
    expect(rangesOverlap({ startLine: 25, endLine: 25 }, zone)).toBe(true);
    expect(rangesOverlap({ startLine: 16, endLine: 16 }, zone)).toBe(false);
    expect(rangesOverlap({ startLine: 26, endLine: 26 }, zone)).toBe(false);
  });
});
