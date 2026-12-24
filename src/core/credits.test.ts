import { describe, expect, it, vi } from "vitest";

import {
  consumeCredit,
  createVisitorId,
  CREDITS_TTL_SECONDS,
  creditKeys,
  creditLimitsFromConfig,
  type CreditLimits,
  getCreditStatus,
  hashClientIp,
  nextUtcMidnight,
  resolveSigningSecret,
  signVisitorId,
  verifyVisitorCookie,
  VISITOR_ID_PATTERN,
} from "./credits";
import { createMemoryStore } from "./store/memory";
import type { KeyValueStore } from "./store/types";

const SECRET = "s".repeat(16) + "-test-signing-secret-0123456789";
const OTHER_SECRET = "o".repeat(16) + "-other-signing-secret-987654321";
const DAY_1 = new Date("2026-03-10T23:59:59.000Z");
const DAY_2 = new Date("2026-03-11T00:00:00.000Z");
const IP = "203.0.113.7";

/** Memory store driven by the same instant credits are given, so TTLs and UTC days move together. */
function storeAt(clock: { now: Date }): KeyValueStore {
  return createMemoryStore({ now: () => clock.now.getTime() });
}

/** Store whose calls are spied, so tests can prove which operations ran. */
function spiedStore(clock: { now: Date }) {
  const store = storeAt(clock);
  return {
    store,
    get: vi.spyOn(store, "get"),
    set: vi.spyOn(store, "set"),
    incr: vi.spyOn(store, "incr"),
    del: vi.spyOn(store, "del"),
  };
}

async function subject(limits: CreditLimits, now: Date, ip = IP) {
  return { visitorId: createVisitorId(), ipHash: await hashClientIp(ip, SECRET), limits, now };
}

describe("creditLimitsFromConfig", () => {
  it("derives the per-visitor, per-IP (3x) and global caps", () => {
    expect(creditLimitsFromConfig({ rateLimitPerDay: 3, demo: { signingSecret: null, dailyLimit: 30 } })).toEqual({
      perVisitor: 3,
      perIp: 9,
      globalDaily: 30,
    });
  });
});

describe("resolveSigningSecret", () => {
  it("uses the configured secret", () => {
    expect(resolveSigningSecret({ demo: { signingSecret: SECRET, dailyLimit: 30 } })).toEqual({
      secret: SECRET,
      ephemeral: false,
    });
  });

  it("falls back to one random ephemeral secret that is stable within the process", () => {
    const first = resolveSigningSecret({ demo: { signingSecret: null, dailyLimit: 30 } });
    const second = resolveSigningSecret({ demo: { signingSecret: null, dailyLimit: 5 } });
    expect(first.ephemeral).toBe(true);
    expect(first.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toEqual(first);
  });

  it("shares the ephemeral secret with separately loaded copies of the module", async () => {
    const first = resolveSigningSecret({ demo: { signingSecret: null, dailyLimit: 30 } });
    vi.resetModules();
    const copy = await import("./credits");
    expect(copy.resolveSigningSecret).not.toBe(resolveSigningSecret);
    expect(copy.resolveSigningSecret({ demo: { signingSecret: null, dailyLimit: 30 } })).toEqual(first);
  });
});

describe("visitor ids and cookies", () => {
  it("creates distinct 22-character base64url ids", () => {
    const ids = new Set(Array.from({ length: 200 }, () => createVisitorId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(VISITOR_ID_PATTERN);
  });

  it("round-trips a signed cookie", async () => {
    const id = createVisitorId();
    const cookie = await signVisitorId(id, SECRET);
    expect(cookie).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    expect(cookie.startsWith(`${id}.`)).toBe(true);
    expect(await verifyVisitorCookie(cookie, SECRET)).toBe(id);
  });

  it("signs deterministically per secret", async () => {
    const id = createVisitorId();
    expect(await signVisitorId(id, SECRET)).toBe(await signVisitorId(id, SECRET));
    expect(await signVisitorId(id, SECRET)).not.toBe(await signVisitorId(id, OTHER_SECRET));
  });

  it("rejects a tampered id, a tampered MAC and the wrong secret", async () => {
    const id = createVisitorId();
    const cookie = await signVisitorId(id, SECRET);
    const [, mac] = cookie.split(".");
    const otherId = createVisitorId();
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1);

    expect(await verifyVisitorCookie(`${otherId}.${mac}`, SECRET)).toBeNull();
    expect(await verifyVisitorCookie(`${flip(id, 0)}.${mac}`, SECRET)).toBeNull();
    expect(await verifyVisitorCookie(`${id}.${flip(mac, 10)}`, SECRET)).toBeNull();
    expect(await verifyVisitorCookie(`${id}.${flip(mac, 42)}`, SECRET)).toBeNull();
    expect(await verifyVisitorCookie(cookie, OTHER_SECRET)).toBeNull();
  });

  it("does not accept an IP hash as a cookie MAC (domain separation)", async () => {
    const id = createVisitorId();
    expect(await verifyVisitorCookie(`${id}.${await hashClientIp(id, SECRET)}`, SECRET)).toBeNull();
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
    ["no dot", "A".repeat(66)],
    ["id only", "A".repeat(22)],
    ["dot only", "."],
    ["overlong", `${"A".repeat(22)}.${"B".repeat(43)}C`],
    ["overlong (huge)", "A".repeat(100_000)],
    ["short MAC", `${"A".repeat(22)}.${"B".repeat(42)}`],
    ["short id", `${"A".repeat(21)}.${"B".repeat(44)}`],
    ["non-base64url id", `${"A".repeat(21)}+.${"B".repeat(43)}`],
    ["non-base64url MAC", `${"A".repeat(22)}.${"B".repeat(42)}/`],
    ["padding", `${"A".repeat(22)}.${"B".repeat(42)}=`],
    ["two dots", `${"A".repeat(22)}..${"B".repeat(42)}`],
    ["whitespace", ` ${"A".repeat(21)}.${"B".repeat(43)}`],
  ])("rejects a malformed value (%s) before any crypto", async (_name, value) => {
    const sign = vi.spyOn(crypto.subtle, "sign");
    try {
      expect(await verifyVisitorCookie(value, SECRET)).toBeNull();
      expect(sign).not.toHaveBeenCalled();
    } finally {
      sign.mockRestore();
    }
  });

  it("checks well-formed values with an HMAC (control for the test above)", async () => {
    const cookie = await signVisitorId(createVisitorId(), SECRET);
    const sign = vi.spyOn(crypto.subtle, "sign");
    try {
      await verifyVisitorCookie(cookie, SECRET);
      expect(sign).toHaveBeenCalledTimes(1);
    } finally {
      sign.mockRestore();
    }
  });

  it("refuses to sign a malformed id", async () => {
    await expect(signVisitorId("not a visitor id", SECRET)).rejects.toThrow(TypeError);
  });
});

describe("hashClientIp", () => {
  it("is deterministic per secret and never contains the IP", async () => {
    const hash = await hashClientIp(IP, SECRET);
    expect(hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await hashClientIp(IP, SECRET)).toBe(hash);
    expect(await hashClientIp(IP, OTHER_SECRET)).not.toBe(hash);
    expect(await hashClientIp("203.0.113.8", SECRET)).not.toBe(hash);
    expect(hash).not.toContain(IP);
    expect(hash).not.toContain("203");
  });

  it("keeps the raw IP out of every store key", async () => {
    const clock = { now: DAY_1 };
    const spy = spiedStore(clock);
    await consumeCredit(spy.store, await subject({ perVisitor: 3, perIp: 9, globalDaily: 30 }, DAY_1));
    const keys = [...spy.get.mock.calls, ...spy.incr.mock.calls].map(([key]) => key);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).not.toContain(IP);
  });
});

describe("creditKeys", () => {
  it("names the UTC-day counters", async () => {
    const visitorId = createVisitorId();
    const ipHash = await hashClientIp(IP, SECRET);
    expect(creditKeys({ visitorId, ipHash }, DAY_1)).toEqual({
      visitor: `credits:v:2026-03-10:${visitorId}`,
      ip: `credits:ip:2026-03-10:${ipHash}`,
      global: "credits:g:2026-03-10",
    });
    expect(creditKeys({ visitorId, ipHash }, DAY_2).global).toBe("credits:g:2026-03-11");
  });

  it("refuses untrusted text as key parts", async () => {
    const ipHash = await hashClientIp(IP, SECRET);
    expect(() => creditKeys({ visitorId: "../../run:x", ipHash }, DAY_1)).toThrow(TypeError);
    expect(() => creditKeys({ visitorId: createVisitorId(), ipHash: IP }, DAY_1)).toThrow(TypeError);
  });
});

describe("nextUtcMidnight", () => {
  it("returns the next UTC midnight", () => {
    expect(nextUtcMidnight(DAY_1)).toBe("2026-03-11T00:00:00.000Z");
    expect(nextUtcMidnight(DAY_2)).toBe("2026-03-12T00:00:00.000Z");
    expect(nextUtcMidnight(new Date("2026-12-31T12:00:00.000Z"))).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("consumeCredit", () => {
  it("allows the per-visitor cap, then denies with scope visitor", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const who = await subject({ perVisitor: 3, perIp: 9, globalDaily: 30 }, DAY_1);
    const resetAt = "2026-03-11T00:00:00.000Z";

    expect(await consumeCredit(store, who)).toEqual({ allowed: true, remaining: 2, resetAt });
    expect(await consumeCredit(store, who)).toEqual({ allowed: true, remaining: 1, resetAt });
    expect(await consumeCredit(store, who)).toEqual({ allowed: true, remaining: 0, resetAt });
    expect(await consumeCredit(store, who)).toEqual({ allowed: false, scope: "visitor", resetAt });
  });

  it("writes counters with the 2-day TTL", async () => {
    const clock = { now: DAY_1 };
    const spy = spiedStore(clock);
    const who = await subject({ perVisitor: 3, perIp: 9, globalDaily: 30 }, DAY_1);
    await consumeCredit(spy.store, who);
    const keys = creditKeys(who, DAY_1);
    expect(spy.incr).toHaveBeenCalledTimes(3);
    for (const key of [keys.visitor, keys.ip, keys.global]) {
      expect(spy.incr).toHaveBeenCalledWith(key, { ttlSeconds: CREDITS_TTL_SECONDS });
    }
    expect(CREDITS_TTL_SECONDS).toBe(172_800);
  });

  it("denies with scope ip when visitors sharing an IP reach the IP cap", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const limits = { perVisitor: 3, perIp: 4, globalDaily: 30 };
    const first = await subject(limits, DAY_1);
    const second = { ...first, visitorId: createVisitorId() };

    for (let i = 0; i < 3; i += 1) expect((await consumeCredit(store, first)).allowed).toBe(true);
    expect(await consumeCredit(store, second)).toMatchObject({ allowed: true, remaining: 0 });
    expect(await consumeCredit(store, second)).toMatchObject({ allowed: false, scope: "ip" });
  });

  it("denies with scope global once the global daily cap is reached", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const limits = { perVisitor: 3, perIp: 9, globalDaily: 2 };

    expect((await consumeCredit(store, await subject(limits, DAY_1, "198.51.100.1"))).allowed).toBe(true);
    expect((await consumeCredit(store, await subject(limits, DAY_1, "198.51.100.2"))).allowed).toBe(true);
    expect(await consumeCredit(store, await subject(limits, DAY_1, "198.51.100.3"))).toEqual({
      allowed: false,
      scope: "global",
      resetAt: "2026-03-11T00:00:00.000Z",
    });
  });

  it.each([
    ["visitor", { perVisitor: 1, perIp: 9, globalDaily: 30 }],
    ["ip", { perVisitor: 3, perIp: 1, globalDaily: 30 }],
    ["global", { perVisitor: 3, perIp: 9, globalDaily: 1 }],
  ] as const)("a denied pre-check (%s) writes nothing", async (scope, limits) => {
    const clock = { now: DAY_1 };
    const spy = spiedStore(clock);
    const who = await subject(limits, DAY_1);
    expect((await consumeCredit(spy.store, who)).allowed).toBe(true);
    spy.incr.mockClear();
    spy.set.mockClear();
    spy.del.mockClear();

    expect(await consumeCredit(spy.store, who)).toMatchObject({ allowed: false, scope });
    expect(spy.incr).not.toHaveBeenCalled();
    expect(spy.set).not.toHaveBeenCalled();
    expect(spy.del).not.toHaveBeenCalled();
  });

  it("starts fresh on the next UTC day", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const limits = { perVisitor: 1, perIp: 3, globalDaily: 1 };
    const who = await subject(limits, DAY_1);

    expect((await consumeCredit(store, who)).allowed).toBe(true);
    expect((await consumeCredit(store, who)).allowed).toBe(false);

    clock.now = DAY_2;
    expect(await consumeCredit(store, { ...who, now: DAY_2 })).toEqual({
      allowed: true,
      remaining: 0,
      resetAt: "2026-03-12T00:00:00.000Z",
    });
  });

  it("allows exactly the cap under 10 concurrent calls", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const who = await subject({ perVisitor: 3, perIp: 9, globalDaily: 30 }, DAY_1);

    const results = await Promise.all(Array.from({ length: 10 }, () => consumeCredit(store, who)));
    expect(results.filter((result) => result.allowed)).toHaveLength(3);
    for (const result of results.filter((r) => !r.allowed)) expect(result).toMatchObject({ scope: "visitor" });
  });

  it("counts Upstash-style numeric strings", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const who = await subject({ perVisitor: 3, perIp: 9, globalDaily: 30 }, DAY_1);
    await store.set(creditKeys(who, DAY_1).visitor, "3");
    expect(await consumeCredit(store, who)).toMatchObject({ allowed: false, scope: "visitor" });
  });
});

describe("getCreditStatus", () => {
  it("reports full credits for a new visitor without writing", async () => {
    const clock = { now: DAY_1 };
    const spy = spiedStore(clock);
    const who = await subject({ perVisitor: 3, perIp: 9, globalDaily: 30 }, DAY_1);

    expect(await getCreditStatus(spy.store, who)).toEqual({
      limit: 3,
      remaining: 3,
      globalLimit: 30,
      globalRemaining: 30,
      resetAt: "2026-03-11T00:00:00.000Z",
    });
    expect(spy.incr).not.toHaveBeenCalled();
    expect(spy.set).not.toHaveBeenCalled();
    expect(spy.del).not.toHaveBeenCalled();
  });

  it("reflects consumption, with remaining as the smaller of the visitor and IP headroom", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const limits = { perVisitor: 3, perIp: 4, globalDaily: 30 };
    const first = await subject(limits, DAY_1);
    const second = { ...first, visitorId: createVisitorId() };

    await consumeCredit(store, first);
    expect(await getCreditStatus(store, first)).toMatchObject({ remaining: 2, globalRemaining: 29 });

    await consumeCredit(store, first);
    await consumeCredit(store, first);
    // `second` has used nothing, but the shared IP has 1 credit left.
    expect(await getCreditStatus(store, second)).toMatchObject({ limit: 3, remaining: 1, globalRemaining: 27 });
    expect(await getCreditStatus(store, first)).toMatchObject({ remaining: 0 });

    // Reading status never consumes.
    expect(await getCreditStatus(store, second)).toMatchObject({ remaining: 1, globalRemaining: 27 });
  });

  it("never reports negative remaining after denied increments", async () => {
    const clock = { now: DAY_1 };
    const store = storeAt(clock);
    const who = await subject({ perVisitor: 1, perIp: 9, globalDaily: 30 }, DAY_1);
    await Promise.all(Array.from({ length: 5 }, () => consumeCredit(store, who)));
    expect(await getCreditStatus(store, who)).toMatchObject({ remaining: 0 });
  });
});
