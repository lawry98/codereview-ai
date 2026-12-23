import { describe, expect, it } from "vitest";

import { SourceError } from "../errors";
import { cachedSource, isCachedSource } from "./cache";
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
