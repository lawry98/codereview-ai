/**
 * Review targets and the `CodeSource` contract every source (GitHub, memory, demo, local) implements.
 *
 * Zod schemas and types only: this module is SDK-free so client components may import it directly
 * (`@/core/source/types`). The agent tools, search and the web UI depend only on these shapes, never on a
 * concrete source.
 *
 * Everything a source returns (file names, contents, patches, PR titles and descriptions) is untrusted input:
 * consumers must fence it before it reaches a model (see `src/core/untrusted.ts`).
 */
import { z } from "zod";

/** GitHub user/organisation name: alphanumerics and single-character hyphens, 1..39 chars, no leading hyphen. */
export const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** Links to GitHub are shown to people, so nothing else may stand in their place. */
export const GitHubUrlSchema = z.url().startsWith("https://github.com/").max(2_000);

/** GitHub repository name, 1..100 chars. `.` and `..` match the charset but are rejected separately. */
export const GITHUB_REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

/** Largest pull request number accepted (GitHub stores issue numbers as signed 32-bit integers). */
export const MAX_PR_NUMBER = 2_147_483_647;

/** Longest git ref (branch, tag or commit sha) accepted in a target. */
export const MAX_GIT_REF_LENGTH = 255;

/** True for a valid GitHub repository name (`GITHUB_REPO_PATTERN`, and not `.` or `..`). */
export function isValidGitHubRepoName(name: string): boolean {
  return GITHUB_REPO_PATTERN.test(name) && name !== "." && name !== "..";
}

// Control characters, space and the punctuation `git check-ref-format` forbids anywhere in a ref.
const FORBIDDEN_REF_CHARS = /[\u0000-\u0020\u007f~^:?*[\\]/;

/**
 * True for a branch, tag or commit sha that follows `git check-ref-format` rules: 1..255 chars; no control chars,
 * spaces or `~^:?*[\`; no `..`, `@{` or `//`; no leading `-` or `/`; no trailing `/`, `.` or `.lock`; no path
 * component starting with `.`; not `@`.
 */
export function isValidGitRef(ref: string): boolean {
  return (
    ref.length >= 1 &&
    ref.length <= MAX_GIT_REF_LENGTH &&
    !FORBIDDEN_REF_CHARS.test(ref) &&
    !ref.includes("..") &&
    !ref.includes("@{") &&
    !ref.includes("//") &&
    !ref.startsWith("-") &&
    !ref.startsWith("/") &&
    !ref.endsWith("/") &&
    !ref.endsWith(".") &&
    !ref.endsWith(".lock") &&
    !/(?:^|\/)\./.test(ref) &&
    ref !== "@"
  );
}

const OwnerSchema = z.string().regex(GITHUB_OWNER_PATTERN, { error: "Invalid GitHub owner name" });
const RepoSchema = z
  .string()
  .refine(isValidGitHubRepoName, { error: "Invalid GitHub repository name" });

export const GitHubPrTargetSchema = z.object({
  kind: z.literal("github_pr"),
  owner: OwnerSchema,
  repo: RepoSchema,
  number: z
    .number()
    .int()
    .min(1, { error: "Pull request number must be at least 1" })
    .max(MAX_PR_NUMBER, { error: "Pull request number is too large" }),
});

export const GitHubRepoTargetSchema = z.object({
  kind: z.literal("github_repo"),
  owner: OwnerSchema,
  repo: RepoSchema,
  /** Branch, tag or commit sha; null means the repository's default branch. */
  ref: z.string().refine(isValidGitRef, { error: "Invalid git ref" }).nullable(),
});

/** Demo example slug: lowercase alphanumeric words joined by single hyphens (no leading/trailing hyphen). */
export const DEMO_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Longest demo example slug accepted. */
export const MAX_DEMO_SLUG_LENGTH = 64;

/** A bundled demo example (`demo/examples/<slug>/`), reviewed exactly like a pull request. */
export const DemoTargetSchema = z.object({
  kind: z.literal("demo"),
  slug: z
    .string()
    .max(MAX_DEMO_SLUG_LENGTH, { error: `Demo slug must be at most ${MAX_DEMO_SLUG_LENGTH} characters` })
    .regex(DEMO_SLUG_PATTERN, { error: "Invalid demo slug" }),
});

/** A GitHub pull request or repository: what `parseGitHubUrl` returns and what `createGitHubSource` serves. */
export const GitHubTargetSchema = z.discriminatedUnion("kind", [GitHubPrTargetSchema, GitHubRepoTargetSchema]);

/**
 * What to review. GitHub targets are built from untrusted input by `parseGitHubUrl` (src/core/github/url.ts), demo
 * targets from a `{ demo: slug }` request body; this schema validates them again wherever a target crosses a trust
 * boundary. There is deliberately no `local` target (P5-plan-01): a local directory is only a source kind, built by
 * the CLI with `createLocalSource` (src/core/source/local.ts, outside the barrel), so no web, MCP or webhook input can
 * name a filesystem path and recordings never hold host paths. This schema rejects `{ kind: "local" }`.
 */
export const ReviewTargetSchema = z.discriminatedUnion("kind", [
  GitHubPrTargetSchema,
  GitHubRepoTargetSchema,
  DemoTargetSchema,
]);

export type GitHubPrTarget = z.infer<typeof GitHubPrTargetSchema>;
export type GitHubRepoTarget = z.infer<typeof GitHubRepoTargetSchema>;
export type GitHubTarget = z.infer<typeof GitHubTargetSchema>;
export type DemoTarget = z.infer<typeof DemoTargetSchema>;
export type ReviewTarget = z.infer<typeof ReviewTargetSchema>;
export type ReviewTargetKind = ReviewTarget["kind"];

/**
 * Kinds of `CodeSource`. `local` (P5, a directory on the CLI's machine) is a source kind only, never a
 * `ReviewTarget` kind: `ReviewTargetSchema` and `createSourceForTarget` reject it.
 */
export const SOURCE_KINDS = ["github_pr", "github_repo", "memory", "demo", "local"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** Metadata about what is being reviewed. `title` and `description` are untrusted (PR author's text). */
export interface SourceInfo {
  kind: SourceKind;
  /**
   * Short human-readable label, e.g. `owner/repo#12`, `owner/repo`, `owner/repo@ref`, `demo/<slug>` or, for a local
   * source, the directory's base name (never an absolute path).
   */
  label: string;
  /** PR title; null for repository and memory sources without one. Untrusted. */
  title: string | null;
  /** PR description or repository description. Untrusted. */
  description: string | null;
  /**
   * Revision every read uses: the PR head sha, the resolved commit sha, or a fixed id for memory sources (`memory`)
   * and local sources (`working-tree`).
   */
  ref: string;
  /** PR base sha; null when there is no base (repository and memory sources). */
  baseRef: string | null;
  /** Canonical web URL of the target, when there is one. */
  url: string | null;
  /**
   * Whether everyone can read the target on GitHub. Only GitHub sources set it, and `public` needs proof: anything that
   * is not known to be public is `private` (`internal` repositories too). Absent for every other source.
   */
  visibility?: "public" | "private";
  /**
   * How many files the pull request changes, as GitHub counts them. `changedFiles()` can return fewer, because it stops at
   * a limit. Absent when GitHub does not say, and for every other source.
   */
  changedFileCount?: number;
}

export const CHANGED_FILE_STATUSES = ["added", "modified", "removed", "renamed", "other"] as const;
export type ChangedFileStatus = (typeof CHANGED_FILE_STATUSES)[number];

/** Last line of a `ChangedFile.patch` that a source cut because it was too long. */
export const PATCH_TRUNCATED_MARKER = "... (patch truncated)";

/** One file changed by a pull request. */
export interface ChangedFile {
  /** Normalised path at the head revision (the new path for renames). */
  path: string;
  /** Path before a rename; null otherwise. */
  previousPath: string | null;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  /**
   * Unified diff hunk text, ending with a `PATCH_TRUNCATED_MARKER` line when it was cut; null when the file is binary or
   * the diff is too large. Untrusted.
   */
  patch: string | null;
}

/** A file (blob) that exists at the source's revision. Directories are never listed. */
export interface SourceFile {
  /** Normalised path relative to the repository root. */
  path: string;
  /** Size in bytes. */
  size: number;
}

/** The text content of one file. Untrusted. */
export interface FileContent {
  /** Normalised path relative to the repository root. */
  path: string;
  content: string;
  /** Size in bytes. */
  size: number;
}

export interface SourceCallOptions {
  /** Aborts the underlying request(s); the call then rejects with the abort reason. */
  signal?: AbortSignal;
}

/**
 * Read-only access to the code under review. Implementations validate every path with `normaliseSourcePath`,
 * read only paths that `listFiles` returns, refuse files over their byte limit (`too_large`) and binary files
 * (`binary`), and throw `SourceError` for every failure (messages never contain tokens, URLs or response bodies).
 */
export interface CodeSource {
  readonly kind: SourceKind;
  info(options?: SourceCallOptions): Promise<SourceInfo>;
  /** Files changed by the pull request; null for targets without a diff (whole repository, most memory sources). */
  changedFiles(options?: SourceCallOptions): Promise<ChangedFile[] | null>;
  /** Every file (blob) at `info().ref`, sorted by path. */
  listFiles(options?: SourceCallOptions): Promise<SourceFile[]>;
  /** Reads one listed file. Throws `SourceError` (`invalid_path`, `not_found`, `too_large`, `binary`, ...). */
  readFile(path: string, options?: SourceCallOptions): Promise<FileContent>;
}
