import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { InputError } from "../errors";
import { createRunEmitter } from "../events";
import { createRunRecorder, type RunRecording } from "../runs/recording";
import catalogJson from "./catalog.generated.json";
import { buildDemoCatalog, buildDemoExample, serializeDemoCatalog } from "./build";
import { getBundledRecording, getDemoCatalog, getDemoExample, isDemoSlug, listDemoExamples } from "./catalog";
import {
  DEFAULT_DEMO_CATALOG_PATH,
  DEFAULT_DEMO_EXAMPLES_ROOT,
  DEMO_DIFF_FILE,
  MAX_DEMO_FILE_BYTES,
  readDemoExamples,
  readDemoRecordings,
  writeDemoArtifacts,
} from "./fs";
import { DemoCatalogSchema, DemoExampleSummarySchema } from "./schema";

function simulatedRecording(id: string): RunRecording {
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
  return recorder.toRecording({ id, target: null, label: "demo/one", provider: "mock", model: "mock-1", simulated: true });
}

const STALE = "The demo catalog is stale: run npm run demo:catalog and commit the result.";

describe("generated catalog", () => {
  it("matches a rebuild from demo/examples and demo/recordings", async () => {
    const examples = (await readDemoExamples()).map((input) => buildDemoExample(input));
    const catalog = buildDemoCatalog(examples, await readDemoRecordings());

    const committed = await readFile(DEFAULT_DEMO_CATALOG_PATH, "utf8");
    expect(committed, STALE).toBe(serializeDemoCatalog(catalog));
    for (const example of catalog.examples) {
      const diff = await readFile(join(DEFAULT_DEMO_EXAMPLES_ROOT, example.slug, DEMO_DIFF_FILE), "utf8");
      expect(diff, `${example.slug}/${DEMO_DIFF_FILE}: ${STALE}`).toBe(example.diff);
    }
  });

  it("parses with DemoCatalogSchema", () => {
    expect(DemoCatalogSchema.safeParse(catalogJson).success).toBe(true);
    expect(getDemoCatalog().examples.length).toBeGreaterThanOrEqual(1);
  });
});

describe("catalog lookups", () => {
  it("lists summaries without file contents, diffs or evidence", () => {
    const summaries = listDemoExamples();
    const { examples } = getDemoCatalog();
    expect(summaries.map((summary) => summary.slug)).toEqual(examples.map((example) => example.slug));

    for (const summary of summaries) {
      expect(DemoExampleSummarySchema.parse(summary)).toEqual(summary);
      for (const key of ["files", "changedFiles", "diff", "answerKey", "pr", "deleted"]) {
        expect(summary).not.toHaveProperty(key);
      }
      for (const entry of summary.bugs) expect(entry).not.toHaveProperty("evidence");

      const example = examples.find((candidate) => candidate.slug === summary.slug);
      expect(example).toBeDefined();
      const text = JSON.stringify(summary);
      for (const content of Object.values(example?.files ?? {})) expect(text).not.toContain(content);
      for (const file of example?.changedFiles ?? []) if (file.patch) expect(text).not.toContain(file.patch);
      for (const planted of example?.answerKey.bugs ?? []) expect(text).not.toContain(JSON.stringify(planted.evidence));
      expect(summary.bugCount).toBe(example?.answerKey.bugs.length);
    }
  });

  it("summarises categories in a fixed order and links recordings", () => {
    const summary = listDemoExamples().find((entry) => entry.slug === "ts-sql-injection");
    expect(summary).toMatchObject({
      title: expect.any(String),
      languages: ["typescript"],
      categories: ["security", "performance"],
      bugCount: 2,
    });
    const recording = getBundledRecording(`demo-ts-sql-injection`);
    expect(summary?.recordingId).toBe(recording?.id ?? null);
    expect(summary?.recordingSimulated).toBe(recording?.simulated ?? null);
  });

  it("returns full examples as copies, and null for unknown slugs", () => {
    expect(getDemoExample("nope")).toBeNull();
    const example = getDemoExample("ts-sql-injection");
    expect(example).not.toBeNull();
    if (!example) return;
    expect(example.changedFiles.map((file) => file.path)).toEqual(["src/routes/products.ts"]);
    expect(example.diff.startsWith("diff --git a/src/routes/products.ts b/src/routes/products.ts\n")).toBe(true);
    expect(example.files["package.json"]).toContain('"express"');

    example.files["src/routes/products.ts"] = "mutated";
    expect(getDemoExample("ts-sql-injection")?.files["src/routes/products.ts"]).not.toBe("mutated");
  });

  it("checks slugs and recording ids against the catalog", () => {
    expect(isDemoSlug("ts-sql-injection")).toBe(true);
    expect(isDemoSlug("nope")).toBe(false);
    expect(isDemoSlug("../ts-sql-injection")).toBe(false);
    expect(isDemoSlug(42)).toBe(false);
    expect(getBundledRecording("demo-nope")).toBeNull();
  });
});

describe("ts-sql-injection answer key", () => {
  it("points at the planted lines of the head file", () => {
    const example = getDemoExample("ts-sql-injection");
    if (!example) throw new Error("missing example");
    const lines = example.files["src/routes/products.ts"].split("\n");
    const [b1, b2] = example.answerKey.bugs;

    expect(b1).toMatchObject({ id: "b1", category: "security", severity: "critical" });
    expect(lines.slice(b1.startLine - 1, b1.endLine).join("\n")).toContain("WHERE name ILIKE '%${term}%'");
    expect(b2).toMatchObject({ id: "b2", category: "performance", severity: "warning" });
    expect(lines[b2.startLine - 1]).toContain("const limit = Number(req.query.limit)");

    // Every head file stays small, and nothing in the example hints at the bugs.
    for (const [path, content] of Object.entries(example.files)) {
      expect(content.split("\n").length, path).toBeLessThanOrEqual(151);
      expect(content.toLowerCase(), path).not.toMatch(/injection|\bbug\b|vulnerab|todo|fixme/);
    }
    expect(`${example.pr.title}\n${example.pr.description}`.toLowerCase()).not.toMatch(/injection|bug|vulnerab|unbounded/);
  });
});

describe("demo fs", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "demo-fs-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeExample(slug: string, dir = slug): Promise<string> {
    const base = join(root, dir);
    await mkdir(join(base, "base", "src"), { recursive: true });
    await mkdir(join(base, "head", "src"), { recursive: true });
    await writeFile(
      join(base, "example.json"),
      JSON.stringify({
        slug,
        title: "T",
        summary: "S",
        languages: ["typescript"],
        pr: { title: "P", description: "" },
        deleted: [],
      }),
    );
    await writeFile(join(base, "answer-key.json"), JSON.stringify({ bugs: [] }));
    await writeFile(join(base, "base", "src", "a.ts"), "a\n");
    await writeFile(join(base, "head", "src", "a.ts"), "b\n");
    return base;
  }

  async function readError(): Promise<InputError> {
    try {
      await readDemoExamples(root);
    } catch (error) {
      expect(error).toBeInstanceOf(InputError);
      return error as InputError;
    }
    throw new Error("expected readDemoExamples to throw");
  }

  it("reads example.json, answer-key.json, base/** and head/**", async () => {
    await writeExample("one");
    const [example] = await readDemoExamples(root);
    expect(example.meta.slug).toBe("one");
    expect(example.answerKey).toEqual({ bugs: [] });
    expect(example.baseFiles).toEqual({ "src/a.ts": "a\n" });
    expect(example.headFiles).toEqual({ "src/a.ts": "b\n" });
  });

  it("requires the directory name to equal the slug", async () => {
    await writeExample("one", "two");
    expect((await readError()).message).toContain('slug "one" must equal the directory name "two"');
  });

  it("rejects symbolic links", async () => {
    const base = await writeExample("one");
    await symlink(join(base, "base", "src", "a.ts"), join(base, "head", "src", "link.ts"));
    expect((await readError()).message).toContain("head/src/link.ts is a symbolic link");
  });

  it("rejects oversized and non-UTF-8 files", async () => {
    const base = await writeExample("one");
    await writeFile(join(base, "base", "big.txt"), "x".repeat(MAX_DEMO_FILE_BYTES + 1));
    expect((await readError()).message).toContain(`demo files are at most ${MAX_DEMO_FILE_BYTES} bytes`);
    await rm(join(base, "base", "big.txt"));
    await writeFile(join(base, "base", "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    expect((await readError()).message).toContain("base/latin1.txt is not valid UTF-8 text");
  });

  it("rejects invalid metadata and answer keys", async () => {
    const base = await writeExample("one");
    await writeFile(join(base, "answer-key.json"), JSON.stringify({ bugs: [{ id: "x" }] }));
    expect((await readError()).message).toContain("one/answer-key.json is invalid");
    await writeFile(join(base, "example.json"), "{");
    expect((await readError()).message).toContain("one/example.json is not valid JSON");
  });

  it("reads no recordings from a missing directory and checks recording ids", async () => {
    expect(await readDemoRecordings(join(root, "missing"))).toEqual([]);
    await writeFile(join(root, "one.json"), JSON.stringify(simulatedRecording("demo-one")));
    expect((await readDemoRecordings(root)).map((recording) => recording.id)).toEqual(["demo-one"]);

    await writeFile(join(root, "other.json"), JSON.stringify(simulatedRecording("demo-one")));
    await expect(readDemoRecordings(root)).rejects.toThrow(/other\.json: id "demo-one" must be "demo-other"/);
    await rm(join(root, "other.json"));

    await writeFile(join(root, "broken.json"), JSON.stringify({ v: 1 }));
    await expect(readDemoRecordings(root)).rejects.toThrow(/broken\.json is not a valid run recording/);
  });

  it("writes each pr.diff and the catalog JSON", async () => {
    await writeExample("one");
    const catalog = buildDemoCatalog((await readDemoExamples(root)).map((input) => buildDemoExample(input)), []);
    const catalogPath = join(root, "catalog.json");
    await writeDemoArtifacts(catalog, root, catalogPath);
    expect(await readFile(join(root, "one", DEMO_DIFF_FILE), "utf8")).toBe(catalog.examples[0].diff);
    expect(await readFile(catalogPath, "utf8")).toBe(serializeDemoCatalog(catalog));
  });
});
