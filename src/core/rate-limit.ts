/**
 * Per-client daily rate limit on a shared `KeyValueStore` (Upstash in production, memory as fallback).
 *
 * Semantics match the original per-process limiter: `checkRateLimit` only reads (it never consumes), and the
 * caller runs `recordUsage` after a successful review, so failed requests do not count. Counters live under
 * `rl:<YYYY-MM-DD UTC>:<clientId>` with a 2-day TTL, so a new UTC day starts from zero and old keys expire on
 * their own. Check-then-record can overshoot by a request or two under concurrency; that is accepted
 * (DECISIONS P0-plan-06).
 */
import type { KeyValueStore } from "./store/types";

/** Counters outlive their UTC day by a full day, so clock skew between instances never resets one early. */
export const RATE_LIMIT_TTL_SECONDS = 2 * 24 * 60 * 60;

/** Client ids come from request headers (untrusted); long values are cut so keys stay small. */
export const MAX_CLIENT_ID_LENGTH = 256;

export interface RateLimitResult {
  allowed: boolean;
  /** Requests left today after the one being checked (0 when blocked), as the original limiter reported. */
  remaining: number;
  limit: number;
}

export interface CheckRateLimitOptions {
  /** Reviews allowed per client per UTC day (`getConfig().rateLimitPerDay`). */
  limit: number;
  /** Current time; tests pass a fixed one. Defaults to now. */
  now?: Date;
}

/** Store key for `clientId`'s counter on the UTC day of `now`. */
export function rateLimitKey(clientId: string, now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return `rl:${day}:${clientId.slice(0, MAX_CLIENT_ID_LENGTH)}`;
}

/** Reads today's count for `clientId` and says whether one more review is allowed. Does not consume. */
export async function checkRateLimit(
  store: KeyValueStore,
  clientId: string,
  { limit, now }: CheckRateLimitOptions,
): Promise<RateLimitResult> {
  const count = toCount(await store.get<unknown>(rateLimitKey(clientId, now)));
  if (count >= limit) {
    return { allowed: false, remaining: 0, limit };
  }
  return { allowed: true, remaining: Math.max(0, limit - count - 1), limit };
}

/** Counts one successful review for `clientId` today and returns today's new total. */
export async function recordUsage(
  store: KeyValueStore,
  clientId: string,
  { now }: { now?: Date } = {},
): Promise<number> {
  return store.incr(rateLimitKey(clientId, now), { ttlSeconds: RATE_LIMIT_TTL_SECONDS });
}

/**
 * Client identifier (the IP address) from request headers, for deployments behind proxies.
 * Precedence: first `x-forwarded-for` entry, then `x-real-ip`, then `cf-connecting-ip` (Cloudflare),
 * else `'unknown-ip'`. Ported unchanged from the original `src/lib/rate-limit.ts`.
 */
export function getClientIdentifier(headers: Headers): string {
  const forwardedFor = headers.get("x-forwarded-for");
  const realIp = headers.get("x-real-ip");
  const cfConnectingIp = headers.get("cf-connecting-ip");

  if (forwardedFor) {
    // x-forwarded-for can be a comma-separated list, take the first one
    return forwardedFor.split(",")[0].trim();
  }

  if (realIp) {
    return realIp;
  }

  if (cfConnectingIp) {
    return cfConnectingIp;
  }

  return "unknown-ip";
}

/** A missing key counts as 0; anything that is not a non-negative integer is treated as 0 too. */
function toCount(value: unknown): number {
  const count = typeof value === "string" ? Number(value) : value;
  return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 0;
}
