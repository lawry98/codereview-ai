/**
 * Command-line arguments of `codereview` (P5-plan-15), parsed with `node:util` `parseArgs` in strict mode: no
 * dependency. Pure: no I/O, environment or process access, so `runCli` and the tests share it.
 *
 * Messages are fixed strings: a rejected value or unknown option is never echoed back, because a mistyped flag can
 * carry a key and CLI output often ends up in public CI logs.
 */
import { parseArgs } from "node:util";

import { FAIL_ON_LEVELS, type FailOn, isFailOn } from "@/core/agent/report";
import { PROVIDER_IDS } from "@/core/config";
import { REVIEW_MODES, type ReviewMode } from "@/core/events";
import type { ProviderId } from "@/core/llm/types";

/** The review mode when `--mode` is not given (single-agent by default, P4-plan-01). */
export const DEFAULT_CLI_MODE: ReviewMode = "single-agent";

/** The `--fail-on` level when the flag is not given: never fail on findings. */
export const DEFAULT_FAIL_ON: FailOn = "none";

export const USAGE = `Usage: codereview <pr-url | repo-url | path> [options]
       codereview --demo <slug> [options]

Reviews a GitHub pull request, a GitHub repository or a local directory with the codereview-ai agents and
prints the report. Without an AI key the Mock provider runs: its results are simulated and labelled as such.

Targets:
  https://github.com/<owner>/<repo>/pull/<n>       a pull request (its changed files)
  https://github.com/<owner>/<repo>[/tree/<ref>]   a repository (the whole tree)
  <path>                                           a local directory (the whole tree; symbolic links, .git,
                                                   dependency and build folders and secret files are skipped)
  --demo <slug>                                    a bundled demo example (no network)
  Put a path that starts with "-" after "--".

Options:
  --provider <anthropic|openai|mock>      AI provider (default: AI_PROVIDER, else the provider whose key is
                                          set, else mock)
  --mode <single-agent|multi-agent>       review mode (default: single-agent)
  --json                                  print the report as one JSON document on stdout (progress and
                                          notices go to stderr)
  --fail-on <none|info|warning|critical>  exit 1 when a finding is at least this severe (default: none)
  -h, --help                              show this help
  -v, --version                           print the version

Environment:
  ANTHROPIC_API_KEY, OPENAI_API_KEY       provider keys (never printed)
  AI_PROVIDER, ANTHROPIC_MODEL, OPENAI_MODEL
  GITHUB_TOKEN                            GitHub token (private repositories, higher rate limit)
  SANDBOX_PROVIDER                        sandbox for multi-agent proofs: auto, docker, vercel or off

Exit codes:
  0    the review finished and no finding met --fail-on
  1    a finding met the --fail-on threshold
  2    usage, input or configuration error (nothing was reviewed)
  3    the review run failed
  130  interrupted (Ctrl-C)
`;

/** What the command line asks for. `target` and `demo` are untrusted text, validated by `runCli`. */
export interface CliArgs {
  /** The positional target (PR URL, repository URL or path), or null. */
  target: string | null;
  /** The `--demo` slug, or null. */
  demo: string | null;
  /** `--provider`, or null for the configured default. */
  provider: ProviderId | null;
  mode: ReviewMode;
  json: boolean;
  failOn: FailOn;
  help: boolean;
  version: boolean;
}

export type ParseCliArgsResult = { ok: true; args: CliArgs } | { ok: false; message: string };

const OPTIONS = {
  demo: { type: "string" },
  provider: { type: "string" },
  mode: { type: "string" },
  json: { type: "boolean" },
  "fail-on": { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

const TARGET_MESSAGE = "Give one pull request URL, repository URL or local path, or --demo <slug>.";
const BOTH_TARGETS_MESSAGE = "Give either a target or --demo <slug>, not both.";

/** Fixed messages for `parseArgs` failures: Node's own messages quote the offending argument. */
function parseErrorMessage(error: unknown): string {
  switch ((error as { code?: unknown } | null)?.code) {
    case "ERR_PARSE_ARGS_UNKNOWN_OPTION":
      return "Unknown option.";
    case "ERR_PARSE_ARGS_INVALID_OPTION_VALUE":
      return "An option is missing its value, or was given a value it does not take.";
    case "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL":
      return `Too many arguments. ${TARGET_MESSAGE}`;
    default:
      return "The arguments could not be read.";
  }
}

function parseStrict(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: true });
}

function choice<T extends string>(value: string | undefined, choices: readonly T[]): T | null | undefined {
  if (value === undefined) return undefined;
  return choices.find((candidate) => candidate === value) ?? null;
}

/**
 * Parses `argv` (without the node and script entries). `-h/--help` and `-v/--version` need nothing else; otherwise
 * exactly one of a positional target or `--demo <slug>` is required. Unknown options, extra positionals, missing
 * option values and values outside `--provider`, `--mode` or `--fail-on`'s choices give `{ ok: false, message }`.
 */
export function parseCliArgs(argv: readonly string[]): ParseCliArgsResult {
  let parsed: ReturnType<typeof parseStrict>;
  try {
    parsed = parseStrict(argv);
  } catch (error) {
    return { ok: false, message: parseErrorMessage(error) };
  }
  const { values, positionals } = parsed;

  if (positionals.length > 1) return { ok: false, message: `Too many arguments. ${TARGET_MESSAGE}` };

  const provider = choice(values.provider, PROVIDER_IDS);
  if (provider === null) return { ok: false, message: `--provider must be one of: ${PROVIDER_IDS.join(", ")}.` };
  const mode = choice(values.mode, REVIEW_MODES);
  if (mode === null) return { ok: false, message: `--mode must be one of: ${REVIEW_MODES.join(", ")}.` };
  const failOn = values["fail-on"];
  if (failOn !== undefined && !isFailOn(failOn)) {
    return { ok: false, message: `--fail-on must be one of: ${FAIL_ON_LEVELS.join(", ")}.` };
  }

  const help = values.help === true;
  const version = values.version === true;
  const target = positionals[0]?.trim() || null;
  const demo = values.demo === undefined ? null : values.demo.trim();
  if (!help && !version) {
    if (target !== null && demo !== null) return { ok: false, message: BOTH_TARGETS_MESSAGE };
    if (demo === "") return { ok: false, message: "--demo needs the slug of a demo example." };
    if (target === null && demo === null) return { ok: false, message: TARGET_MESSAGE };
  }

  return {
    ok: true,
    args: {
      target,
      demo: demo === "" ? null : demo,
      provider: provider ?? null,
      mode: mode ?? DEFAULT_CLI_MODE,
      json: values.json === true,
      failOn: failOn ?? DEFAULT_FAIL_ON,
      help,
      version,
    },
  };
}
