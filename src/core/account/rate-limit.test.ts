import { afterEach, describe, expect, it, vi } from "vitest";

import { deriveAccountKeys } from "./crypto";
import { rateCounterKey } from "./keys";
import { ACCOUNT_LIMITS, type AccountLimitBucket, addressSubject, countRequest } from "./rate-limit";
import { createFailingStore, TEST_STORES } from "./test-stores";

const ME = "583231";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ACCOUNT_LIMITS", () => {
  it("are the documented ones", () => {
    const limits = Object.entries(ACCOUNT_LIMITS).map(([bucket, windows]) => [
      bucket,
      ...windows.map(({ max, seconds }) => `${max} per ${seconds} s`),
    ]);
    expect(limits).toEqual([
      ["read", "300 per 600 s"],
      ["write", "240 per 600 s"],
      ["github", "120 per 600 s"],
      ["post", "10 per 600 s", "30 per 86400 s"],
      ["sign-in", "20 per 600 s"],
      ["sign-in-return", "20 per 600 s"],
    ]);
  });
});

describe.each(TEST_STORES)("countRequest (%s)", (_name, create) => {
  it("allows as many as the bucket has, then says how long to wait", async () => {
    const test = create();
    for (const bucket of Object.keys(ACCOUNT_LIMITS) as AccountLimitBucket[]) {
      const at = new Date(Date.UTC(2026, 11, 29, 12, 3, 20, 500));
      const { max } = ACCOUNT_LIMITS[bucket][0];
      const count = (now: Date) => countRequest(test.store, bucket, ME, now);
      expect(await count(at), bucket).toEqual({ allowed: true });
      // All but one of the others have been here meanwhile.
      const key = rateCounterKey(ACCOUNT_LIMITS[bucket][0].counter, ME, Math.floor(at.getTime() / 600_000));
      expect(await test.store.get(key), bucket).toBe(1);
      await test.store.set(key, max - 1, { ttlSeconds: 1200 });
      expect(await count(at), bucket).toEqual({ allowed: true });
      expect(await count(at), bucket).toEqual({ allowed: false, retryAfterSeconds: 400 });

      const lastSecond = new Date(Date.UTC(2026, 11, 29, 12, 9, 59, 999));
      expect(await count(lastSecond), bucket).toEqual({ allowed: false, retryAfterSeconds: 1 });
      expect(await count(new Date(Date.UTC(2026, 11, 29, 12, 10))), bucket).toEqual({ allowed: true });
      expect((await countRequest(test.store, bucket, "42", at)).allowed, bucket).toBe(true);
    }
  });

  it("allows 30 posts a day, whatever the hour", async () => {
    const test = create();
    let allowed = 0;
    for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
      const now = new Date(Date.UTC(2026, 11, 29, 0, minutes));
      const result = await countRequest(test.store, "post", ME, now);
      if (result.allowed) allowed += 1;
      else expect(result.retryAfterSeconds).toBe((24 * 60 - minutes) * 60);
    }
    expect(allowed).toBe(30);
    expect(await countRequest(test.store, "post", ME, new Date(Date.UTC(2026, 11, 30)))).toEqual({ allowed: true });
  });

  it("counts requests at the same time one by one", async () => {
    const { store, now } = create();
    const results = await Promise.all(Array.from({ length: 25 }, () => countRequest(store, "post", ME, now())));
    expect(results.filter(({ allowed }) => allowed)).toHaveLength(10);
  });

  it("does not let a request pass that cannot be counted", async () => {
    const { store, now } = create();
    await expect(countRequest(createFailingStore(store, { at: 1 }), "read", ME, now())).rejects.toThrow();
  });

  it("has no address in the store, and forgets the counters", async () => {
    const test = create();
    const address = "203.0.113.7";
    const keys = deriveAccountKeys("rate-limit-test-session-secret".padEnd(48, "x"));
    const others = deriveAccountKeys("another-rate-limit-secret".padEnd(48, "x"));
    expect(addressSubject(keys, address)).toBe(addressSubject(keys, address));
    expect(addressSubject(keys, address)).not.toBe(addressSubject(others, address));

    await countRequest(test.store, "sign-in", addressSubject(keys, address), test.now());
    expect(await test.keys()).toHaveLength(1);
    expect(await test.dump()).not.toContain(address);
    test.advance(1200);
    expect(await test.keys()).toEqual([]);
  });
});
