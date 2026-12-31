/**
 * Posting findings of a review to its pull request, in the name of the person: a preview first, and then exactly that.
 *
 * - The preview is stored with the text that goes to GitHub, and only the stored text is posted. It is used up by the
 *   first attempt, so a double click posts nothing twice.
 * - One post per review at a time (`post-lock`). Everything that asks GitHub while the lock is held ends before it does.
 * - The findings are marked before the request, not after it. When GitHub's answer gets lost, the marks say that there
 *   may be a review, and nobody posts these findings again before it was looked for.
 * - The pull request is read again right before the post: public, same name, no new commits.
 *
 * Server-only. The run must come from the person's own history. Nothing of GitHub's answers, and no text of a finding, is
 * logged.
 */
import { buildRunReport } from "../agent/report";
import { type CoreConfig, secretValues } from "../config";
import type { GitHubClient } from "../github/client";
import { isAppInstalledOn, readPullRequest } from "../github/connected";
import type { PullRequestReviewPayload } from "../github/review-comments";
import { createGitHubSource } from "../github/source";
import {
  buildUserReview,
  findUserReview,
  fitsGitHub,
  type PostRefusal,
  postUserReview,
  type PostUserReviewResult,
} from "../github/user-review";
import { createRedactor } from "../runs/redact";
import { loadRun } from "../runs/share";
import { jsonByteLength } from "../source/reviewed";
import type { GitHubPrTarget } from "../source/types";
import type { AccountStore } from "../store/types";
import { commitWrite } from "./commit";
import { randomId, sha256Hex } from "./crypto";
import { isInHistory } from "./history";
import { ACCOUNT_TTL_SECONDS, accountPreviewKey, postLockKey } from "./keys";
import { MAX_POST_BYTES, MAX_POST_FINDINGS } from "./limits";
import { isEpochCurrent, type LiveSession } from "./sessions";
import { clearPostedMarks, readPostedMarks, writePostedMarks } from "./triage";
import { type HistoryEntry, parseRecord, type PostedField, type PostPreviewRecord, PostPreviewRecordSchema } from "./types";
import { type UserTokenDeps, withUserClient } from "./user-token";

/** An `AccountContext` of the web app fits. Pass it on as it is: a copy can lose its configuration. */
export interface PostingDeps extends UserTokenDeps {
  config: CoreConfig;
  session: LiveSession;
}

/** The codes of the account API, with what they need to say more. */
export interface PostFailure {
  ok: false;
  code:
    | "not_found"
    | "invalid"
    | "not_public"
    | "not_installed"
    | "cannot_post"
    | "stale_head"
    | "moved"
    | "already_posted"
    | "in_progress"
    | "preview_expired"
    | "positions_rejected"
    | "too_large"
    | "github_limited"
    | "github_reauth"
    | "post_unknown"
    | "unavailable";
  /** For people, where the text of the code does not say enough. */
  message?: string;
  /** With `moved`: the new `owner/repo` of a public repository, else null. */
  movedTo?: string | null;
}

const fail = (code: PostFailure["code"], more: Omit<PostFailure, "ok" | "code"> = {}): PostFailure => ({
  ok: false,
  code,
  ...more,
});

/** For everything the preview asks GitHub. */
const PREVIEW_TIMEOUT_MS = 40_000;

/** The post as a whole ends before its lock does (`ACCOUNT_TTL_SECONDS.postLock`). */
const POST_TIMEOUT_MS = 45_000;
/** The request itself, so there is time left to look whether it arrived. */
const SEND_TIMEOUT_MS = 25_000;

/** GitHub can still be creating a review whose answer got lost a moment ago. A post is long over by then. */
const UNCONFIRMED_MS = 5 * 60_000;

/* ---- Preview ------------------------------------------------------------------------------------------------------- */

export interface PostPreviewRequest {
  /** The person's own review, from `findHistoryEntry`. */
  entry: HistoryEntry;
  findingIds: readonly string[];
  /** `inline`: on their lines where the diff has them. `body`: all in one comment. */
  placement: "inline" | "body";
  signal: AbortSignal;
}

/** What is posted if the person agrees. Takes the place of the review's last preview. Writes nothing to GitHub. */
export async function createPostPreview(
  deps: PostingDeps,
  { entry, findingIds, placement, signal }: PostPreviewRequest,
): Promise<{ ok: true; preview: PostPreviewRecord; expiresAt: string } | PostFailure> {
  const { config, now, session, store } = deps;
  const { accountId } = session;
  const { headSha, runId, target } = entry;
  if (target.kind !== "github_pr" || entry.status !== "done") {
    return fail("invalid", { message: "Only a finished review of a pull request can be posted." });
  }
  const problem = selectionProblem(entry, findingIds);
  if (problem !== null) return fail("invalid", { message: problem });

  // The history outlives its runs.
  const run = await loadRun(store, runId, { now });
  if (run === null) return fail("not_found");
  const { events, label, model, provider, simulated } = run;
  const report = buildRunReport(events, { label, runBy: { provider, model, simulated } });
  const findings = report.findings.filter(({ id }) => findingIds.includes(id));
  if (findings.length !== findingIds.length) return fail("not_found");
  // Without the commit that was reviewed, nobody can tell whether the findings still fit.
  if (headSha === null) return fail("stale_head");

  if ((await store.get(postLockKey(accountId, runId))) !== null) return fail("in_progress");

  const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(PREVIEW_TIMEOUT_MS)]) };
  const result = await withUserClient(deps, session, async (client, token) => {
    const earlier = await settleEarlierPosts(deps, client, { target, headSha, entry, findingIds }, options);
    if (earlier !== null) return fail(earlier);
    const refused = await checkPullRequest(client, target, headSha, options);
    if (refused !== null) return refused;
    if (!(await isAppInstalledOn(client, target, options))) return fail("not_installed");

    const postId = randomId();
    const payload = buildUserReview({
      ...report,
      findings,
      placement,
      changedFiles: placement === "inline" ? await readChangedFiles(client, target, options) : null,
      headSha,
      postId,
      redact: createRedactor([token, ...secretValues(config)]),
    });
    return { ok: true as const, postId, payload };
  });
  if (!result.ok) return fail(result.reason === "reauth" ? "github_reauth" : "unavailable");
  if (!result.value.ok) return result.value;

  const { payload, postId } = result.value;
  if (!fitsGitHub(payload) || jsonByteLength(payload) > MAX_POST_BYTES) return fail("too_large");
  const { owner, repo, number } = target;
  const preview = PostPreviewRecordSchema.parse({
    v: 1,
    previewId: randomId(),
    runId,
    owner,
    repo,
    number,
    headSha,
    findingIds,
    postId,
    payload,
    contentHash: hashOf(payload),
  });
  const key = accountPreviewKey(accountId, runId);
  const ttlSeconds = ACCOUNT_TTL_SECONDS.preview;
  const kept = await commitWrite({
    write: () => store.set(key, preview, { ttlSeconds }),
    // The preview holds findings of the review, so it goes with the review as well as with the account's data.
    stillAllowed: async () => (await isEpochCurrent(store, session)) && (await isInHistory(store, accountId, runId)),
    undo: () => store.del(key),
  });
  if (!kept) return fail("not_found");
  return { ok: true, preview, expiresAt: new Date(now.getTime() + ttlSeconds * 1000).toISOString() };
}

/** What is wrong with the selection, for people; null when nothing is. */
function selectionProblem(entry: HistoryEntry, findingIds: readonly string[]): string | null {
  if (findingIds.length === 0) return "Choose at least one finding.";
  if (findingIds.length > MAX_POST_FINDINGS) return `Choose at most ${MAX_POST_FINDINGS} findings.`;
  if (new Set(findingIds).size !== findingIds.length) return "A finding was chosen twice.";
  if (!findingIds.every((id) => entry.findingIds.includes(id))) return "Choose findings of this review.";
  return null;
}

function readChangedFiles(client: GitHubClient, target: GitHubPrTarget, options: { signal: AbortSignal }) {
  // Only the list of changed files is read here, never a file.
  return createGitHubSource(target, { client, maxFileBytes: 1, authenticated: true }).changedFiles(options);
}

/** Null when the pull request is still the one that was reviewed, on a public repository. */
async function checkPullRequest(
  client: GitHubClient,
  target: { owner: string; repo: string; number: number },
  headSha: string,
  options: { signal: AbortSignal },
): Promise<PostFailure | null> {
  const pull = await readPullRequest(client, target, options);
  if (pull.ok) return pull.headSha === headSha ? null : fail("stale_head");
  if (pull.code === "moved") return fail("moved", { movedTo: pull.movedTo });
  return fail(pull.code === "cannot_read" ? "cannot_post" : pull.code);
}

/**
 * Null when none of these findings is on the pull request, or may be. An earlier post without an answer is looked up on
 * GitHub, once it is old enough for the result to count, and its marks are set right.
 */
async function settleEarlierPosts(
  { now, session, store }: PostingDeps,
  client: GitHubClient,
  about: { target: GitHubPrTarget; headSha: string; entry: HistoryEntry; findingIds: readonly string[] },
  { signal }: { signal: AbortSignal },
): Promise<"already_posted" | "post_unknown" | null> {
  const { accountId } = session;
  const { target, headSha, entry, findingIds } = about;
  const { owner, repo, number } = target;
  const { runId } = entry;
  const marks = await readPostedMarks(store, { accountId, runId });
  const known = judgeMarks(marks, findingIds, now);
  if (known !== "look") return known;

  let result: "already_posted" | "post_unknown" | null = null;
  for (const postId of new Set(findingIds.flatMap((id) => marks.get(id)?.postId ?? []))) {
    const review = await findUserReview({ client, owner, repo, number, accountId, postId, commitId: headSha, signal });
    const ofThisPost = [...marks].filter(([, mark]) => mark.postId === postId).map(([id]) => id);
    if (review.status === "found") {
      const { url } = review;
      await writePostedMarks(store, { accountId, entry, findingIds: ofThisPost, state: "posted", postId, url, now });
      result = "already_posted";
    } else if (review.status === "absent") {
      await clearPostedMarks(store, { accountId, runId, findingIds: ofThisPost, postId });
    } else {
      result ??= "post_unknown";
    }
  }
  return result;
}

/** What the marks on these findings say by themselves. `look`: only GitHub knows. */
function judgeMarks(
  marks: ReadonlyMap<string, PostedField>,
  findingIds: readonly string[],
  now: Date,
): "already_posted" | "post_unknown" | "look" | null {
  const own = findingIds.flatMap((id) => marks.get(id) ?? []);
  if (own.length === 0) return null;
  if (own.some(({ state }) => state === "posted")) return "already_posted";
  return own.some(({ at }) => now.getTime() - Date.parse(at) < UNCONFIRMED_MS) ? "post_unknown" : "look";
}

const hashOf = (payload: PullRequestReviewPayload): string => sha256Hex(JSON.stringify(payload));

/* ---- Post ---------------------------------------------------------------------------------------------------------- */

export interface PostReviewRequest {
  /** The person's own review, from `findHistoryEntry`. */
  entry: HistoryEntry;
  previewId: string;
  contentHash: string;
  /** Milliseconds, for tests. */
  timeouts?: { post: number; send: number };
}

export interface PostedReview {
  ok: true;
  url: string;
  /** Findings on their lines, and in the text of the review. */
  inlineCount: number;
  bodyCount: number;
}

/**
 * Posts the preview that the person has seen. Deliberately without the signal of the request: when somebody closes the
 * page in the middle of it, stopping would only leave open whether the review exists.
 */
export async function postReview(
  deps: PostingDeps,
  { entry, previewId, contentHash, timeouts }: PostReviewRequest,
): Promise<PostedReview | PostFailure> {
  const { session, store } = deps;
  const { accountId } = session;
  const { runId } = entry;
  const preview = parseRecord(PostPreviewRecordSchema, await store.take(accountPreviewKey(accountId, runId)));
  // The hash is worked out again, so a changed text in the store does not pass either.
  const isSeen =
    preview !== null &&
    preview.previewId === previewId &&
    preview.runId === runId &&
    hashOf(preview.payload) === contentHash;
  if (!isSeen) return fail("preview_expired");

  // The clock starts before the lock, so it runs out first.
  const deadline = AbortSignal.timeout(timeouts?.post ?? POST_TIMEOUT_MS);
  const release = await takePostLock(store, postLockKey(accountId, runId));
  if (release === null) return fail("in_progress");
  try {
    return await postLocked(deps, entry, preview, deadline, timeouts?.send ?? SEND_TIMEOUT_MS);
  } finally {
    await release();
  }
}

async function postLocked(
  deps: PostingDeps,
  entry: HistoryEntry,
  preview: PostPreviewRecord,
  deadline: AbortSignal,
  sendMs: number,
): Promise<PostedReview | PostFailure> {
  const { now, session, store } = deps;
  const { accountId } = session;
  const { runId } = entry;
  const { findingIds, headSha, number, owner, payload, postId, repo } = preview;
  const clearMarks = () => clearPostedMarks(store, { accountId, runId, findingIds, postId });
  const mark = (state: PostedField["state"], url: string | null) =>
    writePostedMarks(store, { accountId, entry, findingIds, state, postId, url, now });

  // Another post can have happened since the preview.
  const marks = judgeMarks(await readPostedMarks(store, { accountId, runId }), findingIds, now);
  if (marks !== null) return fail(marks === "look" ? "post_unknown" : marks);

  const result = await withUserClient(deps, session, async (client): Promise<PostedReview | PostFailure> => {
    const target = { client, owner, repo, number };
    const refused = await checkPullRequest(client, preview, headSha, { signal: deadline });
    if (refused !== null) return refused;

    try {
      if (!(await mark("unconfirmed", null))) return fail("not_found");
    } catch (error) {
      // Some of the marks can be there, and nothing was sent.
      await quietly("remove posting marks", clearMarks);
      throw error;
    }

    let sent: PostUserReviewResult = await postUserReview({
      ...target,
      payload,
      signal: AbortSignal.any([deadline, AbortSignal.timeout(sendMs)]),
    });
    // From here on nothing may throw: the answer has to say what happened to the review.
    if (sent.status === "unknown") {
      const look = { ...target, accountId, postId, commitId: headSha, signal: deadline };
      const found = await quietly("look for a posted review", () => findUserReview(look));
      if (found?.status === "found") sent = { status: "posted", url: found.url };
    }
    if (sent.status === "unknown") return fail("post_unknown");
    if (sent.status === "refused") {
      await quietly("remove posting marks", clearMarks);
      return refusal(sent.reason);
    }
    const { url } = sent;
    // If this fails, the marks stay unconfirmed, and the next preview finds the review.
    await quietly("mark findings as posted", () => mark("posted", url));
    const inlineCount = payload.comments.length;
    return { ok: true, url, inlineCount, bodyCount: findingIds.length - inlineCount };
  });
  if (!result.ok) return fail(result.reason === "reauth" ? "github_reauth" : "unavailable");
  return result.value;
}

function refusal(reason: PostRefusal): PostFailure {
  if (reason === "moved") return fail("moved", { movedTo: null });
  if (reason !== "pending_review") return fail(reason);
  return fail("cannot_post", {
    message: "You have an unfinished review on this pull request. Submit or discard it on GitHub, then post again.",
  });
}

/** Null when a post of this review is under way, else what gives the lock back. */
async function takePostLock(store: AccountStore, key: string): Promise<(() => Promise<void>) | null> {
  const nonce = randomId();
  const created = await store.setIfAbsent(key, nonce, { ttlSeconds: ACCOUNT_TTL_SECONDS.postLock });
  // A broken connection makes the store's client repeat itself, and then the lock is there because of us.
  if (!created && (await store.get(key)) !== nonce) return null;
  return async () => {
    await quietly("release a posting lock", async () => {
      // Its time may have run out, and then it can belong to somebody else.
      if ((await store.get(key)) === nonce) await store.del(key);
    });
  };
}

/** The result, or undefined after a failure that must not decide the answer. */
async function quietly<T>(what: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    // Messages of the store's client quote what was stored.
    console.error(`Could not ${what}:`, error instanceof Error ? error.name : "unknown");
    return undefined;
  }
}
