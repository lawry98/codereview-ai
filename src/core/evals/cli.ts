/**
 * `npm run eval`: runs the eval suite through the unchanged review agent, scores it and writes an `EvalResults` file.
 * Node-only (reads cases and writes results on disk): scripts and tests only, never the barrel or app code.
 *
 * - Default: the Mock provider. No key, no network, no cost. The output is labelled SIMULATED on the header and the
 *   footer and goes to `evals/local/` (gitignored): it is never published and never a measurement of a model.
 * - `--live`: the configured provider (`createProvider({ config: getConfig(env) })`). Refused before any model call
 *   when that is the Mock (no key) or when the model has no row in `src/core/llm/pricing.ts`. Spend is capped by
 *   `EVAL_BUDGET_USD` (default 10; an invalid value exits 1). A live run of the full suite goes to `evals/results/`
 *   and rebuilds the published index; a `--case` subset goes to `evals/local/`.
 * - The results directory is chosen from the data by `writeEvalResults` (simulated or subset -> local), so no option
 *   here can put Mock output where it would be published.
 * - `--mode single-agent|multi-agent` (default single-agent) picks the reviewer under test; multi-agent runs the
 *   specialists in parallel, then the verifier, with no sandbox. The mode is in the config id, so in the file name and
 *   in the published index. An invalid mode exits 1 before anything runs, without echoing the value. Every guard
 *   above (budget, price, `--live`, fail closed) applies unchanged in both modes.
 *
 * Exit codes: 0 complete, 1 usage or configuration error (nothing run, or results not written), 2 stopped early
 * (budget or abort) with partial results written.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { SPECIALISTS } from "../agent/specialists";
import { getConfig, secretValues, type Env } from "../config";
import { ConfigError, CoreError } from "../errors";
import { createProvider as createConfiguredProvider, type CreateProviderOptions } from "../llm";
import { getModelPrice, type ModelPrice } from "../llm/pricing";
import type { LLMProvider } from "../llm/types";
import { EVAL_BUDGET_ENV_VAR, parseEvalBudgetUsd } from "./budget";
import { loadEvalCases, summarizeSuite, type EvalCase } from "./cases";
import {
  buildPublishedIndex,
  readPublishedResults,
  writeEvalResults,
  writePublishedIndex,
  type WriteEvalResultsOptions,
} from "./results-fs";
import { runEvalSuite } from "./run";
import { EVAL_COMMIT_PATTERN, EVAL_MODES, type EvalCaseResult, type EvalMode, type EvalResults } from "./schema";

/** Exit codes of `npm run eval`. */
export const EVAL_EXIT_CODES = Object.freeze({ complete: 0, usage: 1, stopped: 2 });

/** Printed on the header and the footer of every Mock run. */
export const SIMULATED_NOTICE =
  "SIMULATED: Mock provider, not a measurement of any AI model; written to evals/local/ and never published.";

/** Printed when `--live` resolves to the Mock provider. */
export const LIVE_NEEDS_KEY_MESSAGE = "--live needs ANTHROPIC_API_KEY or OPENAI_API_KEY";

/** The default `--mode` (DECISIONS P4-plan-01: evals default to single-agent). */
export const DEFAULT_EVAL_MODE: EvalMode = "single-agent";

/** Printed for an invalid or repeated `--mode`; never echoes the value given. */
export const INVALID_MODE_MESSAGE = `--mode must be given at most once, as one of: ${EVAL_MODES.join(", ")}.`;

/** One line describing how `mode` reviews a case (header and usage). */
export function describeEvalMode(mode: EvalMode): string {
  return mode === "multi-agent"
    ? `${SPECIALISTS.length} specialists in parallel: ${SPECIALISTS.map((specialist) => specialist.label).join(", ")}; ` +
        "merge; then a verifier per finding; sandbox off"
    : "one agent loop";
}

export const EVAL_USAGE = `Usage: npm run eval [-- [--live] [--mode <mode>] [--case <id>]...]

Runs the eval suite (demo/examples + evals/cases) through the review agent and scores its findings.

  --live         Use the configured AI provider (ANTHROPIC_API_KEY or OPENAI_API_KEY; AI_PROVIDER,
                 ANTHROPIC_MODEL and OPENAI_MODEL apply). Spends real tokens, capped by ${EVAL_BUDGET_ENV_VAR}.
  --mode <mode>  single-agent (default; one agent loop) or multi-agent (${SPECIALISTS.length} specialists in parallel, merge,
                 then a verifier per finding; sandbox off). The mode is part of the results file name and of the
                 published config id.
  --case <id>    Run only this case (repeatable). A subset is written to evals/local/ and never published.
  --help         Show this help.

Without --live the Mock provider runs: simulated output, no key, no cost, written to evals/local/ only.
A live run of the full suite is written to evals/results/ and rebuilds src/core/evals/published.generated.json.
${EVAL_BUDGET_ENV_VAR} caps the spend in US dollars (default 10); an invalid value exits 1.
Exit codes: 0 complete, 1 usage or configuration error, 2 stopped early (budget or Ctrl-C; partial results written).`;

/** Anything with a `write(text)` method (`process.stdout`, or a test collector). */
export interface EvalCommandOutput {
  write(text: string): unknown;
}

/** Where the command reads cases and writes results; every entry defaults to the repository's path. */
export interface EvalCommandPaths {
  demoRoot?: string;
  casesRoot?: string;
  resultsDir?: string;
  localDir?: string;
  indexPath?: string;
}

export interface RunEvalCommandOptions {
  /** Arguments after the script name (`process.argv.slice(2)`). */
  argv: readonly string[];
  /** Environment (`process.env`): provider keys and models, `EVAL_BUDGET_USD`. */
  env: Env;
  stdout: EvalCommandOutput;
  stderr: EvalCommandOutput;
  paths?: EvalCommandPaths;
  /** Provider factory (default: `createProvider` from `src/core/llm`). */
  createProvider?: (options: CreateProviderOptions) => LLMProvider;
  /** The commit the run is made at (default: `git rev-parse HEAD`, null on failure); anything not a commit id -> null. */
  gitCommit?: () => Promise<string | null> | string | null;
  /** Cancellation (SIGINT in the script): the rest of the suite is skipped and partial results are written. */
  signal?: AbortSignal;
}

class UsageError extends Error {}

interface ParsedArgs {
  live: boolean;
  mode: EvalMode;
  caseIds: string[];
  help: boolean;
}

function isEvalMode(value: string): value is EvalMode {
  return (EVAL_MODES as readonly string[]).includes(value);
}

function parseCommandArgs(argv: readonly string[]): ParsedArgs {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        live: { type: "boolean", default: false },
        mode: { type: "string", multiple: true },
        case: { type: "string", multiple: true },
        help: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  // Fixed text: the value given is never echoed. A repeated --mode is refused rather than resolved silently.
  const modes = values.mode ?? [DEFAULT_EVAL_MODE];
  const mode = modes[0];
  if (modes.length !== 1 || mode === undefined || !isEvalMode(mode)) throw new UsageError(INVALID_MODE_MESSAGE);
  return { live: values.live, mode, caseIds: [...new Set(values.case ?? [])], help: values.help };
}

/** Repository root (this file lives in `src/core/evals/`). */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** `git rev-parse HEAD` in the repository, or null when git is missing, fails or prints something else. */
export function readGitCommit(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, timeout: 5000 }, (error, stdout) => {
      resolve(error ? null : normalizeCommit(String(stdout)));
    });
  });
}

/** A commit id as results accept it (7-64 lowercase hex), or null. */
function normalizeCommit(value: string | null | undefined): string | null {
  const text = value?.trim().toLowerCase() ?? "";
  return EVAL_COMMIT_PATTERN.test(text) ? text : null;
}

async function resolveCommit(gitCommit: RunEvalCommandOptions["gitCommit"]): Promise<string | null> {
  try {
    return normalizeCommit(await (gitCommit ?? readGitCommit)());
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------------------------

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function rate(value: number | null): string {
  return value === null ? "n/a" : value.toFixed(3);
}

function usd(value: number, digits = 4): string {
  return `$${value.toFixed(digits)}`;
}

function ms(value: number | null): string {
  if (value === null) return "-";
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}

function priceLine(price: ModelPrice): string {
  return (
    `${price.provider}/${price.model}: $${price.inputPerMTok} in, $${price.outputPerMTok} out, ` +
    `$${price.cacheReadPerMTok} cache read, $${price.cacheWritePerMTok} cache write per million tokens ` +
    `(as of ${price.asOf}; ${price.source})`
  );
}

/** `<id>: done|error|skipped  tp/fp/fn  findings  $cost  latency`. */
export function formatCaseLine(result: EvalCaseResult): string {
  const cost = usd(result.costUsd);
  if (result.status === "skipped") {
    return `  ${result.id}: skipped (${result.skipReason ?? "unknown"})  -/-/-  - findings  ${cost}  -`;
  }
  const status = result.status === "error" ? `error (${result.errorCode ?? "unknown"})` : "done";
  const findings = plural(result.findings.length, "finding");
  return `  ${result.id}: ${status}  ${result.tp}/${result.fp}/${result.fn}  ${findings}  ${cost}  ${ms(result.latencyMs)}`;
}

function headerLines(
  provider: LLMProvider,
  mode: EvalMode,
  price: ModelPrice,
  budgetUsd: number,
  selected: readonly EvalCase[],
  suiteSize: number,
  subset: boolean,
): string[] {
  const clean = selected.filter((evalCase) => evalCase.example.answerKey.bugs.length === 0).length;
  const scope = subset
    ? `${selected.length} of ${suiteSize} cases (${clean} clean), subset (--case): never published`
    : `${plural(selected.length, "case")} (${clean} clean), full suite`;
  const lines = provider.simulated ? [SIMULATED_NOTICE] : [];
  lines.push(
    `Eval run ${provider.simulated ? "SIMULATED" : "LIVE"}: ${provider.id}/${provider.model}` +
      (provider.simulated ? "" : " (real tokens are spent)"),
    `  mode: ${mode} (${describeEvalMode(mode)})`,
    `  cases: ${scope}`,
    `  budget: ${usd(budgetUsd, 2)} (${EVAL_BUDGET_ENV_VAR})`,
    `  price: ${priceLine(price)}`,
    "",
    "  case: status  tp/fp/fn  findings  cost  latency",
  );
  return lines;
}

function summaryLines(results: EvalResults): string[] {
  const { totals } = results;
  const lines = [
    "",
    `Summary (${results.simulated ? "SIMULATED" : "LIVE"}, ${results.config.provider}/${results.config.model}, ` +
      `${results.config.mode})`,
    `  precision ${rate(totals.precision)}  recall ${rate(totals.recall)}  F1 ${rate(totals.f1)}  ` +
      `(tp ${totals.tp}, fp ${totals.fp}, fn ${totals.fn}, neutral ${totals.neutral})`,
    `  clean cases: ${totals.clean.cases} run, ${totals.clean.withFalsePositives} with false positives ` +
      `(${plural(totals.clean.falsePositives, "false positive")})`,
    `  cases: ${totals.casesRun} run, ${totals.casesSkipped} skipped, ${plural(totals.errors, "error")}`,
    `  cost per review: ${totals.costPerReviewUsd === null ? "n/a" : usd(totals.costPerReviewUsd)}  ` +
      `latency p50 ${ms(totals.latencyMs?.p50 ?? null)}, p95 ${ms(totals.latencyMs?.p95 ?? null)}`,
    `  total spend: ${usd(totals.costUsd, 6)} of ${usd(results.config.budgetUsd, 2)} budget`,
  ];
  const { verification } = totals;
  if (verification) {
    lines.push(
      `  verifier: ${plural(verification.reported, "finding")} reported, ${verification.merged} merged as ` +
        `duplicates, ${verification.dropped} dropped by the verifier; before the verifier: precision ` +
        `${rate(verification.precisionBefore)}  recall ${rate(verification.recallBefore)}  F1 ` +
        `${rate(verification.f1Before)}`,
    );
  }
  if (results.stoppedReason !== null) {
    lines.push(
      `  stopped early (${results.stoppedReason}): ${plural(totals.casesSkipped, "case")} skipped; ` +
        "the results are partial",
    );
  }
  return lines;
}

// ---------------------------------------------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------------------------------------------

/**
 * Runs `npm run eval` with the given arguments, environment and output streams and returns the exit code
 * (`EVAL_EXIT_CODES`). Configuration and usage problems are reported on `stderr` before any model call.
 */
export async function runEvalCommand(options: RunEvalCommandOptions): Promise<number> {
  const { env, stdout, stderr, paths = {}, signal } = options;
  const out = (line = "") => void stdout.write(`${line}\n`);
  const err = (line: string) => void stderr.write(`${line}\n`);
  const createProvider = options.createProvider ?? createConfiguredProvider;

  let args: ParsedArgs;
  try {
    args = parseCommandArgs(options.argv);
  } catch (error) {
    err((error as Error).message);
    err("Run npm run eval -- --help for usage.");
    return EVAL_EXIT_CODES.usage;
  }
  if (args.help) {
    out(EVAL_USAGE);
    return EVAL_EXIT_CODES.complete;
  }

  let provider: LLMProvider;
  let price: ModelPrice;
  let budgetUsd: number;
  let secrets: string[];
  let cases: EvalCase[];
  let selected: EvalCase[];
  try {
    budgetUsd = parseEvalBudgetUsd(env[EVAL_BUDGET_ENV_VAR]);
    const config = getConfig(env);
    secrets = secretValues(config);
    provider = args.live ? createProvider({ config }) : createProvider({ provider: "mock", config });
    if (args.live && provider.simulated) throw new ConfigError(LIVE_NEEDS_KEY_MESSAGE);
    // Fail closed: only --live may reach a provider that is not simulated (and so spends money).
    if (!args.live && !provider.simulated) {
      throw new ConfigError("Without --live the eval must run on the Mock provider.");
    }
    const row = getModelPrice(provider.id, provider.model);
    if (!row) throw new ConfigError(`no price for ${provider.id}/${provider.model} in src/core/llm/pricing.ts`);
    price = row;

    cases = await loadEvalCases({ demoRoot: paths.demoRoot, casesRoot: paths.casesRoot });
    const known = new Set(cases.map((evalCase) => evalCase.id));
    const unknown = args.caseIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new UsageError(
        `Unknown case id${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. ` +
          `Valid ids: ${cases.map((evalCase) => evalCase.id).join(", ")}`,
      );
    }
    const wanted = new Set(args.caseIds);
    selected = wanted.size === 0 ? cases : cases.filter((evalCase) => wanted.has(evalCase.id));
  } catch (error) {
    if (!(error instanceof CoreError || error instanceof UsageError)) throw error;
    err(error.message);
    return EVAL_EXIT_CODES.usage;
  }

  const subset = args.caseIds.length > 0;
  const suite = summarizeSuite(cases);
  for (const line of headerLines(provider, args.mode, price, budgetUsd, selected, suite.caseCount, subset)) out(line);

  let results: EvalResults;
  try {
    results = await runEvalSuite({
      cases: selected,
      suite,
      provider,
      price,
      budgetUsd,
      subset,
      mode: args.mode,
      signal,
      commit: await resolveCommit(options.gitCommit),
      onCase: (result) => out(formatCaseLine(result)),
    });
  } catch (error) {
    // Preflight refusals (before any model call); anything else is a bug and propagates.
    if (!(error instanceof CoreError)) throw error;
    err(error.message);
    if (provider.simulated) out(SIMULATED_NOTICE);
    return EVAL_EXIT_CODES.usage;
  }

  // The numbers reach stdout before anything is written, so a paid run's results survive a failed write.
  for (const line of summaryLines(results)) out(line);

  const writeOptions: WriteEvalResultsOptions = { resultsDir: paths.resultsDir, localDir: paths.localDir, secrets };
  let path: string;
  try {
    path = await writeEvalResults(results, writeOptions);
  } catch (error) {
    err(`The results were not written: ${error instanceof Error ? error.message : String(error)}`);
    if (results.simulated) out(SIMULATED_NOTICE);
    return EVAL_EXIT_CODES.usage;
  }
  out(`  results: ${path}${results.stoppedReason === null ? "" : " (partial)"}`);

  if (!results.simulated && !results.subset) {
    try {
      const index = buildPublishedIndex(suite, await readPublishedResults(paths.resultsDir));
      await writePublishedIndex(index, paths.indexPath);
      out(`  published index rebuilt: ${plural(index.results.length, "result")}`);
    } catch (error) {
      err(
        `The published index was not rebuilt: ${error instanceof Error ? error.message : String(error)} ` +
          "Fix it, then run npm run eval:index.",
      );
      return EVAL_EXIT_CODES.usage;
    }
  }

  if (results.simulated) out(SIMULATED_NOTICE);
  return results.stoppedReason === null ? EVAL_EXIT_CODES.complete : EVAL_EXIT_CODES.stopped;
}
