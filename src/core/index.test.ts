import { describe, expect, it } from "vitest";

import * as core from "./index";

describe("core public API", () => {
  it("exposes the engine entry points", () => {
    for (const name of ["reviewCode", "createProvider", "getConfig", "createRunEmitter", "groupFindingsByCategory"]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    expect(core.RunEventSchema.safeParse({}).success).toBe(false);
    expect(new core.InputError("bad")).toBeInstanceOf(core.CoreError);
  });

  it("exposes the store and rate limiter", async () => {
    for (const name of [
      "getStore",
      "createStore",
      "createMemoryStore",
      "createUpstashStore",
      "resetStoreForTests",
      "checkRateLimit",
      "recordUsage",
      "getClientIdentifier",
      "rateLimitKey",
    ]) {
      expect(typeof core[name as keyof typeof core], name).toBe("function");
    }
    expect(core.RATE_LIMIT_TTL_SECONDS).toBeGreaterThan(0);

    const store = core.createStore({ kind: "memory" });
    expect(store.kind).toBe("memory");
    expect(await core.checkRateLimit(store, "client", { limit: 1 })).toMatchObject({ allowed: true, remaining: 0 });
    await core.recordUsage(store, "client");
    expect(await core.checkRateLimit(store, "client", { limit: 1 })).toMatchObject({ allowed: false, remaining: 0 });
  });

  it("reviews a snippet with zero secrets through the barrel", async () => {
    const provider = core.createProvider({ config: core.getConfig({}) });
    const events: core.RunEvent[] = [];

    const outcome = await core.reviewCode(
      { code: "def f(items):\n    for i in range(len(items)):\n        print(items[i])\n", language: "python" },
      { provider, emit: (event) => events.push(event) },
    );

    expect(outcome).toMatchObject({ provider: "mock", simulated: true });
    expect(events[0].type).toBe("step_started");
    expect(events.at(-1)?.type).toBe("done");
  });
});
