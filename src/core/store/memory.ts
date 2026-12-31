/**
 * In-memory `AccountStore`: the zero-secret fallback used when Upstash is not configured (local dev, tests, CI,
 * the demo without credentials).
 *
 * State lives in this process only, so on serverless platforms each warm instance keeps its own data and loses it
 * on a cold start. Values are stored as JSON text, so callers get the same copy-on-read semantics as the Upstash
 * adapter (no shared references; `Date`s come back as ISO strings).
 *
 * Every operation reads and writes without waiting in between, so no other call can interleave with it: all are atomic.
 */
import { assertValidTtl, toJson } from "./encoding";
import type { AccountStore } from "./types";

export interface MemoryStoreOptions {
  /** Clock in epoch milliseconds; tests pass a fake one. Defaults to `Date.now`. */
  now?: () => number;
}

interface Entry {
  /** JSON text of the value (an integer literal for counters), or of every field of a hash. */
  data: string | Map<string, string>;
  /** Epoch ms after which the entry is gone; `null` = no expiry. */
  expiresAt: number | null;
}

/** Expired entries are dropped lazily on read; this sweep (run at most this often, on writes) bounds memory. */
const SWEEP_INTERVAL_MS = 60_000;

export function createMemoryStore(options: MemoryStoreOptions = {}): AccountStore {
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

  /** The JSON text under `key`; the same failure as Redis `WRONGTYPE` when it holds a hash. */
  const readJson = (key: string): string | undefined => {
    const data = read(key)?.data;
    if (data instanceof Map) throw new TypeError(`"${key}" holds a hash, not a value.`);
    return data;
  };

  const readHash = (key: string): Map<string, string> | undefined => {
    const data = read(key)?.data;
    if (typeof data === "string") throw new TypeError(`"${key}" holds a value, not a hash.`);
    return data;
  };

  const sweep = (): void => {
    const at = now();
    if (at - lastSweep < SWEEP_INTERVAL_MS) return;
    lastSweep = at;
    for (const [key, entry] of entries) {
      if (isExpired(entry, at)) entries.delete(key);
    }
  };

  const write = (key: string, data: Entry["data"], ttlSeconds: number | undefined): void => {
    entries.set(key, { data, expiresAt: ttlSeconds === undefined ? null : now() + ttlSeconds * 1000 });
    sweep();
  };

  return {
    kind: "memory",

    async get<T = unknown>(key: string): Promise<T | null> {
      const json = readJson(key);
      return json === undefined ? null : (JSON.parse(json) as T);
    },

    async set(key, value, opts) {
      const json = toJson(value);
      assertValidTtl(opts?.ttlSeconds);
      // Like Redis SET: replaces the value and any previous TTL.
      write(key, json, opts?.ttlSeconds);
    },

    async incr(key, opts) {
      assertValidTtl(opts?.ttlSeconds);
      const json = readJson(key);
      if (json === undefined) {
        write(key, "1", opts?.ttlSeconds);
        return 1;
      }
      const current: unknown = JSON.parse(json);
      if (typeof current !== "number" || !Number.isSafeInteger(current)) {
        // Same failure Redis reports for INCR on a non-integer value.
        throw new TypeError(`Cannot increment "${key}": the stored value is not an integer.`);
      }
      const next = current + 1;
      // Keeps the existing expiry: the TTL is only set by the increment that creates the key.
      entries.set(key, { data: String(next), expiresAt: entries.get(key)?.expiresAt ?? null });
      return next;
    },

    async del(key) {
      entries.delete(key);
    },

    async setIfAbsent(key, value, { ttlSeconds }) {
      const json = toJson(value);
      assertValidTtl(ttlSeconds);
      if (read(key) !== undefined) return false;
      write(key, json, ttlSeconds);
      return true;
    },

    async take<T = unknown>(key: string): Promise<T | null> {
      const json = readJson(key);
      if (json === undefined) return null;
      entries.delete(key);
      return JSON.parse(json) as T;
    },

    async hashGet<T = unknown>(key: string, field: string): Promise<T | null> {
      const json = readHash(key)?.get(field);
      return json === undefined ? null : (JSON.parse(json) as T);
    },

    async hashGetAll<T = unknown>(key: string): Promise<Map<string, T>> {
      return new Map([...(readHash(key) ?? [])].map(([field, json]) => [field, JSON.parse(json) as T]));
    },

    async hashSet(key, field, value, { ttlSeconds }) {
      const json = toJson(value);
      assertValidTtl(ttlSeconds);
      write(key, (readHash(key) ?? new Map<string, string>()).set(field, json), ttlSeconds);
    },

    async hashDelete(key, fields) {
      if (fields.length === 0) return 0;
      const hash = readHash(key);
      if (hash === undefined) return 0;
      const removed = fields.filter((field) => hash.delete(field)).length;
      if (hash.size === 0) entries.delete(key);
      return removed;
    },
  };
}
