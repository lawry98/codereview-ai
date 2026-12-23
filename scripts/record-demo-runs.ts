/**
 * Records the bundled demo runs (`npm run record [-- --slug <slug>]... [--mode <mode>] [--live] [--max-tokens <n>]`).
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
 *   kept as it is (no diff churn).
 * - `--live`: the configured provider (`createProvider()`: `AI_PROVIDER`, else `ANTHROPIC_API_KEY`, else
 *   `OPENAI_API_KEY`). Exits 1 if that is the Mock. Spends real tokens, so a spend guard applies: `--max-tokens`
 *   (default 600,000) input + output + cache tokens across all runs. Each run's agent token limit
 *   (`maxTotalTokens`) is capped at what is left (the agent checks it after each model turn, so the last turn may
 *   overshoot by one response), and once the cap is reached the remaining examples are skipped (exit 1).
 *
 * Recording reads only what the model sees (the example's head tree, changed files and PR title/description, through
 * the demo source); answer keys are never given to a provider or read by the recording code. They are read only by the
 * catalog builder when it regenerates the catalog. Every recording is sanitized (`sanitizeRecording` with
 * `secretValues(config)` plus key-shaped patterns) and must fit `MAX_RECORDING_BYTES`.
 *
 * Node's built-in fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 is set (Node >= 22.21): behind a proxy, run
 * `NODE_USE_ENV_PROXY=1 npm run record -- --live`.
 */
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { DEFAULT_AGENT_LIMITS } from "../src/core/agent/types";
import { getConfig } from "../src/core/config";
import { buildDemoCatalog, buildDemoExample } from "../src/core/demo/build";
import { getDemoCatalog, isDemoSlug, listDemoExamples } from "../src/core/demo/catalog";
import {
  DEFAULT_DEMO_RECORDINGS_ROOT,
  MAX_DEMO_FILE_BYTES,
  readDemoExamples,
  readDemoRecordings,
  writeDemoArtifacts,
} from "../src/core/demo/fs";
import { demoRecordingId } from "../src/core/demo/schema";
import { REVIEW_MODES, type ReviewMode, type RunEvent } from "../src/core/events";
import { createProvider } from "../src/core/llm";
import type { TokenUsage } from "../src/core/llm/types";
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

const USAGE = `Usage: npm run record [-- --slug <slug>]... [--mode <mode>] [--live] [--max-tokens <n>]

  --slug <slug>     Record only this example (repeatable). Default: every example.
  --mode <mode>     ${REVIEW_MODES.join(" or ")} (default ${DEFAULT_RECORD_MODE}). Never uses a sandbox.
  --live            Use the configured AI provider (needs ANTHROPIC_API_KEY or OPENAI_API_KEY). Spends real tokens.
  --max-tokens <n>  Spend guard for --live: total tokens across all runs (default ${DEFAULT_LIVE_MAX_TOKENS}).
  --help            Show this help.`;

class UsageError extends Error {}

interface Options {
  slugs: string[];
  mode: ReviewMode;
  live: boolean;
  maxTokens: number;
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
  return { slugs, mode, live: values.live, maxTokens };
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
 * The bundled catalog this process reviews from must match demo/examples on disk; otherwise the recordings would
 * describe an older version of an example than the catalog regenerated at the end.
 */
async function assertCatalogFresh(): Promise<void> {
  const examples = (await readDemoExamples()).map((input) => buildDemoExample(input));
  if (JSON.stringify(examples) !== JSON.stringify(getDemoCatalog().examples)) {
    throw new UsageError("The demo catalog is stale: run npm run demo:catalog first, then npm run record.");
  }
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2));
  if (options === null) {
    console.log(USAGE);
    return 0;
  }

  const config = getConfig();
  const provider = options.live ? createProvider({ config }) : createProvider({ provider: "mock", config });
  if (options.live && provider.simulated) {
    throw new UsageError("--live needs ANTHROPIC_API_KEY or OPENAI_API_KEY");
  }
  await assertCatalogFresh();

  const slugs = options.slugs.length > 0 ? options.slugs : listDemoExamples().map((example) => example.slug);
  const guarded = !provider.simulated;
  console.log(
    guarded
      ? `Recording ${slugs.length} example(s) LIVE (${options.mode}, no sandbox) with ` +
          `${provider.id}/${provider.model}: real tokens are spent ` +
          `(spend guard: ${options.maxTokens} tokens in total, --max-tokens).`
      : `Recording ${slugs.length} example(s) (${options.mode}, no sandbox) with the Mock provider ` +
          `(simulated, no key, no cost).`,
  );

  await mkdir(DEFAULT_DEMO_RECORDINGS_ROOT, { recursive: true });
  let spent = 0;
  let failed = 0;
  const skipped: string[] = [];

  for (const slug of slugs) {
    const remaining = options.maxTokens - spent;
    if (guarded && remaining <= 0) {
      skipped.push(slug);
      continue;
    }
    const limits = guarded ? { maxTotalTokens: Math.min(DEFAULT_AGENT_LIMITS.maxTotalTokens, remaining) } : null;

    try {
      const recording = await recordRun(
        { demo: slug },
        { provider, id: demoRecordingId(slug), config, limits, mode: options.mode },
      );
      const done = doneEvent(recording);
      const tokens = totalTokens(done.usage);
      if (guarded) spent += tokens;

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

      const path = join(DEFAULT_DEMO_RECORDINGS_ROOT, `${slug}.json`);
      const existing = await readExisting(path);
      const unchanged = existing !== null && isSameRecordedRun(existing, recording);
      if (!unchanged) await writeFile(path, json, "utf8");

      const estimate = provider.simulated ? ", Mock estimate" : "";
      console.log(
        `  ${slug}: ${done.steps ?? "?"} step(s), ${done.findingCount} finding(s), ${tokens} tokens ` +
          `(in ${done.usage.inputTokens} / out ${done.usage.outputTokens}${estimate}), ` +
          `stop: ${done.stopReason ?? "?"}, mode: ${recordedMode}, simulated: ${recording.simulated} ` +
          `-> demo/recordings/${slug}.json ` +
          `(${unchanged ? "unchanged" : "written"})`,
      );
    } catch (error) {
      failed += 1;
      console.error(`  ${slug}: FAILED, nothing recorded: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (guarded) console.log(`Live tokens spent: ${spent} of ${options.maxTokens}.`);
  if (skipped.length > 0) {
    console.error(`Spend guard reached: skipped ${skipped.join(", ")} (raise --max-tokens to record them).`);
  }

  const examples = (await readDemoExamples()).map((input) => buildDemoExample(input));
  const catalog = buildDemoCatalog(examples, await readDemoRecordings());
  await writeDemoArtifacts(catalog);
  const simulated = catalog.recordings.filter((recording) => recording.simulated).length;
  console.log(
    `Wrote ${catalog.examples.length} example(s) and ${catalog.recordings.length} recording(s) ` +
      `(${simulated} simulated) to src/core/demo/catalog.generated.json`,
  );
  return failed > 0 || skipped.length > 0 ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof UsageError) console.error(`\n${USAGE}`);
    process.exitCode = 1;
  },
);
