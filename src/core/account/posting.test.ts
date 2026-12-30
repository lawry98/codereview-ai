/** Preview and post with the real store SDK, token handling and Octokit over fakes. What a text may hold: `user-review.test.ts`. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type FakeUser, installAccounts, OCTOCAT, type TestAccounts } from "../../test/account-fixtures";
import {
  done,
  failure,
  makeFinding,
  report,
  reviewedSource,
  richRun,
  SINGLE_INPUTS,
  singleRun,
  stampRun,
  step,
} from "../../test/run-fixtures";
import { getConfig } from "../config";
import type { RunEvent } from "../events";
import {
  createFakeUserApi,
  type FakeUserApi,
  installationJson,
  type PostedJson,
} from "../github/__fixtures__/user-api";
import { userReviewMarker } from "../github/user-review";
import * as core from "../index";
import type { FindingWithId } from "../review/schema";
import type { RunRecording } from "../runs/recording";
import { createShareId, runKey, saveRun } from "../runs/share";
import { getStore } from "../store";
import type { AccountStore } from "../store/types";
import { type AccountKeys, deriveAccountKeys } from "./crypto";
import { deleteHistoryRun, historyEntryOf, recordHistory } from "./history";
import { accountPreviewKey, accountTriageKey, postLockKey } from "./keys";
import { createPostPreview, postReview, type PostFailure, type PostingDeps } from "./posting";
import { createSession, endAllSessions, type LiveSession } from "./sessions";
import { readPostedMarks } from "./triage";
import type { HistoryEntry, PostPreviewRecord } from "./types";

const START = new Date("2026-12-29T12:00:00.000Z");
const MINUTE = 60_000;
const HEAD = reviewedSource().headSha;
const ME = String(OCTOCAT.id);

let app: TestAccounts;
let api: FakeUserApi;
let store: AccountStore;
let keys: AccountKeys;
let session: LiveSession;
let entry: HistoryEntry;

/** As a new request would have it. */
const deps = (as: LiveSession = session): PostingDeps => ({
  config: getConfig(),
  store,
  keys,
  session: as,
  now: new Date(),
});

async function startSession(user: FakeUser = OCTOCAT, ownToken?: string): Promise<LiveSession> {
  const issued = app.github.issueToken(user);
  if (ownToken !== undefined) issued.accessToken = ownToken;
  const { accessToken, refreshToken, expiresAt } = issued;
  const created = await createSession(store, keys, {
    accountId: String(user.id),
    login: user.login,
    tokens: {
      accessToken,
      accessExpiresAt: new Date(expiresAt).toISOString(),
      refreshToken,
      refreshExpiresAt: new Date(START.getTime() + 180 * 24 * 60 * MINUTE).toISOString(),
    },
    now: new Date(),
  });
  if (created === null) throw new Error("No session was created.");
  return created.session;
}

const runWith = (findings: FindingWithId[]) =>
  stampRun([
    step("s1", "Step 1", "review"),
    ...findings.flatMap((finding) => report("s1", `c-${finding.id}`, finding)),
    done({ findingCount: findings.length }),
  ]);

/** A review in the history of the account, saved as the review route saves one. */
async function addReview(events: RunEvent[] = richRun(), overrides: Partial<RunRecording> = {}): Promise<HistoryEntry> {
  const recording: RunRecording = {
    v: 1,
    id: createShareId(),
    createdAt: new Date().toISOString(),
    expiresAt: null,
    target: { kind: "github_pr", owner: "acme", repo: "projects-api", number: 42 },
    label: "acme/projects-api#42",
    provider: "anthropic",
    model: "claude-opus-5-5",
    simulated: false,
    events,
    source: reviewedSource(),
    ...overrides,
  };
  const saved = await saveRun(store, recording, { ttlSeconds: 30 * 86_400, secrets: [] });
  if (!saved.saved) throw new Error("The review was too large.");
  const added = historyEntryOf(saved.recording);
  await recordHistory(store, ME, added, { stillAllowed: async () => true });
  return added;
}

beforeEach(async () => {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  app = installAccounts();
  api = createFakeUserApi({
    userOf: (request) => {
      const token = request.headers.get("authorization")?.replace(/^token /, "");
      return app.github.liveTokens().find((live) => live.accessToken === token)?.user ?? null;
    },
    headSha: HEAD,
    files: reviewedSource().files,
  });
  app.github.intercept = (request) => api.answer(request);
  store = getStore();
  keys = deriveAccountKeys(app.secrets.sessionSecret);
  session = await startSession();
  entry = await addReview();
  app.github.requests.length = 0;
});
afterEach(() => {
  app.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Choice {
  of?: HistoryEntry;
  findingIds?: string[];
  placement?: "inline" | "body";
}
const tryPreview = ({ of = entry, findingIds = ["f1", "f2", "f4"], placement = "inline" }: Choice = {}) =>
  createPostPreview(deps(), { entry: of, findingIds, placement, signal: new AbortController().signal });

async function preview(choice?: Choice): Promise<PostPreviewRecord> {
  const result = await tryPreview(choice);
  if (!result.ok) throw new Error(`No preview: ${result.code}`);
  return result.preview;
}

const post = ({ previewId, contentHash }: PostPreviewRecord, timeouts?: { post: number; send: number }) =>
  postReview(deps(), { entry, previewId, contentHash, timeouts });

const marks = async () => Object.fromEntries(await readPostedMarks(store, { accountId: ME, runId: entry.runId }));
const refused = (code: PostFailure["code"], more: Partial<PostFailure> = {}) => ({ ok: false, code, ...more });
const isFree = async () => (await store.get(postLockKey(ME, entry.runId))) === null;
const lookups = () => app.github.requests.filter((request) => request === "GET /repos/acme/projects-api/pulls/42/reviews").length;

it("is part of the public API of core", () => {
  for (const name of ["createPostPreview", "postReview", "listConnectedRepositories", "listPullRequests", "appInstallUrl"]) {
    expect(typeof core[name as keyof typeof core], name).toBe("function");
  }
});

describe("a post", () => {
  it("is the preview, byte for byte, once", async () => {
    const shown = await preview();
    expect(api.posts).toEqual([]);
    expect(shown.payload.comments.map(({ path, line, start_line }) => [path, start_line, line])).toEqual([
      ["src/middleware/auth.js", 23, 28],
      ["src/routes/projects.js", 9, 12],
    ]);
    expect(shown.payload.body).toContain("#### `src/middleware/auth.js:34`");

    expect(await post(shown)).toEqual({
      ok: true,
      url: "https://github.com/acme/projects-api/pull/42#pullrequestreview-1000",
      inlineCount: 2,
      bodyCount: 1,
    });
    expect(api.posts).toHaveLength(1);
    // The same characters, in the same order.
    const { commit_id, event, body, comments } = shown.payload;
    expect(api.posts[0]).toBe(
      JSON.stringify({ ...(JSON.parse(api.posts[0]) as PostedJson), commit_id, event, body, comments }),
    );
    expect(JSON.parse(api.posts[0])).toEqual(shown.payload);
    expect(event).toBe("COMMENT");
    expect(commit_id).toBe(HEAD);

    const mark = { v: 1, state: "posted", postId: shown.postId, at: START.toISOString() };
    const url = "https://github.com/acme/projects-api/pull/42#pullrequestreview-1000";
    expect(await marks()).toEqual({ f1: { ...mark, url }, f2: { ...mark, url }, f4: { ...mark, url } });
    expect(await isFree()).toBe(true);
    expect(await store.get(accountPreviewKey(ME, entry.runId))).toBeNull();

    // The preview is used up, and the findings are there.
    expect(await post(shown)).toEqual(refused("preview_expired"));
    expect(await tryPreview({ findingIds: ["f5", "f4"] })).toEqual(refused("already_posted"));
    expect(api.posts).toHaveLength(1);
    // The others can still go.
    expect(await post(await preview({ findingIds: ["f5"] }))).toMatchObject({ ok: true });
  });

  it("puts everything into one comment when asked to, and then needs no diff", async () => {
    const shown = await preview({ placement: "body" });
    expect(shown.payload.comments).toEqual([]);
    expect(app.github.requests.join()).not.toContain("/files");
    expect(await post(shown)).toMatchObject({ ok: true, inlineCount: 0, bodyCount: 3 });
    expect(JSON.parse(api.posts[0])).not.toHaveProperty("comments");
  });

  it("happens once when it is sent twice at the same moment", async () => {
    const shown = await preview();
    const results = await Promise.all([post(shown), post(shown), post(shown)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([refused("preview_expired"), refused("preview_expired")]);
    expect(api.posts).toHaveLength(1);
  });

  it("needs the very preview that was shown", async () => {
    const other = await addReview();
    for (const wrong of [
      (shown: PostPreviewRecord) => ({ ...shown, previewId: "A".repeat(22) }),
      (shown: PostPreviewRecord) => ({ ...shown, contentHash: "0".repeat(64) }),
      (shown: PostPreviewRecord) => ({ ...shown, previewId: "", contentHash: "" }),
    ]) {
      expect(await post(wrong(await preview()))).toEqual(refused("preview_expired"));
    }
    // Of another review, though it is the same person's.
    const { previewId, contentHash } = await preview({ of: other });
    expect(await postReview(deps(), { entry, previewId, contentHash })).toEqual(refused("preview_expired"));
    // An older one: a review has one preview.
    const older = await preview();
    await preview();
    expect(await post(older)).toEqual(refused("preview_expired"));
    expect(api.posts).toEqual([]);
  });

  it("works for two reviews that are looked at side by side", async () => {
    const other = await addReview();
    const [first, second] = [await preview(), await preview({ of: other })];
    expect(await post(first)).toMatchObject({ ok: true });
    const { previewId, contentHash } = second;
    // Asked for with the wrong review, it is still there for its own.
    expect(await postReview(deps(), { entry, previewId, contentHash })).toEqual(refused("preview_expired"));
    expect(await postReview(deps(), { entry: other, previewId, contentHash })).toMatchObject({ ok: true });
    expect(api.posts).toHaveLength(2);
  });

  it("is refused when the stored text is not the one that was shown", async () => {
    const shown = await preview();
    const changed = { ...shown, payload: { ...shown.payload, body: `${shown.payload.body}!` } };
    await store.set(accountPreviewKey(ME, entry.runId), changed, { ttlSeconds: 60 });
    expect(await post(shown)).toEqual(refused("preview_expired"));
    for (const broken of ["text", { ...shown, payload: { ...shown.payload, event: "APPROVE" } }]) {
      await store.set(accountPreviewKey(ME, entry.runId), broken, { ttlSeconds: 60 });
      expect(await post(shown)).toEqual(refused("preview_expired"));
    }
    expect(api.posts).toEqual([]);
  });

  it("belongs to the account that saw the preview", async () => {
    const shown = await preview();
    const other = await startSession({ id: 9_919, login: "somebody-else" });
    const { previewId, contentHash } = shown;
    expect(await postReview(deps(other), { entry, previewId, contentHash })).toEqual(refused("preview_expired"));
    expect(await post(shown)).toMatchObject({ ok: true });
  });

  it("uses the token of the person, never the server's", async () => {
    app.restore();
    app = installAccounts({ env: { GITHUB_TOKEN: `ghp_${"q1W2".repeat(9)}` } });
    const tokens: (string | null)[] = [];
    app.github.intercept = (request) => {
      tokens.push(request.headers.get("authorization"));
      return api.answer(request);
    };
    store = getStore();
    keys = deriveAccountKeys(app.secrets.sessionSecret);
    session = await startSession();
    entry = await addReview();
    expect(await post(await preview())).toMatchObject({ ok: true });
    expect(new Set(tokens)).toEqual(new Set([`token ${app.github.tokens[0].accessToken}`]));
  });
});

/** What can have changed on GitHub, and what is said about it. */
const CHANGES: [string, () => void, Partial<PostFailure> & { code: PostFailure["code"] }][] = [
  ["the repository is private now", () => void (api.pull.base.repo.private = true), { code: "not_public" }],
  ["the repository is internal", () => void (api.pull.base.repo.visibility = "internal"), { code: "not_public" }],
  [
    "the repository has another name",
    () => void (api.pull.base.repo.full_name = "newcorp/projects-api"),
    { code: "moved", movedTo: "newcorp/projects-api" },
  ],
  [
    "it has another name and is private",
    () => void (api.pull.base.repo = { full_name: "newcorp/secret", private: true, visibility: "private" }),
    { code: "not_public" },
  ],
  ["there are new commits", () => void (api.pull.head.sha = "b".repeat(40)), { code: "stale_head" }],
  ["the pull request is gone", () => refuseReads(404), { code: "cannot_post" }],
  ["the person may not read it any more", () => refuseReads(403), { code: "cannot_post" }],
];

function refuseReads(status: number) {
  const { answer } = api;
  api.answer = async (request) =>
    request.url.endsWith("/pulls/42") ? Response.json({ message: "No" }, { status }) : answer(request);
}

describe("before a preview", () => {
  it.each(CHANGES)("is refused when %s", async (_, change, failure) => {
    change();
    const result = await tryPreview();
    expect(result).toEqual({ ok: false, ...failure });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(app.upstash.keys()).not.toContain(accountPreviewKey(ME, entry.runId));
    expect(app.github.requests.join()).not.toMatch(/files|POST/);
  });

  it.each([
    ["not installed there", () => void (api.installations = [])],
    ["suspended", () => void (api.installations[0].suspended_at = START.toISOString())],
    [
      "installed on other repositories only",
      () => {
        api.installations = [installationJson(7, "acme", { repository_selection: "selected" })];
        api.repositories[7] = [];
      },
    ],
  ])("the App must be on the repository: %s", async (_, change) => {
    change();
    expect(await tryPreview()).toEqual(refused("not_installed"));
  });

  it.each([
    [[], "Choose at least one finding."],
    [Array.from({ length: 31 }, (_, index) => `f${index}`), "Choose at most 30 findings."],
    [["f1", "f1"], "A finding was chosen twice."],
    [["f1", "f99"], "Choose findings of this review."],
    // f3 was merged into f1, and f6 was dropped.
    [["f3"], "Choose findings of this review."],
    [["f6"], "Choose findings of this review."],
    [["__proto__"], "Choose findings of this review."],
  ])("the selection must make sense: %j", async (findingIds, message) => {
    expect(await tryPreview({ findingIds })).toEqual(refused("invalid", { message }));
    expect(app.github.requests).toEqual([]);
  });

  it("the review must be a finished one of a pull request", async () => {
    const message = "Only a finished review of a pull request can be posted.";
    const failed = await addReview(stampRun([...SINGLE_INPUTS, failure()]));
    expect(failed.findingIds).toContain("f1");
    expect(await tryPreview({ of: failed, findingIds: ["f1"] })).toEqual(refused("invalid", { message }));
    const target = { kind: "github_repo", owner: "acme", repo: "projects-api", ref: null } as const;
    const whole = await addReview(singleRun(), { target });
    expect(await tryPreview({ of: whole, findingIds: ["f1"] })).toEqual(refused("invalid", { message }));
    expect(app.github.requests).toEqual([]);
  });

  it("the review itself must still be there, with the commit it was about", async () => {
    const unknown = await addReview(richRun(), { source: undefined });
    expect(unknown.headSha).toBeNull();
    expect(await tryPreview({ of: unknown })).toEqual(refused("stale_head"));
    await store.del(runKey(entry.runId));
    expect(await tryPreview()).toEqual(refused("not_found"));
    expect(app.github.requests).toEqual([]);
  });

  it("the text must fit", async () => {
    const huge = (id: string) => makeFinding({ id, issue: "x".repeat(25_000), line: null });
    const large = await addReview(runWith([huge("f1"), huge("f2"), huge("f3")]));
    expect(await tryPreview({ of: large, findingIds: ["f1", "f2", "f3"] })).toEqual(refused("too_large"));
    expect(await tryPreview({ of: large, findingIds: ["f1", "f2"] })).toMatchObject({ ok: true });
  });

  it("removes the person's token and the server's secrets from the text", async () => {
    // Not in the form of today's tokens, which would be found by that alone.
    const own = "next-years-token-0123456789";
    session = await startSession(OCTOCAT, own);
    const leaky = await addReview(
      runWith([makeFinding({ id: "f1", issue: `${own} and ${app.secrets.sessionSecret}` })]),
    );
    const { payload } = await preview({ of: leaky, findingIds: ["f1"] });
    expect(JSON.stringify(payload)).toContain("[REDACTED] and [REDACTED]");
  });

  it("everything that GitHub asks for comes first: limits and an ended sign-in", async () => {
    const { answer } = api;
    api.answer = async () => Response.json({}, { status: 403, headers: { "x-ratelimit-remaining": "0" } });
    await expect(tryPreview()).rejects.toMatchObject({ kind: "rate_limit" });
    api.answer = answer;
    app.github.tokensExpire = false;
    app.github.tokens.forEach((token) => (token.revoked = true));
    expect(await tryPreview()).toEqual(refused("github_reauth"));
  });
});

describe("between preview and post", () => {
  it.each(CHANGES)("is refused when %s", async (_, change, failure) => {
    const shown = await preview();
    change();
    expect(await post(shown)).toEqual({ ok: false, ...failure });
    expect(api.posts).toEqual([]);
    expect(await marks()).toEqual({});
    expect(await isFree()).toBe(true);
  });

  it("a deleted review is not posted any more, and gets no marks", async () => {
    const shown = await preview();
    // Not through `deleteHistoryRun`: that removes the preview as well, and this is about the moment after it was taken.
    const { answer } = api;
    api.answer = async (request) => {
      if (request.url.endsWith("/pulls/42")) await deleteHistoryRun(store, ME, entry.runId);
      return answer(request);
    };
    expect(await post(shown)).toEqual(refused("not_found"));
    expect(api.posts).toEqual([]);
    expect(app.upstash.keys()).not.toContain(accountTriageKey(ME, entry.runId));
  });

  it("the preview goes with the review, and with everything", async () => {
    const shown = await preview();
    await deleteHistoryRun(store, ME, entry.runId);
    expect(await post(shown)).toEqual(refused("preview_expired"));

    entry = await addReview();
    const { answer } = api;
    api.answer = async (request) => {
      if (request.url.includes("/files")) await endAllSessions(store, ME);
      return answer(request);
    };
    expect(await tryPreview()).toEqual(refused("not_found"));
    expect(app.upstash.keys()).not.toContain(accountPreviewKey(ME, entry.runId));
  });

  it("a preview is good for 15 minutes", async () => {
    const result = await tryPreview();
    expect(result).toMatchObject({ ok: true, expiresAt: "2026-12-29T12:15:00.000Z" });
    expect(app.upstash.ttl(accountPreviewKey(ME, entry.runId))).toBe(900);
  });
});

/** Every row of the table of answers. */
const REFUSALS: [string, () => Response, Partial<PostFailure> & { code: PostFailure["code"] }][] = [
  ["301", () => redirect(301), { code: "moved", movedTo: null }],
  ["307", () => redirect(307), { code: "moved", movedTo: null }],
  ["422", () => Response.json({ message: "Unprocessable Entity" }, { status: 422 }), { code: "positions_rejected" }],
  [
    "422, a review is pending",
    () => Response.json({ errors: ["User can only have one pending review per pull request"], message: "x" }, { status: 422 }),
    {
      code: "cannot_post",
      message: "You have an unfinished review on this pull request. Submit or discard it on GitHub, then post again.",
    },
  ],
  ["401", () => Response.json({}, { status: 401 }), { code: "github_reauth" }],
  ["403", () => Response.json({}, { status: 403 }), { code: "cannot_post" }],
  ["404", () => Response.json({}, { status: 404 }), { code: "cannot_post" }],
  ["429", () => Response.json({}, { status: 429 }), { code: "github_limited" }],
  ["403 with a limit", () => Response.json({}, { status: 403, headers: { "retry-after": "60" } }), { code: "github_limited" }],
];

/** To another repository, which would take the review if somebody followed. */
const redirect = (status: number) =>
  new Response(null, { status, headers: { location: "https://api.github.com/repositories/9/pulls/42/reviews" } });

describe("GitHub's answer to a post", () => {
  it.each(REFUSALS)("%s: nothing was created, so the findings can be posted again", async (_, answer, failure) => {
    const shown = await preview();
    api.onPost = answer;
    expect(await post(shown)).toEqual({ ok: false, ...failure });
    expect(api.posts).toHaveLength(1);
    expect(await marks()).toEqual({});
    expect(await isFree()).toBe(true);
    expect(lookups()).toBe(0);

    api.onPost = null;
    expect(await post(await preview())).toMatchObject({ ok: true });
    expect(api.reviews).toHaveLength(1);
  });

  it("is a success when only the answer got lost", async () => {
    for (const lose of [
      () => Response.json({}, { status: 502 }),
      () => Response.json({ id: 5 }),
      () => {
        throw new TypeError("fetch failed");
      },
    ]) {
      entry = await addReview();
      const shown = await preview();
      api.onPost = (create) => {
        create();
        return lose();
      };
      const url = `https://github.com/acme/projects-api/pull/42#pullrequestreview-${1000 + api.reviews.length}`;
      expect(await post(shown)).toEqual({ ok: true, url, inlineCount: 2, bodyCount: 1 });
      expect(await marks()).toMatchObject({ f1: { state: "posted", url }, f4: { state: "posted", url } });
    }
    expect(api.reviews).toHaveLength(3);
  });

  it("is open when there is no review to be seen, and stays open for five minutes", async () => {
    const shown = await preview();
    api.onPost = () => Response.json({}, { status: 500 });
    expect(await post(shown)).toEqual(refused("post_unknown"));
    expect(await marks()).toMatchObject({ f1: { state: "unconfirmed", postId: shown.postId, url: null } });
    expect(await isFree()).toBe(true);

    api.onPost = null;
    vi.setSystemTime(START.getTime() + 5 * MINUTE - 1);
    const before = lookups();
    expect(await tryPreview()).toEqual(refused("post_unknown"));
    expect(lookups()).toBe(before);
    expect(Object.keys(await marks())).toEqual(["f1", "f2", "f4"]);
    // Findings that were not in that post are free.
    expect(await tryPreview({ findingIds: ["f5"] })).toMatchObject({ ok: true });

    // After that, what GitHub says counts.
    vi.setSystemTime(START.getTime() + 5 * MINUTE);
    const again = await preview();
    expect(await marks()).toEqual({});
    expect(await post(again)).toMatchObject({ ok: true });
    expect(api.reviews).toHaveLength(1);
  });

  it("is put right when the review turns up later, under a new user name too", async () => {
    const shown = await preview();
    let create = () => new Response();
    api.onPost = (later) => {
      create = later;
      return Response.json({}, { status: 504 });
    };
    expect(await post(shown)).toEqual(refused("post_unknown"));
    create();
    api.reviews[0].user = { id: OCTOCAT.id, login: "renamed" };

    vi.setSystemTime(START.getTime() + 6 * MINUTE);
    expect(await tryPreview({ findingIds: ["f2"] })).toEqual(refused("already_posted"));
    // All of that post, not only the one that was asked about.
    const url = "https://github.com/acme/projects-api/pull/42#pullrequestreview-1000";
    expect(await marks()).toMatchObject({
      f1: { state: "posted", url },
      f2: { state: "posted", url },
      f4: { state: "posted", url },
    });
    expect(api.posts).toHaveLength(1);
  });

  it("stays open when there are too many reviews to be sure", async () => {
    const shown = await preview();
    api.onPost = () => Response.json({}, { status: 500 });
    await post(shown);
    api.reviews = Array.from({ length: 300 }, (_, id) => ({ id: id + 1, user: { id: 1, login: "x" }, body: "Fine" }));
    vi.setSystemTime(START.getTime() + 60 * MINUTE);
    expect(await tryPreview()).toEqual(refused("post_unknown"));
    expect(await marks()).toMatchObject({ f1: { state: "unconfirmed" } });
  });

  it("does not take a review with a copied marker for its own", async () => {
    const shown = await preview();
    api.onPost = () => Response.json({}, { status: 500 });
    api.reviews.push({ id: 1, user: { id: 1, login: "octocat" }, body: userReviewMarker(shown.postId, HEAD) });
    expect(await post(shown)).toEqual(refused("post_unknown"));
  });
});

describe("two at once", () => {
  /** A post that GitHub takes its time with. */
  async function slowPost(shown: PostPreviewRecord) {
    let finish = () => {};
    let arrived = () => {};
    const hasArrived = new Promise<void>((resolve) => (arrived = resolve));
    api.onPost = async (create) => {
      arrived();
      await new Promise<void>((resolve) => (finish = resolve));
      return create();
    };
    const result = post(shown);
    await hasArrived;
    return { result, finish: () => finish() };
  }

  it("keeps everybody else out while a post is under way", async () => {
    const { result, finish } = await slowPost(await preview());
    expect(await tryPreview()).toEqual(refused("in_progress"));
    expect(await tryPreview({ findingIds: ["f5"] })).toEqual(refused("in_progress"));
    // Marked before the answer.
    expect(await marks()).toMatchObject({ f1: { state: "unconfirmed" } });
    finish();
    expect(await result).toMatchObject({ ok: true });
    expect(await tryPreview()).toEqual(refused("already_posted"));
  });

  it("refuses a post with a preview from before the lock", async () => {
    const shown = await preview();
    await store.set(postLockKey(ME, entry.runId), "somebody else", { ttlSeconds: 60 });
    expect(await post(shown)).toEqual(refused("in_progress"));
    expect(api.posts).toEqual([]);
    expect(await store.get(postLockKey(ME, entry.runId))).toBe("somebody else");
  });

  it("does not give back a lock that is somebody else's by now", async () => {
    const { result, finish } = await slowPost(await preview());
    await store.set(postLockKey(ME, entry.runId), "somebody else", { ttlSeconds: 60 });
    finish();
    expect(await result).toMatchObject({ ok: true });
    expect(await store.get(postLockKey(ME, entry.runId))).toBe("somebody else");
  });

  it("holds the lock longer than it asks GitHub", async () => {
    let ttl = 0;
    const shown = await preview();
    api.onPost = (create) => {
      ttl = app.upstash.ttl(postLockKey(ME, entry.runId)) ?? 0;
      return create();
    };
    await post(shown);
    expect(ttl).toBe(60);
  });

  it("looks at the marks again right before it posts", async () => {
    const shown = await preview();
    // A second tab posted f4 meanwhile. Its own preview took the place of this one, so it is put back.
    await post(await preview({ findingIds: ["f4"] }));
    await store.set(accountPreviewKey(ME, entry.runId), shown, { ttlSeconds: 60 });
    expect(await post(shown)).toEqual(refused("already_posted"));
    expect(api.posts).toHaveLength(1);
  });
});

describe("time", () => {
  const hang = () => new Promise<Response>(() => {});

  /** Ends requests with their signal, as the real `fetch` does. `before` is called with each of them. */
  function obeySignals(before: (request: string, body: string) => void = () => {}) {
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
      const [input, init] = args;
      before(String(input), String(init?.body));
      const signal = init?.signal;
      return Promise.race([
        answer(...args),
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason as Error))),
      ]);
    });
  }

  it("gives up on the request early enough to look for the review", async () => {
    obeySignals();
    const shown = await preview();
    api.onPost = (create) => {
      create();
      return hang();
    };
    expect(await post(shown, { post: 4_000, send: 50 })).toMatchObject({ ok: true });
    expect(api.reviews).toHaveLength(1);
  });

  it("ends everything together, and then knows nothing", async () => {
    obeySignals();
    const shown = await preview();
    let isSent = () => {};
    const sent = new Promise<void>((resolve) => (isSent = resolve));
    const clock = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(clock.signal);
    api.onPost = () => {
      isSent();
      return hang();
    };
    const result = post(shown);
    await sent;
    clock.abort(new DOMException("late", "TimeoutError"));
    expect(await result).toEqual(refused("post_unknown"));
    expect(await marks()).toMatchObject({ f1: { state: "unconfirmed" } });
    expect(await isFree()).toBe(true);
  });

  it("sends nothing when the time ran out while the findings were marked", async () => {
    const shown = await preview();
    const clock = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(clock.signal);
    obeySignals((_, body) => {
      if (body.includes('"p:f1"')) clock.abort(new DOMException("late", "TimeoutError"));
    });
    expect(await post(shown)).toEqual(refused("unavailable"));
    expect(clock.signal.aborted).toBe(true);
    expect(api.posts).toEqual([]);
    expect(await marks()).toEqual({});
    expect(await isFree()).toBe(true);
  });

  it("has a clock that runs out before the lock does", async () => {
    const shown = await preview();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await post(shown);
    expect(timeout.mock.calls).toEqual([[45_000], [25_000]]);
  });
});

describe("when the store fails", () => {
  /** The store, but writing a posting mark fails from the `first` one on. */
  const failingMarks = (first: number): AccountStore => {
    let count = 0;
    return new Proxy(store, {
      get(target, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (name === "hashSet" && String(args[1]).startsWith("p:") && (count += 1) >= first) {
            return Promise.reject(new Error(`command was: ${JSON.stringify(args)}`));
          }
          return value.apply(target, args) as unknown;
        };
      },
    });
  };
  const postOver = (failing: AccountStore, { previewId, contentHash }: PostPreviewRecord) =>
    postReview({ ...deps(), store: failing }, { entry, previewId, contentHash });

  it.each([1, 3])("posts nothing without all of its marks (%i)", async (first) => {
    const shown = await preview();
    await expect(postOver(failingMarks(first), shown)).rejects.toThrow("command was");
    expect(api.posts).toEqual([]);
    expect(await marks()).toEqual({});
    expect(await isFree()).toBe(true);
  });

  it("tells about the review that is there, and puts the marks right the next time", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await postOver(failingMarks(4), await preview())).toMatchObject({ ok: true });
    expect(log.mock.calls).toEqual([["Could not mark findings as posted:", "Error"]]);
    expect(await marks()).toMatchObject({ f1: { state: "unconfirmed" } });
    vi.setSystemTime(START.getTime() + 5 * MINUTE);
    expect(await tryPreview()).toEqual(refused("already_posted"));
    expect(api.posts).toHaveLength(1);
  });
});

describe("the person's token", () => {
  it("is refreshed when it ran out, and the reads start again", async () => {
    const shown = await preview();
    app.github.tokens[0].revoked = false;
    app.github.tokens[0].expiresAt = 0;
    expect(await post(shown)).toMatchObject({ ok: true });
    expect(app.github.requests.filter((request) => request === "POST /login/oauth/access_token")).toHaveLength(1);
    expect(api.posts).toHaveLength(1);
  });

  it("is not refreshed for a second try at the post", async () => {
    const shown = await preview();
    api.onPost = () => Response.json({}, { status: 401 });
    expect(await post(shown)).toEqual(refused("github_reauth"));
    expect(api.posts).toHaveLength(1);
    expect(app.github.requests).not.toContain("POST /login/oauth/access_token");
  });
});

it("writes no text, token or answer into the log", async () => {
  const written: string[] = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void written.push(args.map(String).join(" ")));
  }
  const shown = await preview();
  // The look for the lost review fails too.
  api.onPost = () => Response.json({ message: "SECRET-ANSWER" }, { status: 500 });
  const { answer } = api;
  api.answer = async (request) =>
    request.method === "GET" && request.url.includes("/reviews")
      ? Response.json({ message: "SECRET-ANSWER" }, { status: 500 })
      : answer(request);
  expect(await post(shown)).toEqual(refused("post_unknown"));
  expect(written).toEqual(["Could not look for a posted review: SourceError"]);
});
