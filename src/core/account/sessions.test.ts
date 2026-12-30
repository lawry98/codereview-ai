import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountStore } from "../store/types";
import { deriveAccountKeys, seal, sha256Hex } from "./crypto";
import {
  ACCOUNT_TTL_SECONDS,
  accountEpochKey,
  accountSessionsKey,
  replacedSessionKey,
  sessionKey,
  sessionTokenKey,
} from "./keys";
import { MAX_SESSIONS, SESSION_DAYS } from "./limits";
import {
  createSession,
  endAllSessions,
  endSession,
  isEpochCurrent,
  isSessionLive,
  isSignInAlive,
  type LiveSession,
  readTokens,
  replaceSession,
  resolveSession,
  sealTokens,
} from "./sessions";
import { createFailingStore, TEST_STORES, type TestStore } from "./test-stores";
import type { UserTokens } from "./types";

const ME = "583231";
const OTHER = "42";
const DAY = 86_400;
const keys = deriveAccountKeys("sessions-test-session-secret-".padEnd(48, "x"));

const tokensOf = (name: string): UserTokens => ({
  accessToken: `access-${name}`,
  accessExpiresAt: "2026-12-29T20:00:00.000Z",
  refreshToken: `refresh-${name}`,
  refreshExpiresAt: "2027-06-29T20:00:00.000Z",
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(TEST_STORES)("sessions (%s)", (name, create) => {
  let test: TestStore;
  let store: AccountStore;
  beforeEach(() => {
    test = create();
    store = test.store;
  });

  async function signIn(accountId = ME, tokenName = "one") {
    const created = await createSession(store, keys, {
      accountId,
      login: `login-${accountId}`,
      tokens: tokensOf(tokenName),
      now: test.now(),
    });
    if (created === null) throw new Error("No session was created.");
    return created;
  }
  const resolve = (cookieValue: string | null) => resolveSession(store, keys, cookieValue, test.now());

  it("finds the session of a cookie again, for 30 days and not longer", async () => {
    const { cookieValue, session } = await signIn();
    expect(session).toMatchObject({ accountId: ME, login: "login-583231", epoch: "initial" });
    expect(Date.parse(session.expiresAt) - test.now().getTime()).toBe(SESSION_DAYS * DAY * 1000);
    expect(await resolve(cookieValue)).toEqual(session);

    test.advance(SESSION_DAYS * DAY - 1);
    expect(await resolve(cookieValue)).toEqual(session);
    test.advance(1);
    expect(await resolve(cookieValue)).toBeNull();
    expect(await test.keys()).toEqual([]);
  });

  it("goes by the date in the record too, should the store keep it longer", async () => {
    const { cookieValue, session } = await signIn();
    expect(await resolveSession(store, keys, cookieValue, new Date(session.expiresAt))).toBeNull();
  });

  it("gives every sign-in an id of its own", async () => {
    const first = await signIn();
    const second = await signIn();
    expect(second.cookieValue).not.toBe(first.cookieValue);
    expect(second.session.hash).not.toBe(first.session.hash);
  });

  it("stores neither the cookie nor its id nor a token that can be read", async () => {
    const { cookieValue, session } = await signIn();
    const dump = await test.dump();
    const [id, mac] = cookieValue.split(".");
    for (const secret of [cookieValue, id, mac, "access-one", "refresh-one"]) expect(dump).not.toContain(secret);
    expect(dump).not.toContain(Buffer.from("access-one").toString("base64").replace(/=+$/, ""));
    expect(session.hash).toBe(sha256Hex(id));
    expect(dump).toContain(session.hash);
  });

  it("refuses a cookie that was not made here without asking the store", async () => {
    const { cookieValue } = await signIn();
    const [id, mac] = cookieValue.split(".");
    const get = vi.spyOn(store, "get");
    const other = deriveAccountKeys("another-session-secret-".padEnd(48, "y"));
    const forged = [
      null,
      "",
      id,
      `${id}.`,
      `${id}.${"A".repeat(43)}`,
      `${"A".repeat(43)}.${mac}`,
      `${cookieValue}.`,
      ` ${cookieValue}`,
      `${cookieValue}\n`,
      "x".repeat(10_000),
    ];
    for (const value of forged) expect(await resolve(value), String(value)).toBeNull();
    expect(await resolveSession(store, other, cookieValue, test.now())).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it("takes an unreadable record as none", async () => {
    const { cookieValue, session } = await signIn();
    for (const record of ["text", { v: 2 }, { v: 1, accountId: "0", login: "x" }]) {
      await store.set(sessionKey(session.hash), record);
      expect(await resolve(cookieValue)).toBeNull();
      expect(await isSessionLive(store, session)).toBe(false);
    }
  });

  it("ends one session and leaves the others", async () => {
    const first = await signIn();
    const second = await signIn();
    await endSession(store, first.session);
    expect(await resolve(first.cookieValue)).toBeNull();
    expect(await isSessionLive(store, first.session)).toBe(false);
    expect(await isEpochCurrent(store, first.session)).toBe(true);
    expect(await resolve(second.cookieValue)).toEqual(second.session);
    expect(await readTokens(store, keys, first.session)).toBeNull();
    expect([...(await store.hashGetAll(accountSessionsKey(ME))).keys()]).toEqual([second.session.hash]);
  });

  describe("signing in again", () => {
    it("goes on for the same person, as often as they do it", async () => {
      const first = await signIn();
      let last = first;
      for (let i = 0; i < 3; i += 1) {
        const next = await signIn();
        await replaceSession(store, last.session, next.session);
        last = next;
      }
      expect(await resolve(first.cookieValue)).toBeNull();
      expect(await isSessionLive(store, first.session)).toBe(false);
      expect(await isSignInAlive(store, first.session)).toBe(true);
      // It says so for a while only, and nothing that could be used as a cookie.
      const mark = await store.get(replacedSessionKey(first.session.hash));
      expect(mark).toMatch(/^[0-9a-f]{64}$/);
      expect(last.cookieValue).not.toContain(mark);
      test.advance(ACCOUNT_TTL_SECONDS.replacedSession + 1);
      expect(await isSignInAlive(store, first.session)).toBe(false);
      expect(await isSignInAlive(store, last.session)).toBe(true);
    });

    it.each([
      ["signed out afterwards", (_: LiveSession, second: LiveSession) => endSession(store, second)],
      ["signed out everywhere", () => endAllSessions(store, ME)],
    ])("is over when they %s", async (_, end) => {
      const [first, second] = [await signIn(), await signIn()];
      await replaceSession(store, first.session, second.session);
      await end(first.session, second.session);
      expect(await isSignInAlive(store, first.session)).toBe(false);
    });

    it("is over when somebody else signs in, or after a normal sign-out", async () => {
      const [first, foreign] = [await signIn(), await signIn(OTHER)];
      await replaceSession(store, first.session, foreign.session);
      expect(await isSignInAlive(store, first.session)).toBe(false);
      expect(await store.get(replacedSessionKey(first.session.hash))).toBeNull();
      await signIn();
      await endSession(store, foreign.session);
      expect(await isSignInAlive(store, foreign.session)).toBe(false);
    });

    it("never goes round in circles", async () => {
      const [first, second] = [await signIn(), await signIn()];
      await replaceSession(store, first.session, second.session);
      await replaceSession(store, second.session, first.session);
      expect(await isSignInAlive(store, first.session)).toBe(false);
    });
  });

  it("ends every session of the account, and only of this one", async () => {
    const mine = [await signIn(), await signIn(), await signIn()];
    const foreign = await signIn(OTHER);
    await endAllSessions(store, ME);
    for (const { cookieValue, session } of mine) {
      expect(await resolve(cookieValue)).toBeNull();
      expect(await isEpochCurrent(store, session)).toBe(false);
    }
    expect(await resolve(foreign.cookieValue)).toEqual(foreign.session);

    await endAllSessions(store, OTHER);
    expect(await test.keys()).toEqual([accountEpochKey(OTHER), accountEpochKey(ME)].sort());
    const epochs = [await store.get(accountEpochKey(ME)), await store.get(accountEpochKey(OTHER))];
    expect(new Set([...epochs, "initial"]).size).toBe(3);
  });

  it("ends sessions that are not in the list as well", async () => {
    const { cookieValue } = await signIn();
    await store.del(accountSessionsKey(ME));
    await endAllSessions(store, ME);
    expect(await resolve(cookieValue)).toBeNull();
  });

  it("does not bring an ended session back while its cookie lasts", async () => {
    const { cookieValue, session } = await signIn();
    const record = await store.get(sessionKey(session.hash));
    await endAllSessions(store, ME);
    // Somebody writes the old record again, as late as the cookie allows.
    test.advance(SESSION_DAYS * DAY - 1);
    await store.set(sessionKey(session.hash), record);
    expect(await resolve(cookieValue)).toBeNull();
    expect(ACCOUNT_TTL_SECONDS.epoch).toBeGreaterThan(2 * ACCOUNT_TTL_SECONDS.session);
  });

  it("lets nobody in when the epoch cannot be read", async () => {
    const { cookieValue } = await signIn();
    await store.set(accountEpochKey(ME), { broken: true });
    expect(await resolve(cookieValue)).toBeNull();
  });

  it("keeps 20 sessions: one more ends the oldest, with its token", async () => {
    const started = [];
    for (let i = 0; i < MAX_SESSIONS + 2; i += 1) {
      started.push(await signIn(ME, `n${i}`));
      test.advance(60);
    }
    const alive = await Promise.all(started.map(({ cookieValue }) => resolve(cookieValue)));
    expect(alive.map((session) => session !== null)).toEqual([false, false, ...Array(MAX_SESSIONS).fill(true)]);
    expect((await store.hashGetAll(accountSessionsKey(ME))).size).toBe(MAX_SESSIONS);
    expect(await store.get(sessionTokenKey(started[0].session.hash))).toBeNull();
    expect((await test.keys()).filter((key) => key.endsWith(":token"))).toHaveLength(MAX_SESSIONS);
  });

  it("counts an unreadable entry of the list as the oldest", async () => {
    for (let i = 0; i < MAX_SESSIONS - 1; i += 1) await signIn();
    const list = accountSessionsKey(ME);
    await store.hashSet(list, "not-a-hash", { at: "2027-01-01T00:00:00.000Z" }, { ttlSeconds: DAY });
    await store.hashSet(list, "f".repeat(64), "no date", { ttlSeconds: DAY });
    const last = await signIn();
    const listed = [...(await store.hashGetAll(list)).keys()];
    expect(listed).toHaveLength(MAX_SESSIONS);
    expect(listed).toContain(last.session.hash);
    expect(listed).not.toContain("f".repeat(64));
  });

  it("keeps a sign-in out of a sign-out everywhere at the same moment, in any order", async () => {
    // The orders are the same for both stores. Upstash only adds that some operations are two requests, and it is slow.
    const orders = name === "memory" ? 400 : 12;
    const outcomes = new Set<string>();
    for (let seed = 0; seed < orders; seed += 1) {
      const race = create();
      const input = { accountId: ME, login: "me", tokens: tokensOf("new"), now: race.now() };
      // With an older session, ending all of them takes long enough for a whole sign-in in between.
      const before = await createSession(race.store, keys, input);
      const [created, ended] = await race.interleave<Awaited<ReturnType<typeof createSession>>>(seed, [
        (client) => createSession(client, keys, input),
        (client) => endAllSessions(client, ME).then(() => null),
      ]);
      if (created.status !== "fulfilled") throw created.reason;
      expect(ended.status, `seed ${seed}`).toBe("fulfilled");
      expect(await resolveSession(race.store, keys, before?.cookieValue ?? null, race.now())).toBeNull();

      // The sign-in is either complete or gone, whether it was taken back or ended right after it was done.
      const kept = (await race.keys()).filter((key) => key.startsWith("sess:"));
      const listed = [...(await race.store.hashGetAll(accountSessionsKey(ME))).keys()];
      const session = await resolveSession(race.store, keys, created.value?.cookieValue ?? null, race.now());
      outcomes.add(session !== null ? "stays" : created.value === null ? "taken back" : "ended");
      expect({ kept, listed }, `seed ${seed}`).toEqual(
        session === null
          ? { kept: [], listed: [] }
          : { kept: [sessionKey(session.hash), sessionTokenKey(session.hash)], listed: [session.hash] },
      );
    }
    if (name === "memory") expect([...outcomes].sort()).toEqual(["ended", "stays", "taken back"]);
  });

  it("leaves nothing behind when the store fails during a sign-in", async () => {
    for (const carriedOut of [false, true]) {
      for (let at = 1; at <= 8; at += 1) {
        const failing = createFailingStore(store, { at, length: 1, carriedOut });
        const input = { accountId: ME, login: "me", tokens: tokensOf("new"), now: test.now() };
        await expect(createSession(failing, keys, input), `operation ${at}`).rejects.toThrow();
        expect(await test.keys(), `operation ${at}`).toEqual([]);
      }
    }
  });

  it("opens tokens only for the session and the account they were stored for", async () => {
    const mine = (await signIn(ME, "mine")).session;
    const other = (await signIn(OTHER, "other")).session;
    expect(await readTokens(store, keys, mine)).toEqual(tokensOf("mine"));

    await store.set(sessionTokenKey(mine.hash), await store.get(sessionTokenKey(other.hash)));
    expect(await readTokens(store, keys, mine)).toBeNull();
    await store.set(sessionTokenKey(mine.hash), sealTokens(keys, { ...mine, accountId: OTHER }, tokensOf("other")));
    expect(await readTokens(store, keys, mine)).toBeNull();
    // Sealed by us, but not tokens.
    await store.set(sessionTokenKey(mine.hash), seal(keys.tokenSeal, '{"a":1}', `token:${mine.hash}:${ME}`));
    expect(await readTokens(store, keys, mine)).toBeNull();
    await store.set(sessionTokenKey(mine.hash), tokensOf("plain"));
    expect(await readTokens(store, keys, mine)).toBeNull();
  });

  it("lets a failing store fail instead of saying that nobody is signed in", async () => {
    const { cookieValue, session } = await signIn();
    for (const at of [1, 2]) {
      const failing = createFailingStore(store, { at });
      await expect(resolveSession(failing, keys, cookieValue, test.now())).rejects.toThrow();
    }
    await expect(isSessionLive(createFailingStore(store, { at: 1 }), session)).rejects.toThrow();
  });
});
