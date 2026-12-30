/**
 * What the owner of a review notes on its findings: resolved or dismissed, private comments, and what was posted to
 * GitHub. One hash per run (`acct:<acct>:triage:<run>`) with a field for each status, comment and posting mark, so no
 * write can overwrite another one. Notes end a day after the run.
 *
 * None of this may reach a saved run or a share link: those are built without knowing an account.
 *
 * Server-only. Run, finding and comment ids may be any text from a request; whatever is not in the account's own
 * history gives the same answer. The account id comes from the session.
 */
import { UNSAFE_IN_TEXT } from "../patterns";
import { fitCap, redactText, type SecretList } from "../runs/redact";
import { isShareId } from "../runs/share";
import type { AccountStore } from "../store/types";
import { commitWrite } from "./commit";
import { randomId } from "./crypto";
import { findHistoryEntry, isInHistory, removeNotes } from "./history";
import {
  ACCOUNT_TTL_SECONDS,
  accountTallyKey,
  accountTriageKey,
  commentField,
  FINDING_ID_PATTERN,
  parseTriageField,
  postedField,
  RECORD_ID_PATTERN,
  statusField,
  triageTtlSeconds,
} from "./keys";
import { MAX_COMMENT_CHARS, MAX_COMMENTS_PER_RUN } from "./limits";
import {
  type CommentField,
  CommentFieldSchema,
  type HistoryEntry,
  parseRecord,
  type PostedField,
  PostedFieldSchema,
  type StatusField,
  StatusFieldSchema,
  type TallyField,
} from "./types";

export interface FindingComment {
  id: string;
  text: string;
  /** ISO 8601. */
  at: string;
}

/** The notes on one finding. A finding without any is open. */
export interface FindingNotes {
  status: "open" | StatusField["status"];
  /** When it was resolved or dismissed, ISO 8601; null while it is open. */
  statusAt: string | null;
  /** Oldest first. */
  comments: FindingComment[];
  /** `unconfirmed`: it was sent, and GitHub has not said that it arrived. */
  posted: { url: string | null; unconfirmed: boolean } | null;
}

export interface RunRef {
  /** From the session, never from the request. */
  accountId: string;
  runId: string;
  now?: Date;
}

export interface FindingRef extends RunRef {
  findingId: string;
}

export interface RunNotes {
  entry: HistoryEntry;
  /** By finding id; only findings with something noted. */
  notes: Record<string, FindingNotes>;
}

/** The account's own run with its notes, or null when it is not in the history or its notes have ended. */
export async function readRunNotes(
  store: AccountStore,
  { accountId, runId, now = new Date() }: RunRef,
): Promise<RunNotes | null> {
  const entry = await findOpenRun(store, accountId, runId, now);
  if (entry === null) return null;
  return { entry, notes: Object.fromEntries(await readNotes(store, accountId, runId)) };
}

/**
 * Marks a finding as resolved or dismissed, or opens it again, and counts the tally of the run anew. Returns the notes
 * on the finding, or null when there is no such finding in this account's history. Throws when the store fails; the
 * status may then be stored without its tally, and repeating the call puts that right.
 */
export async function setFindingStatus(
  store: AccountStore,
  { accountId, runId, findingId, status, now = new Date() }: FindingRef & { status: FindingNotes["status"] },
): Promise<FindingNotes | null> {
  const entry = await findOpenRun(store, accountId, runId, now);
  if (entry === null || !entry.findingIds.includes(findingId)) return null;

  const key = accountTriageKey(accountId, runId);
  const field = statusField(findingId);
  let notes: ReadonlyMap<string, FindingNotes> = new Map();
  const kept = await commitNotes(store, accountId, runId, async () => {
    if (status === "open") {
      await store.hashDelete(key, [field]);
    } else {
      const record: StatusField = { v: 1, status, at: now.toISOString() };
      await store.hashSet(key, field, record, { ttlSeconds: triageTtlSeconds(entry.expiresAt, now) });
    }
    notes = await recountTally(store, accountId, runId);
  });
  return kept ? (notes.get(findingId) ?? noNotes()) : null;
}

export interface NewComment extends FindingRef {
  /** Made by the caller (`RECORD_ID_PATTERN`), so that a repeated request is known as one. Default: a new one. */
  commentId?: string;
  /** As the person typed it. */
  text: string;
  /** `secretValues(config)`: matched whole only, so nobody can find out a part of one by commenting. */
  secrets: SecretList;
}

export type AddCommentResult =
  | { ok: true; comment: FindingComment }
  /** `not_found`: no such finding in this account's history. The others are about the text and the run's comments. */
  | { ok: false; reason: "not_found" | "empty" | "too_long" | "too_many" };

/**
 * Adds a comment to a finding: cleaned, redacted, at most `MAX_COMMENT_CHARS` long and `MAX_COMMENTS_PER_RUN` in one
 * run. With a `commentId` that the finding already has, nothing is stored, and the result is the comment that is there.
 *
 * Throws when the store fails. Sending it again then adds it once: with the same `commentId`, because it may be stored
 * already; without one, because it is taken back if that is possible.
 */
export async function addComment(
  store: AccountStore,
  { accountId, runId, findingId, commentId: givenId, text, secrets, now = new Date() }: NewComment,
): Promise<AddCommentResult> {
  const cleaned = cleanText(text);
  if (cleaned === "") return { ok: false, reason: "empty" };
  if (cleaned.length > MAX_COMMENT_CHARS) return { ok: false, reason: "too_long" };

  const entry = await findOpenRun(store, accountId, runId, now);
  if (entry === null || !entry.findingIds.includes(findingId)) return { ok: false, reason: "not_found" };

  const key = accountTriageKey(accountId, runId);
  const commentId = givenId ?? randomId();
  const field = commentField(findingId, commentId);
  const stored = parseRecord(CommentFieldSchema, await store.hashGet(key, field));
  if (stored !== null) return { ok: true, comment: { id: stored.id, text: stored.text, at: stored.at } };

  const comment: FindingComment = {
    id: commentId,
    text: fitCap(redactText(cleaned, secrets), MAX_COMMENT_CHARS),
    at: now.toISOString(),
  };
  const record: CommentField = { v: 1, ...comment };
  let full = false;
  try {
    const kept = await commitNotes(store, accountId, runId, async () => {
      await store.hashSet(key, field, record, { ttlSeconds: triageTtlSeconds(entry.expiresAt, now) });
      // Counted afterwards: of several comments at the same time, each one sees those that came before it.
      full = countComments(await store.hashGetAll(key)) > MAX_COMMENTS_PER_RUN;
      if (full) await store.hashDelete(key, [field]);
    });
    if (!kept) return { ok: false, reason: "not_found" };
  } catch (error) {
    // With an id from the caller the same request can have come again meanwhile, and been told that the comment is stored.
    if (givenId === undefined) await store.hashDelete(key, [field]).catch(() => undefined);
    throw error;
  }
  return full ? { ok: false, reason: "too_many" } : { ok: true, comment };
}

/** Deletes one comment. False when there is no such comment in this account's notes. */
export async function deleteComment(
  store: AccountStore,
  { accountId, runId, findingId, commentId }: Omit<FindingRef, "now"> & { commentId: string },
): Promise<boolean> {
  if (!isShareId(runId) || !FINDING_ID_PATTERN.test(findingId) || !RECORD_ID_PATTERN.test(commentId)) return false;
  return (await store.hashDelete(accountTriageKey(accountId, runId), [commentField(findingId, commentId)])) > 0;
}

export interface PostedMarks extends Pick<PostedField, "state" | "postId" | "url"> {
  accountId: string;
  /** The run from `findHistoryEntry`. */
  entry: HistoryEntry;
  /** Kept findings of that run. */
  findingIds: readonly string[];
  now?: Date;
}

/**
 * Marks findings as posted, or as sent without an answer yet. False when the run was deleted meanwhile: the marks are
 * gone again, and nothing may be sent to GitHub any more. Throws for a mark that could not be read again, before
 * anything is written, and when the store fails; some findings may be marked then.
 */
export async function writePostedMarks(
  store: AccountStore,
  { accountId, entry, findingIds, state, postId, url, now = new Date() }: PostedMarks,
): Promise<boolean> {
  const { runId, expiresAt } = entry;
  const record = PostedFieldSchema.parse({ v: 1, state, postId, at: now.toISOString(), url });
  const fields = findingIds.map(postedField);
  const key = accountTriageKey(accountId, runId);
  return commitNotes(store, accountId, runId, async () => {
    const ttlSeconds = triageTtlSeconds(expiresAt, now);
    // All of them settle first, so none is still on its way when the run is looked for again.
    const writes = await Promise.allSettled(fields.map((field) => store.hashSet(key, field, record, { ttlSeconds })));
    const failed = writes.find((write) => write.status === "rejected");
    if (failed !== undefined) throw failed.reason;
  });
}

/** The posting marks of a run by finding id, with when and by which post they were made. */
export async function readPostedMarks(
  store: AccountStore,
  { accountId, runId }: Omit<RunRef, "now">,
): Promise<Map<string, PostedField>> {
  const marks = new Map<string, PostedField>();
  for (const [name, value] of await store.hashGetAll(accountTriageKey(accountId, runId))) {
    const field = parseTriageField(name);
    const mark = field?.kind === "posted" ? parseRecord(PostedFieldSchema, value) : null;
    if (field !== null && mark !== null) marks.set(field.findingId, mark);
  }
  return marks;
}

/**
 * Removes the marks that the post `postId` made on these findings. Marks of another post stay: it can have begun while
 * somebody was still looking for this one on GitHub.
 */
export async function clearPostedMarks(
  store: AccountStore,
  { accountId, runId, findingIds, postId }: Omit<RunRef, "now"> & { findingIds: readonly string[]; postId: string },
): Promise<void> {
  const marks = await readPostedMarks(store, { accountId, runId });
  const own = findingIds.filter((findingId) => marks.get(findingId)?.postId === postId);
  await store.hashDelete(accountTriageKey(accountId, runId), own.map(postedField));
}

/**
 * The entry of a run that can still have notes: they end a day after it (`triageTtlSeconds`). A status written later
 * would be counted as the only one, and the tally of the ended ones would be lost.
 */
async function findOpenRun(
  store: AccountStore,
  accountId: string,
  runId: string,
  now: Date,
): Promise<HistoryEntry | null> {
  const entry = await findHistoryEntry(store, accountId, runId, now);
  return entry !== null && now.getTime() < Date.parse(entry.expiresAt) + 86_400_000 ? entry : null;
}

/** Every write to the notes of a run. Taken back, with all its notes, when the run left the history meanwhile. */
function commitNotes(
  store: AccountStore,
  accountId: string,
  runId: string,
  write: () => Promise<void>,
): Promise<boolean> {
  return commitWrite({
    write,
    stillAllowed: () => isInHistory(store, accountId, runId),
    undo: () => removeNotes(store, accountId, [runId]),
  });
}

async function readNotes(store: AccountStore, accountId: string, runId: string): Promise<Map<string, FindingNotes>> {
  const byFinding = new Map<string, FindingNotes>();
  for (const [name, value] of await store.hashGetAll(accountTriageKey(accountId, runId))) {
    const field = parseTriageField(name);
    if (field === null) continue;
    const notes = byFinding.get(field.findingId) ?? noNotes();
    if (field.kind === "status") {
      const record = parseRecord(StatusFieldSchema, value);
      if (record === null) continue;
      notes.status = record.status;
      notes.statusAt = record.at;
    } else if (field.kind === "comment") {
      const record = parseRecord(CommentFieldSchema, value);
      if (record === null || record.id !== field.commentId) continue;
      notes.comments.push({ id: record.id, text: record.text, at: record.at });
    } else {
      const record = parseRecord(PostedFieldSchema, value);
      if (record === null) continue;
      notes.posted = { url: record.url, unconfirmed: record.state === "unconfirmed" };
    }
    byFinding.set(field.findingId, notes);
  }
  for (const { comments } of byFinding.values()) {
    comments.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1));
  }
  return byFinding;
}

/** Two status changes at the same time need two rounds. More only end a tug-of-war that nobody would see. */
const MAX_TALLY_ROUNDS = 10;

/**
 * Stores how many findings of the run are resolved and dismissed, and returns the notes it was counted from. Counting
 * and storing are two steps, and another change can come between them. So the notes are read again afterwards, until
 * the tally that was stored last is the right one.
 */
async function recountTally(store: AccountStore, accountId: string, runId: string): Promise<Map<string, FindingNotes>> {
  let notes = await readNotes(store, accountId, runId);
  for (let round = 0; round < MAX_TALLY_ROUNDS; round += 1) {
    const stored = tallyOf(notes);
    await store.hashSet(accountTallyKey(accountId), runId, stored, { ttlSeconds: ACCOUNT_TTL_SECONDS.tally });
    notes = await readNotes(store, accountId, runId);
    const counted = tallyOf(notes);
    if (counted.resolved === stored.resolved && counted.dismissed === stored.dismissed) break;
  }
  return notes;
}

function tallyOf(notes: ReadonlyMap<string, FindingNotes>): TallyField {
  const all = [...notes.values()];
  return {
    resolved: all.filter(({ status }) => status === "resolved").length,
    dismissed: all.filter(({ status }) => status === "dismissed").length,
  };
}

/** Counts unreadable ones too: they take the same room. */
function countComments(fields: ReadonlyMap<string, unknown>): number {
  return [...fields.keys()].filter((name) => parseTriageField(name)?.kind === "comment").length;
}

function noNotes(): FindingNotes {
  return { status: "open", statusAt: null, comments: [], posted: null };
}

function cleanText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(UNSAFE_IN_TEXT, "").trim();
}
