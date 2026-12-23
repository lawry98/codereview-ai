import { describe, expect, it } from "vitest";

import { createMemoryStore } from "./memory";

/** A controllable clock in epoch ms. */
function fakeClock(start = Date.UTC(2026, 0, 1)) {
  let time = start;
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe("createMemoryStore", () => {
  it("reports kind memory and returns null for missing keys", async () => {
    const store = createMemoryStore();
    expect(store.kind).toBe("memory");
    expect(await store.get("missing")).toBeNull();
  });

  it("round-trips JSON values and returns copies, not shared references", async () => {
    const store = createMemoryStore();
    const value = { a: 1, nested: { list: [1, "two", null] } };
    await store.set("obj", value);
    const read = await store.get<typeof value>("obj");
    expect(read).toEqual(value);
    expect(read).not.toBe(value);

    await store.set("str", "123");
    expect(await store.get("str")).toBe("123");
    await store.set("num", 42);
    expect(await store.get("num")).toBe(42);
  });

  it("rejects values that are not JSON-serialisable", async () => {
    const store = createMemoryStore();
    await expect(store.set("k", undefined)).rejects.toThrow(TypeError);
  });

  it("expires values after their TTL (checked lazily on read)", async () => {
    const clock = fakeClock();
    const store = createMemoryStore({ now: clock.now });
    await store.set("k", "v", { ttlSeconds: 10 });

    clock.advance(9_999);
    expect(await store.get("k")).toBe("v");
    clock.advance(1);
    expect(await store.get("k")).toBeNull();
  });

  it("keeps values without a TTL forever, and a plain set clears a previous TTL", async () => {
    const clock = fakeClock();
    const store = createMemoryStore({ now: clock.now });
    await store.set("k", "first", { ttlSeconds: 5 });
    await store.set("k", "second");
    clock.advance(365 * 24 * 3600 * 1000);
    expect(await store.get("k")).toBe("second");
  });

  it("rejects TTLs that are not positive integers", async () => {
    const store = createMemoryStore();
    await expect(store.set("k", 1, { ttlSeconds: 0 })).rejects.toThrow(RangeError);
    await expect(store.set("k", 1, { ttlSeconds: 1.5 })).rejects.toThrow(RangeError);
    await expect(store.incr("c", { ttlSeconds: -1 })).rejects.toThrow(RangeError);
  });

  it("increments counters, setting the TTL only on the first increment", async () => {
    const clock = fakeClock();
    const store = createMemoryStore({ now: clock.now });
    expect(await store.incr("c", { ttlSeconds: 10 })).toBe(1);
    clock.advance(6_000);
    // A later increment with a TTL must not extend the expiry.
    expect(await store.incr("c", { ttlSeconds: 10 })).toBe(2);
    expect(await store.get("c")).toBe(2);
    clock.advance(4_000);
    expect(await store.get("c")).toBeNull();
    // After expiry the counter starts again from 1.
    expect(await store.incr("c", { ttlSeconds: 10 })).toBe(1);
  });

  it("increments atomically under concurrent calls", async () => {
    const store = createMemoryStore();
    const results = await Promise.all(Array.from({ length: 50 }, () => store.incr("c")));
    expect(new Set(results).size).toBe(50);
    expect(Math.max(...results)).toBe(50);
    expect(await store.get("c")).toBe(50);
  });

  it("refuses to increment a non-integer value", async () => {
    const store = createMemoryStore();
    await store.set("k", "text");
    await expect(store.incr("k")).rejects.toThrow(TypeError);
  });

  it("deletes keys", async () => {
    const store = createMemoryStore();
    await store.set("k", 1);
    await store.del("k");
    expect(await store.get("k")).toBeNull();
    await expect(store.del("never-set")).resolves.toBeUndefined();
  });
});
