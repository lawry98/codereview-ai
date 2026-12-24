/**
 * Review input and result schemas. `ReviewResultSchema` is sent to providers as structured output, so it
 * must stay strict-compatible: every key required, `.nullable()` instead of `.optional()`, no transforms,
 * no object-level refinements. Numeric limits are enforced here by core validation (adapters may strip them).
 */
import { z } from "zod";

export const LANGUAGE_IDS = [
  "javascript",
  "typescript",
  "python",
  "java",
  "cpp",
  "go",
  "rust",
  "csharp",
  "php",
  "ruby",
  "swift",
  "kotlin",
] as const;
export type LanguageId = (typeof LANGUAGE_IDS)[number];

/** Maximum number of characters accepted for a single snippet review. */
export const MAX_CODE_LENGTH = 10_000;

export const ReviewInputSchema = z.object({
  code: z
    .string({ error: "Code is required and must be a string" })
    .max(MAX_CODE_LENGTH, { error: `Code must be ${MAX_CODE_LENGTH} characters or less` })
    // Checked without trimming the value: whitespace is part of the code and of its line numbers.
    .refine((code) => code.trim().length > 0, { error: "Code cannot be empty" }),
  language: z.enum(LANGUAGE_IDS, {
    error: `Invalid language. Must be one of: ${LANGUAGE_IDS.join(", ")}`,
  }),
});
export type ReviewInput = z.infer<typeof ReviewInputSchema>;

export const FINDING_CATEGORIES = [
  "bug",
  "security",
  "performance",
  "best_practice",
  "refactoring",
] as const;
export type FindingCategory = (typeof FINDING_CATEGORIES)[number];

export const SEVERITIES = ["critical", "warning", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const FindingSchema = z.object({
  category: z.enum(FINDING_CATEGORIES),
  severity: z.enum(SEVERITIES),
  /** Repository-relative path; `null` for single-snippet reviews. */
  file: z.string().nullable(),
  /** 1-based first line of the problem, or `null` when it is not tied to a line. */
  line: z.number().int().min(1).nullable(),
  /** 1-based last line (inclusive) for multi-line problems, else `null`. */
  endLine: z.number().int().min(1).nullable(),
  issue: z.string().min(1),
  suggestion: z.string().min(1),
  fixedCode: z.string().nullable(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const ReviewResultSchema = z.object({
  summary: z.string().min(1),
  overallScore: z.number().int().min(1).max(10),
  findings: z.array(FindingSchema),
  improvedCode: z.string().nullable(),
});
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

/** A finding after core validation, with its run-unique id (`f1`, `f2`, ...). Used by events and surfaces. */
export const FindingWithIdSchema = FindingSchema.extend({ id: z.string().min(1) });
export type FindingWithId = z.infer<typeof FindingWithIdSchema>;

/**
 * Groups findings by category, preserving their order. Every category is present (empty when unused),
 * which is what the web UI's five category cards need.
 */
export function groupFindingsByCategory<F extends { category: FindingCategory }>(
  findings: readonly F[],
): Record<FindingCategory, F[]> {
  const groups = Object.fromEntries(
    FINDING_CATEGORIES.map((category) => [category, [] as F[]]),
  ) as Record<FindingCategory, F[]>;
  for (const finding of findings) groups[finding.category].push(finding);
  return groups;
}
