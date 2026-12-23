/**
 * The files a sandbox proof runs against, and the prover's edits applied to them.
 *
 * `buildSandboxWorkspace` copies, through the run's (cached, file-read-budgeted) source: the finding's file, the
 * pull request's other non-removed changed files, then the root manifests that exist. Every path goes through
 * `normaliseSourcePath`; only files the source lists are read (sources do not list symlinks or directories); binary,
 * oversized and unreadable files are skipped; the file and byte caps stop it. Content is untrusted: it only ever
 * runs inside a sandbox.
 *
 * SDK-free (no Node or browser APIs beyond `TextEncoder`), so it runs anywhere core does.
 */
import { SourceError } from "../errors";
import type { Finding } from "../review/schema";
import { isProbablyBinary, normaliseSourcePath } from "../source/paths";
import type { CodeSource } from "../source/types";
import { DEFAULT_SANDBOX_LIMITS, type SandboxFile, type SandboxLimits } from "./types";

/** Root files copied when they exist, in this order: they tell Node and Python how the project's modules load. */
export const SANDBOX_ROOT_MANIFESTS = [
  "package.json",
  "tsconfig.json",
  "pyproject.toml",
  "setup.cfg",
  "requirements.txt",
] as const;

export interface BuildSandboxWorkspaceOptions {
  /** The finding to prove; its file (when it has one) is copied first. */
  finding: Pick<Finding, "file">;
  /** File and byte caps. Defaults to `DEFAULT_SANDBOX_LIMITS`. */
  limits?: Pick<SandboxLimits, "maxWorkspaceFiles" | "maxWorkspaceBytes">;
  signal?: AbortSignal;
}

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

/** Normalised `path`, or null when it is not a valid source path. */
function safePath(path: string): string | null {
  try {
    return normaliseSourcePath(path);
  } catch {
    return null;
  }
}

/** A non-negative whole number of `value`, NaN as 0. */
function cap(value: number): number {
  const whole = Math.floor(value);
  return Number.isNaN(whole) ? 0 : Math.max(0, whole);
}

/**
 * Builds the workspace for one proof: the finding's file, the non-removed changed files (in the source's order),
 * then the `SANDBOX_ROOT_MANIFESTS` the source lists. Duplicates are copied once. A file is skipped when its path is
 * invalid, the source does not list it (when the listing is available), it is larger than the bytes left, it looks
 * binary, or reading it fails with a `SourceError` (including a used file-read budget; cached files still load).
 * Stops once `maxWorkspaceFiles` files or `maxWorkspaceBytes` UTF-8 bytes are reached. Rejects with the abort reason
 * when `signal` aborts and rethrows anything that is not a `SourceError`.
 */
export async function buildSandboxWorkspace(
  source: CodeSource,
  options: BuildSandboxWorkspaceOptions,
): Promise<SandboxFile[]> {
  const { signal } = options;
  const limits = options.limits ?? DEFAULT_SANDBOX_LIMITS;
  const maxFiles = cap(limits.maxWorkspaceFiles);
  let bytesLeft = cap(limits.maxWorkspaceBytes);
  signal?.throwIfAborted();

  // The listing gives sizes (skip what cannot fit without spending a read) and which manifests exist. Without it,
  // the finding's and changed files are still read (sources read only listed files) and manifests are skipped.
  let listed: Map<string, number> | null = null;
  try {
    const listing = await source.listFiles({ signal });
    listed = new Map(listing.map((file) => [file.path, file.size]));
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof SourceError)) throw error;
  }

  let changed: string[] = [];
  try {
    const files = await source.changedFiles({ signal });
    changed = (files ?? []).filter((file) => file.status !== "removed").map((file) => file.path);
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof SourceError)) throw error;
  }

  const manifests = listed ? SANDBOX_ROOT_MANIFESTS.filter((path) => listed.has(path)) : [];
  const findingFile = options.finding.file;
  const candidates = [...(findingFile === null ? [] : [findingFile]), ...changed, ...manifests];

  const files: SandboxFile[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (files.length >= maxFiles || bytesLeft <= 0) break;
    const path = safePath(candidate);
    if (path === null || seen.has(path)) continue;
    seen.add(path);

    if (listed) {
      const size = listed.get(path);
      if (size === undefined || size > bytesLeft) continue;
    }

    let content: string;
    try {
      content = (await source.readFile(path, { signal })).content;
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof SourceError)) throw error;
      continue;
    }
    if (isProbablyBinary(content)) continue;
    const size = byteLength(content);
    if (size > bytesLeft) continue;

    files.push({ path, content });
    bytesLeft -= size;
  }
  return files;
}

/** One find/replace edit of a workspace file (validated by `validateSandboxPlan`). */
export interface SandboxEdit {
  path: string;
  find: string;
  replace: string;
}

export type ApplyEditsResult =
  | {
      ok: true;
      /** The whole workspace with the edits applied, in the original order. */
      files: SandboxFile[];
      /** Only the files the edits changed, in workspace order (what to write before the fix run). */
      changed: SandboxFile[];
    }
  | { ok: false; reason: string };

/**
 * Number of occurrences of `needle` (non-empty) in `text`, overlapping ones included (`aa` occurs twice in `aaa`, so
 * where to replace would be ambiguous), counting at most `limit`.
 */
function countOccurrences(text: string, needle: string, limit: number): number {
  let count = 0;
  let from = 0;
  while (count < limit) {
    const index = text.indexOf(needle, from);
    if (index === -1) break;
    count++;
    from = index + 1;
  }
  return count;
}

/**
 * Applies `edits` in order to a copy of `files`: each edit names a workspace file by its exact path, and its `find`
 * text must occur exactly once (overlaps count) in that file's current content (after earlier edits); it is replaced
 * literally (no `$` patterns). Fails with a reason, changing nothing, when there are no edits, an edit names a file
 * outside the workspace, or a `find` is empty or occurs zero or several times. Reasons name only workspace paths,
 * never the model's text.
 */
export function applyEdits(files: readonly SandboxFile[], edits: readonly SandboxEdit[]): ApplyEditsResult {
  if (edits.length === 0) return { ok: false, reason: "The plan has no edits to apply." };

  const contents = new Map(files.map((file) => [file.path, file.content]));
  const edited = new Set<string>();
  for (const [index, edit] of edits.entries()) {
    const label = `Edit ${index + 1}`;
    const content = contents.get(edit.path);
    if (content === undefined) return { ok: false, reason: `${label} names a file that is not in the workspace.` };
    if (edit.find.length === 0) return { ok: false, reason: `${label} has no text to find.` };

    const occurrences = countOccurrences(content, edit.find, 2);
    if (occurrences !== 1) {
      return {
        ok: false,
        reason: `${label}: the text to find occurs ${occurrences === 0 ? "nowhere" : "more than once"} in ${
          edit.path
        }; it must occur exactly once.`,
      };
    }
    const at = content.indexOf(edit.find);
    contents.set(edit.path, content.slice(0, at) + edit.replace + content.slice(at + edit.find.length));
    edited.add(edit.path);
  }

  const next = files.map((file) => ({ path: file.path, content: contents.get(file.path) ?? file.content }));
  return { ok: true, files: next, changed: next.filter((file) => edited.has(file.path)) };
}
