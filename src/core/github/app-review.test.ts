import { generateKeyPairSync } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { reviewSource } from "../agent/review-target";
import { type CoreConfig, getConfig } from "../config";
import { ProviderError } from "../errors";
import type { RunEvent } from "../events";
import { createMockProvider } from "../llm/mock";
import type { ChatResponse, LLMProvider } from "../llm/types";
import { REDACTED } from "../runs/sanitize";
import { createMemoryStore } from "../store/memory";
import type { KeyValueStore } from "../store/types";
import prJson from "./__fixtures__/pr-1.json";
import reviewJson from "./__fixtures__/pr-1-review.json";
import tokenJson from "./__fixtures__/app-installation-token.json";
import {
  APP_REVIEW_CLAIM_TTL_SECONDS,
  APP_REVIEW_QUOTA_TTL_SECONDS,
  appReviewClaimKey,
  appReviewQuotaKey,
  type AppReviewDeps,
  handleAppReview,
} from "./app-review";
import { createFixtureFetch, type GitHubFixture } from "./fixtures";
import { reviewMarker, SIMULATED_COMMENT_PREFIX, SIMULATED_REVIEW_BANNER } from "./review-comments";
import type { PullRequestWebhookEvent } from "./webhook";

// Every run's events, observed through a pass-through wrapper of the real `reviewSource` (nothing else changes).
const observed = vi.hoisted(() => ({ events: [] as unknown[] }));
vi.mock("../agent/review-target", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/review-target")>();
  return {
    ...actual,
    reviewSource: vi.fn((...[source, options]: Parameters<typeof actual.reviewSource>) =>
      actual.reviewSource(source, {
        ...options,
        emit: (event) => {
          observed.events.push(event);
          options.emit?.(event);
        },
      }),
    ),
  };
});

const PR_FIXTURE = prJson as GitHubFixture;
const REVIEW_FIXTURE = reviewJson as GitHubFixture;
const TOKEN_FIXTURE = tokenJson as GitHubFixture;
const FIXTURE_TOKEN = "fixture-installation-token";
const HEAD_SHA = "a9c2f7f811d69645b124b4553b378d1f93051f39";
const OTHER_SHA = "b".repeat(40);
const APP_SLUG = "codereview-ai-fixture";
const REVIEWS_PATH = "/repos/lawry98/codereview-ai/pulls/1/reviews";
const NOW = new Date("2026-12-23T12:00:00Z");
const now = (): Date => NOW;

// Runtime-only credentials: an RSA key generated per test file and a webhook secret assembled with `join` (P5 rules).
const PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const WEBHOOK_SECRET = ["fixture", "webhook", "secret", "value"].join("-");
const KEY_LINES = PRIVATE_KEY.split("\n").filter((line) => line !== "" && !line.startsWith("-----"));

function appConfig(extra: Record<string, string> = {}): CoreConfig {
  return getConfig({
    GITHUB_APP_ID: "4242",
    GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY,
    GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...extra,
  });
}

const CONFIG = appConfig();

const EVENT: PullRequestWebhookEvent = {
  type: "pull_request",
  action: "opened",
  installationId: 12345,
  owner: "lawry98",
  repo: "codereview-ai",
  number: 1,
  headSha: HEAD_SHA,
  private: false,
  draft: false,
};

function fixture(entries: GitHubFixture["entries"]): GitHubFixture {
  return {
    recordedAt: "2026-12-23T00:00:00.000Z",
    description: "Test-only responses; hand-written from the GitHub REST docs response shape; not recorded.",
    entries,
  };
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

/** `GET /app` (App JWT) -> the App, whose slug gives the bot login `codereview-ai-fixture[bot]`. */
const APP_FIXTURE = fixture([
  {
    method: "GET",
    path: "/app",
    status: 200,
    headers: JSON_HEADERS,
    body: { id: 4242, slug: APP_SLUG, name: "CodeReview AI (fixture)", owner: { login: "lawry98", type: "User" } },
  },
]);

/** The PR's review list already holding a review by `login` that ends with this head's marker. */
function existingReviewFixture(login: string): GitHubFixture {
  return fixture([
    {
      method: "GET",
      path: `${REVIEWS_PATH}?page=1&per_page=100`,
      status: 200,
      headers: JSON_HEADERS,
      body: [{ id: 7, user: { login, type: "Bot" }, body: `Earlier review\n\n${reviewMarker(HEAD_SHA)}` }],
    },
  ]);
}

const FIXTURES = [TOKEN_FIXTURE, APP_FIXTURE, PR_FIXTURE, REVIEW_FIXTURE];

interface CapturedRequest {
  method: string;
  path: string;
  authorization: string | null;
  body: unknown;
}

/** A fixture fetch that records each request's method, path, `authorization` header and JSON body. */
function capturingFetch(fixtures: readonly GitHubFixture[] = FIXTURES) {
  const inner = createFixtureFetch(fixtures);
  const requests: CapturedRequest[] = [];
  const wrapped = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push({
      method: (init?.method ?? "GET").toUpperCase(),
      path: url.pathname,
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null,
    });
    return inner(input, init);
  };
  return { fetch: wrapped as typeof fetch, requests };
}

/** A memory store that counts every call (and keeps the options of each `incr`). */
function countingStore(inner: KeyValueStore = createMemoryStore()) {
  const calls: { method: string; key: string; ttlSeconds?: number }[] = [];
  const store: KeyValueStore = {
    kind: inner.kind,
    get: (key) => {
      calls.push({ method: "get", key });
      return inner.get(key);
    },
    set: (key, value, opts) => {
      calls.push({ method: "set", key });
      return inner.set(key, value, opts);
    },
    incr: (key, opts) => {
      calls.push({ method: "incr", key, ttlSeconds: opts?.ttlSeconds });
      return inner.incr(key, opts);
    },
    del: (key) => {
      calls.push({ method: "del", key });
      return inner.del(key);
    },
  };
  return { store, calls, inner };
}

function spyLog() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function logLines(log: ReturnType<typeof spyLog>): string[] {
  return [...log.info.mock.calls, ...log.warn.mock.calls, ...log.error.mock.calls].map((args) => args.join(" "));
}

function deps(overrides: Partial<AppReviewDeps> & { fetch: typeof fetch }): AppReviewDeps {
  const defaults = { config: CONFIG, store: createMemoryStore(), provider: createMockProvider(), now, log: spyLog() };
  return { ...defaults, ...overrides };
}

interface PostedReview {
  commit_id: string;
  event: string;
  body: string;
  comments?: { path: string; line: number; body: string }[];
}

function reviewPosts(requests: readonly CapturedRequest[]): PostedReview[] {
  return requests
    .filter((request) => request.method === "POST" && request.path === REVIEWS_PATH)
    .map((request) => request.body as PostedReview);
}

type ToolCallInput = Record<string, unknown>;

/** A Mock-backed provider whose `report_finding` and `finish` tool inputs pass through `rewrite` first. */
function rewritingProvider(rewrite: (name: string, input: ToolCallInput) => ToolCallInput): LLMProvider {
  const mock = createMockProvider();
  const apply = (response: ChatResponse): ChatResponse => {
    const rewriteCall = (toolCall: ChatResponse["toolCalls"][number]) => {
      if (typeof toolCall.input !== "object" || toolCall.input === null) return toolCall;
      return { ...toolCall, input: rewrite(toolCall.name, toolCall.input as ToolCallInput) };
    };
    return {
      ...response,
      toolCalls: response.toolCalls.map(rewriteCall),
      message: {
        ...response.message,
        content: response.message.content.map((part) =>
          part.type === "tool_call" ? { ...part, call: rewriteCall(part.call) } : part,
        ),
      },
    };
  };
  return {
    id: "mock",
    model: mock.model,
    simulated: true,
    chat: async (request, options) => apply(await mock.chat(request, options)),
    stream: (request, options) => mock.stream(request, options),
  };
}

/** Appends `secret` to every finding's issue and to the final summary. */
function secretEchoingProvider(secret: string): LLMProvider {
  return rewritingProvider((name, input) => {
    const field = name === "finish" ? "summary" : name === "report_finding" ? "issue" : null;
    return field === null ? input : { ...input, [field]: `${String(input[field])} ${secret}` };
  });
}

/** Moves every finding onto README.md line 24, an added line inside the PR's first hunk (`@@ -22,7 +22,7 @@`). */
function inlineFindingProvider(secret?: string): LLMProvider {
  return rewritingProvider((name, input) => {
    if (name !== "report_finding") return input;
    const issue = secret === undefined ? input.issue : `${String(input.issue)} ${secret}`;
    return { ...input, file: "README.md", line: 24, endLine: null, issue };
  });
}

function observedEvents(): RunEvent[] {
  return observed.events as RunEvent[];
}

beforeEach(() => {
  observed.events.length = 0;
  vi.mocked(reviewSource).mockClear();
});

describe("appReviewClaimKey / appReviewQuotaKey", () => {
  it("key the claim by installation, repository, PR and head sha, and the quota by installation and UTC day", () => {
    expect(appReviewClaimKey(EVENT)).toBe(`ghapp:pr:12345:lawry98/codereview-ai#1:${HEAD_SHA}`);
    expect(appReviewQuotaKey(12345, new Date("2026-12-23T23:59:59Z"))).toBe("ghapp:quota:12345:2026-12-23");
    expect(appReviewQuotaKey(12345, new Date("2026-12-24T00:00:00Z"))).toBe("ghapp:quota:12345:2026-12-24");
    expect(APP_REVIEW_CLAIM_TTL_SECONDS).toBe(7 * 24 * 60 * 60);
    expect(APP_REVIEW_QUOTA_TTL_SECONDS).toBe(2 * 24 * 60 * 60);
  });
});

describe("handleAppReview", () => {
  it("posts one simulated COMMENT review end to end on the Mock provider with the installation token", async () => {
    const { fetch, requests } = capturingFetch();
    const { store, calls, inner } = countingStore();
    const log = spyLog();

    const result = await handleAppReview(EVENT, deps({ fetch, store, log }));

    expect(result).toMatchObject({ status: "posted", reviewId: 1001, folded: false, simulated: true });
    if (result.status !== "posted") throw new Error("expected a posted review");

    // The installation token request comes first: App JWT, this repository only, the manifest's three permissions.
    expect(requests[0]).toMatchObject({ method: "POST", path: "/app/installations/12345/access_tokens" });
    expect(requests[0].authorization).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(requests[0].body).toEqual({
      repositories: ["codereview-ai"],
      permissions: { contents: "read", pull_requests: "write", metadata: "read" },
    });
    // The bot login lookup is the only other App-JWT request; every PR read and the POST use the installation token.
    const appRequests = requests.filter((request) => request.path.startsWith("/app"));
    expect(appRequests.map((request) => `${request.method} ${request.path}`)).toEqual([
      "POST /app/installations/12345/access_tokens",
      "GET /app",
    ]);
    for (const request of appRequests) expect(request.authorization).toMatch(/^bearer /);
    const repoRequests = requests.filter((request) => request.path.startsWith("/repos/"));
    expect(repoRequests.length).toBeGreaterThan(2);
    for (const request of repoRequests) expect(request.authorization).toBe(`token ${FIXTURE_TOKEN}`);
    // The PR files are fetched once (`cachedSource` memoises them for the run and the review builder).
    expect(requests.filter((request) => request.path === "/repos/lawry98/codereview-ai/pulls/1/files")).toHaveLength(1);

    const posts = reviewPosts(requests);
    expect(posts).toHaveLength(1);
    const [post] = posts;
    expect(post.commit_id).toBe(HEAD_SHA);
    expect(post.event).toBe("COMMENT");
    expect(post.body).toContain(SIMULATED_REVIEW_BANNER);
    expect(post.body).toContain("Mode: single-agent");
    expect(post.body.trimEnd().endsWith(reviewMarker(HEAD_SHA))).toBe(true);
    const comments = post.comments ?? [];
    for (const comment of comments) expect(comment.body.startsWith(SIMULATED_COMMENT_PREFIX)).toBe(true);
    expect(result.inlineCount).toBe(comments.length);
    const findings = observedEvents().filter((event) => event.type === "finding");
    expect(findings.length).toBeGreaterThan(0);
    expect(result.inlineCount + result.bodyCount).toBe(findings.length);

    // The claim (7 days) is kept after a posted review; the daily counter (2 days) counts it.
    expect(calls.filter((call) => call.method === "incr")).toEqual([
      { method: "incr", key: appReviewClaimKey(EVENT), ttlSeconds: APP_REVIEW_CLAIM_TTL_SECONDS },
      { method: "incr", key: "ghapp:quota:12345:2026-12-23", ttlSeconds: APP_REVIEW_QUOTA_TTL_SECONDS },
    ]);
    expect(await inner.get(appReviewClaimKey(EVENT))).toBe(1);
    expect(logLines(log)).toEqual(["GitHub App review posted (installation 12345, lawry98/codereview-ai#1)."]);

    // The run: configured mode (single-agent), no sandbox, the PR label.
    const options = vi.mocked(reviewSource).mock.calls[0][1];
    expect(options).toMatchObject({ mode: "single-agent", sandbox: null, label: "lawry98/codereview-ai#1" });
    const done = observedEvents().at(-1);
    expect(done).toMatchObject({ type: "done", simulated: true });
    expect(done && "mode" in done ? done.mode : undefined).toBeUndefined();
  });

  it("skips the same event again as a duplicate without any request", async () => {
    const { fetch, requests } = capturingFetch();
    const store = createMemoryStore();
    const first = await handleAppReview(EVENT, deps({ fetch, store }));
    expect(first.status).toBe("posted");
    const before = requests.length;
    const log = spyLog();

    const second = await handleAppReview({ ...EVENT, action: "synchronize" }, deps({ fetch, store, log }));

    expect(second).toEqual({ status: "skipped", reason: "duplicate" });
    expect(requests).toHaveLength(before);
    expect(vi.mocked(reviewSource)).toHaveBeenCalledTimes(1);
    expect(logLines(log)).toEqual([
      "GitHub App review skipped (installation 12345, lawry98/codereview-ai#1): duplicate",
    ]);
  });

  it("skips without posting when the PR already has a marked review by the App's bot (fresh store)", async () => {
    const { fetch, requests } = capturingFetch([
      TOKEN_FIXTURE,
      APP_FIXTURE,
      PR_FIXTURE,
      existingReviewFixture(`${APP_SLUG}[bot]`),
      REVIEW_FIXTURE,
    ]);
    const store = createMemoryStore();

    const result = await handleAppReview(EVENT, deps({ fetch, store }));

    expect(result).toEqual({ status: "skipped", reason: "duplicate" });
    expect(reviewPosts(requests)).toEqual([]);
    expect(requests.some((request) => request.method === "GET" && request.path === REVIEWS_PATH)).toBe(true);
    // A review exists for this head, so the claim stays.
    expect(await store.get(appReviewClaimKey(EVENT))).toBe(1);
  });

  it("counts only the App's own bot: another App's marked review does not suppress the review", async () => {
    const { fetch, requests } = capturingFetch([
      TOKEN_FIXTURE,
      APP_FIXTURE,
      PR_FIXTURE,
      existingReviewFixture("some-other-app[bot]"),
      REVIEW_FIXTURE,
    ]);

    const result = await handleAppReview(EVENT, deps({ fetch }));

    expect(result.status).toBe("posted");
    expect(reviewPosts(requests)).toHaveLength(1);
  });

  it("never posts twice when the POST fails after GitHub created the review and the event is redelivered", async () => {
    // GitHub stores the review, but the response never arrives (connection lost / timeout); later lists show it.
    const { fetch: fixtureFetch, requests } = capturingFetch();
    const created: unknown[] = [];
    const github = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const response = await fixtureFetch(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname === REVIEWS_PATH && method === "POST") {
        const posted = JSON.parse(String(init?.body)) as PostedReview;
        created.push({ id: 1001, user: { login: `${APP_SLUG}[bot]`, type: "Bot" }, body: posted.body });
        throw new TypeError("fetch failed");
      }
      if (url.pathname === REVIEWS_PATH && method === "GET" && created.length > 0) {
        return new Response(JSON.stringify(created), { status: 200, headers: JSON_HEADERS });
      }
      return response;
    }) as typeof fetch;
    const store = createMemoryStore();

    const first = await handleAppReview(EVENT, deps({ fetch: github, store }));
    expect(first.status).toBe("failed");
    expect(reviewPosts(requests)).toHaveLength(1);
    expect(await store.get(appReviewClaimKey(EVENT))).toBeNull();

    // The released claim lets the redelivery run again; the marker check by the App's bot login stops the post.
    const log = spyLog();
    const redelivered = await handleAppReview(EVENT, deps({ fetch: github, store, log }));

    expect(redelivered).toEqual({ status: "skipped", reason: "duplicate" });
    expect(reviewPosts(requests)).toHaveLength(1);
    expect(created).toHaveLength(1);
    expect(await store.get(appReviewClaimKey(EVENT))).toBe(1);
    expect(logLines(log)).toEqual([
      "GitHub App review skipped (installation 12345, lawry98/codereview-ai#1): duplicate",
    ]);
  });

  it("keeps the installation token and the bot login per process: a second head needs no App request", async () => {
    const { fetch, requests } = capturingFetch();
    const store = createMemoryStore();
    expect((await handleAppReview(EVENT, deps({ fetch, store }))).status).toBe("posted");
    const before = requests.length;

    const next = { ...EVENT, action: "synchronize" as const, headSha: OTHER_SHA };
    const result = await handleAppReview(next, deps({ fetch, store }));

    expect(result.status).toBe("posted");
    const later = requests.slice(before);
    expect(later.filter((request) => request.path.startsWith("/app"))).toEqual([]);
    expect(later[0].path).toBe("/repos/lawry98/codereview-ai/pulls/1");
    expect(reviewPosts(later)).toHaveLength(1);
  });

  it("stops at the daily limit, releases that claim and makes no request", async () => {
    const config = appConfig({ GITHUB_APP_DAILY_LIMIT: "1" });
    const { fetch, requests } = capturingFetch();
    const store = createMemoryStore();
    expect((await handleAppReview(EVENT, deps({ config, fetch, store }))).status).toBe("posted");
    const before = requests.length;
    const second = { ...EVENT, action: "synchronize" as const, headSha: OTHER_SHA };
    const log = spyLog();

    const result = await handleAppReview(second, deps({ config, fetch, store, log }));

    expect(result).toEqual({ status: "skipped", reason: "daily_limit" });
    expect(requests).toHaveLength(before);
    expect(await store.get(appReviewClaimKey(second))).toBeNull();
    expect(logLines(log)).toEqual([
      "GitHub App review skipped (installation 12345, lawry98/codereview-ai#1): daily_limit",
    ]);
    // Released, so the same event is capped again rather than taken for a duplicate.
    expect(await handleAppReview(second, deps({ config, fetch, store }))).toEqual({
      status: "skipped",
      reason: "daily_limit",
    });
  });

  it("fails with the provider code on a provider error, releases the claim and posts nothing", async () => {
    const { fetch, requests } = capturingFetch();
    const store = createMemoryStore();
    const log = spyLog();
    const provider = createMockProvider({
      script: [
        () => {
          throw new ProviderError("rate_limit");
        },
      ],
    });

    const result = await handleAppReview(EVENT, deps({ fetch, store, provider, log }));

    expect(result).toEqual({ status: "failed", code: "provider_rate_limit" });
    expect(reviewPosts(requests)).toEqual([]);
    expect(requests.some((request) => request.path === REVIEWS_PATH)).toBe(false);
    expect(await store.get(appReviewClaimKey(EVENT))).toBeNull();
    expect(logLines(log)).toEqual([
      "GitHub App review failed (installation 12345, lawry98/codereview-ai#1): provider_rate_limit",
    ]);

    // The claim was released, so a redelivery of the same event runs again.
    const retry = await handleAppReview(EVENT, deps({ fetch, store }));
    expect(retry.status).toBe("posted");
  });

  it("fails with the auth code when GitHub rejects the App credentials, before any PR read", async () => {
    const rejected = fixture([
      {
        method: "POST",
        path: "/app/installations/12345/access_tokens",
        status: 401,
        headers: JSON_HEADERS,
        body: { message: "A JSON web token could not be decoded" },
      },
    ]);
    const { fetch, requests } = capturingFetch([rejected, ...FIXTURES]);
    const store = createMemoryStore();
    const log = spyLog();

    const result = await handleAppReview(EVENT, deps({ fetch, store, log }));

    expect(result).toEqual({ status: "failed", code: "source_auth" });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      "POST /app/installations/12345/access_tokens",
    ]);
    expect(await store.get(appReviewClaimKey(EVENT))).toBeNull();
    expect(vi.mocked(reviewSource)).not.toHaveBeenCalled();
    const lines = logLines(log).join("\n");
    expect(lines).toBe("GitHub App review failed (installation 12345, lawry98/codereview-ai#1): source_auth");
  });

  it("fails before reviewing when the App's bot login cannot be looked up", async () => {
    const appRejected = fixture([
      { method: "GET", path: "/app", status: 401, headers: JSON_HEADERS, body: { message: "Bad credentials" } },
    ]);
    const noSlug = fixture([{ method: "GET", path: "/app", status: 200, headers: JSON_HEADERS, body: { id: 4242 } }]);

    for (const [variant, code] of [
      [appRejected, "source_auth"],
      [noSlug, "source_unavailable"],
    ] as const) {
      const { fetch, requests } = capturingFetch([TOKEN_FIXTURE, variant, ...FIXTURES]);
      const store = createMemoryStore();
      const result = await handleAppReview(EVENT, deps({ fetch, store }));
      expect(result).toEqual({ status: "failed", code });
      expect(requests.some((request) => request.path.startsWith("/repos/"))).toBe(false);
      expect(await store.get(appReviewClaimKey(EVENT))).toBeNull();
    }
  });

  it("skips an unconfigured App with no request and no store call", async () => {
    const { fetch, requests } = capturingFetch();
    const { store, calls } = countingStore();
    const log = spyLog();
    const partial = getConfig({ GITHUB_APP_ID: "4242", GITHUB_APP_WEBHOOK_SECRET: WEBHOOK_SECRET });

    for (const config of [getConfig({}), partial]) {
      const result = await handleAppReview(EVENT, deps({ config, fetch, store, log }));
      expect(result).toEqual({ status: "skipped", reason: "not_configured" });
    }
    expect(requests).toEqual([]);
    expect(calls).toEqual([]);
    expect(vi.mocked(reviewSource)).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it("runs multi-agent when GITHUB_APP_REVIEW_MODE asks for it, still without a sandbox", async () => {
    const config = appConfig({ GITHUB_APP_REVIEW_MODE: "multi-agent" });
    const { fetch, requests } = capturingFetch();

    const result = await handleAppReview(EVENT, deps({ config, fetch }));

    expect(result).toMatchObject({ status: "posted", simulated: true });
    expect(vi.mocked(reviewSource).mock.calls[0][1]).toMatchObject({ mode: "multi-agent", sandbox: null });
    expect(observedEvents().at(-1)).toMatchObject({ type: "done", mode: "multi-agent", sandbox: "off" });
    const [post] = reviewPosts(requests);
    expect(post.body).toContain("Mode: multi-agent");
  });

  it("keeps the token, the private key, the webhook secret and finding text out of logs and results", async () => {
    const outputs: string[] = [];
    // A posted review, a provider failure whose message quotes secrets, and a failed POST (HTTP 500).
    const leaky = `${FIXTURE_TOKEN} ${WEBHOOK_SECRET}`;
    const throwing = () => {
      throw new Error(leaky);
    };
    const variants: { fixtures: readonly GitHubFixture[]; provider?: LLMProvider }[] = [
      { fixtures: FIXTURES },
      { fixtures: FIXTURES, provider: createMockProvider({ script: [throwing] }) },
      {
        fixtures: [
          fixture([{ method: "POST", path: REVIEWS_PATH, status: 500, headers: JSON_HEADERS, body: { message: "x" } }]),
          ...FIXTURES,
        ],
      },
    ];
    for (const variant of variants) {
      const log = spyLog();
      const { fetch } = capturingFetch(variant.fixtures);
      const provider = variant.provider ?? createMockProvider();
      const result = await handleAppReview(EVENT, deps({ fetch, log, provider }));
      outputs.push(JSON.stringify(result), ...logLines(log));
    }
    expect(outputs.some((line) => line.includes("posted"))).toBe(true);
    expect(outputs.some((line) => line.includes("failed"))).toBe(true);

    const findingTexts = observedEvents().flatMap((event) => (event.type === "finding" ? [event.finding.issue] : []));
    expect(findingTexts.length).toBeGreaterThan(0);
    const text = outputs.join("\n");
    for (const secret of [FIXTURE_TOKEN, WEBHOOK_SECRET, PRIVATE_KEY, ...KEY_LINES, ...findingTexts]) {
      expect(text).not.toContain(secret);
    }
  });

  it("redacts a configured secret and the installation token that the model echoes into the review", async () => {
    const echoed = `${WEBHOOK_SECRET} ${FIXTURE_TOKEN}`;
    // Summary and body findings (the Mock's finding is outside the diff), then an inline finding.
    for (const [provider, inline] of [
      [secretEchoingProvider(echoed), false],
      [inlineFindingProvider(echoed), true],
    ] as const) {
      const { fetch, requests } = capturingFetch();

      const result = await handleAppReview(EVENT, deps({ fetch, provider }));

      expect(result.status).toBe("posted");
      const [post] = reviewPosts(requests);
      const posted = JSON.stringify(post);
      expect(posted).not.toContain(WEBHOOK_SECRET);
      expect(posted).not.toContain(FIXTURE_TOKEN);
      expect(post.body.trimEnd().endsWith(reviewMarker(HEAD_SHA))).toBe(true);
      const comments = post.comments ?? [];
      expect(comments.length > 0).toBe(inline);
      if (inline) for (const comment of comments) expect(comment.body).toContain(REDACTED);
      else expect(post.body).toContain(REDACTED);
    }
  });

  it("posts the same whether or not a text ends in the start of a configured secret or the token", async () => {
    const posted = async (text: string) => {
      const { fetch, requests } = capturingFetch();
      await handleAppReview(EVENT, deps({ fetch, provider: inlineFindingProvider(text) }));
      return JSON.stringify(reviewPosts(requests)).replaceAll(text, "<text>");
    };
    for (const secret of [WEBHOOK_SECRET, FIXTURE_TOKEN]) {
      for (const length of [8, 20, secret.length - 1]) {
        const text = `${secret.slice(0, length)}\u2026`;
        const other = `${secret.slice(0, length - 1)}#\u2026`;
        expect(await posted(text), `${length} characters`).toBe(await posted(other));
      }
    }
  });

  it("reports the folded retry: every finding in the body after GitHub rejects an inline position", async () => {
    const { fetch: inner } = capturingFetch();
    const posts: PostedReview[] = [];
    // The first review POST gets a 422 (a line GitHub rejects); the folded retry is answered by the fixture.
    const rejectFirstPost = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (init?.method === "POST" && url.pathname === REVIEWS_PATH) {
        posts.push(JSON.parse(String(init.body)) as PostedReview);
        if (posts.length === 1) {
          return new Response(JSON.stringify({ message: "Validation Failed" }), { status: 422, headers: JSON_HEADERS });
        }
      }
      return inner(input, init);
    };

    const result = await handleAppReview(
      EVENT,
      deps({ fetch: rejectFirstPost as typeof fetch, provider: inlineFindingProvider() }),
    );

    const findings = observedEvents().filter((event) => event.type === "finding");
    expect(findings.length).toBeGreaterThan(0);
    expect(posts).toHaveLength(2);
    expect(posts[0].comments?.length).toBe(findings.length);
    expect(posts[0].comments?.[0]).toMatchObject({ path: "README.md", line: 24 });
    expect(posts[1].comments).toBeUndefined();
    expect(result).toEqual({
      status: "posted",
      reviewId: 1001,
      inlineCount: 0,
      bodyCount: findings.length,
      folded: true,
      simulated: true,
    });
  });

  it("posts findings on diff lines inline and counts them", async () => {
    const { fetch, requests } = capturingFetch();

    const result = await handleAppReview(EVENT, deps({ fetch, provider: inlineFindingProvider() }));

    const findings = observedEvents().filter((event) => event.type === "finding");
    const [post] = reviewPosts(requests);
    expect(post.comments?.length).toBe(findings.length);
    expect(result).toMatchObject({ status: "posted", inlineCount: findings.length, bodyCount: 0, folded: false });
  });

  it("never throws: a failing store becomes a failed result and a throwing logger is ignored", async () => {
    const { fetch, requests } = capturingFetch();
    const broken: KeyValueStore = {
      ...createMemoryStore(),
      incr: () => Promise.reject(new Error("store down")),
    };
    const throwingLog = {
      info: () => {
        throw new Error("log down");
      },
      warn: () => {
        throw new Error("log down");
      },
      error: () => {
        throw new Error("log down");
      },
    };

    await expect(handleAppReview(EVENT, deps({ fetch, store: broken, log: throwingLog }))).resolves.toEqual({
      status: "failed",
      code: "internal_error",
    });
    expect(requests).toEqual([]);
    // An event that is not a valid pull request event fails without touching the store or the network.
    const { store, calls } = countingStore();
    const invalid = { ...EVENT, owner: "-bad owner-" };
    await expect(handleAppReview(invalid, deps({ fetch, store }))).resolves.toEqual({
      status: "failed",
      code: "input_error",
    });
    expect(calls).toEqual([]);
    expect(requests).toEqual([]);
  });
});
