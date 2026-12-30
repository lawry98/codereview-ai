/**
 * Upstash Redis `AccountStore` (REST over HTTPS, works on serverless): shared state across instances for demo credits,
 * share links and accounts. Selected when both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set.
 *
 * The adapter JSON-encodes values itself and turns off the SDK's automatic deserialisation, so every value
 * round-trips exactly as with the memory store (with automatic deserialisation the SDK would return the string
 * `"123"` as the number `123`). The SDK client is built lazily on first use; tests inject a fake `client`.
 * The token is only handed to the SDK and never logged or put in error messages.
 *
 * An error of the SDK quotes the whole command, values included: callers log its name, never its message. The SDK sends a
 * request again when the connection broke, so an answer can come from a second run of the command: `setIfAbsent` can then
 * say false, and `take` null, although this caller was first. Both are the safe side.
 */
import { Redis } from "@upstash/redis";

import { assertValidTtl, toJson } from "./encoding";
import type { AccountStore } from "./types";

/** The part of the `@upstash/redis` client the adapter uses. The real `Redis` client satisfies it. */
export interface UpstashClientLike {
  get<TData>(key: string): Promise<TData | null>;
  set(key: string, value: string, opts?: { ex: number } | { ex: number; nx: true }): Promise<unknown>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  del(key: string): Promise<number>;
  getdel<TData>(key: string): Promise<TData | null>;
  hget<TData>(key: string, field: string): Promise<TData | null>;
  /** Without automatic deserialisation a flat list, `[field, value, ...]`, whatever the SDK's types say. */
  hgetall(key: string): Promise<unknown>;
  hset(key: string, values: Record<string, string>): Promise<number>;
  hdel(key: string, ...fields: string[]): Promise<number>;
}

export interface UpstashStoreOptions {
  /** REST URL (`UPSTASH_REDIS_REST_URL`). Required unless `client` is given. */
  url?: string;
  /** REST token (`UPSTASH_REDIS_REST_TOKEN`). Required unless `client` is given. */
  token?: string;
  /** Injected client (tests). When omitted, a real `Redis` client is constructed on first use. */
  client?: UpstashClientLike;
}

export function createUpstashStore(options: UpstashStoreOptions): AccountStore {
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
      return decode<T>(await getClient().get<unknown>(key));
    },

    async set(key, value, opts) {
      const json = toJson(value);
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

    async setIfAbsent(key, value, { ttlSeconds }) {
      const json = toJson(value);
      assertValidTtl(ttlSeconds);
      return (await getClient().set(key, json, { ex: ttlSeconds, nx: true })) === "OK";
    },

    async take<T = unknown>(key: string): Promise<T | null> {
      return decode<T>(await getClient().getdel<unknown>(key));
    },

    async hashGet<T = unknown>(key: string, field: string): Promise<T | null> {
      return decode<T>(await getClient().hget<unknown>(key, field));
    },

    async hashGetAll<T = unknown>(key: string): Promise<Map<string, T>> {
      const flat = await getClient().hgetall(key);
      const fields = new Map<string, T>();
      if (flat === null || flat === undefined) return fields;
      if (!Array.isArray(flat)) throw new TypeError("Upstash answered HGETALL in an unknown form.");
      for (let i = 0; i + 1 < flat.length; i += 2) fields.set(String(flat[i]), decode<T>(flat[i + 1]) as T);
      return fields;
    },

    async hashSet(key, field, value, { ttlSeconds }) {
      const json = toJson(value);
      assertValidTtl(ttlSeconds);
      // Both at once: the SDK sends what is asked at the same moment as one request, so a lost connection cannot leave a new
      // hash without an end.
      await Promise.all([getClient().hset(key, { [field]: json }), getClient().expire(key, ttlSeconds)]);
    },

    async hashDelete(key, fields) {
      return fields.length === 0 ? 0 : getClient().hdel(key, ...fields);
    },
  };
}

function decode<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    // A value written by something other than this adapter: hand back the raw text.
    return raw as T;
  }
}
