/**
 * Dependency-free, in-memory `CodeSource`: files are a plain path -> text map held by the process.
 *
 * Used by tests now and later by demo targets (P2) and eval cases (P3), so it applies the same guards as the
 * GitHub source: every path goes through `normaliseSourcePath`, only listed files are readable, and files over
 * `maxFileBytes` (`too_large`) or that look binary (`binary`) are refused with a `SourceError`.
 *
 * SDK-free (no Node or browser APIs beyond `TextEncoder`), so it runs anywhere core does.
 */
import { DEFAULT_AGENT_LIMITS } from "../agent/types";
import { SourceError } from "../errors";
import { isProbablyBinary, normaliseSourcePath } from "./paths";
import type {
  ChangedFile,
  CodeSource,
  FileContent,
  SourceCallOptions,
  SourceFile,
  SourceInfo,
  SourceKind,
} from "./types";

/** Revision reported by `info().ref` when the caller sets none. */
export const MEMORY_SOURCE_REF = "memory";

export interface MemorySourceOptions {
  /** Source metadata; `label` is required, everything else defaults (`ref: 'memory'`, nulls). */
  info: Partial<SourceInfo> & { label: string };
  /** File contents keyed by repository-relative path. Paths are normalised here; an invalid path throws. */
  files: Record<string, string>;
  /** Files changed by the simulated pull request; null (the default) for a whole-repository target. */
  changedFiles?: ChangedFile[] | null;
  /** Largest file `readFile` returns, in UTF-8 bytes. Defaults to `DEFAULT_AGENT_LIMITS.maxFileBytes`. */
  maxFileBytes?: number;
  /** `kind` of the source and its `info()`. Defaults to `info.kind`, then `'memory'`. */
  kind?: SourceKind;
}

interface StoredFile {
  content: string;
  size: number;
}

const encoder = new TextEncoder();

/** Size of `text` encoded as UTF-8, in bytes (what a git blob of that text would weigh). */
export function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}

function duplicatePath(): SourceError {
  return new SourceError("invalid_path", "The file path is not valid: it appears more than once.");
}

function normaliseChangedFile(file: ChangedFile): ChangedFile {
  return {
    ...file,
    path: normaliseSourcePath(file.path),
    previousPath: file.previousPath === null ? null : normaliseSourcePath(file.previousPath),
  };
}

/**
 * Builds an in-memory `CodeSource`. Throws `SourceError('invalid_path')` when a file or changed-file path is invalid
 * or two file paths normalise to the same path. Every method returns fresh copies, so callers cannot change the
 * source's state, and rejects with `signal.reason` when the given signal is already aborted.
 */
export function createMemorySource(options: MemorySourceOptions): CodeSource {
  const kind: SourceKind = options.kind ?? options.info.kind ?? "memory";
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_AGENT_LIMITS.maxFileBytes;

  const info: SourceInfo = {
    label: options.info.label,
    title: options.info.title ?? null,
    description: options.info.description ?? null,
    ref: options.info.ref ?? MEMORY_SOURCE_REF,
    baseRef: options.info.baseRef ?? null,
    url: options.info.url ?? null,
    kind,
  };

  // A Map, not the caller's object: lookups such as `constructor` or `__proto__` must never hit the prototype.
  const files = new Map<string, StoredFile>();
  for (const [rawPath, content] of Object.entries(options.files)) {
    const path = normaliseSourcePath(rawPath);
    if (files.has(path)) throw duplicatePath();
    files.set(path, { content, size: utf8ByteLength(content) });
  }

  const listing: SourceFile[] = [...files.entries()]
    .map(([path, file]) => ({ path, size: file.size }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const changedFiles = options.changedFiles?.map(normaliseChangedFile) ?? null;

  return {
    kind,

    async info(callOptions?: SourceCallOptions): Promise<SourceInfo> {
      callOptions?.signal?.throwIfAborted();
      return { ...info };
    },

    async changedFiles(callOptions?: SourceCallOptions): Promise<ChangedFile[] | null> {
      callOptions?.signal?.throwIfAborted();
      return changedFiles === null ? null : changedFiles.map((file) => ({ ...file }));
    },

    async listFiles(callOptions?: SourceCallOptions): Promise<SourceFile[]> {
      callOptions?.signal?.throwIfAborted();
      return listing.map((file) => ({ ...file }));
    },

    async readFile(rawPath: string, callOptions?: SourceCallOptions): Promise<FileContent> {
      callOptions?.signal?.throwIfAborted();
      const path = normaliseSourcePath(rawPath);
      const file = files.get(path);
      if (!file) throw new SourceError("not_found", "The file was not found in this source.");
      if (file.size > maxFileBytes) {
        throw new SourceError(
          "too_large",
          `The file is too large to read (${file.size} bytes; the limit is ${maxFileBytes}).`,
        );
      }
      if (isProbablyBinary(file.content)) throw new SourceError("binary");
      return { path, content: file.content, size: file.size };
    },
  };
}
