/**
 * Reads demo examples and bundled recordings from disk and writes the generated artifacts (`pr.diff` files and
 * `catalog.generated.json`).
 *
 * Node-only: imported by scripts (`npm run demo:catalog`, `npm run record`), the Node-only eval case loader
 * (`src/core/evals/cases.ts`) and tests, never by app code or the barrel (the app imports the generated JSON through
 * `catalog.ts`, so it needs no filesystem at runtime).
 */
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formatIssues, InputError } from "../errors";
import { parseRecording, RunRecordingSchema, type RunRecording } from "../runs/recording";
import type { DemoExampleInput } from "./build";
import { serializeDemoCatalog } from "./build";
import {
  AnswerKeySchema,
  demoRecordingId,
  DemoExampleMetaSchema,
  type DemoCatalog,
} from "./schema";

/** Repository root (this file lives in `src/core/demo/`). */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export const DEFAULT_DEMO_EXAMPLES_ROOT = join(REPO_ROOT, "demo", "examples");
export const DEFAULT_DEMO_RECORDINGS_ROOT = join(REPO_ROOT, "demo", "recordings");
export const DEFAULT_DEMO_CATALOG_PATH = join(REPO_ROOT, "src", "core", "demo", "catalog.generated.json");

/** Largest example file read, in bytes. */
export const MAX_DEMO_FILE_BYTES = 200_000;

/** The generated diff written next to each example. */
export const DEMO_DIFF_FILE = "pr.diff";

const utf8 = new TextDecoder("utf-8", { fatal: true });

function invalid(message: string, issues?: readonly string[]): never {
  const detail = issues && issues.length > 0 ? ` ${issues.join("; ")}` : "";
  throw new InputError(`${message}${detail}`, { issues });
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** Reads one regular UTF-8 file of at most `MAX_DEMO_FILE_BYTES`; symlinks and other file types are rejected. */
async function readTextFile(path: string, label: string): Promise<string> {
  const stats = await lstat(path);
  if (stats.isSymbolicLink()) invalid(`${label} is a symbolic link: demo examples hold regular files only.`);
  if (!stats.isFile()) invalid(`${label} is not a regular file.`);
  if (stats.size > MAX_DEMO_FILE_BYTES) {
    invalid(`${label} is ${stats.size} bytes: demo files are at most ${MAX_DEMO_FILE_BYTES} bytes.`);
  }
  try {
    return utf8.decode(await readFile(path));
  } catch {
    return invalid(`${label} is not valid UTF-8 text.`);
  }
}

async function readJsonFile(path: string, label: string): Promise<unknown> {
  const text = await readTextFile(path, label);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return invalid(`${label} is not valid JSON.`);
  }
}

/** Every regular file under `dir`, keyed by `/`-separated path relative to `dir`. A missing `dir` is empty. */
async function readTree(dir: string, label: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  if (!(await exists(dir))) return files;
  const rootStats = await lstat(dir);
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) invalid(`${label} is not a directory.`);

  async function walk(current: string, prefix: string): Promise<void> {
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) => byName(a.name, b.name));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(current, entry.name);
      if (entry.isSymbolicLink()) invalid(`${label}/${relative} is a symbolic link: demo examples hold regular files only.`);
      if (entry.isDirectory()) {
        await walk(full, relative);
      } else {
        files[relative] = await readTextFile(full, `${label}/${relative}`);
      }
    }
  }

  await walk(dir, "");
  return files;
}

/** How error messages name the root of the demo examples (repository-relative). */
export const DEMO_EXAMPLES_LABEL = "demo/examples";

export interface ReadDemoExamplesOptions {
  /** How error messages name `root`, e.g. `evals/cases` (default `DEMO_EXAMPLES_LABEL`). */
  label?: string;
}

/**
 * Reads every example under `root` (one directory per example, named after its slug): `example.json`,
 * `answer-key.json`, `base/**` and `head/**`. Metadata and answer keys are schema-checked here; everything else is
 * checked by `buildDemoExample`. Throws `InputError` naming the offending file as `<label>/<slug>/...`. Phase 3 eval
 * cases (`evals/cases/<id>/`, same format) are read with this function too (`src/core/evals/cases.ts`).
 */
export async function readDemoExamples(
  root: string = DEFAULT_DEMO_EXAMPLES_ROOT,
  options: ReadDemoExamplesOptions = {},
): Promise<DemoExampleInput[]> {
  const rootLabel = options.label ?? DEMO_EXAMPLES_LABEL;
  const entries = (await readdir(root, { withFileTypes: true })).sort((a, b) => byName(a.name, b.name));
  const examples: DemoExampleInput[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) invalid(`${rootLabel}/${entry.name} is a symbolic link.`);
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const label = `${rootLabel}/${entry.name}`;

    const metaResult = DemoExampleMetaSchema.safeParse(await readJsonFile(join(dir, "example.json"), `${label}/example.json`));
    if (!metaResult.success) invalid(`${label}/example.json is invalid.`, formatIssues(metaResult.error.issues));
    const meta = metaResult.data;
    if (meta.slug !== entry.name) {
      invalid(`${label}/example.json: slug "${meta.slug}" must equal the directory name "${entry.name}".`);
    }

    const keyResult = AnswerKeySchema.safeParse(
      await readJsonFile(join(dir, "answer-key.json"), `${label}/answer-key.json`),
    );
    if (!keyResult.success) invalid(`${label}/answer-key.json is invalid.`, formatIssues(keyResult.error.issues));

    if (!(await exists(join(dir, "base")))) invalid(`${label} has no base/ directory.`);
    examples.push({
      meta,
      answerKey: keyResult.data,
      baseFiles: await readTree(join(dir, "base"), `${label}/base`),
      headFiles: await readTree(join(dir, "head"), `${label}/head`),
    });
  }
  return examples;
}

/**
 * Reads the bundled recordings (`<slug>.json`, id `demo-<slug>`) under `root`; a missing directory means none.
 * Throws `InputError` for a recording that fails `RunRecordingSchema` or whose id does not match its file name.
 */
export async function readDemoRecordings(root: string = DEFAULT_DEMO_RECORDINGS_ROOT): Promise<RunRecording[]> {
  if (!(await exists(root))) return [];
  const names = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.name.endsWith(".json"))
    .sort((a, b) => byName(a.name, b.name));
  const recordings: RunRecording[] = [];
  for (const entry of names) {
    const label = `demo/recordings/${entry.name}`;
    if (!entry.isFile()) invalid(`${label} is not a regular file.`);
    const value = await readJsonFile(join(root, entry.name), label);
    const recording = parseRecording(value);
    if (recording === null) {
      const result = RunRecordingSchema.safeParse(value);
      invalid(`${label} is not a valid run recording.`, result.success ? [] : formatIssues(result.error.issues));
    }
    const expected = demoRecordingId(entry.name.slice(0, -".json".length));
    if (recording.id !== expected) invalid(`${label}: id "${recording.id}" must be "${expected}".`);
    recordings.push(recording);
  }
  return recordings;
}

/** Writes each example's `pr.diff` under `examplesRoot` and the catalog JSON (deterministic output). */
export async function writeDemoArtifacts(
  catalog: DemoCatalog,
  examplesRoot: string = DEFAULT_DEMO_EXAMPLES_ROOT,
  catalogPath: string = DEFAULT_DEMO_CATALOG_PATH,
): Promise<void> {
  for (const example of catalog.examples) {
    await writeFile(resolve(examplesRoot, example.slug, DEMO_DIFF_FILE), example.diff, "utf8");
  }
  await writeFile(catalogPath, serializeDemoCatalog(catalog), "utf8");
}
