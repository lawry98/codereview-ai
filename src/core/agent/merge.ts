/**
 * The one deterministic merge rule for a multi-agent run (ARCHITECTURE.md "Multi-agent and verification (P4)",
 * DECISIONS P4-plan-04). Specialists report in parallel, so two of them may describe the same problem; after all of
 * them finish, `mergeFindings` keeps one finding per problem and names the one each duplicate restates.
 *
 * Findings are walked by severity (critical, warning, info), then id. A finding duplicates an already kept one when it
 * is in the same file, its lines `[line, endLine ?? line]` overlap the kept finding's lines widened by
 * `MERGE_LINE_TOLERANCE` on both sides, and their categories are compatible (`categoriesCompatible`, the eval matching
 * rule's notion of "the same issue"). Only kept findings absorb others (no chaining), so the result never depends on
 * the order in which parallel specialists happened to report.
 *
 * Pure, SDK-free and zod-free; never mutates its input.
 */
import { categoriesCompatible, expandRange, rangesOverlap, type LineRange } from "../evals/rules";
import type { FindingWithId, Severity } from "../review/schema";

/**
 * Lines a finding may sit outside a kept finding's range and still restate it: adjacent-line restatements merge, two
 * distinct problems two lines apart do not (tighter than the scorer's `LINE_TOLERANCE`, to protect recall).
 */
export const MERGE_LINE_TOLERANCE = 1;

/** One finding merged into an already kept one. */
export interface MergeDuplicate {
  /** The duplicate's id. */
  findingId: string;
  /** The id of the kept finding it restates. */
  duplicateOf: string;
  /** Fixed, model-free text, e.g. `Duplicate of f1 (same file, overlapping lines, compatible category).`. */
  reason: string;
}

export interface MergeResult {
  /** Findings that survive the merge, in id order (copies). */
  kept: FindingWithId[];
  /** Every other finding with the kept finding it duplicates, in id order. */
  duplicates: MergeDuplicate[];
}

/** Walk order of severities: the most severe finding of a group is the one kept. */
const SEVERITY_RANK: Readonly<Record<Severity, number>> = Object.freeze({ critical: 0, warning: 1, info: 2 });

const COLLECTOR_ID = /^f(\d+)$/;

/**
 * Total order of finding ids: collector ids (`f1`, `f2`, ..., `f10`) by number, before any other id; other ids by
 * UTF-16 code units. Locale-independent, so every run sorts the same way.
 */
export function compareFindingIds(a: string, b: string): number {
  const ma = COLLECTOR_ID.exec(a);
  const mb = COLLECTOR_ID.exec(b);
  if (ma && mb) {
    // Compared as digit strings (leading zeros dropped), so no id is too large to order exactly.
    const da = ma[1].replace(/^0+(?=\d)/, "");
    const db = mb[1].replace(/^0+(?=\d)/, "");
    if (da.length !== db.length) return da.length - db.length;
    if (da !== db) return da < db ? -1 : 1;
  } else if (ma || mb) {
    return ma ? -1 : 1;
  }
  return a === b ? 0 : a < b ? -1 : 1;
}

/** The finding's lines, or null when it has no file or line to compare (such a finding is always kept). */
function lineRange(finding: FindingWithId): LineRange | null {
  if (finding.file === null || finding.line === null) return null;
  return { startLine: finding.line, endLine: Math.max(finding.line, finding.endLine ?? finding.line) };
}

/** Whether `candidate` restates `kept`: same file, lines within the tolerance, compatible categories. */
function isDuplicateOf(candidate: FindingWithId, kept: FindingWithId): boolean {
  const candidateLines = lineRange(candidate);
  const keptLines = lineRange(kept);
  if (candidateLines === null || keptLines === null || candidate.file !== kept.file) return false;
  return (
    rangesOverlap(candidateLines, expandRange(keptLines, MERGE_LINE_TOLERANCE)) &&
    categoriesCompatible(candidate.category, kept.category)
  );
}

/** The reason recorded for a duplicate (shown in the `verdict { stage: "merge" }` event). */
export function mergeDuplicateReason(duplicateOf: string): string {
  return `Duplicate of ${duplicateOf} (same file, overlapping lines, compatible category).`;
}

/**
 * Merges restatements of the same problem: greedy over `findings` by severity (critical > warning > info) then id;
 * each finding is a duplicate of the first already kept finding it restates (same file, `[line, endLine ?? line]`
 * overlapping the kept lines widened by `MERGE_LINE_TOLERANCE`, compatible categories), otherwise it is kept. Returns
 * `kept` (copies) and `duplicates` in id order. Findings without a file or line never merge. Never mutates its input.
 */
export function mergeFindings(findings: readonly FindingWithId[]): MergeResult {
  // The input index breaks ties between equal ids, so even malformed input gives one deterministic answer.
  type Entry = { finding: FindingWithId; index: number };
  const byId = (a: Entry, b: Entry) => compareFindingIds(a.finding.id, b.finding.id) || a.index - b.index;
  const walk: Entry[] = findings
    .map((finding, index) => ({ finding, index }))
    .sort((a, b) => SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity] || byId(a, b));

  const kept: Entry[] = [];
  const duplicates: { entry: Entry; duplicateOf: string }[] = [];
  for (const entry of walk) {
    const original = kept.find((candidate) => isDuplicateOf(entry.finding, candidate.finding));
    if (original === undefined) kept.push(entry);
    else duplicates.push({ entry, duplicateOf: original.finding.id });
  }

  return {
    kept: kept.sort(byId).map((entry) => ({ ...entry.finding })),
    duplicates: duplicates
      .sort((a, b) => byId(a.entry, b.entry))
      .map(({ entry, duplicateOf }) => ({
        findingId: entry.finding.id,
        duplicateOf,
        reason: mergeDuplicateReason(duplicateOf),
      })),
  };
}
