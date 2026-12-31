/**
 * That nothing of an account is left after a deletion, whatever else was writing at that moment. The orders are the
 * same in every run (`interleave`), so a failure can be repeated.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as core from "../index";
import { createShareId, runKey } from "../runs/share";
import type { AccountStore } from "../store/types";
import { randomId } from "./crypto";
import { deleteAccountData } from "./delete-data";
import { deleteHistory, deleteHistoryRun, readHistory, recordHistory } from "./history";
import {
  accountEpochKey,
  accountPreviewKey,
  accountRunsKey,
  accountTallyKey,
  accountTriageKey,
  INITIAL_EPOCH,
  rateCounterKey,
} from "./keys";
import { HISTORY_DAYS } from "./limits";
import { endAllSessions, isEpochCurrent } from "./sessions";
import { readAccountSettings, saveAccountSettings } from "./settings";
import { createFailingStore, TEST_STORES, type TestStore } from "./test-stores";
import { addComment, readRunNotes, setFindingStatus, writePostedMarks } from "./triage";
import type { HistoryEntry } from "./types";

const ME = "583231";
const OTHER = "1";
const DAY = 86_400;
const always = async () => true;

afterEach(() => {
  vi.unstubAllGlobals();
});

it("is part of the public API of core", () => {
  for (const name of [
    "addComment",
    "clearPostedMarks",
    "deleteAccountData",
    "deleteComment",
    "deleteHistory",
    "deleteHistoryRun",
    "findHistoryEntry",
    "historyEntryOf",
    "isInHistory",
    "listHistory",
    "readAccountSettings",
    "readHistory",
    "readPostedMarks",
    "readRunNotes",
    "recordHistory",
    "saveAccountSettings",
    "setFindingStatus",
    "writePostedMarks",
  ]) {
    expect(typeof core[name as keyof typeof core], name).toBe("function");
  }
});

describe.each(TEST_STORES)("deleting on %s", (_kind, create) => {
  let test: TestStore;
  beforeEach(() => {
    test = create();
  });

  function newEntry(ageDays = 0): HistoryEntry {
    const now = test.now().getTime();
    return {
      v: 1,
      runId: createShareId(),
      createdAt: new Date(now - ageDays * DAY * 1000).toISOString(),
      expiresAt: new Date(now + 30 * DAY * 1000).toISOString(),
      target: { kind: "github_pr", owner: "acme", repo: "projects-api", number: 42 },
      label: "acme/projects-api#42",
      title: null,
      status: "done",
      simulated: false,
      provider: "anthropic",
      model: "claude-opus-5-5",
      mode: "single-agent",
      score: 4,
      critical: 0,
      warning: 2,
      info: 0,
      findingIds: ["f1", "f2"],
      durationMs: 1_000,
      costUsd: null,
      headSha: "a".repeat(40),
    };
  }

  /** Saves the run and then its entry, as the review route does. */
  async function finishRun(
    accountId: string,
    entry: HistoryEntry,
    stillAllowed: () => Promise<boolean>,
    store = test.store,
  ) {
    await store.set(runKey(entry.runId), { id: entry.runId }, { ttlSeconds: DAY });
    return recordHistory(store, accountId, entry, { stillAllowed, now: test.now() });
  }

  /** The epoch a session that begins now would have. */
  const currentEpoch = async () => (await test.store.get<string>(accountEpochKey(ME))) ?? INITIAL_EPOCH;
  const epochIs = (epoch: string, store: AccountStore) => () => isEpochCurrent(store, { accountId: ME, epoch });

  /** Everybody who can write about a run. */
  const writers = (entry: HistoryEntry) => {
    const ref = { accountId: ME, runId: entry.runId, now: test.now() };
    return [
      (store: AccountStore) => setFindingStatus(store, { ...ref, findingId: "f1", status: "resolved" }),
      (store: AccountStore) => addComment(store, { ...ref, findingId: "f2", text: "A private thought", secrets: [] }),
      (store: AccountStore) =>
        writePostedMarks(store, {
          accountId: ME,
          entry,
          findingIds: ["f1", "f2"],
          state: "unconfirmed",
          postId: randomId(),
          url: null,
          now: test.now(),
        }),
    ];
  };

  async function fill(accountId: string): Promise<HistoryEntry[]> {
    const entries = [newEntry(2), newEntry(1)];
    for (const entry of entries) {
      await finishRun(accountId, entry, always);
      const ref = { accountId, runId: entry.runId, now: test.now() };
      await setFindingStatus(test.store, { ...ref, findingId: "f1", status: "dismissed" });
      await addComment(test.store, { ...ref, findingId: "f1", text: "A private thought", secrets: [] });
    }
    await saveAccountSettings(test.store, accountId, { reviewMode: "multi-agent" }, { stillAllowed: always });
    await test.store.set(accountPreviewKey(accountId, entries[0].runId), { previewId: "x" }, { ttlSeconds: 900 });
    return entries;
  }

  it("leaves nothing of the account but the epoch and the counters, and nothing of others is touched", async () => {
    await fill(OTHER);
    const others = await test.keys();
    await fill(ME);
    const counter = rateCounterKey("write", ME, 1);
    await test.store.incr(counter, { ttlSeconds: 60 });

    await endAllSessions(test.store, ME);
    await deleteAccountData(test.store, ME);
    expect(await test.keys()).toEqual([...others, accountEpochKey(ME), counter].sort());
    expect(await readAccountSettings(test.store, ME)).toMatchObject({ reviewMode: "single-agent" });
    // An account without data is no failure.
    await expect(deleteAccountData(test.store, ME)).resolves.toBeUndefined();
  });

  it("leaves nothing of what other requests write at the same time", async () => {
    for (let seed = 0; seed < 40; seed += 1) {
      const epoch = await currentEpoch();
      const [entry] = await fill(ME);
      const late = newEntry();
      const results = await test.interleave<unknown>(seed, [
        // With few others the deletion gets further before they are done.
        ...(seed % 4 === 0 ? writers(entry) : []),
        (store) => finishRun(ME, late, epochIs(epoch, store), store),
        (store) =>
          saveAccountSettings(store, ME, { reviewMode: "multi-agent" }, { stillAllowed: epochIs(epoch, store) }),
        async (store) => {
          await endAllSessions(store, ME);
          await deleteAccountData(store, ME);
        },
      ]);
      expect(results.map((result) => result.status)).not.toContain("rejected");
      expect(await test.keys(), `seed ${seed}`).toEqual([accountEpochKey(ME)]);
    }
  });

  it("takes back what arrives when everything is gone already", async () => {
    await fill(ME);
    await endAllSessions(test.store, ME);
    await deleteAccountData(test.store, ME);
    const stillAllowed = epochIs(INITIAL_EPOCH, test.store);
    expect(await saveAccountSettings(test.store, ME, { reviewMode: "multi-agent" }, { stillAllowed })).toBe(false);
    expect(await finishRun(ME, newEntry(), stillAllowed)).toBe(false);
    expect(await test.keys()).toEqual([accountEpochKey(ME)]);
  });

  it("leaves no notes when one review is deleted while they are written", async () => {
    const kept = newEntry();
    await finishRun(ME, kept, always);
    for (let seed = 0; seed < 40; seed += 1) {
      const entry = newEntry();
      await finishRun(ME, entry, always);
      const results = await test.interleave<unknown>(seed, [
        ...writers(entry),
        seed % 2 === 0
          ? (store) => deleteHistoryRun(store, ME, entry.runId)
          : async (store) => {
              await deleteHistory(store, ME);
              await finishRun(ME, kept, always, store);
            },
      ]);
      expect(results.map((result) => result.status)).not.toContain("rejected");
      expect(await test.dump(), `seed ${seed}`).not.toContain(entry.runId);
      expect(await test.keys(), `seed ${seed}`).toEqual([accountRunsKey(ME), runKey(kept.runId)]);
    }
  });

  it("leaves no notes when a review gets too old while they are written", async () => {
    for (let seed = 0; seed < 40; seed += 1) {
      const entry = newEntry(HISTORY_DAYS);
      await finishRun(ME, entry, always);
      const later = new Date(test.now().getTime() + 1);
      await test.interleave<unknown>(seed, [...writers(entry), (store) => readHistory(store, ME, later)]);
      expect(await test.keys(), `seed ${seed}`).not.toContain(accountTriageKey(ME, entry.runId));
      expect(await test.keys(), `seed ${seed}`).not.toContain(accountTallyKey(ME));
      await test.store.del(runKey(entry.runId));
    }
  });

  it("keeps a review that is finished while only the history is deleted", async () => {
    for (let seed = 0; seed < 40; seed += 1) {
      await fill(ME);
      const late = newEntry();
      const [recorded] = await test.interleave<unknown>(seed, [
        (store) => finishRun(ME, late, epochIs(INITIAL_EPOCH, store), store),
        (store) => deleteHistory(store, ME),
      ]);
      expect(recorded).toEqual({ status: "fulfilled", value: true });
      const left = await readHistory(test.store, ME, test.now());
      // Either it was there in time and went with the others, link included, or it is whole.
      expect(left.length === 1, `seed ${seed}`).toBe((await test.store.get(runKey(late.runId))) !== null);
      await deleteHistory(test.store, ME);
    }
  });

  it("can be repeated after it failed at any point", async () => {
    await endAllSessions(test.store, ME);
    for (const carriedOut of [false, true]) {
      for (let at = 1; ; at += 1) {
        await fill(ME);
        const failed = await deleteAccountData(createFailingStore(test.store, { at, carriedOut }), ME).then(
          () => false,
          () => true,
        );
        if (failed) await deleteAccountData(test.store, ME);
        expect(await test.keys(), `operation ${at}`).toEqual([accountEpochKey(ME)]);
        if (!failed) break;
      }
    }
  });

  it("does not take back a note because somebody signed out meanwhile", async () => {
    const entry = newEntry();
    await finishRun(ME, entry, always);
    for (let seed = 0; seed < 20; seed += 1) {
      await test.interleave<unknown>(seed, [
        (store) =>
          setFindingStatus(store, {
            accountId: ME,
            runId: entry.runId,
            findingId: "f1",
            status: "resolved",
            now: test.now(),
          }),
        (store) => endAllSessions(store, ME),
      ]);
      const notes = (await readRunNotes(test.store, { accountId: ME, runId: entry.runId, now: test.now() }))?.notes;
      expect(notes?.f1.status, `seed ${seed}`).toBe("resolved");
    }
  });
});
