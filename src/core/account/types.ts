/**
 * What the store holds for an account, as schemas. Every record is parsed on every read (`parseRecord`), and one that does
 * not fit counts as missing: it can come from an older version, and a wrong one must not decide anything.
 *
 * No record has a place for a visitor's own API key, for a GitHub token in plain text, or for a note that a key was used.
 *
 * Needs zod but no SDK. Client code uses `import type` only.
 */
import { z } from "zod";

import { PROVIDER_IDS } from "../config";
import { REVIEW_MODES } from "../events";
import { isShareId } from "../runs/share";
import { ReviewTargetSchema } from "../source/types";
import { ACCOUNT_ID_PATTERN, FINDING_ID_PATTERN, RECORD_ID_PATTERN } from "./keys";
import { MAX_COMMENT_CHARS, MAX_POST_FINDINGS } from "./limits";

const time = z.iso.datetime();
const count = z.number().int().nonnegative();
const findingId = z.string().regex(FINDING_ID_PATTERN);
const recordId = z.string().regex(RECORD_ID_PATTERN);
const runId = z.string().refine(isShareId, { error: "Not a run id" });
/** Git writes commit ids in lower case: 40 hex digits, or 64 in a SHA-256 repository. */
const commitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
/** Links to GitHub are shown to people, so nothing else may stand in their place. */
const githubUrl = z.url().startsWith("https://github.com/").max(2_000);

export const AccountIdSchema = z.string().regex(ACCOUNT_ID_PATTERN);
/** A GitHub user name. Letters, digits, `-` and `_` only (`_` is in the names of company-managed users). */
export const LoginSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

/** `sess:<hash>` */
export const SessionRecordSchema = z.object({
  v: z.literal(1),
  accountId: AccountIdSchema,
  login: LoginSchema,
  createdAt: time,
  expiresAt: time,
  /** The account's epoch when the session began. */
  epoch: z.string().min(1).max(100),
});
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

/** One field of `acct:<acct>:sessions`. */
export const SessionListEntrySchema = z.object({ at: time });
export type SessionListEntry = z.infer<typeof SessionListEntrySchema>;

const token = z.string().min(1).max(4_000);

/** What is sealed into `sess:<hash>:token`. Dates are null when GitHub named none: the token has no end then. */
export const UserTokensSchema = z.object({
  accessToken: token,
  accessExpiresAt: time.nullable(),
  refreshToken: token.nullable(),
  refreshExpiresAt: time.nullable(),
});
export type UserTokens = z.infer<typeof UserTokensSchema>;

/** One field of `acct:<acct>:runs`: a review in the history, readable without its run, which ends long before. */
export const HistoryEntrySchema = z.object({
  v: z.literal(1),
  runId,
  createdAt: time,
  /** When the run and its share link end. */
  expiresAt: time,
  target: ReviewTargetSchema,
  label: z.string().min(1).max(200),
  /** The pull request's title; null when there is none. */
  title: z.string().min(1).max(200).nullable(),
  status: z.enum(["done", "error"]),
  simulated: z.boolean(),
  provider: z.enum(PROVIDER_IDS),
  model: z.string().min(1).max(200),
  mode: z.enum(REVIEW_MODES),
  score: z.number().int().min(1).max(10).nullable(),
  critical: count,
  warning: count,
  info: count,
  /** The findings that were kept. Only these can have notes or be posted. */
  findingIds: z.array(findingId).max(100),
  durationMs: z.number().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  headSha: commitId.nullable(),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

/** One field of `acct:<acct>:tally`: how many findings of a run are handled, so the list needs no notes. */
export const TallyFieldSchema = z.object({ resolved: count, dismissed: count });
export type TallyField = z.infer<typeof TallyFieldSchema>;

/** `s:<finding>`. An open finding has no field. */
export const StatusFieldSchema = z.object({
  v: z.literal(1),
  status: z.enum(["resolved", "dismissed"]),
  at: time,
});
export type StatusField = z.infer<typeof StatusFieldSchema>;

/** `c:<finding>:<comment>` */
export const CommentFieldSchema = z.object({
  v: z.literal(1),
  id: recordId,
  text: z.string().min(1).max(MAX_COMMENT_CHARS),
  at: time,
});
export type CommentField = z.infer<typeof CommentFieldSchema>;

/** `p:<finding>`. `unconfirmed`: the post was sent, and GitHub has not said that it arrived. */
export const PostedFieldSchema = z.object({
  v: z.literal(1),
  state: z.enum(["posted", "unconfirmed"]),
  postId: recordId,
  at: time,
  url: githubUrl.nullable(),
});
export type PostedField = z.infer<typeof PostedFieldSchema>;

/** `acct:<acct>:settings` */
export const AccountSettingsSchema = z.object({
  v: z.literal(1),
  /** Which way the multi-agent switch stands at first. */
  reviewMode: z.enum(REVIEW_MODES),
});
export type AccountSettings = z.infer<typeof AccountSettingsSchema>;

/** For an account that has none stored. */
export const DEFAULT_ACCOUNT_SETTINGS: AccountSettings = { v: 1, reviewMode: "single-agent" };

const line = z.number().int().positive();

/** The body of the review as GitHub gets it (`PullRequestReviewPayload`). */
const PostPayloadSchema = z.object({
  commit_id: commitId,
  event: z.literal("COMMENT"),
  body: z.string().min(1),
  comments: z.array(
    z.object({
      path: z.string().min(1),
      line,
      side: z.literal("RIGHT"),
      start_line: line.optional(),
      start_side: z.literal("RIGHT").optional(),
      body: z.string().min(1),
    }),
  ),
});

/** `acct:<acct>:preview`: exactly what a person was shown, and what is posted after they agree. */
export const PostPreviewRecordSchema = z.object({
  v: z.literal(1),
  previewId: recordId,
  runId,
  owner: z.string().min(1).max(100),
  repo: z.string().min(1).max(100),
  number: line,
  headSha: commitId,
  findingIds: z.array(findingId).min(1).max(MAX_POST_FINDINGS),
  postId: recordId,
  payload: PostPayloadSchema,
  /** SHA-256 of `JSON.stringify(payload)`, in hex. */
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type PostPreviewRecord = z.infer<typeof PostPreviewRecordSchema>;

/** The record, or null for a missing or unusable one. */
export function parseRecord<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}

/** The fields of a hash that hold a usable record. */
export function parseRecords<T>(schema: z.ZodType<T>, fields: ReadonlyMap<string, unknown>): Map<string, T> {
  const records = new Map<string, T>();
  for (const [field, value] of fields) {
    const record = parseRecord(schema, value);
    if (record !== null) records.set(field, record);
  }
  return records;
}
