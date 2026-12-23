import { describe, expect, it } from "vitest";

import { InputError } from "../errors";
import { createRunEmitter } from "../events";
import { createRunRecorder, type RunRecording } from "../runs/recording";
import {
  buildDemoCatalog,
  buildDemoExample,
  countLines,
  serializeDemoCatalog,
  type DemoExampleInput,
} from "./build";
import { DemoCatalogSchema, DemoExampleSchema, type DemoExampleMeta, type PlantedBug } from "./schema";

const TEN_LINES = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
const TEN_LINES_CHANGED = TEN_LINES.replace("line 5\n", "LINE FIVE\n");

function meta(overrides: Partial<DemoExampleMeta> = {}): DemoExampleMeta {
  return {
    slug: "sample",
    title: "Sample",
    summary: "A sample example.",
    languages: ["typescript"],
    pr: { title: "Change things", description: "" },
    deleted: [],
    ...overrides,
  };
}

function bug(overrides: Partial<PlantedBug> = {}): PlantedBug {
  return {
    id: "b1",
    file: "src/a.ts",
    startLine: 5,
    endLine: 5,
    category: "bug",
    severity: "warning",
    title: "Changed line",
    explanation: "The changed line is wrong.",
    evidence: "LINE FIVE",
    ...overrides,
  };
}

function input(overrides: Partial<DemoExampleInput> = {}): DemoExampleInput {
  return {
    meta: meta(),
    answerKey: { bugs: [bug()] },
    baseFiles: { "src/a.ts": TEN_LINES, "src/b.ts": "export const b = 1;\n" },
    headFiles: { "src/a.ts": TEN_LINES_CHANGED },
    ...overrides,
  };
}

function buildError(value: DemoExampleInput): InputError {
  try {
    buildDemoExample(value);
  } catch (error) {
    expect(error).toBeInstanceOf(InputError);
    return error as InputError;
  }
  throw new Error("expected buildDemoExample to throw");
}

function recording(id: string): RunRecording {
  const recorder = createRunRecorder();
  const emitter = createRunEmitter("run_1", recorder.sink, { now: () => new Date("2026-12-23T10:00:00.000Z") });
  emitter.emit({
    type: "done",
    summary: "Simulated review: no issues found.",
    overallScore: 9,
    findingCount: 0,
    usage: { inputTokens: 1, outputTokens: 1 },
    provider: "mock",
    model: "mock-1",
    simulated: true,
    durationMs: 1,
    stopReason: "finished",
    steps: 1,
  });
  return recorder.toRecording({
    id,
    target: null,
    label: "demo/sample",
    provider: "mock",
    model: "mock-1",
    simulated: true,
    createdAt: "2026-12-23T10:00:00.000Z",
  });
}

describe("countLines", () => {
  it("counts lines with and without a trailing newline", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("a")).toBe(1);
    expect(countLines("a\n")).toBe(1);
    expect(countLines("a\nb")).toBe(2);
    expect(countLines("a\n\n")).toBe(2);
  });
});

describe("buildDemoExample", () => {
  it("overlays head on base and reports added, modified and removed files", () => {
    const example = buildDemoExample(
      input({
        meta: meta({ deleted: ["src/old.ts"] }),
        baseFiles: { "src/a.ts": TEN_LINES, "src/b.ts": "export const b = 1;\n", "src/old.ts": "old\ngone\n" },
        headFiles: { "src/a.ts": TEN_LINES_CHANGED, "src/new.ts": "export const fresh = true;\n" },
      }),
    );

    expect(DemoExampleSchema.parse(example)).toEqual(example);
    expect(example.files).toEqual({
      "src/a.ts": TEN_LINES_CHANGED,
      "src/b.ts": "export const b = 1;\n",
      "src/new.ts": "export const fresh = true;\n",
    });
    expect(example.changedFiles.map(({ path, status, additions, deletions }) => ({ path, status, additions, deletions })))
      .toEqual([
        { path: "src/a.ts", status: "modified", additions: 1, deletions: 1 },
        { path: "src/new.ts", status: "added", additions: 1, deletions: 0 },
        { path: "src/old.ts", status: "removed", additions: 0, deletions: 2 },
      ]);
    for (const file of example.changedFiles) {
      expect(file.previousPath).toBeNull();
      expect(file.patch?.startsWith("@@")).toBe(true);
      expect(file.patch?.endsWith("\n")).toBe(false);
    }
    expect(example.changedFiles[1].patch).toBe("@@ -0,0 +1 @@\n+export const fresh = true;");
    expect(example.changedFiles[2].patch).toBe("@@ -1,2 +0,0 @@\n-old\n-gone");
    expect(example.deleted).toEqual(["src/old.ts"]);
    expect(example.answerKey.bugs).toEqual([bug()]);
  });

  it("writes GitHub-style hunks with three context lines and an exact header", () => {
    const example = buildDemoExample(input());
    expect(example.changedFiles).toEqual([
      {
        path: "src/a.ts",
        previousPath: null,
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "@@ -2,7 +2,7 @@\n line 2\n line 3\n line 4\n-line 5\n+LINE FIVE\n line 6\n line 7\n line 8",
      },
    ]);
  });

  it("writes a git-style unified diff with /dev/null for adds and removes", () => {
    const example = buildDemoExample(
      input({
        meta: meta({ deleted: ["gone.txt"] }),
        baseFiles: { "src/a.ts": TEN_LINES, "gone.txt": "bye\n", "one.txt": "x\n" },
        headFiles: { "src/a.ts": TEN_LINES_CHANGED, "added.txt": "hi\nthere", "one.txt": "y\n" },
      }),
    );
    expect(example.diff).toBe(
      [
        "diff --git a/added.txt b/added.txt",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/added.txt",
        "@@ -0,0 +1,2 @@",
        "+hi",
        "+there",
        "\\ No newline at end of file",
        "diff --git a/gone.txt b/gone.txt",
        "deleted file mode 100644",
        "--- a/gone.txt",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-bye",
        "diff --git a/one.txt b/one.txt",
        "--- a/one.txt",
        "+++ b/one.txt",
        "@@ -1 +1 @@",
        "-x",
        "+y",
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -2,7 +2,7 @@",
        " line 2",
        " line 3",
        " line 4",
        "-line 5",
        "+LINE FIVE",
        " line 6",
        " line 7",
        " line 8",
        "",
      ].join("\n"),
    );
  });

  it("gives empty added files no patch, like GitHub", () => {
    const example = buildDemoExample(input({ headFiles: { "src/a.ts": TEN_LINES_CHANGED, "pkg/__init__.py": "" } }));
    const empty = example.changedFiles.find((file) => file.path === "pkg/__init__.py");
    expect(empty).toMatchObject({ status: "added", additions: 0, deletions: 0, patch: null });
    expect(example.diff).toContain("diff --git a/pkg/__init__.py b/pkg/__init__.py\nnew file mode 100644\ndiff --git");
  });

  it("normalises paths and sorts the head tree", () => {
    const example = buildDemoExample(
      input({
        baseFiles: { "./src//b.ts": "b\n", "src/a.ts": TEN_LINES },
        headFiles: { "./src/a.ts": TEN_LINES_CHANGED },
        answerKey: { bugs: [bug({ file: "./src/a.ts" })] },
      }),
    );
    expect(Object.keys(example.files)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(example.changedFiles[0].path).toBe("src/a.ts");
    expect(example.answerKey.bugs[0].file).toBe("src/a.ts");
  });

  it("allows an empty answer key (clean cases)", () => {
    expect(buildDemoExample(input({ answerKey: { bugs: [] } })).answerKey.bugs).toEqual([]);
  });

  it("rejects a head file identical to its base file", () => {
    const error = buildError(input({ headFiles: { "src/a.ts": TEN_LINES_CHANGED, "src/b.ts": "export const b = 1;\n" } }));
    expect(error.message).toContain('Demo example "sample"');
    expect(error.message).toContain("head/src/b.ts is identical to base/src/b.ts");
  });

  it("rejects deleted paths that are missing from base or present in head", () => {
    expect(buildError(input({ meta: meta({ deleted: ["src/nope.ts"] }) })).message).toContain(
      "deleted path src/nope.ts is not in base/",
    );
    expect(buildError(input({ meta: meta({ deleted: ["src/a.ts"] }) })).message).toContain(
      "deleted path src/a.ts is also in head/",
    );
  });

  it("rejects a pull request that changes nothing", () => {
    expect(buildError(input({ headFiles: {}, answerKey: { bugs: [] } })).message).toContain("changes no files");
  });

  it("rejects traversal and duplicate paths", () => {
    expect(buildError(input({ baseFiles: { "../x": "x\n", "src/a.ts": TEN_LINES } })).message).toMatch(
      /Demo example "sample": base path "\.\.\/x" is invalid/,
    );
    expect(buildError(input({ headFiles: { "../x": "x\n" } })).message).toContain('head path "../x" is invalid');
    expect(buildError(input({ meta: meta({ deleted: ["../x"] }) })).message).toContain('deleted path "../x" is invalid');
    expect(buildError(input({ answerKey: { bugs: [bug({ file: "../x" })] } })).message).toContain(
      'bug b1 file path "../x" is invalid',
    );
    expect(buildError(input({ baseFiles: { "src/a.ts": TEN_LINES, "./src/a.ts": TEN_LINES } })).message).toContain(
      "base/src/a.ts appears more than once",
    );
  });

  it("rejects invalid metadata and answer keys", () => {
    expect(buildError(input({ meta: meta({ slug: "Bad Slug" }) })).message).toContain("example.json is invalid");
    const duplicate = buildError(input({ answerKey: { bugs: [bug(), bug()] } }));
    expect(duplicate.message).toContain("answer-key.json is invalid");
    expect(duplicate.issues.join("\n")).toContain("Duplicate bug id b1");
    expect(buildError(input({ answerKey: { bugs: [bug({ startLine: 6, endLine: 5 })] } })).message).toContain(
      "endLine must be >= startLine",
    );
  });

  describe("answer-key checks name the slug and the bug id", () => {
    it("file must be in the head tree", () => {
      expect(buildError(input({ answerKey: { bugs: [bug({ file: "src/missing.ts" })] } })).message).toBe(
        'Demo example "sample": bug b1: file src/missing.ts is not in the head tree.',
      );
    });

    it("a removed file is not in the head tree", () => {
      const error = buildError(
        input({
          meta: meta({ deleted: ["src/b.ts"] }),
          answerKey: { bugs: [bug({ file: "src/b.ts", startLine: 1, endLine: 1, evidence: "b" })] },
        }),
      );
      expect(error.message).toContain("bug b1: file src/b.ts is not in the head tree");
    });

    it("endLine must be within the file", () => {
      expect(buildError(input({ answerKey: { bugs: [bug({ endLine: 11 })] } })).message).toBe(
        'Demo example "sample": bug b1: endLine 11 is past the end of src/a.ts (10 lines).',
      );
    });

    it("evidence must occur within the lines", () => {
      expect(buildError(input({ answerKey: { bugs: [bug({ evidence: "line 6" })] } })).message).toBe(
        'Demo example "sample": bug b1: evidence "line 6" is not within src/a.ts:5-5.',
      );
      // Evidence may span lines of the range.
      expect(() =>
        buildDemoExample(input({ answerKey: { bugs: [bug({ endLine: 6, evidence: "FIVE\nline 6" })] } })),
      ).not.toThrow();
    });

    it("the range must overlap a line the pull request adds", () => {
      expect(
        buildError(input({ answerKey: { bugs: [bug({ id: "b2", startLine: 2, endLine: 4, evidence: "line 3" })] } }))
          .message,
      ).toBe('Demo example "sample": bug b2: lines 2-4 of src/a.ts overlap no line the pull request adds.');
      expect(
        buildError(
          input({ answerKey: { bugs: [bug({ file: "src/b.ts", startLine: 1, endLine: 1, evidence: "export" })] } }),
        ).message,
      ).toContain("bug b1: lines 1-1 of src/b.ts overlap no line the pull request adds");
      expect(() =>
        buildDemoExample(input({ answerKey: { bugs: [bug({ startLine: 3, endLine: 5, evidence: "line 3" })] } })),
      ).not.toThrow();
    });
  });
});

describe("buildDemoCatalog", () => {
  const sample = buildDemoExample(input());
  const other = buildDemoExample(input({ meta: meta({ slug: "another" }) }));

  it("sorts examples by slug and recordings by id, and validates", () => {
    const catalog = buildDemoCatalog([sample, other], [recording("demo-sample"), recording("demo-another")]);
    expect(catalog.v).toBe(1);
    expect(catalog.examples.map((example) => example.slug)).toEqual(["another", "sample"]);
    expect(catalog.recordings.map((rec) => rec.id)).toEqual(["demo-another", "demo-sample"]);
    expect(DemoCatalogSchema.parse(JSON.parse(serializeDemoCatalog(catalog)))).toEqual(catalog);
  });

  it("serialises deterministically with 2-space JSON and a trailing newline", () => {
    const a = serializeDemoCatalog(buildDemoCatalog([sample, other], []));
    const b = serializeDemoCatalog(buildDemoCatalog([other, sample], []));
    expect(a).toBe(b);
    expect(a.endsWith("}\n")).toBe(true);
    expect(a).toContain('\n  "v": 1,');
  });

  it("rejects duplicate slugs", () => {
    expect(() => buildDemoCatalog([sample, sample], [])).toThrow(/Duplicate demo example slug "sample"/);
  });

  it("rejects recordings whose id is not demo-<existing slug>", () => {
    expect(() => buildDemoCatalog([sample], [recording("demo-nope")])).toThrow(InputError);
    expect(() => buildDemoCatalog([sample], [recording("sample")])).toThrow(/Recording "sample" does not match/);
    expect(() => buildDemoCatalog([sample], [recording("demo-sample"), recording("demo-sample")])).toThrow(
      /Duplicate recording id/,
    );
  });
});
