import { describe, expect, it } from "vitest";

import type { FindingWithId } from "../review/schema";
import { compareFindingIds, MERGE_LINE_TOLERANCE, mergeDuplicateReason, mergeFindings } from "./merge";

function finding(id: string, overrides: Partial<FindingWithId> = {}): FindingWithId {
  return {
    id,
    category: "bug",
    severity: "warning",
    file: "src/a.ts",
    line: 10,
    endLine: null,
    issue: `Issue ${id}`,
    suggestion: "Fix it",
    fixedCode: null,
    ...overrides,
  };
}

const ids = (findings: readonly { id: string }[]) => findings.map((item) => item.id);
const keptIds = (...input: FindingWithId[]) => ids(mergeFindings(input).kept);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

describe("mergeFindings", () => {
  it("uses a tolerance of one line", () => {
    expect(MERGE_LINE_TOLERANCE).toBe(1);
  });

  it("is the identity (as copies) when nothing duplicates", () => {
    const input = [
      finding("f1"),
      finding("f2", { file: "src/b.ts" }),
      finding("f3", { line: 20 }),
      finding("f4", { category: "refactoring", severity: "info" }),
    ];
    const result = mergeFindings(input);
    expect(result).toEqual({ kept: input, duplicates: [] });
    result.kept.forEach((item, index) => expect(item).not.toBe(input[index]));
    expect(mergeFindings([])).toEqual({ kept: [], duplicates: [] });
  });

  it("keeps the more severe finding, then the lower id, and names it in the reason", () => {
    const result = mergeFindings([
      finding("f1", { severity: "info" }),
      finding("f2", { severity: "critical", category: "security", line: 11 }),
      finding("f3", { severity: "warning" }),
      finding("f4", { severity: "critical", line: 12 }),
    ]);
    expect(ids(result.kept)).toEqual(["f2"]);
    expect(result.duplicates).toEqual([
      {
        findingId: "f1",
        duplicateOf: "f2",
        reason: "Duplicate of f2 (same file, overlapping lines, compatible category).",
      },
      { findingId: "f3", duplicateOf: "f2", reason: mergeDuplicateReason("f2") },
      { findingId: "f4", duplicateOf: "f2", reason: mergeDuplicateReason("f2") },
    ]);

    // Same severity: the lower id wins, compared by number (f9 before f10).
    const tie = mergeFindings([finding("f10"), finding("f9", { line: 11 })]);
    expect(ids(tie.kept)).toEqual(["f9"]);
    expect(tie.duplicates).toEqual([{ findingId: "f10", duplicateOf: "f9", reason: mergeDuplicateReason("f9") }]);
  });

  it("merges the same way whatever the titles are, and a kept finding keeps its own", () => {
    const input = [
      finding("f1", { severity: "info" }),
      finding("f2", { severity: "critical", category: "security", line: 11 }),
      finding("f3", { line: 30 }),
      finding("f4", { line: 30 }),
      finding("f5", { file: "src/b.ts" }),
    ];
    const without = mergeFindings(input);
    // f1 and f5 have the same title and are different problems; f3 and f4 differ in it and are the same one.
    const titles: Record<string, string> = { f1: "Same words", f2: "Injection", f4: "Other words", f5: "Same words" };
    const titled = mergeFindings(input.map((item) => (titles[item.id] ? { ...item, title: titles[item.id] } : item)));

    expect(titled.duplicates).toEqual(without.duplicates);
    expect(ids(titled.kept)).toEqual(ids(without.kept));
    expect(titled.kept.map((item) => item.title)).toEqual(["Injection", undefined, "Same words"]);
    expect(titled.kept[1]).not.toHaveProperty("title");
  });

  it("merges ranges one line apart but not two lines apart", () => {
    const cases: [Partial<FindingWithId>, Partial<FindingWithId>, boolean][] = [
      [{ line: 10 }, { line: 10 }, true],
      [{ line: 10 }, { line: 11 }, true],
      [{ line: 11 }, { line: 10 }, true],
      [{ line: 10 }, { line: 12 }, false],
      [{ line: 12 }, { line: 10 }, false],
      [{ line: 10, endLine: 14 }, { line: 15 }, true],
      [{ line: 10, endLine: 14 }, { line: 16 }, false],
      [{ line: 10, endLine: 14 }, { line: 9 }, true],
      [{ line: 10, endLine: 14 }, { line: 8 }, false],
      [{ line: 10, endLine: 14 }, { line: 6, endLine: 9 }, true],
      [{ line: 10, endLine: 14 }, { line: 4, endLine: 8 }, false],
      [{ line: 10, endLine: 14 }, { line: 12, endLine: 13 }, true],
      [{ line: 1 }, { line: 2 }, true],
    ];
    for (const [first, second, merges] of cases) {
      const kept = keptIds(finding("f1", first), finding("f2", second));
      expect(kept, JSON.stringify({ first, second })).toEqual(merges ? ["f1"] : ["f1", "f2"]);
    }
  });

  it("treats a null endLine as a single line", () => {
    const single = finding("f1", { line: 10, endLine: null });
    expect(keptIds(single, finding("f2", { line: 12, endLine: 20 }))).toEqual(["f1", "f2"]);
    expect(keptIds(single, finding("f2", { line: 5, endLine: 9 }))).toEqual(["f1"]);
    expect(keptIds(finding("f1", { line: 5, endLine: 8 }), finding("f2", { line: 10, endLine: null }))).toEqual([
      "f1",
      "f2",
    ]);
  });

  it("never merges incompatible categories or different files", () => {
    const security = finding("f1", { category: "security" });
    expect(keptIds(security, finding("f2", { category: "performance" }))).toEqual(["f1", "f2"]);
    expect(keptIds(security, finding("f2", { category: "refactoring" }))).toEqual(["f1", "f2"]);
    const bug = finding("f1", { category: "bug" });
    expect(keptIds(bug, finding("f2", { category: "refactoring" }))).toEqual(["f1", "f2"]);
    expect(keptIds(finding("f1"), finding("f2", { file: "src/b.ts" }))).toEqual(["f1", "f2"]);
    expect(keptIds(finding("f1"), finding("f2", { file: "src/A.ts" }))).toEqual(["f1", "f2"]);

    // Compatible pairs (and the same category) do merge.
    for (const [a, b] of [
      ["bug", "security"],
      ["performance", "bug"],
      ["best_practice", "bug"],
      ["refactoring", "best_practice"],
      ["security", "security"],
    ] as const) {
      expect(keptIds(finding("f1", { category: a }), finding("f2", { category: b }))).toEqual(["f1"]);
    }
  });

  it("does not chain: A~B and B~C but A!~C keeps A and C", () => {
    // By lines: f1 (10) ~ f2 (11) ~ f3 (12), f1 !~ f3.
    const lines = [finding("f1", { line: 10 }), finding("f2", { line: 11 }), finding("f3", { line: 12 })];
    const byLines = mergeFindings(lines);
    expect(ids(byLines.kept)).toEqual(["f1", "f3"]);
    expect(byLines.duplicates).toEqual([{ findingId: "f2", duplicateOf: "f1", reason: mergeDuplicateReason("f1") }]);

    // By category: security ~ bug ~ performance, security !~ performance.
    const byCategory = mergeFindings([
      finding("f1", { category: "security" }),
      finding("f2", { category: "bug" }),
      finding("f3", { category: "performance" }),
    ]);
    expect(ids(byCategory.kept)).toEqual(["f1", "f3"]);
    expect(ids(byCategory.duplicates.map((item) => ({ id: item.findingId })))).toEqual(["f2"]);
  });

  it("names the first kept finding in walk order when a duplicate restates several", () => {
    const result = mergeFindings([
      finding("f1", { line: 10, severity: "warning" }),
      finding("f2", { line: 14, severity: "critical" }),
      finding("f3", { line: 12, endLine: 13 }),
    ]);
    expect(ids(result.kept)).toEqual(["f1", "f2"]);
    expect(result.duplicates).toEqual([{ findingId: "f3", duplicateOf: "f2", reason: mergeDuplicateReason("f2") }]);
  });

  it("returns kept findings and duplicates in id order", () => {
    const result = mergeFindings([
      finding("f3", { severity: "info", file: "src/b.ts" }),
      finding("f12", { severity: "critical", file: "src/b.ts", line: 11 }),
      finding("f2", { severity: "critical" }),
      finding("f1", { severity: "info" }),
      finding("f11", { severity: "warning", file: "src/c.ts" }),
    ]);
    expect(ids(result.kept)).toEqual(["f2", "f11", "f12"]);
    expect(result.duplicates.map((item) => [item.findingId, item.duplicateOf])).toEqual([
      ["f1", "f2"],
      ["f3", "f12"],
    ]);
  });

  it("keeps findings without a file or a line", () => {
    const result = mergeFindings([
      finding("f1", { file: null }),
      finding("f2", { file: null }),
      finding("f3", { line: null }),
      finding("f4", { line: null }),
    ]);
    expect(ids(result.kept)).toEqual(["f1", "f2", "f3", "f4"]);
  });

  it("never mutates its input and is deterministic whatever the input order", () => {
    const input = deepFreeze([
      finding("f1", { severity: "info", line: 3 }),
      finding("f2", { severity: "critical", category: "security", line: 4 }),
      finding("f3", { file: "src/b.ts", line: 40, endLine: 42 }),
      finding("f4", { file: "src/b.ts", line: 43, category: "best_practice" }),
      finding("f5", { line: 30, category: "performance" }),
      finding("f6", { line: 31, category: "security", severity: "critical" }),
    ]);
    const snapshot = structuredClone(input);
    const first = mergeFindings(input);
    expect(input).toEqual(snapshot);
    expect(ids(first.kept)).toEqual(["f2", "f3", "f5", "f6"]);
    expect(first.duplicates.map((item) => [item.findingId, item.duplicateOf])).toEqual([
      ["f1", "f2"],
      ["f4", "f3"],
    ]);

    expect(mergeFindings(input)).toEqual(first);
    expect(mergeFindings([...input].reverse())).toEqual(first);
    expect(mergeFindings([input[3], input[0], input[5], input[2], input[4], input[1]])).toEqual(first);

    // The returned findings are copies: changing them leaves the input alone.
    first.kept[0].issue = "changed";
    expect(input[1].issue).toBe("Issue f2");
  });
});

describe("compareFindingIds", () => {
  it("orders collector ids by number, before any other id, and others by code units", () => {
    const sorted = ["f10", "x", "f2", "f1", "F3", "f01", "a", "f100", "f9"].sort(compareFindingIds);
    expect(sorted).toEqual(["f01", "f1", "f2", "f9", "f10", "f100", "F3", "a", "x"]);
    expect(compareFindingIds("f7", "f7")).toBe(0);
    expect(compareFindingIds("f99999999999999999999", "f100000000000000000000")).toBeLessThan(0);
  });
});
