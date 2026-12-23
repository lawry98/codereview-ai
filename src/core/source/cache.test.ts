import { describe, expect, it } from "vitest";

import { SourceError } from "../errors";
import { cachedSource, FileReadBudgetError, isCachedSource, isFileReadBudgetError } from "./cache";
import { createMemorySource } from "./memory";
import type { CodeSource } from "./types";

type Method = "info" | "changedFiles" | "listFiles" | "readFile";

/** Wraps a memory source, counting calls per method and failing the next `failures[method]` calls. */
function spySource(failures: Partial<Record<Method, number>> = {}) {
  const inner = createMemorySource({
    info: { label: "spy" },
    files: { "src/a.ts": "a", "src/b.ts": "b" },
    changedFiles: [],
    kind: "github_pr",
  });
  const calls: Record<Method, number> = { info: 0, changedFiles: 0, listFiles: 0, readFile: 0 };
  const readPaths: string[] = [];
  const maybeFail = (method: Method) => {
    calls[method]++;
    if ((failures[method] ?? 0) > 0) {
      failures[method]!--;
      throw new SourceError("unavailable");
    }
  };
  const source: CodeSource = {
    kind: inner.kind,
    info: async (options) => {
      maybeFail("info");
      return inner.info(options);
    },
    changedFiles: async (options) => {
      maybeFail("changedFiles");
      return inner.changedFiles(options);
    },
    listFiles: async (options) => {
      maybeFail("listFiles");
      return inner.listFiles(options);
    },
    readFile: async (path, options) => {
      readPaths.push(path);
      maybeFail("readFile");
      return inner.readFile(path, options);
    },
  };
  return { source, calls, readPaths };
}

describe("cachedSource", () => {
  it("keeps kind and memoises every method", async () => {
    const { source, calls, readPaths } = spySource();
    const cached = cachedSource(source);
    expect(cached.kind).toBe("github_pr");

    for (let i = 0; i < 3; i++) {
      expect((await cached.info()).label).toBe("spy");
      expect(await cached.changedFiles()).toEqual([]);
      expect(await cached.listFiles()).toHaveLength(2);
      expect((await cached.readFile("src/a.ts")).content).toBe("a");
    }
    expect(calls).toEqual({ info: 1, changedFiles: 1, listFiles: 1, readFile: 1 });

    await cached.readFile("src/b.ts");
    expect(calls.readFile).toBe(2);
    expect(readPaths).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("keys reads by normalised path", async () => {
    const { source, calls, readPaths } = spySource();
    const cached = cachedSource(source);
    await cached.readFile("./src//a.ts");
    await cached.readFile("src/a.ts/");
    await cached.readFile("src/a.ts");
    expect(calls.readFile).toBe(1);
    expect(readPaths).toEqual(["src/a.ts"]);
  });

  it("shares one in-flight call between concurrent callers", async () => {
    const { source, calls } = spySource();
    const cached = cachedSource(source);
    const results = await Promise.all([cached.listFiles(), cached.listFiles(), cached.listFiles()]);
    expect(results[0]).toBe(results[1]);
    expect(calls.listFiles).toBe(1);
  });

  it("evicts a rejected call so the next call retries", async () => {
    const { source, calls } = spySource({ info: 1, readFile: 2 });
    const cached = cachedSource(source);

    await expect(cached.info()).rejects.toBeInstanceOf(SourceError);
    expect((await cached.info()).label).toBe("spy");
    await cached.info();
    expect(calls.info).toBe(2);

    await expect(cached.readFile("src/a.ts")).rejects.toMatchObject({ kind: "unavailable" });
    await expect(cached.readFile("src/a.ts")).rejects.toMatchObject({ kind: "unavailable" });
    expect((await cached.readFile("src/a.ts")).content).toBe("a");
    await cached.readFile("src/a.ts");
    expect(calls.readFile).toBe(3);
  });

  it("evicts a synchronous throw from the underlying source", async () => {
    let calls = 0;
    const inner = createMemorySource({ info: { label: "sync" }, files: {} });
    const cached = cachedSource({
      ...inner,
      kind: inner.kind,
      info: () => {
        calls++;
        if (calls === 1) throw new SourceError("unavailable");
        return inner.info();
      },
    });
    await expect(cached.info()).rejects.toBeInstanceOf(SourceError);
    expect((await cached.info()).label).toBe("sync");
    expect(calls).toBe(2);
  });

  it("rejects invalid paths without calling the source", async () => {
    const { source, calls } = spySource();
    const cached = cachedSource(source);
    await expect(cached.readFile("../etc/passwd")).rejects.toMatchObject({ kind: "invalid_path" });
    expect(calls.readFile).toBe(0);
  });

  it("does not wrap a cached source twice", () => {
    const { source } = spySource();
    const cached = cachedSource(source);
    expect(isCachedSource(source)).toBe(false);
    expect(isCachedSource(cached)).toBe(true);
    expect(cachedSource(cached)).toBe(cached);
  });

  it("rejects with the caller's abort reason without breaking the shared entry", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const inner = createMemorySource({ info: { label: "slow" }, files: {} });
    let calls = 0;
    const cached = cachedSource({
      ...inner,
      kind: inner.kind,
      info: async () => {
        calls++;
        await gate;
        return inner.info();
      },
    });

    const controller = new AbortController();
    const reason = new Error("caller gave up");
    const aborted = cached.info({ signal: controller.signal });
    const patient = cached.info();
    controller.abort(reason);
    await expect(aborted).rejects.toBe(reason);

    release();
    expect((await patient).label).toBe("slow");
    expect((await cached.info()).label).toBe("slow");
    expect(calls).toBe(1);

    // An already-aborted signal rejects even when the value is cached.
    await expect(cached.info({ signal: controller.signal })).rejects.toBe(reason);
  });
});

describe("cachedSource file-read budget", () => {
  const BUDGET_MESSAGE = "This review has used its budget of 2 file reads; work with the files already read.";

  /** A memory source with files a..d whose reads are counted; `failPaths` reject with `not_found` once each. */
  function budgetSource(failPaths: string[] = []) {
    const inner = createMemorySource({
      info: { label: "budget" },
      files: { "a.ts": "a", "b.ts": "b", "c.ts": "c", "d.ts": "d" },
    });
    const reads: string[] = [];
    const pending = new Set(failPaths);
    const source: CodeSource = {
      ...inner,
      kind: inner.kind,
      readFile: async (path, options) => {
        reads.push(path);
        if (pending.delete(path)) throw new SourceError("not_found");
        return inner.readFile(path, options);
      },
    };
    return { source, reads };
  }

  it("counts cache misses, keeps hits free and refuses reads beyond the budget without calling the source", async () => {
    const { source, reads } = budgetSource();
    const cached = cachedSource(source, { maxFileReads: 2 });

    expect((await cached.readFile("a.ts")).content).toBe("a");
    expect((await cached.readFile("./a.ts")).content).toBe("a");
    expect((await cached.readFile("b.ts")).content).toBe("b");
    expect(reads).toEqual(["a.ts", "b.ts"]);

    const refused = await cached.readFile("c.ts").then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(FileReadBudgetError);
    expect(refused).toBeInstanceOf(SourceError);
    expect(isFileReadBudgetError(refused)).toBe(true);
    expect(refused).toMatchObject({
      kind: "unavailable",
      code: "source_unavailable",
      retryable: false,
      message: BUDGET_MESSAGE,
      maxFileReads: 2,
    });
    expect(reads).toEqual(["a.ts", "b.ts"]);

    // Files already read stay free after the budget is used; the refusal is not cached, and stays a refusal.
    expect((await cached.readFile("b.ts")).content).toBe("b");
    await expect(cached.readFile("c.ts")).rejects.toMatchObject({ message: BUDGET_MESSAGE });
    await expect(cached.readFile("d.ts")).rejects.toBeInstanceOf(FileReadBudgetError);
    expect(reads).toEqual(["a.ts", "b.ts"]);
    expect(isFileReadBudgetError(new SourceError("unavailable"))).toBe(false);
  });

  it("counts a failed load that reached the source, but not an invalid path or the other methods", async () => {
    const { source, reads } = budgetSource(["a.ts"]);
    const cached = cachedSource(source, { maxFileReads: 2 });
    await cached.info();
    await cached.listFiles();
    await expect(cached.readFile("../secret")).rejects.toMatchObject({ kind: "invalid_path" });
    await expect(cached.readFile("a.ts")).rejects.toMatchObject({ kind: "not_found" });
    expect((await cached.readFile("a.ts")).content).toBe("a");
    await expect(cached.readFile("b.ts")).rejects.toBeInstanceOf(FileReadBudgetError);
    expect(reads).toEqual(["a.ts", "a.ts"]);
  });

  it("shares one budget between concurrent misses without overshooting it", async () => {
    const { source, reads } = budgetSource();
    const cached = cachedSource(source, { maxFileReads: 2 });
    const outcomes = await Promise.allSettled(["a.ts", "b.ts", "a.ts", "c.ts", "d.ts"].map((p) => cached.readFile(p)));
    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
      "rejected",
      "rejected",
    ]);
    expect(reads).toEqual(["a.ts", "b.ts"]);
  });

  it("never loosens a budget when wrapped again (looser, omitted or Infinity)", async () => {
    const { source, reads } = budgetSource();
    const cached = cachedSource(source, { maxFileReads: 1 });
    expect(cachedSource(cached, { maxFileReads: 100 })).toBe(cached);
    expect(cachedSource(cached)).toBe(cached);
    expect(cachedSource(cached, { maxFileReads: Number.POSITIVE_INFINITY })).toBe(cached);
    await cached.readFile("a.ts");
    await expect(cachedSource(cached, { maxFileReads: 100 }).readFile("b.ts")).rejects.toMatchObject({
      message: "This review has used its budget of 1 file reads; work with the files already read.",
    });
    expect(reads).toEqual(["a.ts"]);
  });

  it("lets a later budget tighten an earlier budget-less wrap, so wrapping first cannot disable it", async () => {
    const { source, reads } = budgetSource();
    const inner = cachedSource(source);
    const cached = cachedSource(inner, { maxFileReads: 2 });
    expect(cached).toBe(inner);
    expect(isCachedSource(cached)).toBe(true);

    await cached.readFile("a.ts");
    await inner.readFile("b.ts");
    const refused = await inner.readFile("c.ts").then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(FileReadBudgetError);
    expect(refused).toMatchObject({ maxFileReads: 2, message: BUDGET_MESSAGE });
    expect(reads).toEqual(["a.ts", "b.ts"]);

    // A budget-less or looser wrap after the tightening does not lift it.
    await expect(cachedSource(cached).readFile("d.ts")).rejects.toBeInstanceOf(FileReadBudgetError);
    await expect(cachedSource(cached, { maxFileReads: 10 }).readFile("d.ts")).rejects.toBeInstanceOf(
      FileReadBudgetError,
    );
    expect((await cached.readFile("a.ts")).content).toBe("a");
    expect(reads).toEqual(["a.ts", "b.ts"]);
  });

  it("tightens to the minimum of every finite budget and counts reads already made", async () => {
    const { source, reads } = budgetSource();
    const cached = cachedSource(source, { maxFileReads: 3 });
    await cached.readFile("a.ts");
    await cached.readFile("b.ts");

    // Tightened below the reads already made: no new loads, cached files stay free.
    expect(cachedSource(cached, { maxFileReads: 5 })).toBe(cached);
    expect(cachedSource(cached, { maxFileReads: 1 })).toBe(cached);
    expect(cachedSource(cached, { maxFileReads: 2 })).toBe(cached);
    await expect(cached.readFile("c.ts")).rejects.toMatchObject({
      maxFileReads: 1,
      message: "This review has used its budget of 1 file reads; work with the files already read.",
    });
    expect((await cached.readFile("b.ts")).content).toBe("b");
    expect(reads).toEqual(["a.ts", "b.ts"]);

    // Reads made before any budget existed count too.
    const late = budgetSource();
    const free = cachedSource(late.source);
    await free.readFile("a.ts");
    await free.readFile("b.ts");
    await free.readFile("c.ts");
    cachedSource(free, { maxFileReads: 3 });
    await expect(free.readFile("d.ts")).rejects.toBeInstanceOf(FileReadBudgetError);
    expect(late.reads).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("fails closed when a re-wrap passes NaN, a negative or a fractional budget", async () => {
    for (const maxFileReads of [0, -3, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const { source, reads } = budgetSource();
      const cached = cachedSource(source);
      cachedSource(cached, { maxFileReads });
      await expect(cached.readFile("a.ts")).rejects.toBeInstanceOf(FileReadBudgetError);
      expect(reads).toEqual([]);
    }

    const { source, reads } = budgetSource();
    const cached = cachedSource(source, { maxFileReads: 5 });
    cachedSource(cached, { maxFileReads: 1.9 });
    await cached.readFile("a.ts");
    await expect(cached.readFile("b.ts")).rejects.toBeInstanceOf(FileReadBudgetError);
    expect(reads).toEqual(["a.ts"]);
  });

  it("applies a tightening to concurrent misses already queued after it", async () => {
    const { source, reads } = budgetSource();
    const cached = cachedSource(source);
    const first = cached.readFile("a.ts");
    cachedSource(cached, { maxFileReads: 1 });
    const outcomes = await Promise.allSettled([first, cached.readFile("b.ts"), cached.readFile("a.ts")]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect(reads).toEqual(["a.ts"]);
  });

  it("is unlimited without a budget and floors or zeroes odd budgets", async () => {
    const unlimited = budgetSource();
    const free = cachedSource(unlimited.source);
    for (const path of ["a.ts", "b.ts", "c.ts", "d.ts"]) await free.readFile(path);
    expect(unlimited.reads).toHaveLength(4);

    const fractional = budgetSource();
    const floored = cachedSource(fractional.source, { maxFileReads: 1.9 });
    await floored.readFile("a.ts");
    await expect(floored.readFile("b.ts")).rejects.toBeInstanceOf(FileReadBudgetError);
    expect(fractional.reads).toEqual(["a.ts"]);

    for (const maxFileReads of [0, -3, Number.NaN]) {
      const none = budgetSource();
      await expect(cachedSource(none.source, { maxFileReads }).readFile("a.ts")).rejects.toBeInstanceOf(
        FileReadBudgetError,
      );
      expect(none.reads).toEqual([]);
    }
  });
});
