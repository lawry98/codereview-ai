/**
 * The one place core builds a GitHub API client, and the one mapping from Octokit failures to `SourceError`.
 *
 * The base URL is fixed to `https://api.github.com` (callers cannot redirect requests elsewhere), the token is
 * sent only when one is configured, Octokit's logger is silenced, and every mapped error carries a fixed, generic
 * message: no tokens, URLs or response bodies ever reach users, events or logs through it.
 */
import { Octokit } from "@octokit/rest";

import { SourceError, type SourceErrorKind } from "../errors";

/** The only host core ever sends GitHub API requests to. */
export const GITHUB_API_BASE_URL = "https://api.github.com";

/** Product token at the start of every request's `user-agent` (Octokit appends its own version trail). */
export const GITHUB_USER_AGENT = "codereview-ai";

/** A GitHub REST client built by `createGitHubClient`. */
export type GitHubClient = Octokit;

export interface GitHubClientOptions {
  /** Personal access token or installation token; null/undefined/blank -> anonymous requests (60 per hour). */
  token?: string | null;
  /** Fetch implementation (tests pass a fixture fetch). Defaults to a late-bound `globalThis.fetch`. */
  fetch?: typeof fetch;
}

const noop = (): void => {};
const silentLog = { debug: noop, info: noop, warn: noop, error: noop };

/**
 * Creates an Octokit client for `https://api.github.com`. `auth` is set only when a non-blank token is given, the
 * loggers are no-ops, and `fetch` defaults to `(...args) => globalThis.fetch(...args)`, resolved per request so
 * tests can stub the global after the client exists.
 */
export function createGitHubClient(options: GitHubClientOptions = {}): GitHubClient {
  const token = typeof options.token === "string" ? options.token.trim() : "";
  const fetchImpl: typeof fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
  return new Octokit({
    ...(token !== "" ? { auth: token } : {}),
    userAgent: GITHUB_USER_AGENT,
    baseUrl: GITHUB_API_BASE_URL,
    // `request.log` too: Octokit's fetch wrapper warns about deprecated endpoints through it, not the client log.
    request: { fetch: fetchImpl, log: silentLog },
    log: silentLog,
  });
}

export interface ToSourceErrorOptions {
  /** Whether the failed request carried a token; picks between the "set GITHUB_TOKEN" and "check its access" texts. */
  authenticated: boolean;
  /**
   * The signal the request ran under. When it is aborted, its `reason` is rethrown unchanged: fetch rejects with a
   * custom abort reason (e.g. a deadline's `TimeoutError`) that Octokit would otherwise wrap as a network error.
   */
  signal?: AbortSignal;
}

/** Structural view of `@octokit/request-error`'s `RequestError` (not re-exported by `@octokit/rest`). */
interface OctokitRequestErrorLike extends Error {
  status: number;
  response?: { headers?: Record<string, unknown> };
  cause?: unknown;
}

function isOctokitRequestError(error: unknown): error is OctokitRequestErrorLike {
  return (
    error instanceof Error && error.name === "HttpError" && typeof (error as { status?: unknown }).status === "number"
  );
}

/** Fetch aborts reject with `AbortError` (aborted without a reason) or `TimeoutError` (`AbortSignal.timeout`). */
function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    ((error as { name?: unknown }).name === "AbortError" || (error as { name?: unknown }).name === "TimeoutError")
  );
}

function header(error: OctokitRequestErrorLike, name: string): string | null {
  const value = error.response?.headers?.[name];
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return null;
}

const AUTHENTICATED_MESSAGES: Partial<Record<SourceErrorKind, string>> = {
  not_found: "The repository, pull request or file was not found, or GITHUB_TOKEN cannot access it.",
  rate_limit: "The GitHub API rate limit for GITHUB_TOKEN was reached. Please try again later.",
};

const ANONYMOUS_MESSAGES: Partial<Record<SourceErrorKind, string>> = {
  auth: "GitHub requires authentication for this request. Set GITHUB_TOKEN to a token that can read this repository.",
};

const NETWORK_ERROR_MESSAGE = "Could not reach GitHub. Please try again shortly.";
const CLIENT_ERROR_MESSAGE = "GitHub could not complete this request.";

function sourceError(
  kind: SourceErrorKind,
  options: ToSourceErrorOptions,
  extra: { status?: number; cause?: unknown; message?: string; retryable?: boolean },
): SourceError {
  const message = extra.message ?? (options.authenticated ? AUTHENTICATED_MESSAGES[kind] : ANONYMOUS_MESSAGES[kind]);
  return new SourceError(kind, message, { status: extra.status, cause: extra.cause, retryable: extra.retryable });
}

/**
 * The error of a 404. Also for a repository that must look as if it did not exist (`GitHubSourceOptions.publicOnly`): the
 * two are the same in code, message and status, so the answer does not say that the repository is there.
 */
export function notFoundError(options: { authenticated: boolean; status?: number; cause?: unknown }): SourceError {
  const { authenticated, status = 404, cause } = options;
  return sourceError("not_found", { authenticated }, { status, cause });
}

/**
 * Maps a failed GitHub request to `SourceError`:
 * - 404, 409 (empty repository), 410 and 422 (unresolvable ref or sha) -> `not_found`;
 * - 401 -> `auth`;
 * - 429, or 403 with `x-ratelimit-remaining: 0`, a `retry-after` header or a rate-limit message -> `rate_limit`
 *   (the anonymous message suggests setting GITHUB_TOKEN);
 * - any other 403 -> `auth` (with a token: it lacks access; without: the request needs one);
 * - network failures (Octokit status 500 without a response) and 5xx -> `unavailable` (retryable);
 * - other 4xx -> `unavailable`, not retryable.
 *
 * An existing `SourceError` is returned as is. Abort errors (and, when `options.signal` is aborted, its reason) are
 * rethrown unchanged, so `throw toSourceError(error, ...)` propagates cancellation untouched. Messages are fixed
 * texts: neither the token, the request URL nor GitHub's response body ever appears in them (the original error is
 * kept only as `cause`, where Octokit has already redacted the `authorization` header).
 */
export function toSourceError(error: unknown, options: ToSourceErrorOptions): SourceError {
  if (error instanceof SourceError) return error;
  if (options.signal?.aborted) throw options.signal.reason;
  if (isAbortError(error)) throw error;

  if (!isOctokitRequestError(error)) {
    return sourceError("unavailable", options, { cause: error, message: NETWORK_ERROR_MESSAGE });
  }

  const { status } = error;
  if (status === 404 || status === 409 || status === 410 || status === 422) {
    return notFoundError({ authenticated: options.authenticated, status, cause: error });
  }
  if (status === 401) return sourceError("auth", options, { status, cause: error });
  if (status === 429) return sourceError("rate_limit", options, { status, cause: error });
  if (status === 403) {
    const rateLimited =
      header(error, "x-ratelimit-remaining") === "0" ||
      header(error, "retry-after") !== null ||
      /\brate limit/i.test(error.message);
    return sourceError(rateLimited ? "rate_limit" : "auth", options, { status, cause: error });
  }
  if (status >= 400 && status < 500) {
    return sourceError("unavailable", options, {
      status,
      cause: error,
      message: CLIENT_ERROR_MESSAGE,
      retryable: false,
    });
  }
  // Octokit reports transport failures (DNS, connection reset, TLS) as status 500 with no response.
  if (error.response === undefined) {
    if (isAbortError(error.cause)) throw error.cause;
    return sourceError("unavailable", options, { status, cause: error, message: NETWORK_ERROR_MESSAGE });
  }
  return sourceError("unavailable", options, { status, cause: error });
}
