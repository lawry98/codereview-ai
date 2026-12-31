import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createShareId } from "../runs/share";
import type { AccountStore } from "../store/types";
import { randomId } from "./crypto";
import { listHistory, recordHistory } from "./history";
import {
  accountRunsKey,
  accountTallyKey,
  accountTriageKey,
  commentField,
  postedField,
  RECORD_ID_PATTERN,
  statusField,
} from "./keys";
import { MAX_COMMENT_CHARS, MAX_COMMENTS_PER_RUN } from "./limits";
import { createFailingStore, TEST_STORES, type TestStore } from "./test-stores";
import {
  addComment,
  type AddCommentResult,
  clearPostedMarks,
  deleteComment,
  type FindingNotes,
  readPostedMarks,
  readRunNotes,
  setFindingStatus,
  writePostedMarks,
} from "./triage";
import type { HistoryEntry } from "./types";

const ME = "583231";
const OTHER = "1";
const DAY = 86_400;
const REVIEW_URL = "https://github.com/acme/projects-api/pull/42#pullrequestreview-7";

// Assembled at runtime, so the repo never contains a credential-shaped text.
const SERVER_KEY = "sk-" + "ant-" + "api03-" + "Q7w8E9r0".repeat(5);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(TEST_STORES)("notes on %s", (_kind, create) => {
  let test: TestStore;
  let run: HistoryEntry;
  let ref: { accountId: string; runId: string; now: Date };
  beforeEach(async () => {
    test = create();
    run = await addRun(ME);
    ref = { accountId: ME, runId: run.runId, now: test.now() };
  });

  /** A run of 30 days with the findings f1, f2 and f4. */
  async function addRun(accountId: string): Promise<HistoryEntry> {
    const now = test.now();
    const entry: HistoryEntry = {
      v: 1,
      runId: createShareId(),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + 30 * DAY * 1000).toISOString(),
      target: { kind: "github_pr", owner: "acme", repo: "projects-api", number: 42 },
      label: "acme/projects-api#42",
      title: "Add projects",
      status: "done",
      simulated: false,
      provider: "anthropic",
      model: "claude-opus-5-5",
      mode: "single-agent",
      score: 4,
      critical: 1,
      warning: 2,
      info: 0,
      findingIds: ["f1", "f2", "f4"],
      durationMs: 1_000,
      costUsd: null,
      headSha: "a".repeat(40),
    };
    await recordHistory(test.store, accountId, entry, { stillAllowed: async () => true, now });
    return entry;
  }

  const setStatus = (findingId: string, status: FindingNotes["status"], store = test.store) =>
    setFindingStatus(store, { ...ref, findingId, status });
  const comment = (text: string, findingId = "f1", store = test.store) =>
    addComment(store, { ...ref, findingId, text, secrets: [SERVER_KEY] });
  const notes = async () => (await readRunNotes(test.store, ref))?.notes;
  const tally = async () => {
    const items = await listHistory(test.store, ME, test.now());
    return items.map(({ resolved, dismissed }) => ({ resolved, dismissed }));
  };

  describe("status", () => {
    it("resolves, dismisses and opens again, and the history counts it", async () => {
      expect(await readRunNotes(test.store, ref)).toEqual({ entry: run, notes: {} });
      expect(await setStatus("f1", "resolved")).toEqual({
        status: "resolved",
        statusAt: run.createdAt,
        comments: [],
        posted: null,
      });
      expect(await setStatus("f2", "resolved")).toMatchObject({ status: "resolved" });
      expect(await setStatus("f4", "dismissed")).toMatchObject({ status: "dismissed" });
      expect(await tally()).toEqual([{ resolved: 2, dismissed: 1 }]);

      expect(await setStatus("f1", "dismissed")).toMatchObject({ status: "dismissed" });
      expect(await tally()).toEqual([{ resolved: 1, dismissed: 2 }]);

      expect(await setStatus("f1", "open")).toEqual({ status: "open", statusAt: null, comments: [], posted: null });
      expect(await setStatus("f1", "open")).toMatchObject({ status: "open" });
      expect(await tally()).toEqual([{ resolved: 1, dismissed: 1 }]);
      expect(Object.keys((await notes()) ?? {}).sort()).toEqual(["f2", "f4"]);
    });

    it("says since when a finding is handled, and forgets it when the finding is opened again", async () => {
      await setStatus("f1", "resolved");
      ref.now = new Date(ref.now.getTime() + 60_000);
      await comment("Another note does not change the date.");
      expect((await notes())?.f1.statusAt).toBe(run.createdAt);
      expect(await setStatus("f1", "dismissed")).toMatchObject({ statusAt: ref.now.toISOString() });
      expect((await notes())?.f1.statusAt).toBe(ref.now.toISOString());
      expect(await setStatus("f1", "open")).toMatchObject({ status: "open", statusAt: null });
      expect((await notes())?.f1.statusAt).toBeNull();
    });

    it("keeps the comments of a finding whose status changes", async () => {
      await comment("Look at the caller first.");
      expect(await setStatus("f1", "resolved")).toMatchObject({
        status: "resolved",
        comments: [{ text: "Look at the caller first." }],
      });
      expect(await setStatus("f1", "open")).toMatchObject({ status: "open", comments: [{}] });
    });

    it("counts right when several findings change at the same time", async () => {
      for (let seed = 0; seed < 60; seed += 1) {
        const [a, b, c] =
          seed % 2 === 0
            ? (["resolved", "dismissed", "resolved"] as const)
            : (["open", "open", "dismissed"] as const);
        const results = await test.interleave(seed, [
          (store) => setStatus("f1", a, store),
          (store) => setStatus("f2", b, store),
          (store) => setStatus("f4", c, store),
        ]);
        expect(results.every((result) => result.status === "fulfilled" && result.value !== null)).toBe(true);
        const statuses = [a, b, c];
        expect(await tally(), `seed ${seed}`).toEqual([
          {
            resolved: statuses.filter((status) => status === "resolved").length,
            dismissed: statuses.filter((status) => status === "dismissed").length,
          },
        ]);
      }
    });

    it("ends with one of two changes of the same finding, and counts that one", async () => {
      for (let seed = 0; seed < 40; seed += 1) {
        await test.interleave<unknown>(seed, [
          (store) => setStatus("f1", "resolved", store),
          (store) => setStatus("f1", "dismissed", store),
          (store) => comment(`Comment ${seed}`, "f1", store),
        ]);
        const now = (await notes())?.f1;
        expect(now?.comments, `seed ${seed}`).toHaveLength(seed + 1);
        expect(await tally(), `seed ${seed}`).toEqual([
          now?.status === "resolved" ? { resolved: 1, dismissed: 0 } : { resolved: 0, dismissed: 1 },
        ]);
      }
    });

    it("puts a tally right that a failure left behind, when the change is repeated", async () => {
      for (const carriedOut of [false, true]) {
        for (let at = 1; ; at += 1) {
          await setStatus("f1", "open");
          const failing = createFailingStore(test.store, { at, carriedOut });
          const failed = await setStatus("f1", "resolved", failing).then(
            () => false,
            () => true,
          );
          if (failed) await setStatus("f1", "resolved");
          expect(await tally(), `operation ${at}`).toEqual([{ resolved: 1, dismissed: 0 }]);
          if (!failed) break;
        }
      }
    });
  });

  describe("comments", () => {
    it("keeps them oldest first, each on its finding, and deletes one", async () => {
      const first = await comment("First");
      ref.now = new Date(ref.now.getTime() + 1);
      const second = await comment("Second\nwith a line");
      await comment("Elsewhere", "f2");
      if (!first.ok || !second.ok) throw new Error("not added");
      expect(first.comment).toEqual({ id: expect.stringMatching(RECORD_ID_PATTERN), text: "First", at: run.createdAt });
      expect((await notes())?.f1.comments).toEqual([first.comment, second.comment]);

      const { accountId, runId } = ref;
      const target = { accountId, runId, findingId: "f1", commentId: first.comment.id };
      expect(await deleteComment(test.store, { ...target, findingId: "f2" })).toBe(false);
      expect(await deleteComment(test.store, { ...target, accountId: OTHER })).toBe(false);
      expect(await deleteComment(test.store, target)).toBe(true);
      expect(await deleteComment(test.store, target)).toBe(false);
      expect((await notes())?.f1.comments).toEqual([second.comment]);
      expect(await tally()).toEqual([{ resolved: 0, dismissed: 0 }]);
    });

    it("cleans the text", async () => {
      const result = await comment("\u0007  One\r\ntwo\rthree\tfour \u202eevil\u2066\u0000 ü 🙂 <b>&amp;</b>\n\n");
      expect(result).toMatchObject({ ok: true, comment: { text: "One\ntwo\nthree\tfour evil ü 🙂 <b>&amp;</b>" } });
      expect((await notes())?.f1.comments).toMatchObject([{ text: "One\ntwo\nthree\tfour evil ü 🙂 <b>&amp;</b>" }]);
    });

    it("refuses an empty and a too long one, and stores nothing", async () => {
      for (const text of ["", " \n\t ", "\u0000\u202e"]) {
        expect(await comment(text)).toEqual({ ok: false, reason: "empty" });
      }
      expect(await comment("x".repeat(MAX_COMMENT_CHARS + 1))).toEqual({ ok: false, reason: "too_long" });
      expect(await notes()).toEqual({});
      // Line ends count as the one character they become.
      expect(await comment(`x${"\r\n".repeat(MAX_COMMENT_CHARS - 2)}x`)).toMatchObject({ ok: true });
    });

    it("hides a whole secret and never says anything about a part of one", async () => {
      const whole = await comment(`Remove ${SERVER_KEY} here`);
      expect(whole).toMatchObject({ ok: true, comment: { text: "Remove [REDACTED] here" } });
      expect(await test.dump()).not.toContain(SERVER_KEY);
      // A guess that is right and one that is wrong in the last character get the same answer. The letter in front
      // keeps the general patterns for keys out of it.
      for (let length = 8; length < SERVER_KEY.length; length += 1) {
        const start = SERVER_KEY.slice(0, length);
        for (const guess of [start, `${start.slice(0, -1)}#`]) {
          for (const text of [`x${guess}`, `x${guess}\u2026`]) {
            const result = await comment(text, "f2");
            if (!result.ok) throw new Error("not added");
            expect(result.comment.text).toBe(text);
            await deleteComment(test.store, { ...ref, findingId: "f2", commentId: result.comment.id });
          }
        }
      }
    });

    it("never holds more than the limit in one run, also when they come at the same time", async () => {
      const ids: string[] = [];
      for (let i = 0; i < MAX_COMMENTS_PER_RUN; i += 1) {
        const result = await comment(`Comment ${i}`, i % 2 === 0 ? "f1" : "f2");
        if (result.ok) ids.push(result.comment.id);
      }
      expect(ids).toHaveLength(MAX_COMMENTS_PER_RUN);
      expect(await comment("One more", "f4")).toEqual({ ok: false, reason: "too_many" });
      // The limit is for comments only.
      expect(await setStatus("f1", "resolved")).toMatchObject({ status: "resolved" });

      let findingId = "f1";
      for (let seed = 0; seed < 20; seed += 1) {
        await deleteComment(test.store, { ...ref, findingId, commentId: ids[seed * 2] });
        findingId = "f1";
        const results = await test.interleave(seed, [1, 2, 3].map((n) => (store) => comment(`Late ${n}`, "f1", store)));
        const added = results.filter((result) => result.status === "fulfilled" && result.value.ok);
        const all = Object.values((await notes()) ?? {}).flatMap(({ comments }) => comments);
        expect(all.length, `seed ${seed}`).toBeLessThanOrEqual(MAX_COMMENTS_PER_RUN);
        expect(all.length, `seed ${seed}`).toBe(MAX_COMMENTS_PER_RUN - 1 + added.length);
        // The place that is left free by a tie can be taken.
        if (added.length === 0) expect(await comment("Now")).toMatchObject({ ok: true });
      }
    });

    it("adds a comment once when the same request comes twice, and keeps what was stored first", async () => {
      const commentId = randomId();
      const add = (text: string, findingId = "f1") =>
        addComment(test.store, { ...ref, findingId, commentId, text, secrets: [] });
      const first = await add("Only once");
      if (!first.ok) throw new Error(first.reason);
      expect(first.comment).toMatchObject({ id: commentId, text: "Only once" });
      test.advance(60);
      expect(await add("Only once")).toEqual(first);
      expect(await add("Something else")).toEqual(first);
      expect((await notes())?.f1.comments).toEqual([first.comment]);
      // At the same moment too.
      const otherId = randomId();
      const twice = await test.interleave(
        3,
        [0, 1].map(() => (store) => addComment(store, { ...ref, findingId: "f1", commentId: otherId, text: "Two", secrets: [] })),
      );
      expect(twice.every((result) => result.status === "fulfilled" && result.value.ok)).toBe(true);
      expect((await notes())?.f1.comments.map(({ text }) => text).sort()).toEqual(["Only once", "Two"]);
      // The id is one inside the finding.
      await add("On another one", "f4");
      expect((await notes())?.f4.comments).toMatchObject([{ id: commentId, text: "On another one" }]);
    });

    it("answers a repeated request also when the review has as many comments as it can hold", async () => {
      const commentId = randomId();
      const add = () => addComment(test.store, { ...ref, findingId: "f1", commentId, text: "First", secrets: [] });
      const first = await add();
      for (let i = 1; i < MAX_COMMENTS_PER_RUN; i += 1) await comment(`${i}`);
      expect(await comment("One too many")).toMatchObject({ reason: "too_many" });
      expect(await add()).toEqual(first);
    });

    it("adds a comment once when it is sent again after a failure", async () => {
      for (let at = 1; ; at += 1) {
        const failing = createFailingStore(test.store, { at, length: 1, carriedOut: true });
        const failed = await comment("Again", "f1", failing).then(
          () => false,
          () => true,
        );
        if (failed) await comment("Again");
        const kept = (await notes())?.f1.comments ?? [];
        expect(kept.length, `operation ${at}`).toBe(1);
        await deleteComment(test.store, { ...ref, findingId: "f1", commentId: kept[0].id });
        if (!failed) break;
      }
    });

    it("keeps a comment that the repeated request was told of, also when the first one fails after that", async () => {
      for (let at = 1; ; at += 1) {
        const commentId = randomId();
        const add = (store: AccountStore) =>
          addComment(store, { ...ref, findingId: "f1", commentId, text: "Once", secrets: [] });
        let second: AddCommentResult | null = null;
        const failing = createFailingStore(test.store, {
          at,
          length: 1,
          meanwhile: async () => {
            second = await add(test.store);
          },
        });
        const failed = await add(failing).then(
          () => false,
          () => true,
        );
        if (!failed) break;
        expect(second, `operation ${at}`).toMatchObject({ ok: true, comment: { id: commentId } });
        expect((await notes())?.f1.comments.map(({ id }) => id), `operation ${at}`).toEqual([commentId]);
        await deleteComment(test.store, { ...ref, findingId: "f1", commentId });
      }
    });
  });

  describe("who may", () => {
    it("answers in the same way for a foreign and an unknown run and for a finding that was not kept", async () => {
      const foreign = await addRun(OTHER);
      const before = await test.dump();
      for (const [runId, findingId] of [
        [foreign.runId, "f1"],
        [createShareId(), "f1"],
        ["../../x", "f1"],
        ["__proto__", "f1"],
        [run.runId, "f3"],
        [run.runId, ""],
        [run.runId, "f1:x"],
        [run.runId, "constructor"],
      ]) {
        const target = { ...ref, runId, findingId };
        expect(await setFindingStatus(test.store, { ...target, status: "resolved" }), runId).toBeNull();
        expect(await setFindingStatus(test.store, { ...target, status: "open" }), runId).toBeNull();
        expect(await addComment(test.store, { ...target, text: "Hello", secrets: [] }), runId).toEqual({
          ok: false,
          reason: "not_found",
        });
        expect(await deleteComment(test.store, { ...target, commentId: randomId() }), runId).toBe(false);
        if (runId !== run.runId) expect(await readRunNotes(test.store, { ...ref, runId }), runId).toBeNull();
      }
      expect(await deleteComment(test.store, { ...ref, findingId: "f1", commentId: "../x" })).toBe(false);
      expect(await test.dump()).toBe(before);
    });

    it("keeps the notes of two accounts apart", async () => {
      const foreign = await addRun(OTHER);
      await setStatus("f1", "resolved");
      const theirs = { ...ref, accountId: OTHER, runId: foreign.runId };
      await addComment(test.store, { ...theirs, findingId: "f1", text: "Mine", secrets: [] });
      expect((await notes())?.f1).toMatchObject({ status: "resolved", comments: [] });
      expect((await readRunNotes(test.store, theirs))?.notes.f1).toMatchObject({
        status: "open",
        comments: [{ text: "Mine" }],
      });
    });
  });

  describe("how long", () => {
    it("ends the notes a day after the run, and keeps the tally", async () => {
      await setStatus("f1", "resolved");
      test.advance(20 * DAY);
      ref.now = test.now();
      await comment("A write does not make them last longer than the run.");
      test.advance(11 * DAY - 1);
      ref.now = test.now();
      expect(Object.keys((await notes()) ?? {})).toEqual(["f1"]);
      expect(await setStatus("f2", "dismissed")).toMatchObject({ status: "dismissed" });

      test.advance(1);
      ref.now = test.now();
      expect(await readRunNotes(test.store, ref)).toBeNull();
      expect(await setStatus("f4", "dismissed")).toBeNull();
      expect(await comment("Too late")).toEqual({ ok: false, reason: "not_found" });
      expect(await tally()).toEqual([{ resolved: 1, dismissed: 1 }]);
      test.advance(DAY);
      expect(await test.keys()).toEqual([accountRunsKey(ME), accountTallyKey(ME)]);
    });
  });

  it("skips fields it cannot read", async () => {
    await setStatus("f2", "resolved");
    const key = accountTriageKey(ME, run.runId);
    const id = randomId();
    for (const [field, value] of [
      [statusField("f1"), { v: 1, status: "wontfix", at: run.createdAt }],
      [statusField("f4"), "resolved"],
      [commentField("f1", id), { v: 1, id: randomId(), text: "Another id", at: run.createdAt }],
      [commentField("f1", randomId()), { v: 1, id, text: "", at: run.createdAt }],
      [postedField("f1"), { v: 1, state: "posted", postId: id, at: run.createdAt, url: "https://evil.example/" }],
      ["x:f1", {}],
      ["__proto__", {}],
    ] as const) {
      await test.store.hashSet(key, field, value, { ttlSeconds: DAY });
    }
    expect(Object.keys((await notes()) ?? {})).toEqual(["f2"]);
    expect(await readPostedMarks(test.store, ref)).toEqual(new Map());
    await setStatus("f2", "resolved");
    expect(await tally()).toEqual([{ resolved: 1, dismissed: 0 }]);
  });

  describe("posting marks", () => {
    const postId = randomId();

    it("marks findings as sent, then as posted", async () => {
      const mark = { accountId: ME, entry: run, findingIds: ["f1", "f2"], postId, now: test.now() };
      expect(await writePostedMarks(test.store, { ...mark, state: "unconfirmed", url: null })).toBe(true);
      expect((await notes())?.f1).toEqual({
        status: "open",
        statusAt: null,
        comments: [],
        posted: { url: null, unconfirmed: true },
      });
      expect(await readPostedMarks(test.store, ref)).toEqual(
        new Map(["f1", "f2"].map((id) => [id, { v: 1, state: "unconfirmed", postId, at: run.createdAt, url: null }])),
      );
      expect(await writePostedMarks(test.store, { ...mark, state: "posted", url: REVIEW_URL })).toBe(true);
      expect((await notes())?.f2.posted).toEqual({ url: REVIEW_URL, unconfirmed: false });
      // Handled is something else.
      expect(await tally()).toEqual([{ resolved: 0, dismissed: 0 }]);
    });

    it("clears only the marks of the post that is named", async () => {
      const mark = { accountId: ME, entry: run, state: "unconfirmed" as const, url: null, now: test.now() };
      const other = randomId();
      await setStatus("f1", "resolved");
      await writePostedMarks(test.store, { ...mark, findingIds: ["f1", "f2"], postId });
      await writePostedMarks(test.store, { ...mark, findingIds: ["f2"], postId: other });
      await clearPostedMarks(test.store, { ...ref, findingIds: ["f1", "f2", "f4"], postId });
      expect([...(await readPostedMarks(test.store, ref)).keys()]).toEqual(["f2"]);
      expect((await notes())?.f1).toMatchObject({ status: "resolved", posted: null });
      await clearPostedMarks(test.store, { ...ref, findingIds: ["f2"], postId: other });
      expect(await readPostedMarks(test.store, ref)).toEqual(new Map());
    });

    it("refuses a mark that it could not read again, before anything is written", async () => {
      const mark = { accountId: ME, entry: run, state: "posted" as const, postId, now: test.now() };
      const before = await test.dump();
      const write = (overrides: object) =>
        writePostedMarks(test.store, { ...mark, findingIds: ["f1"], url: REVIEW_URL, ...overrides });
      await expect(write({ url: "https://github.com.evil.example/x" })).rejects.toThrow();
      await expect(write({ postId: "short" })).rejects.toThrow();
      await expect(write({ findingIds: ["f1", "nope"] })).rejects.toThrow(TypeError);
      expect(await test.dump()).toBe(before);
    });

    it("says so when the store failed, once nothing is on its way any more", async () => {
      let started = 0;
      let arrived = 0;
      const store: AccountStore = Object.assign(Object.create(test.store) as AccountStore, {
        hashSet: async (...args: Parameters<AccountStore["hashSet"]>) => {
          started += 1;
          if (started === 1) throw new Error("The store is down.");
          await new Promise((resolve) => setTimeout(resolve, 5));
          await test.store.hashSet(...args);
          arrived += 1;
        },
      });
      const mark = { accountId: ME, entry: run, findingIds: ["f1", "f2", "f4"], postId, now: test.now() };
      await expect(writePostedMarks(store, { ...mark, state: "unconfirmed", url: null })).rejects.toThrow("down");
      expect(arrived).toBe(2);
      expect([...(await readPostedMarks(test.store, ref)).keys()].sort()).toEqual(["f2", "f4"]);
    });
  });
});
