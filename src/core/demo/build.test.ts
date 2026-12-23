import { describe, expect, it } from "vitest";

import { InputError } from "../errors";
import { LINE_TOLERANCE } from "../evals/rules";
import { createRunEmitter } from "../events";
import { createRunRecorder, type RunRecording } from "../runs/recording";
import {
  buildDemoCatalog,
  buildDemoExample,
  countLines,
  serializeDemoCatalog,
  type DemoExampleInput,
} from "./build";
import {
  DemoCatalogSchema,
  DemoExampleSchema,
  MAX_NEUTRAL_REASON_LENGTH,
  type DemoExampleMeta,
  type NeutralZone,
  type PlantedBug,
} from "./schema";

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

  describe("neutral zones", () => {
    const THIRTY_LINES = Array.from({ length: 30 }, (_, i) => `row ${i + 1}`).join("\n") + "\n";
    const THIRTY_LINES_CHANGED = THIRTY_LINES.replace("row 20\n", "ROW TWENTY\n");

    function zone(overrides: Partial<NeutralZone> = {}): NeutralZone {
      return {
        id: "n1",
        file: "src/b.ts",
        startLine: 1,
        endLine: 1,
        categories: ["security"],
        reason: "A legitimate observation about these lines that is not a planted bug.",
        ...overrides,
      };
    }

    /** src/long.ts (30 lines) with a planted bug on line 20, the only line the pull request changes there. */
    function longInput(zones: NeutralZone[]): DemoExampleInput {
      return input({
        answerKey: {
          bugs: [bug({ file: "src/long.ts", startLine: 20, endLine: 20, evidence: "ROW TWENTY" })],
          neutral: zones,
        },
        baseFiles: { "src/long.ts": THIRTY_LINES },
        headFiles: { "src/long.ts": THIRTY_LINES_CHANGED },
      });
    }

    it("keeps a valid zone (normalised path) and leaves keys without zones as exactly { bugs }", () => {
      const zones = [zone({ file: "./src/b.ts" })];
      const example = buildDemoExample(input({ answerKey: { bugs: [bug()], neutral: zones } }));
      expect(example.answerKey.neutral).toEqual([zone()]);
      expect(Object.keys(example.answerKey)).toEqual(["bugs", "neutral"]);

      const plain = buildDemoExample(input());
      expect(plain.answerKey).not.toHaveProperty("neutral");
      expect(Object.keys(plain.answerKey)).toEqual(["bugs"]);
      // An empty list is kept as given.
      expect(buildDemoExample(input({ answerKey: { bugs: [bug()], neutral: [] } })).answerKey.neutral).toEqual([]);
    });

    it("needs no added line: a zone on unchanged lines (or a clean case) is fine", () => {
      // src/b.ts is not changed by the pull request.
      expect(() => buildDemoExample(input({ answerKey: { bugs: [], neutral: [zone()] } }))).not.toThrow();
    });

    it("allows a planted bug more than 2 x LINE_TOLERANCE lines away in the same file", () => {
      expect(2 * LINE_TOLERANCE).toBe(6);
      // Bug on line 20: zones ending on line 13 or starting on line 27 are 7 lines away.
      const example = buildDemoExample(
        longInput([
          zone({ id: "n1", file: "src/long.ts", startLine: 10, endLine: 13 }),
          zone({ id: "n2", file: "src/long.ts", startLine: 27, endLine: 30, categories: ["bug", "performance"] }),
        ]),
      );
      expect(example.answerKey.neutral?.map((entry) => entry.id)).toEqual(["n1", "n2"]);
    });

    it("rejects a zone whose file is not in the head tree", () => {
      const missing = buildError(input({ answerKey: { bugs: [bug()], neutral: [zone({ file: "src/missing.ts" })] } }));
      expect(missing.message).toBe(
        'Demo example "sample": neutral zone n1: file src/missing.ts is not in the head tree.',
      );
      expect(
        buildError(input({ meta: meta({ deleted: ["src/b.ts"] }), answerKey: { bugs: [bug()], neutral: [zone()] } }))
          .message,
      ).toContain("neutral zone n1: file src/b.ts is not in the head tree");
      expect(
        buildError(input({ answerKey: { bugs: [bug()], neutral: [zone({ id: "n2", file: "../x" })] } })).message,
      ).toContain('neutral zone n2 file path "../x" is invalid');
    });

    it("rejects a zone that ends past the end of its file", () => {
      expect(
        buildError(input({ answerKey: { bugs: [], neutral: [zone({ file: "src/a.ts", startLine: 9, endLine: 11 })] } }))
          .message,
      ).toBe('Demo example "sample": neutral zone n1: endLine 11 is past the end of src/a.ts (10 lines).');
    });

    it("rejects a zone within 2 x LINE_TOLERANCE lines of a planted bug in the same file", () => {
      const tooClose = (zones: NeutralZone[]) => buildError(longInput(zones)).message;
      expect(tooClose([zone({ file: "src/long.ts", startLine: 10, endLine: 14 })])).toBe(
        'Demo example "sample": neutral zone n1: bug b1 (src/long.ts:20-20) is within 6 lines of src/long.ts:10-14; ' +
          "keep planted bugs more than 2 x LINE_TOLERANCE lines away from a neutral zone.",
      );
      expect(tooClose([zone({ id: "n3", file: "src/long.ts", startLine: 26, endLine: 30 })])).toContain(
        "neutral zone n3: bug b1 (src/long.ts:20-20) is within 6 lines",
      );
      expect(tooClose([zone({ file: "src/long.ts", startLine: 19, endLine: 21 })])).toContain(
        "neutral zone n1: bug b1",
      );
      // The same lines in another file are fine.
      expect(() =>
        buildDemoExample(
          input({ answerKey: { bugs: [bug()], neutral: [zone({ file: "src/b.ts", startLine: 1, endLine: 1 })] } }),
        ),
      ).not.toThrow();
    });

    it("rejects duplicate zone ids and malformed zones in the answer key", () => {
      const duplicate = buildError(input({ answerKey: { bugs: [bug()], neutral: [zone(), zone()] } }));
      expect(duplicate.message).toContain('Demo example "sample": answer-key.json is invalid.');
      expect(duplicate.issues.join("\n")).toContain("Duplicate neutral zone id n1");

      const invalid = (overrides: Partial<NeutralZone>) =>
        buildError(input({ answerKey: { bugs: [bug()], neutral: [zone(overrides)] } })).issues.join("\n");
      expect(invalid({ id: "b1" })).toContain("Neutral zone ids look like n1, n2, ...");
      expect(invalid({ startLine: 2, endLine: 1 })).toContain("endLine must be >= startLine");
      expect(invalid({ startLine: 0 })).toContain("neutral.0.startLine");
      expect(invalid({ categories: [] })).toContain("neutral.0.categories");
      expect(invalid({ categories: ["security", "security"] })).toContain("Neutral zone categories must be unique");
      expect(invalid({ categories: ["style" as NeutralZone["categories"][number]] })).toContain("neutral.0.categories");
      expect(invalid({ reason: "" })).toContain("neutral.0.reason");
      expect(invalid({ reason: "x".repeat(MAX_NEUTRAL_REASON_LENGTH + 1) })).toContain("neutral.0.reason");
      const longest = zone({ reason: "x".repeat(MAX_NEUTRAL_REASON_LENGTH) });
      expect(() => buildDemoExample(input({ answerKey: { bugs: [bug()], neutral: [longest] } }))).not.toThrow();
    });

    it("accepts every category once and rejects unknown answer-key fields", () => {
      const all = zone({ categories: ["bug", "security", "performance", "best_practice", "refactoring"] });
      const example = buildDemoExample(input({ answerKey: { bugs: [bug()], neutral: [all] } }));
      expect(example.answerKey.neutral).toEqual([all]);
      const extra = { ...zone(), note: "x" } as NeutralZone;
      expect(buildError(input({ answerKey: { bugs: [bug()], neutral: [extra] } })).message).toContain(
        "answer-key.json is invalid",
      );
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
