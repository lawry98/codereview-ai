import { afterEach, describe, expect, it, vi } from "vitest";

import { InputError, SourceError, type SourceErrorKind } from "../errors";
import { buildDemoExample } from "./build";
import { getDemoCatalog, getDemoExample } from "./catalog";
import { createDemoSource, DEMO_BASE_REF, DEMO_HEAD_REF, UNKNOWN_DEMO_MESSAGE } from "./source";

// Keep the real catalog, but let one test serve a synthetic example (with a deleted base file).
vi.mock("./catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./catalog")>();
  return { ...actual, getDemoExample: vi.fn(actual.getDemoExample) };
});

const SLUG = "ts-sql-injection";
const META_FILES = ["example.json", "answer-key.json", "pr.diff"];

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

afterEach(() => {
  vi.mocked(getDemoExample).mockClear();
});

describe("createDemoSource", () => {
  it("serves the example's PR text, head tree and changed files as a demo pull request", async () => {
    const example = getDemoExample(SLUG);
    if (example === null) throw new Error(`missing example ${SLUG}`);
    const source = createDemoSource(SLUG);

    expect(source.kind).toBe("demo");
    expect(await source.info()).toEqual({
      kind: "demo",
      label: example.pr.title,
      title: example.pr.title,
      description: example.pr.description,
      ref: DEMO_HEAD_REF,
      baseRef: DEMO_BASE_REF,
      url: null,
    });
    expect(await source.changedFiles()).toEqual(example.changedFiles);
    expect((await source.changedFiles())?.every((file) => file.patch?.startsWith("@@"))).toBe(true);
    expect((await source.listFiles()).map((file) => file.path)).toEqual(Object.keys(example.files).sort());

    const changed = example.changedFiles[0];
    const read = await source.readFile(changed.path);
    expect(read).toEqual({ path: changed.path, content: example.files[changed.path], size: read.size });
  });

  it("names nothing model-facing after the slug (it describes the planted bug)", async () => {
    for (const { slug } of getDemoCatalog().examples) {
      const info = await createDemoSource(slug).info();
      for (const value of [info.label, info.title, info.description, info.ref, info.baseRef]) {
        expect(value ?? "").not.toContain(slug);
      }
    }
  });

  it("lists and reads only head-tree files for every example: no meta files, answer keys or deletions", async () => {
    for (const example of getDemoCatalog().examples) {
      const source = createDemoSource(example.slug);
      const paths = (await source.listFiles()).map((file) => file.path);

      expect(paths).toEqual(Object.keys(example.files).sort());
      for (const meta of META_FILES) {
        expect(paths.some((path) => path === meta || path.endsWith(`/${meta}`)), meta).toBe(false);
        expect(await sourceErrorKind(source.readFile(meta))).toBe("not_found");
      }
      for (const deleted of example.deleted) expect(paths).not.toContain(deleted);

      const served = JSON.stringify([await source.info(), await source.changedFiles(), await source.listFiles()]);
      for (const bug of example.answerKey.bugs) expect(served).not.toContain(bug.explanation);
    }
  });

  it("never serves base-only content (a file the PR deletes)", async () => {
    const synthetic = buildDemoExample({
      meta: {
        slug: "synthetic-example",
        title: "Synthetic example",
        summary: "A synthetic example with a deleted file.",
        languages: ["typescript"],
        pr: { title: "Replace the legacy helper", description: "" },
        deleted: ["src/legacy.ts"],
      },
      answerKey: { bugs: [] },
      baseFiles: { "src/legacy.ts": "export const legacy = 1;\n", "src/main.ts": "export const main = 1;\n" },
      headFiles: { "src/main.ts": "export const main = 2;\n" },
    });
    vi.mocked(getDemoExample).mockReturnValueOnce(synthetic);

    const source = createDemoSource("synthetic-example");
    expect((await source.listFiles()).map((file) => file.path)).toEqual(["src/main.ts"]);
    expect(await sourceErrorKind(source.readFile("src/legacy.ts"))).toBe("not_found");
    expect((await source.changedFiles())?.map((file) => [file.path, file.status])).toEqual([
      ["src/legacy.ts", "removed"],
      ["src/main.ts", "modified"],
    ]);
  });

  it("applies maxFileBytes and the memory source's path guards", async () => {
    const example = getDemoExample(SLUG);
    if (example === null) throw new Error(`missing example ${SLUG}`);
    const path = example.changedFiles[0].path;

    const small = createDemoSource(SLUG, { maxFileBytes: 10 });
    expect(await sourceErrorKind(small.readFile(path))).toBe("too_large");
    expect(await sourceErrorKind(small.readFile("../answer-key.json"))).toBe("invalid_path");
    expect(await sourceErrorKind(small.readFile("/etc/passwd"))).toBe("invalid_path");
  });

  it("throws InputError('Unknown demo example.') for a slug that is not in the catalog", () => {
    for (const slug of ["nope", "../ts-sql-injection", "", "TS-SQL-INJECTION", "constructor"]) {
      expect(() => createDemoSource(slug), slug).toThrow(InputError);
      expect(() => createDemoSource(slug), slug).toThrow(UNKNOWN_DEMO_MESSAGE);
    }
  });
});
