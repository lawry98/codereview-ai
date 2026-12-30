/**
 * Records the bundled demo runs (`npm run record [-- --slug <slug>]... [--mode <mode>] [--live] [--max-tokens <n>]
 * [--accept-small-guard] [--replace-real]`).
 *
 * For each demo example (all of them, or each `--slug`), runs the real review agent on the example through
 * `recordRun({ demo: slug }, { mode })`, writes `demo/recordings/<slug>.json` (id and run id `demo-<slug>`), then
 * regenerates `src/core/demo/catalog.generated.json` (and each `pr.diff`) with the same builder as
 * `npm run demo:catalog`.
 *
 * - `--mode multi-agent` (default, P4-plan-01): four specialists in parallel, merge, then the verifier. No sandbox is
 *   ever used, so every recording ends with `done.sandbox: "off"` and holds no proof (P4-plan-10). `--mode
 *   single-agent`: the one-loop review (the `/api/review` default).
 * - Default: the Mock provider. No key, no network, no cost; every recording is `simulated: true` and every surface
 *   labels it "Simulated". Mock runs are deterministic, so a file whose run is unchanged apart from timestamps is
 *   kept as it is (no diff churn). Nothing starts (exit 1) when one of the files was recorded with a real model, which
 *   somebody paid for, unless `--replace-real`.
 * - `--live`: the configured provider (`createProvider()`: `AI_PROVIDER`, else `ANTHROPIC_API_KEY`, else
 *   `OPENAI_API_KEY`). Exits 1 if that is the Mock. Spends real tokens, so a spend guard applies: `--max-tokens`
 *   (default 600,000) input + output + cache tokens across all runs, those of failed runs included. Each run's agent
 *   token limit (`maxTotalTokens`) is capped at what is left (the agent checks it after each model turn, so the last
 *   turn may overshoot by one response). Before the first call it prints the plan with an estimated cost, and stops
 *   there (exit 1) when the guard is smaller than what the runs are likely to need, unless `--accept-small-guard`.
 *
 * A recording is replaced only by a run that finished. When a run fails, when a limit or the guard cuts it off, or when
 * too little is left to start it, the file stays as it is (exit 1), and the end of the output says which ones that were
 * and how to record them again.
 *
 * Recording reads only what the model sees (the example's head tree, changed files and PR title/description, through
 * the demo source); answer keys are never given to a provider or read by the recording code. They are read only by the
 * catalog builder when it regenerates the catalog. Every recording is sanitized (`sanitizeRecording` with
 * `secretValues(config)` plus key-shaped patterns) and must fit `MAX_RECORDING_BYTES`.
 *
 * Node's built-in fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set (Node >= 22.21): behind a proxy, run
 * `NODE_USE_ENV_PROXY=1 npm run record -- --live`.
 */
import { realpathSync } from "node:fs";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { DEFAULT_AGENT_LIMITS } from "../src/core/agent/types";
import { NOT_VERIFIED_PREFIX } from "../src/core/agent/verifier";
import { getConfig, type CoreConfig } from "../src/core/config";
import { buildDemoCatalog, buildDemoExample } from "../src/core/demo/build";
import { getDemoCatalog, isDemoSlug, listDemoExamples } from "../src/core/demo/catalog";
import {
  DEFAULT_DEMO_CATALOG_PATH,
  DEFAULT_DEMO_EXAMPLES_ROOT,
  DEFAULT_DEMO_RECORDINGS_ROOT,
  MAX_DEMO_FILE_BYTES,
  readDemoExamples,
  readDemoRecordings,
  writeDemoArtifacts,
} from "../src/core/demo/fs";
import { demoRecordingId } from "../src/core/demo/schema";
import { REVIEW_MODES, type ReviewMode, type RunEvent } from "../src/core/events";
import { createProvider } from "../src/core/llm";
import { costUsd, getModelPrice } from "../src/core/llm/pricing";
import type { LLMProvider, ProviderId, TokenUsage } from "../src/core/llm/types";
import { isSameRecordedRun, recordRun } from "../src/core/runs/record";
import {
  MAX_RECORDING_BYTES,
  parseRecording,
  recordingByteLength,
  type RunRecording,
} from "../src/core/runs/recording";

/** Default spend guard for `--live`: total tokens across all runs of one invocation. */
const DEFAULT_LIVE_MAX_TOKENS = 600_000;

/** Mode of the bundled recordings (P4-plan-01: the replays are the zero-key showcase of the multi-agent review). */
const DEFAULT_RECORD_MODE: ReviewMode = "multi-agent";

/**
 * What one run is likely to use, for the plan and for the check of the guard. Not measured on a real model: the prompts
 * are the real ones of the six examples, and the rest is assumed (five turns per reviewer, two findings per specialist,
 * 800 tokens of thinking per turn, 1,300 with OpenAI). A run can well use twice as much.
 */
const LIKELY_USAGE: Record<ReviewMode, Record<Exclude<ProviderId, "mock">, TokenUsage>> = {
  "multi-agent": {
    anthropic: { inputTokens: 170_000, outputTokens: 25_000 },
    openai: { inputTokens: 195_000, outputTokens: 37_000 },
  },
  "single-agent": {
    anthropic: { inputTokens: 40_000, outputTokens: 7_000 },
    openai: { inputTokens: 45_000, outputTokens: 10_000 },
  },
};

const USAGE = `Usage: npm run record [-- --slug <slug>]... [--mode <mode>] [--live] [--max-tokens <n>]

  --slug <slug>         Record only this example (repeatable). Default: every example.
  --mode <mode>         ${REVIEW_MODES.join(" or ")} (default ${DEFAULT_RECORD_MODE}). Never uses a sandbox.
  --live                Use the configured AI provider (needs ANTHROPIC_API_KEY or OPENAI_API_KEY). Spends real tokens.
  --max-tokens <n>      Spend guard for --live: total tokens across all runs (default ${DEFAULT_LIVE_MAX_TOKENS}).
  --accept-small-guard  Start although the guard is smaller than what the runs are likely to need.
  --replace-real        Without --live: replace recordings of a real model with simulated ones.
  --help                Show this help.

Only a run that finished replaces a recording.`;

class UsageError extends Error {}

interface Options {
  slugs: string[];
  mode: ReviewMode;
  live: boolean;
  maxTokens: number;
  acceptSmallGuard: boolean;
  replaceReal: boolean;
}

/** What a test replaces: the provider, the places that are written, and where the text goes. */
export interface RecordDeps {
  provider?: LLMProvider;
  config?: CoreConfig;
  recordingsRoot?: string;
  examplesRoot?: string;
  catalogPath?: string;
  log?: (line: string) => void;
}

function parseOptions(argv: string[]): Options | null {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        slug: { type: "string", multiple: true },
        mode: { type: "string", default: DEFAULT_RECORD_MODE },
        live: { type: "boolean", default: false },
        "max-tokens": { type: "string" },
        "accept-small-guard": { type: "boolean", default: false },
        "replace-real": { type: "boolean", default: false },
        help: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  if (values.help) return null;

  let maxTokens = DEFAULT_LIVE_MAX_TOKENS;
  if (values["max-tokens"] !== undefined) {
    maxTokens = Number(values["max-tokens"]);
    if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
      throw new UsageError("--max-tokens must be a positive integer.");
    }
  }

  const mode = REVIEW_MODES.find((candidate) => candidate === values.mode);
  if (mode === undefined) throw new UsageError(`--mode must be ${REVIEW_MODES.join(" or ")}.`);

  const slugs = [...new Set(values.slug ?? [])];
  for (const slug of slugs) {
    if (!isDemoSlug(slug)) throw new UsageError(`Unknown demo example "${slug}" (see demo/examples/).`);
  }
  return {
    slugs,
    mode,
    live: values.live,
    maxTokens,
    acceptSmallGuard: values["accept-small-guard"],
    replaceReal: values["replace-real"],
  };
}

/** Input + output + cache tokens: what `AgentLimits.maxTotalTokens` counts. */
function totalTokens(usage: TokenUsage): number {
  return usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
}

function doneEvent(recording: RunRecording): Extract<RunEvent, { type: "done" }> {
  const last = recording.events[recording.events.length - 1];
  if (last?.type !== "done") throw new Error("The recording does not end with a done event.");
  return last;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** The recording already on disk at `path`, or null when there is none (or it is not a valid recording). */
async function readExisting(path: string): Promise<RunRecording | null> {
  if (!(await fileExists(path))) return null;
  try {
    return parseRecording(JSON.parse(await readFile(path, "utf8")) as unknown);
  } catch {
    return null;
  }
}

/**
 * The model that made the recording at `path`; null when it is simulated or there is none. It reads the plain JSON, so a
 * recording that is not valid any more (an older format) is protected as well.
 */
async function realModelOf(path: string): Promise<string | null> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as Partial<RunRecording> | null;
    return value?.simulated === false ? `${value.provider}/${value.model}` : null;
  } catch {
    return null;
  }
}

const count = (tokens: number): string => tokens.toLocaleString("en-US");

/** `provider`, with the tokens of every answer added to `spent`: a run that fails has no `done` event to read them from. */
function metered(provider: LLMProvider, spent: { tokens: number }): LLMProvider {
  return {
    id: provider.id,
    model: provider.model,
    simulated: provider.simulated,
    async chat(request, options) {
      const response = await provider.chat(request, options);
      spent.tokens += totalTokens(response.usage);
      return response;
    },
    stream: (request, options) => provider.stream(request, options),
  };
}

/** Reasons of the verifier (`agent/verifier.ts`) that mean it was stopped, and not that it looked and could not tell. */
const VERIFIER_STOPPED = /^(?:the run's (?:time limit|token budget|file-read budget) |the AI provider call failed)/;

/**
 * Why `recording` is not a finished run, or null when it is one. The stop reason speaks for the reviewers only, so a
 * verifier that ran out of time or tokens after them shows in its verdicts.
 */
export function unfinishedReason(recording: RunRecording): string | null {
  const { stopReason } = doneEvent(recording);
  if (stopReason !== undefined && stopReason !== "finished") return `cut off (stop: ${stopReason})`;
  const stopped = recording.events.filter(
    (event) =>
      event.type === "verdict" &&
      event.reason.startsWith(NOT_VERIFIED_PREFIX) &&
      VERIFIER_STOPPED.test(event.reason.slice(NOT_VERIFIED_PREFIX.length)),
  ).length;
  return stopped === 0 ? null : `cut off before ${stopped} finding(s) could be verified`;
}

/**
 * The bundled catalog this process reviews from must match demo/examples on disk; otherwise the recordings would
 * describe an older version of an example than the catalog regenerated at the end.
 */
async function assertCatalogFresh(): Promise<void> {
  const examples = (await readDemoExamples()).map((input) => buildDemoExample(input));
  if (JSON.stringify(examples) !== JSON.stringify(getDemoCatalog().examples)) {
    throw new UsageError("The demo catalog is stale: run npm run demo:catalog first, then npm run record.");
  }
}

/** The plan of a `--live` run, one line each. */
function planLines(slugs: readonly string[], options: Options, provider: LLMProvider, likely: TokenUsage): string[] {
  const price = getModelPrice(provider.id, provider.model);
  const cost =
    price === null
      ? `unknown: there is no price for ${provider.model} in src/core/llm/pricing.ts`
      : `about $${costUsd(likely, price).toFixed(2)} at list price of ${price.asOf}`;
  return [
    `Recording ${slugs.length} example(s) LIVE: real tokens are spent.`,
    `  Examples:       ${slugs.join(", ")}`,
    `  Model:          ${provider.id}/${provider.model}, ${options.mode}, no sandbox`,
    `  Token guard:    ${count(options.maxTokens)} (--max-tokens)`,
    `  Likely need:    ${count(totalTokens(likely))} tokens`,
    `  Estimated cost: ${cost}. An estimate: a run can use twice as much.`,
  ];
}

/** The options that record `slugs` again with a guard that cannot cut a run short: each has its own limit anyway. */
function liveFlags(slugs: readonly string[] | null, runs: number, mode: ReviewMode): string {
  return [
    "--live",
    ...(slugs ?? []).map((slug) => `--slug ${slug}`),
    ...(mode === DEFAULT_RECORD_MODE ? [] : [`--mode ${mode}`]),
    `--max-tokens ${runs * DEFAULT_AGENT_LIMITS.maxTotalTokens}`,
  ].join(" ");
}

/** The whole command: 0 when every example has a finished run, 1 otherwise. */
export async function recordDemoRuns(argv: string[], deps: RecordDeps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const recordingsRoot = deps.recordingsRoot ?? DEFAULT_DEMO_RECORDINGS_ROOT;
  const options = parseOptions(argv);
  if (options === null) {
    log(USAGE);
    return 0;
  }

  const config = deps.config ?? getConfig();
  const spent = { tokens: 0 };
  const provider = metered(
    options.live ? (deps.provider ?? createProvider({ config })) : createProvider({ provider: "mock", config }),
    spent,
  );
  if (options.live && provider.simulated) {
    throw new UsageError("--live needs ANTHROPIC_API_KEY or OPENAI_API_KEY");
  }
  await assertCatalogFresh();

  const slugs = options.slugs.length > 0 ? options.slugs : listDemoExamples().map((example) => example.slug);
  /** Null for the Mock provider: it costs nothing, so nothing is guarded. */
  const likelyPerRun = provider.id === "mock" ? null : LIKELY_USAGE[options.mode][provider.id];
  if (likelyPerRun === null) {
    const real: string[] = [];
    for (const slug of slugs) {
      const model = await realModelOf(join(recordingsRoot, `${slug}.json`));
      if (model !== null) real.push(`${slug} (${model})`);
    }
    if (real.length > 0 && !options.replaceReal) {
      log(
        `Not started: a real model made the recording of ${real.join(", ")}. Name other examples with --slug, ` +
          `use --live to record with a real model again, or add --replace-real to replace them with simulated ones.`,
      );
      return 1;
    }
    log(`Recording ${slugs.length} example(s) (${options.mode}, no sandbox) with the Mock provider (simulated, no key, no cost).`);
  } else {
    const likely: TokenUsage = {
      inputTokens: slugs.length * likelyPerRun.inputTokens,
      outputTokens: slugs.length * likelyPerRun.outputTokens,
    };
    for (const line of planLines(slugs, options, provider, likely)) log(line);
    if (options.maxTokens < totalTokens(likely) && !options.acceptSmallGuard) {
      log(
        `Not started, nothing spent: the guard would stop these runs before they finish. Use ` +
          `${liveFlags(options.slugs, slugs.length, options.mode)}, or add --accept-small-guard to start all the same.`,
      );
      return 1;
    }
  }

  await mkdir(recordingsRoot, { recursive: true });
  const kept: { slug: string; reason: string }[] = [];

  for (const slug of slugs) {
    const remaining = options.maxTokens - spent.tokens;
    if (likelyPerRun !== null) {
      // A run that cannot finish would be paid for and thrown away.
      const enough = options.acceptSmallGuard ? 1 : totalTokens(likelyPerRun);
      if (remaining < enough) {
        kept.push({ slug, reason: `not started, ${count(Math.max(0, remaining))} tokens left of the guard` });
        continue;
      }
    }
    const limits =
      likelyPerRun === null ? null : { maxTotalTokens: Math.min(DEFAULT_AGENT_LIMITS.maxTotalTokens, remaining) };

    try {
      const recording = await recordRun(
        { demo: slug },
        { provider, id: demoRecordingId(slug), config, limits, mode: options.mode },
      );
      const done = doneEvent(recording);

      if (recording.simulated !== provider.simulated) {
        throw new Error(`simulated is ${recording.simulated}, but the provider's is ${provider.simulated}.`);
      }
      const recordedMode = done.mode ?? "single-agent";
      if (recordedMode !== options.mode) throw new Error(`the run is ${recordedMode}, not ${options.mode}.`);
      if ((done.sandbox ?? "off") !== "off") throw new Error(`the run used a sandbox (${done.sandbox}).`);
      const bytes = recordingByteLength(recording);
      if (bytes > MAX_RECORDING_BYTES) {
        throw new Error(`the recording is ${bytes} bytes: at most ${MAX_RECORDING_BYTES} are allowed.`);
      }
      const json = `${JSON.stringify(recording, null, 2)}\n`;
      const fileBytes = Buffer.byteLength(json, "utf8");
      if (fileBytes > MAX_DEMO_FILE_BYTES) {
        throw new Error(
          `the recording file would be ${fileBytes} bytes: demo files are at most ${MAX_DEMO_FILE_BYTES}.`,
        );
      }

      const estimate = provider.simulated ? ", Mock estimate" : "";
      const facts =
        `${done.steps ?? "?"} step(s), ${done.findingCount} finding(s), ${totalTokens(done.usage)} tokens ` +
        `(in ${done.usage.inputTokens} / out ${done.usage.outputTokens}${estimate}), ` +
        `stop: ${done.stopReason ?? "?"}, mode: ${recordedMode}, simulated: ${recording.simulated}`;
      const unfinished = unfinishedReason(recording);
      if (unfinished !== null) {
        kept.push({ slug, reason: unfinished });
        log(`  ${slug}: ${facts} -> not written: ${unfinished}`);
        continue;
      }

      const path = join(recordingsRoot, `${slug}.json`);
      const existing = await readExisting(path);
      const unchanged = existing !== null && isSameRecordedRun(existing, recording);
      if (!unchanged) {
        // Whole or not at all, also when the process ends while it writes.
        await writeFile(`${path}.partial`, json, "utf8");
        await rename(`${path}.partial`, path);
      }
      log(`  ${slug}: ${facts} -> demo/recordings/${slug}.json (${unchanged ? "unchanged" : "written"})`);
    } catch (error) {
      const reason = `failed: ${error instanceof Error ? error.message : String(error)}`;
      kept.push({ slug, reason });
      log(`  ${slug}: not written, ${reason}`);
    }
  }

  const examplesRoot = deps.examplesRoot ?? DEFAULT_DEMO_EXAMPLES_ROOT;
  const catalogPath = deps.catalogPath ?? DEFAULT_DEMO_CATALOG_PATH;
  const examples = (await readDemoExamples(examplesRoot)).map((input) => buildDemoExample(input));
  const catalog = buildDemoCatalog(examples, await readDemoRecordings(recordingsRoot));
  await writeDemoArtifacts(catalog, examplesRoot, catalogPath);
  const simulated = catalog.recordings.filter((recording) => recording.simulated).length;
  log(
    `Wrote ${catalog.examples.length} example(s) and ${catalog.recordings.length} recording(s) ` +
      `(${simulated} simulated) to src/core/demo/catalog.generated.json`,
  );

  if (likelyPerRun !== null) log(`Live tokens spent: ${count(spent.tokens)} of ${count(options.maxTokens)}.`);
  if (kept.length === 0) return 0;
  log(`Left as they were, because only a finished run replaces a recording:`);
  for (const { slug, reason } of kept) log(`  ${slug}: ${reason}`);
  if (likelyPerRun !== null) {
    log(`To record them again: npm run record -- ${liveFlags(kept.map(({ slug }) => slug), kept.length, options.mode)}`);
  }
  return 1;
}

/** False when a test imports this file. */
function isStarted(): boolean {
  const script = process.argv[1];
  return script !== undefined && import.meta.url === pathToFileURL(realpathSync(script)).href;
}

if (isStarted()) {
  recordDemoRuns(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      if (error instanceof UsageError) console.error(`\n${USAGE}`);
      process.exitCode = 1;
    },
  );
}
