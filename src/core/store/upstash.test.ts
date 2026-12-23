import { beforeEach, describe, expect, it, vi } from "vitest";

const redisCtor = vi.hoisted(() => vi.fn());

vi.mock("@upstash/redis", () => ({
  Redis: class {
    constructor(options: unknown) {
      redisCtor(options);
    }
    get = vi.fn(async () => null);
  },
}));

import { createUpstashStore, type UpstashClientLike } from "./upstash";

const TOKEN = "upstash-test-secret-token";

/**
 * In-process stand-in for the Upstash REST client with automatic deserialisation off: values are stored and
 * returned as the raw strings the adapter sends, `incr` returns numbers, TTLs are recorded, every call is logged.
 */
function createFakeClient() {
  const data = new Map<string, string>();
  const ttls = new Map<string, number>();
  const calls: Array<[string, ...unknown[]]> = [];

  const client: UpstashClientLike = {
    async get<TData>(key: string) {
      calls.push(["get", key]);
      return (data.get(key) ?? null) as TData | null;
    },
    async set(key: string, value: string, opts?: { ex: number }) {
      calls.push(opts === undefined ? ["set", key, value] : ["set", key, value, opts]);
      data.set(key, value);
      if (opts) ttls.set(key, opts.ex);
      else ttls.delete(key);
      return "OK";
    },
    async incr(key: string) {
      calls.push(["incr", key]);
      const next = Number(data.get(key) ?? "0") + 1;
      data.set(key, String(next));
      return next;
    },
    async expire(key: string, seconds: number) {
      calls.push(["expire", key, seconds]);
      ttls.set(key, seconds);
      return 1;
    },
    async del(key: string) {
      calls.push(["del", key]);
      const existed = data.delete(key);
      ttls.delete(key);
      return existed ? 1 : 0;
    },
  };
  return { client, data, ttls, calls };
}

beforeEach(() => {
  redisCtor.mockClear();
});

describe("createUpstashStore", () => {
  it("reports kind upstash and returns null for missing keys", async () => {
    const { client } = createFakeClient();
    const store = createUpstashStore({ client });
    expect(store.kind).toBe("upstash");
    expect(await store.get("missing")).toBeNull();
  });

  it("JSON-encodes values so strings, numbers and objects round-trip exactly", async () => {
    const { client, data } = createFakeClient();
    const store = createUpstashStore({ client });

    await store.set("str", "123");
    expect(data.get("str")).toBe('"123"');
    expect(await store.get("str")).toBe("123");

    await store.set("num", 123);
    expect(await store.get("num")).toBe(123);

    const obj = { a: [1, { b: null }] };
    await store.set("obj", obj);
    expect(await store.get("obj")).toEqual(obj);
  });

  it("sends EX only when a TTL is given", async () => {
    const { client, calls } = createFakeClient();
    const store = createUpstashStore({ client });
    await store.set("a", 1, { ttlSeconds: 60 });
    await store.set("b", 2);
    expect(calls).toEqual([
      ["set", "a", "1", { ex: 60 }],
      ["set", "b", "2"],
    ]);
  });

  it("rejects invalid TTLs and non-serialisable values before calling Upstash", async () => {
    const { client, calls } = createFakeClient();
    const store = createUpstashStore({ client });
    await expect(store.set("k", 1, { ttlSeconds: 0 })).rejects.toThrow(RangeError);
    await expect(store.incr("k", { ttlSeconds: 2.5 })).rejects.toThrow(RangeError);
    await expect(store.set("k", undefined)).rejects.toThrow(TypeError);
    expect(calls).toEqual([]);
  });

  it("increments with INCR and sets EXPIRE only on the first increment", async () => {
    const { client, calls, ttls } = createFakeClient();
    const store = createUpstashStore({ client });

    expect(await store.incr("c", { ttlSeconds: 172_800 })).toBe(1);
    expect(await store.incr("c", { ttlSeconds: 172_800 })).toBe(2);
    expect(await store.incr("c", { ttlSeconds: 172_800 })).toBe(3);

    expect(calls).toEqual([
      ["incr", "c"],
      ["expire", "c", 172_800],
      ["incr", "c"],
      ["incr", "c"],
    ]);
    expect(ttls.get("c")).toBe(172_800);
    // A counter reads back as a number.
    expect(await store.get("c")).toBe(3);
  });

  it("does not call EXPIRE when no TTL is given", async () => {
    const { client, calls } = createFakeClient();
    const store = createUpstashStore({ client });
    await store.incr("c");
    expect(calls).toEqual([["incr", "c"]]);
  });

  it("deletes keys", async () => {
    const { client, data } = createFakeClient();
    const store = createUpstashStore({ client });
    await store.set("k", 1);
    await store.del("k");
    expect(data.has("k")).toBe(false);
    expect(await store.get("k")).toBeNull();
  });

  it("returns raw text for values not written as JSON", async () => {
    const { client, data } = createFakeClient();
    data.set("foreign", "not json");
    const store = createUpstashStore({ client });
    expect(await store.get("foreign")).toBe("not json");
  });

  it("propagates client errors", async () => {
    const { client } = createFakeClient();
    client.incr = async () => {
      throw new Error("upstream unavailable");
    };
    const store = createUpstashStore({ client });
    await expect(store.incr("c")).rejects.toThrow("upstream unavailable");
  });

  it("builds the real client lazily, with deserialisation and telemetry off", async () => {
    const store = createUpstashStore({ url: "https://example.upstash.io", token: TOKEN });
    expect(redisCtor).not.toHaveBeenCalled();

    expect(await store.get("k")).toBeNull();
    await store.get("k2");
    expect(redisCtor).toHaveBeenCalledTimes(1);
    expect(redisCtor).toHaveBeenCalledWith({
      url: "https://example.upstash.io",
      token: TOKEN,
      automaticDeserialization: false,
      enableTelemetry: false,
    });
  });

  it("requires url and token when no client is injected, without echoing the token", () => {
    expect(() => createUpstashStore({ url: "https://example.upstash.io" })).toThrow(TypeError);
    try {
      createUpstashStore({ token: TOKEN });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(TOKEN);
    }
  });
});
