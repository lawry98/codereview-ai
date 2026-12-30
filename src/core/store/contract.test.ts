/**
 * The promises of `AccountStore`, checked on both adapters. Upstash is the real adapter with the real SDK, talking to a
 * server that is only a function (`createFakeUpstash`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeUpstash } from "./fake-upstash";
import { createMemoryStore } from "./memory";
import type { AccountStore } from "./types";
import { createUpstashStore } from "./upstash";

const DAY = 86_400;

let time = 0;
const now = () => time;
const advance = (seconds: number) => {
  time += seconds * 1000;
};

beforeEach(() => {
  time = Date.UTC(2026, 0, 1);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const ADAPTERS: readonly [string, () => AccountStore][] = [
  ["memory", () => createMemoryStore({ now })],
  [
    "upstash",
    () => {
      const server = createFakeUpstash({ now });
      vi.stubGlobal("fetch", server.fetch);
      return createUpstashStore({ url: server.url, token: server.token });
    },
  ],
];

describe.each(ADAPTERS)("AccountStore on %s", (kind, create) => {
  let store: AccountStore;
  beforeEach(() => {
    store = create();
  });

  it("says which one it is", () => {
    expect(store.kind).toBe(kind);
  });

  it("keeps values, replaces them and removes them", async () => {
    expect(await store.get("k")).toBeNull();
    for (const value of ["123", 123, true, null, "", "ünï 🙂\n", { a: [1, { b: null }] }]) {
      await store.set("k", value);
      expect(await store.get("k")).toEqual(value);
    }
    await store.del("k");
    expect(await store.get("k")).toBeNull();
    await expect(store.del("k")).resolves.toBeUndefined();
  });

  it("ends a value with its lifetime, and a set without one clears it", async () => {
    await store.set("k", 1, { ttlSeconds: 10 });
    advance(9);
    expect(await store.get("k")).toBe(1);
    advance(1);
    expect(await store.get("k")).toBeNull();

    await store.set("k", 1, { ttlSeconds: 10 });
    await store.set("k", 2);
    advance(DAY);
    expect(await store.get("k")).toBe(2);
  });

  it("counts, with the lifetime of the first count", async () => {
    expect(await store.incr("c", { ttlSeconds: 10 })).toBe(1);
    advance(6);
    expect(await store.incr("c", { ttlSeconds: 10 })).toBe(2);
    advance(4);
    expect(await store.get("c")).toBeNull();
    expect(await store.incr("c", { ttlSeconds: 10 })).toBe(1);
  });

  it("refuses to count what is no number", async () => {
    await store.set("k", "text");
    await expect(store.incr("k")).rejects.toThrow();
    expect(await store.get("k")).toBe("text");
  });

  describe("setIfAbsent", () => {
    it("stores for the first caller only, and leaves value and lifetime alone after that", async () => {
      expect(await store.setIfAbsent("lock", "a", { ttlSeconds: 20 })).toBe(true);
      advance(15);
      expect(await store.setIfAbsent("lock", "b", { ttlSeconds: 20 })).toBe(false);
      expect(await store.get("lock")).toBe("a");
      advance(5);
      expect(await store.get("lock")).toBeNull();
      expect(await store.setIfAbsent("lock", "b", { ttlSeconds: 20 })).toBe(true);
      expect(await store.get("lock")).toBe("b");
    });

    it("lets one of many callers win", async () => {
      const won = await Promise.all(Array.from({ length: 20 }, (_, i) => store.setIfAbsent("lock", i, { ttlSeconds: 5 })));
      expect(won.filter(Boolean)).toHaveLength(1);
      expect(await store.get("lock")).toBe(won.indexOf(true));
    });

    it("counts a stored null and a hash as present", async () => {
      await store.set("k", null);
      expect(await store.setIfAbsent("k", 1, { ttlSeconds: 5 })).toBe(false);
      await store.hashSet("h", "f", 1, { ttlSeconds: 5 });
      expect(await store.setIfAbsent("h", 1, { ttlSeconds: 5 })).toBe(false);
      expect(await store.hashGet("h", "f")).toBe(1);
    });
  });

  describe("take", () => {
    it("gives a value once", async () => {
      await store.set("k", { a: 1 }, { ttlSeconds: 10 });
      const taken = await Promise.all([store.take("k"), store.take("k"), store.take("k")]);
      expect(taken.filter((value) => value !== null)).toEqual([{ a: 1 }]);
      expect(await store.get("k")).toBeNull();
      expect(await store.take("k")).toBeNull();
    });

    it("does not give one that has expired", async () => {
      await store.set("k", 1, { ttlSeconds: 10 });
      advance(10);
      expect(await store.take("k")).toBeNull();
    });
  });

  describe("hashes", () => {
    it("keep each field by itself", async () => {
      expect(await store.hashGet("h", "a")).toBeNull();
      expect(await store.hashGetAll("h")).toEqual(new Map());

      await store.hashSet("h", "a", { n: 1 }, { ttlSeconds: DAY });
      await store.hashSet("h", "b", "2", { ttlSeconds: DAY });
      await store.hashSet("h", "a", { n: 3 }, { ttlSeconds: DAY });
      expect(await store.hashGet("h", "a")).toEqual({ n: 3 });
      expect(await store.hashGet("h", "b")).toBe("2");
      expect(await store.hashGet("h", "c")).toBeNull();
      expect(await store.hashGetAll("h")).toEqual(
        new Map<string, unknown>([
          ["a", { n: 3 }],
          ["b", "2"],
        ]),
      );
    });

    it("lose no field to writers at the same moment", async () => {
      await Promise.all(Array.from({ length: 30 }, (_, i) => store.hashSet("h", `f${i}`, i, { ttlSeconds: DAY })));
      const all = await store.hashGetAll<number>("h");
      expect([...all.values()].sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i));
    });

    it("start their lifetime again with every write, as a whole", async () => {
      await store.hashSet("h", "a", 1, { ttlSeconds: 10 });
      advance(8);
      await store.hashSet("h", "b", 2, { ttlSeconds: 10 });
      advance(8);
      expect((await store.hashGetAll("h")).size).toBe(2);
      advance(2);
      expect((await store.hashGetAll("h")).size).toBe(0);
      expect(await store.hashGet("h", "a")).toBeNull();

      // What comes after that is a new hash, without the old fields.
      await store.hashSet("h", "c", 3, { ttlSeconds: 10 });
      expect([...(await store.hashGetAll("h")).keys()]).toEqual(["c"]);
    });

    it("remove fields and say how many there were", async () => {
      for (const field of ["a", "b", "c"]) await store.hashSet("h", field, 1, { ttlSeconds: DAY });
      expect(await store.hashDelete("h", [])).toBe(0);
      expect(await store.hashDelete("h", ["a", "b", "nothing"])).toBe(2);
      expect([...(await store.hashGetAll("h")).keys()]).toEqual(["c"]);
      expect(await store.hashDelete("h", ["c"])).toBe(1);
      expect(await store.hashDelete("h", ["c"])).toBe(0);
      // Without fields there is no key, so it can hold something else.
      expect(await store.setIfAbsent("h", 1, { ttlSeconds: 5 })).toBe(true);
    });

    it("go with del", async () => {
      await store.hashSet("h", "a", 1, { ttlSeconds: DAY });
      await store.del("h");
      expect((await store.hashGetAll("h")).size).toBe(0);
    });

    it("take any name for a field", async () => {
      const names = ["__proto__", "constructor", "toString", "0", "", "a b", "s:f1", "ü🙂", 'x"y\\z'];
      for (const name of names) await store.hashSet("h", name, { name }, { ttlSeconds: DAY });
      const all = await store.hashGetAll<{ name: string }>("h");
      expect([...all.keys()].sort()).toEqual([...names].sort());
      for (const name of names) {
        expect(all.get(name)).toEqual({ name });
        expect(await store.hashGet("h", name)).toEqual({ name });
      }
      expect(await store.hashDelete("h", names)).toBe(names.length);
    });

    it("hand out copies", async () => {
      const value = { list: [1] };
      await store.hashSet("h", "a", value, { ttlSeconds: DAY });
      value.list.push(2);
      const first = await store.hashGet<{ list: number[] }>("h", "a");
      expect(first).toEqual({ list: [1] });
      first?.list.push(3);
      (await store.hashGetAll<{ list: number[] }>("h")).get("a")?.list.push(4);
      expect(await store.hashGet("h", "a")).toEqual({ list: [1] });
    });
  });

  it("refuses to use a hash as a value and a value as a hash", async () => {
    await store.hashSet("h", "a", 1, { ttlSeconds: DAY });
    await expect(store.get("h")).rejects.toThrow();
    await expect(store.take("h")).rejects.toThrow();
    await expect(store.incr("h")).rejects.toThrow();
    expect(await store.hashGet("h", "a")).toBe(1);

    await store.set("v", 1);
    await expect(store.hashGet("v", "a")).rejects.toThrow();
    await expect(store.hashGetAll("v")).rejects.toThrow();
    await expect(store.hashSet("v", "a", 1, { ttlSeconds: DAY })).rejects.toThrow();
    await expect(store.hashDelete("v", ["a"])).rejects.toThrow();
    expect(await store.hashDelete("v", [])).toBe(0);
    expect(await store.get("v")).toBe(1);

    // A plain set replaces whatever was there.
    await store.set("h", 2);
    expect(await store.get("h")).toBe(2);
  });

  it("refuses a lifetime that is no whole number of seconds, and what is not JSON, before it writes", async () => {
    for (const ttlSeconds of [0, -1, 1.5, Number.NaN]) {
      await expect(store.set("k", 1, { ttlSeconds })).rejects.toThrow(RangeError);
      await expect(store.incr("k", { ttlSeconds })).rejects.toThrow(RangeError);
      await expect(store.setIfAbsent("k", 1, { ttlSeconds })).rejects.toThrow(RangeError);
      await expect(store.hashSet("k", "f", 1, { ttlSeconds })).rejects.toThrow(RangeError);
    }
    await expect(store.set("k", undefined)).rejects.toThrow(TypeError);
    await expect(store.setIfAbsent("k", undefined, { ttlSeconds: 5 })).rejects.toThrow(TypeError);
    await expect(store.hashSet("k", "f", () => 1, { ttlSeconds: 5 })).rejects.toThrow(TypeError);
    expect(await store.setIfAbsent("k", 1, { ttlSeconds: 5 })).toBe(true);
  });
});

describe("a lost request to Upstash", () => {
  it("leaves no hash without an end: a field and the lifetime arrive together or not at all", async () => {
    const server = createFakeUpstash({ now });
    let requests = 0;
    let lost = 0;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      requests += 1;
      return requests === lost ? Response.json({ error: "ERR down" }, { status: 500 }) : server.fetch(...args);
    });
    const store = createUpstashStore({ url: server.url, token: server.token });
    for (lost of [1, 2]) {
      requests = 0;
      const write = store.hashSet(`h${lost}`, "f", 1, { ttlSeconds: 60 });
      await write.catch(() => undefined);
      expect(requests).toBe(1);
    }
    expect(server.keys()).toEqual(["h2"]);
    expect(server.ttl("h2")).toBe(60);
  });
});

describe("the Upstash server for tests", () => {
  it("shows what was sent and stored, and refuses a wrong token, another host and unknown commands", async () => {
    const server = createFakeUpstash({ now });
    vi.stubGlobal("fetch", server.fetch);
    const store = createUpstashStore({ url: server.url, token: server.token });
    await store.hashSet("h", "f", "secret text", { ttlSeconds: 60 });
    expect(server.commands).toEqual([
      ["HSET", "h", "f", '"secret text"'],
      ["EXPIRE", "h", "60"],
    ]);
    expect(server.keys()).toEqual(["h"]);
    expect(server.ttl("h")).toBe(60);
    expect(server.dump()).toContain("secret text");

    await expect(createUpstashStore({ url: server.url, token: "wrong" }).get("h")).rejects.toThrow();
    await expect(server.fetch("https://example.com/")).rejects.toThrow("Unexpected request");
    const answer = await server.fetch(server.url, {
      method: "POST",
      headers: { authorization: `Bearer ${server.token}` },
      body: JSON.stringify(["FLUSHALL"]),
    });
    expect(answer.status).toBe(400);
  });
});
