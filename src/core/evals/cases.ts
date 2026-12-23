/**
 * The eval suite on disk: every bundled demo example (`demo/examples/<slug>/`, reused in place) plus every eval case
 * (`evals/cases/<id>/`, same format, no generated `pr.diff`), read with `readDemoExamples` and built with the one
 * builder, `buildDemoExample`. Each case is reviewed through `createExampleSource` (src/core/demo/source.ts), exactly
 * like the demo, so the model sees demo examples and eval cases the same way.
 *
 * Node-only: imported by scripts and tests, never by app code or the barrel (eval cases are never bundled; the
 * `/evals` page reads the generated published index instead).
 */
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildDemoExample, type DemoExampleInput } from "../demo/build";
import { DEFAULT_DEMO_EXAMPLES_ROOT, DEMO_EXAMPLES_LABEL, readDemoExamples } from "../demo/fs";
import type { DemoExample } from "../demo/schema";
import { InputError } from "../errors";
import { FINDING_CATEGORIES, LANGUAGE_IDS, type FindingCategory, type LanguageId } from "../review/schema";
import type { EvalCaseOrigin, SuiteSummary } from "./schema";

/** Repository root (this file lives in `src/core/evals/`). */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Where the eval cases live: `<repo>/evals/cases`, one directory per case, named after its id. */
export const DEFAULT_EVAL_CASES_ROOT = join(REPO_ROOT, "evals", "cases");

/** How error messages name the eval cases root (repository-relative). */
export const EVAL_CASES_LABEL = "evals/cases";

/** One case of the suite: its id (= slug = directory name), where it lives and the built example. */
export interface EvalCase {
  id: string;
  origin: EvalCaseOrigin;
  example: DemoExample;
}

export interface LoadEvalCasesOptions {
  /** Demo examples root (default `DEFAULT_DEMO_EXAMPLES_ROOT`). */
  demoRoot?: string;
  /** Eval cases root (default `DEFAULT_EVAL_CASES_ROOT`); a missing directory means no eval cases. */
  casesRoot?: string;
}

function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether `root` exists as a directory; a missing path is `false`, anything else that is not a directory throws. */
async function isCasesDirectory(root: string): Promise<boolean> {
  let stats;
  try {
    stats = await lstat(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return false;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new InputError(`${EVAL_CASES_LABEL} is not a directory.`);
  }
  return true;
}

/** Builds one case; a builder error is rethrown naming `<rootLabel>/<id>` (the builder names only the slug). */
function buildCase(input: DemoExampleInput, origin: EvalCaseOrigin, rootLabel: string): EvalCase {
  const id = input.meta.slug;
  try {
    return { id, origin, example: buildDemoExample(input) };
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    throw new InputError(`${rootLabel}/${id}: ${error.message}`, { issues: error.issues, cause: error });
  }
}

/**
 * Loads the whole suite: the demo examples (origin `demo`) and the eval cases (origin `eval`; a missing cases root
 * means none), each built with `buildDemoExample`, sorted by id. Throws `InputError` naming the offending path for an
 * invalid case, and naming both paths for an id present in both roots.
 */
export async function loadEvalCases(options: LoadEvalCasesOptions = {}): Promise<EvalCase[]> {
  const demoRoot = options.demoRoot ?? DEFAULT_DEMO_EXAMPLES_ROOT;
  const casesRoot = options.casesRoot ?? DEFAULT_EVAL_CASES_ROOT;

  const demoInputs = await readDemoExamples(demoRoot, { label: DEMO_EXAMPLES_LABEL });
  const evalInputs = (await isCasesDirectory(casesRoot))
    ? await readDemoExamples(casesRoot, { label: EVAL_CASES_LABEL })
    : [];

  const demoIds = new Set(demoInputs.map((input) => input.meta.slug));
  const duplicates = evalInputs.map((input) => input.meta.slug).filter((id) => demoIds.has(id));
  if (duplicates.length > 0) {
    const issues = duplicates.map(
      (id) => `Case id "${id}" is in both ${DEMO_EXAMPLES_LABEL}/${id} and ${EVAL_CASES_LABEL}/${id}.`,
    );
    throw new InputError(`Eval case ids must be unique across demo examples and eval cases. ${issues.join(" ")}`, {
      issues,
    });
  }

  const cases = [
    ...demoInputs.map((input) => buildCase(input, "demo", DEMO_EXAMPLES_LABEL)),
    ...evalInputs.map((input) => buildCase(input, "eval", EVAL_CASES_LABEL)),
  ];
  return cases.sort((a, b) => byCodeUnits(a.id, b.id));
}

/** JSON with object keys sorted by UTF-16 code units at every level (independent of insertion order). */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item: unknown) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort(byCodeUnits)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 hex of the canonical JSON of `[{ id, pr, files, diff, answerKey }]`, sorted by id. */
function suiteDigest(cases: readonly EvalCase[]): string {
  const items = [...cases]
    .sort((a, b) => byCodeUnits(a.id, b.id))
    .map(({ id, example }) => ({
      id,
      pr: example.pr,
      files: example.files,
      diff: example.diff,
      answerKey: example.answerKey,
    }));
  return createHash("sha256").update(canonicalJson(items), "utf8").digest("hex");
}

/**
 * Summarises a loaded suite as a `SuiteSummary` (`SuiteSummarySchema`, src/core/evals/schema.ts): case counts, cases
 * per language (a case counts once for each language it lists), planted bugs per category and the digest. Both maps
 * list every known language / category (zero when absent), in `LANGUAGE_IDS` / `FINDING_CATEGORIES` order. Pure: the
 * same cases always give the same summary.
 */
export function summarizeSuite(cases: readonly EvalCase[]): SuiteSummary {
  const byLanguage = Object.fromEntries(LANGUAGE_IDS.map((language) => [language, 0])) as Record<LanguageId, number>;
  const byCategory = Object.fromEntries(FINDING_CATEGORIES.map((category) => [category, 0])) as Record<
    FindingCategory,
    number
  >;
  let demoCount = 0;
  let cleanCount = 0;
  let bugCount = 0;
  for (const { origin, example } of cases) {
    if (origin === "demo") demoCount += 1;
    if (example.answerKey.bugs.length === 0) cleanCount += 1;
    bugCount += example.answerKey.bugs.length;
    for (const language of example.languages) byLanguage[language] += 1;
    for (const bug of example.answerKey.bugs) byCategory[bug.category] += 1;
  }
  return {
    caseCount: cases.length,
    demoCount,
    evalCount: cases.length - demoCount,
    cleanCount,
    bugCount,
    byLanguage,
    byCategory,
    digest: suiteDigest(cases),
  };
}
