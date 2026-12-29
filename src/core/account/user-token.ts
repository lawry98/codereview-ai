/**
 * The GitHub token of a signed-in person: kept sealed with the session, refreshed when it runs out, and used through
 * `withUserClient`.
 *
 * A refresh makes the old pair worthless at once, so only one request at a time may do it, across all server instances:
 * the others wait for its result. The token itself is never logged and never part of an error or a result that a route
 * would send on.
 */
import { accountsCredentials, type AccountsCredentials, type CoreConfig } from "../config";
import { createGitHubClient, type GitHubClient } from "../github/client";
import type { AccountStore } from "../store/types";
import { commitWrite } from "./commit";
import { type AccountKeys, randomId } from "./crypto";
import { ACCOUNT_TTL_SECONDS, refreshLockKey, sessionTokenKey } from "./keys";
import { refreshTokens, revokeGrant, revokeToken, uncachedFetch } from "./oauth";
import { isSessionLive, type LiveSession, readTokens, sealTokens } from "./sessions";
import type { UserTokens } from "./types";

/** An `AccountContext` of the web app fits. */
export interface UserTokenDeps {
  config: Pick<CoreConfig, "accounts" | "publicBaseUrl" | "store" | "production">;
  store: AccountStore;
  keys: AccountKeys;
  now: Date;
}

/**
 * - `reauth`: GitHub wants a new sign-in. The session here goes on: history and notes need no token.
 * - `unavailable`: GitHub or the store did not answer in time. Trying again may help.
 */
export type UserTokenFailure = { ok: false; reason: "reauth" | "unavailable" };

/** An access token that ends sooner is refreshed before it is used. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const WAIT_STEP_MS = 250;
const MAX_WAIT_MS = 5_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const isPast = (time: string | null, now: Date, marginMs = 0): boolean =>
  time !== null && Date.parse(time) - marginMs <= now.getTime();

/**
 * An access token that works. `rejected` is one that GitHub has just refused: it is refreshed whatever its date says,
 * unless another request has replaced it already. Errors of the store propagate.
 */
export async function getUserToken(
  deps: UserTokenDeps,
  session: LiveSession,
  { rejected }: { rejected?: string } = {},
): Promise<{ ok: true; token: string } | UserTokenFailure> {
  const { store, keys, now } = deps;
  const isUsable = ({ accessToken, accessExpiresAt, refreshToken }: UserTokens): boolean =>
    accessToken !== rejected && !isPast(accessExpiresAt, now, refreshToken === null ? 0 : REFRESH_MARGIN_MS);

  const tokens = await readTokens(store, keys, session);
  if (tokens === null) return { ok: false, reason: "reauth" };
  if (isUsable(tokens)) return { ok: true, token: tokens.accessToken };

  const release = await takeRefreshLock(store, session);
  if (release === null) return waitForRefresh(deps, session, isUsable);
  try {
    // Read again: the refresh may have been done between the first look and the lock.
    const current = await readTokens(store, keys, session);
    if (current === null) return { ok: false, reason: "reauth" };
    if (isUsable(current)) return { ok: true, token: current.accessToken };
    return await refresh(deps, session, current, rejected);
  } finally {
    await release();
  }
}

/** The caller holds the lock. */
async function refresh(
  deps: UserTokenDeps,
  session: LiveSession,
  old: UserTokens,
  rejected: string | undefined,
): Promise<{ ok: true; token: string } | UserTokenFailure> {
  const { store, keys, now } = deps;
  const credentials = accountsCredentials(deps.config);
  if (credentials === null) return { ok: false, reason: "unavailable" };

  const result =
    old.refreshToken === null || isPast(old.refreshExpiresAt, now)
      ? ({ ok: false, code: "rejected" } as const)
      : await refreshTokens(credentials, old.refreshToken, now);

  if (!result.ok) {
    if (result.code === "rejected") {
      const stored = await readTokens(store, keys, session);
      // Another pair can be there when this refresh took longer than the lock. That one is not ours to remove.
      if (stored !== null && stored.refreshToken === old.refreshToken && stored.accessToken === old.accessToken) {
        await store.del(sessionTokenKey(session.hash));
      }
      return { ok: false, reason: "reauth" };
    }
    if (result.code === "misconfigured") {
      console.error("GitHub refused GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET, so no sign-in can be refreshed.");
    }
    // GitHub did not answer, but the old token is good for a few more minutes.
    const stillGood = old.accessToken !== rejected && !isPast(old.accessExpiresAt, now);
    return stillGood ? { ok: true, token: old.accessToken } : { ok: false, reason: "unavailable" };
  }

  const fresh = result.value;
  const key = sessionTokenKey(session.hash);
  const stays = await commitWrite({
    write: () => store.set(key, sealTokens(keys, session, fresh), { ttlSeconds: secondsLeft(session, now) }),
    stillAllowed: () => isSessionLive(store, session),
    undo: async () => {
      // Signed out meanwhile. Nobody else knows this token, so nobody else can end it.
      await Promise.all([store.del(key), revokeToken(credentials, fresh.accessToken)]);
    },
  });
  return stays ? { ok: true, token: fresh.accessToken } : { ok: false, reason: "reauth" };
}

/** The token ends with its session. */
function secondsLeft(session: LiveSession, now: Date): number {
  return Math.max(1, Math.ceil((Date.parse(session.expiresAt) - now.getTime()) / 1000));
}

/** Null when another request has the lock, else what gives it back. */
async function takeRefreshLock(store: AccountStore, session: LiveSession): Promise<(() => Promise<void>) | null> {
  const key = refreshLockKey(session.hash);
  const nonce = randomId();
  const created = await store.setIfAbsent(key, nonce, { ttlSeconds: ACCOUNT_TTL_SECONDS.refreshLock });
  // A broken connection makes the store's client repeat itself, and then the lock is there because of us.
  if (!created && (await store.get(key)) !== nonce) return null;
  return async () => {
    // Its time may have run out, and then it can belong to somebody else.
    if ((await store.get(key).catch(() => null)) === nonce) await store.del(key).catch(() => undefined);
  };
}

async function waitForRefresh(
  { store, keys }: UserTokenDeps,
  session: LiveSession,
  isUsable: (tokens: UserTokens) => boolean,
): Promise<{ ok: true; token: string } | UserTokenFailure> {
  for (let waited = 0; waited < MAX_WAIT_MS; waited += WAIT_STEP_MS) {
    await sleep(WAIT_STEP_MS);
    const tokens = await readTokens(store, keys, session);
    if (tokens === null) return { ok: false, reason: "reauth" };
    if (isUsable(tokens)) return { ok: true, token: tokens.accessToken };
  }
  return { ok: false, reason: "unavailable" };
}

/**
 * Runs `run` with a GitHub client that acts as the signed-in person. `token` is there to redact it from texts, nothing
 * else. When GitHub refuses the token (401), it is refreshed and `run` starts again from the beginning, once, but only if
 * `run` had not sent anything but reads: a change must never be made twice.
 *
 * What `run` throws propagates, except for that 401.
 */
export async function withUserClient<T>(
  deps: UserTokenDeps,
  session: LiveSession,
  run: (client: GitHubClient, token: string) => Promise<T>,
): Promise<{ ok: true; value: T } | UserTokenFailure> {
  let rejected: string | undefined;
  for (;;) {
    const access = await getUserToken(deps, session, { rejected });
    if (!access.ok) return access;

    let changed = false;
    const watchedFetch: typeof fetch = (input, init) => {
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (!["GET", "HEAD"].includes(method.toUpperCase())) changed = true;
      return uncachedFetch(input, init);
    };
    try {
      return { ok: true, value: await run(createGitHubClient({ token: access.token, fetch: watchedFetch }), access.token) };
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      if (changed || rejected !== undefined) return { ok: false, reason: "reauth" };
      rejected = access.token;
    }
  }
}

/** A 401 as Octokit or as `toSourceError` reports it. */
function isUnauthorized(error: unknown): boolean {
  return error instanceof Error && (error as { status?: unknown }).status === 401;
}

/** Whether the session still has a way to GitHub. Asks only the store, so GitHub may know better. */
export async function isGitHubConnected(
  { store, keys, now }: Pick<UserTokenDeps, "store" | "keys" | "now">,
  session: LiveSession,
): Promise<boolean> {
  const tokens = await readTokens(store, keys, session);
  if (tokens === null) return false;
  return !isPast(tokens.accessExpiresAt, now) || (tokens.refreshToken !== null && !isPast(tokens.refreshExpiresAt, now));
}

/** The access to GitHub of a session that is about to end, held in memory. Both answer true when GitHub confirmed. */
export interface HeldGitHubAccess {
  /** Ends this session's token. */
  revokeToken: () => Promise<boolean>;
  /** Ends the person's authorisation of the App, with the tokens of all browsers. */
  revokeGrant: () => Promise<boolean>;
}

/**
 * Call it before the session is ended, because the tokens are gone afterwards. End the session next, and only then call
 * one of the two: a slow GitHub must not keep a session alive. They never throw.
 *
 * GitHub wants a working token for this. One that has run out is refreshed first, and the new one is not stored.
 */
export async function holdGitHubAccess(deps: UserTokenDeps, session: LiveSession): Promise<HeldGitHubAccess> {
  const credentials = accountsCredentials(deps.config);
  // Ending the session matters more than ending the token, so a failure here must not stop it.
  const tokens = await readTokens(deps.store, deps.keys, session).catch(() => null);
  const revoke = async (
    how: (credentials: AccountsCredentials, accessToken: string) => Promise<boolean>,
  ): Promise<boolean> => {
    if (credentials === null || tokens === null) return false;
    if (!isPast(tokens.accessExpiresAt, deps.now)) return how(credentials, tokens.accessToken);
    if (tokens.refreshToken === null) return false;
    const fresh = await refreshTokens(credentials, tokens.refreshToken, deps.now);
    return fresh.ok && how(credentials, fresh.value.accessToken);
  };
  return { revokeToken: () => revoke(revokeToken), revokeGrant: () => revoke(revokeGrant) };
}
