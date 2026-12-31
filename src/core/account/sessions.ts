/**
 * Sign-ins. The cookie holds a random id and its MAC; the store holds the record under a hash of the id, so a copy of the
 * store has no usable cookie. A session is valid while its record is there, its time is not over and its epoch is the one
 * of the account. A new epoch ends all sessions of an account with one write.
 *
 * Errors of the store propagate: an unreachable store must never read as "signed out", and never as "signed in".
 */
import type { AccountStore } from "../store/types";
import { commitWrite } from "./commit";
import { type AccountKeys, keyedHash, openSealed, randomId, sameText, seal, sha256Hex } from "./crypto";
import {
  ACCOUNT_TTL_SECONDS,
  accountEpochKey,
  accountSessionsKey,
  INITIAL_EPOCH,
  replacedSessionKey,
  SESSION_HASH_PATTERN,
  sessionKey,
  sessionTokenKey,
} from "./keys";
import { MAX_SESSIONS } from "./limits";
import {
  parseRecord,
  type SessionListEntry,
  SessionListEntrySchema,
  type SessionRecord,
  SessionRecordSchema,
  type UserTokens,
  UserTokensSchema,
} from "./types";

/** A session that was valid a moment ago. `hash` names it in the store and is of no use as a cookie. */
export interface LiveSession {
  hash: string;
  accountId: string;
  login: string;
  /** ISO 8601. Fixed at the sign-in, however much the session is used. */
  expiresAt: string;
  epoch: string;
}

export interface NewSession {
  /** GitHub's numeric user id as text. */
  accountId: string;
  login: string;
  tokens: UserTokens;
  now: Date;
}

/** 32 random bytes and an HMAC-SHA256, both base64url. */
const COOKIE_PATTERN = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;

/**
 * Starts a session with a new id. `cookieValue` is the only copy of that id: it belongs in the cookie and nowhere else.
 *
 * Null when everything of the account was signed out or deleted at the same moment: nothing is stored then, and the caller
 * still has to end `tokens` at GitHub. The same is true when this throws.
 */
export async function createSession(
  store: AccountStore,
  keys: AccountKeys,
  { accountId, login, tokens, now }: NewSession,
): Promise<{ cookieValue: string; session: LiveSession } | null> {
  const epoch = await currentEpoch(store, accountId);
  const id = randomId(32);
  const expiresAt = new Date(now.getTime() + ACCOUNT_TTL_SECONDS.session * 1000).toISOString();
  const session: LiveSession = { hash: sha256Hex(id), accountId, login, expiresAt, epoch };
  const record: SessionRecord = { v: 1, accountId, login, createdAt: now.toISOString(), expiresAt, epoch };
  const listed: SessionListEntry = { at: record.createdAt };
  const ttlSeconds = ACCOUNT_TTL_SECONDS.session;

  let stays: boolean;
  try {
    stays = await commitWrite({
      write: async () => {
        // Into the list first: whoever deletes the account's sessions finds them there.
        await store.hashSet(accountSessionsKey(accountId), session.hash, listed, {
          ttlSeconds: ACCOUNT_TTL_SECONDS.sessions,
        });
        await store.set(sessionTokenKey(session.hash), sealTokens(keys, session, tokens), { ttlSeconds });
        await store.set(sessionKey(session.hash), record, { ttlSeconds });
      },
      // Somebody who ends all sessions right now can have found this one half-written, and then its entry is gone.
      stillAllowed: async () =>
        (await isSessionLive(store, session)) &&
        (await store.hashGet(accountSessionsKey(accountId), session.hash)) !== null,
      undo: () => endSession(store, session),
    });
    if (stays) await endOldestSessions(store, accountId, session.hash);
  } catch (error) {
    // Nobody has the cookie yet, so what was written is of no use to anybody.
    await endSession(store, session).catch(() => undefined);
    throw error;
  }
  return stays ? { cookieValue: `${id}.${keyedHash(keys.cookieMac, id)}`, session } : null;
}

/** The valid session of a cookie, else null. A cookie that was not made here costs no request to the store. */
export async function resolveSession(
  store: AccountStore,
  keys: AccountKeys,
  cookieValue: string | null,
  now: Date,
): Promise<LiveSession | null> {
  const [, id, mac] = COOKIE_PATTERN.exec(cookieValue ?? "") ?? [];
  if (id === undefined || !sameText(mac, keyedHash(keys.cookieMac, id))) return null;
  const hash = sha256Hex(id);
  const record = parseRecord(SessionRecordSchema, await store.get(sessionKey(hash)));
  if (record === null || Date.parse(record.expiresAt) <= now.getTime()) return null;
  if (!(await isEpochCurrent(store, record))) return null;
  const { accountId, login, expiresAt, epoch } = record;
  return { hash, accountId, login, expiresAt, epoch };
}

/** Reads record and epoch again: for `commitWrite`, after something was written in the name of this session. */
export async function isSessionLive(store: AccountStore, session: LiveSession): Promise<boolean> {
  const record = parseRecord(SessionRecordSchema, await store.get(sessionKey(session.hash)));
  return record?.accountId === session.accountId && record.epoch === session.epoch && isEpochCurrent(store, session);
}

/** Somebody can sign in again more than once while one review runs, but not for ever. */
const MAX_REPLACED = 10;

/**
 * Whether the person is still signed in where this session began: with it, or with one that took its place because they
 * signed in again there. For what takes minutes, like a review.
 */
export async function isSignInAlive(store: AccountStore, session: LiveSession): Promise<boolean> {
  let current = session;
  for (let replaced = 0; replaced <= MAX_REPLACED; replaced += 1) {
    if (await isSessionLive(store, current)) return true;
    const hash = await store.get(replacedSessionKey(current.hash));
    if (typeof hash !== "string" || !SESSION_HASH_PATTERN.test(hash)) return false;
    // The epoch stays: with another one, everything was signed out in between.
    current = { ...current, hash };
  }
  return false;
}

/**
 * Whether nobody signed out everywhere or deleted the account's data since this session began. For writes that must
 * outlive a normal sign-out of the session that made them: settings and the preview.
 */
export async function isEpochCurrent(
  store: AccountStore,
  { accountId, epoch }: Pick<LiveSession, "accountId" | "epoch">,
): Promise<boolean> {
  return epoch === (await currentEpoch(store, accountId));
}

/** Ends one session here. Its token at GitHub lives on: see `holdGitHubAccess`. */
export async function endSession(
  store: AccountStore,
  { hash, accountId }: Pick<LiveSession, "hash" | "accountId">,
): Promise<void> {
  // The record first: a refresh that is under way looks at it, and then takes its new token back.
  await store.del(sessionKey(hash));
  await store.del(sessionTokenKey(hash));
  await store.hashDelete(accountSessionsKey(accountId), [hash]);
}

/** Ends a session whose place `successor` takes. For the same account, what still runs in its name may go on. */
export async function replaceSession(store: AccountStore, session: LiveSession, successor: LiveSession): Promise<void> {
  if (successor.accountId === session.accountId) {
    // Before the record goes, so nobody finds it gone without a word about why.
    const ttlSeconds = ACCOUNT_TTL_SECONDS.replacedSession;
    await store.set(replacedSessionKey(session.hash), successor.hash, { ttlSeconds });
  }
  await endSession(store, session);
}

/** Ends every session of the account, those of other browsers too, and removes their tokens. */
export async function endAllSessions(store: AccountStore, accountId: string): Promise<void> {
  // The epoch first: from here on no session is valid, and what is written meanwhile is taken back by its writer.
  await store.set(accountEpochKey(accountId), randomId(), { ttlSeconds: ACCOUNT_TTL_SECONDS.epoch });
  const listed = [...(await store.hashGetAll(accountSessionsKey(accountId))).keys()];
  const removeRecords = () =>
    Promise.all(
      listed
        .filter((hash) => SESSION_HASH_PATTERN.test(hash))
        .flatMap((hash) => [store.del(sessionKey(hash)), store.del(sessionTokenKey(hash))]),
    );
  // The entries go after what is found through them, so this can be repeated when it fails half-way. Only those that were
  // read: somebody who signs in again right now has to stay in the list.
  await removeRecords();
  await store.hashDelete(accountSessionsKey(accountId), listed);
  // Once more for a sign-in that was half-written then. Whoever writes later sees that its entry is gone.
  await removeRecords();
}

/** Bound to the session and the account, so tokens copied to another session do not open there. */
const tokenContext = ({ hash, accountId }: Pick<LiveSession, "hash" | "accountId">): string =>
  `token:${hash}:${accountId}`;

/** What `sessionTokenKey` holds. */
export function sealTokens(keys: AccountKeys, session: Pick<LiveSession, "hash" | "accountId">, tokens: UserTokens): string {
  return seal(keys.tokenSeal, JSON.stringify(tokens), tokenContext(session));
}

/** The tokens stored for the session; null when there are none, or none that can be read. */
export async function readTokens(
  store: AccountStore,
  keys: AccountKeys,
  session: Pick<LiveSession, "hash" | "accountId">,
): Promise<UserTokens | null> {
  const text = openSealed(keys.tokenSeal, await store.get(sessionTokenKey(session.hash)), tokenContext(session));
  return text === null ? null : parseRecord(UserTokensSchema, JSON.parse(text));
}

async function currentEpoch(store: AccountStore, accountId: string): Promise<string> {
  const epoch = await store.get(accountEpochKey(accountId));
  if (epoch === null) return INITIAL_EPOCH;
  // Something unusable there must end the sessions, not bring back those from before the first epoch.
  return typeof epoch === "string" && epoch !== "" ? epoch : randomId();
}

/** Keeps the newest `MAX_SESSIONS`, `keep` among them. An entry without a usable date counts as the oldest. */
async function endOldestSessions(store: AccountStore, accountId: string, keep: string): Promise<void> {
  const listed = await store.hashGetAll(accountSessionsKey(accountId));
  const startedAt = (value: unknown): number => Date.parse(parseRecord(SessionListEntrySchema, value)?.at ?? "") || 0;
  const newestFirst = [...listed]
    .filter(([hash]) => hash !== keep)
    .sort(([, a], [, b]) => startedAt(b) - startedAt(a))
    .map(([hash]) => hash);
  for (const hash of newestFirst.slice(MAX_SESSIONS - 1)) {
    if (SESSION_HASH_PATTERN.test(hash)) await endSession(store, { hash, accountId });
    else await store.hashDelete(accountSessionsKey(accountId), [hash]);
  }
}
