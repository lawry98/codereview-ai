/**
 * The in-repo demo example format (`demo/examples/<slug>/`) and the generated catalog bundled with the app.
 *
 * An example is a small repository at a base revision plus the files a pull request adds or modifies; the builder
 * (`src/core/demo/build.ts`) turns it into a head tree, GitHub-style changed files, a unified diff and a validated
 * answer key. Phase 3 evals reuse the same format (clean cases have `bugs: []`).
 *
 * SDK-free (zod and other SDK-free schemas only), so client components may import it directly
 * (`@/core/demo/schema`). Answer keys are for evals and the gallery only: they never reach a model request, a source
 * listing, an event or a recording.
 */
import { z } from "zod";

import { REVIEW_MODES } from "../events";
import { FINDING_CATEGORIES, LANGUAGE_IDS, SEVERITIES } from "../review/schema";
import { RunRecordingSchema } from "../runs/recording";
import { BUNDLED_RECORDING_PREFIX } from "../runs/share-id";
import { MAX_SOURCE_PATH_LENGTH } from "../source/paths";
import {
  CHANGED_FILE_STATUSES,
  DEMO_SLUG_PATTERN,
  MAX_DEMO_SLUG_LENGTH,
  type ChangedFile,
} from "../source/types";

export const DEMO_CATALOG_VERSION = 1;

/** Prefix of a bundled recording's id: the recording of example `<slug>` is `demo-<slug>`. */
export const DEMO_RECORDING_ID_PREFIX = BUNDLED_RECORDING_PREFIX;

/** Id of the bundled recording of a demo example. */
export function demoRecordingId(slug: string): string {
  return `${DEMO_RECORDING_ID_PREFIX}${slug}`;
}

export const MAX_DEMO_TITLE_LENGTH = 80;
export const MAX_DEMO_SUMMARY_LENGTH = 200;
export const MAX_DEMO_LANGUAGES = 4;
export const MAX_DEMO_PR_TITLE_LENGTH = 120;
export const MAX_DEMO_PR_DESCRIPTION_LENGTH = 2000;
export const MAX_BUG_TITLE_LENGTH = 120;
export const MAX_BUG_EXPLANATION_LENGTH = 1000;
export const MAX_BUG_EVIDENCE_LENGTH = 200;

/** Planted bug ids: `b1`, `b2`, ... */
export const PLANTED_BUG_ID_PATTERN = /^b\d+$/;

const DemoSlugSchema = z
  .string()
  .max(MAX_DEMO_SLUG_LENGTH, { error: `Demo slug must be at most ${MAX_DEMO_SLUG_LENGTH} characters` })
  .regex(DEMO_SLUG_PATTERN, { error: "Invalid demo slug" });

const PathSchema = z.string().min(1).max(MAX_SOURCE_PATH_LENGTH);

/** `example.json`: what the example is and the pull request text a reviewer sees (realistic, no hints). */
export const DemoExampleMetaSchema = z.strictObject({
  slug: DemoSlugSchema,
  title: z.string().min(1).max(MAX_DEMO_TITLE_LENGTH),
  summary: z.string().min(1).max(MAX_DEMO_SUMMARY_LENGTH),
  languages: z
    .array(z.enum(LANGUAGE_IDS))
    .min(1)
    .max(MAX_DEMO_LANGUAGES)
    .refine((languages) => new Set(languages).size === languages.length, { error: "Languages must be unique" }),
  pr: z.strictObject({
    title: z.string().min(1).max(MAX_DEMO_PR_TITLE_LENGTH),
    description: z.string().max(MAX_DEMO_PR_DESCRIPTION_LENGTH),
  }),
  /** Base paths the pull request removes. */
  deleted: z.array(PathSchema),
});

/** One bug planted in the pull request: 1-based, inclusive lines of the head file. */
export const PlantedBugSchema = z
  .strictObject({
    id: z.string().regex(PLANTED_BUG_ID_PATTERN, { error: "Bug ids look like b1, b2, ..." }),
    file: PathSchema,
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    category: z.enum(FINDING_CATEGORIES),
    severity: z.enum(SEVERITIES),
    title: z.string().min(1).max(MAX_BUG_TITLE_LENGTH),
    explanation: z.string().min(1).max(MAX_BUG_EXPLANATION_LENGTH),
    /** Exact substring of the head file within lines startLine..endLine. */
    evidence: z.string().min(1).max(MAX_BUG_EVIDENCE_LENGTH),
  })
  .refine((bug) => bug.endLine >= bug.startLine, { error: "endLine must be >= startLine", path: ["endLine"] });

/** Neutral zone ids: `n1`, `n2`, ... */
export const NEUTRAL_ZONE_ID_PATTERN = /^n\d+$/;
export const MAX_NEUTRAL_REASON_LENGTH = 300;

/**
 * Lines where a finding of a listed category is legitimate but not a planted bug (1-based, inclusive head lines):
 * evals score an unmatched finding there as neither a true nor a false positive (`src/core/evals/rules.ts`). The
 * builder keeps every planted bug of the same file more than `2 * LINE_TOLERANCE` lines away. Never shown anywhere:
 * not in the gallery, a model request, an event or a recording.
 */
export const NeutralZoneSchema = z
  .strictObject({
    id: z.string().regex(NEUTRAL_ZONE_ID_PATTERN, { error: "Neutral zone ids look like n1, n2, ..." }),
    file: PathSchema,
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    categories: z
      .array(z.enum(FINDING_CATEGORIES))
      .min(1)
      .max(FINDING_CATEGORIES.length)
      .refine((categories) => new Set(categories).size === categories.length, {
        error: "Neutral zone categories must be unique",
      }),
    /** Why a finding there is neither right nor wrong (plain prose, for authors and the eval report). */
    reason: z.string().min(1).max(MAX_NEUTRAL_REASON_LENGTH),
  })
  .refine((zone) => zone.endLine >= zone.startLine, { error: "endLine must be >= startLine", path: ["endLine"] });

function uniqueIds<T extends { id: string }>(what: string) {
  return (items: readonly T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      if (seen.has(item.id)) {
        ctx.addIssue({ code: "custom", path: [index, "id"], message: `Duplicate ${what} id ${item.id}` });
      }
      seen.add(item.id);
    });
  };
}

/**
 * `answer-key.json`. An empty `bugs` array is allowed (Phase 3 clean cases); `neutral` is optional (keys without it
 * parse unchanged).
 */
export const AnswerKeySchema = z.strictObject({
  bugs: z.array(PlantedBugSchema).superRefine(uniqueIds("bug")),
  neutral: z.array(NeutralZoneSchema).superRefine(uniqueIds("neutral zone")).optional(),
});

/** A `ChangedFile` (src/core/source/types.ts) as stored in the catalog. */
export const ChangedFileSchema = z.strictObject({
  path: PathSchema,
  previousPath: PathSchema.nullable(),
  status: z.enum(CHANGED_FILE_STATUSES),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  patch: z.string().nullable(),
}) satisfies z.ZodType<ChangedFile>;

/** A built example: its metadata plus the head tree, the changed files, the unified diff and the answer key. */
export const DemoExampleSchema = DemoExampleMetaSchema.extend({
  /** Every file at the head revision (base overlaid with `head/`, minus `deleted`), keyed by path. */
  files: z.record(PathSchema, z.string()),
  /** Files the pull request changes, sorted by path, with GitHub-style hunk patches. */
  changedFiles: z.array(ChangedFileSchema),
  /** Git-style unified diff of every changed file (what `pr.diff` holds). */
  diff: z.string(),
  answerKey: AnswerKeySchema,
});

/** What the gallery shows for one example: no file contents, diff or evidence. */
export const DemoExampleSummarySchema = z.strictObject({
  slug: DemoSlugSchema,
  title: z.string(),
  summary: z.string(),
  languages: z.array(z.enum(LANGUAGE_IDS)),
  /** Distinct categories of the planted bugs, in `FINDING_CATEGORIES` order. */
  categories: z.array(z.enum(FINDING_CATEGORIES)),
  bugCount: z.number().int().min(0),
  bugs: z.array(
    z.strictObject({
      id: z.string(),
      file: z.string(),
      startLine: z.number().int(),
      endLine: z.number().int(),
      category: z.enum(FINDING_CATEGORIES),
      severity: z.enum(SEVERITIES),
      title: z.string(),
      explanation: z.string(),
    }),
  ),
  /** Id of the bundled recording (`demo-<slug>`), or null when the example has none yet. */
  recordingId: z.string().nullable(),
  /** Whether that recording is a simulated (Mock) run; null without a recording. */
  recordingSimulated: z.boolean().nullable(),
  /**
   * Review mode of that recording: its `done.mode`, or `single-agent` when the run predates modes (no `done.mode`);
   * null without a recording. The bundled recordings are multi-agent Mock runs (P4-plan-01).
   */
  recordingMode: z.enum(REVIEW_MODES).nullable(),
});

/** Problems with a catalog's cross references: duplicate slugs, recordings without an example. */
export function catalogConsistencyIssues(
  examples: readonly { slug: string }[],
  recordings: readonly { id: string }[],
): string[] {
  const issues: string[] = [];
  const slugs = new Set<string>();
  for (const { slug } of examples) {
    if (slugs.has(slug)) issues.push(`Duplicate demo example slug "${slug}".`);
    slugs.add(slug);
  }
  const ids = new Set<string>();
  for (const { id } of recordings) {
    if (ids.has(id)) issues.push(`Duplicate recording id "${id}".`);
    ids.add(id);
    const slug = id.startsWith(DEMO_RECORDING_ID_PREFIX) ? id.slice(DEMO_RECORDING_ID_PREFIX.length) : null;
    if (slug === null || !slugs.has(slug)) {
      issues.push(`Recording "${id}" does not match any example: bundled recording ids are demo-<slug>.`);
    }
  }
  return issues;
}

/** `src/core/demo/catalog.generated.json`: every example and its bundled recording, sorted. */
export const DemoCatalogSchema = z
  .strictObject({
    v: z.literal(DEMO_CATALOG_VERSION),
    examples: z.array(DemoExampleSchema),
    recordings: z.array(RunRecordingSchema),
  })
  .superRefine((catalog, ctx) => {
    for (const message of catalogConsistencyIssues(catalog.examples, catalog.recordings)) {
      ctx.addIssue({ code: "custom", path: [], message });
    }
  });

export type DemoExampleMeta = z.infer<typeof DemoExampleMetaSchema>;
export type PlantedBug = z.infer<typeof PlantedBugSchema>;
export type NeutralZone = z.infer<typeof NeutralZoneSchema>;
export type AnswerKey = z.infer<typeof AnswerKeySchema>;
export type DemoExample = z.infer<typeof DemoExampleSchema>;
export type DemoExampleSummary = z.infer<typeof DemoExampleSummarySchema>;
export type DemoCatalog = z.infer<typeof DemoCatalogSchema>;
