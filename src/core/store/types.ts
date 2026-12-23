/**
 * Shared key-value store contract (types only). Adapters: Upstash Redis (when both `UPSTASH_REDIS_REST_*`
 * env vars are set) and an in-memory fallback. Used by rate limiting (P0), demo credits and share links (P2).
 *
 * Values are JSON-serialisable. Keys are namespaced: `rl:<YYYY-MM-DD>:<clientId>`, `credits:*`, `run:<id>`.
 */

export type StoreKind = "upstash" | "memory";

export interface KeyValueStore {
  readonly kind: StoreKind;
  /** Returns the stored value, or `null` when the key is missing or expired. */
  get<T = unknown>(key: string): Promise<T | null>;
  /** Stores a JSON value, replacing any previous value; `ttlSeconds` sets an expiry. */
  set(key: string, value: unknown, opts?: { ttlSeconds?: number }): Promise<void>;
  /** Atomically increments an integer counter and returns the new value; the TTL is set on the first increment. */
  incr(key: string, opts?: { ttlSeconds?: number }): Promise<number>;
  del(key: string): Promise<void>;
}
