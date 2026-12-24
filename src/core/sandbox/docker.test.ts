import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

// No test may spawn a real process: the default runner's `spawn` is a mock that fails unless a test scripts it.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn(() => {
      throw new Error("spawn is mocked in tests");
    }),
  };
});

import { spawn } from "node:child_process";

import {
  checkDockerAvailability,
  createDockerSandboxProvider,
  defaultDockerRunner,
  DOCKER_CLI_ENV_KEYS,
  DOCKER_CLI_NOT_FOUND_REASON,
  DOCKER_CONTROL_OUTPUT_BYTES,
  DOCKER_CREATE_TIMEOUT_MS,
  DOCKER_DAEMON_UNREACHABLE_REASON,
  DOCKER_EXEC_TIMEOUT_MS,
  DOCKER_IMAGES,
  DOCKER_REMOVE_TIMEOUT_MS,
  DOCKER_VERSION_TIMEOUT_MS,
  dockerCliEnv,
  dockerImageMissingReason,
  maxSandboxWriteBytes,
  maxSandboxWriteFiles,
  SANDBOX_WRITE_EXTRA_BYTES,
  type DockerCommandOptions,
  type DockerCommandResult,
  type DockerCommandRunner,
  type DockerSandboxProviderOptions,
} from "./docker";
import {
  DEFAULT_SANDBOX_LIMITS,
  SANDBOX_ERROR_MESSAGES,
  SandboxError,
  type Sandbox,
  type SandboxErrorKind,
  type SandboxLimits,
} from "./types";

const CONTAINER_ID = "3f9c2a7b1d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8";
const NAME_PATTERN = /^codereview-sbx-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Built at runtime (P2 rule): never real credentials.
const FAKE_ANTHROPIC_KEY = ["sk", "ant", "api03"].join("-") + "-" + "Qz7".repeat(14);
const FAKE_GITHUB_TOKEN = ["ghp", "Xy9".repeat(12)].join("_");
const FAKE_VERCEL_TOKEN = ["vercel", "tok", "Lm4".repeat(10)].join("-");
const STDERR_SECRET = "daemon said: token=" + "Pq8".repeat(6);

interface Call {
  args: string[];
  options: DockerCommandOptions;
}

type Responder = (
  args: string[],
  options: DockerCommandOptions,
) => DockerCommandResult | undefined | Promise<DockerCommandResult | undefined>;

function result(exitCode: number | null, stdout = "", stderr = "", timedOut = false): DockerCommandResult {
  return { exitCode, stdout, stderr, timedOut };
}

/** What a working daemon answers when a test does not script a call. */
function defaultAnswer(args: readonly string[]): DockerCommandResult {
  if (args[0] === "run") return result(0, `${CONTAINER_ID}\n`);
  if (args[0] === "version") return result(0, "27.3.1\n");
  if (args[0] === "image") return result(0, "sha256:" + "a".repeat(64) + "\n");
  if (args[0] === "container") return result(0, "true\n");
  return result(0);
}

/** A recording fake runner; `respond` may script any call (return undefined for the default answer). */
function fakeDocker(respond?: Responder): { run: DockerCommandRunner; calls: Call[] } {
  const calls: Call[] = [];
  const run: DockerCommandRunner = async (args, options) => {
    calls.push({ args: [...args], options });
    const scripted = respond ? await respond([...args], options) : undefined;
    return scripted ?? defaultAnswer(args);
  };
  return { run, calls };
}

function limits(overrides: Partial<SandboxLimits> = {}): SandboxLimits {
  return { ...DEFAULT_SANDBOX_LIMITS, ...overrides };
}

async function createSandbox(
  respond?: Responder,
  options: { limits?: SandboxLimits; providerOptions?: Partial<DockerSandboxProviderOptions> } = {},
): Promise<{ sandbox: Sandbox; calls: Call[]; afterCreate: () => Call[] }> {
  const docker = fakeDocker(respond);
  const provider = createDockerSandboxProvider({ run: docker.run, ...options.providerOptions });
  const sandbox = await provider.create({ runtime: "node", limits: options.limits ?? limits() });
  return { sandbox, calls: docker.calls, afterCreate: () => docker.calls.slice(1) };
}

async function expectSandboxError(promise: Promise<unknown>, kind: SandboxErrorKind): Promise<SandboxError> {
  const error = await promise.then(
    () => {
      throw new Error("expected a SandboxError");
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SandboxError);
  const sandboxError = error as SandboxError;
  expect(sandboxError.kind).toBe(kind);
  expect(sandboxError.message).toBe(SANDBOX_ERROR_MESSAGES[kind]);
  return sandboxError;
}

/** Every flag `docker run` must carry, in order, for the default limits (the name is random). */
type RunArgOverrides = Partial<Record<"cpus" | "memory" | "pids" | "disk" | "sleep", string>>;

function expectedRunArgs(image: string, overrides: RunArgOverrides = {}) {
  const memory = overrides.memory ?? "512m";
  return [
    "run",
    "-d",
    "--rm",
    "--name",
    expect.stringMatching(NAME_PATTERN),
    "--label",
    "codereview-ai.sandbox=1",
    "--network",
    "none",
    "--user",
    "10001:10001",
    "--cpus",
    overrides.cpus ?? "1",
    "--memory",
    memory,
    "--memory-swap",
    memory,
    "--pids-limit",
    overrides.pids ?? "128",
    "--read-only",
    "--tmpfs",
    `/work:rw,exec,nosuid,size=${overrides.disk ?? "64m"},uid=10001,gid=10001,mode=0700`,
    "--tmpfs",
    "/tmp:rw,nosuid,size=16m",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pull",
    "never",
    "--workdir",
    "/work",
    "--env",
    "HOME=/tmp",
    "--env",
    "PYTHONDONTWRITEBYTECODE=1",
    "--env",
    "NO_COLOR=1",
    image,
    "sleep",
    overrides.sleep ?? "180",
  ];
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.mocked(spawn).mockClear();
});

describe("constants", () => {
  it("pins the images and freezes them", () => {
    expect(DOCKER_IMAGES).toEqual({ node: "node:22-alpine", python: "python:3.12-alpine" });
    expect(Object.isFrozen(DOCKER_IMAGES)).toBe(true);
  });

  it("sizes the per-call write cap for the fix phase (workspace + test file + edit growth, in UTF-8 bytes)", () => {
    // 3 bytes per UTF-16 unit x (20,000-char test file + 5 edits x 10,000 chars).
    expect(SANDBOX_WRITE_EXTRA_BYTES).toBe(3 * (20_000 + 5 * 10_000));
    expect(maxSandboxWriteBytes(DEFAULT_SANDBOX_LIMITS)).toBe(1_000_000 + 210_000);
    expect(maxSandboxWriteFiles(DEFAULT_SANDBOX_LIMITS)).toBe(61);
  });
});

describe("dockerCliEnv", () => {
  it("keeps only the docker CLI variables and drops every key and token", () => {
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: "/home/runner",
      DOCKER_HOST: "unix:///run/user/1000/docker.sock",
      DOCKER_CONTEXT: "rootless",
      DOCKER_CONFIG: "/home/runner/.docker",
      DOCKER_CERT_PATH: "/certs",
      DOCKER_TLS_VERIFY: "1",
      XDG_RUNTIME_DIR: "/run/user/1000",
      ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY,
      GITHUB_TOKEN: FAKE_GITHUB_TOKEN,
      VERCEL_TOKEN: FAKE_VERCEL_TOKEN,
      OPENAI_API_KEY: FAKE_ANTHROPIC_KEY,
      NODE_OPTIONS: "--require /tmp/evil.js",
      UNSET: undefined,
    };
    const result = dockerCliEnv(env);
    expect(result).toEqual({
      PATH: "/usr/bin:/bin",
      HOME: "/home/runner",
      DOCKER_HOST: "unix:///run/user/1000/docker.sock",
      DOCKER_CONTEXT: "rootless",
      DOCKER_CONFIG: "/home/runner/.docker",
      DOCKER_CERT_PATH: "/certs",
      DOCKER_TLS_VERIFY: "1",
      XDG_RUNTIME_DIR: "/run/user/1000",
    });
    expect(Object.keys(result).every((key) => (DOCKER_CLI_ENV_KEYS as readonly string[]).includes(key))).toBe(true);
    expect(dockerCliEnv({ PATH: "/bin", HOME: undefined })).toEqual({ PATH: "/bin" });
  });
});

describe("createDockerSandboxProvider: create", () => {
  it("starts a hardened container with the exact argv and returns a sandbox", async () => {
    const docker = fakeDocker();
    const provider = createDockerSandboxProvider({ run: docker.run });
    expect(provider.kind).toBe("docker");
    await provider.create({ runtime: "node", limits: limits() });
    expect(docker.calls).toHaveLength(1);
    expect(docker.calls[0].args).toEqual(expectedRunArgs("node:22-alpine"));
    expect(docker.calls[0].options).toEqual({
      timeoutMs: DOCKER_CREATE_TIMEOUT_MS,
      signal: undefined,
      maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
    });
  });

  it("uses the runtime's image and the given limits", async () => {
    const docker = fakeDocker();
    const provider = createDockerSandboxProvider({ run: docker.run });
    await provider.create({
      runtime: "python",
      limits: limits({ cpus: 0.5, memoryMb: 256, pids: 64, diskMb: 32, lifetimeMs: 90_500 }),
    });
    expect(docker.calls[0].args).toEqual(
      expectedRunArgs("python:3.12-alpine", { cpus: "0.5", memory: "256m", pids: "64", disk: "32m", sleep: "91" }),
    );
  });

  it("gives every container a fresh name", async () => {
    const docker = fakeDocker();
    const provider = createDockerSandboxProvider({ run: docker.run });
    await provider.create({ runtime: "node", limits: limits() });
    await provider.create({ runtime: "node", limits: limits() });
    expect(docker.calls[0].args[4]).not.toBe(docker.calls[1].args[4]);
  });

  it("accepts custom images and rejects references that could become options or arguments", async () => {
    const docker = fakeDocker();
    const provider = createDockerSandboxProvider({
      run: docker.run,
      images: { node: "registry.example.com/node:22-alpine@sha256:" + "b".repeat(64), python: "python:3.12" },
    });
    await provider.create({ runtime: "python", limits: limits() });
    expect(docker.calls[0].args.at(-3)).toBe("python:3.12");

    for (const bad of ["-v /:/host", "--privileged", "node 22", "", "node:22;rm -rf /", "a\nb"]) {
      const images = { node: bad, python: "python:3.12" };
      expect(() => createDockerSandboxProvider({ run: docker.run, images })).toThrow(TypeError);
    }
    expect(() =>
      createDockerSandboxProvider({ run: docker.run, images: { node: "node:22" } as unknown as typeof DOCKER_IMAGES }),
    ).toThrow(TypeError);
  });

  it("rejects invalid limits or an unknown runtime before any docker call", async () => {
    const invalid: Partial<SandboxLimits>[] = [
      { cpus: Number.NaN },
      { cpus: 1e-7 },
      { cpus: -1 },
      { memoryMb: 0 },
      { memoryMb: 4 },
      { memoryMb: 512.5 },
      { pids: 0 },
      { pids: 1.5 },
      { diskMb: Number.POSITIVE_INFINITY },
      { lifetimeMs: 0 },
      { commandTimeoutMs: Number.NaN },
      { maxOutputBytes: 0 },
      { maxWorkspaceBytes: -1 },
    ];
    for (const overrides of invalid) {
      const docker = fakeDocker();
      const provider = createDockerSandboxProvider({ run: docker.run });
      await expectSandboxError(provider.create({ runtime: "node", limits: limits(overrides) }), "create_failed");
      expect(docker.calls).toEqual([]);
    }
    const docker = fakeDocker();
    const provider = createDockerSandboxProvider({ run: docker.run });
    await expectSandboxError(
      provider.create({ runtime: "ruby" as unknown as "node", limits: limits() }),
      "create_failed",
    );
    expect(docker.calls).toEqual([]);
  });

  it.each([
    ["not an id", "not-a-container-id\n"],
    ["upper case", `${CONTAINER_ID.toUpperCase()}\n`],
    ["too short", "abc123def45\n"],
    ["too long", `${CONTAINER_ID}0\n`],
    ["empty", ""],
    ["two lines", `${CONTAINER_ID}\n${CONTAINER_ID}\n`],
  ])("rejects an invalid container id (%s) and removes the container by name", async (_label, stdout) => {
    const docker = fakeDocker((args) => (args[0] === "run" ? result(0, stdout) : undefined));
    const provider = createDockerSandboxProvider({ run: docker.run });
    await expectSandboxError(provider.create({ runtime: "node", limits: limits() }), "create_failed");
    const name = docker.calls[0].args[4];
    expect(docker.calls.map((call) => call.args)).toEqual([expect.any(Array), ["rm", "-f", name]]);
    expect(docker.calls[1].options).toEqual({
      timeoutMs: DOCKER_REMOVE_TIMEOUT_MS,
      maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
    });
  });

  it("maps a failed or timed-out start to a fixed message (never stderr) and cleans up by name", async () => {
    const failures = [result(125, "", STDERR_SECRET), result(null, "", STDERR_SECRET, true), result(1, CONTAINER_ID)];
    for (const failed of failures) {
      const docker = fakeDocker((args) => (args[0] === "run" ? failed : undefined));
      const provider = createDockerSandboxProvider({ run: docker.run });
      const error = await expectSandboxError(provider.create({ runtime: "node", limits: limits() }), "create_failed");
      expect(error.message).not.toContain(STDERR_SECRET);
      expect(String(error.cause)).not.toContain(STDERR_SECRET);
      expect(docker.calls[1].args).toEqual(["rm", "-f", docker.calls[0].args[4]]);
    }
  });

  it("maps a missing CLI to `unavailable` and other runner failures to `create_failed`", async () => {
    const enoent = Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" });
    const missing = fakeDocker(() => {
      throw enoent;
    });
    const error = await expectSandboxError(
      createDockerSandboxProvider({ run: missing.run }).create({ runtime: "node", limits: limits() }),
      "unavailable",
    );
    expect(error.cause).toBe(enoent);
    expect(missing.calls.map((call) => call.args[0])).toEqual(["run", "rm"]);

    const broken = fakeDocker(() => {
      throw new Error(STDERR_SECRET);
    });
    const other = await expectSandboxError(
      createDockerSandboxProvider({ run: broken.run }).create({ runtime: "node", limits: limits() }),
      "create_failed",
    );
    expect(other.message).not.toContain(STDERR_SECRET);
  });

  it("rejects with the abort reason: before any call, during start (cleanup by name), after it (by id)", async () => {
    const reason = new Error("caller aborted");

    const before = fakeDocker();
    const aborted = AbortSignal.abort(reason);
    await expect(
      createDockerSandboxProvider({ run: before.run }).create({ runtime: "node", limits: limits(), signal: aborted }),
    ).rejects.toBe(reason);
    expect(before.calls).toEqual([]);

    const controller = new AbortController();
    const during = fakeDocker((args, options) => {
      if (args[0] !== "run") return undefined;
      controller.abort(reason);
      throw options.signal?.reason;
    });
    await expect(
      createDockerSandboxProvider({ run: during.run }).create({
        runtime: "node",
        limits: limits(),
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(during.calls[0].options.signal).toBe(controller.signal);
    expect(during.calls[1].args).toEqual(["rm", "-f", during.calls[0].args[4]]);
    expect(during.calls[1].options.signal).toBeUndefined();

    const late = new AbortController();
    const after = fakeDocker((args) => {
      if (args[0] !== "run") return undefined;
      late.abort(reason);
      return result(0, `${CONTAINER_ID}\n`);
    });
    await expect(
      createDockerSandboxProvider({ run: after.run }).create({
        runtime: "node",
        limits: limits(),
        signal: late.signal,
      }),
    ).rejects.toBe(reason);
    expect(after.calls[1].args).toEqual(["rm", "-f", CONTAINER_ID]);
  });
});

describe("Sandbox.writeFiles", () => {
  it("pipes a root file to `docker exec -i <id> tee` without mkdir or rm", async () => {
    const { sandbox, afterCreate } = await createSandbox();
    await sandbox.writeFiles([{ path: "a.js", content: "export const a = 1;\n" }]);
    expect(afterCreate()).toEqual([
      {
        args: ["exec", "-i", CONTAINER_ID, "tee", "/work/a.js"],
        options: {
          input: "export const a = 1;\n",
          timeoutMs: DOCKER_EXEC_TIMEOUT_MS,
          signal: undefined,
          maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
        },
      },
    ]);
  });

  it("creates nested directories once, then writes each file with its content on stdin", async () => {
    const { sandbox, afterCreate } = await createSandbox();
    await sandbox.writeFiles([
      { path: "src/a.js", content: "a" },
      { path: "src/lib/b.ts", content: "b" },
      { path: "src/c.js", content: "" },
      { path: "tests/test_x.py", content: "import unittest\n" },
      { path: "package.json", content: "{}" },
    ]);
    expect(afterCreate().map((call) => [call.args, call.options.input])).toEqual([
      [["exec", CONTAINER_ID, "mkdir", "-p", "/work/src", "/work/src/lib", "/work/tests"], undefined],
      [["exec", "-i", CONTAINER_ID, "tee", "/work/src/a.js"], "a"],
      [["exec", "-i", CONTAINER_ID, "tee", "/work/src/lib/b.ts"], "b"],
      [["exec", "-i", CONTAINER_ID, "tee", "/work/src/c.js"], ""],
      [["exec", "-i", CONTAINER_ID, "tee", "/work/tests/test_x.py"], "import unittest\n"],
      [["exec", "-i", CONTAINER_ID, "tee", "/work/package.json"], "{}"],
    ]);
  });

  it.each([
    "../etc/passwd",
    "src/../../x.js",
    "/etc/passwd",
    "C:/x.js",
    "a\\b.js",
    "./a.js",
    "a//b.js",
    "src/",
    "",
    "a\u0000b.js",
    "a\nb.js",
  ])("rejects the path %j before any docker call", async (path) => {
    const { sandbox, afterCreate } = await createSandbox();
    await expectSandboxError(
      sandbox.writeFiles([
        { path: "ok.js", content: "x" },
        { path, content: "y" },
      ]),
      "invalid_path",
    );
    expect(afterCreate()).toEqual([]);
  });

  it("caps the number of files and the UTF-8 bytes per call", async () => {
    const small = limits({ maxWorkspaceFiles: 2, maxWorkspaceBytes: 10 });
    const { sandbox, afterCreate } = await createSandbox(undefined, { limits: small });
    const file = (index: number) => ({ path: `f${index}.js`, content: "" });

    await expectSandboxError(sandbox.writeFiles([0, 1, 2, 3].map(file)), "too_large");
    expect(afterCreate()).toEqual([]);
    await sandbox.writeFiles([0, 1, 2].map(file));
    expect(afterCreate()).toHaveLength(3);

    const cap = maxSandboxWriteBytes(small);
    // "€" is 3 UTF-8 bytes: the cap counts bytes, not characters.
    const euros = "€".repeat(Math.floor(cap / 3));
    const before = afterCreate().length;
    await expectSandboxError(sandbox.writeFiles([{ path: "big.js", content: `${euros}xy` }]), "too_large");
    expect(afterCreate()).toHaveLength(before);
    await sandbox.writeFiles([{ path: "big.js", content: `${euros}${"x".repeat(cap - euros.length * 3)}` }]);
    expect(afterCreate()).toHaveLength(before + 1);
  });

  it("does nothing for an empty list", async () => {
    const { sandbox, afterCreate } = await createSandbox();
    await sandbox.writeFiles([]);
    expect(afterCreate()).toEqual([]);
  });

  it("maps failed, timed-out or rejected writes to `write_failed` without leaking stderr", async () => {
    const failures: Responder[] = [
      (args) => (args.includes("tee") ? result(1, "", STDERR_SECRET) : undefined),
      (args) => (args.includes("tee") ? result(null, "", STDERR_SECRET, true) : undefined),
      (args) => {
        if (args.includes("tee")) throw new Error(STDERR_SECRET);
        return undefined;
      },
    ];
    for (const [index, respond] of failures.entries()) {
      const { sandbox } = await createSandbox(respond);
      const error = await expectSandboxError(sandbox.writeFiles([{ path: "a.js", content: "x" }]), "write_failed");
      expect(error.message).not.toContain(STDERR_SECRET);
      // The cause of a failed exit names the command and code only; a rejected runner's own error is kept as is.
      if (index < 2) expect(String(error.cause)).not.toContain(STDERR_SECRET);
    }

    const { sandbox, afterCreate } = await createSandbox((args) =>
      args.includes("mkdir") ? result(1, "", STDERR_SECRET) : undefined,
    );
    await expectSandboxError(sandbox.writeFiles([{ path: "src/a.js", content: "x" }]), "write_failed");
    expect(afterCreate().map((call) => call.args[2])).toEqual(["mkdir"]);
  });

  it("rejects with the abort reason and stops writing", async () => {
    const reason = new Error("caller aborted");
    const pre = await createSandbox();
    await expect(
      pre.sandbox.writeFiles([{ path: "a.js", content: "x" }], { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(pre.afterCreate()).toEqual([]);

    const controller = new AbortController();
    const during = await createSandbox((args, options) => {
      if (args.at(-1) !== "/work/b.js") return undefined;
      controller.abort(reason);
      throw options.signal?.reason;
    });
    await expect(
      during.sandbox.writeFiles(
        [
          { path: "a.js", content: "a" },
          { path: "b.js", content: "b" },
          { path: "c.js", content: "c" },
        ],
        { signal: controller.signal },
      ),
    ).rejects.toBe(reason);
    expect(during.afterCreate().map((call) => call.args.at(-1))).toEqual(["/work/a.js", "/work/b.js"]);
  });

  it("removes paths before rewriting them once a command has run (a symlink is replaced, not followed)", async () => {
    const { sandbox, afterCreate } = await createSandbox();
    await sandbox.writeFiles([{ path: "src/a.js", content: "old" }]);
    await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 30_000 });
    const before = afterCreate().length;
    await sandbox.writeFiles([
      { path: "src/a.js", content: "new" },
      { path: "b.js", content: "b" },
    ]);
    expect(afterCreate().slice(before).map((call) => call.args)).toEqual([
      ["exec", CONTAINER_ID, "rm", "-f", "/work/src/a.js", "/work/b.js"],
      ["exec", CONTAINER_ID, "mkdir", "-p", "/work/src"],
      ["exec", "-i", CONTAINER_ID, "tee", "/work/src/a.js"],
      ["exec", "-i", CONTAINER_ID, "tee", "/work/b.js"],
    ]);
  });

  it("refuses to write after dispose", async () => {
    const { sandbox, afterCreate } = await createSandbox();
    await sandbox.dispose();
    const count = afterCreate().length;
    await expectSandboxError(sandbox.writeFiles([{ path: "a.js", content: "x" }]), "write_failed");
    expect(afterCreate()).toHaveLength(count);
  });
});

describe("Sandbox.run", () => {
  /** A sandbox whose fake clock advances by `elapsedMs` during the `timeout` exec, answering with `answer`. */
  async function runWith(answer: DockerCommandResult, elapsedMs = 1_234, extra?: Responder) {
    let clock = 10_000;
    const created = await createSandbox(
      async (args, options) => {
        if (args[4] === "timeout") {
          clock += elapsedMs;
          return answer;
        }
        return extra?.(args, options);
      },
      { providerOptions: { now: () => clock } },
    );
    return created;
  }

  it("runs argv under `timeout -s KILL` in /work with a host-side kill 5 s after the limit", async () => {
    const { sandbox, afterCreate } = await runWith(result(0, "ok 1 - passes\n"));
    const outcome = await sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 30_000 });
    expect(afterCreate()).toEqual([
      {
        args: [
          ...["exec", "--workdir", "/work", CONTAINER_ID],
          ...["timeout", "-s", "KILL", "30"],
          ...["node", "--test", "t.test.js"],
        ],
        options: { timeoutMs: 35_000, signal: undefined, maxOutputBytes: DEFAULT_SANDBOX_LIMITS.maxOutputBytes },
      },
    ]);
    expect(outcome).toEqual({ exitCode: 0, output: "ok 1 - passes\n", durationMs: 1_234, timedOut: false });
  });

  it("clamps the limit to commandTimeoutMs and rounds seconds up", async () => {
    const long = await runWith(result(0));
    await long.sandbox.run(["python", "-m", "unittest", "-v", "test_x.py"], { timeoutMs: 120_000 });
    expect(long.afterCreate()[0].args.slice(4, 8)).toEqual(["timeout", "-s", "KILL", "30"]);
    expect(long.afterCreate()[0].options.timeoutMs).toBe(35_000);

    const short = await runWith(result(0));
    await short.sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 1_500 });
    expect(short.afterCreate()[0].args[7]).toBe("2");
    expect(short.afterCreate()[0].options.timeoutMs).toBe(6_500);
  });

  it("returns a failing exit code after confirming the container still runs", async () => {
    const { sandbox, afterCreate } = await runWith(result(1, "not ok 1\n", "AssertionError\n"));
    const outcome = await sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 30_000 });
    expect(outcome).toEqual({
      exitCode: 1,
      output: "not ok 1\nAssertionError\n",
      durationMs: 1_234,
      timedOut: false,
    });
    expect(afterCreate()[1].args).toEqual(["container", "inspect", "--format", "{{.State.Running}}", CONTAINER_ID]);
  });

  it("never reports a failing test when the container is gone or the command could not start", async () => {
    const gone: Responder[] = [
      (args) => (args[0] === "container" ? result(0, "false\n") : undefined),
      (args) => (args[0] === "container" ? result(1, "", "No such container") : undefined),
      (args) => {
        if (args[0] === "container") throw new Error("boom");
        return undefined;
      },
    ];
    for (const extra of gone) {
      const { sandbox } = await runWith(result(1, "", "Error response from daemon: No such container"), 100, extra);
      await expectSandboxError(sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 30_000 }), "run_failed");
    }
    for (const code of [125, 126, 127]) {
      const { sandbox, afterCreate } = await runWith(result(code, "", `exec: "python": not found ${STDERR_SECRET}`));
      const error = await expectSandboxError(
        sandbox.run(["python", "-m", "unittest", "-v", "test_x.py"], { timeoutMs: 30_000 }),
        "run_failed",
      );
      expect(error.message).not.toContain(STDERR_SECRET);
      expect(String(error.cause)).not.toContain(STDERR_SECRET);
      expect(afterCreate()).toHaveLength(1);
    }
  });

  it("maps exit 137 at the time limit to a timeout and before it to a killed process", async () => {
    const atLimit = await runWith(result(137, "partial", ""), 30_000);
    expect(await atLimit.sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 30_000 })).toEqual({
      exitCode: null,
      output: "partial",
      durationMs: 30_000,
      timedOut: true,
    });

    const early = await runWith(result(137), 2_000);
    expect(await early.sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 30_000 })).toEqual({
      exitCode: null,
      output: "",
      durationMs: 2_000,
      timedOut: false,
    });
    expect(early.afterCreate()).toHaveLength(1);
  });

  it("reports a host-side kill as a timeout and an otherwise killed CLI as a failure", async () => {
    const hostKill = await runWith(result(null, "still running", "", true), 35_000);
    expect(await hostKill.sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 30_000 })).toEqual({
      exitCode: null,
      output: "still running",
      durationMs: 35_000,
      timedOut: true,
    });

    const killed = await runWith(result(null));
    await expectSandboxError(killed.sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 30_000 }), "run_failed");
  });

  it("maps a runner failure to `run_failed` with the fixed message", async () => {
    const { sandbox } = await createSandbox((args) => {
      if (args[4] === "timeout") throw new Error(STDERR_SECRET);
      return undefined;
    });
    const error = await expectSandboxError(
      sandbox.run(["node", "--test", "t.test.js"], { timeoutMs: 30_000 }),
      "run_failed",
    );
    expect(error.message).not.toContain(STDERR_SECRET);
  });

  it("joins stdout and stderr and caps the output in UTF-8 bytes on a character boundary", async () => {
    const joined = await runWith(result(0, "out", "err"));
    expect((await joined.sandbox.run(["node", "a"], { timeoutMs: 1_000 })).output).toBe("out\nerr");

    const small = limits({ maxOutputBytes: 10 });
    let clock = 0;
    const { sandbox, afterCreate } = await createSandbox(
      (args) => (args[4] === "timeout" ? result(0, "abcdefgh", "€€") : undefined),
      { limits: small, providerOptions: { now: () => clock++ } },
    );
    const outcome = await sandbox.run(["node", "a"], { timeoutMs: 1_000 });
    expect(afterCreate()[0].options.maxOutputBytes).toBe(10);
    // "abcdefgh\n" is 9 bytes; the next "€" (3 bytes) does not fit and is dropped whole.
    expect(outcome.output).toBe("abcdefgh\n");
  });

  it.each([
    [[]],
    [[""]],
    [["-rf", "/"]],
    [["--help"]],
    [["node", "a\u0000b"]],
  ])("rejects the argv %j before any docker call", async (argv) => {
    const { sandbox, afterCreate } = await createSandbox();
    await expectSandboxError(sandbox.run(argv as string[], { timeoutMs: 1_000 }), "run_failed");
    expect(afterCreate()).toEqual([]);
  });

  it.each([0, -1, Number.NaN])("rejects the time limit %s", async (timeoutMs) => {
    const { sandbox, afterCreate } = await createSandbox();
    await expectSandboxError(sandbox.run(["node", "a"], { timeoutMs }), "run_failed");
    expect(afterCreate()).toEqual([]);
  });

  it("rejects with the abort reason before or during the command", async () => {
    const reason = new Error("caller aborted");
    const pre = await createSandbox();
    await expect(
      pre.sandbox.run(["node", "a"], { timeoutMs: 1_000, signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(pre.afterCreate()).toEqual([]);

    const controller = new AbortController();
    const during = await createSandbox((args, options) => {
      if (args[4] !== "timeout") return undefined;
      controller.abort(reason);
      throw options.signal?.reason;
    });
    await expect(during.sandbox.run(["node", "a"], { timeoutMs: 1_000, signal: controller.signal })).rejects.toBe(
      reason,
    );
    expect(during.afterCreate()[0].options.signal).toBe(controller.signal);
  });

  it("refuses to run after dispose", async () => {
    const { sandbox, afterCreate } = await createSandbox();
    await sandbox.dispose();
    await expectSandboxError(sandbox.run(["node", "a"], { timeoutMs: 1_000 }), "run_failed");
    expect(afterCreate().map((call) => call.args[0])).toEqual(["rm"]);
  });
});

describe("Sandbox.dispose", () => {
  it("removes the container once, however often it is called", async () => {
    const { sandbox, afterCreate } = await createSandbox();
    await Promise.all([sandbox.dispose(), sandbox.dispose()]);
    await sandbox.dispose();
    expect(afterCreate()).toEqual([
      {
        args: ["rm", "-f", CONTAINER_ID],
        options: { timeoutMs: DOCKER_REMOVE_TIMEOUT_MS, maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES },
      },
    ]);
  });

  it("never throws when removal fails or times out", async () => {
    const responders: Responder[] = [
      (args) => (args[0] === "rm" ? result(1, "", STDERR_SECRET) : undefined),
      (args) => (args[0] === "rm" ? result(null, "", "", true) : undefined),
      (args) => {
        if (args[0] === "rm") throw new Error("daemon gone");
        return undefined;
      },
    ];
    for (const respond of responders) {
      const { sandbox } = await createSandbox(respond);
      await expect(sandbox.dispose()).resolves.toBeUndefined();
      await expect(sandbox.dispose()).resolves.toBeUndefined();
    }
  });
});

describe("isolation guarantees across a whole sandbox lifetime", () => {
  const FORBIDDEN = ["-v", "--volume", "--mount", "--privileged", "--env-file", "-e", "--net", "--network-alias"];

  function expectNoForbiddenArguments(calls: Call[]) {
    for (const { args } of calls) {
      for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        // Only the CLI's own options (before the image or the container command) can be flags of docker.
        expect(FORBIDDEN).not.toContain(arg);
        expect(arg).not.toMatch(/^--(volume|mount|env-file|network|privileged|net|cap-add|device|ipc|pid|uts)=/);
        expect(arg).not.toMatch(/^--(cap-add|device|ipc|pid|uts|userns|add-host|dns)$/);
        if (arg === "--network") expect(args[index + 1]).toBe("none");
        if (arg === "--env") expect(args[index + 1]).toMatch(/^[A-Z_]+=.+$/);
      }
    }
  }

  it("never mounts, never adds privileges, never passes host env values to docker", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", FAKE_ANTHROPIC_KEY);
    vi.stubEnv("GITHUB_TOKEN", FAKE_GITHUB_TOKEN);
    vi.stubEnv("VERCEL_TOKEN", FAKE_VERCEL_TOKEN);
    // Even the variables the docker CLI itself may see never become arguments.
    const sentinels = {
      HOME: "/home/sentinel-home-value",
      PATH: "/opt/sentinel-path-value/bin",
      DOCKER_HOST: "tcp://sentinel-docker-host:2376",
      NODE_OPTIONS: "--sentinel-node-options",
    };
    for (const [key, value] of Object.entries(sentinels)) vi.stubEnv(key, value);
    const docker = fakeDocker((args) =>
      args[4] === "timeout" && args.at(-1) === "fails.test.js" ? result(1, "", "boom") : undefined,
    );
    const provider = createDockerSandboxProvider({ run: docker.run });
    for (const runtime of ["node", "python"] as const) {
      const sandbox = await provider.create({ runtime, limits: limits() });
      await sandbox.writeFiles([
        { path: "src/a.js", content: "module.exports = 1;\n" },
        { path: "a.test.js", content: "require('node:test');\n" },
      ]);
      await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 30_000 });
      await sandbox.run(["node", "--test", "fails.test.js"], { timeoutMs: 30_000 });
      await sandbox.writeFiles([{ path: "src/a.js", content: "module.exports = 2;\n" }]);
      await sandbox.dispose();
    }

    expect(docker.calls.length).toBeGreaterThan(10);
    expectNoForbiddenArguments(docker.calls);
    const secrets = [FAKE_ANTHROPIC_KEY, FAKE_GITHUB_TOKEN, FAKE_VERCEL_TOKEN];
    const hostValues = [...secrets, ...Object.values(sentinels)];
    for (const { args, options } of docker.calls) {
      for (const arg of args) {
        for (const value of hostValues) expect(arg).not.toContain(value);
        expect(arg).not.toContain("sentinel");
      }
      // The runner gets no environment at all: only stdin, limits and the signal.
      const allowed = ["input", "timeoutMs", "signal", "maxOutputBytes"];
      expect(Object.keys(options).every((key) => allowed.includes(key))).toBe(true);
      for (const secret of secrets) expect(options.input ?? "").not.toContain(secret);
    }
    const runCalls = docker.calls.filter((call) => call.args[0] === "run");
    expect(runCalls).toHaveLength(2);
    for (const call of runCalls) expect(call.args.filter((arg) => arg === "--env")).toHaveLength(3);
  });
});

describe("checkDockerAvailability", () => {
  it("checks the daemon, then each image, and returns a provider on the same runner", async () => {
    const docker = fakeDocker();
    const availability = await checkDockerAvailability({ run: docker.run });
    expect(docker.calls).toEqual([
      {
        args: ["version", "--format", "{{.Server.Version}}"],
        options: { timeoutMs: DOCKER_VERSION_TIMEOUT_MS, maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES },
      },
      { args: ["image", "inspect", "--format", "{{.Id}}", "node:22-alpine"], options: expect.any(Object) },
      { args: ["image", "inspect", "--format", "{{.Id}}", "python:3.12-alpine"], options: expect.any(Object) },
    ]);
    expect(availability.available).toBe(true);
    if (!availability.available) throw new Error("unreachable");
    expect(availability.provider.kind).toBe("docker");
    await availability.provider.create({ runtime: "python", limits: limits() });
    expect(docker.calls.at(-1)?.args).toEqual(expectedRunArgs("python:3.12-alpine"));
    expect(docker.calls.some((call) => call.args.includes("pull"))).toBe(false);
  });

  it("reports a missing CLI (ENOENT)", async () => {
    const docker = fakeDocker(() => {
      throw Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" });
    });
    expect(await checkDockerAvailability({ run: docker.run })).toEqual({
      available: false,
      reason: DOCKER_CLI_NOT_FOUND_REASON,
    });
    expect(DOCKER_CLI_NOT_FOUND_REASON).toBe("Docker CLI not found");
  });

  it.each([
    ["a daemon error", result(1, "", `Cannot connect to the Docker daemon ${STDERR_SECRET}`)],
    ["a timeout", result(null, "", "", true)],
    ["an empty server version", result(0, "\n")],
  ])("reports an unreachable daemon for %s", async (_label, answer) => {
    const docker = fakeDocker((args) => (args[0] === "version" ? answer : undefined));
    const availability = await checkDockerAvailability({ run: docker.run });
    expect(availability).toEqual({ available: false, reason: DOCKER_DAEMON_UNREACHABLE_REASON });
    expect(DOCKER_DAEMON_UNREACHABLE_REASON).toBe("Docker daemon not reachable");
    expect(docker.calls).toHaveLength(1);
  });

  it("reports an unreachable daemon for other spawn failures", async () => {
    const docker = fakeDocker(() => {
      throw Object.assign(new Error("spawn docker EACCES"), { code: "EACCES" });
    });
    expect(await checkDockerAvailability({ run: docker.run })).toEqual({
      available: false,
      reason: DOCKER_DAEMON_UNREACHABLE_REASON,
    });
  });

  it("names the first missing image and how to pull it", async () => {
    const docker = fakeDocker((args) =>
      args[0] === "image" && args.at(-1) === "python:3.12-alpine" ? result(1, "", "No such image") : undefined,
    );
    expect(await checkDockerAvailability({ run: docker.run })).toEqual({
      available: false,
      reason: "Docker image python:3.12-alpine is not present (run: docker pull python:3.12-alpine)",
    });
    expect(dockerImageMissingReason("node:22-alpine")).toBe(
      "Docker image node:22-alpine is not present (run: docker pull node:22-alpine)",
    );

    const first = fakeDocker((args) => (args[0] === "image" ? result(1) : undefined));
    const availability = await checkDockerAvailability({ run: first.run });
    expect(availability).toEqual({ available: false, reason: dockerImageMissingReason("node:22-alpine") });
    expect(first.calls).toHaveLength(2);
  });

  it("treats a hanging or failing image inspect as an unreachable daemon and checks a shared image once", async () => {
    const hanging = fakeDocker((args) => (args[0] === "image" ? result(null, "", "", true) : undefined));
    expect(await checkDockerAvailability({ run: hanging.run })).toEqual({
      available: false,
      reason: DOCKER_DAEMON_UNREACHABLE_REASON,
    });
    const failing = fakeDocker((args) => {
      if (args[0] === "image") throw new Error("socket closed");
      return undefined;
    });
    expect(await checkDockerAvailability({ run: failing.run })).toEqual({
      available: false,
      reason: DOCKER_DAEMON_UNREACHABLE_REASON,
    });

    const shared = fakeDocker();
    const availability = await checkDockerAvailability({
      run: shared.run,
      images: { node: "sandbox:1", python: "sandbox:1" },
    });
    expect(availability.available).toBe(true);
    expect(shared.calls.map((call) => call.args)).toEqual([
      ["version", "--format", "{{.Server.Version}}"],
      ["image", "inspect", "--format", "{{.Id}}", "sandbox:1"],
    ]);
  });
});

describe("defaultDockerRunner (spawn mocked; no real process)", () => {
  class FakeChild extends EventEmitter {
    readonly stdin = new PassThrough();
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly kills: (string | number | undefined)[] = [];
    kill(signal?: string | number): boolean {
      this.kills.push(signal);
      return true;
    }
  }

  function scriptSpawn(): FakeChild {
    const child = new FakeChild();
    vi.mocked(spawn).mockImplementationOnce((() => child) as unknown as typeof spawn);
    return child;
  }

  function stdinText(child: FakeChild): Promise<string> {
    return new Promise((resolve) => {
      let text = "";
      child.stdin.setEncoding("utf8");
      child.stdin.on("data", (chunk: string) => (text += chunk));
      child.stdin.on("end", () => resolve(text));
    });
  }

  it("spawns docker without a shell, with only the docker CLI variables, and pipes the input", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", FAKE_ANTHROPIC_KEY);
    vi.stubEnv("GITHUB_TOKEN", FAKE_GITHUB_TOKEN);
    vi.stubEnv("VERCEL_TOKEN", FAKE_VERCEL_TOKEN);
    vi.stubEnv("DOCKER_HOST", "unix:///var/run/docker.sock");
    const child = scriptSpawn();
    const input = stdinText(child);
    const args = ["exec", "-i", CONTAINER_ID, "tee", "/work/a.js"];
    const pending = defaultDockerRunner(args, { input: "content\n", timeoutMs: 5_000, maxOutputBytes: 100 });

    expect(spawn).toHaveBeenCalledTimes(1);
    const [command, passedArgs, options] = vi.mocked(spawn).mock.calls[0] as unknown as [
      string,
      string[],
      { shell: boolean; env: Record<string, string> },
    ];
    expect(command).toBe("docker");
    expect(passedArgs).toEqual(args);
    expect(passedArgs).not.toBe(args);
    expect(options.shell).toBe(false);
    expect(options.env).toEqual(dockerCliEnv(process.env));
    expect(options.env.DOCKER_HOST).toBe("unix:///var/run/docker.sock");
    for (const key of ["ANTHROPIC_API_KEY", "GITHUB_TOKEN", "VERCEL_TOKEN"]) {
      expect(options.env).not.toHaveProperty(key);
    }
    const envText = JSON.stringify(options.env);
    for (const secret of [FAKE_ANTHROPIC_KEY, FAKE_GITHUB_TOKEN, FAKE_VERCEL_TOKEN]) {
      expect(envText).not.toContain(secret);
    }
    expect(await input).toBe("content\n");

    child.stdout.write("content\n");
    child.stderr.write("warning\n");
    child.emit("close", 0, null);
    expect(await pending).toEqual({ exitCode: 0, stdout: "content\n", stderr: "warning\n", timedOut: false });
    expect(child.kills).toEqual([]);
  });

  it("closes stdin when there is no input and caps each stream on a character boundary", async () => {
    const child = scriptSpawn();
    const input = stdinText(child);
    const pending = defaultDockerRunner(["version"], { timeoutMs: 5_000, maxOutputBytes: 5 });
    expect(await input).toBe("");
    child.stdout.write("abcd");
    child.stdout.write("€uro and much more output that is dropped");
    child.stderr.write(Buffer.from("0123456789"));
    child.emit("close", 3, null);
    expect(await pending).toEqual({ exitCode: 3, stdout: "abcd", stderr: "01234", timedOut: false });
  });

  it("kills the CLI with SIGKILL at the time limit and reports a timeout", async () => {
    vi.useFakeTimers();
    const child = scriptSpawn();
    const pending = defaultDockerRunner(["exec", CONTAINER_ID, "sleep", "99"], {
      timeoutMs: 1_000,
      maxOutputBytes: 64,
    });
    vi.advanceTimersByTime(999);
    expect(child.kills).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(child.kills).toEqual(["SIGKILL"]);
    child.emit("close", null, "SIGKILL");
    expect(await pending).toEqual({ exitCode: null, stdout: "", stderr: "", timedOut: true });
  });

  it("kills the CLI and rejects with the reason when the signal aborts", async () => {
    vi.useFakeTimers();
    const reason = new Error("caller aborted");
    const controller = new AbortController();
    const child = scriptSpawn();
    const pending = defaultDockerRunner(["exec", CONTAINER_ID, "sleep", "99"], {
      timeoutMs: 60_000,
      signal: controller.signal,
      maxOutputBytes: 64,
    });
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(child.kills).toEqual(["SIGKILL"]);
    // A late close changes nothing and the timer is cleared.
    child.emit("close", null, "SIGKILL");
    vi.advanceTimersByTime(60_000);
    expect(child.kills).toEqual(["SIGKILL"]);
  });

  it("rejects without spawning when the signal is already aborted", async () => {
    const reason = new Error("already aborted");
    await expect(
      defaultDockerRunner(["version"], { timeoutMs: 1_000, signal: AbortSignal.abort(reason), maxOutputBytes: 64 }),
    ).rejects.toBe(reason);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("rejects with the spawn error (ENOENT) and when spawn throws", async () => {
    const child = scriptSpawn();
    const pending = defaultDockerRunner(["version"], { timeoutMs: 1_000, maxOutputBytes: 64 });
    const enoent = Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" });
    child.emit("error", enoent);
    await expect(pending).rejects.toBe(enoent);

    // The module mock throws when no child is scripted.
    await expect(defaultDockerRunner(["version"], { timeoutMs: 1_000, maxOutputBytes: 64 })).rejects.toThrow(
      "spawn is mocked in tests",
    );
  });

  it("survives a broken stdin pipe and still reports the exit code", async () => {
    const child = scriptSpawn();
    const pending = defaultDockerRunner(["exec", "-i", CONTAINER_ID, "tee", "/work/a.js"], {
      input: "x".repeat(10),
      timeoutMs: 1_000,
      maxOutputBytes: 64,
    });
    child.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    child.emit("close", 1, null);
    expect(await pending).toEqual({ exitCode: 1, stdout: "", stderr: "", timedOut: false });
  });
});
