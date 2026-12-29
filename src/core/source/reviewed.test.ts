import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_MAX_CHANGED_FILES, MAX_PATCH_CHARS, truncatePatch } from "../github/source";
import {
  buildReviewedSource,
  fitPatches,
  jsonByteLength,
  MAX_REVIEWED_FILES,
  MAX_REVIEWED_LIST_BYTES,
  MAX_REVIEWED_PATCH_CHARS,
  MAX_REVIEWED_SOURCE_BYTES,
  MAX_REVIEWED_TITLE_CHARS,
  observeReviewedSource,
  omitPatch,
  ReviewedFileSchema,
  ReviewedSourceSchema,
  type ReviewedSource,
} from "./reviewed";
import { PATCH_TRUNCATED_MARKER, type ChangedFile, type CodeSource, type SourceInfo } from "./types";

const SHA = "3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394";

const info = (overrides: Partial<SourceInfo> = {}): SourceInfo => ({
  kind: "github_pr",
  label: "o/r#1",
  title: "Sign users in with a JWT",
  description: null,
  ref: SHA,
  baseRef: "b".repeat(40),
  url: "https://github.com/o/r/pull/1",
  visibility: "public",
  ...overrides,
});

const changed = (path: string, patch: string | null, overrides: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  previousPath: null,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch,
  ...overrides,
});

/** The result for a public target; it must be valid every time. */
function build(files: readonly ChangedFile[] | null, overrides: Partial<SourceInfo> = {}): ReviewedSource {
  const reviewed = buildReviewedSource(info(overrides), files);
  if (reviewed === null) throw new Error("expected a reviewed source");
  expect(ReviewedSourceSchema.parse(reviewed)).toEqual(reviewed);
  return reviewed;
}

const patchBytes = ({ files }: ReviewedSource) =>
  files.reduce((sum, { patch }) => sum + (patch === null ? 0 : jsonByteLength(patch)), 0);

describe("buildReviewedSource", () => {
  it("is null unless the target is proven public", () => {
    const files = [changed("a.ts", "@@ -1 +1 @@\n-a\n+b")];
    expect(buildReviewedSource(info({ visibility: "private" }), files)).toBeNull();
    expect(buildReviewedSource(info({ visibility: undefined }), files)).toBeNull();
    expect(buildReviewedSource(info({ visibility: "internal" as never }), files)).toBeNull();
  });

  it("is null unless the ref is a full commit id", () => {
    for (const ref of ["main", "memory", "working-tree", SHA.slice(0, 7), SHA.toUpperCase(), `${SHA}\n`, ""]) {
      expect(buildReviewedSource(info({ ref }), null), ref).toBeNull();
    }
    expect(buildReviewedSource(info({ ref: "0".repeat(64) }), null)?.headSha).toBe("0".repeat(64));
  });

  it("holds only the commit for a whole repository", () => {
    expect(build(null, { kind: "github_repo", title: null })).toEqual({
      headSha: SHA,
      title: null,
      files: [],
      moreFiles: false,
    });
  });

  it("keeps the title as one line of at most 200 characters", () => {
    expect(build([]).title).toBe("Sign users in with a JWT");
    expect(build([], { title: "  **Fix**\n\u202ethe\u0000 key.\t " }).title).toBe("**Fix** the key.");
    expect(build([], { title: " \u0007 " }).title).toBeNull();
    const long = build([], { title: "word ".repeat(60) }).title ?? "";
    expect(long).toMatch(/word\u2026$/);
    expect(long.length).toBeLessThanOrEqual(MAX_REVIEWED_TITLE_CHARS);
  });

  it("keeps GitHub's order, the counts and the path before a rename", () => {
    const patch = "@@ -1 +1 @@\n-a\n+b";
    const file = { previousPath: null, status: "modified", additions: 1, deletions: 1, patch, omitted: null, truncated: false };
    const none = { patch: null, omitted: "unavailable" };
    expect(
      build([
        changed("z.ts", patch, { additions: 3, deletions: 2 }),
        changed("a.ts", patch, { status: "renamed", previousPath: "old.ts" }),
        changed("logo.png", null, { status: "added", additions: 0, deletions: 0 }),
        changed("empty.ts", ""),
      ]).files,
    ).toEqual([
      { ...file, path: "z.ts", additions: 3, deletions: 2 },
      { ...file, path: "a.ts", status: "renamed", previousPath: "old.ts" },
      { ...file, path: "logo.png", status: "added", additions: 0, deletions: 0, ...none },
      { ...file, path: "empty.ts", ...none },
    ]);
  });

  it("takes the marker of a cut diff out of the patch", () => {
    const long = `@@ -0,0 +1,900 @@\n${"+line of code that is long enough\n".repeat(900)}`;
    const cut = truncatePatch(long);
    expect(cut.length).toBeLessThanOrEqual(MAX_PATCH_CHARS);
    const [file] = build([changed("a.ts", cut)]).files;
    expect(file).toMatchObject({ truncated: true, omitted: null });
    expect(`${file.patch}\n${PATCH_TRUNCATED_MARKER}`).toBe(cut);

    // Only a last line is that marker: a line of code with the same words has a sign in front.
    const code = `@@ -1 +1 @@\n-a\n+${PATCH_TRUNCATED_MARKER}`;
    expect(build([changed("a.ts", code)]).files[0]).toMatchObject({ patch: code, truncated: false });
    expect(build([changed("a.ts", PATCH_TRUNCATED_MARKER)]).files[0]).toMatchObject({
      patch: null,
      omitted: "unavailable",
      truncated: false,
    });
  });

  it("replaces unsafe characters one for one, so lines and columns stay", () => {
    const patch = "@@ -1,2 +1,2 @@\n-\tconst a\u0000 = 1;\n+\tconst \u202eb\u001b = 1;\u0085\n c\rd";
    const safe = build([changed("a.ts", patch)]).files[0].patch ?? "";
    expect(safe).toBe("@@ -1,2 +1,2 @@\n-\tconst a\ufffd = 1;\n+\tconst \ufffdb\ufffd = 1;\ufffd\n c\ufffdd");
    expect(safe).toHaveLength(patch.length);
  });

  it("reads Windows line ends as line ends", () => {
    const patch = "@@ -1,2 +1,2 @@\r\n-a\r\n+b\r\n c\r";
    expect(build([changed("a.ts", patch)]).files[0].patch).toBe("@@ -1,2 +1,2 @@\n-a\n+b\n c");
  });

  it("gives the budget to the smallest patches first, ties by path", () => {
    const patch = (bytes: number) => "+".repeat(bytes - 2); // JSON adds two quotes
    const reviewed = [
      changed("big.ts", patch(23_000)),
      changed("c.ts", patch(10)),
      changed("a.ts", patch(10)),
      changed("b.ts", patch(10)),
    ].map((file) => ({ ...file, omitted: null, truncated: true }));
    const kept = (maxBytes: number) =>
      fitPatches(reviewed, maxBytes).flatMap(({ path, patch }) => (patch === null ? [] : [path]));

    expect(kept(9)).toEqual([]);
    expect(kept(10)).toEqual(["a.ts"]);
    expect(kept(29)).toEqual(["a.ts", "b.ts"]);
    expect(kept(30)).toEqual(["c.ts", "a.ts", "b.ts"]);
    expect(kept(23_029)).toEqual(["c.ts", "a.ts", "b.ts"]);
    expect(kept(23_030)).toEqual(["big.ts", "c.ts", "a.ts", "b.ts"]);
    expect(fitPatches(reviewed, 29)[0]).toEqual({ ...reviewed[0], patch: null, omitted: "budget", truncated: false });
  });

  it("keeps the patches of a large pull request within the budget, counted as UTF-8 JSON", () => {
    const files = Array.from({ length: 40 }, (_, i) =>
      changed(`f${i}.ts`, `@@ -1 +1 @@\n+${"\u00e4\"\n+".repeat(120 * (i + 1))}`),
    );
    const reviewed = build([changed("small.ts", "@@ -1 +1 @@\n-a\n+b"), ...files]);
    const kept = reviewed.files.filter(({ patch }) => patch !== null);
    expect(kept.length).toBeGreaterThan(5);
    expect(kept.length).toBeLessThan(files.length);
    expect(patchBytes(reviewed)).toBeLessThanOrEqual(MAX_REVIEWED_SOURCE_BYTES);
    // Everything kept is smaller than everything left out.
    const smallest = ["small.ts", ...files.slice(0, kept.length - 1).map(({ path }) => path)];
    expect(kept.map(({ path }) => path)).toEqual(smallest);
    expect(reviewed.files.at(-1)?.omitted).toBe("budget");
    expect(reviewed.title).not.toBeNull();
  });

  it("leaves out a patch that is longer than any GitHub source returns", () => {
    expect(build([changed("a.ts", "+".repeat(MAX_REVIEWED_PATCH_CHARS))]).files[0].omitted).toBeNull();
    expect(build([changed("a.ts", "+".repeat(MAX_REVIEWED_PATCH_CHARS + 1))]).files[0].omitted).toBe("budget");
  });

  it.each([
    [299, 299, false],
    [300, 300, false],
    [301, 300, true],
    [299, undefined, false],
    [300, undefined, true],
  ])("goes by GitHub's count of files, if there is one (%s files, %s read)", (count, read, moreFiles) => {
    const files = Array.from({ length: read ?? count }, (_, i) => changed(`f${i}.ts`, null));
    expect(build(files, read === undefined ? {} : { changedFileCount: count }).moreFiles).toBe(moreFiles);
  });

  it("says when files are missing below the limit too", () => {
    expect(build([changed("a.ts", null)], { changedFileCount: 2 }).moreFiles).toBe(true);
    // A push between the two requests can leave the count behind; nothing is missing then.
    expect(build([changed("a.ts", null)], { changedFileCount: 0 }).moreFiles).toBe(false);
    expect(build(null, { title: null }).moreFiles).toBe(false);
  });

  it("without that count, says when the pull request may have more files than are listed", () => {
    expect(MAX_REVIEWED_FILES).toBe(DEFAULT_MAX_CHANGED_FILES);
    const files = Array.from({ length: MAX_REVIEWED_FILES + 1 }, (_, i) => changed(`f${i}.ts`, null));
    expect(build(files.slice(0, -2)).moreFiles).toBe(false);
    expect(build(files.slice(0, -1)).moreFiles).toBe(true);
    const more = build(files);
    expect(more.files).toHaveLength(MAX_REVIEWED_FILES);
    expect(more.moreFiles).toBe(true);
  });

  it("stays under 1,000,000 characters, the largest frame a browser reads", () => {
    const longPath = (i: number) => `${i}/${'"'.repeat(990)}`;
    const files = Array.from({ length: 300 }, (_, i) =>
      changed(longPath(i), `+${"x".repeat(900)}`, { status: "renamed", previousPath: longPath(i) }),
    );
    const reviewed = build(files);
    expect(reviewed.files.length).toBeGreaterThan(50);
    expect(reviewed.moreFiles).toBe(true);
    expect(jsonByteLength(reviewed)).toBeLessThan(MAX_REVIEWED_SOURCE_BYTES + MAX_REVIEWED_LIST_BYTES + 10_000);
  });
});

describe("the schemas", () => {
  const [file] = build([changed("a.ts", "@@ -1 +1 @@\n-a\n+b")]).files;
  const source: ReviewedSource = { headSha: SHA, title: "T", files: [file], moreFiles: false };

  it("want either a patch or a reason", () => {
    expect(ReviewedFileSchema.safeParse(file).success).toBe(true);
    expect(ReviewedFileSchema.safeParse(omitPatch(file, "redacted")).success).toBe(true);
    expect(ReviewedFileSchema.safeParse({ ...file, omitted: "budget" }).success).toBe(false);
    expect(ReviewedFileSchema.safeParse({ ...file, patch: null }).success).toBe(false);
  });

  it("refuse values outside the limits", () => {
    for (const bad of [
      { path: "" },
      { path: "x".repeat(1_001) },
      { status: "unchanged" },
      { additions: -1 },
      { patch: "x".repeat(MAX_REVIEWED_PATCH_CHARS + 1) },
      { omitted: "later" },
    ]) {
      expect(ReviewedFileSchema.safeParse({ ...file, ...bad }).success, JSON.stringify(bad).slice(0, 40)).toBe(false);
    }
    expect(ReviewedSourceSchema.safeParse(source).success).toBe(true);
    for (const bad of [
      { headSha: "main" },
      { title: undefined },
      { title: "" },
      { title: "x".repeat(MAX_REVIEWED_TITLE_CHARS + 1) },
      { files: Array.from({ length: MAX_REVIEWED_FILES + 1 }, () => file) },
      { moreFiles: undefined },
    ]) {
      expect(ReviewedSourceSchema.safeParse({ ...source, ...bad }).success, JSON.stringify(bad).slice(0, 40)).toBe(false);
    }
  });
});

describe("observeReviewedSource", () => {
  const FILES = [changed("a.ts", "@@ -1 +1 @@\n-a\n+b")];

  function source(overrides: Partial<CodeSource> = {}): CodeSource {
    return {
      kind: "github_pr",
      info: vi.fn(async () => info()),
      changedFiles: vi.fn(async () => FILES),
      listFiles: vi.fn(async () => [{ path: "a.ts", size: 1 }]),
      readFile: vi.fn(async (path: string) => ({ path, content: "b", size: 1 })),
      ...overrides,
    };
  }

  it("reports once, before changedFiles() returns", async () => {
    const report = vi.fn();
    const observed = observeReviewedSource(source(), report);
    expect(observed.kind).toBe("github_pr");
    await observed.info();
    expect(report).not.toHaveBeenCalled();

    const pending = observed.changedFiles().then((files) => {
      expect(report).toHaveBeenCalledTimes(1);
      return files;
    });
    expect(await pending).toBe(FILES);
    expect(report).toHaveBeenCalledWith(build(FILES));
    await observed.changedFiles();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("reports once when two callers ask at the same time", async () => {
    const report = vi.fn();
    const observed = observeReviewedSource(source(), report);
    await Promise.all([observed.changedFiles(), observed.changedFiles()]);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("reports the commit of a whole repository", async () => {
    const report = vi.fn();
    const repository = source({ info: async () => info({ title: null }), changedFiles: async () => null });
    expect(await observeReviewedSource(repository, report).changedFiles()).toBeNull();
    expect(report).toHaveBeenCalledWith({ headSha: SHA, title: null, files: [], moreFiles: false });
  });

  it("passes every call on with its options", async () => {
    const inner = source();
    const observed = observeReviewedSource(inner, vi.fn());
    const options = { signal: new AbortController().signal };
    await observed.info(options);
    await observed.changedFiles(options);
    await observed.listFiles(options);
    await observed.readFile("a.ts", options);
    for (const method of [inner.info, inner.changedFiles, inner.listFiles]) expect(method).toHaveBeenCalledWith(options);
    expect(inner.readFile).toHaveBeenCalledWith("a.ts", options);
  });

  it("never reports a target that is not proven public", async () => {
    const report = vi.fn();
    for (const visibility of ["private", undefined] as const) {
      const observed = observeReviewedSource(source({ info: async () => info({ visibility }) }), report);
      expect(await observed.changedFiles()).toBe(FILES);
    }
    expect(report).not.toHaveBeenCalled();
  });

  it("does not report after a failure, and tries again with the next call", async () => {
    const report = vi.fn();
    const changedFiles = vi
      .fn<CodeSource["changedFiles"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(FILES);
    const observed = observeReviewedSource(source({ changedFiles }), report);
    await expect(observed.changedFiles()).rejects.toThrow("offline");
    expect(report).not.toHaveBeenCalled();
    await observed.changedFiles();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("never fails a run: not when info() fails, not when the report does", async () => {
    const report = vi.fn();
    const noInfo = observeReviewedSource(source({ info: () => Promise.reject(new Error("offline")) }), report);
    expect(await noInfo.changedFiles()).toBe(FILES);
    expect(report).not.toHaveBeenCalled();

    const throws = vi.fn(() => {
      throw new Error("closed");
    });
    const observed = observeReviewedSource(source(), throws);
    expect(await observed.changedFiles()).toBe(FILES);
    await observed.changedFiles();
    expect(throws).toHaveBeenCalledTimes(1);
  });
});

it("reaches no SDK, because the recording schema brings it into the browser", () => {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, name] of readFileSync(file, "utf8").matchAll(/^(?:import|export) (?!type )[^;]*?from "([^"]+)"/gm)) {
      if (name.startsWith(".")) visit(fileURLToPath(new URL(`${name}.ts`, `file://${file}`)));
      else packages.add(name);
    }
  };
  visit(fileURLToPath(new URL("../runs/recording.ts", import.meta.url)));
  expect(seen.size).toBeGreaterThan(5);
  expect([...packages]).toEqual(["zod"]);
});
