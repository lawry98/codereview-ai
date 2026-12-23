import { describe, expect, it, vi } from "vitest";

import { SourceError } from "../errors";
import { cachedSource, FileReadBudgetError } from "../source/cache";
import { createMemorySource } from "../source/memory";
import type { ChangedFile, CodeSource, FileContent } from "../source/types";
import { DEFAULT_SANDBOX_LIMITS, type SandboxFile } from "./types";
import { applyEdits, buildSandboxWorkspace, SANDBOX_ROOT_MANIFESTS } from "./workspace";

function changed(path: string, status: ChangedFile["status"] = "modified"): ChangedFile {
  return { path, previousPath: null, status, additions: 1, deletions: 1, patch: "@@ -1 +1 @@" };
}

/** Wraps `source` so every call is recorded (`readFile:<path>`, `listFiles`, `changedFiles`). */
function recording(source: CodeSource): { source: CodeSource; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    source: {
      kind: source.kind,
      info: (options) => source.info(options),
      changedFiles: (options) => {
        calls.push("changedFiles");
        return source.changedFiles(options);
      },
      listFiles: (options) => {
        calls.push("listFiles");
        return source.listFiles(options);
      },
      readFile: (path, options) => {
        calls.push(`readFile:${path}`);
        return source.readFile(path, options);
      },
    },
  };
}

const paths = (files: SandboxFile[]) => files.map((file) => file.path);

describe("buildSandboxWorkspace", () => {
  const files = {
    "src/bug.js": "export const bug = 1;\n",
    "src/other.js": "export const other = 2;\n",
    "src/gone.js": "stale copy of a removed file\n",
    "src/image.js": "GIF89a\u0000\u0001binary",
    "src/huge.js": "x".repeat(300),
    "lib/util.py": "def util():\n    return 1\n",
    "package.json": '{ "type": "module" }\n',
    "requirements.txt": "# none\n",
    "README.md": "# readme\n",
  };
  const prFiles: ChangedFile[] = [
    changed("src/other.js"),
    changed("src/gone.js", "removed"),
    changed("src/image.js"),
    changed("src/huge.js"),
    changed("src/bug.js"),
    changed("lib/util.py", "added"),
    changed("package.json"),
    changed("src/not-listed.js"),
  ];

  function memory(overrides: { maxFileBytes?: number; changedFiles?: ChangedFile[] | null } = {}) {
    return createMemorySource({
      info: { label: "o/r#1" },
      files,
      changedFiles: overrides.changedFiles === undefined ? prFiles : overrides.changedFiles,
      maxFileBytes: overrides.maxFileBytes ?? 200,
    });
  }

  it("copies the finding's file, the non-removed changed files, then existing root manifests", async () => {
    const { source, calls } = recording(memory());
    const workspace = await buildSandboxWorkspace(source, { finding: { file: "src/bug.js" } });

    expect(paths(workspace)).toEqual(["src/bug.js", "src/other.js", "lib/util.py", "package.json", "requirements.txt"]);
    expect(workspace[0]).toEqual({ path: "src/bug.js", content: files["src/bug.js"] });
    // Removed and unlisted files are never read; binary and too-large files are read and skipped.
    expect(calls).not.toContain("readFile:src/gone.js");
    expect(calls).not.toContain("readFile:src/not-listed.js");
    expect(calls).toContain("readFile:src/image.js");
    expect(calls).toContain("readFile:src/huge.js");
    // Every path is read once, even when it is both the finding's file and a changed file.
    expect(calls.filter((call) => call === "readFile:src/bug.js")).toHaveLength(1);
    expect(calls.filter((call) => call === "readFile:package.json")).toHaveLength(1);
  });

  it("works for a repository target without a diff", async () => {
    const workspace = await buildSandboxWorkspace(memory({ changedFiles: null }), {
      finding: { file: "lib/util.py" },
    });
    expect(paths(workspace)).toEqual(["lib/util.py", "package.json", "requirements.txt"]);
  });

  it("skips a finding without a file or with an invalid path", async () => {
    const source = memory({ changedFiles: [changed("src/other.js")] });
    expect(paths(await buildSandboxWorkspace(source, { finding: { file: null } }))).toEqual([
      "src/other.js",
      "package.json",
      "requirements.txt",
    ]);
    for (const file of ["../etc/passwd", "/etc/passwd", "src\\bug.js", "src/\u0000bug.js"]) {
      const workspace = await buildSandboxWorkspace(source, { finding: { file } });
      expect(paths(workspace)).toEqual(["src/other.js", "package.json", "requirements.txt"]);
    }
  });

  it("normalises the finding's path", async () => {
    const workspace = await buildSandboxWorkspace(memory({ changedFiles: [] }), {
      finding: { file: "./src//bug.js" },
    });
    expect(paths(workspace)).toEqual(["src/bug.js", "package.json", "requirements.txt"]);
  });

  it("stops at the file cap", async () => {
    const workspace = await buildSandboxWorkspace(memory(), {
      finding: { file: "src/bug.js" },
      limits: { maxWorkspaceFiles: 2, maxWorkspaceBytes: 1_000_000 },
    });
    expect(paths(workspace)).toEqual(["src/bug.js", "src/other.js"]);
  });

  it("skips files larger than the bytes left without reading them and stops at the byte cap", async () => {
    const bug = files["src/bug.js"].length; // ASCII: bytes == characters
    const other = files["src/other.js"].length;
    const { source, calls } = recording(memory({ maxFileBytes: 1_000 }));

    // Room for bug.js plus 30 bytes: other.js (24) fits, then huge.js (300) is skipped unread.
    const workspace = await buildSandboxWorkspace(source, {
      finding: { file: "src/bug.js" },
      limits: { maxWorkspaceFiles: 60, maxWorkspaceBytes: bug + 30 },
    });
    expect(paths(workspace)).toEqual(["src/bug.js", "src/other.js"]);
    expect(calls).not.toContain("readFile:src/huge.js");
    expect(calls).not.toContain("readFile:lib/util.py"); // 26 bytes > 6 left

    // Exactly full after two files: nothing else is even considered.
    const { source: exact, calls: exactCalls } = recording(memory());
    const full = await buildSandboxWorkspace(exact, {
      finding: { file: "src/bug.js" },
      limits: { maxWorkspaceFiles: 60, maxWorkspaceBytes: bug + other },
    });
    expect(paths(full)).toEqual(["src/bug.js", "src/other.js"]);
    expect(exactCalls.filter((call) => call.startsWith("readFile:"))).toEqual([
      "readFile:src/bug.js",
      "readFile:src/other.js",
    ]);
  });

  it("measures UTF-8 bytes of the content read", async () => {
    const source = createMemorySource({
      info: { label: "m" },
      files: { "a.js": "\u00e9".repeat(10), "b.js": "b" },
      changedFiles: [changed("b.js")],
    });
    const workspace = await buildSandboxWorkspace(source, {
      finding: { file: "a.js" },
      limits: { maxWorkspaceFiles: 60, maxWorkspaceBytes: 20 },
    });
    expect(paths(workspace)).toEqual(["a.js"]); // 20 bytes used, none left for b.js
  });

  it("defaults to DEFAULT_SANDBOX_LIMITS", async () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 70; i++) many[`src/f${String(i).padStart(2, "0")}.js`] = "x\n";
    const source = createMemorySource({
      info: { label: "m" },
      files: many,
      changedFiles: Object.keys(many).map((path) => changed(path)),
    });
    const workspace = await buildSandboxWorkspace(source, { finding: { file: "src/f00.js" } });
    expect(workspace).toHaveLength(DEFAULT_SANDBOX_LIMITS.maxWorkspaceFiles);
  });

  it("uses the run's budgeted cached source: cached files still load, uncached reads stop at the budget", async () => {
    const { source: inner, calls } = recording(memory());
    const cached = cachedSource(inner, { maxFileReads: 2 });
    // The specialists already read these two files, using the whole budget.
    await cached.readFile("src/bug.js");
    await cached.readFile("package.json");
    calls.length = 0;

    const workspace = await buildSandboxWorkspace(cached, { finding: { file: "src/bug.js" } });

    expect(paths(workspace)).toEqual(["src/bug.js", "package.json"]);
    expect(calls.filter((call) => call.startsWith("readFile:"))).toEqual([]);
    await expect(cached.readFile("src/other.js")).rejects.toBeInstanceOf(FileReadBudgetError);
  });

  it("spends at most the remaining file-read budget", async () => {
    const { source: inner, calls } = recording(memory());
    const cached = cachedSource(inner, { maxFileReads: 2 });
    const workspace = await buildSandboxWorkspace(cached, { finding: { file: "src/bug.js" } });

    expect(paths(workspace)).toEqual(["src/bug.js", "src/other.js"]);
    expect(calls.filter((call) => call.startsWith("readFile:"))).toEqual([
      "readFile:src/bug.js",
      "readFile:src/other.js",
    ]);
  });

  it("without a listing reads the finding's and changed files but no manifests", async () => {
    const base = memory();
    const source: CodeSource = {
      ...base,
      kind: base.kind,
      listFiles: async () => {
        throw new SourceError("unavailable");
      },
    };
    const readFile = vi.spyOn(source, "readFile");
    const workspace = await buildSandboxWorkspace(source, { finding: { file: "src/bug.js" } });

    expect(paths(workspace)).toEqual(["src/bug.js", "src/other.js", "lib/util.py", "package.json"]);
    expect(readFile).not.toHaveBeenCalledWith("requirements.txt", expect.anything());
  });

  it("treats a failing changedFiles like a target without a diff", async () => {
    const base = memory();
    const source: CodeSource = {
      ...base,
      kind: base.kind,
      changedFiles: async () => {
        throw new SourceError("rate_limit");
      },
    };
    const workspace = await buildSandboxWorkspace(source, { finding: { file: "src/bug.js" } });
    expect(paths(workspace)).toEqual(["src/bug.js", "package.json", "requirements.txt"]);
  });

  it("re-checks content: binary text and content larger than listed are skipped", async () => {
    const lying: CodeSource = {
      kind: "memory",
      info: async () => ({ kind: "memory", label: "x", title: null, description: null, ref: "m", baseRef: null, url: null }),
      changedFiles: async () => [changed("b.js"), changed("c.js")],
      listFiles: async () => [
        { path: "a.js", size: 1 },
        { path: "b.js", size: 1 },
        { path: "c.js", size: 1 },
      ],
      readFile: async (path): Promise<FileContent> => {
        const content = path === "a.js" ? "ok" : path === "b.js" ? "\u0000binary" : "y".repeat(50);
        return { path, content, size: 1 };
      },
    };
    const workspace = await buildSandboxWorkspace(lying, {
      finding: { file: "a.js" },
      limits: { maxWorkspaceFiles: 60, maxWorkspaceBytes: 20 },
    });
    expect(workspace).toEqual([{ path: "a.js", content: "ok" }]);
  });

  it("rejects with the abort reason", async () => {
    const controller = new AbortController();
    const reason = new Error("caller aborted");
    controller.abort(reason);
    await expect(
      buildSandboxWorkspace(memory(), { finding: { file: "src/bug.js" }, signal: controller.signal }),
    ).rejects.toBe(reason);

    // Aborted while reading: the read's rejection is not mistaken for an unreadable file.
    const midway = new AbortController();
    const base = memory();
    const source: CodeSource = {
      ...base,
      kind: base.kind,
      readFile: async (path, options) => {
        if (path === "src/other.js") midway.abort(reason);
        return base.readFile(path, options);
      },
    };
    await expect(
      buildSandboxWorkspace(source, { finding: { file: "src/bug.js" }, signal: midway.signal }),
    ).rejects.toBe(reason);
  });

  it("rethrows errors that are not SourceErrors", async () => {
    const base = memory();
    const bug = new TypeError("programming error");
    const source: CodeSource = {
      ...base,
      kind: base.kind,
      readFile: async () => {
        throw bug;
      },
    };
    await expect(buildSandboxWorkspace(source, { finding: { file: "src/bug.js" } })).rejects.toBe(bug);
  });

  it("lists the root manifests in order", () => {
    expect(SANDBOX_ROOT_MANIFESTS).toEqual([
      "package.json",
      "tsconfig.json",
      "pyproject.toml",
      "setup.cfg",
      "requirements.txt",
    ]);
  });
});

describe("applyEdits", () => {
  const workspace: SandboxFile[] = [
    { path: "src/a.js", content: "const a = 1;\nconst b = a + 1;\n" },
    { path: "src/b.js", content: "if (x == null) return;\nif (y == null) return;\n" },
    { path: "package.json", content: "{}\n" },
  ];
  const snapshot = structuredClone(workspace);

  it("applies an edit whose text occurs exactly once", () => {
    const result = applyEdits(workspace, [{ path: "src/a.js", find: "a + 1", replace: "a + 2" }]);
    expect(result).toEqual({
      ok: true,
      files: [
        { path: "src/a.js", content: "const a = 1;\nconst b = a + 2;\n" },
        workspace[1],
        workspace[2],
      ],
      changed: [{ path: "src/a.js", content: "const a = 1;\nconst b = a + 2;\n" }],
    });
    expect(workspace).toEqual(snapshot);
  });

  it("refuses text that occurs nowhere", () => {
    const result = applyEdits(workspace, [{ path: "src/a.js", find: "a + 3", replace: "x" }]);
    expect(result).toEqual({
      ok: false,
      reason: "Edit 1: the text to find occurs nowhere in src/a.js; it must occur exactly once.",
    });
  });

  it("refuses text that occurs twice, including overlapping occurrences", () => {
    expect(applyEdits(workspace, [{ path: "src/b.js", find: "== null", replace: "=== null" }])).toEqual({
      ok: false,
      reason: "Edit 1: the text to find occurs more than once in src/b.js; it must occur exactly once.",
    });
    const overlapping = applyEdits([{ path: "a.py", content: "aaa" }], [{ path: "a.py", find: "aa", replace: "b" }]);
    expect(overlapping.ok).toBe(false);
  });

  it("refuses an empty edit list, an empty find and files outside the workspace", () => {
    expect(applyEdits(workspace, [])).toEqual({ ok: false, reason: "The plan has no edits to apply." });
    expect(applyEdits(workspace, [{ path: "src/a.js", find: "", replace: "x" }])).toEqual({
      ok: false,
      reason: "Edit 1 has no text to find.",
    });
    const outside = applyEdits(workspace, [
      { path: "src/a.js", find: "a + 1", replace: "a + 2" },
      { path: "../../etc/passwd<script>", find: "root", replace: "x" },
    ]);
    expect(outside).toEqual({ ok: false, reason: "Edit 2 names a file that is not in the workspace." });
    if (!outside.ok) expect(outside.reason).not.toContain("passwd");
  });

  it("applies edits in order, across files, and reports changed files in workspace order", () => {
    const result = applyEdits(workspace, [
      { path: "src/b.js", find: "x == null", replace: "x === null" },
      { path: "src/a.js", find: "const a = 1;", replace: "const a = 10;" },
      { path: "src/b.js", find: "y == null", replace: "y === null" },
      // Finds text the first edit introduced.
      { path: "src/b.js", find: "x === null", replace: "x === undefined" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(paths(result.changed)).toEqual(["src/a.js", "src/b.js"]);
    expect(result.files[1].content).toBe("if (x === undefined) return;\nif (y === null) return;\n");
    expect(result.files[2]).toEqual(workspace[2]);
  });

  it("replaces literally, without $ patterns", () => {
    const result = applyEdits(workspace, [{ path: "src/a.js", find: "a + 1", replace: "$& $1 $$ $`" }]);
    expect(result.ok && result.files[0].content).toBe("const a = 1;\nconst b = $& $1 $$ $`;\n");
  });

  it("changes nothing when a later edit fails", () => {
    const result = applyEdits(workspace, [
      { path: "src/a.js", find: "a + 1", replace: "a + 2" },
      { path: "src/a.js", find: "missing", replace: "x" },
    ]);
    expect(result.ok).toBe(false);
    expect(workspace).toEqual(snapshot);
  });
});
