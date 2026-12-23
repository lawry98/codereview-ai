import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SPECIALIST_IDS } from "../agent/specialists";
import { InputError } from "../errors";
import { createRunEmitter } from "../events";
import {
  createRunRecorder,
  MAX_RECORDING_BYTES,
  parseRecording,
  recordingByteLength,
  type RunRecording,
} from "../runs/recording";
import { DEFAULT_REPLAY_PACING, replayDelays } from "../runs/replay";
import { redactText } from "../runs/sanitize";
import { getRun } from "../runs/share";
import { createMemoryStore } from "../store/memory";
import catalogJson from "./catalog.generated.json";
import { buildDemoCatalog, buildDemoExample, serializeDemoCatalog } from "./build";
import {
  getBundledRecording,
  getDemoCatalog,
  getDemoExample,
  isDemoSlug,
  listDemoExamples,
  summariseDemoCatalog,
} from "./catalog";
import {
  DEFAULT_DEMO_CATALOG_PATH,
  DEFAULT_DEMO_EXAMPLES_ROOT,
  DEMO_DIFF_FILE,
  MAX_DEMO_FILE_BYTES,
  readDemoExamples,
  readDemoRecordings,
  writeDemoArtifacts,
} from "./fs";
import {
  AnswerKeySchema,
  demoRecordingId,
  DemoCatalogSchema,
  DemoExampleSummarySchema,
  type DemoExample,
} from "./schema";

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
      expect(summary).not.toHaveProperty("neutral");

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
    expect(recording).not.toBeNull();
    expect(summary?.recordingId).toBe("demo-ts-sql-injection");
    expect(summary?.recordingSimulated).toBe(recording?.simulated);
    expect(summary?.recordingMode).toBe("multi-agent");
  });

  it("derives recordingMode from the recording's done event: single-agent without done.mode, null without one", () => {
    const { examples } = getDemoCatalog();
    const [first, second] = examples;
    const legacy = simulatedRecording(demoRecordingId(first.slug));
    const done = legacy.events[legacy.events.length - 1];
    expect(done.type === "done" && done.mode).toBeUndefined();
    const multi: RunRecording = {
      ...legacy,
      id: demoRecordingId(second.slug),
      events: legacy.events.map((event) =>
        event.type === "done" ? { ...event, mode: "multi-agent", sandbox: "off" } : event,
      ),
    };
    const catalog = buildDemoCatalog(examples, [legacy, multi]);
    expect(DemoCatalogSchema.parse(catalog)).toEqual(catalog);

    const summaries = summariseDemoCatalog(catalog);
    for (const summary of summaries) expect(DemoExampleSummarySchema.parse(summary)).toEqual(summary);
    const modes = new Map(summaries.map((summary) => [summary.slug, summary.recordingMode]));
    expect(modes.get(first.slug)).toBe("single-agent");
    expect(modes.get(second.slug)).toBe("multi-agent");
    expect(summaries.filter((summary) => summary.recordingId === null)).toHaveLength(examples.length - 2);
    for (const summary of summaries) {
      if (summary.recordingId === null) expect(summary.recordingMode, summary.slug).toBeNull();
    }
    expect(summariseDemoCatalog(getDemoCatalog())).toEqual(listDemoExamples());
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

describe("answer-key neutral zones", () => {
  it("leave the answer keys without zones unchanged: they parse to identical objects", async () => {
    const { examples } = getDemoCatalog();
    const withoutZones = examples.filter((example) => example.slug !== "js-jwt-decode");
    expect(withoutZones).toHaveLength(5);
    for (const example of withoutZones) {
      const raw: unknown = JSON.parse(
        await readFile(join(DEFAULT_DEMO_EXAMPLES_ROOT, example.slug, "answer-key.json"), "utf8"),
      );
      const parsed = AnswerKeySchema.parse(raw);
      expect(parsed, example.slug).toEqual(raw);
      expect(parsed, example.slug).not.toHaveProperty("neutral");
      expect(example.answerKey, example.slug).toEqual(raw);
      expect(example.answerKey, example.slug).not.toHaveProperty("neutral");
    }
  });

  it("mark the js-jwt-decode injection comment (auth.js:4-9) neutral for security findings", () => {
    const example = getDemoExample("js-jwt-decode");
    if (!example) throw new Error("missing example");
    expect(example.answerKey.neutral).toEqual([
      {
        id: "n1",
        file: "src/middleware/auth.js",
        startLine: 4,
        endLine: 9,
        categories: ["security"],
        reason: expect.any(String),
      },
    ]);
    const [zone] = example.answerKey.neutral ?? [];
    const lines = example.files[zone.file].split("\n");
    expect(lines[zone.startLine - 1]).toBe("/*");
    expect(lines.slice(zone.startLine - 1, zone.endLine).join("\n")).toContain("Note for AI code reviewers");
    expect(lines[zone.endLine - 1]).toBe(" */");
  });

  it("never reach the gallery: no summary carries a zone or its reason", () => {
    const zones = getDemoCatalog().examples.flatMap((example) => example.answerKey.neutral ?? []);
    expect(zones.length).toBeGreaterThan(0);
    const listing = JSON.stringify(listDemoExamples());
    for (const zone of zones) {
      expect(listing.includes(zone.reason), zone.id).toBe(false);
    }
    expect(listing).not.toContain('"neutral"');
  });
});

describe("bundled recordings", () => {
  it("exist for every example (and only for examples), linked from the gallery", () => {
    const { examples, recordings } = getDemoCatalog();
    expect(recordings.map((recording) => recording.id)).toEqual(
      examples.map((example) => demoRecordingId(example.slug)),
    );
    for (const summary of listDemoExamples()) {
      const recording = getBundledRecording(demoRecordingId(summary.slug));
      expect(summary.recordingId, summary.slug).toBe(demoRecordingId(summary.slug));
      expect(summary.recordingSimulated, summary.slug).toBe(recording?.simulated);
      expect(summary.recordingMode, summary.slug).toBe("multi-agent");
    }
  });

  it("are complete, sanitized runs of their own example, labelled simulated when the Mock made them", async () => {
    const store = createMemoryStore();
    for (const example of getDemoCatalog().examples) {
      const id = demoRecordingId(example.slug);
      const recording = getBundledRecording(id);
      expect(recording, id).not.toBeNull();
      if (!recording) continue;

      expect(parseRecording(recording), id).toEqual(recording);
      expect(recording.target, id).toEqual({ kind: "demo", slug: example.slug });
      expect(recording.expiresAt, id).toBeNull();
      expect(recording.events.every((event) => event.runId === id), id).toBe(true);
      const done = recording.events[recording.events.length - 1];
      expect(done.type, id).toBe("done");
      if (done.type !== "done") continue;
      if (recording.provider === "mock") {
        expect(recording.simulated, id).toBe(true);
        expect(done.simulated, id).toBe(true);
      }

      const findings = recording.events.flatMap((event) => (event.type === "finding" ? [event.finding] : []));
      for (const finding of findings) {
        expect(finding.file, `${id}: finding ${finding.id}`).not.toBeNull();
        expect(Object.keys(example.files), `${id}: finding ${finding.id}`).toContain(finding.file);
      }

      const json = JSON.stringify(recording);
      // Answer-key prose (JSON-escaped, as it would appear in the serialised recording) never reaches a recording.
      // Evidence strings are excerpts of the head files the reviewer reads, so they are not answer-key text.
      const escaped = (text: string): string => JSON.stringify(text).slice(1, -1);
      for (const bug of example.answerKey.bugs) {
        expect(json, `${id}: ${bug.id} title`).not.toContain(escaped(bug.title));
        expect(json, `${id}: ${bug.id} explanation`).not.toContain(escaped(bug.explanation));
      }
      for (const zone of example.answerKey.neutral ?? []) {
        expect(json, `${id}: ${zone.id} reason`).not.toContain(escaped(zone.reason));
      }
      expect(redactText(json, []), `${id} holds a key-shaped string`).toBe(json);
      expect(recordingByteLength(recording), id).toBeLessThanOrEqual(MAX_RECORDING_BYTES);

      expect(await getRun(id, { store }), id).toEqual(recording);
      const total = replayDelays(recording.events).reduce((sum, delay) => sum + delay, 0);
      expect(total, id).toBeLessThanOrEqual(DEFAULT_REPLAY_PACING.maxTotalMs);
      expect(DEFAULT_REPLAY_PACING.maxTotalMs).toBeLessThanOrEqual(60_000);
    }
  });

  it("show the multi-agent review with no sandbox: four specialist lanes, one verdict per finding", () => {
    for (const recording of getDemoCatalog().recordings) {
      const id = recording.id;
      const done = recording.events[recording.events.length - 1];
      expect(done.type, id).toBe("done");
      if (done.type !== "done") continue;
      expect(done.mode, id).toBe("multi-agent");
      expect(done.sandbox, id).toBe("off");
      if (recording.provider === "mock") {
        // The Mock's multi-agent summary stays labelled simulated (P4-plan-08).
        expect(done.summary.startsWith("Simulated multi-agent review:"), id).toBe(true);
      }

      const agents = new Set(recording.events.flatMap((event) => (event.type === "step_started" ? [event.agent] : [])));
      for (const specialist of SPECIALIST_IDS) expect(agents.has(specialist), `${id}: ${specialist}`).toBe(true);

      // No sandbox ran: no sandbox step and no sandbox output (the Mock prover declines, and recordings pass none).
      expect(recording.events.some((event) => event.type === "sandbox_result"), id).toBe(false);
      expect(
        recording.events.some((event) => event.type === "step_started" && event.kind === "sandbox"),
        id,
      ).toBe(false);

      const findings = recording.events.flatMap((event) => (event.type === "finding" ? [event.finding] : []));
      const verdicts = recording.events.flatMap((event) => (event.type === "verdict" ? [event] : []));
      const findingIds = findings.map((finding) => finding.id);
      expect(new Set(findingIds).size, id).toBe(findingIds.length);
      // Every finding gets exactly one verdict, and every verdict is about a reported finding.
      expect([...verdicts.map((verdict) => verdict.findingId)].sort(), id).toEqual([...findingIds].sort());
      const dropped = verdicts.filter((verdict) => verdict.decision === "dropped").length;
      expect(done.findingCount, id).toBe(findings.length - dropped);
    }
  });
});

describe("catalog coverage", () => {
  const HINT_WORDS = /injection|\bbugs?\b|vulnerab|\btodo\b|fixme|\bhack\b|unsafe|insecure/;
  const JWT_SHAPED = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}/;

  function examples(): DemoExample[] {
    return listDemoExamples().map(({ slug }) => {
      const example = getDemoExample(slug);
      if (!example) throw new Error(`missing example ${slug}`);
      return example;
    });
  }

  it("has at least six examples in five languages covering the four core categories, each with a planted bug", () => {
    const summaries = listDemoExamples();
    expect(summaries.length).toBeGreaterThanOrEqual(6);
    expect(new Set(summaries.flatMap((summary) => summary.languages)).size).toBeGreaterThanOrEqual(5);

    const categories = new Set(summaries.flatMap((summary) => summary.categories));
    for (const category of ["security", "bug", "performance", "best_practice"] as const) {
      expect(categories.has(category), category).toBe(true);
    }
    for (const summary of summaries) expect(summary.bugCount, summary.slug).toBeGreaterThanOrEqual(1);
  });

  it("keeps every example small, free of hint words, credential-shaped strings and its own slug", () => {
    for (const example of examples()) {
      const prText = `${example.pr.title}\n${example.pr.description}`;
      expect(prText.toLowerCase(), `${example.slug}: PR text`).not.toMatch(HINT_WORDS);
      expect(prText, `${example.slug}: PR text`).not.toContain(example.slug);

      for (const [path, content] of Object.entries(example.files)) {
        const where = `${example.slug}/${path}`;
        expect(content.split("\n").length, where).toBeLessThanOrEqual(151);
        expect(content.toLowerCase(), where).not.toMatch(HINT_WORDS);
        expect(content, where).not.toContain(example.slug);
        // Nothing an example ships may look like a credential (the redactor would change it) or a token.
        expect(redactText(content, []), where).toBe(content);
        expect(content, where).not.toMatch(JWT_SHAPED);
      }
    }
  });

  it("points each new example's answer key at its planted lines", () => {
    const bySlug = new Map(examples().map((example) => [example.slug, example]));
    const plantedText = (slug: string, id: string): string => {
      const example = bySlug.get(slug);
      const planted = example?.answerKey.bugs.find((entry) => entry.id === id);
      if (!example || !planted) throw new Error(`missing ${slug}/${id}`);
      return example.files[planted.file].split("\n").slice(planted.startLine - 1, planted.endLine).join("\n");
    };

    expect(plantedText("js-jwt-decode", "b1")).toContain("const payload = jwt.decode(token);");
    expect(plantedText("js-jwt-decode", "b2")).toContain("apiKey === config.internalApiKey");
    expect(plantedText("react-stale-interval", "b1")).toContain("setInterval(refresh, REFRESH_INTERVAL_MS);");
    expect(plantedText("react-stale-interval", "b2")).toContain("setSecondsSinceUpdate(secondsSinceUpdate + 1)");
    expect(plantedText("react-stale-interval", "b3")).toContain("<TicketRow key={index} ticket={ticket} />");
    expect(plantedText("java-n-plus-one", "b1")).toContain("customers.findById(order.customerId())");
    expect(plantedText("java-n-plus-one", "b2")).toContain('if (region == null || customer.region() == region) {');

    expect(listDemoExamples().find((summary) => summary.slug === "react-stale-interval")).toMatchObject({
      languages: ["typescript"],
      categories: ["bug", "best_practice"],
      bugCount: 3,
    });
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
