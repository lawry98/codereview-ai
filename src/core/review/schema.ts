/**
 * Review input and result schemas. `ReviewResultSchema` is sent to providers as structured output, and
 * `ModelFindingSchema` also as the input of `report_finding`, so both must stay strict-compatible: every key required,
 * `.nullable()` instead of `.optional()`, no transforms, no object-level refinements. Numeric limits are enforced here
 * by core validation (adapters may strip them).
 *
 * `FindingSchema` is the stored form (events, recordings, reports). It never goes to a model, so fields added later may
 * be optional: a run saved before them parses to the same bytes.
 */
import { z } from "zod";

import { MAX_FINDING_TITLE_CHARS, normaliseTitle } from "./title";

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
  /** The problem in a few words, cleaned by `normaliseTitle`. Absent on older runs and when the model gave none. */
  title: z.string().min(1).max(MAX_FINDING_TITLE_CHARS).optional(),
  issue: z.string().min(1),
  suggestion: z.string().min(1),
  fixedCode: z.string().nullable(),
});
export type Finding = z.infer<typeof FindingSchema>;

/**
 * A finding as a model is asked for it. The title is required in the JSON Schema but never a reason to reject a
 * finding: a missing one, or one that is not a string, reads as null. `toFinding` turns it into the stored form.
 */
export const ModelFindingSchema = z.object({
  category: FindingSchema.shape.category,
  severity: FindingSchema.shape.severity,
  file: FindingSchema.shape.file,
  line: FindingSchema.shape.line,
  endLine: FindingSchema.shape.endLine,
  // Described on the string itself: one SDK helper drops a description that stands after `.catch()`.
  title: z
    .string()
    .describe(`The problem in at most ${MAX_FINDING_TITLE_CHARS} characters: one line, no trailing period.`)
    .nullable()
    .catch(null),
  issue: FindingSchema.shape.issue,
  suggestion: FindingSchema.shape.suggestion,
  fixedCode: FindingSchema.shape.fixedCode,
});
export type ModelFinding = z.infer<typeof ModelFindingSchema>;

/** Model output in stored form: the title is normalised, and left out when nothing usable was given. */
export function toFinding(input: ModelFinding): Finding {
  const { title: raw, ...finding } = input;
  const title = normaliseTitle(raw);
  return title === undefined ? finding : { ...finding, title };
}

export const ReviewResultSchema = z.object({
  summary: z.string().min(1),
  overallScore: z.number().int().min(1).max(10),
  findings: z.array(ModelFindingSchema),
  improvedCode: z.string().nullable(),
});
/** A review result with its findings in stored form (`toFinding`), not as the model wrote them. */
export type ReviewResult = Omit<z.infer<typeof ReviewResultSchema>, "findings"> & { findings: Finding[] };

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
