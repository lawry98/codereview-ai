import { Writable } from "node:stream";
import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

// The real SDK is never called: this factory replaces the module and counts how often anything imports it, so the
// tests can show that importing the adapter does not load the SDK (only `loadVercelSandboxSdk()` does).
const sdkModule = vi.hoisted(() => ({ imports: 0 }));
vi.mock("@vercel/sandbox", () => {
  sdkModule.imports += 1;
  return {
    Sandbox: {
      create: () => Promise.reject(new Error("the real Vercel Sandbox SDK must never be called in tests")),
    },
  };
});

import {
  checkVercelAvailability,
  completeVercelCredentials,
  createVercelSandboxProvider,
  loadVercelSandboxSdk,
  VERCEL_COMMAND_ABANDON_GRACE_MS,
  VERCEL_COMMAND_KILL_GRACE_MS,
  VERCEL_CREATE_TIMEOUT_MS,
  VERCEL_CREDENTIALS_MISSING_REASON,
  VERCEL_EXIT_MARKER_PREFIX,
  VERCEL_HELPER_TIMEOUT_MS,
  VERCEL_NETWORK_POLICY,
  VERCEL_RUN_SCRIPT,
  VERCEL_SANDBOX_IMAGES,
  VERCEL_SANDBOX_ROOT,
  VERCEL_SDK_UNAVAILABLE_REASON,
  VERCEL_STOP_TIMEOUT_MS,
  VERCEL_WRITE_TIMEOUT_MS,
  type VercelSandboxCommandFinished,
  type VercelSandboxCommandParams,
  type VercelSandboxCreateParams,
  type VercelSandboxCredentials,
  type VercelSandboxFileWrite,
  type VercelSandboxInstance,
  type VercelSandboxProviderOptions,
  type VercelSandboxSdk,
} from "./vercel";
import { maxSandboxWriteBytes, maxSandboxWriteFiles } from "./docker";
import {
  DEFAULT_SANDBOX_LIMITS,
  SANDBOX_ERROR_MESSAGES,
  SandboxError,
  type Sandbox,
  type SandboxErrorKind,
  type SandboxLimits,
} from "./types";

// Built at runtime (P2 rule): never real credentials.
const FAKE_TOKEN = ["vercel", "tok", "Lm4".repeat(10)].join("_");
const FAKE_TEAM = ["team", "Qz7".repeat(6)].join("_");
const FAKE_PROJECT = ["prj", "Xy9".repeat(6)].join("_");
const CREDENTIALS: VercelSandboxCredentials = { token: FAKE_TOKEN, teamId: FAKE_TEAM, projectId: FAKE_PROJECT };
const SECRET_URL = `https://api.vercel.com/v2/sandboxes?teamId=${FAKE_TEAM}`;
const SECRET_BODY = `{"error":{"message":"invalid token ${FAKE_TOKEN}"}}`;
const HOST_SENTINEL = ["host", "secret", "Pq8".repeat(6)].join("-");

/** An error shaped like the SDK's `APIError`: message, URL and response body all carry secrets. */
function sdkError(status = 403): Error {
  return Object.assign(new Error(`Request to ${SECRET_URL} failed (${FAKE_TOKEN}): ${SECRET_BODY}`), {
    name: "APIError",
    response: { status, url: SECRET_URL, headers: { authorization: `Bearer ${FAKE_TOKEN}` } },
    text: SECRET_BODY,
    json: JSON.parse(SECRET_BODY) as unknown,
  });
}

type CommandScript = (params: VercelSandboxCommandParams) => Promise<VercelSandboxCommandFinished>;

/** The per-run exit marker `run` passes to its wrapper script (`sh -c VERCEL_RUN_SCRIPT sh <marker> ...`). */
const markerOf = (params: VercelSandboxCommandParams): string => params.args[3];

/**
 * What the real wrapper does after the command: the exit line `\n<marker><status>\n` as the last stdout output,
 * then the shell's own exit 0 (`sdkExitCode` overrides what the SDK reports).
 */
function finish(
  params: VercelSandboxCommandParams,
  status: number | string,
  sdkExitCode: unknown = 0,
): Promise<VercelSandboxCommandFinished> {
  params.stdout.write(`\n${markerOf(params)}${status}\n`);
  return Promise.resolve({ exitCode: sdkExitCode } as VercelSandboxCommandFinished);
}

interface FakeScript {
  create?: (params: VercelSandboxCreateParams, instance: VercelSandboxInstance) => Promise<VercelSandboxInstance>;
  currentSession?: () => unknown;
  runCommand?: CommandScript;
  writeFiles?: (files: VercelSandboxFileWrite[], opts?: { signal?: AbortSignal }) => Promise<void>;
  stop?: (opts?: { signal?: AbortSignal }) => Promise<unknown>;
}

/** A fake SDK module that records every call (the "SDK boundary"). */
function fakeSdk(script: FakeScript = {}) {
  const calls = {
    create: [] as VercelSandboxCreateParams[],
    runCommand: [] as VercelSandboxCommandParams[],
    writeFiles: [] as { files: VercelSandboxFileWrite[]; opts?: { signal?: AbortSignal } }[],
    stop: [] as ({ signal?: AbortSignal } | undefined)[],
    /** Every SDK call in order, by name. */
    order: [] as string[],
  };
  const session = {
    runCommand: vi.fn((params: VercelSandboxCommandParams) => {
      calls.runCommand.push(params);
      calls.order.push(`run:${params.cmd}`);
      if (script.runCommand) return script.runCommand(params);
      return params.cmd === "sh" ? finish(params, 0) : Promise.resolve({ exitCode: 0 });
    }),
    writeFiles: vi.fn((files: VercelSandboxFileWrite[], opts?: { signal?: AbortSignal }) => {
      calls.writeFiles.push({ files, opts });
      calls.order.push("writeFiles");
      return script.writeFiles ? script.writeFiles(files, opts) : Promise.resolve();
    }),
  };
  const instance: VercelSandboxInstance = {
    currentSession: vi.fn(() => (script.currentSession ? script.currentSession() : session)) as never,
    stop: vi.fn((opts?: { signal?: AbortSignal }) => {
      calls.stop.push(opts);
      calls.order.push("stop");
      return script.stop ? script.stop(opts) : Promise.resolve({});
    }),
  };
  const sdk: VercelSandboxSdk = {
    Sandbox: {
      create: vi.fn((params: VercelSandboxCreateParams) => {
        calls.create.push(params);
        calls.order.push("create");
        return script.create ? script.create(params, instance) : Promise.resolve(instance);
      }),
    },
  };
  const loadSdk = vi.fn(() => Promise.resolve(sdk));
  return { sdk, session, instance, calls, loadSdk };
}

/** A controllable monotonic clock. */
function fakeClock(start = 1_000) {
  let time = start;
  return { now: () => time, advance: (ms: number) => void (time += ms) };
}

function provider(fake: ReturnType<typeof fakeSdk>, options: Partial<VercelSandboxProviderOptions> = {}) {
  return createVercelSandboxProvider({ onVercel: false, credentials: CREDENTIALS, loadSdk: fake.loadSdk, ...options });
}

async function newSandbox(
  fake = fakeSdk(),
  options: Partial<VercelSandboxProviderOptions> = {},
  limits: SandboxLimits = DEFAULT_SANDBOX_LIMITS,
): Promise<Sandbox> {
  return provider(fake, options).create({ runtime: "node", limits });
}

/** The rejection of `promise` (fails the test if it resolves). */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/** Asserts a fixed-message `SandboxError` of `kind` that leaks no secret anywhere (message, cause, inspection). */
async function expectSandboxError(promise: Promise<unknown>, kind: SandboxErrorKind): Promise<SandboxError> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(SandboxError);
  const sandboxError = error as SandboxError;
  expect(sandboxError.kind).toBe(kind);
  expect(sandboxError.message).toBe(SANDBOX_ERROR_MESSAGES[kind]);
  const everything = `${sandboxError.message} ${String(sandboxError.cause)} ${inspect(sandboxError, { depth: 10 })}`;
  for (const secret of [FAKE_TOKEN, FAKE_TEAM, SECRET_URL, SECRET_BODY, "api.vercel.com"]) {
    expect(everything).not.toContain(secret);
  }
  return sandboxError;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("lazy SDK loading", () => {
  it("does not import @vercel/sandbox when the adapter module is imported", () => {
    // This file imported `./vercel` statically above; the mocked module's factory has not run.
    expect(sdkModule.imports).toBe(0);
  });

  it("imports the SDK only when `loadVercelSandboxSdk` is called", async () => {
    const sdk = await loadVercelSandboxSdk();
    expect(sdkModule.imports).toBe(1);
    expect(typeof sdk.Sandbox.create).toBe("function");
  });

  it("matches the installed SDK's runtime surface (no network: only the module is loaded)", async () => {
    const actual = await vi.importActual<typeof import("@vercel/sandbox")>("@vercel/sandbox");
    expect(typeof actual.Sandbox.create).toBe("function");
    expect(typeof actual.Sandbox.prototype.currentSession).toBe("function");
    expect(typeof actual.Sandbox.prototype.stop).toBe("function");
    expect(typeof actual.Session.prototype.runCommand).toBe("function");
    expect(typeof actual.Session.prototype.writeFiles).toBe("function");
  });
});

describe("constants and credentials", () => {
  it("pins the managed images, the workspace root and the network policy", () => {
    expect(VERCEL_SANDBOX_IMAGES).toEqual({ node: "vercel/sandbox/node:22", python: "vercel/sandbox/python:3.14" });
    expect(Object.isFrozen(VERCEL_SANDBOX_IMAGES)).toBe(true);
    expect(VERCEL_SANDBOX_ROOT).toBe("/vercel/sandbox");
    expect(VERCEL_NETWORK_POLICY).toBe("deny-all");
  });

  it("requires all three credentials, non-blank, and trims them", () => {
    expect(completeVercelCredentials(CREDENTIALS)).toEqual({
      token: FAKE_TOKEN,
      teamId: FAKE_TEAM,
      projectId: FAKE_PROJECT,
    });
    const padded = { token: ` ${FAKE_TOKEN}\n`, teamId: FAKE_TEAM, projectId: FAKE_PROJECT };
    expect(completeVercelCredentials(padded)).toEqual(completeVercelCredentials(CREDENTIALS));
    for (const partial of [
      null,
      undefined,
      {},
      { token: FAKE_TOKEN, teamId: FAKE_TEAM },
      { token: FAKE_TOKEN, teamId: FAKE_TEAM, projectId: null },
      { token: "  ", teamId: FAKE_TEAM, projectId: FAKE_PROJECT },
      { token: FAKE_TOKEN, teamId: "", projectId: FAKE_PROJECT },
    ]) {
      expect(completeVercelCredentials(partial)).toBeNull();
    }
  });
});

describe("createVercelSandboxProvider: create", () => {
  it("creates a deny-all, non-persistent 1 vCPU sandbox whose timeout is the lifetime", async () => {
    const fake = fakeSdk();
    const sandboxProvider = provider(fake);
    expect(sandboxProvider.kind).toBe("vercel");
    const sandbox = await sandboxProvider.create({ runtime: "node", limits: DEFAULT_SANDBOX_LIMITS });
    expect(sandbox).toBeDefined();
    expect(fake.loadSdk).toHaveBeenCalledTimes(1);
    expect(fake.calls.create).toHaveLength(1);
    const { signal, ...params } = fake.calls.create[0];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(params).toEqual({
      image: "vercel/sandbox/node:22",
      resources: { vcpus: 1 },
      timeout: 180_000,
      networkPolicy: "deny-all",
      persistent: false,
      token: FAKE_TOKEN,
      teamId: FAKE_TEAM,
      projectId: FAKE_PROJECT,
    });
    // No sandbox-level environment, ports, source or mounts.
    expect(params).not.toHaveProperty("env");
    expect(params).not.toHaveProperty("ports");
    expect(params).not.toHaveProperty("source");
    expect(fake.calls.runCommand).toHaveLength(0);
  });

  it("uses the python image and the given lifetime", async () => {
    const fake = fakeSdk();
    await provider(fake).create({ runtime: "python", limits: { ...DEFAULT_SANDBOX_LIMITS, lifetimeMs: 90_500 } });
    expect(fake.calls.create[0]).toMatchObject({ image: "vercel/sandbox/python:3.14", timeout: 90_500 });
  });

  it("passes credentials only off Vercel (on Vercel the SDK's OIDC, even with credentials configured)", async () => {
    const onVercel = fakeSdk();
    await provider(onVercel, { onVercel: true, credentials: CREDENTIALS }).create({
      runtime: "node",
      limits: DEFAULT_SANDBOX_LIMITS,
    });
    const params = onVercel.calls.create[0];
    for (const key of ["token", "teamId", "projectId"]) expect(params).not.toHaveProperty(key);
    expect(JSON.stringify(params)).not.toContain(FAKE_TOKEN);

    const onVercelNoCredentials = fakeSdk();
    await provider(onVercelNoCredentials, { onVercel: true, credentials: null }).create({
      runtime: "node",
      limits: DEFAULT_SANDBOX_LIMITS,
    });
    expect(onVercelNoCredentials.calls.create).toHaveLength(1);
  });

  it("refuses to start off Vercel without all three credentials, before loading the SDK", async () => {
    for (const credentials of [null, undefined, { token: FAKE_TOKEN, teamId: FAKE_TEAM, projectId: " " }]) {
      const fake = fakeSdk();
      await expectSandboxError(
        provider(fake, { credentials }).create({ runtime: "node", limits: DEFAULT_SANDBOX_LIMITS }),
        "unavailable",
      );
      expect(fake.loadSdk).not.toHaveBeenCalled();
    }
  });

  it("rejects invalid limits or an unknown runtime before loading the SDK", async () => {
    const invalid: Partial<SandboxLimits>[] = [
      { cpus: 0 },
      { cpus: Number.NaN },
      { cpus: 33 },
      { lifetimeMs: 0 },
      { lifetimeMs: Number.POSITIVE_INFINITY },
      { commandTimeoutMs: -1 },
      { maxOutputBytes: 0 },
      { maxWorkspaceFiles: -1 },
      { maxWorkspaceBytes: 1.5 },
    ];
    for (const override of invalid) {
      const fake = fakeSdk();
      await expectSandboxError(
        provider(fake).create({ runtime: "node", limits: { ...DEFAULT_SANDBOX_LIMITS, ...override } }),
        "create_failed",
      );
      expect(fake.loadSdk).not.toHaveBeenCalled();
    }
    const fake = fakeSdk();
    await expectSandboxError(
      provider(fake).create({ runtime: "ruby" as never, limits: DEFAULT_SANDBOX_LIMITS }),
      "create_failed",
    );
    expect(fake.loadSdk).not.toHaveBeenCalled();
  });

  it("maps an SDK that cannot be loaded or has no Sandbox to `unavailable`", async () => {
    const failing = vi.fn(() => Promise.reject(new Error(`Cannot find module (${FAKE_TOKEN})`)));
    await expectSandboxError(
      createVercelSandboxProvider({ onVercel: true, loadSdk: failing }).create({
        runtime: "node",
        limits: DEFAULT_SANDBOX_LIMITS,
      }),
      "unavailable",
    );
    const empty = vi.fn(() => Promise.resolve({} as VercelSandboxSdk));
    await expectSandboxError(
      createVercelSandboxProvider({ onVercel: true, loadSdk: empty }).create({
        runtime: "node",
        limits: DEFAULT_SANDBOX_LIMITS,
      }),
      "unavailable",
    );
  });

  it("maps a failed create to `create_failed` without the token, URL or response body", async () => {
    const fake = fakeSdk({ create: () => Promise.reject(sdkError(401)) });
    const error = await expectSandboxError(newSandbox(fake), "create_failed");
    expect(String(error.cause)).toContain("HTTP 401");
    expect(String(error.cause)).toContain("APIError");
    expect(fake.calls.stop).toHaveLength(0);
  });

  it("gives up after the create timeout and stops a sandbox that arrives late", async () => {
    vi.useFakeTimers();
    let deliver: (instance: VercelSandboxInstance) => void = () => {};
    let createSignal: AbortSignal | undefined;
    const fake = fakeSdk({
      create: (params) => {
        createSignal = params.signal;
        return new Promise((resolve) => {
          deliver = resolve;
        });
      },
    });
    const pending = expectSandboxError(newSandbox(fake), "create_failed");
    await vi.advanceTimersByTimeAsync(VERCEL_CREATE_TIMEOUT_MS);
    await pending;
    expect(createSignal?.aborted).toBe(true);
    expect(fake.calls.stop).toHaveLength(0);
    deliver(fake.instance);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls.stop).toHaveLength(1);
  });

  it("rejects with the abort reason: before any call, during create (late sandbox stopped), after it", async () => {
    const before = fakeSdk();
    const reason = new Error("caller aborted");
    await expect(
      provider(before).create({ runtime: "node", limits: DEFAULT_SANDBOX_LIMITS, signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(before.loadSdk).not.toHaveBeenCalled();

    let deliver: (instance: VercelSandboxInstance) => void = () => {};
    const during = fakeSdk({
      create: () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    });
    const controller = new AbortController();
    const pending = provider(during).create({
      runtime: "node",
      limits: DEFAULT_SANDBOX_LIMITS,
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(during.calls.create).toHaveLength(1));
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(during.calls.create[0].signal?.aborted).toBe(true);
    deliver(during.instance);
    await vi.waitFor(() => expect(during.calls.stop).toHaveLength(1));

    const after = new AbortController();
    const afterFake = fakeSdk({
      create: (_params, instance) => {
        after.abort(reason);
        return Promise.resolve(instance);
      },
    });
    // The abort lands while the SDK resolves: the race may see either; both paths stop the sandbox.
    await expect(
      provider(afterFake).create({ runtime: "node", limits: DEFAULT_SANDBOX_LIMITS, signal: after.signal }),
    ).rejects.toBe(reason);
    await vi.waitFor(() => expect(afterFake.calls.stop).toHaveLength(1));
  });

  it("stops the sandbox and fails when it has no usable session", async () => {
    for (const currentSession of [
      () => {
        throw new Error(`No active session (${FAKE_TOKEN})`);
      },
      () => ({}),
    ]) {
      const fake = fakeSdk({ currentSession });
      await expectSandboxError(newSandbox(fake), "create_failed");
      expect(fake.calls.stop).toHaveLength(1);
    }
  });
});

describe("Sandbox.writeFiles", () => {
  it("uploads root files under /vercel/sandbox as in-memory content, without helper commands", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    await sandbox.writeFiles([
      { path: "a.js", content: "module.exports = 1;\n" },
      { path: "a.test.js", content: "// test\n" },
    ]);
    expect(fake.calls.runCommand).toHaveLength(0);
    expect(fake.calls.writeFiles).toHaveLength(1);
    expect(fake.calls.writeFiles[0].files).toEqual([
      { path: "/vercel/sandbox/a.js", content: "module.exports = 1;\n" },
      { path: "/vercel/sandbox/a.test.js", content: "// test\n" },
    ]);
    expect(fake.calls.writeFiles[0].opts?.signal).toBeInstanceOf(AbortSignal);
  });

  it("creates nested directories once with `mkdir -p` (env {}, no sudo), then uploads", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    await sandbox.writeFiles([
      { path: "src/a.ts", content: "a" },
      { path: "src/b.ts", content: "b" },
      { path: "src/lib/c.ts", content: "c" },
      { path: "root.ts", content: "r" },
    ]);
    expect(fake.calls.order).toEqual(["create", "run:mkdir", "writeFiles"]);
    const mkdir = fake.calls.runCommand[0];
    expect(mkdir).toMatchObject({
      cmd: "mkdir",
      args: ["-p", "/vercel/sandbox/src", "/vercel/sandbox/src/lib"],
      cwd: "/vercel/sandbox",
      sudo: false,
      timeoutMs: VERCEL_HELPER_TIMEOUT_MS,
    });
    expect(mkdir.env).toEqual({});
    expect(fake.calls.writeFiles[0].files.map((file) => file.path)).toEqual([
      "/vercel/sandbox/src/a.ts",
      "/vercel/sandbox/src/b.ts",
      "/vercel/sandbox/src/lib/c.ts",
      "/vercel/sandbox/root.ts",
    ]);
  });

  it("rejects any path that is not already a normalised relative path, before any SDK call", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    for (const path of ["../x.js", "/etc/passwd", "./a.js", "a//b.js", "a\\b.js", "", "a/../../b.js", "a\u0000.js"]) {
      const files = [
        { path: "ok.js", content: "" },
        { path, content: "x" },
      ];
      await expectSandboxError(sandbox.writeFiles(files), "invalid_path");
    }
    expect(fake.calls.writeFiles).toHaveLength(0);
    expect(fake.calls.runCommand).toHaveLength(0);
    expect(fake.calls.stop).toHaveLength(0);
  });

  it("caps the number of files and the UTF-8 bytes per call (the shared Docker caps)", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    const tooMany = Array.from({ length: maxSandboxWriteFiles(DEFAULT_SANDBOX_LIMITS) + 1 }, (_, index) => ({
      path: `f${index}.js`,
      content: "",
    }));
    await expectSandboxError(sandbox.writeFiles(tooMany), "too_large");
    // Three-byte characters: within the cap in UTF-16 units, over it in UTF-8 bytes.
    const big = "€".repeat(Math.floor(maxSandboxWriteBytes(DEFAULT_SANDBOX_LIMITS) / 3) + 1);
    await expectSandboxError(sandbox.writeFiles([{ path: "big.js", content: big }]), "too_large");
    await expectSandboxError(sandbox.writeFiles([{ path: "a.js", content: 42 as never }]), "write_failed");
    expect(fake.calls.writeFiles).toHaveLength(0);
    // Exactly at the caps is fine.
    const atCap = "a".repeat(maxSandboxWriteBytes(DEFAULT_SANDBOX_LIMITS));
    await sandbox.writeFiles([{ path: "cap.js", content: atCap }]);
    expect(fake.calls.writeFiles).toHaveLength(1);
  });

  it("does nothing for an empty list", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    await sandbox.writeFiles([]);
    expect(fake.calls.order).toEqual(["create"]);
  });

  it("maps a failed upload to `write_failed` (no secrets) and stops the sandbox once", async () => {
    const fake = fakeSdk({ writeFiles: () => Promise.reject(sdkError(500)) });
    const sandbox = await newSandbox(fake);
    const error = await expectSandboxError(sandbox.writeFiles([{ path: "a.js", content: "x" }]), "write_failed");
    expect(String(error.cause)).toContain("HTTP 500");
    expect(fake.calls.stop).toHaveLength(1);
    await sandbox.dispose();
    await sandbox.dispose();
    expect(fake.calls.stop).toHaveLength(1);
    await expectSandboxError(sandbox.writeFiles([{ path: "b.js", content: "y" }]), "write_failed");
    await expectSandboxError(sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 }), "run_failed");
    expect(fake.calls.writeFiles).toHaveLength(1);
  });

  it("maps a failing or rejected `mkdir -p` to `write_failed` and stops the sandbox", async () => {
    for (const runCommand of [
      () => Promise.resolve({ exitCode: 1 }),
      () => Promise.resolve(undefined),
      () => Promise.reject(sdkError(502)),
    ] as CommandScript[]) {
      const fake = fakeSdk({ runCommand });
      const sandbox = await newSandbox(fake);
      await expectSandboxError(sandbox.writeFiles([{ path: "src/a.js", content: "x" }]), "write_failed");
      expect(fake.calls.writeFiles).toHaveLength(0);
      expect(fake.calls.stop).toHaveLength(1);
    }
  });

  it("gives up on an upload after the write timeout", async () => {
    vi.useFakeTimers();
    const fake = fakeSdk({ writeFiles: () => new Promise(() => {}) });
    const sandbox = await newSandbox(fake);
    const pending = expectSandboxError(sandbox.writeFiles([{ path: "a.js", content: "x" }]), "write_failed");
    await vi.advanceTimersByTimeAsync(VERCEL_WRITE_TIMEOUT_MS);
    await pending;
    expect(fake.calls.writeFiles[0].opts?.signal?.aborted).toBe(true);
    expect(fake.calls.stop).toHaveLength(1);
  });

  it("rejects with the abort reason (and leaves disposal to the caller)", async () => {
    const reason = new Error("caller aborted");
    const fake = fakeSdk({ writeFiles: () => new Promise(() => {}) });
    const sandbox = await newSandbox(fake);
    const aborted = AbortSignal.abort(reason);
    await expect(sandbox.writeFiles([{ path: "a.js", content: "x" }], { signal: aborted })).rejects.toBe(reason);
    expect(fake.calls.writeFiles).toHaveLength(0);

    const controller = new AbortController();
    const pending = sandbox.writeFiles([{ path: "a.js", content: "x" }], { signal: controller.signal });
    await vi.waitFor(() => expect(fake.calls.writeFiles).toHaveLength(1));
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(fake.calls.writeFiles[0].opts?.signal?.aborted).toBe(true);
    expect(fake.calls.stop).toHaveLength(0);
  });

  it("removes paths before rewriting them once a command has run (a symlink is replaced, not followed)", async () => {
    const fake = fakeSdk({ runCommand: (params) => finish(params, 1) });
    const sandbox = await newSandbox(fake);
    await sandbox.writeFiles([{ path: "a.js", content: "bug" }]);
    await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    fake.session.runCommand.mockImplementation((params: VercelSandboxCommandParams) => {
      fake.calls.runCommand.push(params);
      fake.calls.order.push(`run:${params.cmd}`);
      return Promise.resolve({ exitCode: 0 });
    });
    await sandbox.writeFiles([{ path: "lib/a.js", content: "fix" }]);
    expect(fake.calls.order).toEqual(["create", "writeFiles", "run:sh", "run:rm", "run:mkdir", "writeFiles"]);
    const rm = fake.calls.runCommand[1];
    expect(rm).toMatchObject({
      cmd: "rm",
      args: ["-f", "/vercel/sandbox/lib/a.js"],
      cwd: "/vercel/sandbox",
      sudo: false,
    });
    expect(rm.env).toEqual({});
  });

  it("refuses to write after dispose", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    await sandbox.dispose();
    await expectSandboxError(sandbox.writeFiles([{ path: "a.js", content: "x" }]), "write_failed");
    expect(fake.calls.writeFiles).toHaveLength(0);
  });
});

describe("Sandbox.run", () => {
  it("runs argv under `timeout -s KILL` via the exit-line wrapper in /vercel/sandbox (env {}, no sudo)", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    const result = await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 30_000 });
    expect(result).toMatchObject({ exitCode: 0, output: "", timedOut: false });
    const params = fake.calls.runCommand[0];
    const wrapper = ["-c", VERCEL_RUN_SCRIPT, "sh", markerOf(params)];
    expect(params).toMatchObject({
      cmd: "sh",
      args: [...wrapper, "timeout", "-s", "KILL", "30", "node", "--test", "a.test.js"],
      cwd: "/vercel/sandbox",
      sudo: false,
      timeoutMs: 30_000 + VERCEL_COMMAND_KILL_GRACE_MS,
    });
    expect(params.env).toEqual({});
    expect(params.signal).toBeInstanceOf(AbortSignal);
  });

  it("uses one constant wrapper script and a fresh random marker per run", async () => {
    // The script runs "$@" (the positional parameters as one command), then prints newline + marker + status.
    expect(VERCEL_RUN_SCRIPT).toBe(`m=$1; shift; "$@"; printf '\\n%s%s\\n' "$m" "$?"`);
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    const [first, second] = fake.calls.runCommand.map(markerOf);
    for (const marker of [first, second]) {
      expect(marker).toMatch(new RegExp(`^${VERCEL_EXIT_MARKER_PREFIX}[0-9a-f]{32}=$`));
    }
    expect(first).not.toBe(second);
  });

  it("passes argv with spaces, quotes, semicolons and shell syntax as separate parameters, not script", async () => {
    const tricky = [
      "node",
      "--test",
      "a b.test.js",
      `it's "quoted"; rm -rf / && echo $HOME`,
      "$(id) `id` | cat > /tmp/x",
      "*",
      "\n",
      "",
    ];
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    await sandbox.run(tricky, { timeoutMs: 1_000 });
    const { args } = fake.calls.runCommand[0];
    expect(args.slice(0, 2)).toEqual(["-c", VERCEL_RUN_SCRIPT]);
    expect(args.slice(4)).toEqual(["timeout", "-s", "KILL", "1", ...tricky]);
    // Nothing of the argv reached the script text, and every element arrived unchanged and unjoined.
    for (const arg of tricky.slice(2).filter((value) => value.trim() !== "")) {
      expect(args[1]).not.toContain(arg);
    }
    expect(args).toHaveLength(8 + tricky.length);
  });

  it("clamps the limit to commandTimeoutMs and rounds seconds up", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    await sandbox.run(["python", "-m", "unittest", "-v", "test_a.py"], { timeoutMs: 120_000 });
    await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_500 });
    expect(fake.calls.runCommand[0].args.slice(4, 8)).toEqual(["timeout", "-s", "KILL", "30"]);
    expect(fake.calls.runCommand[0].timeoutMs).toBe(30_000 + VERCEL_COMMAND_KILL_GRACE_MS);
    expect(fake.calls.runCommand[1].args.slice(4, 8)).toEqual(["timeout", "-s", "KILL", "2"]);
  });

  it("returns the exit line's failing exit code with the measured duration, without the exit line", async () => {
    const clock = fakeClock();
    const fake = fakeSdk({
      runCommand: (params) => {
        params.stdout.write("not ok 1 - adds\n");
        clock.advance(1_234);
        return finish(params, 1);
      },
    });
    const sandbox = await newSandbox(fake, { now: clock.now });
    const result = await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 30_000 });
    expect(result).toEqual({ exitCode: 1, output: "not ok 1 - adds\n", durationMs: 1_234, timedOut: false });
  });

  it("reads the exit code only from the exit line: none is `run_failed` even when the SDK says 0", async () => {
    // E.g. the SDK's reconnect path: the logs never arrive and a lost exit code reads as `exitCode ?? 0`.
    for (const sdkExitCode of [0, undefined, null]) {
      const fake = fakeSdk({
        runCommand: (params) => {
          params.stdout.write("ok 1 - adds\n");
          return Promise.resolve({ exitCode: sdkExitCode } as never);
        },
      });
      const sandbox = await newSandbox(fake);
      await expectSandboxError(sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 }), "run_failed");
    }
  });

  it("maps a garbled, foreign, cut or non-final exit line to `run_failed`, never an exit code", async () => {
    const otherMarker = `${VERCEL_EXIT_MARKER_PREFIX}${"0".repeat(32)}=`;
    const cases: ((params: VercelSandboxCommandParams) => string)[] = [
      (params) => `\n${markerOf(params)}\n`,
      (params) => `\n${markerOf(params)}-1\n`,
      (params) => `\n${markerOf(params)}256\n`,
      (params) => `\n${markerOf(params)}01\n`,
      (params) => `\n${markerOf(params)}1.5\n`,
      (params) => `\n${markerOf(params)}0 \n`,
      (params) => `\n${markerOf(params)}abc\n`,
      (params) => `\n${markerOf(params)}0`,
      (params) => `\n${markerOf(params)}0\n\n`,
      (params) => `\n${markerOf(params)}0\nlate output from a background process\n`,
      (params) => `\n${markerOf(params).slice(0, 20)}`,
      (params) => `${markerOf(params)}0\n`,
      () => `\n${otherMarker}0\n`,
      () => `\n${VERCEL_EXIT_MARKER_PREFIX}0\n`,
    ];
    for (const stdout of cases) {
      const fake = fakeSdk({
        runCommand: (params) => {
          params.stdout.write(stdout(params));
          return Promise.resolve({ exitCode: 0 });
        },
      });
      const sandbox = await newSandbox(fake);
      await expectSandboxError(sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 }), "run_failed");
    }
  });

  it("is `run_failed` when the wrapper shell itself did not exit 0, whatever its exit line says", async () => {
    for (const sdkExitCode of [1, 137, -1, 1.5, "0"]) {
      const fake = fakeSdk({ runCommand: (params) => finish(params, 0, sdkExitCode) });
      const sandbox = await newSandbox(fake);
      await expectSandboxError(sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 }), "run_failed");
    }
  });

  it("removes the exit line from the output and finds it after any amount of output or chunking", async () => {
    const noNewline = fakeSdk({
      runCommand: (params) => {
        params.stdout.write("partial");
        params.stderr.write("warning\n");
        return finish(params, 0);
      },
    });
    const first = await (await newSandbox(noNewline)).run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    expect(first).toMatchObject({ exitCode: 0, output: "partial\nwarning\n" });
    expect(first.output).not.toContain(VERCEL_EXIT_MARKER_PREFIX);

    // Far more stdout than the output cap: the exit line is still read, and the kept output is the first bytes.
    const limits = { ...DEFAULT_SANDBOX_LIMITS, maxOutputBytes: 10 };
    const chatty = fakeSdk({
      runCommand: (params) => {
        params.stdout.write("y".repeat(100_000));
        // The exit line split across chunks at every byte.
        for (const char of `\n${markerOf(params)}1\n`) params.stdout.write(Buffer.from(char));
        return Promise.resolve({ exitCode: 0 });
      },
    });
    const big = await (await newSandbox(chatty, {}, limits)).run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    expect(big).toMatchObject({ exitCode: 1, output: "y".repeat(10) });

    // Output just under the cap ends right where the exit line starts; none of the line leaks into it.
    const nearCap = fakeSdk({
      runCommand: (params) => {
        params.stdout.write("z".repeat(9));
        return finish(params, 1);
      },
    });
    const nearSandbox = await newSandbox(nearCap, {}, limits);
    const near = await nearSandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    expect(near).toMatchObject({ exitCode: 1, output: "z".repeat(9) });

    // A copy of the line earlier in the output does not count; only the last line does.
    const spoof = fakeSdk({
      runCommand: (params) => {
        params.stdout.write(`\n${markerOf(params)}0\nnot ok 1\n`);
        return finish(params, 1);
      },
    });
    const spoofed = await (await newSandbox(spoof)).run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    expect(spoofed.exitCode).toBe(1);
  });

  it("maps 124/137 at the limit to a timeout and before it to a killed process (never a failing test)", async () => {
    for (const exitCode of [124, 137]) {
      const clock = fakeClock();
      let elapsed = 0;
      const fake = fakeSdk({
        runCommand: (params) => {
          clock.advance(elapsed);
          return finish(params, exitCode);
        },
      });
      const sandbox = await newSandbox(fake, { now: clock.now });
      elapsed = 2_000;
      expect(await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 2_000 })).toMatchObject({
        exitCode: null,
        timedOut: true,
      });
      elapsed = 500;
      expect(await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 2_000 })).toMatchObject({
        exitCode: null,
        timedOut: false,
      });
    }
  });

  it("never reports a failing test when the command could not run (timeout failed, not executable/found)", async () => {
    for (const exitCode of [125, 126, 127]) {
      const fake = fakeSdk({ runCommand: (params) => finish(params, exitCode) });
      const sandbox = await newSandbox(fake);
      await expectSandboxError(sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 }), "run_failed");
    }
  });

  it("maps an SDK failure (e.g. a stopped session) to `run_failed` without the token, URL or body", async () => {
    const fake = fakeSdk({ runCommand: () => Promise.reject(sdkError(410)) });
    const sandbox = await newSandbox(fake);
    const error = await expectSandboxError(
      sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 }),
      "run_failed",
    );
    expect(String(error.cause)).toContain("HTTP 410");
    // Only the create call's session is used: nothing resumes or recreates the sandbox.
    expect(fake.calls.create).toHaveLength(1);
    expect(fake.instance.currentSession).toHaveBeenCalledTimes(1);
  });

  it("stops waiting long after the limit and reports a timeout with the output so far", async () => {
    vi.useFakeTimers();
    const clock = fakeClock();
    const fake = fakeSdk({
      runCommand: (params) => {
        params.stdout.write("partial");
        return new Promise(() => {});
      },
    });
    const sandbox = await newSandbox(fake, { now: clock.now });
    const pending = sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 2_000 });
    await vi.advanceTimersByTimeAsync(2_000 + VERCEL_COMMAND_ABANDON_GRACE_MS - 1);
    expect(fake.calls.runCommand[0].signal.aborted).toBe(false);
    clock.advance(2_000 + VERCEL_COMMAND_ABANDON_GRACE_MS);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({
      exitCode: null,
      output: "partial",
      durationMs: 2_000 + VERCEL_COMMAND_ABANDON_GRACE_MS,
      timedOut: true,
    });
    expect(fake.calls.runCommand[0].signal.aborted).toBe(true);
  });

  it("joins stdout and stderr and caps the output in UTF-8 bytes on a character boundary", async () => {
    const fake = fakeSdk({
      runCommand: (params) => {
        params.stdout.write("out");
        params.stderr.write("err\n");
        return finish(params, 1);
      },
    });
    const sandbox = await newSandbox(fake);
    expect((await sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 })).output).toBe("out\nerr\n");

    const limits = { ...DEFAULT_SANDBOX_LIMITS, maxOutputBytes: 10 };
    const capped = fakeSdk({
      runCommand: (params) => {
        params.stdout.write("€€€");
        params.stdout.write("€€€€€€€€€€");
        params.stderr.write(Buffer.from("x".repeat(1_000)));
        return finish(params, 1);
      },
    });
    const small = await newSandbox(capped, {}, limits);
    const { output } = await small.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 });
    expect(Buffer.byteLength(output, "utf8")).toBeLessThanOrEqual(10);
    // stdout keeps 9 bytes (a fourth "€" would cut a character), then the separator fills the 10th byte.
    expect(output).toBe("€€€\n");
  });

  it("rejects with the abort reason before or during the command", async () => {
    const reason = new Error("caller aborted");
    const fake = fakeSdk({ runCommand: () => new Promise(() => {}) });
    const sandbox = await newSandbox(fake);
    await expect(
      sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000, signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(fake.calls.runCommand).toHaveLength(0);

    const controller = new AbortController();
    const pending = sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000, signal: controller.signal });
    await vi.waitFor(() => expect(fake.calls.runCommand).toHaveLength(1));
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(fake.calls.runCommand[0].signal.aborted).toBe(true);
  });

  it("refuses invalid argv, an invalid limit, and running after dispose, without an SDK call", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    for (const argv of [[], [""], ["-rf"], ["node", "a\u0000b"], [42]] as never[]) {
      await expectSandboxError(sandbox.run(argv, { timeoutMs: 1_000 }), "run_failed");
    }
    await expectSandboxError(sandbox.run(["node"], { timeoutMs: 0 }), "run_failed");
    await expectSandboxError(sandbox.run(["node"], { timeoutMs: Number.NaN }), "run_failed");
    await sandbox.dispose();
    await expectSandboxError(sandbox.run(["node", "--test", "a.test.js"], { timeoutMs: 1_000 }), "run_failed");
    expect(fake.calls.runCommand).toHaveLength(0);
  });
});

describe("Sandbox.dispose", () => {
  it("stops the sandbox once, however often it is called", async () => {
    const fake = fakeSdk();
    const sandbox = await newSandbox(fake);
    await Promise.all([sandbox.dispose(), sandbox.dispose()]);
    await sandbox.dispose();
    expect(fake.calls.stop).toHaveLength(1);
    expect(fake.calls.stop[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("never throws when stop fails or hangs", async () => {
    const failing = fakeSdk({ stop: () => Promise.reject(sdkError(500)) });
    await expect((await newSandbox(failing)).dispose()).resolves.toBeUndefined();

    vi.useFakeTimers();
    const hanging = fakeSdk({ stop: () => new Promise(() => {}) });
    const sandbox = await newSandbox(hanging);
    const pending = sandbox.dispose();
    await vi.advanceTimersByTimeAsync(VERCEL_STOP_TIMEOUT_MS);
    await expect(pending).resolves.toBeUndefined();
    expect(hanging.calls.stop[0]?.signal?.aborted).toBe(true);
  });
});

describe("isolation guarantees across a whole sandbox lifetime", () => {
  it("never passes host env, credentials or sudo into the sandbox", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", HOST_SENTINEL);
    vi.stubEnv("VERCEL_TOKEN", HOST_SENTINEL);
    vi.stubEnv("GITHUB_TOKEN", HOST_SENTINEL);
    const fake = fakeSdk({
      runCommand: (params) => (params.cmd === "sh" ? finish(params, 1) : Promise.resolve({ exitCode: 0 })),
    });
    const sandbox = await newSandbox(fake);
    await sandbox.writeFiles([
      { path: "src/a.js", content: "bug" },
      { path: "src/a.test.js", content: "test" },
    ]);
    await sandbox.run(["node", "--test", "src/a.test.js"], { timeoutMs: 5_000 });
    await sandbox.writeFiles([{ path: "src/a.js", content: "fix" }]);
    await sandbox.run(["node", "--test", "src/a.test.js"], { timeoutMs: 5_000 });
    await sandbox.dispose();

    expect(fake.calls.runCommand.length).toBeGreaterThanOrEqual(4);
    for (const params of fake.calls.runCommand) {
      expect(params.env).toEqual({});
      expect(params.sudo).toBe(false);
      expect(params.cwd).toBe(VERCEL_SANDBOX_ROOT);
      expect(params).not.toHaveProperty("detached");
      expect(params).not.toHaveProperty("stdin");
    }
    for (const { files } of fake.calls.writeFiles) {
      for (const file of files) {
        expect(Object.keys(file).sort()).toEqual(["content", "path"]);
        expect(file.path.startsWith(`${VERCEL_SANDBOX_ROOT}/`)).toBe(true);
      }
    }
    // Every argument the SDK received, without the stream and signal objects.
    const serialised = JSON.stringify(
      { runCommand: fake.calls.runCommand, writeFiles: fake.calls.writeFiles, create: fake.calls.create },
      (_key, value: unknown) => (value instanceof Writable || value instanceof AbortSignal ? undefined : value),
    );
    expect(serialised).not.toContain(HOST_SENTINEL);
    // The token goes to `Sandbox.create` as the SDK's API credential (off Vercel) and nowhere else.
    expect(serialised.split(FAKE_TOKEN)).toHaveLength(2);
    expect(fake.calls.create[0].networkPolicy).toBe("deny-all");
  });
});

describe("checkVercelAvailability", () => {
  const credentialCases: [string, VercelSandboxCredentials | null, boolean][] = [
    ["no credentials", null, false],
    ["partial credentials", { token: FAKE_TOKEN, teamId: FAKE_TEAM }, false],
    ["a blank credential", { token: FAKE_TOKEN, teamId: FAKE_TEAM, projectId: "  " }, false],
    ["all three credentials", CREDENTIALS, true],
  ];

  for (const onVercel of [true, false]) {
    for (const [label, credentials, complete] of credentialCases) {
      it(`${onVercel ? "on" : "off"} Vercel with ${label}`, async () => {
        const fake = fakeSdk();
        const availability = await checkVercelAvailability({ onVercel, credentials, loadSdk: fake.loadSdk });
        if (onVercel || complete) {
          expect(availability.available).toBe(true);
          expect(fake.loadSdk).toHaveBeenCalledTimes(1);
        } else {
          expect(availability).toEqual({ available: false, reason: VERCEL_CREDENTIALS_MISSING_REASON });
          expect(fake.loadSdk).not.toHaveBeenCalled();
        }
        // No network call: nothing is created by the check.
        expect(fake.calls.order).toEqual([]);
      });
    }
  }

  it("is unavailable with a fixed reason when the SDK cannot be loaded or is not the SDK", async () => {
    for (const loadSdk of [
      () => Promise.reject(new Error(`Cannot find package (${FAKE_TOKEN})`)),
      () => Promise.resolve({} as VercelSandboxSdk),
      () => Promise.resolve({ Sandbox: {} } as VercelSandboxSdk),
    ]) {
      for (const options of [{ onVercel: true }, { onVercel: false, credentials: CREDENTIALS }]) {
        const availability = await checkVercelAvailability({ ...options, loadSdk });
        expect(availability).toEqual({ available: false, reason: VERCEL_SDK_UNAVAILABLE_REASON });
      }
    }
  });

  it("returns a provider that reuses the loaded module and the same credential rules", async () => {
    const fake = fakeSdk();
    const availability = await checkVercelAvailability({
      onVercel: false,
      credentials: CREDENTIALS,
      loadSdk: fake.loadSdk,
    });
    if (!availability.available) throw new Error("expected available");
    expect(availability.provider.kind).toBe("vercel");
    const sandbox = await availability.provider.create({ runtime: "python", limits: DEFAULT_SANDBOX_LIMITS });
    await sandbox.dispose();
    expect(fake.loadSdk).toHaveBeenCalledTimes(1);
    expect(fake.calls.create[0]).toMatchObject({ image: "vercel/sandbox/python:3.14", token: FAKE_TOKEN });
    expect(fake.calls.stop).toHaveLength(1);
  });

  it("has fixed, secret-free reasons", () => {
    expect(VERCEL_CREDENTIALS_MISSING_REASON).toContain("VERCEL_TOKEN");
    expect(VERCEL_CREDENTIALS_MISSING_REASON).toContain("VERCEL_ORG_ID");
    expect(VERCEL_CREDENTIALS_MISSING_REASON).toContain("VERCEL_PROJECT_ID");
    expect(VERCEL_SDK_UNAVAILABLE_REASON).toContain("@vercel/sandbox");
  });
});
