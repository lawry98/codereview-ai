import { inspect } from "node:util";

import { beforeAll, describe, expect, it } from "vitest";

import { InputError, SourceError } from "../errors";
import type { FindingWithId } from "../review/schema";
import type { ChangedFile, GitHubPrTarget } from "../source/types";
import prJson from "./__fixtures__/pr-1.json";
import reviewJson from "./__fixtures__/pr-1-review.json";
import { createGitHubClient } from "./client";
import { createFixtureFetch, type GitHubFixture } from "./fixtures";
import {
  BOT_LOGIN_PATTERN,
  MAX_REVIEW_LIST_PAGES,
  POST_REVIEW_AUTH_MESSAGE,
  POST_REVIEW_INVALID_MESSAGE,
  POST_REVIEW_NOT_FOUND_MESSAGE,
  POST_REVIEW_RATE_LIMIT_MESSAGE,
  POST_REVIEW_REJECTED_MESSAGE,
  POST_REVIEW_UNEXPECTED_RESPONSE_MESSAGE,
  postPullRequestReview,
  type PostPullRequestReviewOptions,
  REVIEW_LIST_PAGE_SIZE,
} from "./post-review";
import {
  buildPullRequestReview,
  FOLDED_HEADING,
  hasReviewMarker,
  INVALID_COMMIT_ID_MESSAGE,
  type PullRequestReviewPayload,
  reviewMarker,
} from "./review-comments";
import { createGitHubSource } from "./source";

const REVIEW_FIXTURE = reviewJson as GitHubFixture;
const FIXTURE_TOKEN = "fixture-installation-token";
const HEAD_SHA = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const OTHER_SHA = "0123456789abcdef0123456789abcdef01234567";
const OWNER = "lawry98";
const REPO = "codereview-ai";
const NUMBER = 1;
const REVIEWS_URL = `https://api.github.com/repos/${OWNER}/${REPO}/pulls/${NUMBER}/reviews`;
const LIST_PATH = `/repos/${OWNER}/${REPO}/pulls/${NUMBER}/reviews`;
const PR_TARGET: GitHubPrTarget = { kind: "github_pr", owner: OWNER, repo: REPO, number: NUMBER };
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
/** A response-body text that must never reach an error message. */
const ECHO_TEXT = "response-body-echo-check";

/** The real changed files of lawry98/codereview-ai#1, read through the GitHub source from the recorded fixture. */
let prFiles: ChangedFile[];

beforeAll(async () => {
  const client = createGitHubClient({ fetch: createFixtureFetch(prJson as GitHubFixture) });
  const files = await createGitHubSource(PR_TARGET, { client, maxFileBytes: 200_000 }).changedFiles();
  if (files === null) throw new Error("the PR fixture has no changed files");
  prFiles = files;
});

let nextId = 0;

function finding(overrides: Partial<FindingWithId> = {}): FindingWithId {
  nextId += 1;
  return {
    id: `f${nextId}`,
    category: "bug",
    severity: "warning",
    file: "README.md",
    line: 25,
    endLine: null,
    issue: `Issue number ${nextId}.`,
    suggestion: `Suggestion number ${nextId}.`,
    fixedCode: null,
    ...overrides,
  };
}

const INLINE_FINDING = { file: "README.md", line: 25, issue: "Inline on README." };
const RANGE_FINDING = { file: "src/app/api/analyze/route.ts", line: 122, endLine: 124, issue: "Range inline." };
const OUTSIDE_FINDING = { file: "src/not-changed.ts", line: 3, issue: "Outside the diff." };

/** A real builder payload for PR #1: two inline comments (one multi-line) and one finding in the body. */
function payloadWithComments(): PullRequestReviewPayload {
  const findings = [finding(INLINE_FINDING), finding(RANGE_FINDING), finding(OUTSIDE_FINDING)];
  const built = buildPullRequestReview(
    {
      summary: "Looks mostly fine.",
      overallScore: 7,
      findings,
      simulated: true,
      provider: "mock",
      model: "mock",
      mode: "single-agent",
      droppedCount: 0,
    },
    { changedFiles: prFiles, commitId: HEAD_SHA },
  );
  expect(built.payload.comments).toHaveLength(2);
  return built.payload;
}

function payloadWithoutComments(): PullRequestReviewPayload {
  return buildPullRequestReview(
    {
      summary: "Nothing inline.",
      overallScore: 9,
      findings: [finding(OUTSIDE_FINDING)],
      simulated: false,
      provider: "anthropic",
      model: "claude-opus-5-5",
      mode: "single-agent",
      droppedCount: 0,
    },
    { changedFiles: prFiles, commitId: HEAD_SHA },
  ).payload;
}

interface CapturedRequest {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

/** Wraps a fetch so every request's method, URL, `authorization` header and JSON body are recorded. */
function capturing(inner: typeof fetch): { fetch: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const wrapped = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    requests.push({
      method: (init?.method ?? "GET").toUpperCase(),
      url: input instanceof Request ? input.url : String(input),
      authorization: headers.get("authorization"),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null,
    });
    return inner(input, init);
  };
  return { fetch: wrapped as typeof fetch, requests };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

/** A fetch whose i-th request (any method) is answered by the i-th handler; an extra request fails the test. */
function scripted(handlers: ((init: RequestInit | undefined) => Response | Promise<Response>)[]): typeof fetch {
  let calls = 0;
  const fetchImpl = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const handler = handlers[calls];
    calls += 1;
    if (handler === undefined) throw new Error(`unexpected request #${calls}`);
    return handler(init);
  };
  return fetchImpl as typeof fetch;
}

/** GET reviews from the fixture (no reviews); the POSTs are answered in order by `posts`. */
function fixtureListThenPosts(...posts: Response[]): typeof fetch {
  const list = createFixtureFetch(REVIEW_FIXTURE);
  let index = 0;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if ((init?.method ?? "GET").toUpperCase() !== "POST") return list(input, init);
    const response = posts[index];
    index += 1;
    if (response === undefined) throw new Error("unexpected extra POST");
    return response;
  };
  return fetchImpl as typeof fetch;
}

/** A one-entry fixture answering the review list with `reviews`. */
function listFixture(reviews: unknown[]): GitHubFixture {
  return {
    recordedAt: "2026-12-23T00:00:00.000Z",
    description: "Test-only review list for PR #1 (hand-written, not recorded).",
    entries: [
      { method: "GET", path: `${LIST_PATH}?page=1&per_page=100`, status: 200, headers: JSON_HEADERS, body: reviews },
    ],
  };
}

function review(type: string, body: string | null, id = 7): Record<string, unknown> {
  return { id, user: { login: type === "Bot" ? "some-app[bot]" : "someone", type }, body, state: "COMMENTED" };
}

function options(fetchImpl: typeof fetch, overrides: Partial<PostPullRequestReviewOptions> = {}) {
  return {
    client: createGitHubClient({ token: FIXTURE_TOKEN, fetch: fetchImpl }),
    owner: OWNER,
    repo: REPO,
    number: NUMBER,
    payload: payloadWithComments(),
    ...overrides,
  } satisfies PostPullRequestReviewOptions;
}

function posts(requests: CapturedRequest[]): CapturedRequest[] {
  return requests.filter((request) => request.method === "POST");
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("postPullRequestReview", () => {
  it("lists the reviews once, then posts the payload as the exact JSON body", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(REVIEW_FIXTURE));
    const payload = payloadWithComments();

    const result = await postPullRequestReview(options(fetch, { payload }));

    expect(result).toEqual({ status: "posted", reviewId: 1001, inlineCount: 2, folded: false });
    expect(requests.map(({ method, url }) => ({ method, url }))).toEqual([
      { method: "GET", url: `${REVIEWS_URL}?per_page=${REVIEW_LIST_PAGE_SIZE}&page=1` },
      { method: "POST", url: REVIEWS_URL },
    ]);
    expect(requests[1].body).toStrictEqual({
      commit_id: HEAD_SHA,
      event: "COMMENT",
      body: payload.body,
      comments: payload.comments,
    });
    expect(Object.keys(requests[1].body as object)).toEqual(["commit_id", "event", "body", "comments"]);
    for (const request of requests) expect(request.authorization).toBe(`token ${FIXTURE_TOKEN}`);
  });

  it("leaves `comments` out when the review has no inline comments", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(REVIEW_FIXTURE));
    const payload = payloadWithoutComments();

    const result = await postPullRequestReview(options(fetch, { payload }));

    expect(result).toEqual({ status: "posted", reviewId: 1001, inlineCount: 0, folded: false });
    expect(posts(requests).map((request) => request.body)).toStrictEqual([
      { commit_id: HEAD_SHA, event: "COMMENT", body: payload.body },
    ]);
  });

  it("sends only the fields of each comment that GitHub takes", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(REVIEW_FIXTURE));
    const payload = payloadWithComments();
    const extra = { ...payload.comments[0], position: 4, extra: "not sent" };
    await postPullRequestReview(options(fetch, { payload: { ...payload, comments: [extra] } }));

    expect((posts(requests)[0].body as { comments: unknown[] }).comments).toStrictEqual([payload.comments[0]]);
  });

  it("returns duplicate without posting when a bot review carries this commit's marker", async () => {
    const payload = payloadWithComments();
    const { fetch, requests } = capturing(
      createFixtureFetch(
        listFixture([
          review("User", "Looks good to me."),
          review("Bot", `Earlier review.\n\n${reviewMarker(OTHER_SHA)}`),
          review("Bot", `Our review.\n\n${reviewMarker(HEAD_SHA)}\r\n  \n`),
        ]),
      ),
    );

    expect(await postPullRequestReview(options(fetch, { payload }))).toEqual({ status: "duplicate" });
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
  });

  it.each([
    ["a bot review marked for another commit", [review("Bot", `Old.\n\n${reviewMarker(OTHER_SHA)}`)]],
    ["a person's review carrying this commit's marker", [review("User", `Copied.\n\n${reviewMarker(HEAD_SHA)}`)]],
    ["an organisation account carrying the marker", [review("Organization", reviewMarker(HEAD_SHA))]],
    ["a bot review quoting the marker before other text", [review("Bot", `${reviewMarker(HEAD_SHA)}\n\nmore text`)]],
    [
      "reviews without a user or a body",
      [
        { id: 1, user: null, body: reviewMarker(HEAD_SHA) },
        { id: 2, body: reviewMarker(HEAD_SHA) },
        review("Bot", null),
        { id: 3, user: { type: "Bot" }, body: 42 },
        null,
        "not a review",
      ],
    ],
  ])("still posts when the list only has %s", async (_label, reviews) => {
    const list = createFixtureFetch(listFixture(reviews));
    const { fetch, requests } = capturing(async (input, init) =>
      (init?.method ?? "GET").toUpperCase() === "POST" ? json(200, { id: 55 }) : list(input, init),
    );

    const result = await postPullRequestReview(options(fetch));

    expect(result).toEqual({ status: "posted", reviewId: 55, inlineCount: 2, folded: false });
    expect(posts(requests)).toHaveLength(1);
  });

  describe("with the App's botLogin", () => {
    const BOT_LOGIN = "codereview-ai[bot]";
    const MARKER = reviewMarker(HEAD_SHA);

    function byLogin(login: string, type: string, body: string | null, id = 9): Record<string, unknown> {
      return { id, user: { login, type }, body, state: "COMMENTED" };
    }

    async function postWith(reviews: unknown[], botLogin: string | undefined) {
      const list = createFixtureFetch(listFixture(reviews));
      const { fetch, requests } = capturing(async (input, init) =>
        (init?.method ?? "GET").toUpperCase() === "POST" ? json(200, { id: 56 }) : list(input, init),
      );
      const result = await postPullRequestReview(options(fetch, botLogin === undefined ? {} : { botLogin }));
      return { result, requests };
    }

    it.each([
      ["the exact login", BOT_LOGIN],
      ["the login in another letter case", "CodeReview-AI[Bot]"],
    ])("returns duplicate for a marked review by %s", async (_label, login) => {
      const { result, requests } = await postWith(
        [byLogin(login, "Bot", `Ours.\n\n${reviewMarker(HEAD_SHA)}`)],
        BOT_LOGIN,
      );

      expect(result).toEqual({ status: "duplicate" });
      expect(requests.map((request) => request.method)).toEqual(["GET"]);
    });

    it("ignores a marked review by another App's bot, which counts without a botLogin", async () => {
      const reviews = [byLogin("other-app[bot]", "Bot", `Forged.\n\n${reviewMarker(HEAD_SHA)}`)];

      const narrowed = await postWith(reviews, BOT_LOGIN);
      expect(narrowed.result).toEqual({ status: "posted", reviewId: 56, inlineCount: 2, folded: false });
      expect(posts(narrowed.requests)).toHaveLength(1);

      const anyBot = await postWith(reviews, undefined);
      expect(anyBot.result).toEqual({ status: "duplicate" });
      expect(posts(anyBot.requests)).toHaveLength(0);
    });

    it.each([
      ["a review by the App's bot marked for another commit", [byLogin(BOT_LOGIN, "Bot", reviewMarker(OTHER_SHA))]],
      ["a review by the App's bot without a body", [byLogin(BOT_LOGIN, "Bot", null)]],
      ["a review by a login that only starts with the bot's", [byLogin(`${BOT_LOGIN}x`, "Bot", MARKER)]],
      ["a review whose user has no login", [{ id: 4, user: { type: "Bot" }, body: reviewMarker(HEAD_SHA) }]],
      ["a review whose login is not a string", [{ id: 5, user: { login: 7, type: "Bot" }, body: MARKER }]],
      ["a review without a user", [{ id: 6, user: null, body: reviewMarker(HEAD_SHA) }]],
    ])("still posts when the list only has %s", async (_label, reviews) => {
      const { result, requests } = await postWith(reviews, BOT_LOGIN);

      expect(result).toEqual({ status: "posted", reviewId: 56, inlineCount: 2, folded: false });
      expect(posts(requests)).toHaveLength(1);
    });

    it.each([
      ["an empty login", ""],
      ["a login without the [bot] suffix", "codereview-ai"],
      ["a login with whitespace", " codereview-ai[bot]"],
      ["a login with a trailing newline", "codereview-ai[bot]\n"],
      ["a non-string login", 42 as unknown as string],
    ])("rejects %s with InputError before any request", async (_label, botLogin) => {
      const { fetch, requests } = capturing(createFixtureFetch(REVIEW_FIXTURE));

      const error = await rejection(postPullRequestReview(options(fetch, { botLogin })));

      expect(error).toBeInstanceOf(InputError);
      expect(error).toMatchObject({ message: POST_REVIEW_INVALID_MESSAGE });
      expect(requests).toHaveLength(0);
    });

    it("accepts App bot logins and nothing else", () => {
      for (const login of ["codereview-ai[bot]", "My_App-2[bot]", "a[bot]", `${"a".repeat(100)}[bot]`]) {
        expect(BOT_LOGIN_PATTERN.test(login)).toBe(true);
      }
      for (const login of ["[bot]", "-app[bot]", "app", "app[bot]x", "app [bot]", `${"a".repeat(101)}[bot]`]) {
        expect(BOT_LOGIN_PATTERN.test(login)).toBe(false);
      }
    });
  });

  it("retries once with every comment folded into the body after a 422", async () => {
    const payload = payloadWithComments();
    const { fetch, requests } = capturing(
      fixtureListThenPosts(json(422, { message: `Unprocessable Entity ${ECHO_TEXT}` }), json(200, { id: 77 })),
    );

    const result = await postPullRequestReview(options(fetch, { payload }));

    expect(result).toEqual({ status: "posted", reviewId: 77, inlineCount: 0, folded: true });
    const [first, second] = posts(requests);
    expect(posts(requests)).toHaveLength(2);
    expect((first.body as { comments: unknown[] }).comments).toStrictEqual(payload.comments);
    const retried = second.body as Record<string, unknown>;
    expect(Object.keys(retried)).toEqual(["commit_id", "event", "body"]);
    expect(retried).toMatchObject({ commit_id: HEAD_SHA, event: "COMMENT" });
    const body = retried.body as string;
    expect(body).toContain(FOLDED_HEADING);
    for (const issue of [INLINE_FINDING.issue, RANGE_FINDING.issue, OUTSIDE_FINDING.issue]) {
      expect(body).toContain(issue);
    }
    for (const comment of payload.comments) expect(body).toContain(`${comment.path}:`);
    expect(hasReviewMarker(body, HEAD_SHA)).toBe(true);
    // The duplicate check ran once, before the first POST only.
    expect(requests.map((request) => request.method)).toEqual(["GET", "POST", "POST"]);
  });

  it("throws a SourceError when the folded retry gets a 422 too, after exactly two POSTs", async () => {
    const { fetch, requests } = capturing(
      fixtureListThenPosts(json(422, { message: ECHO_TEXT }), json(422, { message: ECHO_TEXT })),
    );

    const error = await rejection(postPullRequestReview(options(fetch)));

    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ kind: "not_found", status: 422, message: POST_REVIEW_REJECTED_MESSAGE });
    expect(posts(requests)).toHaveLength(2);
  });

  it("does not retry a 422 when there were no inline comments to fold", async () => {
    const { fetch, requests } = capturing(fixtureListThenPosts(json(422, { message: ECHO_TEXT })));

    const error = await rejection(postPullRequestReview(options(fetch, { payload: payloadWithoutComments() })));

    expect(error).toMatchObject({ name: "SourceError", status: 422, message: POST_REVIEW_REJECTED_MESSAGE });
    expect(posts(requests)).toHaveLength(1);
  });

  it.each([
    ["401", json(401, { message: ECHO_TEXT }), { kind: "auth", status: 401, message: POST_REVIEW_AUTH_MESSAGE }],
    ["403", json(403, { message: ECHO_TEXT }), { kind: "auth", status: 403, message: POST_REVIEW_AUTH_MESSAGE }],
    [
      "403 secondary rate limit",
      json(403, { message: `You have exceeded a secondary rate limit ${ECHO_TEXT}` }),
      { kind: "rate_limit", status: 403, message: POST_REVIEW_RATE_LIMIT_MESSAGE, retryable: true },
    ],
    [
      "429",
      json(429, { message: ECHO_TEXT }, { "retry-after": "60" }),
      { kind: "rate_limit", status: 429, message: POST_REVIEW_RATE_LIMIT_MESSAGE },
    ],
    [
      "404",
      json(404, { message: ECHO_TEXT }),
      { kind: "not_found", status: 404, message: POST_REVIEW_NOT_FOUND_MESSAGE },
    ],
    ["500", json(500, { message: ECHO_TEXT }), { kind: "unavailable", status: 500, retryable: true }],
    ["502", json(502, { message: ECHO_TEXT }), { kind: "unavailable", status: 502, retryable: true }],
    ["400", json(400, { message: ECHO_TEXT }), { kind: "unavailable", status: 400, retryable: false }],
  ])("maps a POST %s to a fixed SourceError and never retries it", async (_label, response, expected) => {
    const { fetch, requests } = capturing(fixtureListThenPosts(response));

    const error = await rejection(postPullRequestReview(options(fetch)));

    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject(expected);
    const { message } = error as SourceError;
    expect(message).not.toContain(FIXTURE_TOKEN);
    expect(message).not.toContain(ECHO_TEXT);
    expect(inspect(error, { depth: 10 })).not.toContain(FIXTURE_TOKEN);
    expect(posts(requests)).toHaveLength(1);
  });

  it("maps a network failure on the POST to unavailable without retrying (the review may exist)", async () => {
    const list = createFixtureFetch(REVIEW_FIXTURE);
    const { fetch, requests } = capturing(async (input, init) => {
      if ((init?.method ?? "GET").toUpperCase() === "POST") throw new TypeError("fetch failed");
      return list(input, init);
    });

    const error = await rejection(postPullRequestReview(options(fetch)));

    expect(error).toMatchObject({ name: "SourceError", kind: "unavailable" });
    expect(posts(requests)).toHaveLength(1);
  });

  it.each([
    ["404", 404, { kind: "not_found", message: POST_REVIEW_NOT_FOUND_MESSAGE }],
    ["403", 403, { kind: "auth", message: POST_REVIEW_AUTH_MESSAGE }],
    ["503", 503, { kind: "unavailable", retryable: true }],
  ])("maps a %s on the review list and posts nothing", async (_label, status, expected) => {
    const { fetch, requests } = capturing(scripted([() => json(status, { message: ECHO_TEXT })]));

    const error = await rejection(postPullRequestReview(options(fetch)));

    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ ...expected, status });
    expect((error as Error).message).not.toContain(ECHO_TEXT);
    expect((error as Error).message).not.toContain(FIXTURE_TOKEN);
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
  });

  it("rejects with the reason of an already aborted signal before any request", async () => {
    const { fetch, requests } = capturing(createFixtureFetch(REVIEW_FIXTURE));
    const reason = new Error("caller gave up");

    const error = await rejection(postPullRequestReview(options(fetch, { signal: AbortSignal.abort(reason) })));

    expect(error).toBe(reason);
    expect(requests).toHaveLength(0);
  });

  it("rethrows an abort during the review list unchanged and posts nothing", async () => {
    const controller = new AbortController();
    const reason = new DOMException("deadline", "TimeoutError");
    const { fetch, requests } = capturing(
      scripted([
        () => {
          controller.abort(reason);
          throw reason;
        },
      ]),
    );

    const error = await rejection(postPullRequestReview(options(fetch, { signal: controller.signal })));

    expect(error).toBe(reason);
    expect(posts(requests)).toHaveLength(0);
  });

  it("passes the signal to every request", async () => {
    const controller = new AbortController();
    const signals: (AbortSignal | null | undefined)[] = [];
    const inner = createFixtureFetch(REVIEW_FIXTURE);
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      signals.push(init?.signal);
      return inner(input, init);
    }) as typeof fetch;

    await postPullRequestReview(options(fetchImpl, { signal: controller.signal }));

    expect(signals).toHaveLength(2);
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
    controller.abort();
    for (const signal of signals) expect(signal?.aborted).toBe(true);
  });

  it("does not retry after a 422 once the signal is aborted", async () => {
    const controller = new AbortController();
    const reason = new Error("stop");
    const list = createFixtureFetch(REVIEW_FIXTURE);
    const { fetch, requests } = capturing(async (input, init) => {
      if ((init?.method ?? "GET").toUpperCase() !== "POST") return list(input, init);
      controller.abort(reason);
      return json(422, { message: ECHO_TEXT });
    });

    const error = await rejection(postPullRequestReview(options(fetch, { signal: controller.signal })));

    expect(error).toBe(reason);
    expect(posts(requests)).toHaveLength(1);
  });

  it(`reads at most ${MAX_REVIEW_LIST_PAGES} pages of reviews, then posts`, async () => {
    const fullPage = Array.from({ length: REVIEW_LIST_PAGE_SIZE }, (_, i) =>
      review("Bot", `Old.\n\n${reviewMarker(OTHER_SHA)}`, i + 1),
    );
    const { fetch, requests } = capturing(async (_input, init) =>
      (init?.method ?? "GET").toUpperCase() === "POST" ? json(200, { id: 9 }) : json(200, fullPage),
    );

    const result = await postPullRequestReview(options(fetch));

    expect(result).toMatchObject({ status: "posted", reviewId: 9 });
    const gets = requests.filter((request) => request.method === "GET").map((request) => new URL(request.url));
    expect(gets.map((url) => url.searchParams.get("page"))).toEqual(["1", "2", "3"]);
    for (const url of gets) expect(url.searchParams.get("per_page")).toBe("100");
    expect(posts(requests)).toHaveLength(1);
  });

  it("finds the marker on a later page and stops reading", async () => {
    const fullPage = Array.from({ length: REVIEW_LIST_PAGE_SIZE }, (_, i) => review("User", "Comment.", i + 1));
    const { fetch, requests } = capturing(
      scripted([
        () => json(200, fullPage),
        () => json(200, [...fullPage, review("Bot", `Ours.\n\n${reviewMarker(HEAD_SHA)}`)]),
      ]),
    );

    expect(await postPullRequestReview(options(fetch))).toEqual({ status: "duplicate" });
    expect(requests.map((request) => request.method)).toEqual(["GET", "GET"]);
  });

  it("stops after a short page", async () => {
    const shortPage = Array.from({ length: REVIEW_LIST_PAGE_SIZE - 1 }, (_, i) => review("User", "Comment.", i + 1));
    const { fetch, requests } = capturing(scripted([() => json(200, shortPage), () => json(200, { id: 3 })]));

    expect(await postPullRequestReview(options(fetch))).toMatchObject({ status: "posted", reviewId: 3 });
    expect(requests.map((request) => request.method)).toEqual(["GET", "POST"]);
  });

  it("fails on a review list that is not an array and posts nothing", async () => {
    const { fetch, requests } = capturing(scripted([() => json(200, { reviews: [] })]));

    const error = await rejection(postPullRequestReview(options(fetch)));

    expect(error).toMatchObject({
      name: "SourceError",
      kind: "unavailable",
      retryable: false,
      message: POST_REVIEW_UNEXPECTED_RESPONSE_MESSAGE,
    });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["no id", { node_id: "x" }],
    ["a string id", { id: "1001" }],
    ["a zero id", { id: 0 }],
  ])("fails without retrying when the created review has %s", async (_label, body) => {
    const { fetch, requests } = capturing(fixtureListThenPosts(json(200, body)));

    const error = await rejection(postPullRequestReview(options(fetch)));

    expect(error).toMatchObject({
      name: "SourceError",
      kind: "unavailable",
      message: POST_REVIEW_UNEXPECTED_RESPONSE_MESSAGE,
    });
    expect(posts(requests)).toHaveLength(1);
  });

  it.each([
    ["an invalid owner", { owner: "-bad" }, POST_REVIEW_INVALID_MESSAGE],
    ["an invalid repo", { repo: ".." }, POST_REVIEW_INVALID_MESSAGE],
    ["a zero number", { number: 0 }, POST_REVIEW_INVALID_MESSAGE],
    ["a fractional number", { number: 1.5 }, POST_REVIEW_INVALID_MESSAGE],
    ["a number beyond the PR range", { number: 2 ** 31 }, POST_REVIEW_INVALID_MESSAGE],
  ])("rejects %s with InputError before any request", async (_label, overrides, message) => {
    const { fetch, requests } = capturing(createFixtureFetch(REVIEW_FIXTURE));

    const error = await rejection(postPullRequestReview(options(fetch, overrides)));

    expect(error).toBeInstanceOf(InputError);
    expect(error).toMatchObject({ message });
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["a non-sha commit id", (p: PullRequestReviewPayload) => ({ ...p, commit_id: "main" }), INVALID_COMMIT_ID_MESSAGE],
    [
      "a body without its marker",
      (p: PullRequestReviewPayload) => ({ ...p, body: "No marker here." }),
      POST_REVIEW_INVALID_MESSAGE,
    ],
    [
      "a body marked for another commit",
      (p: PullRequestReviewPayload) => ({ ...p, body: `Body.\n\n${reviewMarker(OTHER_SHA)}` }),
      POST_REVIEW_INVALID_MESSAGE,
    ],
    [
      "an event other than COMMENT",
      (p: PullRequestReviewPayload) => ({ ...p, event: "APPROVE" }) as unknown as PullRequestReviewPayload,
      POST_REVIEW_INVALID_MESSAGE,
    ],
  ])("rejects a payload with %s before any request", async (_label, change, message) => {
    const { fetch, requests } = capturing(createFixtureFetch(REVIEW_FIXTURE));

    const error = await rejection(postPullRequestReview(options(fetch, { payload: change(payloadWithComments()) })));

    expect(error).toBeInstanceOf(InputError);
    expect(error).toMatchObject({ message });
    expect(requests).toHaveLength(0);
  });

  it("does not modify the payload", async () => {
    const payload = payloadWithComments();
    const copy = structuredClone(payload);
    await postPullRequestReview(
      options(fixtureListThenPosts(json(422, { message: ECHO_TEXT }), json(200, { id: 2 })), { payload }),
    );
    expect(payload).toStrictEqual(copy);
  });
});

describe("pr-1-review fixture", () => {
  it("is hand-written in the GitHub REST shape with placeholder values", () => {
    expect(REVIEW_FIXTURE.description).toContain("hand-written from the GitHub REST docs response shape; not recorded");
    expect(REVIEW_FIXTURE.entries.map(({ method, path, status }) => ({ method, path, status }))).toEqual([
      { method: "GET", path: `${LIST_PATH}?page=1&per_page=100`, status: 200 },
      { method: "POST", path: LIST_PATH, status: 200 },
    ]);
    expect(REVIEW_FIXTURE.entries[0].body).toEqual([]);
    expect(REVIEW_FIXTURE.entries[1].body).toMatchObject({ id: 1001, state: "COMMENTED", commit_id: HEAD_SHA });
    expect(JSON.stringify(REVIEW_FIXTURE)).not.toMatch(/gh[opsu]_|github_pat_|token/i);
  });
});
