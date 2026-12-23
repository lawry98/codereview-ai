/**
 * Store factory. `getStore()` returns one `KeyValueStore` per process: Upstash when both `UPSTASH_REDIS_REST_*`
 * env vars are set, otherwise the in-memory fallback. Configuration is read on first call, never at import.
 */
import { getConfig, type CoreConfig, type StoreConfig } from "../config";
import { createMemoryStore } from "./memory";
import type { KeyValueStore } from "./types";
import { createUpstashStore } from "./upstash";

export type { KeyValueStore, StoreKind } from "./types";
export { createMemoryStore, type MemoryStoreOptions } from "./memory";
export { createUpstashStore, type UpstashClientLike, type UpstashStoreOptions } from "./upstash";

/** Builds a new store for `config` (no caching). Most callers want `getStore()`. */
export function createStore(config: StoreConfig): KeyValueStore {
  return config.kind === "upstash"
    ? createUpstashStore({ url: config.url, token: config.token })
    : createMemoryStore();
}

let singleton: KeyValueStore | undefined;

/**
 * Process-wide store. The first call picks the adapter from `config` (default: `getConfig()`, which throws
 * `ConfigError` on invalid env); later calls return the same instance and ignore `config`.
 */
export function getStore(config?: Pick<CoreConfig, "store">): KeyValueStore {
  singleton ??= createStore((config ?? getConfig()).store);
  return singleton;
}

/** Drops the process singleton so the next `getStore()` re-reads configuration. Tests only. */
export function resetStoreForTests(): void {
  singleton = undefined;
}
