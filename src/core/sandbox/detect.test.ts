import { spawn } from "node:child_process";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// No real process and no real SDK: `spawn` throws like a missing docker CLI, and the SDK module counts its imports.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn(() => {
      throw Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" });
    }),
  };
});
const sdkModule = vi.hoisted(() => ({ imports: 0 }));
vi.mock("@vercel/sandbox", () => {
  sdkModule.imports += 1;
  return {
    Sandbox: {
      create: () => Promise.reject(new Error("the real Vercel Sandbox SDK must never be called in tests")),
    },
  };
});

import { getSandboxConfig, type Env, type SandboxConfig } from "../config";
import {
  resetSandboxDetection,
  resolveSandbox,
  SANDBOX_AUTO_ON_VERCEL_REASON,
  SANDBOX_DETECTION_FAILED_REASON,
  SANDBOX_DETECTION_TTL_MS,
  SANDBOX_INVALID_PROVIDER_REASON,
  SANDBOX_OFF_REASON,
  dockerUnavailableReason,
  vercelUnavailableReason,
  type SandboxDetectionDeps,
} from "./detect";
import {
  checkDockerAvailability,
  DOCKER_CLI_NOT_FOUND_REASON,
  DOCKER_DAEMON_UNREACHABLE_REASON,
  dockerImageMissingReason,
  type DockerCommandRunner,
} from "./docker";
import type { SandboxAvailability, SandboxProvider } from "./types";
import { checkVercelAvailability, VERCEL_CREDENTIALS_MISSING_REASON, VERCEL_SDK_UNAVAILABLE_REASON } from "./vercel";

// Built at runtime (P2 rule): never real credentials.
const FAKE_TOKEN = ["vercel", "tok", "Lm4".repeat(10)].join("_");
const FAKE_TEAM = ["team", "Qz7".repeat(6)].join("_");
const FAKE_PROJECT = ["prj", "Xy9".repeat(6)].join("_");

const fakeProvider = (kind: SandboxProvider["kind"]): SandboxProvider => ({
  kind,
  create: () => Promise.reject(new Error("fake provider: create is never called here")),
});

const config = (env: Env): { sandbox: SandboxConfig } => ({ sandbox: getSandboxConfig(env) });

type FakeAnswer = SandboxAvailability | (() => Promise<SandboxAvailability>);

/** Fake checks that count their calls; `now` is a controllable clock. */
function fakes(
  docker: FakeAnswer = { available: true, provider: fakeProvider("docker") },
  vercel: FakeAnswer = { available: true, provider: fakeProvider("vercel") },
) {
  let time = 5_000;
  const checkDocker = vi.fn(typeof docker === "function" ? docker : () => Promise.resolve(docker));
  const checkVercel = vi.fn(typeof vercel === "function" ? vercel : () => Promise.resolve(vercel));
  const deps: SandboxDetectionDeps = { checkDocker, checkVercel, now: () => time };
  return { deps, checkDocker, checkVercel, advance: (ms: number) => void (time += ms) };
}

beforeEach(() => {
  resetSandboxDetection();
});

afterEach(() => {
  resetSandboxDetection();
  vi.mocked(spawn).mockClear();
});

describe("resolveSandbox: settings", () => {
  it("is off with a fixed reason when SANDBOX_PROVIDER=off, without any check", async () => {
    const fake = fakes();
    expect(await resolveSandbox(config({ SANDBOX_PROVIDER: "off" }), fake.deps)).toEqual({
      available: false,
      reason: "Sandbox proofs are turned off (SANDBOX_PROVIDER=off).",
    });
    expect(SANDBOX_OFF_REASON).toBe("Sandbox proofs are turned off (SANDBOX_PROVIDER=off).");
    expect(fake.checkDocker).not.toHaveBeenCalled();
    expect(fake.checkVercel).not.toHaveBeenCalled();
  });

  it("is off with a reason naming SANDBOX_PROVIDER (not its value) for an invalid setting", async () => {
    const fake = fakes();
    const result = await resolveSandbox(config({ SANDBOX_PROVIDER: "dockr-secret-ish" }), fake.deps);
    expect(result).toEqual({ available: false, reason: SANDBOX_INVALID_PROVIDER_REASON });
    expect(SANDBOX_INVALID_PROVIDER_REASON).toContain("SANDBOX_PROVIDER");
    expect(SANDBOX_INVALID_PROVIDER_REASON).not.toContain("dockr");
    expect(fake.checkDocker).not.toHaveBeenCalled();
    expect(fake.checkVercel).not.toHaveBeenCalled();
  });

  it("auto on Vercel is off and says how to choose Vercel Sandbox, even if Docker would answer", async () => {
    const fake = fakes();
    for (const env of [{ VERCEL: "1" }, { VERCEL: "1", SANDBOX_PROVIDER: "auto" }]) {
      expect(await resolveSandbox(config(env), fake.deps)).toEqual({
        available: false,
        reason: SANDBOX_AUTO_ON_VERCEL_REASON,
      });
    }
    expect(SANDBOX_AUTO_ON_VERCEL_REASON).toContain("set SANDBOX_PROVIDER=vercel to use Vercel Sandbox");
    expect(fake.checkDocker).not.toHaveBeenCalled();
    expect(fake.checkVercel).not.toHaveBeenCalled();
  });

  it("auto off Vercel uses Docker when it is available", async () => {
    const fake = fakes();
    const result = await resolveSandbox(config({}), fake.deps);
    expect(result.available).toBe(true);
    expect(result.available && result.provider.kind).toBe("docker");
    expect(fake.checkDocker).toHaveBeenCalledTimes(1);
    expect(fake.checkVercel).not.toHaveBeenCalled();
  });

  it("auto off Vercel is off with Docker's reason when Docker is not usable", async () => {
    for (const reason of [
      DOCKER_CLI_NOT_FOUND_REASON,
      DOCKER_DAEMON_UNREACHABLE_REASON,
      dockerImageMissingReason("node:22-alpine"),
    ]) {
      resetSandboxDetection();
      const fake = fakes({ available: false, reason });
      expect(await resolveSandbox(config({}), fake.deps)).toEqual({
        available: false,
        reason: `Docker sandbox unavailable: ${reason}.`,
      });
    }
    expect(dockerUnavailableReason(DOCKER_DAEMON_UNREACHABLE_REASON)).toBe(
      "Docker sandbox unavailable: Docker daemon not reachable.",
    );
  });

  it("docker uses the Docker check, also on Vercel (explicitly chosen)", async () => {
    for (const env of [{ SANDBOX_PROVIDER: "docker" }, { SANDBOX_PROVIDER: "docker", VERCEL: "1" }]) {
      resetSandboxDetection();
      const fake = fakes();
      const result = await resolveSandbox(config(env), fake.deps);
      expect(result.available && result.provider.kind).toBe("docker");
      expect(fake.checkVercel).not.toHaveBeenCalled();
    }
    resetSandboxDetection();
    const down = fakes({ available: false, reason: DOCKER_DAEMON_UNREACHABLE_REASON });
    expect(await resolveSandbox(config({ SANDBOX_PROVIDER: "docker" }), down.deps)).toEqual({
      available: false,
      reason: dockerUnavailableReason(DOCKER_DAEMON_UNREACHABLE_REASON),
    });
  });

  it("vercel uses the Vercel check with on-Vercel and the configured credentials, never Docker", async () => {
    const fake = fakes();
    const env = {
      SANDBOX_PROVIDER: "vercel",
      VERCEL_TOKEN: FAKE_TOKEN,
      VERCEL_ORG_ID: FAKE_TEAM,
      VERCEL_PROJECT_ID: FAKE_PROJECT,
    };
    const result = await resolveSandbox(config(env), fake.deps);
    expect(result.available && result.provider.kind).toBe("vercel");
    expect(fake.checkVercel).toHaveBeenCalledWith({
      onVercel: false,
      credentials: { token: FAKE_TOKEN, teamId: FAKE_TEAM, projectId: FAKE_PROJECT },
    });
    expect(fake.checkDocker).not.toHaveBeenCalled();

    resetSandboxDetection();
    const missing = fakes(undefined, { available: false, reason: VERCEL_CREDENTIALS_MISSING_REASON });
    expect(await resolveSandbox(config({ SANDBOX_PROVIDER: "vercel", VERCEL: "1" }), missing.deps)).toEqual({
      available: false,
      reason: vercelUnavailableReason(VERCEL_CREDENTIALS_MISSING_REASON),
    });
    expect(missing.checkVercel).toHaveBeenCalledWith({
      onVercel: true,
      credentials: { token: null, teamId: null, projectId: null },
    });
  });
});

describe("resolveSandbox: the real adapter checks behind fake boundaries", () => {
  it("wraps checkDockerAvailability's reasons (fake docker runner)", async () => {
    const notFound: DockerCommandRunner = () => Promise.reject(Object.assign(new Error("x"), { code: "ENOENT" }));
    const daemonDown: DockerCommandRunner = () =>
      Promise.resolve({ exitCode: 1, stdout: "", stderr: "Cannot connect to the Docker daemon", timedOut: false });
    const ready: DockerCommandRunner = (args) =>
      Promise.resolve({
        exitCode: 0,
        stdout: args[0] === "version" ? "27.0.0" : "sha256:abc",
        stderr: "",
        timedOut: false,
      });
    const cases: [DockerCommandRunner, SandboxAvailability | "available"][] = [
      [notFound, { available: false, reason: "Docker sandbox unavailable: Docker CLI not found." }],
      [daemonDown, { available: false, reason: "Docker sandbox unavailable: Docker daemon not reachable." }],
      [ready, "available"],
    ];
    for (const [run, expected] of cases) {
      resetSandboxDetection();
      const result = await resolveSandbox(config({ SANDBOX_PROVIDER: "docker" }), {
        checkDocker: () => checkDockerAvailability({ run }),
      });
      if (expected === "available") expect(result.available && result.provider.kind).toBe("docker");
      else expect(result).toEqual(expected);
    }
  });

  it("wraps checkVercelAvailability's reasons (fake SDK loader)", async () => {
    const env = { SANDBOX_PROVIDER: "vercel", VERCEL: "1" };
    const broken = await resolveSandbox(config(env), {
      checkVercel: (options) => checkVercelAvailability({ ...options, loadSdk: () => Promise.reject(new Error("x")) }),
    });
    expect(broken).toEqual({ available: false, reason: vercelUnavailableReason(VERCEL_SDK_UNAVAILABLE_REASON) });
  });

  it("uses the default checks when none are injected, without a process or the SDK", async () => {
    // Docker: the (mocked) spawn fails like a missing CLI, so no daemon is ever asked.
    expect(await resolveSandbox(config({ SANDBOX_PROVIDER: "docker" }))).toEqual({
      available: false,
      reason: dockerUnavailableReason(DOCKER_CLI_NOT_FOUND_REASON),
    });
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(spawn).mock.calls[0][0]).toBe("docker");
    // Vercel off Vercel without credentials: refused before the SDK is loaded.
    const imports = sdkModule.imports;
    expect(await resolveSandbox(config({ SANDBOX_PROVIDER: "vercel" }))).toEqual({
      available: false,
      reason: vercelUnavailableReason(VERCEL_CREDENTIALS_MISSING_REASON),
    });
    expect(sdkModule.imports).toBe(imports);
  });

  it("is off by default in tests (vitest.setup.ts), so nothing reaches a Docker daemon", async () => {
    expect(process.env.SANDBOX_PROVIDER).toBe("off");
    expect(await resolveSandbox({ sandbox: getSandboxConfig() })).toEqual({
      available: false,
      reason: SANDBOX_OFF_REASON,
    });
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });
});

describe("resolveSandbox: never throws", () => {
  it("is off with a fixed reason when a check rejects, throws or answers nonsense", async () => {
    const answers: (() => Promise<SandboxAvailability>)[] = [
      () => Promise.reject(new Error(`boom ${FAKE_TOKEN}`)),
      () => {
        throw new TypeError("invalid image");
      },
      () => Promise.resolve(undefined as never),
      () => Promise.resolve({ available: true } as never),
      () => Promise.resolve({ available: true, provider: { kind: "docker" } } as never),
      () => Promise.resolve({ available: false } as never),
      () => Promise.resolve({ available: false, reason: "  " }),
      () => Promise.resolve({ available: "yes" } as never),
    ];
    for (const answer of answers) {
      for (const env of [{}, { SANDBOX_PROVIDER: "vercel", VERCEL: "1" }]) {
        resetSandboxDetection();
        const fake = fakes(answer, answer);
        const result = await resolveSandbox(config(env), fake.deps);
        expect(result).toEqual({ available: false, reason: SANDBOX_DETECTION_FAILED_REASON });
        expect(JSON.stringify(result)).not.toContain(FAKE_TOKEN);
      }
    }
    expect(SANDBOX_DETECTION_FAILED_REASON).toBe("Sandbox detection failed.");
  });

  it("is off with a fixed reason for a malformed config or a throwing clock", async () => {
    const fake = fakes();
    for (const bad of [{}, { sandbox: null }, { sandbox: { provider: "kubernetes", invalidProvider: null } }]) {
      expect(await resolveSandbox(bad as never, fake.deps)).toEqual({
        available: false,
        reason: SANDBOX_DETECTION_FAILED_REASON,
      });
    }
    const throwingClock: SandboxDetectionDeps = {
      ...fake.deps,
      now: () => {
        throw new Error("clock");
      },
    };
    expect(await resolveSandbox(config({}), throwingClock)).toEqual({
      available: false,
      reason: SANDBOX_DETECTION_FAILED_REASON,
    });
  });

  it("does not add a second period to an adapter reason", () => {
    expect(dockerUnavailableReason("Docker daemon not reachable.")).toBe(
      "Docker sandbox unavailable: Docker daemon not reachable.",
    );
    expect(vercelUnavailableReason(" x ")).toBe("Vercel Sandbox unavailable: x.");
  });
});

describe("resolveSandbox: memo", () => {
  it("reuses a result for 60 s per (setting, on Vercel), then checks again", async () => {
    const fake = fakes();
    const first = await resolveSandbox(config({}), fake.deps);
    fake.advance(SANDBOX_DETECTION_TTL_MS - 1);
    expect(await resolveSandbox(config({}), fake.deps)).toBe(first);
    expect(fake.checkDocker).toHaveBeenCalledTimes(1);
    fake.advance(1);
    expect(await resolveSandbox(config({}), fake.deps)).not.toBe(first);
    expect(fake.checkDocker).toHaveBeenCalledTimes(2);
    expect(SANDBOX_DETECTION_TTL_MS).toBe(60_000);
  });

  it("keys the memo by setting and on-Vercel: `docker` and `auto` (and on/off Vercel) check separately", async () => {
    const fake = fakes();
    await resolveSandbox(config({}), fake.deps);
    await resolveSandbox(config({ SANDBOX_PROVIDER: "docker" }), fake.deps);
    await resolveSandbox(config({ SANDBOX_PROVIDER: "docker", VERCEL: "1" }), fake.deps);
    await resolveSandbox(config({ SANDBOX_PROVIDER: "docker", VERCEL: "1" }), fake.deps);
    expect(fake.checkDocker).toHaveBeenCalledTimes(3);
    await resolveSandbox(config({ SANDBOX_PROVIDER: "vercel" }), fake.deps);
    await resolveSandbox(config({ SANDBOX_PROVIDER: "vercel", VERCEL: "1" }), fake.deps);
    await resolveSandbox(config({ SANDBOX_PROVIDER: "vercel" }), fake.deps);
    expect(fake.checkVercel).toHaveBeenCalledTimes(2);
  });

  it("memoises unavailable and failed results too, and shares one in-flight check between callers", async () => {
    let release: (value: SandboxAvailability) => void = () => {};
    const fake = fakes(
      () =>
        new Promise<SandboxAvailability>((resolve) => {
          release = resolve;
        }),
    );
    const pending = [resolveSandbox(config({}), fake.deps), resolveSandbox(config({}), fake.deps)];
    await vi.waitFor(() => expect(fake.checkDocker).toHaveBeenCalledTimes(1));
    release({ available: false, reason: DOCKER_DAEMON_UNREACHABLE_REASON });
    const [a, b] = await Promise.all(pending);
    expect(a).toEqual(b);
    expect(await resolveSandbox(config({}), fake.deps)).toEqual(a);
    expect(fake.checkDocker).toHaveBeenCalledTimes(1);

    resetSandboxDetection();
    const failing = fakes(() => Promise.reject(new Error("x")));
    await resolveSandbox(config({}), failing.deps);
    await resolveSandbox(config({}), failing.deps);
    expect(failing.checkDocker).toHaveBeenCalledTimes(1);
  });

  it("answers off and invalid settings at once, without the memo", async () => {
    const fake = fakes();
    await resolveSandbox(config({}), fake.deps);
    expect(await resolveSandbox(config({ SANDBOX_PROVIDER: "off" }), fake.deps)).toEqual({
      available: false,
      reason: SANDBOX_OFF_REASON,
    });
    expect(await resolveSandbox(config({ SANDBOX_PROVIDER: "nope" }), fake.deps)).toEqual({
      available: false,
      reason: SANDBOX_INVALID_PROVIDER_REASON,
    });
    expect(fake.checkDocker).toHaveBeenCalledTimes(1);
  });

  it("resetSandboxDetection forgets every result; the memo lives on globalThis", async () => {
    const fake = fakes();
    await resolveSandbox(config({}), fake.deps);
    const store = (globalThis as Record<symbol, unknown>)[Symbol.for("codereview-ai.sandboxDetection")];
    expect(store).toBeInstanceOf(Map);
    expect((store as Map<string, unknown>).size).toBe(1);
    resetSandboxDetection();
    expect((store as Map<string, unknown>).size).toBe(0);
    await resolveSandbox(config({}), fake.deps);
    expect(fake.checkDocker).toHaveBeenCalledTimes(2);
  });
});
