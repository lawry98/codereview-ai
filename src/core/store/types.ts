/**
 * Shared key-value store contract (types only). Adapters: Upstash Redis (when both `UPSTASH_REDIS_REST_*`
 * env vars are set) and an in-memory fallback. Used by demo credits and share links (P2), the GitHub App and accounts.
 *
 * Values are JSON-serialisable. Keys are namespaced: `credits:*`, `run:<id>`, `ghapp:*`, `rl:*`, and for accounts
 * `sess:*` and `acct:*` (`account/keys.ts`).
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

/**
 * What accounts need on top. Every operation is one atomic command, so requests on different server instances cannot get
 * between its parts; there are no transactions over several of them.
 *
 * A key holds either a value or a hash. Reading or changing one as the other fails (Redis answers `WRONGTYPE`), but `set`
 * and `del` work on both, and for `setIfAbsent` either counts as present.
 */
export interface AccountStore extends KeyValueStore {
  /** Stores a value only when the key is missing or expired. True when this call created it. */
  setIfAbsent(key: string, value: unknown, opts: { ttlSeconds: number }): Promise<boolean>;
  /** Reads and removes a value in one step, so only one of several callers gets it. */
  take<T = unknown>(key: string): Promise<T | null>;
  hashGet<T = unknown>(key: string, field: string): Promise<T | null>;
  /** Every field, in no particular order. An empty map when the key is missing or expired. */
  hashGetAll<T = unknown>(key: string): Promise<Map<string, T>>;
  /** Sets one field and starts the lifetime of the whole hash again. */
  hashSet(key: string, field: string, value: unknown, opts: { ttlSeconds: number }): Promise<void>;
  /** Removes fields and says how many there were. The key is gone with its last field. */
  hashDelete(key: string, fields: readonly string[]): Promise<number>;
}
