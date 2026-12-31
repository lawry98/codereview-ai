import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  done,
  failure,
  reviewedSource,
  richRun,
  SINGLE_INPUTS,
  singleRun,
  stampRun,
} from "../../test/run-fixtures";
import { InputError } from "../errors";
import { RUN_STOP_REASONS, type RunEvent } from "../events";
import type { RunRecording } from "../runs/recording";
import { createShareId, loadRun, runKey, saveRun } from "../runs/share";
import {
  deleteHistory,
  deleteHistoryRun,
  findHistoryEntry,
  historyEntryOf,
  isInHistory,
  listHistory,
  readHistory,
  recordHistory,
} from "./history";
import { accountPreviewKey, accountRunsKey, accountTallyKey, accountTriageKey, statusField } from "./keys";
import { HISTORY_DAYS, MAX_HISTORY_ENTRIES } from "./limits";
import { createFailingStore, TEST_STORES, type TestStore } from "./test-stores";
import { type HistoryEntry, HistoryEntrySchema } from "./types";

const ME = "583231";
const OTHER = "1";
const DAY = 86_400;
const always = async () => true;

// Assembled at runtime, so the repo never contains a credential-shaped text.
const OWN_KEY = "sk-" + "ant-" + "api03-" + "Q7w8E9r0".repeat(5);

afterEach(() => {
  vi.unstubAllGlobals();
});

function recording(events: RunEvent[], overrides: Partial<RunRecording> = {}): RunRecording {
  const end = events.at(-1);
  const runBy =
    end?.type === "done" ? end : { provider: "anthropic" as const, model: "claude-opus-5-5", simulated: false };
  return {
    v: 1,
    id: createShareId(),
    createdAt: events[0].ts,
    expiresAt: "2027-01-19T09:30:00.000Z",
    target: { kind: "github_pr", owner: "acme", repo: "projects-api", number: 42 },
    label: "acme/projects-api#42",
    provider: runBy.provider,
    model: runBy.model,
    simulated: runBy.simulated,
    events,
    source: reviewedSource(),
    ...overrides,
  };
}

/** An entry that is `ageDays` old. */
function entry(now: Date, ageDays: number, overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  const createdAt = new Date(now.getTime() - ageDays * DAY * 1000).toISOString();
  return { ...historyEntryOf(recording(singleRun())), createdAt, ...overrides };
}

describe("historyEntryOf", () => {
  it("keeps the figures of a multi-agent run and only the kept findings", () => {
    const run = recording(richRun());
    expect(historyEntryOf(run)).toEqual({
      v: 1,
      runId: run.id,
      createdAt: "2026-12-20T09:30:00.000Z",
      expiresAt: "2027-01-19T09:30:00.000Z",
      target: { kind: "github_pr", owner: "acme", repo: "projects-api", number: 42 },
      label: "acme/projects-api#42",
      title: run.source?.title,
      status: "done",
      simulated: false,
      provider: "anthropic",
      model: "claude-opus-5-5",
      mode: "multi-agent",
      score: 3,
      critical: 1,
      warning: 2,
      info: 3,
      findingIds: ["f1", "f2", "f4", "f5", "f7", "f8"],
      durationMs: 74_300,
      costUsd: null,
      headSha: run.source?.headSha,
    });
    expect(run.source?.title).toEqual(expect.any(String));
  });

  it("keeps the cost of a single-agent run, and that a run was simulated", () => {
    expect(historyEntryOf(recording(singleRun({ costUsd: 0.0421 })))).toMatchObject({
      mode: "single-agent",
      costUsd: 0.0421,
      critical: 1,
      warning: 1,
      info: 0,
    });
    const simulated = recording(singleRun({ simulated: true, provider: "mock", model: "mock-1" }));
    expect(historyEntryOf(simulated)).toMatchObject({ simulated: true, provider: "mock", costUsd: null });
  });

  it.each(RUN_STOP_REASONS)("knows whether %s means that the run stopped early", (stopReason) => {
    const { stoppedEarly } = historyEntryOf(recording(singleRun({ stopReason })));
    expect(stoppedEarly).toBe(stopReason === "finished" ? undefined : true);
  });

  it("does not say of a failed run, or of an old one without a reason, that it stopped early", () => {
    const failed = recording(stampRun([...SINGLE_INPUTS, failure()]), { source: undefined });
    for (const run of [failed, recording(singleRun({ stopReason: undefined }))]) {
      expect(historyEntryOf(run)).not.toHaveProperty("stoppedEarly");
    }
  });

  it("keeps a failed run with the findings it had, and the mode it was asked for", () => {
    const failed = recording(stampRun([...SINGLE_INPUTS, failure()]), { source: undefined });
    expect(historyEntryOf(failed)).toMatchObject({
      status: "error",
      score: null,
      durationMs: null,
      costUsd: null,
      title: null,
      headSha: null,
      mode: "single-agent",
      findingIds: ["f4", "f1"],
    });
    const early = recording(stampRun([failure()]), { source: undefined });
    expect(historyEntryOf(early, { mode: "multi-agent" })).toMatchObject({ mode: "multi-agent", findingIds: [] });
    // What the events say counts more.
    expect(historyEntryOf(recording(singleRun()), { mode: "multi-agent" }).mode).toBe("single-agent");
  });

  it("takes repositories and demo examples", () => {
    const repo = { kind: "github_repo", owner: "acme", repo: "web", ref: null } as const;
    expect(historyEntryOf(recording(singleRun(), { target: repo, label: "acme/web" })).target).toEqual(repo);
    const demo = { kind: "demo", slug: "js-jwt-decode" } as const;
    const entryOfDemo = historyEntryOf(recording(singleRun(), { target: demo, source: undefined }));
    expect(entryOfDemo).toMatchObject({ target: demo, title: null, headSha: null });
  });

  it("refuses runs that have no place in a history", () => {
    expect(() => historyEntryOf(recording(singleRun(), { target: null }))).toThrow(InputError);
    expect(() => historyEntryOf(recording(singleRun(), { expiresAt: null }))).toThrow(InputError);
    expect(() => historyEntryOf(recording(singleRun(), { id: "demo-js-jwt-decode" }))).toThrow(InputError);
  });

  it("leaves out finding ids that nobody can refer to, and never more than fit", () => {
    const events = stampRun([
      { type: "finding", finding: { ...finding("f1") } },
      { type: "finding", finding: { ...finding("f1") } },
      { type: "finding", finding: { ...finding("../f2") } },
      ...Array.from({ length: 120 }, (_, i) => ({ type: "finding" as const, finding: finding(`f${i + 2}`) })),
      done({ findingCount: 123 }),
    ]);
    const { findingIds, warning } = historyEntryOf(recording(events));
    expect(findingIds).toHaveLength(100);
    expect(findingIds.slice(0, 3)).toEqual(["f1", "f2", "f3"]);
    expect(warning).toBe(123);
  });
});

function finding(id: string) {
  return {
    id,
    category: "bug",
    severity: "warning",
    file: "a.js",
    line: 1,
    endLine: null,
    issue: "Issue",
    suggestion: "Suggestion",
    fixedCode: null,
  } as const;
}

describe.each(TEST_STORES)("history on %s", (_kind, create) => {
  let test: TestStore;
  beforeEach(() => {
    test = create();
  });

  /** Records an entry with a share link, a status, a tally and a preview. */
  async function record(accountId: string, item: HistoryEntry): Promise<void> {
    await test.store.set(runKey(item.runId), "run", { ttlSeconds: DAY });
    expect(await recordHistory(test.store, accountId, item, { stillAllowed: always, now: test.now() })).toBe(true);
    await test.store.hashSet(accountTriageKey(accountId, item.runId), statusField("f1"), "note", { ttlSeconds: DAY });
    await test.store.hashSet(
      accountTallyKey(accountId),
      item.runId,
      { resolved: 1, dismissed: 0 },
      { ttlSeconds: DAY },
    );
    await test.store.set(accountPreviewKey(accountId, item.runId), item.runId, { ttlSeconds: DAY });
  }

  it("lists what was recorded, newest first, without what is for the server", async () => {
    const [old, recent] = [entry(test.now(), 3), entry(test.now(), 1)];
    await recordHistory(test.store, ME, recent, { stillAllowed: always, now: test.now() });
    await recordHistory(test.store, ME, old, { stillAllowed: always, now: test.now() });
    await test.store.hashSet(accountTallyKey(ME), old.runId, { resolved: 2, dismissed: 1 }, { ttlSeconds: DAY });

    const items = await listHistory(test.store, ME, test.now());
    expect(items.map((item) => [item.runId, item.resolved, item.dismissed, item.linkAlive])).toEqual([
      [recent.runId, 0, 0, true],
      [old.runId, 2, 1, true],
    ]);
    expect(items[0]).not.toHaveProperty("v");
    expect(items[0]).not.toHaveProperty("findingIds");
    expect(items[0]).toMatchObject({ title: recent.title, headSha: recent.headSha, target: recent.target });
    expect(await listHistory(test.store, OTHER, test.now())).toEqual([]);
  });

  it("keeps an entry after its run has ended, and says that the link is gone", async () => {
    const item = entry(test.now(), 0, { expiresAt: new Date(test.now().getTime() + 30 * DAY * 1000).toISOString() });
    await recordHistory(test.store, ME, item, { stillAllowed: always, now: test.now() });
    test.advance(30 * DAY - 1);
    expect(await listHistory(test.store, ME, test.now())).toMatchObject([{ linkAlive: true }]);
    test.advance(1);
    expect(await listHistory(test.store, ME, test.now())).toMatchObject([{ runId: item.runId, linkAlive: false }]);
  });

  it("knows only the account's own runs, whatever the id looks like", async () => {
    const item = entry(test.now(), 0);
    await record(ME, item);
    expect(await findHistoryEntry(test.store, ME, item.runId, test.now())).toEqual(item);
    for (const [accountId, runId] of [
      [OTHER, item.runId],
      [ME, createShareId()],
      [ME, "../../etc/passwd"],
      [ME, "__proto__"],
      [ME, ""],
      [ME, "demo-js-jwt-decode"],
    ]) {
      expect(await findHistoryEntry(test.store, accountId, runId, test.now()), runId).toBeNull();
      expect(await isInHistory(test.store, accountId, runId), runId).toBe(false);
    }
    // An account id only ever comes from a session, so a wrong one is a mistake here and not an answer.
    await expect(findHistoryEntry(test.store, "1:runs", item.runId)).rejects.toThrow(TypeError);
  });

  it("does not store a visitor's own key, wherever it was in the run", async () => {
    const run = recording(singleRun(), {
      label: `acme/projects-api@${OWN_KEY}`,
      source: reviewedSource({ title: `Use ${OWN_KEY} for now` }),
    });
    const saved = await saveRun(test.store, run, { ttlSeconds: DAY, secrets: [OWN_KEY], cutSecrets: [OWN_KEY] });
    if (!saved.saved) throw new Error("not saved");
    const item = historyEntryOf(saved.recording);
    await recordHistory(test.store, ME, item, { stillAllowed: always, now: test.now() });

    expect(item).toMatchObject({ label: "acme/projects-api@[REDACTED]", title: "Use [REDACTED] for now" });
    expect(await test.dump()).not.toContain(OWN_KEY.slice(0, 16));
    expect(await loadRun(test.store, run.id)).not.toBeNull();
  });

  describe("limits", () => {
    it("removes the oldest when there is one too many, with its notes but not its share link", async () => {
      const oldest = entry(test.now(), 200);
      await record(ME, oldest);
      for (let i = 0; i < MAX_HISTORY_ENTRIES - 1; i += 1) await put(entry(test.now(), 100 - i / 10));
      expect(await readHistory(test.store, ME, test.now())).toHaveLength(MAX_HISTORY_ENTRIES);
      expect(await isInHistory(test.store, ME, oldest.runId)).toBe(true);

      const latest = entry(test.now(), 0);
      await recordHistory(test.store, ME, latest, { stillAllowed: always, now: test.now() });
      const raw = await test.store.hashGetAll(accountRunsKey(ME));
      expect(raw.size).toBe(MAX_HISTORY_ENTRIES);
      expect(raw.has(latest.runId)).toBe(true);
      expect(raw.has(oldest.runId)).toBe(false);
      expect(await test.keys()).toEqual([accountRunsKey(ME), runKey(oldest.runId)].sort());

      // Several at the same time agree on which ones go.
      let newer = 0;
      for (let seed = 0; seed < 15; seed += 1) {
        const added = [1, 2, 3].map(() => entry(test.now(), -(newer += 0.001)));
        await test.interleave(
          seed,
          added.map((item) => (store) => recordHistory(store, ME, item, { stillAllowed: always, now: test.now() })),
        );
        const left = await test.store.hashGetAll(accountRunsKey(ME));
        expect(left.size, `seed ${seed}`).toBe(MAX_HISTORY_ENTRIES);
        expect(added.every((item) => left.has(item.runId)), `seed ${seed}`).toBe(true);
      }
      expect((await readHistory(test.store, ME, test.now())).at(-1)?.createdAt).not.toBe(oldest.createdAt);

      async function put(item: HistoryEntry) {
        await test.store.hashSet(accountRunsKey(ME), item.runId, item, { ttlSeconds: HISTORY_DAYS * DAY });
      }
    });

    it("drops what is older than the limit when it is read", async () => {
      const [old, young] = [entry(test.now(), HISTORY_DAYS - 1), entry(test.now(), HISTORY_DAYS - 3)];
      await record(ME, old);
      await record(ME, young);
      test.advance(DAY);
      expect(await readHistory(test.store, ME, test.now())).toEqual([young, old]);
      test.advance(1);
      expect(await findHistoryEntry(test.store, ME, old.runId, test.now())).toBeNull();
      expect(await readHistory(test.store, ME, test.now())).toEqual([young]);
      expect(await isInHistory(test.store, ME, old.runId)).toBe(false);
    });

    it("answers although dropping fails, and tries again the next time", async () => {
      const [old, young] = [entry(test.now(), HISTORY_DAYS + 1), entry(test.now(), 1)];
      for (const item of [old, young]) {
        await test.store.hashSet(accountRunsKey(ME), item.runId, item, { ttlSeconds: DAY });
      }
      const failing = createFailingStore(test.store, { at: 2 });
      expect(await readHistory(failing, ME, test.now())).toEqual([young]);
      expect(await isInHistory(test.store, ME, old.runId)).toBe(true);
      await readHistory(test.store, ME, test.now());
      expect(await isInHistory(test.store, ME, old.runId)).toBe(false);
    });

    it("leaves out an entry it cannot read, and does not remove it", async () => {
      const good = entry(test.now(), 1);
      await recordHistory(test.store, ME, good, { stillAllowed: always, now: test.now() });
      const newer = { ...entry(test.now(), 0), v: 2 };
      const elsewhere = createShareId();
      for (const [field, value] of [
        [newer.runId, newer],
        [elsewhere, entry(test.now(), 0)],
        ["odd", "text"],
      ] as const) {
        await test.store.hashSet(accountRunsKey(ME), field, value, { ttlSeconds: DAY });
      }
      expect((await listHistory(test.store, ME, test.now())).map((item) => item.runId)).toEqual([good.runId]);
      expect(await findHistoryEntry(test.store, ME, newer.runId, test.now())).toBeNull();
      expect(await findHistoryEntry(test.store, ME, elsewhere, test.now())).toBeNull();
      expect((await test.store.hashGetAll(accountRunsKey(ME))).size).toBe(4);
      // It is still the account's own, so it can be deleted.
      expect(await deleteHistoryRun(test.store, ME, newer.runId)).toBe(true);
      await deleteHistory(test.store, ME);
      expect(await test.keys()).toEqual([]);
    });
  });

  describe("recording while something else happens", () => {
    it("takes back the entry and the run when the sign-in ended meanwhile", async () => {
      const item = entry(test.now(), 0);
      await test.store.set(runKey(item.runId), "run");
      expect(await recordHistory(test.store, ME, item, { stillAllowed: async () => false })).toBe(false);
      expect(await test.keys()).toEqual([]);
    });

    it("leaves the saved run alone when the store fails", async () => {
      const item = entry(test.now(), 0);
      await test.store.set(runKey(item.runId), "run");
      const failing = createFailingStore(test.store, { at: 1 });
      await expect(recordHistory(failing, ME, item, { stillAllowed: always })).rejects.toThrow("down");
      expect(await test.keys()).toEqual([runKey(item.runId)]);
    });
  });

  describe("deleting", () => {
    it("removes one review with everything that belongs to it, and nothing else", async () => {
      const [mine, kept, foreign] = [entry(test.now(), 1), entry(test.now(), 2), entry(test.now(), 3)];
      await record(ME, mine);
      await record(ME, kept);
      await record(OTHER, foreign);
      const before = await test.dump();

      expect(await deleteHistoryRun(test.store, OTHER, mine.runId)).toBe(false);
      expect(await deleteHistoryRun(test.store, ME, createShareId())).toBe(false);
      expect(await deleteHistoryRun(test.store, ME, "../x")).toBe(false);
      expect(await test.dump()).toBe(before);

      expect(await deleteHistoryRun(test.store, ME, mine.runId)).toBe(true);
      expect(await test.dump()).not.toContain(mine.runId);
      expect(await test.keys()).toEqual(
        [
          accountRunsKey(ME),
          accountTallyKey(ME),
          accountTriageKey(ME, kept.runId),
          accountPreviewKey(ME, kept.runId),
          runKey(kept.runId),
          accountPreviewKey(OTHER, foreign.runId),
          accountRunsKey(OTHER),
          accountTallyKey(OTHER),
          accountTriageKey(OTHER, foreign.runId),
          runKey(foreign.runId),
        ].sort(),
      );
      expect(await deleteHistoryRun(test.store, ME, mine.runId)).toBe(false);
    });

    it("removes all reviews, also notes whose entry is gone", async () => {
      const items = [1, 2, 3].map((age) => entry(test.now(), age));
      for (const item of items) await record(ME, item);
      await record(OTHER, entry(test.now(), 1));
      await test.store.hashDelete(accountRunsKey(ME), [items[0].runId]);
      await deleteHistory(test.store, ME);
      expect((await test.keys()).filter((key) => !key.startsWith(`acct:${OTHER}:`))).toEqual([
        expect.stringMatching(/^run:/),
      ]);
      await expect(deleteHistory(test.store, ME)).resolves.toBeUndefined();
    });

    it("can be repeated after it failed at any point", async () => {
      for (const carriedOut of [false, true]) {
        for (let at = 1; ; at += 1) {
          const items = [entry(test.now(), 1), entry(test.now(), 2)];
          for (const item of items) await record(ME, item);
          const failing = createFailingStore(test.store, { at, carriedOut });
          const failed = await deleteHistory(failing, ME).then(
            () => false,
            () => true,
          );
          if (failed) await deleteHistory(test.store, ME);
          expect(await test.keys(), `operation ${at}`).toEqual([]);

          await record(ME, items[0]);
          const again = createFailingStore(test.store, { at, carriedOut });
          await deleteHistoryRun(again, ME, items[0].runId).catch(() =>
            deleteHistoryRun(test.store, ME, items[0].runId),
          );
          expect(await test.keys(), `operation ${at}`).toEqual([]);
          if (!failed) break;
        }
      }
    });
  });

  it("writes entries that it can read again", async () => {
    const item = entry(test.now(), 0);
    await recordHistory(test.store, ME, item, { stillAllowed: always, now: test.now() });
    expect(HistoryEntrySchema.parse(await test.store.hashGet(accountRunsKey(ME), item.runId))).toEqual(item);
  });
});
