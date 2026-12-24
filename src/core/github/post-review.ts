/**
 * Pull request review poster (P5-plan-06, -07): the only code in the project that writes to GitHub. It creates one
 * `COMMENT` review per pull request head commit through an injected GitHub client (the App's installation token):
 *
 * 1. It lists the pull request's reviews (`per_page=100`, at most `MAX_REVIEW_LIST_PAGES` pages) and stops with
 *    `duplicate` when a review by the App's own bot ends with the marker for this `commit_id` (`hasReviewMarker`, last
 *    line only). With `botLogin` (`<app-slug>[bot]`, from `GET /app`) only reviews whose `user.login` equals it (any
 *    letter case) count, so another App on the repository cannot suppress a review either; without it, any bot
 *    account (`user.type === "Bot"`) counts. Reviews by people never count, so nobody can suppress a review by pasting
 *    a marker; the store claim in `handleAppReview` is the first layer of the dedupe.
 * 2. It POSTs `{ commit_id, event, body, comments }` (`comments` left out when there are none).
 * 3. When GitHub answers 422 (it rejected an inline position) and there were inline comments, it retries exactly once
 *    with `foldCommentsIntoBody(payload)`. A 422 means no review was created, so the retry cannot double-post; no other
 *    failure is ever retried (a timeout or 5xx may have created the review, and a later redelivery's marker check
 *    covers that case).
 *
 * It never edits, dismisses or deletes a review and sends no other request. Every payload must end with its review
 * marker, so every review this module posts can be found by the next check. Failures are `SourceError`s from
 * `toSourceError` with fixed messages (App wording instead of `GITHUB_TOKEN` hints); neither the token, the request
 * body nor GitHub's response body appears in a message. Aborts rethrow the signal's reason unchanged. Nothing here
 * logs.
 */
import { InputError, SourceError, type SourceErrorKind } from "../errors";
import { GITHUB_OWNER_PATTERN, isValidGitHubRepoName, MAX_PR_NUMBER } from "../source/types";
import { type GitHubClient, toSourceError } from "./client";
import {
  foldCommentsIntoBody,
  hasReviewMarker,
  reviewMarker,
  type PullRequestReviewComment,
  type PullRequestReviewPayload,
} from "./review-comments";

/** Reviews requested per page when looking for an existing marked review (GitHub's maximum). */
export const REVIEW_LIST_PAGE_SIZE = 100;

/** Most review pages read before posting (300 reviews). */
export const MAX_REVIEW_LIST_PAGES = 3;

export const POST_REVIEW_INVALID_MESSAGE = "The pull request review request is not valid.";
export const POST_REVIEW_AUTH_MESSAGE = "GitHub rejected the GitHub App's access to this pull request.";
export const POST_REVIEW_NOT_FOUND_MESSAGE = "The pull request was not found, or the GitHub App cannot access it.";
export const POST_REVIEW_RATE_LIMIT_MESSAGE =
  "The GitHub API rate limit for the GitHub App was reached. Please try again later.";
export const POST_REVIEW_REJECTED_MESSAGE = "GitHub did not accept the pull request review.";
export const POST_REVIEW_UNEXPECTED_RESPONSE_MESSAGE = "GitHub returned an unexpected response.";

/**
 * A GitHub App bot login, `<app-slug>[bot]`: an App slug (letters, digits, `-`, `_`; at most 100 characters) and the
 * `[bot]` suffix. A login of any other shape could never match the App's reviews, so it is refused before any request.
 */
export const BOT_LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\[bot\]$/;

export interface PostPullRequestReviewOptions {
  /** Client authenticated with the installation token (`createGitHubClient({ token, fetch })`). */
  client: GitHubClient;
  owner: string;
  repo: string;
  /** Pull request number. */
  number: number;
  /** From `buildPullRequestReview` (after redaction); its body must end with `reviewMarker(payload.commit_id)`. */
  payload: PullRequestReviewPayload;
  /**
   * The App's bot login (`<app-slug>[bot]`, e.g. from `GET /app` with the App JWT). When given, only reviews by this
   * login (any letter case) count as an existing review; when absent, a review by any `Bot` account does.
   */
  botLogin?: string;
  signal?: AbortSignal;
}

export type PostPullRequestReviewResult =
  | {
      status: "posted";
      reviewId: number;
      /** Inline comments GitHub accepted: `payload.comments.length`, or 0 when they were folded into the body. */
      inlineCount: number;
      /** True when the first POST got a 422 and the review was posted with every comment folded into the body. */
      folded: boolean;
    }
  | { status: "duplicate" };

const KIND_MESSAGES: Partial<Record<SourceErrorKind, string>> = {
  auth: POST_REVIEW_AUTH_MESSAGE,
  not_found: POST_REVIEW_NOT_FOUND_MESSAGE,
  rate_limit: POST_REVIEW_RATE_LIMIT_MESSAGE,
};

function unexpectedResponse(): SourceError {
  return new SourceError("unavailable", POST_REVIEW_UNEXPECTED_RESPONSE_MESSAGE, { retryable: false });
}

/**
 * Maps a failed request through `toSourceError` (which rethrows aborts unchanged), keeping its kind, status, retryable
 * flag and (authorization-redacted) cause, but with App wording: a 422 reads "GitHub did not accept the pull request
 * review", and the `auth` / `not_found` / `rate_limit` texts no longer point at `GITHUB_TOKEN`.
 */
function toPostReviewError(error: unknown, signal: AbortSignal | undefined): SourceError {
  const mapped = toSourceError(error, { authenticated: true, signal });
  if (mapped === error) return mapped;
  const message = mapped.status === 422 ? POST_REVIEW_REJECTED_MESSAGE : KIND_MESSAGES[mapped.kind];
  if (message === undefined || message === mapped.message) return mapped;
  return new SourceError(mapped.kind, message, {
    status: mapped.status,
    cause: mapped.cause,
    retryable: mapped.retryable,
  });
}

/** True for Octokit's `RequestError` with status 422 (GitHub validated the request and created nothing). */
function isUnprocessable(error: unknown): boolean {
  return error instanceof Error && error.name === "HttpError" && (error as { status?: unknown }).status === 422;
}

/** Validates the request before any network access; InputError with fixed messages. */
function checkRequest({ owner, repo, number, payload, botLogin }: PostPullRequestReviewOptions): void {
  const valid =
    typeof owner === "string" &&
    GITHUB_OWNER_PATTERN.test(owner) &&
    typeof repo === "string" &&
    isValidGitHubRepoName(repo) &&
    Number.isSafeInteger(number) &&
    number >= 1 &&
    number <= MAX_PR_NUMBER &&
    typeof payload === "object" &&
    payload !== null &&
    payload.event === "COMMENT" &&
    typeof payload.body === "string" &&
    Array.isArray(payload.comments) &&
    (botLogin === undefined || (typeof botLogin === "string" && BOT_LOGIN_PATTERN.test(botLogin)));
  if (!valid) throw new InputError(POST_REVIEW_INVALID_MESSAGE);
  // Throws InputError(INVALID_COMMIT_ID_MESSAGE) for anything but a full commit sha.
  reviewMarker(payload.commit_id);
  // A review without its marker could never be found by the next duplicate check.
  if (!hasReviewMarker(payload.body, payload.commit_id)) throw new InputError(POST_REVIEW_INVALID_MESSAGE);
}

/** True when `user` wrote reviews for the App: its login equals `botLogin` (any case), or any `Bot` without one. */
function isAppBot(user: unknown, botLogin: string | undefined): boolean {
  if (typeof user !== "object" || user === null) return false;
  if (botLogin === undefined) return (user as { type?: unknown }).type === "Bot";
  const { login } = user as { login?: unknown };
  return typeof login === "string" && login.toLowerCase() === botLogin.toLowerCase();
}

function isMarkedBotReview(review: unknown, commitId: string, botLogin: string | undefined): boolean {
  if (typeof review !== "object" || review === null) return false;
  const { user, body } = review as { user?: unknown; body?: unknown };
  if (!isAppBot(user, botLogin)) return false;
  return typeof body === "string" && hasReviewMarker(body, commitId);
}

/** True when an App bot review on the pull request already carries the marker for `commitId` (first 3 pages). */
async function hasMarkedBotReview(options: PostPullRequestReviewOptions): Promise<boolean> {
  const { client, owner, repo, number, payload, botLogin, signal } = options;
  for (let page = 1; page <= MAX_REVIEW_LIST_PAGES; page++) {
    signal?.throwIfAborted();
    let data: unknown;
    try {
      ({ data } = await client.pulls.listReviews({
        owner,
        repo,
        pull_number: number,
        per_page: REVIEW_LIST_PAGE_SIZE,
        page,
        request: { signal },
      }));
    } catch (error) {
      throw toPostReviewError(error, signal);
    }
    if (!Array.isArray(data)) throw unexpectedResponse();
    if (data.some((review) => isMarkedBotReview(review, payload.commit_id, botLogin))) return true;
    if (data.length < REVIEW_LIST_PAGE_SIZE) break;
  }
  return false;
}

/** Copies only the fields GitHub's "create a review" comment object takes. */
function toRequestComment(comment: PullRequestReviewComment): PullRequestReviewComment {
  return {
    path: comment.path,
    line: comment.line,
    side: comment.side,
    ...(comment.start_line !== undefined ? { start_line: comment.start_line } : {}),
    ...(comment.start_side !== undefined ? { start_side: comment.start_side } : {}),
    body: comment.body,
  };
}

/** One POST; returns the new review's id. Errors propagate raw (the caller maps them). */
async function createReview(options: PostPullRequestReviewOptions, payload: PullRequestReviewPayload): Promise<number> {
  const { client, owner, repo, number, signal } = options;
  signal?.throwIfAborted();
  const comments = payload.comments.map(toRequestComment);
  const { data } = await client.pulls.createReview({
    owner,
    repo,
    pull_number: number,
    commit_id: payload.commit_id,
    event: payload.event,
    body: payload.body,
    ...(comments.length > 0 ? { comments } : {}),
    request: { signal },
  });
  const id: unknown = (data as { id?: unknown } | null)?.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw unexpectedResponse();
  return id;
}

/**
 * Posts `payload` as a review on `owner/repo#number`, at most once per `payload.commit_id`: `duplicate` when a review
 * by the App's bot (`botLogin`, else any bot) already carries the marker for that commit, else one POST, and after a
 * 422 (with inline comments) one retry with the comments folded into the body. Throws `InputError` for an invalid request (before any network access),
 * `SourceError` for GitHub failures, and the signal's reason when aborted.
 */
export async function postPullRequestReview(
  options: PostPullRequestReviewOptions,
): Promise<PostPullRequestReviewResult> {
  const { payload, signal } = options;
  signal?.throwIfAborted();
  checkRequest(options);

  if (await hasMarkedBotReview(options)) return { status: "duplicate" };

  try {
    const reviewId = await createReview(options, payload);
    return { status: "posted", reviewId, inlineCount: payload.comments.length, folded: false };
  } catch (error) {
    // Folding only helps when inline comments were sent; anything but a 422 may have created the review.
    if (signal?.aborted || !isUnprocessable(error) || payload.comments.length === 0) {
      throw toPostReviewError(error, signal);
    }
  }

  try {
    const reviewId = await createReview(options, foldCommentsIntoBody(payload));
    return { status: "posted", reviewId, inlineCount: 0, folded: true };
  } catch (error) {
    throw toPostReviewError(error, signal);
  }
}
