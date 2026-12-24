import { describe, expect, it } from "vitest";

import { InputError, SourceError } from "../errors";
import { cachedSource } from "./cache";
import { createMemorySource, type MemorySourceOptions } from "./memory";
import {
  DEFAULT_MAX_SEARCH_MATCHES,
  MAX_MATCH_TEXT_CHARS,
  normaliseSearchQuery,
  searchSource,
  SEARCH_READ_CONCURRENCY,
} from "./search";
import type { ChangedFile, CodeSource } from "./types";

const LIMITS = { maxSearchFiles: 60, maxFileBytes: 200_000 };

function memory(files: Record<string, string>, extra: Partial<MemorySourceOptions> = {}): CodeSource {
  return createMemorySource({ info: { label: "test" }, files, ...extra });
}

function changedFile(path: string, status: ChangedFile["status"] = "modified"): ChangedFile {
  return { path, previousPath: null, status, additions: 1, deletions: 0, patch: null };
}

/** Wraps a source and records every path read. */
function recordingSource(inner: CodeSource) {
  const reads: string[] = [];
  const source: CodeSource = {
    kind: inner.kind,
    info: (options) => inner.info(options),
    changedFiles: (options) => inner.changedFiles(options),
    listFiles: (options) => inner.listFiles(options),
    readFile: (path, options) => {
      reads.push(path);
      return inner.readFile(path, options);
    },
  };
  return { source, reads };
}

describe("normaliseSearchQuery", () => {
  it("trims and accepts 2..200 chars", () => {
    expect(normaliseSearchQuery("  ab  ")).toBe("ab");
    expect(normaliseSearchQuery("x".repeat(200))).toHaveLength(200);
  });

  it("throws InputError outside 2..200 chars", () => {
    for (const query of ["", " ", "a", "  a  ", "x".repeat(201)]) {
      expect(() => normaliseSearchQuery(query)).toThrow(InputError);
    }
  });
});

describe("searchSource", () => {
  it("rejects bad queries and paths before reading", async () => {
    const { source, reads } = recordingSource(memory({ "a.ts": "abc" }));
    await expect(searchSource(source, { query: "a" }, LIMITS)).rejects.toBeInstanceOf(InputError);
    await expect(searchSource(source, { query: "abc", path: "../x" }, LIMITS)).rejects.toMatchObject({
      kind: "invalid_path",
    });
    await expect(searchSource(source, { query: "abc", path: "." }, LIMITS)).rejects.toBeInstanceOf(SourceError);
    expect(reads).toEqual([]);
  });

  it("finds case-insensitive literal matches with 1-based lines and trimmed text", async () => {
    const source = memory({ "src/a.ts": "const x = 1;\r\n   const UserName = getUser();  \r\nusername;\n" });
    const result = await searchSource(source, { query: " username " }, LIMITS);
    expect(result).toEqual({
      matches: [
        { path: "src/a.ts", line: 2, text: "const UserName = getUser();" },
        { path: "src/a.ts", line: 3, text: "username;" },
      ],
      filesScanned: 1,
      filesSkipped: 0,
      filesOverBudget: 0,
      truncated: false,
    });
  });

  it("treats the query literally, never as a regular expression", async () => {
    const source = memory({ "a.ts": "axb\na.b\n(.*)\n" });
    const dot = await searchSource(source, { query: "a.b" }, LIMITS);
    expect(dot.matches).toEqual([{ path: "a.ts", line: 2, text: "a.b" }]);
    const star = await searchSource(source, { query: ".*" }, LIMITS);
    expect(star.matches).toEqual([{ path: "a.ts", line: 3, text: "(.*)" }]);
  });

  it("scans changed files first (removed ones excluded), then the rest by path", async () => {
    const files = { "a.ts": "hit", "b.ts": "hit", "c.ts": "hit", "d.ts": "hit", "gone.ts": "hit" };
    const { source, reads } = recordingSource(
      memory(files, {
        changedFiles: [changedFile("d.ts"), changedFile("gone.ts", "removed"), changedFile("b.ts"), changedFile("x.ts")],
      }),
    );
    const result = await searchSource(source, { query: "hit" }, LIMITS);
    expect(result.matches.map((match) => match.path)).toEqual(["d.ts", "b.ts", "a.ts", "c.ts", "gone.ts"]);
    // `x.ts` is changed but not listed, so it is never read.
    expect(reads).not.toContain("x.ts");
    expect(result.filesScanned).toBe(5);
  });

  it("filters by a directory or single-file prefix", async () => {
    const source = memory({ "src/a.ts": "hit", "src/sub/b.ts": "hit", "srcx/c.ts": "hit", "lib/d.ts": "hit" });
    const dir = await searchSource(source, { query: "hit", path: "./src/" }, LIMITS);
    expect(dir.matches.map((match) => match.path)).toEqual(["src/a.ts", "src/sub/b.ts"]);
    const file = await searchSource(source, { query: "hit", path: "lib/d.ts" }, LIMITS);
    expect(file.matches.map((match) => match.path)).toEqual(["lib/d.ts"]);
    const root = await searchSource(source, { query: "hit", path: null }, LIMITS);
    expect(root.matches).toHaveLength(4);
  });

  it("stops at maxMatches and marks the result truncated", async () => {
    const source = memory({ "a.ts": "hit\nhit\nhit", "b.ts": "hit\nhit" });
    const capped = await searchSource(source, { query: "hit" }, { ...LIMITS, maxMatches: 4 });
    expect(capped.matches).toHaveLength(4);
    expect(capped.matches.at(-1)).toEqual({ path: "b.ts", line: 1, text: "hit" });
    expect(capped.truncated).toBe(true);

    const exact = await searchSource(source, { query: "hit" }, { ...LIMITS, maxMatches: 5 });
    expect(exact.matches).toHaveLength(5);
    expect(exact.truncated).toBe(false);
  });

  it("defaults maxMatches to 50", async () => {
    const source = memory({ "a.ts": Array.from({ length: 80 }, () => "hit").join("\n") });
    const result = await searchSource(source, { query: "hit" }, LIMITS);
    expect(DEFAULT_MAX_SEARCH_MATCHES).toBe(50);
    expect(result.matches).toHaveLength(50);
    expect(result.truncated).toBe(true);
  });

  it("reads at most maxSearchFiles files and marks the result truncated", async () => {
    const files = Object.fromEntries(
      Array.from({ length: SEARCH_READ_CONCURRENCY * 2 + 3 }, (_, i) => [`f${String(i).padStart(2, "0")}.ts`, "x"]),
    );
    const { source, reads } = recordingSource(memory(files));
    const maxSearchFiles = SEARCH_READ_CONCURRENCY + 2;
    const result = await searchSource(source, { query: "nothing" }, { ...LIMITS, maxSearchFiles });
    expect(reads).toHaveLength(maxSearchFiles);
    expect(reads).toEqual(Object.keys(files).slice(0, maxSearchFiles));
    expect(result).toEqual({
      matches: [],
      filesScanned: maxSearchFiles,
      filesSkipped: 0,
      filesOverBudget: 0,
      truncated: true,
    });

    const all = await searchSource(source, { query: "nothing" }, { ...LIMITS, maxSearchFiles: 100 });
    expect(all.truncated).toBe(false);
    expect(all.filesScanned).toBe(Object.keys(files).length);
  });

  it("skips lockfiles, minified and media files, oversized and binary files without matching them", async () => {
    const { source, reads } = recordingSource(
      memory({
        "package-lock.json": "hit",
        "yarn.lock": "hit",
        "dist/app.min.js": "hit",
        "logo.png": "hit",
        "big.ts": `hit${"x".repeat(100)}`,
        "data.ts": "hit\u0000binary",
        "ok.ts": "hit",
      }),
    );
    const result = await searchSource(source, { query: "hit" }, { ...LIMITS, maxFileBytes: 50 });
    expect(result.matches).toEqual([{ path: "ok.ts", line: 1, text: "hit" }]);
    expect(result.filesScanned).toBe(1);
    expect(result.filesSkipped).toBe(6);
    // Non-searchable and oversized files are skipped by their listing, without a read.
    expect(reads.sort()).toEqual(["data.ts", "ok.ts"]);
  });

  it("skips files whose read fails with a SourceError", async () => {
    const inner = memory({ "a.ts": "hit", "b.ts": "hit" });
    const source: CodeSource = {
      ...inner,
      kind: inner.kind,
      readFile: async (path, options) => {
        if (path === "a.ts") throw new SourceError("unavailable");
        return inner.readFile(path, options);
      },
    };
    const result = await searchSource(source, { query: "hit" }, LIMITS);
    expect(result.matches).toEqual([{ path: "b.ts", line: 1, text: "hit" }]);
    expect(result.filesSkipped).toBe(1);
  });

  it("counts reads refused by the file-read budget separately and still searches files already read", async () => {
    const { source, reads } = recordingSource(memory({ "a.ts": "hit", "b.ts": "hit", "c.ts": "hit", "d.ts": "miss" }));
    const cached = cachedSource(source, { maxFileReads: 2 });
    await cached.readFile("c.ts");

    const result = await searchSource(cached, { query: "hit" }, LIMITS);
    // a.ts uses the last unit of budget; b.ts and d.ts are refused; c.ts was read before, so it is free.
    expect(reads).toEqual(["c.ts", "a.ts"]);
    expect(result).toEqual({
      matches: [
        { path: "a.ts", line: 1, text: "hit" },
        { path: "c.ts", line: 1, text: "hit" },
      ],
      filesScanned: 2,
      filesSkipped: 0,
      filesOverBudget: 2,
      truncated: false,
    });

    const again = await searchSource(cached, { query: "hit", path: "b.ts" }, LIMITS);
    expect(again).toEqual({ matches: [], filesScanned: 0, filesSkipped: 0, filesOverBudget: 1, truncated: false });
    expect(reads).toEqual(["c.ts", "a.ts"]);
  });

  it("skips binary content even when the source returns it", async () => {
    const inner = memory({ "a.ts": "hit", "b.ts": "hit" });
    const source: CodeSource = {
      ...inner,
      kind: inner.kind,
      readFile: async (path) => ({ path, content: path === "a.ts" ? "hit\u0000" : "hit", size: 4 }),
    };
    const result = await searchSource(source, { query: "hit" }, LIMITS);
    expect(result.matches).toEqual([{ path: "b.ts", line: 1, text: "hit" }]);
    expect(result).toMatchObject({ filesScanned: 1, filesSkipped: 1 });
  });

  it("rejects on errors that are not SourceErrors and on abort", async () => {
    const inner = memory({ "a.ts": "hit" });
    const bug = new TypeError("bug");
    const broken: CodeSource = { ...inner, kind: inner.kind, readFile: async () => Promise.reject(bug) };
    await expect(searchSource(broken, { query: "hit" }, LIMITS)).rejects.toBe(bug);

    const controller = new AbortController();
    const reason = new Error("stop");
    controller.abort(reason);
    await expect(searchSource(inner, { query: "hit" }, { ...LIMITS, signal: controller.signal })).rejects.toBe(
      reason,
    );
  });

  it("cuts long lines to a window around the match", async () => {
    const line = `${"a".repeat(300)}NEEDLE${"b".repeat(300)}`;
    const result = await searchSource(memory({ "a.ts": `short needle\n${line}` }), { query: "needle" }, LIMITS);
    const [short, long] = result.matches;
    expect(short.text).toBe("short needle");
    expect(long.text).toHaveLength(MAX_MATCH_TEXT_CHARS);
    expect(long.text).toContain("NEEDLE");
    expect(long.text.startsWith("…")).toBe(true);
    expect(long.text.endsWith("…")).toBe(true);

    const start = await searchSource(memory({ "a.ts": `needle${"c".repeat(400)}` }), { query: "needle" }, LIMITS);
    expect(start.matches[0].text).toHaveLength(MAX_MATCH_TEXT_CHARS);
    expect(start.matches[0].text.startsWith("needle")).toBe(true);
  });
});
