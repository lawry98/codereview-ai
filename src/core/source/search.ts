/**
 * Bounded, literal code search over any `CodeSource` (backs the agent's `search_code` tool).
 *
 * The query comes from the model, so it is never compiled as a regular expression: matching is a case-insensitive
 * substring test per line. Work is bounded by `maxSearchFiles` file reads, `maxFileBytes` per file (checked from the
 * listed size, before reading) and `maxMatches` results. Only paths the source lists are read. Reads refused by the
 * run's file-read budget (`cachedSource`'s `maxFileReads`) are counted in `filesOverBudget`, so callers can say so.
 */
import { InputError, SourceError } from "../errors";
import { isFileReadBudgetError } from "./cache";
import { isPathWithin, isProbablyBinary, isSearchablePath, normaliseSourcePath } from "./paths";
import type { CodeSource, FileContent, SourceFile } from "./types";

export const MIN_SEARCH_QUERY_CHARS = 2;
export const MAX_SEARCH_QUERY_CHARS = 200;
/** Matches returned when the caller sets no `maxMatches`. */
export const DEFAULT_MAX_SEARCH_MATCHES = 50;
/** Longest `text` of a match; longer lines are cut to a window around the match. */
export const MAX_MATCH_TEXT_CHARS = 200;
/** Files read at once. Results are still consumed in scan order, so output does not depend on timing. */
export const SEARCH_READ_CONCURRENCY = 6;

export interface SearchRequest {
  /** Literal text to find (trimmed; 2..200 chars). */
  query: string;
  /** Normalised-on-entry directory or file to search under; null or omitted searches the whole source. */
  path?: string | null;
}

export interface SearchLimits {
  /** Most files read by one search (text, binary and unreadable files all count). */
  maxSearchFiles: number;
  /** Files whose listed size is above this are skipped without being read. */
  maxFileBytes: number;
  /** Most matches returned. Defaults to `DEFAULT_MAX_SEARCH_MATCHES`. */
  maxMatches?: number;
  signal?: AbortSignal;
}

export interface SearchMatch {
  path: string;
  /** 1-based line number. */
  line: number;
  /** The line, trimmed, at most `MAX_MATCH_TEXT_CHARS` chars. Untrusted. */
  text: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  /** Text files read and searched. */
  filesScanned: number;
  /** Files under `path` skipped: not searchable by path, over `maxFileBytes`, binary, or unreadable. */
  filesSkipped: number;
  /**
   * Files left unread because the run's file-read budget is used up (`FileReadBudgetError`); not in `filesSkipped`.
   * Files already read earlier in the run are still searched (cache hits are free).
   */
  filesOverBudget: number;
  /** True when more matches exist than returned, or files were left unread because of `maxSearchFiles`. */
  truncated: boolean;
}

/** Validates and trims a search query; throws `InputError` when it is not 2..200 chars. */
export function normaliseSearchQuery(query: string): string {
  const trimmed = typeof query === "string" ? query.trim() : "";
  if (trimmed.length < MIN_SEARCH_QUERY_CHARS || trimmed.length > MAX_SEARCH_QUERY_CHARS) {
    throw new InputError(
      `The search query must be ${MIN_SEARCH_QUERY_CHARS} to ${MAX_SEARCH_QUERY_CHARS} characters long.`,
    );
  }
  return trimmed;
}

/** The trimmed line, cut to a `MAX_MATCH_TEXT_CHARS` window that keeps the match visible ("…" marks cuts). */
function excerpt(line: string, needle: string): string {
  const text = line.trim();
  if (text.length <= MAX_MATCH_TEXT_CHARS) return text;
  const at = Math.max(0, text.toLowerCase().indexOf(needle));
  const start = Math.min(Math.max(0, at - 40), text.length - MAX_MATCH_TEXT_CHARS);
  let window = text.slice(start, start + MAX_MATCH_TEXT_CHARS);
  if (start > 0) window = `…${window.slice(1)}`;
  if (start + MAX_MATCH_TEXT_CHARS < text.length) window = `${window.slice(0, -1)}…`;
  return window;
}

type ReadOutcome = { ok: true; file: FileContent } | { ok: false; error: unknown };

/**
 * Orders the files to scan: changed files (in the source's order, removed ones excluded) first, then the rest by
 * path. Only listed files are candidates, so a changed path missing from the listing is never read.
 */
function scanOrder(listed: SourceFile[], changedPaths: string[]): SourceFile[] {
  const byPath = new Map(listed.map((file) => [file.path, file]));
  const ordered: SourceFile[] = [];
  const seen = new Set<string>();
  for (const path of changedPaths) {
    const file = byPath.get(path);
    if (file && !seen.has(path)) {
      ordered.push(file);
      seen.add(path);
    }
  }
  const rest = listed
    .filter((file) => !seen.has(file.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return ordered.concat(rest);
}

/**
 * Searches `source` for `query`. Throws `InputError` for a bad query and `SourceError('invalid_path')` for a bad
 * `path`; errors from `info`-level calls (`listFiles`, `changedFiles`) propagate. A `SourceError` reading one file
 * skips that file (a refused read over the file-read budget counts in `filesOverBudget`; the scan goes on, since
 * cached files are still readable); any other error (including an abort) rejects the search.
 */
export async function searchSource(
  source: CodeSource,
  request: SearchRequest,
  limits: SearchLimits,
): Promise<SearchResult> {
  const query = normaliseSearchQuery(request.query);
  const needle = query.toLowerCase();
  const prefix = request.path == null ? null : normaliseSourcePath(request.path);
  const maxMatches = limits.maxMatches ?? DEFAULT_MAX_SEARCH_MATCHES;
  const maxReads = Math.max(0, limits.maxSearchFiles || 0);
  const signal = limits.signal;
  signal?.throwIfAborted();

  const [listed, changed] = await Promise.all([source.listFiles({ signal }), source.changedFiles({ signal })]);
  const changedPaths = (changed ?? []).filter((file) => file.status !== "removed").map((file) => file.path);

  let filesSkipped = 0;
  const toRead: SourceFile[] = [];
  for (const file of scanOrder(listed, changedPaths)) {
    if (prefix !== null && !isPathWithin(file.path, prefix)) continue;
    if (!isSearchablePath(file.path) || file.size > limits.maxFileBytes) filesSkipped++;
    else toRead.push(file);
  }

  const matches: SearchMatch[] = [];
  let filesScanned = 0;
  let filesOverBudget = 0;
  let truncated = false;
  let next = 0;

  /** Searches one text file; returns false once a match beyond `maxMatches` shows the results are truncated. */
  const searchFile = (file: FileContent): boolean => {
    const lines = file.content.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index].endsWith("\r") ? lines[index].slice(0, -1) : lines[index];
      if (!line.toLowerCase().includes(needle)) continue;
      if (matches.length >= maxMatches) return false;
      matches.push({ path: file.path, line: index + 1, text: excerpt(line, needle) });
    }
    return true;
  };

  while (next < toRead.length && !truncated) {
    if (next >= maxReads) {
      truncated = true;
      break;
    }
    signal?.throwIfAborted();
    const batch = toRead.slice(next, Math.min(next + SEARCH_READ_CONCURRENCY, maxReads));
    next += batch.length;
    const outcomes = await Promise.all(
      batch.map(
        (file): Promise<ReadOutcome> =>
          source.readFile(file.path, { signal }).then(
            (content) => ({ ok: true, file: content }),
            (error: unknown) => ({ ok: false, error }),
          ),
      ),
    );

    for (const outcome of outcomes) {
      if (!outcome.ok) {
        signal?.throwIfAborted();
        if (!(outcome.error instanceof SourceError)) throw outcome.error;
        if (isFileReadBudgetError(outcome.error)) filesOverBudget++;
        else filesSkipped++;
      } else if (isProbablyBinary(outcome.file.content)) {
        filesSkipped++;
      } else {
        filesScanned++;
        if (!searchFile(outcome.file)) {
          truncated = true;
          break;
        }
      }
    }
  }

  return { matches, filesScanned, filesSkipped, filesOverBudget, truncated };
}
