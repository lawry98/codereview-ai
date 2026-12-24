/**
 * `codereview <pr-url | repo-url | path> | --demo <slug>` (P5-plan-15): the terminal and CI surface of the one
 * engine. It parses the arguments, builds the provider from the environment, runs `reviewTarget` (GitHub URL or demo)
 * or `reviewSource` over a guarded local directory source, and prints `buildRunReport` of the run's events. No review
 * logic lives here, and nothing is written anywhere but the two output streams.
 *
 * - stdout carries only the report: `formatRunReportText`, or with `--json` exactly one `RunReport` JSON document.
 *   Progress, notices and errors go to stderr.
 * - Everything printed is redacted with `secretValues(config)` and the key-shaped patterns (CI logs are often public),
 *   and error messages are fixed strings: no key, rejected argument or absolute path is echoed.
 * - Exit codes: `EXIT_OK` 0, `EXIT_FAIL_ON` 1 (a kept finding met `--fail-on`, simulated runs included), `EXIT_USAGE`
 *   2 (usage, invalid input, configuration, missing or non-directory path: nothing was reviewed), `EXIT_RUN_ERROR` 3
 *   (the run ended in `error`), `EXIT_INTERRUPTED` 130 (the signal aborted the run).
 *
 * `runCli` never touches `process`: the bin entry (`index.ts`) passes the streams, environment, working directory and
 * the Ctrl-C signal, and tests inject string-collecting streams, a fixture fetch and a scripted provider.
 */
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import packageJson from "../../package.json";
import {
  buildRunReport,
  ConfigError,
  type CoreConfig,
  createProvider,
  createRedactingSink,
  failsThreshold,
  formatRunReportText,
  formatTargetLabel,
  getConfig,
  InputError,
  listDemoExamples,
  type LLMProvider,
  parseReviewTargetInput,
  type ProviderId,
  redactSecrets,
  redactText,
  resolveAgentLimits,
  resolveSandbox,
  reviewSource,
  reviewTarget,
  type ReviewMode,
  type RunEvent,
  type RunReport,
  type SandboxProvider,
  secretValues,
  SourceError,
  toErrorInfo,
} from "@/core";
import { createLocalSource } from "@/core/source/local";

import { type CliArgs, parseCliArgs, USAGE } from "./args";

export const EXIT_OK = 0;
export const EXIT_FAIL_ON = 1;
export const EXIT_USAGE = 2;
export const EXIT_RUN_ERROR = 3;
/** 128 + SIGINT, the shell convention for a command stopped with Ctrl-C. */
export const EXIT_INTERRUPTED = 130;

/** `codereview --version`: the package version. */
export const CLI_VERSION: string = packageJson.version;

export const MOCK_PROVIDER_NOTICE =
  "Using the Mock provider: results are simulated. Set ANTHROPIC_API_KEY or OPENAI_API_KEY for a real review.";

export const DIRECTORY_NOT_FOUND_MESSAGE =
  "The directory was not found. For a GitHub pull request or repository, give its full https://github.com/ URL.";
export const NOT_A_DIRECTORY_MESSAGE =
  "The path is not a directory. Give a directory (its whole tree is reviewed), a GitHub URL or --demo <slug>.";

/** A writable text stream: `process.stdout` / `process.stderr`, or a string collector in tests. */
export interface CliOutput {
  write(chunk: string): unknown;
}

export interface CliIO {
  stdout: CliOutput;
  stderr: CliOutput;
  /** Configuration source (`getConfig`); keys are read from here and never printed. */
  env: Readonly<Record<string, string | undefined>>;
  /** Directory a relative path target is resolved against. */
  cwd: string;
  /** Fetch for GitHub API requests (tests pass `createFixtureFetch`); defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Aborts the run (Ctrl-C in the bin): exit `EXIT_INTERRUPTED`, no report. */
  signal?: AbortSignal;
  /** Provider factory (tests inject scripted providers); defaults to core `createProvider`. */
  createProvider?: (options: { provider: ProviderId; config: CoreConfig }) => LLMProvider;
}

type Target =
  | { kind: "remote"; input: { url: string } | { demo: string }; label: string }
  | { kind: "local"; root: string };

type Prepared<T> = { ok: true; value: T } | { ok: false; message: string };

const URL_TARGET = /^https?:\/\//i;

// C0/C1 controls (ESC included, so no ANSI sequence), DEL and bidi overrides: same set as `formatRunReportText`.
const UNSAFE_TEXT = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** One line of safe display text for stderr (step labels can carry file and directory names). */
function oneLine(text: string): string {
  return text.replace(UNSAFE_TEXT, " ").replace(/\s+/g, " ").trim();
}

/** The message of an `InputError` with its issues (fixed strings; rejected input is never part of them). */
function inputErrorMessage(error: InputError): string {
  const details = error.issues.filter((issue) => !issue.endsWith(error.message));
  return [error.message, ...details.map((issue) => `  ${issue}`)].join("\n");
}

/** Validates a GitHub URL or demo slug with the engine's own parser, before any configuration or run. */
function prepareRemote(input: { url: string } | { demo: string }): Prepared<Target> {
  try {
    const target = parseReviewTargetInput(input);
    return { ok: true, value: { kind: "remote", input, label: formatTargetLabel(target) } };
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    let message = inputErrorMessage(error);
    if ("demo" in input) {
      message += `\nDemo examples: ${listDemoExamples()
        .map((example) => example.slug)
        .join(", ")}.`;
    }
    return { ok: false, message };
  }
}

/** A path target must be an existing directory (checked before any run); the path itself is never printed. */
async function prepareLocal(path: string, cwd: string): Promise<Prepared<Target>> {
  const root = resolve(cwd, path);
  try {
    const stats = await stat(root);
    if (!stats.isDirectory()) return { ok: false, message: NOT_A_DIRECTORY_MESSAGE };
  } catch {
    return { ok: false, message: DIRECTORY_NOT_FOUND_MESSAGE };
  }
  return { ok: true, value: { kind: "local", root } };
}

function prepareTarget(args: CliArgs, cwd: string): Promise<Prepared<Target>> | Prepared<Target> {
  if (args.demo !== null) return prepareRemote({ demo: args.demo });
  const target = args.target ?? "";
  return URL_TARGET.test(target) ? prepareRemote({ url: target }) : prepareLocal(target, cwd);
}

/** The configuration and provider; `--provider` replaces `AI_PROVIDER` (so a stale `AI_PROVIDER` cannot block it). */
function loadProvider(args: CliArgs, io: CliIO): { config: CoreConfig; provider: LLMProvider } {
  const env = args.provider === null ? io.env : { ...io.env, AI_PROVIDER: undefined };
  const config = getConfig(env);
  const factory = io.createProvider ?? ((options) => createProvider(options));
  const provider = factory({ provider: args.provider ?? config.provider, config });
  return { config, provider };
}

/** The server's sandbox for multi-agent proofs, or null (none found, detection failed, or single-agent). */
async function sandboxFor(mode: ReviewMode, config: CoreConfig): Promise<SandboxProvider | null> {
  if (mode !== "multi-agent") return null;
  const availability = await resolveSandbox(config).catch(() => null);
  return availability?.available ? availability.provider : null;
}

/**
 * Runs `codereview` with `argv` (without the node and script entries) and returns the exit code. Never throws: an
 * unexpected failure prints a fixed message and returns `EXIT_RUN_ERROR`.
 */
export async function runCli(argv: readonly string[], io: CliIO): Promise<number> {
  let secrets: readonly string[] = [];
  const print = (stream: CliOutput, text: string) => {
    stream.write(redactText(text, secrets));
  };
  const fail = (message: string, code: number) => {
    print(io.stderr, `codereview: ${message}\n`);
    return code;
  };
  const cancelled = () => fail("the review was cancelled.", EXIT_INTERRUPTED);

  try {
    const parsed = parseCliArgs(argv);
    if (!parsed.ok) return fail(`${parsed.message}\nRun "codereview --help" for usage.`, EXIT_USAGE);
    const args = parsed.args;
    if (args.help) {
      print(io.stdout, USAGE);
      return EXIT_OK;
    }
    if (args.version) {
      print(io.stdout, `${CLI_VERSION}\n`);
      return EXIT_OK;
    }

    // Order as in `reviewTarget` (P4-T12-02): target, then configuration and provider, all before any run.
    const prepared = await prepareTarget(args, io.cwd);
    if (!prepared.ok) return fail(prepared.message, EXIT_USAGE);
    const target = prepared.value;

    let config: CoreConfig;
    let provider: LLMProvider;
    try {
      ({ config, provider } = loadProvider(args, io));
    } catch (error) {
      if (error instanceof ConfigError) return fail(error.message, EXIT_USAGE);
      throw error;
    }
    secrets = secretValues(config);
    if (provider.simulated) print(io.stderr, `${MOCK_PROVIDER_NOTICE}\n`);

    const signal = io.signal;
    const sandbox = await sandboxFor(args.mode, config);
    if (signal?.aborted) return cancelled();

    const events: RunEvent[] = [];
    const emit = createRedactingSink((event) => {
      events.push(event);
      if (!args.json && event.type === "step_started") {
        const agent = event.agent === undefined ? "" : `[${event.agent}] `;
        print(io.stderr, `> ${agent}${oneLine(event.label)}\n`);
      }
    }, secrets);
    const run = { provider, mode: args.mode, sandbox, emit, signal };

    let label: string;
    if (target.kind === "remote") {
      label = target.label;
      // The run reports its own failure as its `error` event (-> an error report and exit 3).
      await reviewTarget(target.input, { ...run, config, fetch: io.fetch }).catch(() => undefined);
    } else {
      const source = createLocalSource(target.root, { maxFileBytes: resolveAgentLimits().maxFileBytes });
      try {
        // The real directory's base name with control characters replaced, never the absolute path.
        label = (await source.info({ signal })).label;
      } catch (error) {
        if (signal?.aborted) return cancelled();
        if (error instanceof SourceError) return fail(DIRECTORY_NOT_FOUND_MESSAGE, EXIT_USAGE);
        throw error;
      }
      await reviewSource(source, { ...run, label }).catch(() => undefined);
    }
    if (signal?.aborted) return cancelled();

    const runBy = { provider: provider.id, model: provider.model, simulated: provider.simulated, mode: args.mode };
    const report: RunReport = redactSecrets(buildRunReport(events, { label, runBy }), secrets);
    print(io.stdout, args.json ? `${JSON.stringify(report, null, 2)}\n` : formatRunReportText(report));

    if (report.status === "error") {
      return fail(`the review run failed (${oneLine(report.error?.code ?? "internal_error")}).`, EXIT_RUN_ERROR);
    }
    if (failsThreshold(report, args.failOn)) {
      const simulated = report.simulated ? " The findings are simulated (Mock provider)." : "";
      return fail(`a finding met --fail-on ${args.failOn}.${simulated}`, EXIT_FAIL_ON);
    }
    return EXIT_OK;
  } catch (error) {
    if (io.signal?.aborted) return cancelled();
    return fail(toErrorInfo(error).message, EXIT_RUN_ERROR);
  }
}
