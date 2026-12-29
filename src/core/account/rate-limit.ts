/**
 * Request limits of the account API. Counters for fixed time windows, shared by all server instances: one atomic
 * increment per request and window.
 *
 * Errors of the store propagate, so a request that cannot be counted is not carried out.
 */
import type { AccountStore } from "../store/types";
import { type AccountKeys, keyedHash } from "./crypto";
import { rateCounterKey } from "./keys";

const TEN_MINUTES = 600;
const DAY = 86_400;

/** Requests per window. A request has to fit into every window of its bucket. */
export const ACCOUNT_LIMITS = {
  /** Per account. */
  read: [{ counter: "read", max: 300, seconds: TEN_MINUTES }],
  write: [{ counter: "write", max: 240, seconds: TEN_MINUTES }],
  /** Requests that make us ask GitHub, with the person's own token. */
  github: [{ counter: "github", max: 120, seconds: TEN_MINUTES }],
  /** Reviews posted to GitHub in the person's name. */
  post: [
    { counter: "post", max: 10, seconds: TEN_MINUTES },
    { counter: "post-day", max: 30, seconds: DAY },
  ],
  /** Per address, because nobody is signed in yet: leaving for GitHub, and coming back. */
  "sign-in": [{ counter: "sign-in", max: 20, seconds: TEN_MINUTES }],
  "sign-in-return": [{ counter: "sign-in-return", max: 20, seconds: TEN_MINUTES }],
} as const satisfies Record<string, readonly { counter: string; max: number; seconds: number }[]>;

export type AccountLimitBucket = keyof typeof ACCOUNT_LIMITS;

export type LimitResult = { allowed: true } | { allowed: false; /** At least 1. */ retryAfterSeconds: number };

/**
 * Counts one request and says whether it may go on. `subject` is an account id or `addressSubject(...)`.
 * A refused request counts too.
 */
export async function countRequest(
  store: AccountStore,
  bucket: AccountLimitBucket,
  subject: string,
  now: Date,
): Promise<LimitResult> {
  const at = Math.floor(now.getTime() / 1000);
  for (const { counter, max, seconds } of ACCOUNT_LIMITS[bucket]) {
    const window = Math.floor(at / seconds);
    // Twice the window, so a counter outlives its window also when the clocks of two instances differ.
    const count = await store.incr(rateCounterKey(counter, subject, window), { ttlSeconds: 2 * seconds });
    if (count > max) return { allowed: false, retryAfterSeconds: (window + 1) * seconds - at };
  }
  return { allowed: true };
}

/** An address as the subject of a counter: a keyed hash, so the store has no addresses. */
export function addressSubject(keys: AccountKeys, address: string): string {
  return keyedHash(keys.ipHash, address);
}
