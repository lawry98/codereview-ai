/**
 * `CodeSource` over a local directory (a project folder or a git working tree), for the CLI (P5-plan-01).
 *
 * Node-only (`node:fs/promises`, `node:path`) and deliberately NOT exported from the core barrel: only `src/cli/`
 * imports it. `local` is a source kind, never a `ReviewTarget`, so no web, MCP or webhook input can reach the
 * filesystem. The review covers the whole tree (`changedFiles` is null); no git subprocess runs, because a
 * repository-local git config can make git execute commands.
 *
 * The directory is untrusted, so the source applies the same guards as the GitHub source and a few more:
 * - The root is resolved once with `realpath` and must be a directory. Errors never contain a path, and the label is
 *   the directory's base name, never an absolute path.
 * - `listFiles` walks the tree with `readdir` / `lstat` in sorted order. Symbolic links (to files or directories) and
 *   special files (FIFOs, sockets, devices) are skipped and never followed (a directory that is no longer its own
 *   `realpath` when read is dropped). `.git` entries (any letter case, any type) and the heavy or generated
 *   directories in `LOCAL_IGNORED_DIRS` are skipped at any depth, as are names `normaliseSourcePath` rejects. The walk
 *   stops at `maxFiles` files, `maxDepth` directory levels and `maxEntries` directory entries examined.
 * - A local review sends file contents to the chosen AI provider, so common secret files are never listed (or read):
 *   `.env` / `.env.*`, the credential files in `LOCAL_SECRET_FILES` (registry and login tokens, saved git credentials,
 *   private SSH keys) and names ending in `LOCAL_SECRET_EXTENSIONS` (private keys and certificate bundles). Templates
 *   (`LOCAL_TEMPLATE_SUFFIXES`: `.env.example`, `.npmrc.sample`, ...) are listed.
 * - `readFile` serves listed paths only and checks them again at read time: the joined path must be its own
 *   `realpath` (no file or directory component swapped for a symlink since listing), a regular file, and the same
 *   file once opened (`O_NOFOLLOW`, plus `O_NONBLOCK` so a swapped-in FIFO cannot block). At most `maxFileBytes + 1`
 *   bytes are read; NUL bytes, invalid UTF-8 and `isProbablyBinary` text are refused as `binary`.
 */
import type { Dirent, Stats } from "node:fs";
import { constants, type FileHandle, lstat, open, readdir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";

import { DEFAULT_AGENT_LIMITS } from "../agent/types";
import { SourceError } from "../errors";
import { BINARY_SNIFF_CHARS, isProbablyBinary, normaliseSourcePath } from "./paths";
import type { ChangedFile, CodeSource, FileContent, SourceCallOptions, SourceFile, SourceInfo } from "./types";

/** Revision reported by `info().ref`: the files as they are on disk now. */
export const LOCAL_SOURCE_REF = "working-tree";

/** Default for `maxFiles`: most files listed (the first ones in sorted path order). */
export const LOCAL_MAX_FILES = 5_000;

/** Default for `maxDepth`: deepest directory level entered (the root is level 0). */
export const LOCAL_MAX_DEPTH = 32;

/** Default for `maxEntries`: most directory entries the walk examines before it stops. */
export const LOCAL_MAX_ENTRIES = 100_000;

/**
 * Directory names skipped at any depth: version control, dependencies, build output, virtual environments and
 * caches. `.git` is matched in any letter case and whatever its type (a worktree's `.git` file holds a host path).
 */
export const LOCAL_IGNORED_DIRS = [
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "out",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
  ".turbo",
  ".cache",
] as const;

/**
 * `.env.*` files that are templates, not secrets, so they are listed. Every other `.env` / `.env.*` is skipped. These
 * are the `.env` cases of `LOCAL_TEMPLATE_SUFFIXES`, which apply to every secret-file name.
 */
export const LOCAL_ENV_TEMPLATE_FILES = [".env.example", ".env.sample", ".env.template"] as const;

/**
 * File names (any letter case, at any depth) that commonly hold credentials in a working tree and are skipped like
 * `.env`: npm and PyPI registry tokens, `.netrc` logins, saved git credentials and the default OpenSSH private-key
 * names (no extension; public keys such as `id_rsa.pub` are listed).
 */
export const LOCAL_SECRET_FILES = [
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".git-credentials",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_ecdsa_sk",
  "id_ed25519_sk",
] as const;

/** File-name endings (any letter case) of private keys and certificate bundles, skipped: `tls.key`, `cert.pem`, ... */
export const LOCAL_SECRET_EXTENSIONS = [".pem", ".key", ".p12", ".pfx"] as const;

/**
 * File-name endings (any letter case) that mark a template rather than a secret: a name that would be skipped as a
 * secret file is listed when it ends with one of these (`.env.example`, `.npmrc.sample`, `server.key.template`).
 */
export const LOCAL_TEMPLATE_SUFFIXES = [".example", ".sample", ".template"] as const;

export interface LocalSourceOptions {
  /** Largest file `readFile` returns, in bytes (usually `AgentLimits.maxFileBytes`). Invalid -> the agent default. */
  maxFileBytes: number;
  /** Most files listed, a positive integer. Defaults to `LOCAL_MAX_FILES`. */
  maxFiles?: number;
  /** Deepest directory level entered (root = 0), a non-negative integer. Defaults to `LOCAL_MAX_DEPTH`. */
  maxDepth?: number;
  /** Most directory entries examined by the walk, a positive integer. Defaults to `LOCAL_MAX_ENTRIES`. */
  maxEntries?: number;
}

const IGNORED_DIRS: ReadonlySet<string> = new Set(LOCAL_IGNORED_DIRS);
const SECRET_FILES: ReadonlySet<string> = new Set(LOCAL_SECRET_FILES);

// `O_NOFOLLOW` / `O_NONBLOCK` are undefined on Windows; there the realpath and file-identity checks still apply.
const optionalConstants = constants as Partial<typeof constants>;
const OPEN_FLAGS = constants.O_RDONLY | (optionalConstants.O_NOFOLLOW ?? 0) | (optionalConstants.O_NONBLOCK ?? 0);

const READ_CHUNK_BYTES = 64 * 1024;

const utf8 = new TextDecoder("utf-8", { fatal: true });

const DIRECTORY_NOT_FOUND = "The directory was not found.";
const FILE_NOT_FOUND = "The file was not found in this source.";

function directoryNotFound(): SourceError {
  return new SourceError("not_found", DIRECTORY_NOT_FOUND);
}

function fileNotFound(): SourceError {
  return new SourceError("not_found", FILE_NOT_FOUND);
}

function changedSinceListing(): SourceError {
  return new SourceError(
    "invalid_path",
    "The file path is not valid: it no longer leads to the listed regular file (symbolic links are never followed).",
  );
}

function tooLarge(detail: string, maxFileBytes: number): SourceError {
  return new SourceError("too_large", `The file is too large to read (${detail}; the limit is ${maxFileBytes}).`);
}

/**
 * Maps a filesystem failure to a `SourceError` with a fixed message. The original error is not attached as `cause`:
 * Node's fs messages contain the absolute path.
 */
function fsFailure(error: unknown): SourceError {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return fileNotFound();
  // ELOOP: a symlink met with O_NOFOLLOW (Linux, macOS) or a loop; EMLINK: O_NOFOLLOW on FreeBSD.
  if (code === "ELOOP" || code === "EMLINK") return changedSinceListing();
  return new SourceError("unavailable", "The file could not be read.", { retryable: false });
}

/** Rethrows an abort or a `SourceError` as is; maps anything else through `fsFailure`. */
function rethrow(error: unknown, signal: AbortSignal | undefined): never {
  signal?.throwIfAborted();
  if (error instanceof SourceError) throw error;
  throw fsFailure(error);
}

function positiveInt(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback;
}

function nonNegativeInt(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value >= 0 ? value : fallback;
}

function byteLimit(value: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : DEFAULT_AGENT_LIMITS.maxFileBytes;
}

/** Memoises an async loader; a rejected load is forgotten so the next call retries. */
function memoise<T>(load: (signal: AbortSignal | undefined) => Promise<T>): (signal?: AbortSignal) => Promise<T> {
  let pending: Promise<T> | null = null;
  return (signal) => {
    if (pending === null) {
      const attempt = load(signal);
      pending = attempt;
      attempt.catch(() => {
        if (pending === attempt) pending = null;
      });
    }
    return pending;
  };
}

/** Replaces C0/C1 control characters, so a directory name cannot break a line or drive a terminal. */
function printableName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "\uFFFD");
}

function isGitEntry(name: string): boolean {
  return name.toLowerCase() === ".git";
}

/**
 * True for a file name that commonly holds credentials (`.env` / `.env.*`, `LOCAL_SECRET_FILES`, a
 * `LOCAL_SECRET_EXTENSIONS` ending), in any letter case, unless it ends with a `LOCAL_TEMPLATE_SUFFIXES` suffix.
 */
function isSecretFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (LOCAL_TEMPLATE_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return false;
  if (lower === ".env" || lower.startsWith(".env.") || SECRET_FILES.has(lower)) return true;
  return LOCAL_SECRET_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** UTF-16 code-unit order, the same order the GitHub and memory sources sort paths in. */
function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True when one of the first `BINARY_SNIFF_CHARS` bytes is NUL. */
function hasNulByte(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, BINARY_SNIFF_CHARS);
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return true;
  return false;
}

interface WalkLimits {
  maxFiles: number;
  maxDepth: number;
  maxEntries: number;
}

interface LocalIndex {
  files: SourceFile[];
  sizes: Map<string, number>;
}

/**
 * Lists regular files under `realRoot` in sorted path order. Entries of one directory are sorted by name, with `/`
 * appended to directory names, so a depth-first walk emits paths in exactly the order a full sort would (`a-b` <
 * `a.c` < `a/x`): stopping at a cap keeps the first files in sorted order, on every platform.
 */
async function walkTree(realRoot: string, limits: WalkLimits, signal: AbortSignal | undefined): Promise<LocalIndex> {
  const files: SourceFile[] = [];
  let examined = 0;

  const capped = (): boolean => files.length >= limits.maxFiles || examined >= limits.maxEntries;

  async function visit(dir: string, prefix: string, depth: number): Promise<void> {
    signal?.throwIfAborted();
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
      // `readdir` follows symlinks: a directory swapped for one since its `lstat` is dropped, names and all.
      if ((await realpath(dir)) !== dir) throw new Error("directory changed during the walk");
    } catch {
      // The root must be readable; an unreadable subdirectory is skipped like any other unlistable entry.
      if (depth === 0) throw new SourceError("unavailable", "The directory could not be read.", { retryable: false });
      return;
    }
    signal?.throwIfAborted();

    const sorted = entries
      .map((entry) => ({ entry, key: entry.isDirectory() ? `${entry.name}/` : entry.name }))
      .sort((a, b) => compareKeys(a.key, b.key));

    for (const { entry } of sorted) {
      if (capped()) return;
      examined += 1;
      const name = entry.name;
      // Symlinks are never followed; special files have no reviewable text; `.git` may hold credentials.
      if (isGitEntry(name) || entry.isSymbolicLink()) continue;
      const isDirectory = entry.isDirectory();
      if (!isDirectory && !entry.isFile()) continue;
      if (isDirectory && (IGNORED_DIRS.has(name) || depth + 1 > limits.maxDepth)) continue;
      // Secret files are never listed, so `readFile` (listed paths only) cannot send them to the provider either.
      if (!isDirectory && isSecretFile(name)) continue;

      const relative = prefix === "" ? name : `${prefix}/${name}`;
      let path: string;
      try {
        path = normaliseSourcePath(relative);
      } catch {
        continue;
      }
      // A single readdir name never normalises to something else; refuse it rather than reason about it.
      if (path !== relative) continue;

      const absolute = join(dir, name);
      let stats: Stats;
      try {
        stats = await lstat(absolute);
      } catch {
        continue; // removed since readdir, or a name the platform cannot round-trip
      }
      signal?.throwIfAborted();

      // `lstat` is authoritative: an entry whose type changed since readdir (e.g. now a symlink) is skipped.
      if (isDirectory) {
        if (stats.isDirectory()) await visit(absolute, path, depth + 1);
      } else if (stats.isFile()) {
        files.push({ path, size: stats.size });
      }
    }
  }

  await visit(realRoot, "", 0);
  return { files, sizes: new Map(files.map((file) => [file.path, file.size])) };
}

/** Reads at most `limit` bytes from the handle's current position. */
async function readAtMost(handle: FileHandle, limit: number, signal: AbortSignal | undefined): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < limit) {
    signal?.throwIfAborted();
    const chunk = new Uint8Array(Math.min(READ_CHUNK_BYTES, limit - total));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
    if (bytesRead === 0) break;
    chunks.push(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    total += bytesRead;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * Reads the listed file at `path` (normalised) under `realRoot`, re-checking that it is still a regular file
 * reached without any symlink. Returns at most `maxFileBytes + 1` bytes.
 */
async function readListedFile(
  realRoot: string,
  path: string,
  maxFileBytes: number,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  const expected = join(realRoot, ...path.split("/"));
  try {
    // Every component of `expected` is a real directory or the file itself only if realpath changes nothing.
    if ((await realpath(expected)) !== expected) throw changedSinceListing();
    signal?.throwIfAborted();
    const before = await lstat(expected);
    if (!before.isFile()) throw changedSinceListing();
    if (before.size > maxFileBytes) throw tooLarge(`${before.size} bytes`, maxFileBytes);
    signal?.throwIfAborted();

    const handle = await open(expected, OPEN_FLAGS);
    try {
      const opened = await handle.stat();
      // The same regular file that was checked above, not one swapped in between the check and the open.
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw changedSinceListing();
      if (opened.size > maxFileBytes) throw tooLarge(`${opened.size} bytes`, maxFileBytes);
      return await readAtMost(handle, maxFileBytes + 1, signal);
    } finally {
      await handle.close().catch(() => undefined);
    }
  } catch (error) {
    return rethrow(error, signal);
  }
}

/**
 * Builds a `CodeSource` of kind `local` over the directory `root` (absolute, or relative to `process.cwd()`). No
 * filesystem call is made until a method is called. `info`, `listFiles` and `readFile` reject with
 * `SourceError('not_found', 'The directory was not found.')` when the root's realpath is missing or not a
 * directory; every method rejects with `signal.reason` when the given signal is aborted, and with a `SourceError`
 * carrying a fixed message (never a path) for every other failure.
 */
export function createLocalSource(root: string, options: LocalSourceOptions): CodeSource {
  const maxFileBytes = byteLimit(options.maxFileBytes);
  const limits: WalkLimits = {
    maxFiles: positiveInt(options.maxFiles, LOCAL_MAX_FILES),
    maxDepth: nonNegativeInt(options.maxDepth, LOCAL_MAX_DEPTH),
    maxEntries: positiveInt(options.maxEntries, LOCAL_MAX_ENTRIES),
  };

  const loadRoot = memoise(async (): Promise<string> => {
    if (typeof root !== "string" || root.length === 0) throw directoryNotFound();
    try {
      const real = await realpath(root);
      if (!(await lstat(real)).isDirectory()) throw directoryNotFound();
      return real;
    } catch {
      throw directoryNotFound();
    }
  });

  const loadIndex = memoise(async (signal): Promise<LocalIndex> => walkTree(await loadRoot(signal), limits, signal));

  return {
    kind: "local",

    async info(callOptions?: SourceCallOptions): Promise<SourceInfo> {
      const signal = callOptions?.signal;
      signal?.throwIfAborted();
      const realRoot = await loadRoot(signal);
      signal?.throwIfAborted();
      return {
        kind: "local",
        label: printableName(basename(realRoot)) || "local",
        title: null,
        description: null,
        ref: LOCAL_SOURCE_REF,
        baseRef: null,
        url: null,
      };
    },

    async changedFiles(callOptions?: SourceCallOptions): Promise<ChangedFile[] | null> {
      callOptions?.signal?.throwIfAborted();
      return null;
    },

    async listFiles(callOptions?: SourceCallOptions): Promise<SourceFile[]> {
      const signal = callOptions?.signal;
      signal?.throwIfAborted();
      const index = await loadIndex(signal);
      signal?.throwIfAborted();
      return index.files.map((file) => ({ ...file }));
    },

    async readFile(rawPath: string, callOptions?: SourceCallOptions): Promise<FileContent> {
      const signal = callOptions?.signal;
      signal?.throwIfAborted();
      const path = normaliseSourcePath(rawPath);
      const realRoot = await loadRoot(signal);
      const index = await loadIndex(signal);
      signal?.throwIfAborted();

      const listedSize = index.sizes.get(path);
      if (listedSize === undefined) throw fileNotFound();
      if (listedSize > maxFileBytes) throw tooLarge(`${listedSize} bytes`, maxFileBytes);

      const bytes = await readListedFile(realRoot, path, maxFileBytes, signal);
      if (bytes.length > maxFileBytes) throw tooLarge(`more than ${maxFileBytes} bytes`, maxFileBytes);
      if (hasNulByte(bytes)) throw new SourceError("binary");
      let content: string;
      try {
        content = utf8.decode(bytes);
      } catch {
        throw new SourceError("binary");
      }
      if (isProbablyBinary(content)) throw new SourceError("binary");
      return { path, content, size: bytes.length };
    },
  };
}
