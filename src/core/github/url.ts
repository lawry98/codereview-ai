/**
 * Turns untrusted user input (a pasted GitHub URL or `owner/repo` shorthand) into a validated `GitHubTarget`, and
 * formats targets back into labels (any `ReviewTarget`) and canonical URLs (GitHub targets).
 *
 * SDK-free (imports only `errors` and `source/types`), so client components may use it for instant validation.
 * Only `github.com` targets are accepted, and nothing here contacts the network: sources later call the fixed
 * `https://api.github.com` base URL (see `client.ts`), so there is no SSRF surface.
 */
import { InputError } from "../errors";
import {
  GITHUB_OWNER_PATTERN,
  isValidGitHubRepoName,
  isValidGitRef,
  GitHubTargetSchema,
  MAX_PR_NUMBER,
  type GitHubTarget,
  type ReviewTarget,
} from "../source/types";

/** Longest input `parseGitHubUrl` accepts (after trimming surrounding whitespace). */
export const MAX_GITHUB_URL_LENGTH = 500;

/** The one user-facing message for every rejected input; `InputError.issues` carries the specific reason. */
export const GITHUB_URL_ERROR_MESSAGE =
  "Enter a GitHub pull request or repository URL, like https://github.com/owner/repo/pull/123";

/** Hosts accepted in full URLs (compared case-insensitively). */
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);

/**
 * First path segments that are GitHub pages, not owners (compared case-insensitively). GitHub reserves these
 * names, so no real account can own them.
 */
export const RESERVED_GITHUB_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  "orgs",
  "settings",
  "marketplace",
  "apps",
  "features",
  "topics",
  "search",
  "notifications",
  "login",
  "sponsors",
  "about",
  "account",
  "codespaces",
  "collections",
  "dashboard",
  "enterprise",
  "explore",
  "issues",
  "join",
  "new",
  "organizations",
  "pricing",
  "pulls",
  "trending",
  "users",
]);

const PR_NUMBER_PATTERN = /^[1-9]\d{0,9}$/;
const URL_SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):/i;
const HTTP_URL_PATTERN = /^https?:\/\/(.*)$/i;
const SCHEMELESS_HOST_PATTERN = /^(?:www\.)?github\.com(?:[/?#]|$)/i;
// Whitespace, control characters (C0, DEL, C1) and backslashes are never part of a GitHub URL we accept.
const FORBIDDEN_CHARS_PATTERN = /[\s\u0000-\u001f\u007f-\u009f\\]/;

function invalid(reason: string): InputError {
  // The reason is a fixed string: rejected input is never echoed back.
  return new InputError(GITHUB_URL_ERROR_MESSAGE, { issues: [`url: ${reason}`] });
}

function parseOwner(segment: string): string {
  if (!GITHUB_OWNER_PATTERN.test(segment)) throw invalid("The owner name is not a valid GitHub user or organisation.");
  if (RESERVED_GITHUB_PATH_SEGMENTS.has(segment.toLowerCase())) {
    throw invalid("The URL does not point to a repository or pull request.");
  }
  return segment;
}

function parseRepo(segment: string): string {
  const repo = segment.toLowerCase().endsWith(".git") ? segment.slice(0, -4) : segment;
  if (!isValidGitHubRepoName(repo)) throw invalid("The repository name is not valid.");
  return repo;
}

function parsePrNumber(text: string): number {
  if (!PR_NUMBER_PATTERN.test(text)) {
    throw invalid(`The pull request number must be a whole number from 1 to ${MAX_PR_NUMBER}.`);
  }
  const number = Number(text);
  if (number > MAX_PR_NUMBER) {
    throw invalid(`The pull request number must be a whole number from 1 to ${MAX_PR_NUMBER}.`);
  }
  return number;
}

function parseRef(segment: string): string {
  let ref: string;
  try {
    ref = decodeURIComponent(segment);
  } catch {
    throw invalid("The branch, tag or commit is not valid.");
  }
  if (!isValidGitRef(ref)) throw invalid("The branch, tag or commit is not valid.");
  return ref;
}

/** Final guard: the schema every trust boundary uses for GitHub targets must accept what the parser built. */
function checked(target: GitHubTarget): GitHubTarget {
  const result = GitHubTargetSchema.safeParse(target);
  if (!result.success) throw invalid("The URL does not point to a repository or pull request.");
  return result.data;
}

/** `owner/repo` or `owner/repo#123`. */
function parseShorthand(text: string): GitHubTarget {
  const match = /^([^/#]+)\/([^/#]+)(?:#(.*))?$/.exec(text);
  if (!match) throw invalid("Use a full GitHub URL, owner/repo or owner/repo#123.");
  const owner = parseOwner(match[1]);
  const repo = parseRepo(match[2]);
  if (match[3] === undefined) return checked({ kind: "github_repo", owner, repo, ref: null });
  return checked({ kind: "github_pr", owner, repo, number: parsePrNumber(match[3]) });
}

/** `host[/path][?query][#fragment]`, with the scheme already removed. */
function parseHostAndPath(rest: string): GitHubTarget {
  const match = /^([^/?#]*)([^?#]*)/.exec(rest);
  const authority = match?.[1] ?? "";
  if (authority.includes("@")) throw invalid("URLs with a user name or password are not supported.");
  if (authority.includes(":")) throw invalid("URLs with a port are not supported.");
  if (!GITHUB_HOSTS.has(authority.toLowerCase())) throw invalid("Only github.com URLs are supported.");

  // Query and fragment are ignored; trailing slashes are dropped.
  const path = (match?.[2] ?? "").replace(/\/+$/, "");
  const segments = path === "" ? [] : path.slice(1).split("/");
  if (segments.length < 2) throw invalid("The URL must include an owner and a repository.");
  if (segments.some((segment) => segment === "")) throw invalid("The URL path is not valid.");

  const owner = parseOwner(segments[0]);
  const repo = parseRepo(segments[1]);
  const [section, value, tab, ...extra] = segments.slice(2);

  if (section === undefined) return checked({ kind: "github_repo", owner, repo, ref: null });
  if (section === "tree" && value !== undefined && tab === undefined) {
    return checked({ kind: "github_repo", owner, repo, ref: parseRef(value) });
  }
  if (
    section === "pull" &&
    value !== undefined &&
    (tab === undefined || tab === "files" || tab === "commits") &&
    extra.length === 0
  ) {
    return checked({ kind: "github_pr", owner, repo, number: parsePrNumber(value) });
  }
  throw invalid("Only repository URLs (optionally /tree/<branch>) and pull request URLs are supported.");
}

/**
 * Parses a GitHub pull request or repository reference into a `GitHubTarget` (checked with `GitHubTargetSchema`).
 *
 * Accepts `https://github.com/o/r[.git][/]`, `/tree/<ref>` (one path segment, percent-decoded),
 * `/pull/<n>[/files|/commits]`, `http://`, scheme-less (`github.com/...`) and `www.` forms, and the shorthands
 * `o/r` and `o/r#n`. Query strings, fragments, a `.git` suffix and trailing slashes are dropped.
 *
 * Throws `InputError` (message `GITHUB_URL_ERROR_MESSAGE`, one fixed reason in `issues`) for anything else: other
 * hosts or schemes, ports, credentials, invalid owner/repo names, `.`/`..`, reserved GitHub pages, PR numbers
 * outside 1..2147483647, whitespace or control characters, and inputs over `MAX_GITHUB_URL_LENGTH` characters.
 */
export function parseGitHubUrl(input: unknown): GitHubTarget {
  if (typeof input !== "string") throw invalid("Enter a URL.");
  const text = input.trim();
  if (text === "") throw invalid("Enter a URL.");
  if (text.length > MAX_GITHUB_URL_LENGTH) {
    throw invalid(`The URL is too long (at most ${MAX_GITHUB_URL_LENGTH} characters).`);
  }
  if (FORBIDDEN_CHARS_PATTERN.test(text)) throw invalid("The URL contains spaces or characters that are not allowed.");

  const http = HTTP_URL_PATTERN.exec(text);
  if (http) return parseHostAndPath(http[1]);
  if (SCHEMELESS_HOST_PATTERN.test(text)) return parseHostAndPath(text);
  if (URL_SCHEME_PATTERN.test(text)) throw invalid("Only http and https GitHub URLs are supported.");

  const firstSegment = text.split("/", 1)[0];
  if (firstSegment.includes(".")) throw invalid("Only github.com URLs are supported.");
  return parseShorthand(text);
}

/** Short label for a target: `o/r#12` (pull request), `o/r` (default branch), `o/r@ref` or `demo/<slug>`. */
export function formatTargetLabel(target: ReviewTarget): string {
  switch (target.kind) {
    case "demo":
      return `demo/${target.slug}`;
    case "github_pr":
      return `${target.owner}/${target.repo}#${target.number}`;
    case "github_repo":
      return target.ref === null ? `${target.owner}/${target.repo}` : `${target.owner}/${target.repo}@${target.ref}`;
  }
}

/** Canonical `https://github.com/...` URL of a GitHub target (each ref segment percent-encoded). */
export function targetUrl(target: GitHubTarget): string {
  const base = `https://github.com/${target.owner}/${target.repo}`;
  switch (target.kind) {
    case "github_pr":
      return `${base}/pull/${target.number}`;
    case "github_repo":
      return target.ref === null ? base : `${base}/tree/${target.ref.split("/").map(encodeURIComponent).join("/")}`;
  }
}
