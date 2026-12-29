/**
 * `CodeSource` over the GitHub REST API for pull request and repository targets.
 *
 * - PR: `pulls.get` (info: head/base sha), `pulls.listFiles` (changed files, page by page up to a cap),
 *   `git.getTree` (recursive, at the head sha) and `repos.getContent` (raw, at the head sha). Fork PRs need nothing
 *   special: GitHub serves a PR's head commit from the base repository, which is the one the target names.
 * - Repo: `repos.get` (description, default branch) and `repos.getCommit` (sha media type) resolve the ref to a
 *   commit sha; tree and contents are then read at that sha. `changedFiles()` is null.
 *
 * Reads are guarded before any request: the path is normalised (`invalid_path`), must be a blob in the tree
 * (`not_found`) and no larger than `maxFileBytes` by its tree size (`too_large`); contents with a NUL byte are
 * refused as `binary`. Every Octokit failure goes through `toSourceError` (generic messages, aborts rethrown), and
 * the caller's signal is passed to every request. Metadata, changed files and the tree are memoised per source
 * (failures are evicted); file contents are memoised by `cachedSource` (src/core/source/cache.ts).
 *
 * With `publicOnly`, the first request of a target also decides whether anything else is read: its answer says whether the
 * repository is public. It is the answer that counts, not the name asked for, because GitHub redirects a renamed or
 * transferred repository. For a pull request that is the base repository: its diff is as public as the page it is on,
 * whatever became of the fork.
 *
 * Only `api.github.com` is contacted: pagination requests explicit page numbers instead of following `link`
 * headers, and the client's base URL is fixed (src/core/github/client.ts).
 */
import { SourceError } from "../errors";
import { utf8ByteLength } from "../source/memory";
import { BINARY_SNIFF_CHARS, isProbablyBinary, normaliseSourcePath } from "../source/paths";
import {
  PATCH_TRUNCATED_MARKER,
  type ChangedFile,
  type ChangedFileStatus,
  type CodeSource,
  type FileContent,
  type GitHubPrTarget,
  type GitHubRepoTarget,
  type GitHubTarget,
  type SourceCallOptions,
  type SourceFile,
  type SourceInfo,
} from "../source/types";
import { type GitHubClient, notFoundError, toSourceError } from "./client";
import { formatTargetLabel } from "./url";

export { PATCH_TRUNCATED_MARKER };

/** Longest patch kept per changed file, in characters (truncation marker included). */
export const MAX_PATCH_CHARS = 20_000;

/** Default cap on the changed files read from a pull request (GitHub itself lists at most 3,000). */
export const DEFAULT_MAX_CHANGED_FILES = 300;

/** Default cap on the blobs listed from a tree. */
export const DEFAULT_MAX_TREE_ENTRIES = 20_000;

/** Largest page `pulls.listFiles` accepts. */
const LIST_FILES_PAGE_SIZE = 100;

/** Git mode of a symbolic link: its blob holds the link target, and GitHub may serve another file's content for it. */
const SYMLINK_MODE = "120000";

export interface GitHubSourceOptions {
  /** Client from `createGitHubClient` (tests pass one built on `createFixtureFetch`). */
  client: GitHubClient;
  /** Largest file `readFile` returns, in bytes; larger files fail with `too_large` before any content request. */
  maxFileBytes: number;
  /** Cap on the changed files read from a pull request. Default `DEFAULT_MAX_CHANGED_FILES` (300). */
  maxChangedFiles?: number;
  /** Cap on the blobs `listFiles` returns (the first ones by path). Default `DEFAULT_MAX_TREE_ENTRIES` (20,000). */
  maxTreeEntries?: number;
  /**
   * Whether `client` sends a token; only picks the wording of error messages. Detected from `client.auth()` when
   * omitted.
   */
  authenticated?: boolean;
  /**
   * Refuse a repository that is not public, before anything but its metadata is read, with the error of one that does not
   * exist. For surfaces that strangers use: the server's token may read more than they may. Default false.
   */
  publicOnly?: boolean;
}

interface TreeIndex {
  files: SourceFile[];
  sizes: Map<string, number>;
}

/** Structural view of the fields that say who can read a repository. */
interface RepoAccessData {
  private?: unknown;
  visibility?: unknown;
}

/** Structural view of the fields read from `pulls.get`. */
interface PullData {
  title?: unknown;
  body?: unknown;
  html_url?: unknown;
  changed_files?: unknown;
  head?: { sha?: unknown };
  base?: { sha?: unknown; repo?: RepoAccessData | null };
}

/** Structural view of the fields read from `pulls.listFiles` items. */
interface PullFileData {
  filename?: unknown;
  previous_filename?: unknown;
  status?: unknown;
  additions?: unknown;
  deletions?: unknown;
  patch?: unknown;
}

/** Structural view of the fields read from `git.getTree` entries. */
interface TreeEntryData {
  path?: unknown;
  mode?: unknown;
  type?: unknown;
  size?: unknown;
}

/** Structural view of the fields read from `repos.get`. */
interface RepoData extends RepoAccessData {
  description?: unknown;
  default_branch?: unknown;
  html_url?: unknown;
}

function unexpectedResponse(): SourceError {
  return new SourceError("unavailable", "GitHub returned an unexpected response.", { retryable: false });
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function requiredString(value: unknown): string {
  if (typeof value !== "string" || value === "") throw unexpectedResponse();
  return value;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function wholeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** Normalised path, or null when GitHub reports a path `normaliseSourcePath` rejects (it can never be read). */
function safePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return normaliseSourcePath(value);
  } catch {
    return null;
  }
}

function positiveInt(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** `public` only when GitHub says so in every field it sends; an `internal` repository is not. */
function visibilityOf(repo: RepoAccessData | null | undefined): "public" | "private" {
  const isPublic = repo?.private === false && (repo.visibility === undefined || repo.visibility === "public");
  return isPublic ? "public" : "private";
}

/** Maps GitHub's file status (`added`, `removed`, `modified`, `renamed`, `copied`, `changed`, `unchanged`). */
export function mapChangedFileStatus(status: unknown): ChangedFileStatus {
  switch (status) {
    case "added":
    case "modified":
    case "removed":
    case "renamed":
      return status;
    default:
      return "other";
  }
}

/**
 * Cuts a patch longer than `MAX_PATCH_CHARS` at the last line break that leaves room for a final
 * `PATCH_TRUNCATED_MARKER` line, so the result (marker included) never exceeds `MAX_PATCH_CHARS`.
 */
export function truncatePatch(patch: string): string {
  if (patch.length <= MAX_PATCH_CHARS) return patch;
  const room = MAX_PATCH_CHARS - PATCH_TRUNCATED_MARKER.length - 1;
  let kept = patch.slice(0, room);
  const lastBreak = kept.lastIndexOf("\n");
  if (lastBreak > 0) kept = kept.slice(0, lastBreak);
  return `${kept}\n${PATCH_TRUNCATED_MARKER}`;
}

function toChangedFile(file: PullFileData): ChangedFile | null {
  const path = safePath(file.filename);
  if (path === null) return null;
  const status = mapChangedFileStatus(file.status);
  return {
    path,
    previousPath: status === "renamed" ? safePath(file.previous_filename) : null,
    status,
    additions: count(file.additions),
    deletions: count(file.deletions),
    patch: typeof file.patch === "string" ? truncatePatch(file.patch) : null,
  };
}

function byPath(a: SourceFile, b: SourceFile): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** Blobs of a recursive tree (no directories, submodules or symlinks), valid paths only, sorted and capped. */
function indexTree(entries: unknown, maxEntries: number): TreeIndex {
  if (!Array.isArray(entries)) throw unexpectedResponse();
  const sizes = new Map<string, number>();
  for (const entry of entries as TreeEntryData[]) {
    if (entry?.type !== "blob" || entry.mode === SYMLINK_MODE) continue;
    const path = safePath(entry.path);
    if (path === null || sizes.has(path)) continue;
    sizes.set(path, count(entry.size));
  }
  const files = [...sizes.entries()].map(([path, size]) => ({ path, size })).sort(byPath).slice(0, maxEntries);
  return { files, sizes: new Map(files.map((file) => [file.path, file.size])) };
}

/** True when one of the first `BINARY_SNIFF_CHARS` bytes is NUL. */
function hasNulByte(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, BINARY_SNIFF_CHARS);
  for (let i = 0; i < end; i++) if (bytes[i] === 0) return true;
  return false;
}

/** Text of a raw `repos.getContent` response: Octokit returns a string for text content types, else bytes. */
function decodeRawContent(data: unknown): string {
  if (typeof data === "string") return data;
  let bytes: Uint8Array;
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else if (data instanceof Uint8Array) bytes = data;
  else throw unexpectedResponse();
  if (hasNulByte(bytes)) throw new SourceError("binary");
  return new TextDecoder("utf-8").decode(bytes);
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

/**
 * Builds a `CodeSource` for a GitHub pull request or repository target. No request is made until a method is
 * called. Every method rejects with `signal.reason` when the given signal is aborted, and with `SourceError`
 * for every other failure.
 */
export function createGitHubSource(target: GitHubTarget, options: GitHubSourceOptions): CodeSource {
  const { client, maxFileBytes, publicOnly = false } = options;
  const maxChangedFiles = positiveInt(options.maxChangedFiles, DEFAULT_MAX_CHANGED_FILES);
  const maxTreeEntries = positiveInt(options.maxTreeEntries, DEFAULT_MAX_TREE_ENTRIES);
  const { owner, repo } = target;

  const isAuthenticated = memoise(async (): Promise<boolean> => {
    if (options.authenticated !== undefined) return options.authenticated;
    try {
      const auth = (await client.auth()) as { type?: unknown } | null;
      return auth?.type !== "unauthenticated";
    } catch {
      return false;
    }
  });

  /** Runs one Octokit request with the caller's signal and maps its failure through `toSourceError`. */
  async function github<T>(
    signal: AbortSignal | undefined,
    request: (requestOptions: { signal?: AbortSignal }) => Promise<T>,
  ): Promise<T> {
    try {
      return await request({ signal });
    } catch (e) {
      const authenticated = await isAuthenticated();
      throw toSourceError(e, { authenticated, signal });
    }
  }

  /** The first request of a target. With `publicOnly`, a refusal must not say more than a 404 would. */
  const firstRequest: typeof github = async (signal, request) => {
    try {
      return await github(signal, request);
    } catch (error) {
      // GitHub answers 403, not 404, for a private repository behind single sign-on.
      const forbidden = error instanceof SourceError && error.kind === "auth" && error.status === 403;
      if (publicOnly && forbidden) throw notFoundError({ authenticated: await isAuthenticated() });
      throw error;
    }
  };

  async function checkVisibility(repository: RepoAccessData | null | undefined): Promise<"public" | "private"> {
    const visibility = visibilityOf(repository);
    if (publicOnly && visibility !== "public") throw notFoundError({ authenticated: await isAuthenticated() });
    return visibility;
  }

  async function loadPullInfo(pr: GitHubPrTarget, signal: AbortSignal | undefined): Promise<SourceInfo> {
    const { data } = await firstRequest(signal, (request) =>
      client.pulls.get({ owner, repo, pull_number: pr.number, request }),
    );
    const pull = data as PullData;
    const visibility = await checkVisibility(pull.base?.repo);
    const changedFileCount = wholeNumber(pull.changed_files);
    return {
      kind: "github_pr",
      label: formatTargetLabel(pr),
      title: stringOrNull(pull.title),
      description: stringOrNull(pull.body),
      ref: requiredString(pull.head?.sha),
      baseRef: stringOrNull(pull.base?.sha),
      url: stringOrNull(pull.html_url),
      visibility,
      ...(changedFileCount === null ? {} : { changedFileCount }),
    };
  }

  async function loadRepoInfo(repoTarget: GitHubRepoTarget, signal: AbortSignal | undefined): Promise<SourceInfo> {
    const { data } = await firstRequest(signal, (request) => client.repos.get({ owner, repo, request }));
    const repoData = data as RepoData;
    const visibility = await checkVisibility(repoData);
    const ref = repoTarget.ref ?? requiredString(repoData.default_branch);
    const commit = await github(signal, (request) =>
      client.repos.getCommit({ owner, repo, ref, mediaType: { format: "sha" }, request }),
    );
    // The sha media type answers with the bare sha as text; accept a full commit object too.
    const body = commit.data as unknown;
    const sha = typeof body === "string" ? body.trim() : (body as { sha?: unknown } | null)?.sha;
    return {
      kind: "github_repo",
      label: formatTargetLabel(repoTarget),
      title: null,
      description: stringOrNull(repoData.description),
      ref: requiredString(sha),
      baseRef: null,
      url: stringOrNull(repoData.html_url),
      visibility,
    };
  }

  const loadInfo = memoise(
    (signal): Promise<SourceInfo> =>
      target.kind === "github_pr" ? loadPullInfo(target, signal) : loadRepoInfo(target, signal),
  );

  const loadChangedFiles = memoise(async (signal): Promise<ChangedFile[] | null> => {
    if (target.kind !== "github_pr") return null;
    if (publicOnly) await loadInfo(signal);
    const perPage = Math.min(LIST_FILES_PAGE_SIZE, maxChangedFiles);
    const files: ChangedFile[] = [];
    let seen = 0;
    for (let page = 1; seen < maxChangedFiles; page++) {
      const { data } = await github(signal, (request) =>
        client.pulls.listFiles({ owner, repo, pull_number: target.number, per_page: perPage, page, request }),
      );
      if (!Array.isArray(data)) throw unexpectedResponse();
      for (const item of (data as PullFileData[]).slice(0, maxChangedFiles - seen)) {
        const file = toChangedFile(item);
        if (file !== null) files.push(file);
      }
      seen += data.length;
      if (data.length < perPage) break;
    }
    return files;
  });

  const loadTree = memoise(async (signal): Promise<TreeIndex> => {
    const { ref } = await loadInfo(signal);
    const { data } = await github(signal, (request) =>
      client.git.getTree({ owner, repo, tree_sha: ref, recursive: "true", request }),
    );
    // A `truncated` tree (over GitHub's 100,000-entry / 7 MB limit) is accepted: its listed blobs are still real.
    return indexTree((data as { tree?: unknown }).tree, maxTreeEntries);
  });

  return {
    kind: target.kind,

    async info(callOptions?: SourceCallOptions): Promise<SourceInfo> {
      callOptions?.signal?.throwIfAborted();
      return { ...(await loadInfo(callOptions?.signal)) };
    },

    async changedFiles(callOptions?: SourceCallOptions): Promise<ChangedFile[] | null> {
      callOptions?.signal?.throwIfAborted();
      const files = await loadChangedFiles(callOptions?.signal);
      return files === null ? null : files.map((file) => ({ ...file }));
    },

    async listFiles(callOptions?: SourceCallOptions): Promise<SourceFile[]> {
      callOptions?.signal?.throwIfAborted();
      const tree = await loadTree(callOptions?.signal);
      return tree.files.map((file) => ({ ...file }));
    },

    async readFile(rawPath: string, callOptions?: SourceCallOptions): Promise<FileContent> {
      const signal = callOptions?.signal;
      signal?.throwIfAborted();
      const path = normaliseSourcePath(rawPath);
      const tree = await loadTree(signal);
      const size = tree.sizes.get(path);
      if (size === undefined) throw new SourceError("not_found", "The file was not found in this source.");
      if (size > maxFileBytes) {
        throw new SourceError(
          "too_large",
          `The file is too large to read (${size} bytes; the limit is ${maxFileBytes}).`,
        );
      }
      const { ref } = await loadInfo(signal);
      const { data } = await github(signal, (request) =>
        client.repos.getContent({ owner, repo, path, ref, mediaType: { format: "raw" }, request }),
      );
      const content = decodeRawContent(data);
      // The tree size is checked above; this re-check guards against content that differs from the listed blob.
      const actualSize = utf8ByteLength(content);
      if (actualSize > maxFileBytes) {
        throw new SourceError(
          "too_large",
          `The file is too large to read (${actualSize} bytes; the limit is ${maxFileBytes}).`,
        );
      }
      if (isProbablyBinary(content)) throw new SourceError("binary");
      return { path, content, size };
    },
  };
}
