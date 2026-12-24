import { describe, expect, it } from "vitest";

import { DEFAULT_AGENT_LIMITS } from "../agent/types";
import { SourceError, type SourceErrorKind } from "../errors";
import { createMemorySource, MEMORY_SOURCE_REF, utf8ByteLength } from "./memory";
import type { ChangedFile } from "./types";

async function sourceErrorKind(promise: Promise<unknown>): Promise<SourceErrorKind> {
  const error = await promise.then(
    () => {
      throw new Error("expected the call to reject");
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SourceError);
  return (error as SourceError).kind;
}

const changed: ChangedFile[] = [
  { path: "./src//a.ts", previousPath: null, status: "modified", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" },
  { path: "src/new.ts", previousPath: "src/old.ts/", status: "renamed", additions: 0, deletions: 0, patch: null },
];

describe("createMemorySource", () => {
  it("fills info defaults and keeps the given fields", async () => {
    const source = createMemorySource({ info: { label: "demo" }, files: {} });
    expect(source.kind).toBe("memory");
    expect(await source.info()).toEqual({
      kind: "memory",
      label: "demo",
      title: null,
      description: null,
      ref: MEMORY_SOURCE_REF,
      baseRef: null,
      url: null,
    });

    const custom = createMemorySource({
      info: { label: "o/r#1", title: "Fix bug", description: "desc", ref: "abc", baseRef: "def", url: "https://x" },
      files: {},
      kind: "github_pr",
    });
    expect(custom.kind).toBe("github_pr");
    expect(await custom.info()).toEqual({
      kind: "github_pr",
      label: "o/r#1",
      title: "Fix bug",
      description: "desc",
      ref: "abc",
      baseRef: "def",
      url: "https://x",
    });
  });

  it("lists files sorted by path with UTF-8 byte sizes", async () => {
    const source = createMemorySource({
      info: { label: "demo" },
      files: { "src/b.ts": "é", "./README.md": "hello", "src//a.ts": "😀\n", "src/c.ts": "" },
    });
    expect(await source.listFiles()).toEqual([
      { path: "README.md", size: 5 },
      { path: "src/a.ts", size: 5 },
      { path: "src/b.ts", size: 2 },
      { path: "src/c.ts", size: 0 },
    ]);
  });

  it("reads files by normalised path", async () => {
    const source = createMemorySource({ info: { label: "demo" }, files: { "src/a.ts": "const a = 1;\n" } });
    expect(await source.readFile("./src//a.ts")).toEqual({ path: "src/a.ts", content: "const a = 1;\n", size: 13 });
  });

  it("throws at creation for invalid or duplicate paths", () => {
    for (const path of ["../a", "/etc/passwd", "a\\b", "", "."]) {
      expect(() => createMemorySource({ info: { label: "x" }, files: { [path]: "x" } })).toThrow(SourceError);
    }
    expect(() => createMemorySource({ info: { label: "x" }, files: { "a/b": "1", "./a/b": "2" } })).toThrow(
      /more than once/,
    );
    expect(() =>
      createMemorySource({
        info: { label: "x" },
        files: {},
        changedFiles: [{ ...changed[0], path: "../x" }],
      }),
    ).toThrow(SourceError);
  });

  it("refuses invalid paths, unknown files, oversized and binary files", async () => {
    const source = createMemorySource({
      info: { label: "demo" },
      files: { "small.ts": "ok", "big.ts": "x".repeat(11), "bin.dat": "ab\u0000cd" },
      maxFileBytes: 10,
    });
    expect(await sourceErrorKind(source.readFile("../etc/passwd"))).toBe("invalid_path");
    expect(await sourceErrorKind(source.readFile("/small.ts"))).toBe("invalid_path");
    expect(await sourceErrorKind(source.readFile("missing.ts"))).toBe("not_found");
    expect(await sourceErrorKind(source.readFile("big.ts"))).toBe("too_large");
    expect(await sourceErrorKind(source.readFile("bin.dat"))).toBe("binary");
    // Prototype keys are never readable.
    expect(await sourceErrorKind(source.readFile("constructor"))).toBe("not_found");
    expect(await sourceErrorKind(source.readFile("__proto__"))).toBe("not_found");
    expect((await source.readFile("small.ts")).content).toBe("ok");
  });

  it("checks size in bytes, not characters", async () => {
    const source = createMemorySource({ info: { label: "demo" }, files: { "a.txt": "éé" }, maxFileBytes: 3 });
    expect(await sourceErrorKind(source.readFile("a.txt"))).toBe("too_large");
  });

  it("defaults maxFileBytes to the agent default", async () => {
    const limit = DEFAULT_AGENT_LIMITS.maxFileBytes;
    const source = createMemorySource({
      info: { label: "demo" },
      files: { "fits.txt": "x".repeat(limit), "over.txt": "x".repeat(limit + 1) },
    });
    expect((await source.readFile("fits.txt")).size).toBe(limit);
    expect(await sourceErrorKind(source.readFile("over.txt"))).toBe("too_large");
  });

  it("defaults changedFiles to null and normalises given changed files", async () => {
    expect(await createMemorySource({ info: { label: "x" }, files: {} }).changedFiles()).toBeNull();
    const source = createMemorySource({ info: { label: "x" }, files: {}, changedFiles: changed });
    expect(await source.changedFiles()).toEqual([
      { ...changed[0], path: "src/a.ts" },
      { ...changed[1], previousPath: "src/old.ts" },
    ]);
  });

  it("returns copies so callers cannot change its state", async () => {
    const source = createMemorySource({ info: { label: "x" }, files: { "a.ts": "a" }, changedFiles: changed });
    (await source.info()).label = "changed";
    (await source.listFiles())[0].size = 999;
    const files = await source.changedFiles();
    files![0].path = "evil";
    files!.pop();
    expect((await source.info()).label).toBe("x");
    expect((await source.listFiles())[0].size).toBe(1);
    expect((await source.changedFiles())!.map((file) => file.path)).toEqual(["src/a.ts", "src/new.ts"]);
  });

  it("rejects with the abort reason when the signal is already aborted", async () => {
    const source = createMemorySource({ info: { label: "x" }, files: { "a.ts": "a" } });
    const controller = new AbortController();
    const reason = new Error("stop");
    controller.abort(reason);
    const signal = controller.signal;
    await expect(source.info({ signal })).rejects.toBe(reason);
    await expect(source.changedFiles({ signal })).rejects.toBe(reason);
    await expect(source.listFiles({ signal })).rejects.toBe(reason);
    await expect(source.readFile("a.ts", { signal })).rejects.toBe(reason);
  });
});

describe("utf8ByteLength", () => {
  it("counts UTF-8 bytes", () => {
    expect(utf8ByteLength("")).toBe(0);
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("é")).toBe(2);
    expect(utf8ByteLength("€")).toBe(3);
    expect(utf8ByteLength("😀")).toBe(4);
  });
});
