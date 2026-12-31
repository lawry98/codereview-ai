/**
 * Both store adapters for tests of account data, and a way to let several callers use one at the same time in many
 * different orders. Test-only: nothing outside `*.test.ts` files may import this module.
 */
import { vi } from "vitest";

import { createFakeUpstash } from "../store/fake-upstash";
import { createMemoryStore } from "../store/memory";
import type { AccountStore } from "../store/types";
import { createUpstashStore } from "../store/upstash";

export interface TestStore {
  store: AccountStore;
  /** The keys that are there now, sorted. */
  keys: () => Promise<string[]>;
  /** All that is stored, as one text: search it for what must not be there. */
  dump: () => Promise<string>;
  /** Moves the clock of the store. */
  advance: (seconds: number) => void;
  /** Now, by that clock. */
  now: () => Date;
  /**
   * Starts all of `work` and lets one request to the store through at a time. Which one is next depends on `seed`, so
   * the same seed gives the same order. Each gets a client of its own, as on different server instances: the Upstash
   * SDK sends what one client does at the same moment as one request. Such a request can be one half of an operation
   * (`INCR`, then `EXPIRE`).
   */
  interleave: <T>(
    seed: number,
    work: readonly ((store: AccountStore) => Promise<T>)[],
  ) => Promise<PromiseSettledResult<T>[]>;
}

/** `store` with `run` around every operation. */
function wrapOperations(
  store: AccountStore,
  run: (operation: () => Promise<unknown>, name: string, key: string) => Promise<unknown>,
): AccountStore {
  return new Proxy(store, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      return (key: string, ...rest: unknown[]) =>
        run(() => value.call(target, key, ...rest) as Promise<unknown>, String(name), key);
    },
  });
}

export interface Outage {
  /** The first operation that fails, counted from 1. */
  at: number;
  /** How many fail. Default: all from there on. */
  length?: number;
  /** The first one was done all the same, and only its answer was lost. */
  carriedOut?: boolean;
  /** Happens while the first one is under way. */
  meanwhile?: () => Promise<unknown>;
}

/** `store` with an outage. */
export function createFailingStore(
  store: AccountStore,
  { at, length = Infinity, carriedOut = false, meanwhile }: Outage,
): AccountStore {
  let count = 0;
  return wrapOperations(store, async (operation) => {
    count += 1;
    if (count < at || count >= at + length) return operation();
    if (carriedOut && count === at) await operation();
    if (count === at) await meanwhile?.();
    throw new Error("The store is down.");
  });
}

const WRITES = new Set(["set", "incr", "setIfAbsent", "hashSet"]);

/** `create` prepares a store and returns how to connect to it. */
function createTestStore(create: (now: () => number, gate: () => Promise<void>) => () => AccountStore): TestStore {
  let time = Date.UTC(2026, 11, 29, 12);
  let waiting: (() => void)[] | null = null;

  const gate = async () => {
    if (waiting !== null) await new Promise<void>((resolve) => waiting?.push(resolve));
  };
  const connect = create(() => time, gate);
  const written = new Set<string>();
  const connectAndWatch = () =>
    wrapOperations(connect(), (operation, name, key) => {
      if (WRITES.has(name)) written.add(key);
      return operation();
    });
  const store = connectAndWatch();

  /** What is stored under every key, a hash as its fields. */
  async function contents(): Promise<[string, unknown][]> {
    const found: [string, unknown][] = [];
    for (const key of [...written].sort()) {
      const value = await store.hashGetAll(key).then(
        (fields) => (fields.size === 0 ? null : [...fields]),
        () => store.get(key),
      );
      if (value !== null) found.push([key, value]);
    }
    return found;
  }

  return {
    store,
    keys: async () => (await contents()).map(([key]) => key),
    dump: async () => JSON.stringify(await contents()),
    advance: (seconds) => void (time += seconds * 1000),
    now: () => new Date(time),
    async interleave(seed, work) {
      const random = createRandom(seed);
      const queue: (() => void)[] = (waiting = []);
      let running = true;
      const all = Promise.allSettled(work.map((start) => start(connectAndWatch()))).finally(() => (running = false));
      while (running) {
        // Long enough for everybody whose request was answered to come back with the next one.
        for (let tick = 0; tick < 4; tick += 1) await new Promise((resolve) => setImmediate(resolve));
        queue.splice(Math.floor(random() * queue.length), 1)[0]?.();
      }
      waiting = null;
      return all;
    },
  };
}

/** Numbers from 0 to 1 that only depend on `seed` (mulberry32). */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** For `describe.each`. The Upstash one replaces `fetch`: call `vi.unstubAllGlobals()` afterwards. */
export const TEST_STORES: readonly [string, () => TestStore][] = [
  [
    "memory",
    () =>
      createTestStore((now, gate) => {
        const memory = createMemoryStore({ now });
        return () =>
          wrapOperations(memory, async (operation) => {
            await gate();
            return operation();
          });
      }),
  ],
  [
    "upstash",
    () =>
      createTestStore((now, gate) => {
        const server = createFakeUpstash({ now });
        vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
          await gate();
          return server.fetch(...args);
        });
        return () => createUpstashStore({ url: server.url, token: server.token });
      }),
  ],
];
