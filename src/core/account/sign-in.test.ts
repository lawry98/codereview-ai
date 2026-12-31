import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installAccounts, OCTOCAT, type TestAccounts } from "../../test/account-fixtures";
import { accountsCredentials, getConfig } from "../config";
import { getStore } from "../store";
import type { AccountStore } from "../store/types";
import { deriveAccountKeys, seal } from "./crypto";
import { accountEpochKey } from "./keys";
import { createSession, resolveSession } from "./sessions";
import { beginSignIn, finishSignIn, openSignInFlow, SIGN_IN_FLOW_SECONDS } from "./sign-in";
import { createFailingStore } from "./test-stores";
import type { UserTokenDeps } from "./user-token";

const redirectUri = "https://reviews.example.com/api/auth/github/callback";
const START = new Date("2026-12-29T12:00:00.000Z");

let app: TestAccounts;
let store: AccountStore;

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  app = installAccounts();
  store = getStore();
});
afterEach(() => {
  app.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const keysOf = () => deriveAccountKeys(app.secrets.sessionSecret);
const deps = (): UserTokenDeps => ({ config: getConfig(), store, keys: keysOf(), now: new Date() });

function begin(returnTo = "/reviews") {
  const clientId = getConfig().accounts.clientId ?? "";
  return beginSignIn({ clientId, keys: keysOf(), redirectUri, returnTo, now: new Date() });
}

/** What the callback route does with what the browser brings. */
function finish(sealedFlow: string | null, callback: string, options: { deps?: UserTokenDeps } = {}) {
  const credentials = accountsCredentials(getConfig());
  if (credentials === null) throw new Error("Accounts are off.");
  return finishSignIn(options.deps ?? deps(), {
    credentials,
    flow: openSignInFlow(keysOf(), sealedFlow, new Date()),
    params: new URL(callback).searchParams,
    redirectUri,
    previous: null,
  });
}

describe("beginSignIn and openSignInFlow", () => {
  it("keep state, verifier and way back in one sealed text", () => {
    const { location, sealedFlow } = begin("/reviews?a=1#x");
    const flow = openSignInFlow(keysOf(), sealedFlow, START);
    expect(flow).toMatchObject({ returnTo: "/reviews?a=1#x", at: START.getTime() });
    expect(new URL(location).searchParams.get("state")).toBe(flow?.state);
    // The verifier leaves the server only sealed: GitHub sees its hash.
    expect(location).not.toContain(flow?.verifier);
    expect(sealedFlow).not.toContain(flow?.verifier);
    expect(sealedFlow).not.toContain(flow?.state);
    expect(begin().sealedFlow).not.toBe(sealedFlow);
    expect(sealedFlow.length).toBeLessThan(1_000);
  });

  it("hold for ten minutes", () => {
    const { sealedFlow } = begin();
    const openAfter = (seconds: number) =>
      openSignInFlow(keysOf(), sealedFlow, new Date(START.getTime() + seconds * 1000));
    expect(openAfter(SIGN_IN_FLOW_SECONDS - 1)).not.toBeNull();
    expect(openAfter(SIGN_IN_FLOW_SECONDS)).toBeNull();
    expect(openAfter(-30)).not.toBeNull();
    expect(openAfter(-120)).toBeNull();
  });

  it("open nothing else", () => {
    const { flowSeal, tokenSeal } = keysOf();
    const text = JSON.stringify({ state: "a".repeat(43), verifier: "b".repeat(43), returnTo: "/", at: START.getTime() });
    expect(openSignInFlow(keysOf(), seal(flowSeal, text, "oauth"), START)).not.toBeNull();
    for (const sealed of [
      null,
      "",
      text,
      seal(flowSeal, text, "token"),
      seal(tokenSeal, text, "oauth"),
      seal(flowSeal, '{"state":"short"}', "oauth"),
    ]) {
      expect(openSignInFlow(keysOf(), sealed, START)).toBeNull();
    }
  });
});

describe("finishSignIn", () => {
  it("signs the person in whose token it is", async () => {
    const { location, sealedFlow } = begin();
    const result = await finish(sealedFlow, app.github.approve(location, { id: 42, login: "somebody" }));
    if (!result.ok) throw new Error(result.reason);
    expect(result.session).toMatchObject({ accountId: "42", login: "somebody" });
    expect(await resolveSession(store, keysOf(), result.cookieValue, new Date())).toEqual(result.session);
    // GitHub sent an email address too.
    expect(app.upstash.dump()).not.toContain("private@example.com");
  });

  it("asks GitHub nothing before the state fits", async () => {
    const mine = begin();
    const theirs = begin();
    const callback = app.github.approve(theirs.location);
    const without = (name: string) => {
      const url = new URL(callback);
      url.searchParams.delete(name);
      return url.href;
    };
    expect(await finish(null, callback)).toEqual({ ok: false, reason: "expired" });
    expect(await finish(mine.sealedFlow, callback)).toEqual({ ok: false, reason: "failed" });
    expect(await finish(theirs.sealedFlow, without("state"))).toEqual({ ok: false, reason: "failed" });
    expect(await finish(theirs.sealedFlow, without("code"))).toEqual({ ok: false, reason: "failed" });
    expect(await finish(theirs.sealedFlow, `${callback}&error=access_denied`)).toEqual({ ok: false, reason: "denied" });
    expect(await finish(theirs.sealedFlow, `${callback}&error=server_error`)).toEqual({ ok: false, reason: "failed" });
    // A wrong state is wrong, whatever else is said.
    expect(await finish(mine.sealedFlow, `${callback}&error=access_denied`)).toEqual({ ok: false, reason: "failed" });
    expect(app.github.requests).toEqual([]);
    expect(app.upstash.keys()).toEqual([]);
  });

  it("takes a code once, and only with the verifier of the browser that asked for it", async () => {
    const { location, sealedFlow } = begin();
    const callback = app.github.approve(location);
    expect((await finish(sealedFlow, callback)).ok).toBe(true);
    expect(await finish(sealedFlow, callback)).toEqual({ ok: false, reason: "failed" });

    // A code that was made for somebody else's challenge, put into a callback with my state.
    const mine = begin();
    const stolen = new URL(app.github.approve(begin().location));
    stolen.searchParams.set("state", new URL(mine.location).searchParams.get("state") ?? "");
    expect(await finish(mine.sealedFlow, stolen.href)).toEqual({ ok: false, reason: "failed" });
  });

  it("ends the token when it cannot be used", async () => {
    const { location, sealedFlow } = begin();
    app.github.intercept = (request) => (request.url.endsWith("/user") ? new Response("{}", { status: 503 }) : undefined);
    expect(await finish(sealedFlow, app.github.approve(location))).toEqual({ ok: false, reason: "failed" });
    expect(app.github.tokens).toHaveLength(1);
    expect(app.github.liveTokens()).toEqual([]);
    expect(app.upstash.keys()).toEqual([]);
  });

  it("ends the token when the store fails", async () => {
    for (let at = 1; at <= 7; at += 1) {
      const { location, sealedFlow } = begin();
      const failing = { ...deps(), store: createFailingStore(store, { at, length: 1 }) };
      await expect(finish(sealedFlow, app.github.approve(location), { deps: failing }), `at ${at}`).rejects.toThrow();
      expect(app.github.liveTokens(), `at ${at}`).toEqual([]);
      expect(app.upstash.keys(), `at ${at}`).toEqual([]);
    }
  });

  it("takes everything back when the account was signed out everywhere meanwhile", async () => {
    const { location, sealedFlow } = begin();
    const set = store.set.bind(store);
    vi.spyOn(store, "set").mockImplementation(async (key, value, options) => {
      await set(key, value, options);
      if (key.startsWith("sess:") && !key.endsWith(":token")) await set(accountEpochKey("583231"), "new");
    });
    expect(await finish(sealedFlow, app.github.approve(location))).toEqual({ ok: false, reason: "expired" });
    expect(app.github.tokens).toHaveLength(1);
    expect(app.github.liveTokens()).toEqual([]);
    expect(app.upstash.keys()).toEqual([accountEpochKey("583231")]);
  });

  it("ends the session that this browser had, and its token", async () => {
    await app.signIn();
    const [old] = app.github.tokens;
    const previous = await createSession(store, keysOf(), {
      accountId: String(OCTOCAT.id),
      login: OCTOCAT.login,
      tokens: { accessToken: old.accessToken, accessExpiresAt: null, refreshToken: null, refreshExpiresAt: null },
      now: START,
    });
    if (previous === null) throw new Error("No session was created.");
    const credentials = accountsCredentials(getConfig());
    if (credentials === null) throw new Error("Accounts are off.");
    const again = async () => {
      const { location, sealedFlow } = begin();
      return finishSignIn(deps(), {
        credentials,
        flow: openSignInFlow(keysOf(), sealedFlow, START),
        params: new URL(app.github.approve(location)).searchParams,
        redirectUri,
        previous: previous.session,
      });
    };

    const result = await again();
    if (!result.ok) throw new Error(result.reason);
    expect(result.session.hash).not.toBe(previous.session.hash);
    expect(await resolveSession(store, keysOf(), previous.cookieValue, START)).toBeNull();
    expect(old.revoked).toBe(true);
    expect(app.github.tokens.at(-1)?.revoked).toBe(false);
  });

  it("does not end the token it was just given, should GitHub hand out the same one again", async () => {
    const cookie = await app.signIn();
    const [token] = app.github.tokens;
    app.github.intercept = (request) =>
      request.url.endsWith("/access_token")
        ? Response.json({ access_token: token.accessToken, token_type: "bearer" })
        : undefined;
    await app.signIn(OCTOCAT, cookie);
    expect(token.revoked).toBe(false);
    expect(app.github.requests.some((request) => request.startsWith("DELETE"))).toBe(false);
  });

  it("tells the owner of the server, without a value, when GitHub does not know the App", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { location, sealedFlow } = begin();
    app.github.intercept = () => Response.json({ error: "redirect_uri_mismatch" });
    expect(await finish(sealedFlow, app.github.approve(location))).toEqual({ ok: false, reason: "failed" });
    expect(error.mock.calls).toEqual([
      ["GitHub refused GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET or the callback URL, so nobody can sign in."],
    ]);
  });
});
