import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type FakeUser, installAccounts, OCTOCAT, type TestAccounts } from "../../test/account-fixtures";
import { getConfig } from "../config";
import { toSourceError } from "../github/client";
import { getStore } from "../store";
import type { AccountStore } from "../store/types";
import { type AccountKeys, deriveAccountKeys } from "./crypto";
import { accountEpochKey, refreshLockKey, sessionTokenKey } from "./keys";
import { createSession, endAllSessions, endSession, type LiveSession, readTokens, sealTokens } from "./sessions";
import { createFailingStore } from "./test-stores";
import type { UserTokens } from "./types";
import {
  getUserToken,
  holdGitHubAccess,
  isGitHubConnected,
  type UserTokenDeps,
  withUserClient,
} from "./user-token";

const START = new Date("2026-12-29T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

let app: TestAccounts;
let store: AccountStore;
let keys: AccountKeys;
let session: LiveSession;

/** As a new request would have it. */
const deps = (): UserTokenDeps => ({ config: getConfig(), store, keys, now: new Date() });
const refreshes = () => app.github.requests.filter((request) => request === "POST /login/oauth/access_token").length;
const stored = () => readTokens(store, keys, session);
const current = () => app.github.tokens[app.github.tokens.length - 1];

/** A session with a token that the fake GitHub knows, as after a sign-in. */
async function startSession(user: FakeUser = OCTOCAT): Promise<LiveSession> {
  const { accessToken, refreshToken, expiresAt } = app.github.issueToken(user);
  const tokens: UserTokens = {
    accessToken,
    accessExpiresAt: Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : null,
    refreshToken: app.github.tokensExpire ? refreshToken : null,
    refreshExpiresAt: app.github.tokensExpire ? new Date(START.getTime() + 180 * 24 * HOUR).toISOString() : null,
  };
  const created = await createSession(store, keys, {
    accountId: String(user.id),
    login: user.login,
    tokens,
    now: new Date(),
  });
  if (created === null) throw new Error("No session was created.");
  app.github.requests.length = 0;
  return created.session;
}

beforeEach(async () => {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  app = installAccounts();
  store = getStore();
  keys = deriveAccountKeys(app.secrets.sessionSecret);
  session = await startSession();
});
afterEach(() => {
  app.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("getUserToken", () => {
  it("gives the stored token until five minutes before its end, then a new one", async () => {
    const first = current().accessToken;
    vi.setSystemTime(START.getTime() + 8 * HOUR - 5 * 60_000 - 1000);
    expect(await getUserToken(deps(), session)).toEqual({ ok: true, token: first });
    expect(app.github.requests).toEqual([]);

    vi.setSystemTime(START.getTime() + 8 * HOUR - 5 * 60_000);
    const second = await getUserToken(deps(), session);
    expect(second).toEqual({ ok: true, token: current().accessToken });
    expect(current().accessToken).not.toBe(first);
    expect(refreshes()).toBe(1);

    // Kept for the next request, for as long as the session, and the lock is gone.
    expect(await getUserToken(deps(), session)).toEqual(second);
    expect(refreshes()).toBe(1);
    expect(app.upstash.ttl(sessionTokenKey(session.hash))).toBe(30 * 24 * 60 * 60 - (8 * 60 * 60 - 300));
    expect(app.upstash.keys()).not.toContain(refreshLockKey(session.hash));
  });

  it("uses a token without an end for ever", async () => {
    app.github.tokensExpire = false;
    session = await startSession();
    vi.setSystemTime(START.getTime() + 29 * 24 * HOUR);
    expect(await getUserToken(deps(), session)).toEqual({ ok: true, token: current().accessToken });
    expect(app.github.requests).toEqual([]);
  });

  it("asks for a new sign-in when a token without an end is refused, and forgets it", async () => {
    app.github.tokensExpire = false;
    session = await startSession();
    const rejected = current().accessToken;
    expect(await getUserToken(deps(), session, { rejected })).toEqual({ ok: false, reason: "reauth" });
    expect(await stored()).toBeNull();
    expect(app.github.requests).toEqual([]);
  });

  it("lets one of many requests refresh, and gives all of them the new token", async () => {
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    const results = await Promise.all(Array.from({ length: 8 }, () => getUserToken(deps(), session)));
    expect(refreshes()).toBe(1);
    expect(results).toEqual(results.map(() => ({ ok: true, token: current().accessToken })));
  });

  it("refreshes once when two requests are refused at the same time", async () => {
    const rejected = current().accessToken;
    const results = await Promise.all([1, 2].map(() => getUserToken(deps(), session, { rejected })));
    expect(refreshes()).toBe(1);
    expect(results).toEqual(results.map(() => ({ ok: true, token: current().accessToken })));

    // One that hears of it later must not end the new token.
    const late = await getUserToken(deps(), session, { rejected });
    expect(late).toEqual({ ok: true, token: current().accessToken });
    expect(refreshes()).toBe(1);
  });

  it("gives up after five seconds when the lock is not given back", async () => {
    vi.useFakeTimers({ now: START.getTime() + 9 * HOUR });
    await store.set(refreshLockKey(session.hash), "somebody else", { ttlSeconds: 20 });
    const result = getUserToken(deps(), session);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(await Promise.race([result, "waiting"])).toBe("waiting");
    await vi.advanceTimersByTimeAsync(200);
    expect(await result).toEqual({ ok: false, reason: "unavailable" });
    expect(await store.get(refreshLockKey(session.hash))).toBe("somebody else");
    expect(refreshes()).toBe(0);
  });

  it("does not remove a lock that belongs to another request by now", async () => {
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    app.github.intercept = async () => {
      await store.set(refreshLockKey(session.hash), "somebody else", { ttlSeconds: 20 });
      return undefined;
    };
    expect(await getUserToken(deps(), session)).toMatchObject({ ok: true });
    expect(await store.get(refreshLockKey(session.hash))).toBe("somebody else");
  });

  it("knows its own lock when the store's client had to repeat the command", async () => {
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    const setIfAbsent = store.setIfAbsent.bind(store);
    vi.spyOn(store, "setIfAbsent").mockImplementationOnce(async (...args) => {
      await setIfAbsent(...args);
      return setIfAbsent(...args);
    });
    expect(await getUserToken(deps(), session)).toMatchObject({ ok: true });
    expect(app.upstash.keys()).not.toContain(refreshLockKey(session.hash));
  });

  it("asks for a new sign-in when GitHub refuses the refresh, and keeps the session", async () => {
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    current().revoked = true;
    expect(await getUserToken(deps(), session)).toEqual({ ok: false, reason: "reauth" });
    expect(await stored()).toBeNull();
    expect(await isGitHubConnected(deps(), session)).toBe(false);
    expect(await getUserToken(deps(), session)).toEqual({ ok: false, reason: "reauth" });
    expect(refreshes()).toBe(1);
    expect(app.upstash.keys()).toContain(`sess:${session.hash}`);
  });

  it("does not ask GitHub with a refresh token that is over", async () => {
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    const tokens = await stored();
    if (tokens === null) throw new Error("No tokens.");
    const ended = { ...tokens, refreshExpiresAt: new Date(Date.now() - 1000).toISOString() };
    await store.set(sessionTokenKey(session.hash), sealTokens(keys, session, ended), { ttlSeconds: 60 });
    expect(await isGitHubConnected(deps(), session)).toBe(false);
    expect(await getUserToken(deps(), session)).toEqual({ ok: false, reason: "reauth" });
    expect(app.github.requests).toEqual([]);
    expect(await stored()).toBeNull();
  });

  it("leaves a newer pair alone when its own refresh token was refused", async () => {
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    const newer: UserTokens = { accessToken: "x", accessExpiresAt: null, refreshToken: null, refreshExpiresAt: null };
    app.github.intercept = async () => {
      // This refresh took longer than its lock, and another request was faster.
      await store.set(sessionTokenKey(session.hash), sealTokens(keys, session, newer), { ttlSeconds: 60 });
      return Response.json({ error: "bad_refresh_token" });
    };
    expect(await getUserToken(deps(), session)).toEqual({ ok: false, reason: "reauth" });
    expect(await stored()).toEqual(newer);
  });

  it("uses the old token for its last minutes when GitHub does not answer, but not after its end", async () => {
    const old = current().accessToken;
    app.github.intercept = () => new Response("down", { status: 502 });
    vi.setSystemTime(START.getTime() + 8 * HOUR - 60_000);
    expect(await getUserToken(deps(), session)).toEqual({ ok: true, token: old });
    expect(await getUserToken(deps(), session, { rejected: old })).toEqual({ ok: false, reason: "unavailable" });
    vi.setSystemTime(START.getTime() + 8 * HOUR);
    expect(await getUserToken(deps(), session)).toEqual({ ok: false, reason: "unavailable" });
    expect((await stored())?.accessToken).toBe(old);

    app.github.intercept = null;
    expect(await getUserToken(deps(), session)).toMatchObject({ ok: true });
  });

  it("tells the owner of the server, without a value, when GitHub does not know the App", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    app.github.intercept = () => Response.json({ error: "incorrect_client_credentials" });
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    expect(await getUserToken(deps(), session)).toEqual({ ok: false, reason: "unavailable" });
    expect(error.mock.calls).toEqual([
      ["GitHub refused GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET, so no sign-in can be refreshed."],
    ]);
    expect(await stored()).not.toBeNull();
  });

  it("takes a new token back, and ends it, when the session ended during the refresh", async () => {
    const end = [
      () => endSession(store, session),
      () => endAllSessions(store, session.accountId),
      // Only the epoch so far: the rest of the deletion comes later.
      () => store.set(accountEpochKey(session.accountId), "new"),
    ];
    for (const endIt of end) {
      session = await startSession();
      vi.setSystemTime(Date.now() + 9 * HOUR);
      app.github.intercept = async (request) => {
        if (request.url.endsWith("/access_token")) await endIt();
        return undefined;
      };
      expect(await getUserToken(deps(), session)).toEqual({ ok: false, reason: "reauth" });
      app.github.intercept = null;
      expect(current().revoked).toBe(true);
      expect(app.github.requests.at(-1)).toMatch(/^DELETE \/applications\/.*\/token$/);
      expect(app.upstash.keys()).not.toContain(sessionTokenKey(session.hash));
      expect(app.upstash.keys()).not.toContain(refreshLockKey(session.hash));
    }
  });

  it("does so in whatever order the store does its work", async () => {
    // One refresh against one sign-out everywhere, held up at every single command.
    for (let pauseAt = 1; pauseAt <= 14; pauseAt += 1) {
      await store.del(accountEpochKey(session.accountId));
      session = await startSession();
      vi.setSystemTime(Date.now() + 9 * HOUR);
      let count = 0;
      let ended = false;
      const paused = new Proxy(store, {
        get(target, name) {
          const operation: unknown = Reflect.get(target, name);
          if (typeof operation !== "function") return operation;
          return async (...args: unknown[]) => {
            count += 1;
            if (count === pauseAt) {
              await endAllSessions(store, session.accountId);
              ended = true;
            }
            return operation.apply(target, args) as unknown;
          };
        },
      });
      await getUserToken({ ...deps(), store: paused }, session);
      if (!ended) await endAllSessions(store, session.accountId);
      expect(app.upstash.keys().filter((key) => key.startsWith(`sess:${session.hash}`)), `at ${pauseAt}`).toEqual([]);
    }
  });

  it("has no token for a session that has none", async () => {
    await store.del(sessionTokenKey(session.hash));
    expect(await getUserToken(deps(), session)).toEqual({ ok: false, reason: "reauth" });
  });

  it("lets a failure of the store propagate", async () => {
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    await expect(getUserToken({ ...deps(), store: createFailingStore(store, { at: 1 }) }, session)).rejects.toThrow();
    await expect(getUserToken({ ...deps(), store: createFailingStore(store, { at: 2 }) }, session)).rejects.toThrow();
  });
});

describe("withUserClient", () => {
  const readUser = () => withUserClient(deps(), session, async (client) => (await client.rest.users.getAuthenticated()).data.login);

  it("acts as the person, and no answer may be kept for somebody else", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(await readUser()).toEqual({ ok: true, value: "octocat" });
    const [, init] = fetchSpy.mock.calls.find(([url]) => String(url).endsWith("/user")) ?? [];
    expect(init?.cache).toBe("no-store");
    expect(new Headers(init?.headers).get("authorization")).toBe(`token ${current().accessToken}`);
  });

  it("starts a read again with a new token after a 401, once", async () => {
    // Ended at GitHub, but the refresh token still works there.
    const first = current().accessToken;
    app.github.intercept = (request) =>
      request.headers.get("authorization") === `token ${first}` ? new Response("{}", { status: 401 }) : undefined;
    expect(await readUser()).toEqual({ ok: true, value: "octocat" });
    expect(app.github.requests).toEqual(["GET /user", "POST /login/oauth/access_token", "GET /user"]);

    app.github.intercept = (request) =>
      request.url.endsWith("/user") ? new Response("{}", { status: 401 }) : undefined;
    app.github.requests.length = 0;
    expect(await readUser()).toEqual({ ok: false, reason: "reauth" });
    expect(app.github.requests).toEqual(["GET /user", "POST /login/oauth/access_token", "GET /user"]);
  });

  it("lets two refused reads at the same time both succeed with one refresh", async () => {
    const first = current().accessToken;
    app.github.intercept = (request) =>
      request.headers.get("authorization") === `token ${first}` ? new Response("{}", { status: 401 }) : undefined;
    expect(await Promise.all([readUser(), readUser()])).toEqual([
      { ok: true, value: "octocat" },
      { ok: true, value: "octocat" },
    ]);
    expect(refreshes()).toBe(1);
  });

  it("knows the 401 in a SourceError too", async () => {
    app.github.intercept = (request) =>
      request.url.endsWith("/user") ? new Response("{}", { status: 401 }) : undefined;
    const result = await withUserClient(deps(), session, async (client) => {
      try {
        return await client.rest.users.getAuthenticated();
      } catch (error) {
        throw toSourceError(error, { authenticated: true });
      }
    });
    expect(result).toEqual({ ok: false, reason: "reauth" });
  });

  it("never runs a change twice", async () => {
    app.github.intercept = (request) => (request.method === "POST" ? new Response("{}", { status: 401 }) : undefined);
    const result = await withUserClient(deps(), session, async (client) => {
      await client.rest.users.getAuthenticated();
      return client.rest.pulls.createReview({ owner: "o", repo: "r", pull_number: 1, event: "COMMENT" });
    });
    expect(result).toEqual({ ok: false, reason: "reauth" });
    expect(app.github.requests).toEqual(["GET /user", "POST /repos/o/r/pulls/1/reviews"]);
  });

  it("passes other failures on, and does not run without a token", async () => {
    await expect(
      withUserClient(deps(), session, (client) => client.rest.repos.get({ owner: "o", repo: "r" })),
    ).rejects.toMatchObject({ status: 404 });
    await store.del(sessionTokenKey(session.hash));
    const run = vi.fn();
    expect(await withUserClient(deps(), session, run)).toEqual({ ok: false, reason: "reauth" });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("holdGitHubAccess", () => {
  it("ends the token after the session is gone", async () => {
    const access = await holdGitHubAccess(deps(), session);
    await endSession(store, session);
    expect(await access.revokeToken()).toBe(true);
    expect(current().revoked).toBe(true);
    expect(app.github.requests).toHaveLength(1);
  });

  it("refreshes a token that has run out, without storing the new one", async () => {
    const other = await startSession();
    vi.setSystemTime(START.getTime() + 9 * HOUR);
    const access = await holdGitHubAccess(deps(), other);
    await endAllSessions(store, other.accountId);
    expect(await access.revokeGrant()).toBe(true);
    expect(app.github.liveTokens()).toEqual([]);
    expect(refreshes()).toBe(1);
    expect(app.upstash.keys().filter((key) => key.startsWith("sess:"))).toEqual([]);
  });

  it("says when GitHub did not confirm, and never throws", async () => {
    app.github.intercept = () => new Response(null, { status: 500 });
    const access = await holdGitHubAccess(deps(), session);
    expect(await access.revokeGrant()).toBe(false);

    vi.setSystemTime(START.getTime() + 9 * HOUR);
    expect(await (await holdGitHubAccess(deps(), session)).revokeGrant()).toBe(false);
    const failing = createFailingStore(store, { at: 1 });
    expect(await (await holdGitHubAccess({ ...deps(), store: failing }, session)).revokeToken()).toBe(false);
    await store.del(sessionTokenKey(session.hash));
    expect(await (await holdGitHubAccess(deps(), session)).revokeToken()).toBe(false);
  });

  it("shows no token when somebody prints it", async () => {
    const access = await holdGitHubAccess(deps(), session);
    const { inspect } = await import("node:util");
    expect(inspect(access, { depth: 9, showHidden: true })).not.toContain(current().accessToken);
  });
});
