/**
 * In-memory `KeyValueStore`: the zero-secret fallback used when Upstash is not configured (local dev, tests, CI,
 * the demo without credentials).
 *
 * State lives in this process only, so on serverless platforms each warm instance keeps its own data and loses it
 * on a cold start. Values are stored as JSON text, so callers get the same copy-on-read semantics as the Upstash
 * adapter (no shared references; `Date`s come back as ISO strings).
 */
import type { KeyValueStore } from "./types";

export interface MemoryStoreOptions {
  /** Clock in epoch milliseconds; tests pass a fake one. Defaults to `Date.now`. */
  now?: () => number;
}

interface Entry {
  /** JSON text of the value (an integer literal for counters). */
  json: string;
  /** Epoch ms after which the entry is gone; `null` = no expiry. */
  expiresAt: number | null;
}

/** Expired entries are dropped lazily on read; this sweep (run at most this often, on writes) bounds memory. */
const SWEEP_INTERVAL_MS = 60_000;

export function createMemoryStore(options: MemoryStoreOptions = {}): KeyValueStore {
  const now = options.now ?? Date.now;
  const entries = new Map<string, Entry>();
  let lastSweep = now();

  const isExpired = (entry: Entry, at: number): boolean => entry.expiresAt !== null && entry.expiresAt <= at;

  /** Returns the live entry for `key`, deleting it first if it has expired. */
  const read = (key: string): Entry | undefined => {
    const entry = entries.get(key);
    if (entry && isExpired(entry, now())) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };

  const sweep = (): void => {
    const at = now();
    if (at - lastSweep < SWEEP_INTERVAL_MS) return;
    lastSweep = at;
    for (const [key, entry] of entries) {
      if (isExpired(entry, at)) entries.delete(key);
    }
  };

  const expiryFor = (ttlSeconds: number | undefined): number | null => {
    assertValidTtl(ttlSeconds);
    return ttlSeconds === undefined ? null : now() + ttlSeconds * 1000;
  };

  return {
    kind: "memory",

    async get<T = unknown>(key: string): Promise<T | null> {
      const entry = read(key);
      return entry ? (JSON.parse(entry.json) as T) : null;
    },

    async set(key, value, opts) {
      const json = JSON.stringify(value);
      if (json === undefined) {
        throw new TypeError("KeyValueStore values must be JSON-serialisable.");
      }
      // Like Redis SET: replaces the value and any previous TTL.
      entries.set(key, { json, expiresAt: expiryFor(opts?.ttlSeconds) });
      sweep();
    },

    // The body is synchronous, so read-modify-write cannot interleave with another call: `incr` is atomic.
    async incr(key, opts) {
      const entry = read(key);
      if (!entry) {
        entries.set(key, { json: "1", expiresAt: expiryFor(opts?.ttlSeconds) });
        sweep();
        return 1;
      }
      const current: unknown = JSON.parse(entry.json);
      if (typeof current !== "number" || !Number.isSafeInteger(current)) {
        // Same failure Redis reports for INCR on a non-integer value.
        throw new TypeError(`Cannot increment "${key}": the stored value is not an integer.`);
      }
      const next = current + 1;
      // Keeps the existing expiry: the TTL is only set by the increment that creates the key.
      entry.json = String(next);
      return next;
    },

    async del(key) {
      entries.delete(key);
    },
  };
}

/** TTLs follow Redis `EX` rules (a positive whole number of seconds), so both adapters accept the same values. */
function assertValidTtl(ttlSeconds: number | undefined): void {
  if (ttlSeconds !== undefined && !(Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0)) {
    throw new RangeError("ttlSeconds must be a positive integer.");
  }
}
