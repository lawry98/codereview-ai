import { describe, expect, it } from "vitest";

import { createShareId } from "../runs/share";
import {
  ACCOUNT_TTL_SECONDS,
  accountEpochKey,
  accountPreviewKey,
  accountRunsKey,
  accountSessionsKey,
  accountSettingsKey,
  accountTallyKey,
  accountTriageKey,
  commentField,
  parseTriageField,
  postedField,
  postLockKey,
  rateCounterKey,
  refreshLockKey,
  replacedSessionKey,
  sessionKey,
  sessionTokenKey,
  statusField,
  triageTtlSeconds,
} from "./keys";

const HASH = "0123456789abcdef".repeat(4);
const RUN = "AbCdEfGhIjKlMnOpQrStU_";
const COMMENT = "abcdefghijklmnopqrst-_";

describe("store keys of the accounts", () => {
  it("are the documented ones", () => {
    expect([
      sessionKey(HASH),
      sessionTokenKey(HASH),
      replacedSessionKey(HASH),
      refreshLockKey(HASH),
      accountEpochKey("583231"),
      accountSessionsKey("583231"),
      accountRunsKey("583231"),
      accountTallyKey("583231"),
      accountTriageKey("583231", RUN),
      accountSettingsKey("583231"),
      accountPreviewKey("583231", RUN),
      postLockKey("583231", RUN),
      rateCounterKey("write", "583231", 2_944_411),
      rateCounterKey("byok-save", "a_b-C", "2026-12-29"),
    ]).toEqual([
      `sess:${HASH}`,
      `sess:${HASH}:token`,
      `sess:${HASH}:replaced`,
      `sess:${HASH}:refresh-lock`,
      "acct:583231:epoch",
      "acct:583231:sessions",
      "acct:583231:runs",
      "acct:583231:tally",
      `acct:583231:triage:${RUN}`,
      "acct:583231:settings",
      `acct:583231:preview:${RUN}`,
      `acct:583231:post-lock:${RUN}`,
      "rl:write:583231:2944411",
      "rl:byok-save:a_b-C:2026-12-29",
    ]);
    expect([statusField("f1"), commentField("f1", COMMENT), postedField("f12")]).toEqual([
      "s:f1",
      `c:f1:${COMMENT}`,
      "p:f12",
    ]);
  });

  it("take every share id", () => {
    const id = createShareId();
    expect(accountTriageKey("1", id)).toBe(`acct:1:triage:${id}`);
  });

  it.each(["", "0", "01", "-1", "1:runs", "1\n", "octocat", "1".repeat(21), " 1"])("refuse the account id %j", (id) => {
    for (const key of [accountEpochKey, accountSessionsKey, accountRunsKey, accountTallyKey, accountSettingsKey]) {
      expect(() => key(id)).toThrow(TypeError);
    }
    expect(() => accountTriageKey(id, RUN)).toThrow(TypeError);
    expect(() => postLockKey(id, RUN)).toThrow(TypeError);
    expect(() => accountPreviewKey(id, RUN)).toThrow(TypeError);
  });

  it("refuse a number where text belongs", () => {
    expect(() => accountRunsKey(583231 as unknown as string)).toThrow(TypeError);
  });

  it.each(["", "demo-fastapi-orders-abc", "../x", `${RUN}:x`, RUN.slice(1), "demo-aaaaaaaaaaaaaaaaa"])("refuse the run id %j", (id) => {
    expect(() => accountTriageKey("1", id)).toThrow(TypeError);
    expect(() => postLockKey("1", id)).toThrow(TypeError);
  });

  it.each(["", HASH.slice(1), HASH.toUpperCase(), `${HASH}:token`])("refuse the session hash %j", (hash) => {
    for (const key of [sessionKey, sessionTokenKey, refreshLockKey]) expect(() => key(hash)).toThrow(TypeError);
  });

  it("refuse a rate counter that could collide with another or hold an address", () => {
    expect(() => rateCounterKey("write:1", "2", 3)).toThrow(TypeError);
    expect(() => rateCounterKey("write", "192.0.2.1", 3)).toThrow(TypeError);
    expect(() => rateCounterKey("write", "1:2", 3)).toThrow(TypeError);
    expect(() => rateCounterKey("write", "1", -3)).toThrow(TypeError);
    expect(() => rateCounterKey("write", "1", 1.5)).toThrow(TypeError);
  });

  it("refuse finding and comment ids that are none", () => {
    for (const id of ["", "f", "g1", "f1:x", "F1", "f1234567890"]) {
      expect(() => statusField(id)).toThrow(TypeError);
      expect(() => postedField(id)).toThrow(TypeError);
      expect(() => commentField(id, COMMENT)).toThrow(TypeError);
    }
    expect(() => commentField("f1", "short")).toThrow(TypeError);
  });
});

describe("parseTriageField", () => {
  it("reads back what the builders make", () => {
    expect(parseTriageField(statusField("f3"))).toEqual({ kind: "status", findingId: "f3" });
    expect(parseTriageField(postedField("f3"))).toEqual({ kind: "posted", findingId: "f3" });
    expect(parseTriageField(commentField("f3", COMMENT))).toEqual({ kind: "comment", findingId: "f3", commentId: COMMENT });
  });

  it.each(["", "s", "s:", "s:x1", "s:f1:x", "p:f1:", "c:f1", "c:f1:short", `c:f1:${COMMENT}:x`, "x:f1", "__proto__"])(
    "knows nothing of %j",
    (field) => {
      expect(parseTriageField(field)).toBeNull();
    },
  );
});

describe("lifetimes", () => {
  it("keep the epoch longer than any session", () => {
    expect(ACCOUNT_TTL_SECONDS.epoch).toBeGreaterThan(ACCOUNT_TTL_SECONDS.session);
  });

  it("keep notes a day longer than their run, and a day when it is already over", () => {
    const now = new Date("2026-12-29T12:00:00.000Z");
    expect(triageTtlSeconds("2026-12-29T13:00:00.000Z", now)).toBe(3_600 + 86_400);
    expect(triageTtlSeconds("2026-12-29T12:00:00.500Z", now)).toBe(1 + 86_400);
    expect(triageTtlSeconds("2026-11-01T00:00:00.000Z", now)).toBe(86_400);
  });
});
