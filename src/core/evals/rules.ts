/**
 * The constants of the one eval matching rule (ARCHITECTURE.md "Evals (P3)", DECISIONS P3-plan-02/03).
 *
 * A finding matches a planted bug when it is on the same file, its lines `[line, endLine ?? line]` overlap the bug's
 * lines widened by `LINE_TOLERANCE` on both sides, and its category is compatible with the bug's. Matching is
 * one-to-one (maximum matching, `match.ts`); severity is reported, not matched. An unmatched finding inside an
 * answer-key `neutral` zone (widened the same way, with a listed category) is neither a true nor a false positive.
 *
 * SDK-free and zod-free: the builder, the scorer and the `/evals` methodology all read these values.
 */
import type { FindingCategory } from "../review/schema";

/** Bumped whenever the rule below changes, so results scored under different rules are never compared. */
export const MATCHING_RULE_VERSION = 1;

/** Lines a finding may sit outside a planted bug's (or neutral zone's) range and still count as on it. */
export const LINE_TOLERANCE = 3;

/** Unordered pairs of distinct categories that may match each other (a category always matches itself). */
export const COMPATIBLE_CATEGORY_PAIRS: readonly (readonly [FindingCategory, FindingCategory])[] = [
  ["bug", "security"],
  ["bug", "performance"],
  ["bug", "best_practice"],
  ["best_practice", "refactoring"],
];

/** Whether a finding of category `a` may match a planted bug of category `b` (reflexive and symmetric). */
export function categoriesCompatible(a: FindingCategory, b: FindingCategory): boolean {
  if (a === b) return true;
  return COMPATIBLE_CATEGORY_PAIRS.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

/** A 1-based, inclusive line range. */
export interface LineRange {
  startLine: number;
  endLine: number;
}

/** `range` widened by `by` lines on both sides; the start never goes below line 1. */
export function expandRange(range: LineRange, by: number): LineRange {
  return { startLine: Math.max(1, range.startLine - by), endLine: range.endLine + by };
}

/** Whether two inclusive ranges share at least one line (ranges that touch on a line overlap). */
export function rangesOverlap(a: LineRange, b: LineRange): boolean {
  return a.startLine <= b.endLine && b.startLine <= a.endLine;
}
