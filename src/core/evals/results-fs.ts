/**
 * Where eval results live on disk and the published index built from them (ARCHITECTURE.md "Evals (P3)", DECISIONS
 * P3-plan-07/08).
 *
 * - `writeEvalResults` redacts secrets, validates, and picks the directory from the data alone: simulated (Mock) runs
 *   and `--case` subsets go to the gitignored `evals/local/`, only real full-suite runs go to `evals/results/`. There is
 *   no override, so simulated or subset output can never land where it would be published.
 * - `readPublishedResults` reads `evals/results/*.json` and refuses any file that is not a real full-suite run named
 *   after its id.
 * - `buildPublishedIndex` keeps the latest result per config (newest complete run preferred), and
 *   `writePublishedIndex` writes `src/core/evals/published.generated.json`, which the `/evals` page imports through
 *   `published.ts`.
 *
 * Node-only: imported by scripts (`npm run eval`, `npm run eval:index`) and tests, never by app code or the barrel.
 */
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formatIssues, InputError } from "../errors";
import { redactSecrets, type SecretList } from "../runs/sanitize";
import {
  evalResultsId,
  MAX_EVAL_ISSUE_CHARS,
  MAX_EVAL_RESULTS_BYTES,
  parseEvalResults,
  PUBLISHED_EVAL_INDEX_VERSION,
  PublishedEvalIndexSchema,
  PublishedEvalResultsSchema,
  type EvalResults,
  type PublishedEvalIndex,
  type PublishedEvalResults,
  type SuiteSummary,
} from "./schema";

/** Repository root (this file lives in `src/core/evals/`). */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Real (non-simulated) full-suite runs: committed and published. */
export const DEFAULT_EVAL_RESULTS_DIR = join(REPO_ROOT, "evals", "results");
/** Simulated (Mock) runs and `--case` subsets: gitignored, never published. */
export const DEFAULT_EVAL_LOCAL_DIR = join(REPO_ROOT, "evals", "local");
/** The index the `/evals` page imports (`published.ts`). */
export const DEFAULT_PUBLISHED_INDEX_PATH = join(REPO_ROOT, "src", "core", "evals", "published.generated.json");

/** How messages name the default results directory (repository-relative). */
export const EVAL_RESULTS_LABEL = "evals/results";

/** Most same-day file names tried (`<id>.json`, `<id>-2.json`, ...) before giving up. */
const MAX_NAME_ATTEMPTS = 1000;

const NOT_PUBLISHABLE =
  "Only real full-suite runs belong in evals/results: simulated or subset results must never be in evals/results.";

function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/** Cuts `text` to `max` UTF-16 code units ending with "…", never splitting a surrogate pair (as `toEvalFinding`). */
function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/** Re-applies the finding `issue` cap in place: a `[REDACTED]` longer than the secret it replaced can exceed it. */
function clipFindingIssues(value: unknown): void {
  if (!isRecord(value) || !Array.isArray(value.cases)) return;
  for (const result of value.cases as unknown[]) {
    if (!isRecord(result) || !Array.isArray(result.findings)) continue;
    for (const finding of result.findings as unknown[]) {
      if (isRecord(finding) && typeof finding.issue === "string") {
        finding.issue = clipText(finding.issue, MAX_EVAL_ISSUE_CHARS);
      }
    }
  }
}

/** A results file: 2-space JSON plus a trailing newline. Throws `InputError` above `MAX_EVAL_RESULTS_BYTES`. */
function encodeResults(results: EvalResults): string {
  const text = `${JSON.stringify(results, null, 2)}\n`;
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_EVAL_RESULTS_BYTES) {
    throw new InputError(`Eval results are too large to write: ${bytes} bytes (the limit is ${MAX_EVAL_RESULTS_BYTES}).`);
  }
  return text;
}

export interface WriteEvalResultsOptions {
  /** Where real full-suite runs go (default `DEFAULT_EVAL_RESULTS_DIR`). */
  resultsDir?: string;
  /** Where simulated runs and subsets go (default `DEFAULT_EVAL_LOCAL_DIR`). */
  localDir?: string;
  /** Exact secret values to redact (`secretValues(config)`); key-shaped strings are redacted either way. */
  secrets?: SecretList;
}

/**
 * Writes one run and returns the file's path. Steps: redact every string (`redactSecrets`, then re-cut finding issues
 * to the schema limit), validate (`parseEvalResults`, throws `InputError`), choose the directory from the data alone
 * (`simulated || subset` -> `localDir`, else `resultsDir`; only that directory is created; a `localDir` that is the
 * results directory is refused), name the file `<id>.json`
 * (taken -> `<id>-2.json`, `-3`, ... with `id` updated to match), write 2-space JSON plus a newline (at most
 * `MAX_EVAL_RESULTS_BYTES`). Files are created exclusively, so an existing file is never overwritten.
 */
export async function writeEvalResults(results: EvalResults, options: WriteEvalResultsOptions = {}): Promise<string> {
  const redacted: unknown = redactSecrets(results, options.secrets ?? []);
  clipFindingIssues(redacted);
  const parsed = parseEvalResults(redacted);
  encodeResults(parsed); // size check before any directory is created

  const resultsDir = resolve(options.resultsDir ?? DEFAULT_EVAL_RESULTS_DIR);
  const localDir = resolve(options.localDir ?? DEFAULT_EVAL_LOCAL_DIR);
  if (localDir === resultsDir || localDir === resolve(DEFAULT_EVAL_RESULTS_DIR)) {
    throw new InputError(`localDir must not be the results directory. ${NOT_PUBLISHABLE}`);
  }
  const dir = parsed.simulated || parsed.subset ? localDir : resultsDir;
  await mkdir(dir, { recursive: true });

  const base = evalResultsId(parsed.createdAt, parsed.config.id);
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    const id = attempt === 1 ? parsed.id : `${base}-${attempt}`;
    // A renamed copy is validated again (the id length is capped), so every written file parses.
    const candidate = id === parsed.id ? parsed : parseEvalResults({ ...parsed, id });
    const path = join(dir, `${id}.json`);
    try {
      await writeFile(path, encodeResults(candidate), { encoding: "utf8", flag: "wx" });
      return path;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
  }
  throw new InputError(`Could not find a free file name for ${base} in ${dir}.`);
}

/** How messages name `dir`: the repository-relative label for the default directory, else the path itself. */
function dirLabel(dir: string): string {
  return dir === DEFAULT_EVAL_RESULTS_DIR ? EVAL_RESULTS_LABEL : dir;
}

async function readPublishedFile(path: string, label: string, stem: string): Promise<PublishedEvalResults> {
  const stats = await lstat(path);
  if (!stats.isFile()) throw new InputError(`${label} is not a regular file. ${NOT_PUBLISHABLE}`);
  if (stats.size > MAX_EVAL_RESULTS_BYTES) {
    throw new InputError(`${label} is larger than ${MAX_EVAL_RESULTS_BYTES} bytes.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new InputError(`${label} is not valid JSON.`, { cause: error });
  }
  const parsed = PublishedEvalResultsSchema.safeParse(value);
  if (!parsed.success) {
    const issues = formatIssues(parsed.error.issues);
    throw new InputError(`${label} is not a publishable eval result (${issues[0] ?? "unknown problem"}). ${NOT_PUBLISHABLE}`, {
      issues,
    });
  }
  if (parsed.data.id !== stem) {
    throw new InputError(`${label}: the file name must match the result id ("${parsed.data.id}.json").`);
  }
  return parsed.data;
}

/**
 * Reads every `*.json` in `dir` (default `DEFAULT_EVAL_RESULTS_DIR`), sorted by file stem; a missing directory means
 * none. Each must be a regular file that parses as `PublishedEvalResults` (real, full suite) and is named `<id>.json`,
 * else `InputError` naming the file. Other files are ignored.
 */
export async function readPublishedResults(dir: string = DEFAULT_EVAL_RESULTS_DIR): Promise<PublishedEvalResults[]> {
  const label = dirLabel(dir);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    if (errorCode(error) === "ENOTDIR") throw new InputError(`${label} is not a directory.`);
    throw error;
  }
  // Sorted by stem, so `<id>.json` comes before `<id>-2.json`.
  const stems = names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort(byCodeUnits);
  const results: PublishedEvalResults[] = [];
  for (const stem of stems) {
    results.push(await readPublishedFile(join(dir, `${stem}.json`), `${label}/${stem}.json`, stem));
  }
  return results;
}

/** Newest first: later `createdAt`, then the larger id (deterministic for equal timestamps). */
function newestFirst(a: PublishedEvalResults, b: PublishedEvalResults): number {
  const byTime = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  return byTime !== 0 ? byTime : byCodeUnits(b.id, a.id);
}

/**
 * The published index for `suite`: per config id the newest complete result, else (only partial runs) the newest
 * one; listed newest first. Validated with `PublishedEvalIndexSchema` (throws `InputError`).
 */
export function buildPublishedIndex(
  suite: SuiteSummary,
  results: readonly PublishedEvalResults[],
): PublishedEvalIndex {
  const latest = new Map<string, PublishedEvalResults>();
  for (const result of [...results].sort(newestFirst)) {
    const current = latest.get(result.config.id);
    if (current === undefined || (!current.complete && result.complete)) latest.set(result.config.id, result);
  }
  return parsePublishedIndex({
    v: PUBLISHED_EVAL_INDEX_VERSION,
    suite,
    results: [...latest.values()].sort(newestFirst),
  });
}

function parsePublishedIndex(value: unknown): PublishedEvalIndex {
  const parsed = PublishedEvalIndexSchema.safeParse(value);
  if (!parsed.success) {
    const issues = formatIssues(parsed.error.issues);
    throw new InputError(`Invalid published eval index: ${issues[0] ?? "unknown problem"}`, { issues });
  }
  return parsed.data;
}

/** The index as committed in `published.generated.json`: 2-space JSON plus a trailing newline (deterministic). */
export function serializePublishedIndex(index: PublishedEvalIndex): string {
  return `${JSON.stringify(index, null, 2)}\n`;
}

/** Validates `index` (throws `InputError`) and writes it to `path` (default `DEFAULT_PUBLISHED_INDEX_PATH`). */
export async function writePublishedIndex(
  index: PublishedEvalIndex,
  path: string = DEFAULT_PUBLISHED_INDEX_PATH,
): Promise<void> {
  await writeFile(path, serializePublishedIndex(parsePublishedIndex(index)), "utf8");
}
