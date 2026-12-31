/**
 * Client-safe names of the account API: endpoints, page paths, request and response bodies and error codes, shared by the
 * route handlers and the browser so neither side spells them twice.
 *
 * Types and constants, and one small function. The core imports are types, which compile away, but for that function's.
 */
import { base64UrlEncode } from '@/core/base64url';
import type { HistoryEntry } from '@/core/account/types';
import type { ReviewMode } from '@/core/events';

/* ---- Pages -------------------------------------------------------------------------------------------------------- */

export const SIGN_IN_PATH = '/sign-in';
export const REVIEWS_PATH = '/reviews';
export const PULLS_PATH = '/pulls';
export const SETTINGS_PATH = '/settings';

/** Where a person ends the access of this site by hand. */
export const GITHUB_AUTHORIZATIONS_URL = 'https://github.com/settings/apps/authorizations';

/* ---- Sign-in ------------------------------------------------------------------------------------------------------ */

/** `GET`: who is signed in here, as a `SessionBody`. Always 200. */
export const SESSION_ENDPOINT = '/api/auth/session';
/** `POST` of a form with `RETURN_TO_FIELD`, not JSON: the answer leads to GitHub. */
export const SIGN_IN_ENDPOINT = '/api/auth/github/start';
/** GitHub sends people back here. It is also in the settings of the GitHub App (`app.yml`). */
export const SIGN_IN_CALLBACK_PATH = '/api/auth/github/callback';
/** `POST` a `SignOutRequest`: 204, or with `everywhere` a `GithubRevokedBody`. */
export const SIGN_OUT_ENDPOINT = '/api/auth/sign-out';

/** The path to come back to, in the sign-in form and in the address of `/sign-in`. */
export const RETURN_TO_FIELD = 'returnTo';
/** Why a sign-in did not work, in the address of `/sign-in`. */
export const SIGN_IN_REASON_PARAM = 'reason';

/** Readable cookie with the value `1`, not a secret: somebody signed in here, so it is worth asking at once. */
export const SIGNED_IN_COOKIE = 'cr_signed_in';

export const SIGN_IN_REASONS = {
  denied: 'You did not allow access on GitHub, so you are not signed in.',
  expired: 'That took too long. Try again.',
  busy: 'Too many attempts. Try again in a few minutes.',
  failed: 'GitHub did not complete the sign-in. Try again.',
} as const;
export type SignInReason = keyof typeof SIGN_IN_REASONS;

/** The reason in an address, or null for anything else that stands there. */
export function parseSignInReason(value: unknown): SignInReason | null {
  return typeof value === 'string' && Object.hasOwn(SIGN_IN_REASONS, value) ? (value as SignInReason) : null;
}

export interface Viewer {
  login: string;
  /** `expired`: signed in here, but GitHub wants a new sign-in before it lists repositories or takes a post. */
  github: 'connected' | 'expired';
  /** The account's default for the multi-agent switch. */
  reviewMode: ReviewMode;
}

/** `origin` is where sign-in works. The same deployment can have other addresses, and there it does not. */
export type SessionBody = { enabled: false } | { enabled: true; origin: string; viewer: Viewer | null };

export interface SignOutRequest {
  everywhere?: true;
}

/** Whether GitHub confirmed that this site no longer has access. If not, the person has to look there. */
export interface GithubRevokedBody {
  githubRevoked: boolean;
}

/* ---- Account ------------------------------------------------------------------------------------------------------ */

/** `GET`: `SettingsBody`. `PATCH` a `SettingsRequest`: the same. */
export const SETTINGS_ENDPOINT = '/api/account/settings';
/** `GET`: `HistoryBody`. `DELETE` with a `DeleteHistoryRequest`: 204. */
export const HISTORY_ENDPOINT = '/api/account/history';
/** `DELETE` with a `DeleteDataRequest`: `GithubRevokedBody`, and the sign-in is over. */
export const ACCOUNT_DATA_ENDPOINT = '/api/account/data';

export interface SettingsBody {
  reviewMode: ReviewMode;
  /** What the server keeps, for the text about it. */
  keeps: { maxReviews: number; days: number; shareLinkDays: number };
}

export interface SettingsRequest {
  reviewMode: ReviewMode;
}

/** One review of the history. It outlives its run: after `expiresAt`, `linkAlive` is false. */
export type HistoryItem = Omit<HistoryEntry, 'v' | 'findingIds' | 'stoppedEarly'> & {
  /** A limit ended it before it had read everything, so having no findings says nothing. False for a failed review. */
  stoppedEarly: boolean;
  resolved: number;
  dismissed: number;
  linkAlive: boolean;
};

/** Newest first. */
export interface HistoryBody {
  items: HistoryItem[];
}

/** The words that a request must carry to delete something large, so that no stray request does it. */
export const DELETE_HISTORY_CONFIRMATION = 'delete-history';
export const DELETE_DATA_CONFIRMATION = 'delete-everything';

export interface DeleteHistoryRequest {
  confirm: typeof DELETE_HISTORY_CONFIRMATION;
}

export interface DeleteDataRequest {
  confirm: typeof DELETE_DATA_CONFIRMATION;
}

/* ---- One review --------------------------------------------------------------------------------------------------- */

/** `GET`: `AccountRunBody`. `DELETE`: 204, and the share link is gone too. */
export function accountRunEndpoint(runId: string): string {
  return `/api/account/runs/${encodeURIComponent(runId)}`;
}

function findingEndpoint(runId: string, findingId: string): string {
  return `${accountRunEndpoint(runId)}/findings/${encodeURIComponent(findingId)}`;
}

/** `PUT` a `StatusRequest`: `FindingTriage`. */
export function findingStatusEndpoint(runId: string, findingId: string): string {
  return `${findingEndpoint(runId, findingId)}/status`;
}

/** `POST` a `CommentRequest`: 201 with a `CommentView`. */
export function commentsEndpoint(runId: string, findingId: string): string {
  return `${findingEndpoint(runId, findingId)}/comments`;
}

/** `DELETE`: 204. */
export function commentEndpoint(runId: string, findingId: string, commentId: string): string {
  return `${commentsEndpoint(runId, findingId)}/${encodeURIComponent(commentId)}`;
}

export type FindingStatus = 'open' | 'resolved' | 'dismissed';

export interface CommentView {
  id: string;
  text: string;
  /** ISO 8601. */
  at: string;
}

/** What the owner of a review noted on one finding. */
export interface FindingTriage {
  status: FindingStatus;
  /** When it was resolved or dismissed, ISO 8601; null while it is open. */
  statusAt: string | null;
  /** Oldest first. */
  comments: CommentView[];
  /** `unconfirmed`: it was sent, and GitHub did not say that it arrived. */
  posted: { url: string | null; unconfirmed: boolean } | null;
}

/** `triage` has an entry only for findings with something noted. Not the owner's, unknown and deleted look the same. */
export type AccountRunBody =
  | { owned: false }
  | { owned: true; triage: Record<string, FindingTriage>; posting: 'possible' | 'not_a_pull_request' };

export interface StatusRequest {
  status: FindingStatus;
}

export interface CommentRequest {
  /**
   * From `newCommentId()`: becomes the id of the comment. With an id that the finding already has, nothing is stored and the
   * answer is the comment that is there, so a request whose answer was lost can be repeated. A changed text needs a new id.
   */
  id?: string;
  text: string;
}

/** An id for a new comment: 128 random bits as 22 characters of base64url, like the ids that the server makes. */
export function newCommentId(): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
}

/* ---- Repositories and pull requests ------------------------------------------------------------------------------- */

/** `GET`: `RepositoriesBody`. */
export const REPOSITORIES_ENDPOINT = '/api/account/repositories';

export interface ConnectedRepository {
  owner: string;
  name: string;
  description: string | null;
  /** ISO 8601. */
  pushedAt: string | null;
}

export interface Installation {
  account: string;
  suspended: boolean;
  /** The app was given some repositories, not all of them. */
  selectedOnly: boolean;
  manageUrl: string;
}

export interface RepositoriesBody {
  /** Public ones only. */
  repositories: ConnectedRepository[];
  /** How many more are connected but not public. Their names stay on the server. */
  hiddenPrivate: number;
  /** There are more than were read. */
  truncated: boolean;
  installations: Installation[];
  /** Null when the server does not know the address of its app. */
  installUrl: string | null;
  /** The app also reviews new pull requests by itself where it is installed, and comments on them. Say so before `installUrl`. */
  automaticReviews: boolean;
}

export type PullState = 'open' | 'closed' | 'all';
export const MAX_PULLS_PAGE = 20;

export interface PullsQuery {
  owner: string;
  repo: string;
  state: PullState;
  /** From 1 to `MAX_PULLS_PAGE`. */
  page: number;
}

/** `GET`: `PullsBody`. */
export function pullsEndpoint({ owner, repo, state, page }: PullsQuery): string {
  return `/api/account/pulls?${new URLSearchParams({ owner, repo, state, page: String(page) })}`;
}

export interface PullItem {
  number: number;
  title: string;
  author: string;
  draft: boolean;
  state: 'open' | 'closed' | 'merged';
  /** ISO 8601. */
  updatedAt: string;
  headSha: string;
  /**
   * The newest finished review in the person's own history; a simulated one only when there is no real one. `current`: of
   * the commit that is newest now.
   */
  lastReview: {
    runId: string;
    at: string;
    findings: number;
    current: boolean;
    linkAlive: boolean;
    simulated: boolean;
    /** As in `HistoryItem`. */
    stoppedEarly: boolean;
  } | null;
}

export interface PullsBody {
  pulls: PullItem[];
  nextPage: number | null;
}

/* ---- Posting ------------------------------------------------------------------------------------------------------ */

/** `POST` a `PostPreviewRequest`: `PostPreviewBody`. Writes nothing to GitHub. */
export function postPreviewEndpoint(runId: string): string {
  return `${postEndpoint(runId)}/preview`;
}

/** `POST` a `PostRequest`: 201 with a `PostResultBody`. */
export function postEndpoint(runId: string): string {
  return `${accountRunEndpoint(runId)}/post`;
}

export interface PostPreviewRequest {
  findingIds: string[];
  /** `inline`: on their lines where the diff has them. `body`: all in one comment. */
  placement: 'inline' | 'body';
}

/** The exact text that `PostRequest` sends to GitHub. */
export interface PostPreviewBody {
  previewId: string;
  contentHash: string;
  /** ISO 8601. */
  expiresAt: string;
  /** Who posts. */
  login: string;
  /** `owner/repo#12` */
  pullRequest: string;
  url: string;
  body: string;
  comments: { path: string; line: number; startLine: number | null; body: string }[];
}

export interface PostRequest {
  previewId: string;
  contentHash: string;
}

export interface PostResultBody {
  url: string;
  inlineCount: number;
  bodyCount: number;
}

/* ---- Errors ------------------------------------------------------------------------------------------------------- */

/**
 * Every way a request can fail: the status, and what a person reads. `invalid` gets a text of its own that says what is
 * wrong. `not_found` never says whether the thing exists for somebody else.
 */
export const ACCOUNT_ERRORS = {
  not_found: { status: 404, message: 'Not found.' },
  bad_origin: { status: 403, message: 'This request did not come from this site.' },
  signed_out: { status: 401, message: 'Your sign-in has ended. Sign in again.' },
  github_reauth: { status: 401, message: 'GitHub needs you to sign in again.' },
  rate_limited: { status: 429, message: 'Too many requests. Try again in a few minutes.' },
  invalid: { status: 400, message: 'The request is not valid.' },
  not_public: { status: 403, message: 'Only public repositories can be used here.' },
  not_installed: { status: 403, message: 'The GitHub App is not installed on this repository.' },
  cannot_post: { status: 403, message: 'GitHub does not let you review this pull request.' },
  stale_head: {
    status: 409,
    message: 'The pull request has new commits since this review. Review it again to post.',
  },
  moved: {
    status: 409,
    message: 'This repository was renamed or moved. Review it under its new name to post.',
  },
  already_posted: { status: 409, message: 'Some of these findings are already on the pull request.' },
  in_progress: { status: 409, message: 'This review is already being posted.' },
  preview_expired: { status: 410, message: 'The preview is too old. Look at it again before you post.' },
  positions_rejected: {
    status: 409,
    message: 'GitHub did not accept the line comments. Preview them in one comment instead.',
  },
  too_large: { status: 413, message: 'That is too much for one review. Select fewer findings.' },
  github_limited: { status: 503, message: 'GitHub is limiting requests right now. Try again in a few minutes.' },
  post_unknown: {
    status: 502,
    message: 'GitHub did not confirm the review. Check the pull request before you try again.',
  },
  unavailable: { status: 503, message: 'This did not work. Try again in a moment.' },
} as const satisfies Record<string, { status: number; message: string }>;

export type AccountErrorCode = keyof typeof ACCOUNT_ERRORS;

export function isAccountErrorCode(value: unknown): value is AccountErrorCode {
  return typeof value === 'string' && Object.hasOwn(ACCOUNT_ERRORS, value);
}

/** The body of every failed request. `rate_limited` also has the header `Retry-After`, in seconds. */
export interface AccountErrorBody {
  /** For people. */
  error: string;
  code: AccountErrorCode;
  /** With `moved`: the new `owner/repo`, once it is known to be public; else null. */
  movedTo?: string | null;
  /** With `not_installed`: as in `RepositoriesBody`. */
  installUrl?: string | null;
  automaticReviews?: boolean;
}
