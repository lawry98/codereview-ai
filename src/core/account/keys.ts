/**
 * Every store key of the accounts, with its lifetime. Each builder checks its parts and throws a `TypeError`, so nothing
 * from a request can reach a key that belongs to somebody else: an account id is digits, a session hash is hex, a run id
 * is a share id.
 *
 * What is private to an account lies under `acct:<account id>:`.
 */
import { isShareId } from "../runs/share";
import { HISTORY_DAYS, SESSION_DAYS } from "./limits";

/** GitHub's numeric user id as text. A login can change hands, the id cannot. */
export const ACCOUNT_ID_PATTERN = /^[1-9]\d{0,19}$/;
/** SHA-256 of a session id, in hex: the id itself is only in the cookie. */
export const SESSION_HASH_PATTERN = /^[0-9a-f]{64}$/;
/** The id of a finding inside its run. */
export const FINDING_ID_PATTERN = /^f\d{1,9}$/;
/** Ids made here for comments, posts and previews: 16 random bytes as base64url. */
export const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** The epoch of an account that never signed out everywhere. */
export const INITIAL_EPOCH = "initial";

const DAY = 86_400;

/** Lifetimes in seconds. A hash starts again with every write. A session never does, and its token ends with it. */
export const ACCOUNT_TTL_SECONDS = {
  session: SESSION_DAYS * DAY,
  /** Longer than any review runs: that is what looks for it. */
  replacedSession: 15 * 60,
  refreshLock: 20,
  /** Longer than any session, or an ended one would be valid again. */
  epoch: 400 * DAY,
  sessions: SESSION_DAYS * DAY,
  runs: HISTORY_DAYS * DAY,
  tally: HISTORY_DAYS * DAY,
  settings: 400 * DAY,
  preview: 15 * 60,
  postLock: 60,
} as const;

/** Notes live as long as the run they are about, and a day more. `runExpiresAt` is ISO 8601. */
export function triageTtlSeconds(runExpiresAt: string, now: Date): number {
  const left = Math.ceil((Date.parse(runExpiresAt) - now.getTime()) / 1000);
  return Math.max(left, 0) + DAY;
}

function part(value: string, pattern: RegExp, what: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new TypeError(`Not a valid ${what} for a store key.`);
  return value;
}

function run(value: string): string {
  if (!isShareId(value)) throw new TypeError("Not a valid run id for a store key.");
  return value;
}

const session = (hash: string): string => `sess:${part(hash, SESSION_HASH_PATTERN, "session hash")}`;
const account = (accountId: string): string => `acct:${part(accountId, ACCOUNT_ID_PATTERN, "account id")}`;

/** `SessionRecord`. */
export const sessionKey = session;
/** The GitHub tokens of one session, sealed. */
export const sessionTokenKey = (hash: string): string => `${session(hash)}:token`;
/** The hash of the session that took the place of this one, when the same person signed in again in the same browser. */
export const replacedSessionKey = (hash: string): string => `${session(hash)}:replaced`;
/** Held while the token is refreshed; the value says by whom. */
export const refreshLockKey = (hash: string): string => `${session(hash)}:refresh-lock`;

/** Random text; a session is valid only with the same one. Missing means `INITIAL_EPOCH`. */
export const accountEpochKey = (accountId: string): string => `${account(accountId)}:epoch`;
/** Hash, session hash -> `SessionListEntry`. Only for deleting: the epoch decides what is valid. */
export const accountSessionsKey = (accountId: string): string => `${account(accountId)}:sessions`;
/** Hash, run id -> `HistoryEntry`. A run belongs to an account exactly when it is here. */
export const accountRunsKey = (accountId: string): string => `${account(accountId)}:runs`;
/** Hash, run id -> `TallyField`. */
export const accountTallyKey = (accountId: string): string => `${account(accountId)}:tally`;
/** Hash with the fields below: what the owner noted on the findings of one run. */
export const accountTriageKey = (accountId: string, runId: string): string => `${account(accountId)}:triage:${run(runId)}`;
/** `AccountSettings`. */
export const accountSettingsKey = (accountId: string): string => `${account(accountId)}:settings`;
/** `PostPreviewRecord`, one per review: a new preview takes the place of the last one of the same review. */
export const accountPreviewKey = (accountId: string, runId: string): string => `${account(accountId)}:preview:${run(runId)}`;
/** Held while a review is posted; the value says by whom. */
export const postLockKey = (accountId: string, runId: string): string => `${account(accountId)}:post-lock:${run(runId)}`;

/**
 * A counter for one time window. `subject` is an account id or the keyed hash of an address, never an address; `window`
 * numbers the window (`Math.floor(now / length)`) or is a UTC day (`2026-12-29`).
 */
export function rateCounterKey(bucket: string, subject: string, window: number | string): string {
  const name = part(bucket, /^[a-z][a-z-]{0,31}$/, "bucket");
  const who = part(subject, /^[A-Za-z0-9_-]{1,64}$/, "subject");
  return `rl:${name}:${who}:${part(String(window), /^\d{1,15}$|^\d{4}-\d{2}-\d{2}$/, "window")}`;
}

/** Field of `accountTriageKey` with a `StatusField`. None means open. */
export const statusField = (findingId: string): string => `s:${part(findingId, FINDING_ID_PATTERN, "finding id")}`;
/** Field with a `CommentField`. */
export const commentField = (findingId: string, commentId: string): string =>
  `c:${part(findingId, FINDING_ID_PATTERN, "finding id")}:${part(commentId, RECORD_ID_PATTERN, "comment id")}`;
/** Field with a `PostedField`. */
export const postedField = (findingId: string): string => `p:${part(findingId, FINDING_ID_PATTERN, "finding id")}`;

export type TriageField =
  | { kind: "status"; findingId: string }
  | { kind: "comment"; findingId: string; commentId: string }
  | { kind: "posted"; findingId: string };

/** What a field of the hash is about; null for anything the builders above do not make. */
export function parseTriageField(field: string): TriageField | null {
  const [kind, findingId, commentId, ...rest] = field.split(":");
  if (findingId === undefined || !FINDING_ID_PATTERN.test(findingId) || rest.length > 0) return null;
  if (kind === "c") {
    return commentId !== undefined && RECORD_ID_PATTERN.test(commentId) ? { kind: "comment", findingId, commentId } : null;
  }
  if (commentId !== undefined) return null;
  if (kind === "s") return { kind: "status", findingId };
  return kind === "p" ? { kind: "posted", findingId } : null;
}
