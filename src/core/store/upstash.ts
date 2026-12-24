/**
 * Upstash Redis `KeyValueStore` (REST over HTTPS, works on serverless): shared state across instances for rate
 * limits (P0), demo credits and share links (P2). Selected when both `UPSTASH_REDIS_REST_URL` and
 * `UPSTASH_REDIS_REST_TOKEN` are set.
 *
 * The adapter JSON-encodes values itself and turns off the SDK's automatic deserialisation, so every value
 * round-trips exactly as with the memory store (with automatic deserialisation the SDK would return the string
 * `"123"` as the number `123`). The SDK client is built lazily on first use; tests inject a fake `client`.
 * The token is only handed to the SDK and never logged or put in error messages.
 */
import { Redis } from "@upstash/redis";

import type { KeyValueStore } from "./types";

/** The part of the `@upstash/redis` client the adapter uses. The real `Redis` client satisfies it. */
export interface UpstashClientLike {
  get<TData>(key: string): Promise<TData | null>;
  set(key: string, value: string, opts?: { ex: number }): Promise<unknown>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  del(key: string): Promise<number>;
}

export interface UpstashStoreOptions {
  /** REST URL (`UPSTASH_REDIS_REST_URL`). Required unless `client` is given. */
  url?: string;
  /** REST token (`UPSTASH_REDIS_REST_TOKEN`). Required unless `client` is given. */
  token?: string;
  /** Injected client (tests). When omitted, a real `Redis` client is constructed on first use. */
  client?: UpstashClientLike;
}

export function createUpstashStore(options: UpstashStoreOptions): KeyValueStore {
  const { url, token } = options;
  if (!options.client && (!url || !token)) {
    throw new TypeError("createUpstashStore needs a url and token (or a client).");
  }

  let client: UpstashClientLike | undefined = options.client;
  const getClient = (): UpstashClientLike => {
    client ??= new Redis({ url, token, automaticDeserialization: false, enableTelemetry: false });
    return client;
  };

  return {
    kind: "upstash",

    async get<T = unknown>(key: string): Promise<T | null> {
      const raw = await getClient().get<unknown>(key);
      if (raw === null || raw === undefined) return null;
      if (typeof raw !== "string") return raw as T;
      try {
        return JSON.parse(raw) as T;
      } catch {
        // A value written by something other than this adapter: hand back the raw text.
        return raw as T;
      }
    },

    async set(key, value, opts) {
      const json = JSON.stringify(value);
      if (json === undefined) {
        throw new TypeError("KeyValueStore values must be JSON-serialisable.");
      }
      const ttlSeconds = opts?.ttlSeconds;
      assertValidTtl(ttlSeconds);
      // Like the memory store, a plain SET replaces any previous TTL.
      await (ttlSeconds === undefined ? getClient().set(key, json) : getClient().set(key, json, { ex: ttlSeconds }));
    },

    async incr(key, opts) {
      const ttlSeconds = opts?.ttlSeconds;
      assertValidTtl(ttlSeconds);
      const value = await getClient().incr(key);
      // INCR is atomic on the server; the TTL is set once, by the increment that created the key.
      if (value === 1 && ttlSeconds !== undefined) {
        await getClient().expire(key, ttlSeconds);
      }
      return value;
    },

    async del(key) {
      await getClient().del(key);
    },
  };
}

/** Same rule as the memory store (Redis `EX` needs a positive whole number of seconds). */
function assertValidTtl(ttlSeconds: number | undefined): void {
  if (ttlSeconds !== undefined && !(Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0)) {
    throw new RangeError("ttlSeconds must be a positive integer.");
  }
}
