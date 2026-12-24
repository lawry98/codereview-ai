import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConfigError } from "../errors";
import { createStore, getStore, resetStoreForTests } from "./index";

const UPSTASH = { kind: "upstash", url: "https://example.upstash.io", token: "upstash-test-secret" } as const;

beforeEach(() => {
  // getStore() reads the whole config; keep an AI_PROVIDER from the host env from making it throw.
  vi.stubEnv("AI_PROVIDER", "");
});

afterEach(() => {
  resetStoreForTests();
  vi.unstubAllEnvs();
});

describe("createStore", () => {
  it("builds the adapter named by the store config", () => {
    expect(createStore({ kind: "memory" }).kind).toBe("memory");
    // Construction is lazy: no network call happens here.
    expect(createStore(UPSTASH).kind).toBe("upstash");
  });

  it("returns a fresh instance each time", () => {
    expect(createStore({ kind: "memory" })).not.toBe(createStore({ kind: "memory" }));
  });
});

describe("getStore", () => {
  it("uses memory when the Upstash env vars are missing or only one is set", () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    expect(getStore().kind).toBe("memory");
  });

  it("uses Upstash when both env vars are set", () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-test-secret");
    expect(getStore().kind).toBe("upstash");
  });

  it("is a process singleton until reset", async () => {
    const first = getStore({ store: { kind: "memory" } });
    await first.set("k", "v");
    // Later calls return the same instance (and its data), ignoring any config passed.
    expect(getStore({ store: UPSTASH })).toBe(first);
    expect(await getStore().get("k")).toBe("v");

    resetStoreForTests();
    const second = getStore({ store: UPSTASH });
    expect(second).not.toBe(first);
    expect(second.kind).toBe("upstash");
  });

  it("is shared by separately loaded copies of the module (Next.js bundles routes and pages apart)", async () => {
    const first = getStore({ store: { kind: "memory" } });
    await first.set("run:shared", "saved by a route handler");

    vi.resetModules();
    const copy = await import("./index");
    expect(copy.getStore).not.toBe(getStore);
    expect(copy.getStore()).toBe(first);
    expect(await copy.getStore().get("run:shared")).toBe("saved by a route handler");
  });

  it("surfaces ConfigError for invalid env and caches nothing", () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "not a url");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "upstash-test-secret");
    expect(() => getStore()).toThrow(ConfigError);

    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    expect(getStore().kind).toBe("memory");
  });
});
