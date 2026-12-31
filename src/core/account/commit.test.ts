import { describe, expect, it, vi } from "vitest";

import { createMemoryStore } from "../store/memory";
import { commitWrite } from "./commit";
import { accountRunsKey, accountTriageKey, statusField } from "./keys";

function steps(overrides: Partial<Parameters<typeof commitWrite>[0]> = {}) {
  const order: string[] = [];
  return {
    order,
    write: vi.fn(async () => void order.push("write")),
    stillAllowed: vi.fn(async () => {
      order.push("look");
      return true;
    }),
    undo: vi.fn(async () => void order.push("undo")),
    ...overrides,
  };
}

describe("commitWrite", () => {
  it("writes, looks again and keeps it", async () => {
    const s = steps();
    expect(await commitWrite(s)).toBe(true);
    expect(s.order).toEqual(["write", "look"]);
  });

  it("takes back what is no longer allowed", async () => {
    const s = steps({ stillAllowed: async () => false });
    expect(await commitWrite(s)).toBe(false);
    expect(s.order).toEqual(["write", "undo"]);
  });

  it("looks at a write that failed as well, because it may have arrived", async () => {
    const failure = new Error("connection lost");
    const write = async () => {
      throw failure;
    };
    const kept = steps({ write });
    await expect(commitWrite(kept)).rejects.toBe(failure);
    expect(kept.order).toEqual(["look"]);

    const gone = steps({ write, stillAllowed: async () => false });
    await expect(commitWrite(gone)).rejects.toBe(failure);
    expect(gone.order).toEqual(["undo"]);

    const broken = steps({ write, stillAllowed: () => Promise.reject(new Error("also down")) });
    await expect(commitWrite(broken)).rejects.toBe(failure);
    expect(broken.order).toEqual([]);
  });

  it("removes nothing while it cannot tell whether the write is allowed", async () => {
    const s = steps({ stillAllowed: () => Promise.reject(new Error("down")) });
    await expect(commitWrite(s)).rejects.toThrow("down");
    expect(s.order).toEqual(["write"]);
  });

  it("says so when taking back failed", async () => {
    const s = steps({ stillAllowed: async () => false, undo: () => Promise.reject(new Error("down")) });
    await expect(commitWrite(s)).rejects.toThrow("down");
  });

  it("leaves nothing behind when everything is deleted while a request is writing", async () => {
    const store = createMemoryStore();
    const run = "AbCdEfGhIjKlMnOpQrStU_";
    const runs = accountRunsKey("1");
    const triage = accountTriageKey("1", run);
    await store.hashSet(runs, run, {}, { ttlSeconds: 60 });

    const note = () =>
      commitWrite({
        write: () => store.hashSet(triage, statusField("f1"), "resolved", { ttlSeconds: 60 }),
        stillAllowed: async () => (await store.hashGet(runs, run)) !== null,
        undo: () => store.del(triage),
      });
    expect(await note()).toBe(true);

    // The deletion takes the run out of the list first, then the notes; the request writes in between and afterwards.
    await store.hashDelete(runs, [run]);
    const between = note();
    await store.del(triage);
    expect(await between).toBe(false);
    expect(await note()).toBe(false);
    expect((await store.hashGetAll(triage)).size).toBe(0);
  });
});
