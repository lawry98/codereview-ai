import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { accountSettingsKey } from "./keys";
import { readAccountSettings, saveAccountSettings } from "./settings";
import { createFailingStore, TEST_STORES, type TestStore } from "./test-stores";
import { DEFAULT_ACCOUNT_SETTINGS } from "./types";

const ME = "583231";
const always = { stillAllowed: async () => true };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(TEST_STORES)("settings on %s", (_kind, create) => {
  let test: TestStore;
  beforeEach(() => {
    test = create();
  });

  it("starts with the defaults and keeps what is saved, per account", async () => {
    expect(await readAccountSettings(test.store, ME)).toEqual(DEFAULT_ACCOUNT_SETTINGS);
    expect(await saveAccountSettings(test.store, ME, { reviewMode: "multi-agent" }, always)).toBe(true);
    expect(await readAccountSettings(test.store, ME)).toEqual({ v: 1, reviewMode: "multi-agent" });
    expect(await readAccountSettings(test.store, "1")).toEqual(DEFAULT_ACCOUNT_SETTINGS);
    test.advance(400 * 86_400);
    expect(await readAccountSettings(test.store, ME)).toEqual(DEFAULT_ACCOUNT_SETTINGS);
  });

  it("falls back to the defaults for settings it cannot read", async () => {
    for (const stored of [{ v: 2, reviewMode: "multi-agent" }, { v: 1, reviewMode: "both" }, "text", null]) {
      await test.store.set(accountSettingsKey(ME), stored);
      expect(await readAccountSettings(test.store, ME)).toEqual(DEFAULT_ACCOUNT_SETTINGS);
    }
  });

  it("stores nothing for a sign-in that ended meanwhile", async () => {
    const stillAllowed = async () => false;
    expect(await saveAccountSettings(test.store, ME, { reviewMode: "multi-agent" }, { stillAllowed })).toBe(false);
    expect(await test.keys()).toEqual([]);
  });

  it("passes on that the store failed", async () => {
    const failing = createFailingStore(test.store, { at: 1 });
    await expect(readAccountSettings(failing, ME)).rejects.toThrow("down");
    await expect(saveAccountSettings(failing, ME, { reviewMode: "multi-agent" }, always)).rejects.toThrow("down");
  });
});
