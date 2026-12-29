/**
 * What a review of a public GitHub target looked at: the exact commit and, for a pull request, its title and diff. The page
 * draws the diff with the findings in it and links to files at that commit. It travels next to the run's events, never
 * inside them, because the events also reach surfaces that review private code (CLI, MCP, GitHub App).
 *
 * Everything here is untrusted text from GitHub. It is not redacted yet: `redactReviewedSource`
 * (src/core/runs/redact-patch.ts) must run before it is sent or stored.
 *
 * Needs zod but no SDK. Client code that must stay without zod uses `import type` only.
 */
import { z } from "zod";

import { shortLine } from "../review/title";
import { MAX_SOURCE_PATH_LENGTH } from "./paths";
import {
  CHANGED_FILE_STATUSES,
  PATCH_TRUNCATED_MARKER,
  type ChangedFile,
  type CodeSource,
  type SourceCallOptions,
  type SourceInfo,
} from "./types";

/** Most bytes all patches of one review may take together, as UTF-8 JSON. */
export const MAX_REVIEWED_SOURCE_BYTES = 256 * 1024;

/** Most bytes the list of files may take without its patches, as UTF-8 JSON. Reached only with very long paths. */
export const MAX_REVIEWED_LIST_BYTES = 256 * 1024;

/** Longest patch of one file: the 20,000 characters a GitHub source keeps, and room for what redaction adds. */
export const MAX_REVIEWED_PATCH_CHARS = 24_000;

/** Most files listed; the number a GitHub source reads at most. */
export const MAX_REVIEWED_FILES = 300;

/** Longest title of a pull request kept. GitHub allows 256 characters. */
export const MAX_REVIEWED_TITLE_CHARS = 200;

/**
 * Why a file has no patch. `unavailable`: GitHub sent none (binary, too large, or no changed lines); `budget`: it did not
 * fit; `redacted`: a possible key in it could not be removed safely.
 */
export const PATCH_OMISSIONS = ["unavailable", "budget", "redacted"] as const;
export type PatchOmission = (typeof PATCH_OMISSIONS)[number];

/** Git writes commit ids in lower case: 40 hex digits, or 64 in a SHA-256 repository. */
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const path = z.string().min(1).max(MAX_SOURCE_PATH_LENGTH);
const count = z.number().int().nonnegative();

/** One changed file, as the page draws it. */
export const ReviewedFileSchema = z
  .object({
    path,
    /** Path before a rename; null otherwise. */
    previousPath: path.nullable(),
    status: z.enum(CHANGED_FILE_STATUSES),
    additions: count,
    deletions: count,
    /** Unified diff hunks with `\n` line ends and no control characters but tabs. */
    patch: z.string().max(MAX_REVIEWED_PATCH_CHARS).nullable(),
    /** Why there is no patch; null when there is one. */
    omitted: z.enum(PATCH_OMISSIONS).nullable(),
    /** The patch is only the start of the file's diff. */
    truncated: z.boolean(),
  })
  .refine((file) => (file.patch === null) === (file.omitted !== null), {
    message: "A file has either a patch or a reason why there is none",
    path: ["omitted"],
  });

export const ReviewedSourceSchema = z.object({
  /** The reviewed commit: the head of the pull request, or the commit the branch pointed to. */
  headSha: z.string().regex(COMMIT_SHA),
  /** The pull request's title as one line of plain text; null for a whole repository. */
  title: z.string().min(1).max(MAX_REVIEWED_TITLE_CHARS).nullable(),
  /** Changed files in GitHub's order; empty for a whole repository. */
  files: z.array(ReviewedFileSchema).max(MAX_REVIEWED_FILES),
  /** The pull request changes more files than are listed. */
  moreFiles: z.boolean(),
});

export type ReviewedFile = z.infer<typeof ReviewedFileSchema>;
export type ReviewedSource = z.infer<typeof ReviewedSourceSchema>;

/** `file` without its patch. */
export function omitPatch(file: ReviewedFile, omitted: PatchOmission): ReviewedFile {
  return { ...file, patch: null, omitted, truncated: false };
}

/**
 * The files with as many patches as fit in `maxBytes` together, smallest first (ties by path), so one huge diff cannot
 * push out the many small ones. The other patches are omitted as `budget`. The order of the files stays.
 */
export function fitPatches(files: readonly ReviewedFile[], maxBytes: number = MAX_REVIEWED_SOURCE_BYTES): ReviewedFile[] {
  const sizes = new Map(files.flatMap((file) => (file.patch === null ? [] : [[file, jsonByteLength(file.patch)] as const])));
  const bySize = [...sizes].sort(([a, sizeA], [b, sizeB]) => sizeA - sizeB || byText(a.path, b.path));
  const kept = new Set<ReviewedFile>();
  let left = maxBytes;
  for (const [file, size] of bySize) {
    if (size > left) break;
    left -= size;
    kept.add(file);
  }
  return files.map((file) => (sizes.has(file) && !kept.has(file) ? omitPatch(file, "budget") : file));
}

/**
 * The reviewed source of a target from what its `CodeSource` returned; `files` is null for a whole repository. Null
 * unless the target is proven public (`info.visibility`) and `info.ref` is a commit id. Not redacted.
 */
export function buildReviewedSource(info: SourceInfo, files: readonly ChangedFile[] | null): ReviewedSource | null {
  if (info.visibility !== "public" || !COMMIT_SHA.test(info.ref)) return null;
  const listed: ReviewedFile[] = [];
  let bytes = 0;
  for (const file of (files ?? []).slice(0, MAX_REVIEWED_FILES)) {
    const next = toReviewedFile(file);
    bytes += jsonByteLength({ ...next, patch: null });
    if (bytes > MAX_REVIEWED_LIST_BYTES) break;
    listed.push(next);
  }
  return {
    headSha: info.ref,
    title: shortLine(info.title ?? "", MAX_REVIEWED_TITLE_CHARS) || null,
    files: fitPatches(listed),
    moreFiles: files !== null && (listed.length < files.length || moreThanRead(info, files)),
  };
}

/**
 * `source`, but its first successful `changedFiles()` also gives the reviewed source to `report`, before it returns. A run
 * asks for the changed files before its first model call, so that is when `report` is called. Never called for a target
 * that `buildReviewedSource` refuses. What goes wrong here never fails the run.
 */
export function observeReviewedSource(source: CodeSource, report: (reviewed: ReviewedSource) => void): CodeSource {
  let reported = false;

  async function tell(files: readonly ChangedFile[] | null, options: SourceCallOptions | undefined): Promise<void> {
    try {
      const reviewed = buildReviewedSource(await source.info(options), files);
      if (reviewed === null || reported) return;
      reported = true;
      report(reviewed);
    } catch {
      // The review does not depend on it, and a failed `info()` fails the run where it is needed.
    }
  }

  return {
    kind: source.kind,
    info: (options) => source.info(options),
    async changedFiles(options) {
      const files = await source.changedFiles(options);
      if (!reported) await tell(files, options);
      return files;
    },
    listFiles: (options) => source.listFiles(options),
    readFile: (path, options) => source.readFile(path, options),
  };
}

/** Without GitHub's own count, a list as long as reading goes may not be all of them. */
function moreThanRead({ changedFileCount }: SourceInfo, files: readonly ChangedFile[]): boolean {
  return changedFileCount === undefined ? files.length >= MAX_REVIEWED_FILES : changedFileCount > files.length;
}

function toReviewedFile(file: ChangedFile): ReviewedFile {
  const { path, previousPath, status, additions, deletions } = file;
  const { patch, truncated } = readPatch(file.patch ?? "");
  const reviewed: ReviewedFile = { path, previousPath, status, additions, deletions, patch, omitted: null, truncated };
  if (patch === "") return omitPatch(reviewed, "unavailable");
  return patch.length > MAX_REVIEWED_PATCH_CHARS ? omitPatch(reviewed, "budget") : reviewed;
}

// Control characters except tab and line feed, and the bidirectional controls that can reorder what a line shows.
const UNSAFE_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/**
 * The patch as text that is safe to show, without the marker of a cut. Unsafe characters are replaced one for one and only
 * the carriage return of a `\r\n` line end is dropped, so every line and column number stays right.
 */
function readPatch(raw: string): { patch: string; truncated: boolean } {
  const truncated = raw === PATCH_TRUNCATED_MARKER || raw.endsWith(`\n${PATCH_TRUNCATED_MARKER}`);
  const patch = truncated ? raw.slice(0, -PATCH_TRUNCATED_MARKER.length - 1) : raw;
  return { patch: patch.replace(/\r(?=\n|$)/g, "").replace(UNSAFE_TEXT, "\ufffd"), truncated };
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Size of a value as UTF-8 JSON, the form it is sent and stored in. */
export function jsonByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
