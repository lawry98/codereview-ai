/**
 * The one demo example builder: base tree + `head/` overlay -> head tree, GitHub-style changed files, git-style
 * unified diff and a machine-checked answer key. Pure (no I/O): `npm run demo:catalog` (via `fs.ts`) and Phase 3
 * eval cases call it with files they already hold.
 *
 * Every authoring mistake throws `InputError` naming the example's slug (and the bug or neutral zone id for answer-key
 * problems), so a broken example fails `npm run demo:catalog` and the drift test instead of shipping a wrong answer
 * key.
 */
import { structuredPatch, type StructuredPatchHunk } from "diff";
import type { z } from "zod";

import { formatIssues, InputError } from "../errors";
import { expandRange, LINE_TOLERANCE, rangesOverlap } from "../evals/rules";
import { normaliseSourcePath } from "../source/paths";
import type { ChangedFile, ChangedFileStatus } from "../source/types";
import {
  AnswerKeySchema,
  catalogConsistencyIssues,
  DEMO_CATALOG_VERSION,
  DemoCatalogSchema,
  DemoExampleMetaSchema,
  DemoExampleSchema,
  type AnswerKey,
  type DemoCatalog,
  type DemoExample,
  type DemoExampleMeta,
  type NeutralZone,
  type PlantedBug,
} from "./schema";
import type { RunRecording } from "../runs/recording";

/** Lines of unchanged context around each change, as git and GitHub use. */
export const DEMO_DIFF_CONTEXT_LINES = 3;

/** What an example is made of: `example.json`, `answer-key.json`, `base/**` and `head/**`. */
export interface DemoExampleInput {
  meta: DemoExampleMeta;
  answerKey: AnswerKey;
  /** The full repository at the base revision, keyed by path. */
  baseFiles: Readonly<Record<string, string>>;
  /** Only the files the pull request adds or modifies (full content), keyed by path. */
  headFiles: Readonly<Record<string, string>>;
}

function fail(slug: string, message: string, issues?: readonly string[]): never {
  const detail = issues && issues.length > 0 ? ` ${issues.join("; ")}` : "";
  throw new InputError(`Demo example "${slug}": ${message}${detail}`, { issues });
}

function parseWith<S extends z.ZodType>(schema: S, value: unknown, slug: string, what: string): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) fail(slug, `${what} is invalid.`, formatIssues(result.error.issues));
  return result.data;
}

/** Normalises every path of a file map; invalid or colliding paths throw naming the example and the path. */
function normaliseFiles(
  slug: string,
  files: Readonly<Record<string, string>>,
  where: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const [raw, content] of Object.entries(files)) {
    const path = normalisePath(slug, raw, where);
    if (out.has(path)) fail(slug, `${where}/${path} appears more than once.`);
    if (typeof content !== "string") fail(slug, `${where}/${path} is not text.`);
    out.set(path, content);
  }
  return out;
}

function normalisePath(slug: string, raw: string, where: string): string {
  try {
    return normaliseSourcePath(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "it is not valid.";
    return fail(slug, `${where} path ${JSON.stringify(raw)} is invalid. ${reason}`);
  }
}

function sortedPaths(paths: Iterable<string>): string[] {
  return [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Number of lines in `content` (a trailing newline ends the last line rather than starting a new one). */
export function countLines(content: string): number {
  if (content === "") return 0;
  const parts = content.split("\n").length;
  return content.endsWith("\n") ? parts - 1 : parts;
}

function formatRange(start: number, count: number): string {
  return count === 1 ? `${start}` : `${start},${count}`;
}

/** Git's hunk header: a zero-length side starts one line earlier, and a count of 1 is omitted. */
export function formatHunkHeader(hunk: StructuredPatchHunk): string {
  const oldStart = hunk.oldLines === 0 ? hunk.oldStart - 1 : hunk.oldStart;
  const newStart = hunk.newLines === 0 ? hunk.newStart - 1 : hunk.newStart;
  return `@@ -${formatRange(oldStart, hunk.oldLines)} +${formatRange(newStart, hunk.newLines)} @@`;
}

interface FileDiff {
  file: ChangedFile;
  /** 1-based head lines the pull request adds. */
  addedLines: Set<number>;
}

function diffFile(path: string, status: ChangedFileStatus, before: string, after: string): FileDiff {
  const { hunks } = structuredPatch(path, path, before, after, undefined, undefined, {
    context: DEMO_DIFF_CONTEXT_LINES,
  });
  const addedLines = new Set<number>();
  let additions = 0;
  let deletions = 0;
  const text: string[] = [];
  for (const hunk of hunks) {
    text.push(formatHunkHeader(hunk), ...hunk.lines);
    let newLine = hunk.newStart;
    for (const line of hunk.lines) {
      if (line.startsWith("+")) {
        additions++;
        addedLines.add(newLine++);
      } else if (line.startsWith("-")) {
        deletions++;
      } else if (line.startsWith(" ")) {
        newLine++;
      }
      // "\ No newline at end of file" markers belong to the previous line.
    }
  }
  return {
    file: {
      path,
      previousPath: null,
      status,
      additions,
      deletions,
      // GitHub sends no patch for empty files; hunks only, no trailing newline.
      patch: text.length > 0 ? text.join("\n") : null,
    },
    addedLines,
  };
}

/** Git-style unified diff of the changed files (`diff --git`, `---`/`+++`, `/dev/null` for adds and removes). */
export function formatUnifiedDiff(changedFiles: readonly ChangedFile[]): string {
  const sections = changedFiles.map((file) => {
    const lines = [`diff --git a/${file.path} b/${file.path}`];
    if (file.status === "added") lines.push("new file mode 100644");
    if (file.status === "removed") lines.push("deleted file mode 100644");
    if (file.patch !== null) {
      lines.push(file.status === "added" ? "--- /dev/null" : `--- a/${file.path}`);
      lines.push(file.status === "removed" ? "+++ /dev/null" : `+++ b/${file.path}`);
      lines.push(file.patch);
    }
    return `${lines.join("\n")}\n`;
  });
  return sections.join("");
}

function checkBug(
  slug: string,
  bug: PlantedBug,
  files: ReadonlyMap<string, string>,
  added: ReadonlyMap<string, Set<number>>,
): PlantedBug {
  const where = `bug ${bug.id}`;
  const file = normalisePath(slug, bug.file, `${where} file`);
  const content = files.get(file);
  if (content === undefined) fail(slug, `${where}: file ${file} is not in the head tree.`);
  const lineCount = countLines(content);
  if (bug.endLine > lineCount) {
    fail(slug, `${where}: endLine ${bug.endLine} is past the end of ${file} (${lineCount} lines).`);
  }
  const range = content.split("\n").slice(bug.startLine - 1, bug.endLine).join("\n");
  if (!range.includes(bug.evidence)) {
    fail(slug, `${where}: evidence ${JSON.stringify(bug.evidence)} is not within ${file}:${bug.startLine}-${bug.endLine}.`);
  }
  const addedLines = added.get(file);
  let overlaps = false;
  for (let line = bug.startLine; line <= bug.endLine && !overlaps; line++) {
    overlaps = addedLines?.has(line) ?? false;
  }
  if (!overlaps) {
    fail(slug, `${where}: lines ${bug.startLine}-${bug.endLine} of ${file} overlap no line the pull request adds.`);
  }
  return { ...bug, file };
}

/** Planted bugs must stay this far from a neutral zone, so no finding can be within tolerance of both. */
const NEUTRAL_ZONE_BUG_DISTANCE = 2 * LINE_TOLERANCE;

function checkNeutralZone(
  slug: string,
  zone: NeutralZone,
  files: ReadonlyMap<string, string>,
  bugs: readonly PlantedBug[],
): NeutralZone {
  const where = `neutral zone ${zone.id}`;
  const file = normalisePath(slug, zone.file, `${where} file`);
  const content = files.get(file);
  if (content === undefined) fail(slug, `${where}: file ${file} is not in the head tree.`);
  const lineCount = countLines(content);
  if (zone.endLine > lineCount) {
    fail(slug, `${where}: endLine ${zone.endLine} is past the end of ${file} (${lineCount} lines).`);
  }
  const reach = expandRange(zone, NEUTRAL_ZONE_BUG_DISTANCE);
  for (const bug of bugs) {
    if (bug.file === file && rangesOverlap(reach, bug)) {
      fail(
        slug,
        `${where}: bug ${bug.id} (${file}:${bug.startLine}-${bug.endLine}) is within ${NEUTRAL_ZONE_BUG_DISTANCE} ` +
          `lines of ${file}:${zone.startLine}-${zone.endLine}; keep planted bugs more than 2 x LINE_TOLERANCE lines ` +
          "away from a neutral zone.",
      );
    }
  }
  return { ...zone, file };
}

/**
 * Builds a demo example. Pure: paths go through `normaliseSourcePath`; the head tree is the base overlaid with
 * `headFiles`, minus `meta.deleted`. Throws `InputError` (naming the slug, and the bug id for answer-key problems)
 * when the metadata or answer key is invalid, a path is invalid or repeated, a deleted path is missing from the base
 * or present in `headFiles`, a head file equals its base file (`head/` holds changes only), the PR changes nothing,
 * or a bug's file is not in the head tree, its `endLine` is past the end of the file, its `evidence` is not within
 * its lines, or its lines overlap no line the PR adds; likewise (naming the zone id) when a neutral zone's file is not
 * in the head tree, its `endLine` is past the end of the file, or a planted bug of the same file is within
 * `2 * LINE_TOLERANCE` lines of it. Zones need not overlap added lines.
 */
export function buildDemoExample(input: DemoExampleInput): DemoExample {
  const rawSlug = (input.meta as { slug?: unknown } | null)?.slug;
  const meta = parseWith(DemoExampleMetaSchema, input.meta, typeof rawSlug === "string" ? rawSlug : "?", "example.json");
  const { slug } = meta;
  const answerKey = parseWith(AnswerKeySchema, input.answerKey, slug, "answer-key.json");

  const base = normaliseFiles(slug, input.baseFiles, "base");
  const head = normaliseFiles(slug, input.headFiles, "head");
  const deleted = new Set<string>();
  for (const raw of meta.deleted) {
    const path = normalisePath(slug, raw, "deleted");
    if (!base.has(path)) fail(slug, `deleted path ${path} is not in base/.`);
    if (head.has(path)) fail(slug, `deleted path ${path} is also in head/.`);
    deleted.add(path);
  }

  const diffs: FileDiff[] = [];
  for (const path of sortedPaths(new Set([...head.keys(), ...deleted]))) {
    const before = base.get(path);
    const after = head.get(path);
    if (after === undefined) {
      diffs.push(diffFile(path, "removed", before ?? "", ""));
    } else if (before === undefined) {
      diffs.push(diffFile(path, "added", "", after));
    } else if (before === after) {
      fail(slug, `head/${path} is identical to base/${path}: head/ holds only files the pull request adds or modifies.`);
    } else {
      diffs.push(diffFile(path, "modified", before, after));
    }
  }
  if (diffs.length === 0) fail(slug, "the pull request changes no files.");

  const tree = new Map(base);
  for (const path of deleted) tree.delete(path);
  for (const [path, content] of head) tree.set(path, content);
  const files: Record<string, string> = {};
  for (const path of sortedPaths(tree.keys())) files[path] = tree.get(path) as string;

  const added = new Map(diffs.map(({ file, addedLines }) => [file.path, addedLines]));
  const bugs = answerKey.bugs.map((bug) => checkBug(slug, bug, tree, added));
  const neutral = answerKey.neutral?.map((zone) => checkNeutralZone(slug, zone, tree, bugs));
  const changedFiles = diffs.map(({ file }) => file);

  return DemoExampleSchema.parse({
    ...meta,
    deleted: sortedPaths(deleted),
    files,
    changedFiles,
    diff: formatUnifiedDiff(changedFiles),
    // Keys without `neutral` stay exactly `{ bugs }`.
    answerKey: neutral === undefined ? { bugs } : { bugs, neutral },
  });
}

/**
 * Assembles the catalog: examples sorted by slug, recordings by id. Throws `InputError` for duplicate slugs and for
 * recordings whose id is not `demo-<slug>` of an example.
 */
export function buildDemoCatalog(
  examples: readonly DemoExample[],
  recordings: readonly RunRecording[],
): DemoCatalog {
  const issues = catalogConsistencyIssues(examples, recordings);
  if (issues.length > 0) throw new InputError(`Demo catalog is invalid: ${issues.join(" ")}`, { issues });
  const bySlug = [...examples].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const byId = [...recordings].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return DemoCatalogSchema.parse({ v: DEMO_CATALOG_VERSION, examples: bySlug, recordings: byId });
}

/** The catalog as committed in `catalog.generated.json`: 2-space JSON plus a trailing newline (deterministic). */
export function serializeDemoCatalog(catalog: DemoCatalog): string {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}
