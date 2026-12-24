import { Script } from "node:vm";

import { describe, expect, it, vi } from "vitest";

// Never reached (every test injects `resolve` or runs with SANDBOX_PROVIDER=off), but guarded like the adapters' tests.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn(() => {
      throw new Error("spawn is mocked in tests");
    }),
  };
});
vi.mock("@vercel/sandbox", () => ({
  Sandbox: { create: () => Promise.reject(new Error("the real Vercel Sandbox SDK must never be called in tests")) },
}));

import type { Env } from "../config";
import {
  runSandboxCheckCommand,
  runSandboxSmoke,
  SANDBOX_CHECK_EXIT_CODES,
  SANDBOX_CHECK_USAGE,
  SANDBOX_SMOKE_CHECKS,
  SANDBOX_SMOKE_FIXTURES,
  SANDBOX_SMOKE_SECRET_ENV_NAMES,
  SANDBOX_SMOKE_UID_PROBE,
  sensitiveHostVariableNames,
  type RunSandboxCheckCommandOptions,
} from "./check";
import { SANDBOX_OFF_REASON } from "./detect";
import { isValidTestPath, testCommand } from "./runtimes";
import {
  DEFAULT_SANDBOX_LIMITS,
  SANDBOX_ERROR_MESSAGES,
  SandboxError,
  type Sandbox,
  type SandboxAvailability,
  type SandboxCommandResult,
  type SandboxCreateOptions,
  type SandboxProvider,
} from "./types";

// Built at runtime (P2 rule): never real credentials.
const HOST_SECRET = ["sk", "ant", "Hs5".repeat(10)].join("-");
const VERCEL_SECRET = ["vercel", "tok", "Vt2".repeat(8)].join("_");

interface FakeBehaviour {
  uid?: string;
  /** Network probe answer. */
  network?: "BLOCKED" | "REACHED 1.1.1.1:443" | "";
  /** Variable names the env probe prints. */
  envNames?: string[];
  /** Run result overrides per phase. */
  repro?: Partial<SandboxCommandResult>;
  fix?: Partial<SandboxCommandResult>;
  /** Text appended to every test output. */
  testOutputExtra?: string;
  createError?: unknown;
  writeError?: unknown;
  /** Throws on the run whose argv[0..1] starts with this program (e.g. "id"). */
  runErrorOn?: string;
  /** Hangs on the run of this program until aborted. */
  hangOn?: string;
}

/** A fake provider whose sandboxes behave correctly (bug fails, fix passes, isolated) unless told otherwise. */
function fakeProvider(behaviour: FakeBehaviour = {}, kind: SandboxProvider["kind"] = "docker") {
  const log = {
    creates: [] as SandboxCreateOptions[],
    runs: [] as { runtime: string; argv: readonly string[]; timeoutMs: number }[],
    writes: [] as { runtime: string; paths: string[] }[],
    disposed: [] as string[],
  };
  const provider: SandboxProvider = {
    kind,
    async create(options) {
      log.creates.push(options);
      if (behaviour.createError !== undefined) throw behaviour.createError;
      const files = new Map<string, string>();
      let testRuns = 0;
      const sandbox: Sandbox = {
        async writeFiles(list) {
          log.writes.push({ runtime: options.runtime, paths: list.map((file) => file.path) });
          if (behaviour.writeError !== undefined) throw behaviour.writeError;
          for (const file of list) files.set(file.path, file.content);
        },
        async run(argv, runOptions) {
          log.runs.push({ runtime: options.runtime, argv, timeoutMs: runOptions.timeoutMs });
          if (behaviour.runErrorOn === argv[0]) throw new SandboxError("run_failed", { cause: new Error(HOST_SECRET) });
          if (behaviour.hangOn === argv[0]) {
            return new Promise((_, reject) => {
              runOptions.signal?.addEventListener("abort", () => reject(runOptions.signal?.reason));
            });
          }
          const base = { durationMs: 42, timedOut: false };
          if (argv.join(" ") === SANDBOX_SMOKE_UID_PROBE.join(" ")) {
            return { ...base, exitCode: 0, output: `${behaviour.uid ?? "10001"}\n` };
          }
          if (argv.includes("BLOCKED") || argv.some((arg) => arg.includes('"BLOCKED"'))) {
            const answer = behaviour.network ?? "BLOCKED";
            return { ...base, exitCode: 0, output: answer === "" ? "" : `${answer}\n` };
          }
          if (argv.some((arg) => arg.includes("process.env") || arg.includes("os.environ"))) {
            const names = behaviour.envNames ?? ["PATH", "HOME", "NO_COLOR", "HOSTNAME"];
            return { ...base, exitCode: 0, output: names.map((name) => `${name}\n`).join("") };
          }
          // The test command: fails while the module has the deliberate bug.
          testRuns += 1;
          const moduleCode = [...files.entries()].find(([path]) => path.startsWith("smoke_math."))?.[1] ?? "";
          const buggy = moduleCode.includes("a - b");
          const verdict = buggy ? "not ok 1 - add returns the sum" : "ok 1 - add returns the sum";
          const result: SandboxCommandResult = {
            ...base,
            exitCode: buggy ? 1 : 0,
            output: `${verdict}\n${behaviour.testOutputExtra ?? ""}`,
          };
          return { ...result, ...(testRuns === 1 ? behaviour.repro : behaviour.fix) };
        },
        async dispose() {
          log.disposed.push(options.runtime);
        },
      };
      return sandbox;
    },
  };
  return { provider, log };
}

function collector() {
  let text = "";
  return { write: (chunk: string) => void (text += chunk), text: () => text };
}

async function command(
  argv: string[],
  availability: SandboxAvailability | null,
  extra: Partial<RunSandboxCheckCommandOptions> = {},
) {
  const stdout = collector();
  const stderr = collector();
  const resolve = vi.fn(() => Promise.resolve(availability as SandboxAvailability));
  const code = await runSandboxCheckCommand({
    argv,
    env: {},
    stdout,
    stderr,
    ...(availability === null ? {} : { resolve }),
    ...extra,
  });
  return { code, stdout: stdout.text(), stderr: stderr.text(), resolve };
}

describe("fixtures", () => {
  it("has one fixed module, fix and stdlib test per runtime, with core-chosen commands", () => {
    expect(SANDBOX_SMOKE_FIXTURES.map((fixture) => fixture.runtime)).toEqual(["node", "python"]);
    for (const fixture of SANDBOX_SMOKE_FIXTURES) {
      expect(isValidTestPath(fixture.language, fixture.testPath)).toBe(true);
      expect(() => testCommand(fixture.language, fixture.testPath)).not.toThrow();
      expect(fixture.buggyModule).toContain("a - b");
      expect(fixture.fixedModule).toContain("a + b");
      // A different size: Python's bytecode cache cannot mistake the fix for the buggy module.
      expect(fixture.fixedModule.length).not.toBe(fixture.buggyModule.length);
      for (const probe of [fixture.networkProbe, fixture.envNamesProbe, SANDBOX_SMOKE_UID_PROBE]) {
        expect(probe.length).toBeGreaterThan(1);
        expect(probe[0]).toMatch(/^[a-z]+$/);
      }
      expect(Object.isFrozen(fixture)).toBe(true);
    }
    expect(SANDBOX_SMOKE_FIXTURES[1].testCode).toMatch(/^import unittest\n/);
  });

  it("ships JavaScript that compiles (compiled only, never run here)", () => {
    const node = SANDBOX_SMOKE_FIXTURES[0];
    const sources = [node.buggyModule, node.fixedModule, node.testCode, node.networkProbe[2], node.envNamesProbe[2]];
    for (const code of sources) {
      expect(() => new Script(code)).not.toThrow();
    }
    expect(node.networkProbe[2]).toContain('["1.1.1.1",443]');
    expect(node.networkProbe[2]).toContain("setTimeout(finish, 3000)");
    expect(SANDBOX_SMOKE_FIXTURES[1].networkProbe[2]).toContain("timeout=3");
  });

  it("lists sensitive host variable names: the fixed secrets plus AI/GitHub/Vercel/Upstash names on the host", () => {
    const env: Env = {
      AI_PROVIDER: "mock",
      VERCEL: "1",
      VERCEL_GIT_COMMIT_SHA: "abc",
      GITHUB_ACTIONS: "true",
      UPSTASH_X: "",
      PATH: "/bin",
      HOME: "/root",
      AIRFLOW_HOME: "/x",
      NOT_GITHUB_TOKEN: "x",
    };
    const names = sensitiveHostVariableNames(env);
    for (const name of [...SANDBOX_SMOKE_SECRET_ENV_NAMES, "AI_PROVIDER", "VERCEL", "VERCEL_GIT_COMMIT_SHA"]) {
      expect(names).toContain(name);
    }
    expect(names).toContain("GITHUB_ACTIONS");
    expect(names).toContain("UPSTASH_X");
    for (const name of ["PATH", "HOME", "AIRFLOW_HOME", "NOT_GITHUB_TOKEN"]) expect(names).not.toContain(name);
    expect(names).toEqual([...names].sort());
  });
});

describe("runSandboxSmoke", () => {
  it("passes every check on a correct, isolated sandbox and prints both test outputs", async () => {
    const fake = fakeProvider();
    const lines: string[] = [];
    const items = await runSandboxSmoke({ provider: fake.provider, hostEnv: {}, print: (line) => lines.push(line) });
    expect(items).toHaveLength(12);
    expect(items.every((item) => item.passed)).toBe(true);
    expect(items.map((item) => item.name).slice(0, 6)).toEqual(Object.values(SANDBOX_SMOKE_CHECKS));
    expect(fake.log.creates.map((options) => options.runtime)).toEqual(["node", "python"]);
    expect(fake.log.creates[0].limits).toEqual(DEFAULT_SANDBOX_LIMITS);
    expect(fake.log.disposed).toEqual(["node", "python"]);
    // The test runs with the core command, before and after the fix; the fix rewrites only the module.
    const nodeTest = testCommand("javascript", "smoke_math.test.js");
    expect(fake.log.runs.filter((run) => run.argv.join(" ") === nodeTest.join(" "))).toHaveLength(2);
    expect(fake.log.writes.filter((write) => write.runtime === "node")).toEqual([
      { runtime: "node", paths: ["smoke_math.js", "smoke_math.test.js"] },
      { runtime: "node", paths: ["smoke_math.js"] },
    ]);
    expect(fake.log.runs.every((run) => run.timeoutMs <= DEFAULT_SANDBOX_LIMITS.commandTimeoutMs)).toBe(true);
    const text = lines.join("\n");
    expect(text).toContain("--- node --test smoke_math.test.js before the fix ---");
    expect(text).toContain("| not ok 1 - add returns the sum");
    expect(text).toContain("--- python -m unittest -v test_smoke_math.py after the fix ---");
    expect(text).toContain("| ok 1 - add returns the sum");
    expect(text).toContain("proof status: proven");
    expect(text).toContain("PASS  commands run as a non-root user (uid 10001)");
  });

  it("fails the user check for a sandbox that runs as uid 0 (or prints no uid)", async () => {
    const root = await runSandboxSmoke({ provider: fakeProvider({ uid: "0" }).provider, hostEnv: {}, print: () => {} });
    const failed = root.filter((item) => !item.passed);
    expect(failed.map((item) => [item.runtime, item.name, item.detail])).toEqual([
      ["node", SANDBOX_SMOKE_CHECKS.user, "uid 0: root"],
      ["python", SANDBOX_SMOKE_CHECKS.user, "uid 0: root"],
    ]);
    const garbage = await runSandboxSmoke({
      provider: fakeProvider({ uid: "root\u001b[31m" }).provider,
      hostEnv: {},
      print: () => {},
    });
    const detail = garbage.find((item) => item.name === SANDBOX_SMOKE_CHECKS.user)?.detail;
    expect(detail).toBe("no uid printed; exit 0, 42 ms");
  });

  it("fails the network check when a connection succeeded or the probe gave no answer", async () => {
    const open = await runSandboxSmoke({
      provider: fakeProvider({ network: "REACHED 1.1.1.1:443" }).provider,
      hostEnv: {},
      print: () => {},
    });
    const network = open.filter((item) => item.name === SANDBOX_SMOKE_CHECKS.network);
    expect(network.map((item) => [item.passed, item.detail])).toEqual([
      [false, "connected to 1.1.1.1:443"],
      [false, "connected to 1.1.1.1:443"],
    ]);
    const quiet = fakeProvider({ network: "" }).provider;
    const silent = await runSandboxSmoke({ provider: quiet, hostEnv: {}, print: () => {} });
    expect(silent.find((item) => item.name === SANDBOX_SMOKE_CHECKS.network)).toMatchObject({
      passed: false,
      detail: "the probe gave no answer; exit 0, 42 ms",
    });
  });

  it("fails the env check by name when a host AI/GitHub/Vercel/Upstash variable leaks, printing no value", async () => {
    const hostEnv: Env = {
      ANTHROPIC_API_KEY: HOST_SECRET,
      VERCEL_CUSTOM: VERCEL_SECRET,
      AI_ONLY_IN_SANDBOX: undefined,
    };
    const lines: string[] = [];
    const items = await runSandboxSmoke({
      provider: fakeProvider({
        envNames: ["PATH", "ANTHROPIC_API_KEY", "VERCEL_CUSTOM", "AI_ONLY_IN_SANDBOX", "GITHUB_TOKEN"],
        testOutputExtra: `leaked ${HOST_SECRET} and ${VERCEL_SECRET}\n`,
      }).provider,
      hostEnv,
      print: (line) => lines.push(line),
    });
    const env = items.filter((item) => item.name === SANDBOX_SMOKE_CHECKS.env);
    expect(env.map((item) => [item.passed, item.detail])).toEqual([
      [false, "found by name: ANTHROPIC_API_KEY, GITHUB_TOKEN, VERCEL_CUSTOM"],
      [false, "found by name: ANTHROPIC_API_KEY, GITHUB_TOKEN, VERCEL_CUSTOM"],
    ]);
    const text = lines.join("\n");
    expect(text).not.toContain(HOST_SECRET);
    expect(text).not.toContain(VERCEL_SECRET);
    expect(text).toContain("[REDACTED]");
  });

  it("fails when the bug is not shown, the fix does not pass, or a run is killed", async () => {
    const cases: [Parameters<typeof fakeProvider>[0], string, string][] = [
      [{ repro: { exitCode: 0 } }, SANDBOX_SMOKE_CHECKS.repro, "exit 0, 42 ms"],
      [{ repro: { exitCode: null, timedOut: true } }, SANDBOX_SMOKE_CHECKS.repro, "timed out, 42 ms"],
      [{ fix: { exitCode: 1 } }, SANDBOX_SMOKE_CHECKS.fix, "exit 1, 42 ms"],
      [{ fix: { exitCode: null } }, SANDBOX_SMOKE_CHECKS.fix, "killed, 42 ms"],
    ];
    for (const [behaviour, name, detail] of cases) {
      const items = await runSandboxSmoke({ provider: fakeProvider(behaviour).provider, hostEnv: {}, print: () => {} });
      expect(items).toHaveLength(12);
      expect(items.filter((item) => !item.passed)).toEqual([
        { runtime: "node", name, passed: false, detail },
        { runtime: "python", name, passed: false, detail },
      ]);
    }
  });

  it("records a sandbox failure with its fixed message (no cause text), stops that runtime and disposes", async () => {
    const failingRun = fakeProvider({ runErrorOn: "id" });
    const lines: string[] = [];
    const items = await runSandboxSmoke({
      provider: failingRun.provider,
      hostEnv: { ANTHROPIC_API_KEY: HOST_SECRET },
      print: (line) => lines.push(line),
    });
    expect(items.filter((item) => !item.passed)).toEqual([
      { runtime: "node", name: SANDBOX_SMOKE_CHECKS.user, passed: false, detail: SANDBOX_ERROR_MESSAGES.run_failed },
      { runtime: "python", name: SANDBOX_SMOKE_CHECKS.user, passed: false, detail: SANDBOX_ERROR_MESSAGES.run_failed },
    ]);
    expect(items.some((item) => item.name === SANDBOX_SMOKE_CHECKS.network)).toBe(false);
    expect(failingRun.log.disposed).toEqual(["node", "python"]);
    expect(lines.join("\n")).not.toContain(HOST_SECRET);

    const createError = new SandboxError("unavailable", { cause: new Error(HOST_SECRET) });
    const cannotStart = fakeProvider({ createError });
    const none = await runSandboxSmoke({ provider: cannotStart.provider, hostEnv: {}, print: () => {} });
    const unavailable = SANDBOX_ERROR_MESSAGES.unavailable;
    expect(none).toEqual([
      { runtime: "node", name: SANDBOX_SMOKE_CHECKS.start, passed: false, detail: unavailable },
      { runtime: "python", name: SANDBOX_SMOKE_CHECKS.start, passed: false, detail: unavailable },
    ]);

    const cannotWrite = fakeProvider({ writeError: new Error(`raw ${HOST_SECRET}`) });
    const written = await runSandboxSmoke({ provider: cannotWrite.provider, hostEnv: {}, print: () => {} });
    expect(written.map((item) => [item.name, item.detail])).toEqual([
      [SANDBOX_SMOKE_CHECKS.start, "The sandbox failed."],
      [SANDBOX_SMOKE_CHECKS.start, "The sandbox failed."],
    ]);
    expect(cannotWrite.log.disposed).toEqual(["node", "python"]);
  });

  it("clamps probe timeouts to the sandbox command limit", async () => {
    const fake = fakeProvider();
    const limits = { ...DEFAULT_SANDBOX_LIMITS, commandTimeoutMs: 4_000 };
    await runSandboxSmoke({ provider: fake.provider, hostEnv: {}, print: () => {}, limits });
    expect(fake.log.runs.every((run) => run.timeoutMs === 4_000)).toBe(true);
    expect(fake.log.creates[0].limits).toBe(limits);
  });

  it("removes control characters from printed output and truncates it", async () => {
    const lines: string[] = [];
    await runSandboxSmoke({
      provider: fakeProvider({ testOutputExtra: `\u001b[2J\u0007bell\r${"x".repeat(10_000)}` }).provider,
      hostEnv: {},
      print: (line) => lines.push(line),
    });
    const text = lines.join("\n");
    expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    expect(text).toContain("[2Jbell");
    expect(lines.every((line) => line.length <= 4_010)).toBe(true);
  });
});

describe("runSandboxCheckCommand", () => {
  it("prints the availability and exits 2 when no sandbox is available (even with --smoke)", async () => {
    for (const argv of [[], ["--smoke"]]) {
      const result = await command(argv, {
        available: false,
        reason: "Docker sandbox unavailable: Docker daemon not reachable.",
      });
      expect(result.code).toBe(SANDBOX_CHECK_EXIT_CODES.unavailable);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe(
        "SANDBOX_PROVIDER: auto; not running on Vercel\n" +
          "Sandbox: unavailable. Docker sandbox unavailable: Docker daemon not reachable.\n",
      );
    }
  });

  it("uses resolveSandbox by default: off in tests (SANDBOX_PROVIDER=off), with zero secrets", async () => {
    const result = await command([], null, { env: { SANDBOX_PROVIDER: "off" } });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe(
      `SANDBOX_PROVIDER: off; not running on Vercel\nSandbox: unavailable. ${SANDBOX_OFF_REASON}\n`,
    );
    expect(result.stderr).toBe("");
  });

  it("never prints an invalid SANDBOX_PROVIDER value or a credential value", async () => {
    const invalid = await command([], null, { env: { SANDBOX_PROVIDER: `x-${HOST_SECRET}` } });
    expect(invalid.code).toBe(2);
    expect(invalid.stdout).toContain("SANDBOX_PROVIDER: not a valid value (sandbox proofs are off)");
    expect(invalid.stdout).not.toContain(HOST_SECRET);

    const vercel = await command([], { available: false, reason: "Vercel Sandbox unavailable: x." }, {
      env: { SANDBOX_PROVIDER: "vercel", VERCEL_TOKEN: VERCEL_SECRET, VERCEL_PROJECT_ID: "prj_1" },
    });
    expect(vercel.stdout).toContain(
      "Vercel credentials: VERCEL_TOKEN set, VERCEL_ORG_ID missing, VERCEL_PROJECT_ID set",
    );
    expect(vercel.stdout).not.toContain(VERCEL_SECRET);
    expect(vercel.resolve).toHaveBeenCalledWith(expect.objectContaining({ provider: "vercel", onVercel: false }));
  });

  it("exits 0 when a sandbox is available, without starting one unless --smoke is given", async () => {
    const fake = fakeProvider();
    const result = await command([], { available: true, provider: fake.provider });
    expect(result.code).toBe(SANDBOX_CHECK_EXIT_CODES.passed);
    expect(result.stdout).toContain("Sandbox: available (docker).");
    expect(result.stdout).toContain("--smoke");
    expect(fake.log.creates).toHaveLength(0);
  });

  it("exits 0 only when every smoke check passes, 1 otherwise with the failed checks listed", async () => {
    const good = fakeProvider({}, "vercel");
    const passed = await command(["--smoke"], { available: true, provider: good.provider });
    expect(passed.code).toBe(0);
    expect(passed.stdout).toContain("Sandbox: available (vercel).");
    expect(passed.stdout).toContain("node (vercel sandbox):");
    expect(passed.stdout).toContain("Smoke checks: all 12 passed.");

    const leaky = fakeProvider({ network: "REACHED 1.1.1.1:443", uid: "0" });
    const failed = await command(["--smoke"], { available: true, provider: leaky.provider });
    expect(failed.code).toBe(SANDBOX_CHECK_EXIT_CODES.failed);
    expect(failed.stdout).toContain("Smoke checks: 4 of 12 failed.");
    expect(failed.stdout).toContain(`  node: ${SANDBOX_SMOKE_CHECKS.user} (uid 0: root)`);
    expect(failed.stdout).toContain(`  python: ${SANDBOX_SMOKE_CHECKS.network} (connected to 1.1.1.1:443)`);
  });

  it("disposes the sandbox in use and exits 1 when interrupted", async () => {
    const controller = new AbortController();
    const fake = fakeProvider({ hangOn: "id" });
    const pending = command(["--smoke"], { available: true, provider: fake.provider }, { signal: controller.signal });
    await vi.waitFor(() => expect(fake.log.runs.some((run) => run.argv[0] === "id")).toBe(true));
    controller.abort(new Error(`stop ${HOST_SECRET}`));
    const result = await pending;
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("Stopped.\n");
    expect(fake.log.disposed).toEqual(["node"]);
    expect(fake.log.creates).toHaveLength(1);
    expect(`${result.stdout}${result.stderr}`).not.toContain(HOST_SECRET);
  });

  it("never rejects or prints an error's text when resolving fails unexpectedly", async () => {
    const stdout = collector();
    const stderr = collector();
    const code = await runSandboxCheckCommand({
      argv: [],
      env: {},
      stdout,
      stderr,
      resolve: () => Promise.reject(new Error(`daemon said ${HOST_SECRET}`)),
    });
    expect(code).toBe(1);
    expect(stderr.text()).toBe("The sandbox check failed unexpectedly.\n");
    expect(`${stdout.text()}${stderr.text()}`).not.toContain(HOST_SECRET);
  });

  it("prints usage for --help (exit 0) and rejects unknown arguments (exit 1)", async () => {
    const help = await command(["--help"], null);
    expect(help.code).toBe(0);
    expect(help.stdout).toBe(`${SANDBOX_CHECK_USAGE}\n`);
    expect(SANDBOX_CHECK_USAGE).toContain("Never run in CI");

    const bad = await command(["--smok"], null);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("Run npm run sandbox:check -- --help for usage.");
    const positional = await command(["smoke"], null);
    expect(positional.code).toBe(1);
  });
});
