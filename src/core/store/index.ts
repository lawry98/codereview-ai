/**
 * Store factory. `getStore()` returns one `AccountStore` per process: Upstash when both `UPSTASH_REDIS_REST_*`
 * env vars are set, otherwise the in-memory fallback. Configuration is read on first call, never at import.
 */
import { getConfig, type CoreConfig, type StoreConfig } from "../config";
import { createMemoryStore } from "./memory";
import type { AccountStore } from "./types";
import { createUpstashStore } from "./upstash";

export type { AccountStore, KeyValueStore, StoreKind } from "./types";
export { createMemoryStore, type MemoryStoreOptions } from "./memory";
export { createUpstashStore, type UpstashClientLike, type UpstashStoreOptions } from "./upstash";

/** Builds a new store for `config` (no caching). Most callers want `getStore()`. */
export function createStore(config: StoreConfig): AccountStore {
  return config.kind === "upstash"
    ? createUpstashStore({ url: config.url, token: config.token })
    : createMemoryStore();
}

/**
 * The singleton lives on `globalThis`, not in a module variable: Next.js bundles route handlers and server-rendered
 * pages (e.g. `/api/review` and `/r/<id>`) into separate module graphs in one process, so a module-level variable
 * would give each its own in-memory store and a page could never read a run a route handler saved.
 */
const STORE_SINGLETON_KEY = Symbol.for("codereview-ai.core.store");

type GlobalWithStore = typeof globalThis & { [STORE_SINGLETON_KEY]?: AccountStore };

/**
 * Process-wide store. The first call picks the adapter from `config` (default: `getConfig()`, which throws
 * `ConfigError` on invalid env); later calls return the same instance and ignore `config`.
 */
export function getStore(config?: Pick<CoreConfig, "store">): AccountStore {
  const holder = globalThis as GlobalWithStore;
  holder[STORE_SINGLETON_KEY] ??= createStore((config ?? getConfig()).store);
  return holder[STORE_SINGLETON_KEY];
}

/** Drops the process singleton so the next `getStore()` re-reads configuration. Tests only. */
export function resetStoreForTests(): void {
  delete (globalThis as GlobalWithStore)[STORE_SINGLETON_KEY];
}
