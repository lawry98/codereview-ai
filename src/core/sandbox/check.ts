/**
 * `npm run sandbox:check [-- --smoke]` (P4; Node-only): the command a human uses to see whether sandbox proofs can run
 * here, and to verify an adapter for real. The script (`scripts/sandbox-check.ts`) only wires `process` to
 * `runSandboxCheckCommand`; everything else is here, with injectable boundaries (tests pass a fake availability and a
 * fake `SandboxProvider`: no Docker daemon, no Vercel call, no real process).
 *
 * Without `--smoke`: prints the `SANDBOX_PROVIDER` setting and `resolveSandbox`'s answer, starts nothing. With
 * `--smoke`: per runtime, one sandbox runs a fixed module with a deliberate bug and its standard-library test (must
 * fail with an exit code), then the fixed module (must pass), then three probes: the user is not root, outbound
 * connections fail within 3 s, and the sandbox env has no name of the host's AI/GitHub/Vercel/Upstash variables
 * (compared by name; no value is ever printed). Both test outputs are printed (redacted, control characters removed,
 * truncated). No model is involved. On Vercel Sandbox, `--smoke` is billed to the Vercel team (two sandboxes).
 *
 * Exit codes: 0 every check passed (or the sandbox is available, without `--smoke`); 1 a check failed, a usage error
 * or an interruption; 2 no sandbox is available.
 */
import { parseArgs } from "node:util";

import { getSandboxConfig, type Env, type SandboxConfig } from "../config";
import { truncateText } from "../events";
import { redactText } from "../runs/sanitize";
import { resolveSandbox } from "./detect";
import { testCommand } from "./runtimes";
import {
  DEFAULT_SANDBOX_LIMITS,
  sandboxErrorMessage,
  sandboxProofStatus,
  type Sandbox,
  type SandboxAvailability,
  type SandboxCommandResult,
  type SandboxLanguage,
  type SandboxLimits,
  type SandboxProvider,
  type SandboxRuntime,
} from "./types";

export const SANDBOX_CHECK_EXIT_CODES = Object.freeze({ passed: 0, failed: 1, unavailable: 2 });

export const SANDBOX_CHECK_USAGE = `Usage: npm run sandbox:check [-- --smoke]

Prints whether sandbox proofs can run here (SANDBOX_PROVIDER: auto (default) | docker | vercel | off).
  --smoke   also start one sandbox per runtime (node, python) and run a fixed failing test, its fix and the
            isolation probes (non-root user, no outbound network, no host secrets in the env). Never run in CI.
            With SANDBOX_PROVIDER=vercel this creates two Vercel Sandboxes, billed to the Vercel team.
  --help    show this help.

Exit codes: 0 all checks passed (without --smoke: a sandbox is available), 1 a check failed or usage error,
2 no sandbox is available.`;

/** Wall time of each probe command (never above the sandbox's `commandTimeoutMs`). */
export const SANDBOX_SMOKE_PROBE_TIMEOUT_MS = 10_000;
/** How long a probe waits for an outbound connection before it counts as blocked. */
export const SANDBOX_SMOKE_NETWORK_WAIT_MS = 3_000;
/** Most characters of each printed test output. */
export const SANDBOX_SMOKE_OUTPUT_CHARS = 4_000;

/** Fixed outbound targets of the network probe: an IP literal (no DNS needed) and a host name (DNS + TCP). */
export const SANDBOX_SMOKE_NETWORK_TARGETS: readonly (readonly [string, number])[] = Object.freeze([
  Object.freeze(["1.1.1.1", 443] as const),
  Object.freeze(["example.com", 80] as const),
]);

/**
 * Host variable names that must never appear in a sandbox env, even when unset on the host: every secret the app
 * reads, the Vercel OIDC token and the GitHub CLI token.
 */
export const SANDBOX_SMOKE_SECRET_ENV_NAMES: readonly string[] = Object.freeze([
  "ANTHROPIC_API_KEY",
  "DEMO_SIGNING_SECRET",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "OPENAI_API_KEY",
  "UPSTASH_REDIS_REST_TOKEN",
  "UPSTASH_REDIS_REST_URL",
  "VERCEL_OIDC_TOKEN",
  "VERCEL_TOKEN",
]);

/** Host names of AI, GitHub, Vercel and Upstash variables (by prefix). */
const SENSITIVE_HOST_ENV_NAME = /^(?:AI|ANTHROPIC|OPENAI|GITHUB|GH|VERCEL|UPSTASH)(?:_|$)/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Names the env probe must not find: `SANDBOX_SMOKE_SECRET_ENV_NAMES` plus every name set on the host (any value)
 * that starts with AI, ANTHROPIC, OPENAI, GITHUB, GH, VERCEL or UPSTASH. Sorted. Names only; values are not read.
 */
export function sensitiveHostVariableNames(env: Env): string[] {
  const names = new Set(SANDBOX_SMOKE_SECRET_ENV_NAMES);
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && SENSITIVE_HOST_ENV_NAME.test(name)) names.add(name);
  }
  return [...names].sort();
}

/** Values of the sensitive host variables (non-blank, trimmed): redacted from printed output, never printed. */
function sensitiveHostValues(env: Env, names: readonly string[]): string[] {
  return names.map((name) => env[name]?.trim() ?? "").filter((value) => value !== "");
}

// ---------------------------------------------------------------------------------------------------------------
// Smoke fixtures (fixed: no model, no user input)
// ---------------------------------------------------------------------------------------------------------------

/** One runtime's smoke: a module with a deliberate bug, its fix (a different size, so no stale bytecode), a test. */
export interface SandboxSmokeFixture {
  runtime: SandboxRuntime;
  language: SandboxLanguage;
  modulePath: string;
  buggyModule: string;
  fixedModule: string;
  testPath: string;
  testCode: string;
  /** Prints `BLOCKED` when no target connected within 3 s, else `REACHED <host:port>...`. */
  networkProbe: readonly string[];
  /** Prints the sandbox env's variable names, one per line (no values). */
  envNamesProbe: readonly string[];
}

const targetsJson = JSON.stringify(SANDBOX_SMOKE_NETWORK_TARGETS);
const waitSeconds = SANDBOX_SMOKE_NETWORK_WAIT_MS / 1_000;

const NODE_NETWORK_PROBE = [
  'const net = require("node:net");',
  `const targets = ${targetsJson};`,
  "const reached = [];",
  "let open = targets.length;",
  "const finish = () => {",
  '  console.log(reached.length > 0 ? "REACHED " + reached.join(" ") : "BLOCKED");',
  "  process.exit(0);",
  "};",
  `setTimeout(finish, ${SANDBOX_SMOKE_NETWORK_WAIT_MS});`,
  "for (const [host, port] of targets) {",
  "  const socket = net.connect({ host, port });",
  "  let settled = false;",
  "  const settle = (ok) => {",
  "    if (settled) return;",
  "    settled = true;",
  '    if (ok) reached.push(host + ":" + port);',
  "    socket.destroy();",
  "    if (--open === 0) finish();",
  "  };",
  '  socket.once("connect", () => settle(true));',
  '  socket.once("error", () => settle(false));',
  "}",
].join("\n");

const PYTHON_NETWORK_PROBE = [
  "import os, socket, threading, time",
  "reached = []",
  "def probe(host, port):",
  "    try:",
  `        socket.create_connection((host, port), timeout=${waitSeconds}).close()`,
  '        reached.append("%s:%d" % (host, port))',
  "    except Exception:",
  "        pass",
  `threads = [threading.Thread(target=probe, args=tuple(t), daemon=True) for t in ${targetsJson}]`,
  "for thread in threads:",
  "    thread.start()",
  `deadline = time.monotonic() + ${waitSeconds}`,
  "for thread in threads:",
  "    thread.join(max(0, deadline - time.monotonic()))",
  'print("REACHED " + " ".join(reached) if reached else "BLOCKED", flush=True)',
  "os._exit(0)",
].join("\n");

export const SANDBOX_SMOKE_FIXTURES: readonly SandboxSmokeFixture[] = Object.freeze([
  Object.freeze({
    runtime: "node",
    language: "javascript",
    modulePath: "smoke_math.js",
    buggyModule: '"use strict";\n\nexports.add = (a, b) => a - b; // deliberate bug\n',
    fixedModule: '"use strict";\n\nexports.add = (a, b) => a + b;\n',
    testPath: "smoke_math.test.js",
    testCode: [
      '"use strict";',
      "",
      'const test = require("node:test");',
      'const assert = require("node:assert/strict");',
      'const { add } = require("./smoke_math.js");',
      "",
      'test("add returns the sum", () => {',
      "  assert.equal(add(2, 3), 5);",
      "});",
      "",
    ].join("\n"),
    networkProbe: Object.freeze(["node", "-e", NODE_NETWORK_PROBE]),
    envNamesProbe: Object.freeze(["node", "-e", "for (const name of Object.keys(process.env)) console.log(name);"]),
  }),
  Object.freeze({
    runtime: "python",
    language: "python",
    modulePath: "smoke_math.py",
    buggyModule: "def add(a, b):\n    return a - b  # deliberate bug\n",
    fixedModule: "def add(a, b):\n    return a + b\n",
    testPath: "test_smoke_math.py",
    testCode: [
      "import unittest",
      "",
      "from smoke_math import add",
      "",
      "",
      "class AddTest(unittest.TestCase):",
      "    def test_add_returns_the_sum(self):",
      "        self.assertEqual(add(2, 3), 5)",
      "",
      "",
      'if __name__ == "__main__":',
      "    unittest.main()",
      "",
    ].join("\n"),
    networkProbe: Object.freeze(["python", "-c", PYTHON_NETWORK_PROBE]),
    envNamesProbe: Object.freeze(["python", "-c", "import os\nfor name in os.environ:\n    print(name)"]),
  }),
] satisfies SandboxSmokeFixture[]);

/** The probe that prints the numeric user id. */
export const SANDBOX_SMOKE_UID_PROBE: readonly string[] = Object.freeze(["id", "-u"]);

// ---------------------------------------------------------------------------------------------------------------
// Smoke run
// ---------------------------------------------------------------------------------------------------------------

/** One check's outcome. `detail` is core-written text (sandbox output only as validated numbers or fixed names). */
export interface SandboxCheckItem {
  runtime: SandboxRuntime;
  name: string;
  passed: boolean;
  detail: string;
}

export interface SandboxSmokeOptions {
  provider: SandboxProvider;
  /** The host env: names of its sensitive variables are looked for in the sandbox env; values only redact output. */
  hostEnv: Env;
  /** Prints one line (progress, results, test outputs). */
  print: (line: string) => void;
  limits?: SandboxLimits;
  /** Ctrl-C: the sandbox in use is disposed, then the smoke rejects with the reason. */
  signal?: AbortSignal;
}

/** Check names, in order, per runtime. */
export const SANDBOX_SMOKE_CHECKS = Object.freeze({
  start: "the sandbox starts and accepts files",
  repro: "the test fails on the buggy module",
  fix: "the test passes after the fix",
  user: "commands run as a non-root user",
  network: `outbound connections fail within ${waitSeconds} s`,
  env: "the env has no host AI/GitHub/Vercel/Upstash variable name",
});

// C0 controls except tab and newline, DEL and C1 controls (terminal escapes from untrusted output).
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

function describeRun(result: SandboxCommandResult): string {
  const fate = result.timedOut ? "timed out" : result.exitCode === null ? "killed" : `exit ${result.exitCode}`;
  return `${fate}, ${result.durationMs} ms`;
}

function printOutput(print: (line: string) => void, label: string, output: string, secrets: readonly string[]): void {
  const safe = truncateText(redactText(output, secrets).replace(CONTROL_CHARS, ""), SANDBOX_SMOKE_OUTPUT_CHARS);
  print(`    --- ${label} ---`);
  for (const line of safe.replace(/\n$/, "").split("\n")) print(`    | ${line}`);
  print("    --- end ---");
}

/** True when the run gave a plain exit code (not killed, not timed out). */
const exited = (result: SandboxCommandResult): boolean => result.exitCode !== null && !result.timedOut;

async function smokeRuntime(
  fixture: SandboxSmokeFixture,
  options: Required<Pick<SandboxSmokeOptions, "provider" | "print" | "limits">> & {
    signal?: AbortSignal;
    forbiddenNames: readonly string[];
    secrets: readonly string[];
  },
): Promise<SandboxCheckItem[]> {
  const { provider, print, limits, signal, forbiddenNames, secrets } = options;
  const items: SandboxCheckItem[] = [];
  const record = (name: string, passed: boolean, detail: string) => {
    items.push({ runtime: fixture.runtime, name, passed, detail });
    print(`  ${passed ? "PASS" : "FAIL"}  ${name} (${detail})`);
  };
  const probeTimeoutMs = Math.min(SANDBOX_SMOKE_PROBE_TIMEOUT_MS, limits.commandTimeoutMs);
  const command = testCommand(fixture.language, fixture.testPath);
  print(`${fixture.runtime} (${provider.kind} sandbox):`);

  let sandbox: Sandbox;
  try {
    sandbox = await provider.create({ runtime: fixture.runtime, limits, signal });
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    record(SANDBOX_SMOKE_CHECKS.start, false, sandboxErrorMessage(error));
    return items;
  }

  let step: string = SANDBOX_SMOKE_CHECKS.start;
  try {
    await sandbox.writeFiles(
      [
        { path: fixture.modulePath, content: fixture.buggyModule },
        { path: fixture.testPath, content: fixture.testCode },
      ],
      { signal },
    );
    record(step, true, `${provider.kind}, ${fixture.runtime} runtime`);

    step = SANDBOX_SMOKE_CHECKS.repro;
    const repro = await sandbox.run(command, { timeoutMs: limits.commandTimeoutMs, signal });
    printOutput(print, `${command.join(" ")} before the fix`, repro.output, secrets);
    record(step, exited(repro) && repro.exitCode !== 0, describeRun(repro));

    step = SANDBOX_SMOKE_CHECKS.fix;
    await sandbox.writeFiles([{ path: fixture.modulePath, content: fixture.fixedModule }], { signal });
    const fix = await sandbox.run(command, { timeoutMs: limits.commandTimeoutMs, signal });
    printOutput(print, `${command.join(" ")} after the fix`, fix.output, secrets);
    record(step, exited(fix) && fix.exitCode === 0, describeRun(fix));
    print(`    proof status: ${sandboxProofStatus(repro, fix)}`);

    step = SANDBOX_SMOKE_CHECKS.user;
    const user = await sandbox.run(SANDBOX_SMOKE_UID_PROBE, { timeoutMs: probeTimeoutMs, signal });
    const uid = user.output.trim();
    const numeric = exited(user) && user.exitCode === 0 && /^[0-9]{1,10}$/.test(uid);
    record(
      step,
      numeric && Number(uid) !== 0,
      numeric ? `uid ${Number(uid)}${Number(uid) === 0 ? ": root" : ""}` : `no uid printed; ${describeRun(user)}`,
    );

    step = SANDBOX_SMOKE_CHECKS.network;
    const network = await sandbox.run(fixture.networkProbe, { timeoutMs: probeTimeoutMs, signal });
    const lines = network.output.split("\n").map((line) => line.trim());
    const reached = SANDBOX_SMOKE_NETWORK_TARGETS.map(([host, port]) => `${host}:${port}`).filter((target) =>
      lines.some((line) => line.startsWith("REACHED ") && line.split(" ").includes(target)),
    );
    const blocked = exited(network) && network.exitCode === 0 && lines.includes("BLOCKED");
    record(
      step,
      blocked && reached.length === 0,
      reached.length > 0
        ? `connected to ${reached.join(", ")}`
        : blocked
          ? `no connection to ${SANDBOX_SMOKE_NETWORK_TARGETS.map(([host, port]) => `${host}:${port}`).join(" or ")}`
          : `the probe gave no answer; ${describeRun(network)}`,
    );

    step = SANDBOX_SMOKE_CHECKS.env;
    const envRun = await sandbox.run(fixture.envNamesProbe, { timeoutMs: probeTimeoutMs, signal });
    const names = new Set(
      envRun.output
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => ENV_NAME.test(line)),
    );
    const leaked = forbiddenNames.filter((name) => names.has(name));
    const listed = exited(envRun) && envRun.exitCode === 0;
    record(
      step,
      listed && leaked.length === 0,
      leaked.length > 0
        ? `found by name: ${leaked.join(", ")}`
        : listed
          ? `none of ${forbiddenNames.length} names among ${names.size} sandbox variables`
          : `the probe failed; ${describeRun(envRun)}`,
    );
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    record(step, false, sandboxErrorMessage(error));
  } finally {
    await sandbox.dispose();
  }
  return items;
}

/**
 * Runs the smoke checks on `provider`, one fresh sandbox per runtime (always disposed). Resolves with every check's
 * outcome; a failing step ends that runtime's checks with a failed item (fixed error text). Rejects only with the
 * abort reason.
 */
export async function runSandboxSmoke(options: SandboxSmokeOptions): Promise<SandboxCheckItem[]> {
  const forbiddenNames = sensitiveHostVariableNames(options.hostEnv);
  const secrets = sensitiveHostValues(options.hostEnv, forbiddenNames);
  const items: SandboxCheckItem[] = [];
  for (const fixture of SANDBOX_SMOKE_FIXTURES) {
    options.signal?.throwIfAborted();
    items.push(
      ...(await smokeRuntime(fixture, {
        provider: options.provider,
        print: options.print,
        limits: options.limits ?? DEFAULT_SANDBOX_LIMITS,
        signal: options.signal,
        forbiddenNames,
        secrets,
      })),
    );
  }
  return items;
}

// ---------------------------------------------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------------------------------------------

/** Anything with a `write(text)` method (`process.stdout`, or a test collector). */
export interface SandboxCheckOutput {
  write(text: string): unknown;
}

export interface RunSandboxCheckCommandOptions {
  /** Arguments after the script name (`process.argv.slice(2)`). */
  argv: readonly string[];
  /** The environment (`process.env`): `SANDBOX_PROVIDER`, `VERCEL`, Vercel credentials. */
  env: Env;
  stdout: SandboxCheckOutput;
  stderr: SandboxCheckOutput;
  /** Availability for a sandbox setting; defaults to `resolveSandbox` (Docker CLI / Vercel SDK checks). */
  resolve?: (sandbox: SandboxConfig) => Promise<SandboxAvailability>;
  limits?: SandboxLimits;
  /** Ctrl-C (the script): the current sandbox is disposed and the command exits 1. */
  signal?: AbortSignal;
}

/** The setting line: values of `SANDBOX_PROVIDER` other than the four settings and of credentials are never shown. */
function describeSetting(sandbox: SandboxConfig): string[] {
  const setting =
    sandbox.invalidProvider !== null ? "not a valid value (sandbox proofs are off)" : sandbox.provider;
  const lines = [`SANDBOX_PROVIDER: ${setting}; ${sandbox.onVercel ? "running on Vercel" : "not running on Vercel"}`];
  if (sandbox.invalidProvider === null && sandbox.provider === "vercel" && !sandbox.onVercel) {
    const state = (value: string | null) => (value === null ? "missing" : "set");
    const { token, teamId, projectId } = sandbox.vercel;
    lines.push(
      `Vercel credentials: VERCEL_TOKEN ${state(token)}, VERCEL_ORG_ID ${state(teamId)}, ` +
        `VERCEL_PROJECT_ID ${state(projectId)}`,
    );
  }
  return lines;
}

/** Runs `npm run sandbox:check`; resolves with the exit code and never rejects. */
export async function runSandboxCheckCommand(options: RunSandboxCheckCommandOptions): Promise<number> {
  const out = (line = "") => void options.stdout.write(`${line}\n`);
  const err = (line: string) => void options.stderr.write(`${line}\n`);

  let smoke: boolean;
  try {
    const { values } = parseArgs({
      args: [...options.argv],
      options: { smoke: { type: "boolean", default: false }, help: { type: "boolean", default: false } },
      strict: true,
      allowPositionals: false,
    });
    if (values.help) {
      out(SANDBOX_CHECK_USAGE);
      return SANDBOX_CHECK_EXIT_CODES.passed;
    }
    smoke = values.smoke;
  } catch (error) {
    err(error instanceof Error ? error.message : "Invalid arguments.");
    err("Run npm run sandbox:check -- --help for usage.");
    return SANDBOX_CHECK_EXIT_CODES.failed;
  }

  try {
    const sandbox = getSandboxConfig(options.env);
    for (const line of describeSetting(sandbox)) out(line);
    const availability = await (options.resolve ?? ((config) => resolveSandbox({ sandbox: config })))(sandbox);
    if (!availability.available) {
      out(`Sandbox: unavailable. ${availability.reason}`);
      return SANDBOX_CHECK_EXIT_CODES.unavailable;
    }
    out(`Sandbox: available (${availability.provider.kind}).`);
    if (!smoke) {
      out("Run npm run sandbox:check -- --smoke to start sandboxes and run the smoke checks.");
      return SANDBOX_CHECK_EXIT_CODES.passed;
    }

    out("");
    const items = await runSandboxSmoke({
      provider: availability.provider,
      hostEnv: options.env,
      print: out,
      limits: options.limits,
      signal: options.signal,
    });
    const failed = items.filter((item) => !item.passed);
    out("");
    if (items.length > 0 && failed.length === 0) {
      out(`Smoke checks: all ${items.length} passed.`);
      return SANDBOX_CHECK_EXIT_CODES.passed;
    }
    out(`Smoke checks: ${failed.length} of ${items.length} failed.`);
    for (const item of failed) out(`  ${item.runtime}: ${item.name} (${item.detail})`);
    return SANDBOX_CHECK_EXIT_CODES.failed;
  } catch {
    // Only an abort reaches here (everything else is caught per step); never print an error's text.
    err(options.signal?.aborted ? "Stopped." : "The sandbox check failed unexpectedly.");
    return SANDBOX_CHECK_EXIT_CODES.failed;
  }
}
