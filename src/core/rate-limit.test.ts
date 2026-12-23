import { describe, expect, it } from "vitest";

import {
  checkRateLimit,
  getClientIdentifier,
  MAX_CLIENT_ID_LENGTH,
  RATE_LIMIT_TTL_SECONDS,
  rateLimitKey,
  recordUsage,
} from "./rate-limit";
import { createMemoryStore } from "./store/memory";
import type { KeyValueStore } from "./store/types";

const DAY_1 = new Date("2026-03-10T23:59:59.000Z");
const DAY_2 = new Date("2026-03-11T00:00:00.000Z");

/** Memory store driven by the same instant the limiter is given, so TTLs and UTC days move together. */
function storeAt(clock: { now: Date }): KeyValueStore {
  return createMemoryStore({ now: () => clock.now.getTime() });
}

describe("rateLimitKey", () => {
  it("uses the UTC calendar day and the client id", () => {
    expect(rateLimitKey("1.2.3.4", DAY_1)).toBe("rl:2026-03-10:1.2.3.4");
    expect(rateLimitKey("1.2.3.4", DAY_2)).toBe("rl:2026-03-11:1.2.3.4");
  });

  it("caps very long client ids", () => {
    const key = rateLimitKey("x".repeat(10_000), DAY_1);
    expect(key).toBe(`rl:2026-03-10:${"x".repeat(MAX_CLIENT_ID_LENGTH)}`);
  });
});

describe("checkRateLimit / recordUsage", () => {
  it("allows `limit` successful reviews, then blocks", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const opts = { limit: 3, now: DAY_1 };

    expect(await checkRateLimit(store, "ip", opts)).toEqual({ allowed: true, remaining: 2, limit: 3 });
    expect(await recordUsage(store, "ip", { now: DAY_1 })).toBe(1);
    expect(await checkRateLimit(store, "ip", opts)).toEqual({ allowed: true, remaining: 1, limit: 3 });
    expect(await recordUsage(store, "ip", { now: DAY_1 })).toBe(2);
    expect(await checkRateLimit(store, "ip", opts)).toEqual({ allowed: true, remaining: 0, limit: 3 });
    expect(await recordUsage(store, "ip", { now: DAY_1 })).toBe(3);
    expect(await checkRateLimit(store, "ip", opts)).toEqual({ allowed: false, remaining: 0, limit: 3 });
  });

  it("does not consume anything on check alone (failed reviews do not count)", async () => {
    const store = storeAt({ now: DAY_1 });
    for (let i = 0; i < 10; i += 1) {
      expect(await checkRateLimit(store, "ip", { limit: 1, now: DAY_1 })).toEqual({
        allowed: true,
        remaining: 0,
        limit: 1,
      });
    }
    await recordUsage(store, "ip", { now: DAY_1 });
    expect((await checkRateLimit(store, "ip", { limit: 1, now: DAY_1 })).allowed).toBe(false);
  });

  it("resets on the next UTC day", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    await recordUsage(store, "ip", { now: DAY_1 });
    await recordUsage(store, "ip", { now: DAY_1 });
    expect((await checkRateLimit(store, "ip", { limit: 2, now: DAY_1 })).allowed).toBe(false);

    clock.now = DAY_2; // one second later, but a new UTC day
    expect(await checkRateLimit(store, "ip", { limit: 2, now: DAY_2 })).toEqual({
      allowed: true,
      remaining: 1,
      limit: 2,
    });
  });

  it("counts clients separately", async () => {
    const store = storeAt({ now: DAY_1 });
    await recordUsage(store, "a", { now: DAY_1 });
    expect((await checkRateLimit(store, "a", { limit: 1, now: DAY_1 })).allowed).toBe(false);
    expect((await checkRateLimit(store, "b", { limit: 1, now: DAY_1 })).allowed).toBe(true);
  });

  it("stores the counter with a 2-day TTL so old days expire on their own", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    await recordUsage(store, "ip", { now: DAY_1 });
    const key = rateLimitKey("ip", DAY_1);
    expect(RATE_LIMIT_TTL_SECONDS).toBe(172_800);

    clock.now = new Date(DAY_1.getTime() + RATE_LIMIT_TTL_SECONDS * 1000 - 1);
    expect(await store.get(key)).toBe(1);
    clock.now = new Date(DAY_1.getTime() + RATE_LIMIT_TTL_SECONDS * 1000);
    expect(await store.get(key)).toBeNull();
  });

  it("passes the key and TTL to the store's incr", async () => {
    const calls: Array<[string, { ttlSeconds?: number } | undefined]> = [];
    const store: KeyValueStore = {
      kind: "memory",
      get: async () => null,
      set: async () => {},
      incr: async (key, opts) => {
        calls.push([key, opts]);
        return 1;
      },
      del: async () => {},
    };
    await recordUsage(store, "1.2.3.4", { now: DAY_1 });
    expect(calls).toEqual([["rl:2026-03-10:1.2.3.4", { ttlSeconds: RATE_LIMIT_TTL_SECONDS }]]);
  });

  it("reads counters stored as numeric strings and treats garbage as zero", async () => {
    const store = createMemoryStore();
    await store.set(rateLimitKey("s", DAY_1), "2");
    expect(await checkRateLimit(store, "s", { limit: 2, now: DAY_1 })).toEqual({
      allowed: false,
      remaining: 0,
      limit: 2,
    });
    await store.set(rateLimitKey("g", DAY_1), { not: "a number" });
    expect((await checkRateLimit(store, "g", { limit: 2, now: DAY_1 })).allowed).toBe(true);
  });

  it("defaults to the current time when `now` is omitted", async () => {
    const store = createMemoryStore();
    await recordUsage(store, "ip");
    expect(await store.get(rateLimitKey("ip", new Date()))).toBe(1);
    expect((await checkRateLimit(store, "ip", { limit: 1 })).allowed).toBe(false);
  });
});

describe("getClientIdentifier", () => {
  it("prefers the first x-forwarded-for entry", () => {
    const headers = new Headers({
      "x-forwarded-for": " 203.0.113.7 , 10.0.0.1",
      "x-real-ip": "198.51.100.2",
      "cf-connecting-ip": "192.0.2.9",
    });
    expect(getClientIdentifier(headers)).toBe("203.0.113.7");
  });

  it("falls back to x-real-ip, then cf-connecting-ip", () => {
    expect(
      getClientIdentifier(new Headers({ "x-real-ip": "198.51.100.2", "cf-connecting-ip": "192.0.2.9" })),
    ).toBe("198.51.100.2");
    expect(getClientIdentifier(new Headers({ "cf-connecting-ip": "192.0.2.9" }))).toBe("192.0.2.9");
  });

  it("returns 'unknown-ip' when no header is present", () => {
    expect(getClientIdentifier(new Headers())).toBe("unknown-ip");
  });
});
