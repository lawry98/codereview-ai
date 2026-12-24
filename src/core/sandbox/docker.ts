/**
 * Docker sandbox adapter (P4; Node-only): a `SandboxProvider` over the docker CLI (`child_process.spawn` with
 * `shell: false`; no new dependency, DECISIONS P4-plan-13).
 *
 * Each sandbox is one container started from an image that is already present (`--pull never`): no network, a
 * non-root user (10001:10001), CPU/memory (no extra swap)/pids limits, a read-only root with tmpfs `/work` (the
 * workspace, `limits.diskMb`) and `/tmp`, every capability dropped and `no-new-privileges`. Nothing from the host
 * reaches it: no mounts, no host environment (only the fixed `--env NAME=value` constants below), files are piped in
 * with `docker exec -i <id> tee`, and commands run with `docker exec` under an in-container `timeout -s KILL` plus a
 * host-side kill. The container also ends by itself after `limits.lifetimeMs` (`sleep`, `--rm`).
 *
 * The docker CLI itself runs with a minimal environment (`dockerCliEnv`), so no API key or token is visible to it.
 * Failures throw `SandboxError` with fixed messages (never stderr); aborts reject with the signal's reason. Tests
 * inject a `DockerCommandRunner`, so no process is spawned.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";

import type { Env } from "../config";
import { normaliseSourcePath } from "../source/paths";
import { MAX_SANDBOX_PLAN_EDIT_CHARS, MAX_SANDBOX_PLAN_EDITS, MAX_SANDBOX_PLAN_TEST_CODE_CHARS } from "./protocol";
import {
  SANDBOX_RUNTIMES,
  SandboxError,
  type Sandbox,
  type SandboxAvailability,
  type SandboxCommandResult,
  type SandboxCreateOptions,
  type SandboxErrorKind,
  type SandboxFile,
  type SandboxLimits,
  type SandboxProvider,
  type SandboxRuntime,
} from "./types";

/** Image per runtime. Must be present on the daemon (`docker pull <image>`); reviews never pull. */
export type DockerImages = Readonly<Record<SandboxRuntime, string>>;

export const DOCKER_IMAGES: DockerImages = Object.freeze({ node: "node:22-alpine", python: "python:3.12-alpine" });

/** Non-root user and group every sandbox process runs as (no such user in the image; HOME is `/tmp`). */
export const DOCKER_SANDBOX_USER = "10001:10001";
/** Workspace root inside the container (tmpfs owned by the sandbox user); file paths are relative to it. */
export const DOCKER_WORKDIR = "/work";
/** Label on every sandbox container (`docker ps -a --filter label=codereview-ai.sandbox=1`). */
export const DOCKER_SANDBOX_LABEL = "codereview-ai.sandbox=1";
/** Container names are this prefix plus a random UUID. */
export const DOCKER_CONTAINER_NAME_PREFIX = "codereview-sbx-";

/** Wall time of `docker version` in the availability check. */
export const DOCKER_VERSION_TIMEOUT_MS = 5_000;
/** Wall time of each `docker image inspect` in the availability check. */
export const DOCKER_INSPECT_TIMEOUT_MS = 10_000;
/** Wall time of `docker run -d` (no pull, so starting is quick). */
export const DOCKER_CREATE_TIMEOUT_MS = 30_000;
/** Wall time of each helper `docker exec` (rm, mkdir, tee of one file, state check). */
export const DOCKER_EXEC_TIMEOUT_MS = 15_000;
/** Wall time of `docker rm -f`. */
export const DOCKER_REMOVE_TIMEOUT_MS = 15_000;
/** The host kills `docker exec` this long after a command's time limit (the in-container `timeout` acts first). */
export const DOCKER_HOST_KILL_GRACE_MS = 5_000;
/** Most bytes kept from each stream of a helper command (container ids, versions; the output is never shown). */
export const DOCKER_CONTROL_OUTPUT_BYTES = 4_096;

/** Exit code of a process killed with SIGKILL (128 + 9): the in-container time limit or a resource limit. */
const SIGKILL_EXIT_CODE = 137;
/**
 * Exit codes that mean the command never ran as asked: 126/127 come from `docker exec` or `timeout` when the
 * program cannot be invoked or found, 125 when `timeout` itself fails. The test runners exit 0 or 1, so treating
 * these as a failing test could present an infrastructure failure as a reproduced bug.
 */
const COMMAND_NOT_RUN_EXIT_CODES: ReadonlySet<number> = new Set([125, 126, 127]);

const CONTAINER_ID_PATTERN = /^[0-9a-f]{12,64}$/;
/** An image reference: no leading `-` (never an option), no whitespace or shell characters. */
const IMAGE_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/;

/**
 * UTF-8 bytes one `writeFiles` call may carry beyond the workspace: the prover's test file and the growth of its
 * edits (`sandbox/protocol.ts` caps both in UTF-16 units; each unit is at most 3 UTF-8 bytes). The fix phase writes
 * the edited files (at most their workspace size plus that growth), so both phases fit one cap.
 */
export const SANDBOX_WRITE_EXTRA_BYTES =
  3 * (MAX_SANDBOX_PLAN_TEST_CODE_CHARS + MAX_SANDBOX_PLAN_EDITS * MAX_SANDBOX_PLAN_EDIT_CHARS);

/** Most UTF-8 bytes of file content in one `writeFiles` call: the workspace cap plus `SANDBOX_WRITE_EXTRA_BYTES`. */
export function maxSandboxWriteBytes(limits: Pick<SandboxLimits, "maxWorkspaceBytes">): number {
  return limits.maxWorkspaceBytes + SANDBOX_WRITE_EXTRA_BYTES;
}

/** Most files in one `writeFiles` call: the workspace cap plus the test file. */
export function maxSandboxWriteFiles(limits: Pick<SandboxLimits, "maxWorkspaceFiles">): number {
  return limits.maxWorkspaceFiles + 1;
}

export interface DockerCommandOptions {
  /** Text written to the CLI's stdin, which is then closed (file content for `docker exec -i ... tee`). */
  input?: string;
  /** The CLI process is killed (SIGKILL) after this long; the result then has `timedOut: true`. */
  timeoutMs: number;
  /** Kills the CLI process (SIGKILL) and rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Most bytes kept from each of stdout and stderr (the rest is read and dropped). */
  maxOutputBytes: number;
}

export interface DockerCommandResult {
  /** Exit code of the docker CLI; null when it was killed (time limit) or ended by a signal. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** True when the CLI was killed at `timeoutMs`. */
  timedOut: boolean;
}

/**
 * Runs `docker <args>` (argv, never a shell string). Resolves with the exit code and capped output; rejects when the
 * CLI cannot be started (`code: "ENOENT"` when it is not installed) or with the signal's reason on abort.
 */
export type DockerCommandRunner = (
  args: readonly string[],
  options: DockerCommandOptions,
) => Promise<DockerCommandResult>;

/** Host variables the docker CLI may see: where the daemon is and how to reach it. Nothing else (no keys or tokens). */
export const DOCKER_CLI_ENV_KEYS = [
  "PATH",
  "HOME",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
  "XDG_RUNTIME_DIR",
] as const;

/** The environment of the docker CLI process: only `DOCKER_CLI_ENV_KEYS` that are set in `env`. */
export function dockerCliEnv(env: Env): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of DOCKER_CLI_ENV_KEYS) {
    const value = env[key];
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

/** The first `maxBytes` bytes of `buffer`, cut back to a UTF-8 character boundary. */
function truncateUtf8(buffer: Buffer, maxBytes: number): Buffer {
  if (buffer.length <= maxBytes) return buffer;
  let end = maxBytes;
  // A continuation byte (10xxxxxx) at the cut means a character started before it: drop that partial character.
  while (end > 0 && end > maxBytes - 3 && (buffer[end] & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end);
}

/** `text` cut to at most `maxBytes` UTF-8 bytes on a character boundary. */
function capUtf8(text: string, maxBytes: number): string {
  if (text.length * 3 <= maxBytes) return text;
  return truncateUtf8(Buffer.from(text, "utf8"), maxBytes).toString("utf8");
}

/** Collects a stream's first `maxBytes` bytes (plus a few to find a character boundary) and drops the rest. */
function cappedCollector(maxBytes: number): { push(chunk: Buffer | string): void; text(): string } {
  const keep = maxBytes + 3;
  const chunks: Buffer[] = [];
  let size = 0;
  return {
    push(chunk) {
      if (size >= keep) return;
      const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      const part = buffer.subarray(0, keep - size);
      chunks.push(part);
      size += part.length;
    },
    text: () => truncateUtf8(Buffer.concat(chunks), maxBytes).toString("utf8"),
  };
}

/**
 * Spawns the real docker CLI: `spawn("docker", args, { shell: false, env: dockerCliEnv(process.env) })`, writes
 * `input` to stdin, keeps at most `maxOutputBytes` of each stream and kills the process with SIGKILL at `timeoutMs`
 * (`timedOut: true`) or when `signal` aborts (rejects with its reason).
 */
export const defaultDockerRunner: DockerCommandRunner = (args, options) =>
  new Promise<DockerCommandResult>((resolve, reject) => {
    const { input, timeoutMs, signal, maxOutputBytes } = options;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn("docker", [...args], {
        shell: false,
        // Only the variables in `DOCKER_CLI_ENV_KEYS` (Next's `ProcessEnv` type requires NODE_ENV; it is not passed).
        env: dockerCliEnv(process.env) as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      reject(error);
      return;
    }

    const stdout = cappedCollector(maxOutputBytes);
    const stderr = cappedCollector(maxOutputBytes);
    let timedOut = false;
    let settled = false;
    const kill = () => {
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      finish();
    };
    const onAbort = () => {
      kill();
      settle(() => reject(signal?.reason));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer | string) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer | string) => stderr.push(chunk));
    child.on("error", (error) => {
      kill();
      settle(() => reject(error));
    });
    child.on("close", (code: number | null) => {
      settle(() =>
        resolve({ exitCode: timedOut ? null : code, stdout: stdout.text(), stderr: stderr.text(), timedOut }),
      );
    });
    // The CLI may exit before reading all input (EPIPE); its exit code reports the failure.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });

/** Whether `error` says the docker binary does not exist (spawn ENOENT). */
function isCliNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

/** A description of a failed CLI call for `SandboxError.cause`: the command and exit code only, never its output. */
function failure(command: string, result: DockerCommandResult): Error {
  if (result.timedOut) return new Error(`${command} timed out.`);
  return new Error(`${command} exited with code ${result.exitCode === null ? "null (killed)" : result.exitCode}.`);
}

/** Checks the images (programmer input) so no value can become an option or a malformed argument. */
function checkedImages(images: DockerImages): DockerImages {
  const result = {} as Record<SandboxRuntime, string>;
  for (const runtime of SANDBOX_RUNTIMES) {
    const image = Object.hasOwn(images, runtime) ? images[runtime] : undefined;
    if (typeof image !== "string" || !IMAGE_REFERENCE_PATTERN.test(image)) {
      throw new TypeError(`The Docker image for the ${runtime} runtime is not a valid image reference.`);
    }
    result[runtime] = image;
  }
  return Object.freeze(result);
}

const isPositiveInteger = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isPositiveFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/** Limits that become docker arguments must be plain positive numbers (no NaN, exponent notation or negatives). */
function validLimits(limits: SandboxLimits): boolean {
  return (
    typeof limits === "object" &&
    limits !== null &&
    isPositiveFinite(limits.cpus) &&
    limits.cpus >= 0.01 &&
    limits.cpus <= 1_024 &&
    isPositiveInteger(limits.memoryMb) &&
    limits.memoryMb >= 6 &&
    isPositiveInteger(limits.pids) &&
    isPositiveInteger(limits.diskMb) &&
    isPositiveFinite(limits.commandTimeoutMs) &&
    isPositiveFinite(limits.lifetimeMs) &&
    isPositiveInteger(limits.maxOutputBytes) &&
    Number.isSafeInteger(limits.maxWorkspaceFiles) &&
    limits.maxWorkspaceFiles >= 0 &&
    Number.isSafeInteger(limits.maxWorkspaceBytes) &&
    limits.maxWorkspaceBytes >= 0
  );
}

/** The `docker run` argv of one sandbox (every isolation flag; fixed `--env NAME=value` constants only). */
function dockerRunArgs(name: string, image: string, limits: SandboxLimits): string[] {
  const lifetimeSeconds = Math.ceil(limits.lifetimeMs / 1_000);
  return [
    "run",
    "-d",
    "--rm",
    "--name",
    name,
    "--label",
    DOCKER_SANDBOX_LABEL,
    "--network",
    "none",
    "--user",
    DOCKER_SANDBOX_USER,
    "--cpus",
    String(limits.cpus),
    "--memory",
    `${limits.memoryMb}m`,
    "--memory-swap",
    `${limits.memoryMb}m`,
    "--pids-limit",
    String(limits.pids),
    "--read-only",
    "--tmpfs",
    `${DOCKER_WORKDIR}:rw,exec,nosuid,size=${limits.diskMb}m,uid=10001,gid=10001,mode=0700`,
    "--tmpfs",
    "/tmp:rw,nosuid,size=16m",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pull",
    "never",
    "--workdir",
    DOCKER_WORKDIR,
    "--env",
    "HOME=/tmp",
    "--env",
    "PYTHONDONTWRITEBYTECODE=1",
    "--env",
    "NO_COLOR=1",
    image,
    "sleep",
    String(lifetimeSeconds),
  ];
}

/** Removes a container by id or name; best effort (never throws, no signal: cleanup must run after an abort). */
async function removeQuietly(run: DockerCommandRunner, container: string): Promise<void> {
  try {
    await run(["rm", "-f", container], {
      timeoutMs: DOCKER_REMOVE_TIMEOUT_MS,
      maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
    });
  } catch {
    // Best effort: the container also ends by itself after its lifetime (`sleep`, `--rm`).
  }
}

/** The workspace path of a file, after checking it is already a normalised relative path. */
function checkedWritePath(file: SandboxFile): string {
  if (typeof file !== "object" || file === null || typeof file.path !== "string") {
    throw new SandboxError("invalid_path");
  }
  let normalised: string;
  try {
    normalised = normaliseSourcePath(file.path);
  } catch (error) {
    throw new SandboxError("invalid_path", { cause: error });
  }
  if (normalised !== file.path) throw new SandboxError("invalid_path");
  return normalised;
}

/** A command the sandbox runs: a non-empty argv of strings without NUL whose program is not option-like. */
function validArgv(argv: readonly string[]): boolean {
  return (
    Array.isArray(argv) &&
    argv.length > 0 &&
    argv.every((arg) => typeof arg === "string" && !arg.includes("\u0000")) &&
    argv[0] !== "" &&
    !argv[0].startsWith("-")
  );
}

/** stdout then stderr (a newline between them when stdout does not end with one), capped at `maxBytes`. */
function combinedOutput(stdout: string, stderr: string, maxBytes: number): string {
  const separator = stdout !== "" && stderr !== "" && !stdout.endsWith("\n") ? "\n" : "";
  return capUtf8(`${stdout}${separator}${stderr}`, maxBytes);
}

interface DockerSandboxContext {
  run: DockerCommandRunner;
  id: string;
  limits: SandboxLimits;
  now: () => number;
}

function dockerSandbox({ run, id, limits, now }: DockerSandboxContext): Sandbox {
  let disposal: Promise<void> | null = null;
  // Once a command has run, the workspace may hold symlinks it created; writes then remove paths first.
  let commandRan = false;

  /** One helper `docker exec`; any failure is a `SandboxError(kind)`, an abort rejects with the reason. */
  async function helper(args: string[], kind: SandboxErrorKind, signal?: AbortSignal, input?: string): Promise<void> {
    signal?.throwIfAborted();
    let result: DockerCommandResult;
    try {
      result = await run(args, {
        input,
        timeoutMs: DOCKER_EXEC_TIMEOUT_MS,
        signal,
        maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
      });
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw new SandboxError(kind, { cause: error });
    }
    signal?.throwIfAborted();
    if (result.timedOut || result.exitCode !== 0) {
      throw new SandboxError(kind, { cause: failure(`docker ${args.slice(0, 3).join(" ")}`, result) });
    }
  }

  /** True when the container still runs (`docker container inspect`); false on any failure. */
  async function isRunning(signal?: AbortSignal): Promise<boolean> {
    try {
      const result = await run(["container", "inspect", "--format", "{{.State.Running}}", id], {
        timeoutMs: DOCKER_EXEC_TIMEOUT_MS,
        signal,
        maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
      });
      return !result.timedOut && result.exitCode === 0 && result.stdout.trim() === "true";
    } catch {
      return false;
    }
  }

  return {
    async writeFiles(files, options = {}) {
      const { signal } = options;
      signal?.throwIfAborted();
      if (disposal !== null) throw new SandboxError("write_failed");
      if (!Array.isArray(files)) throw new SandboxError("write_failed");
      const paths = files.map(checkedWritePath);
      if (files.length > maxSandboxWriteFiles(limits)) throw new SandboxError("too_large");
      let bytes = 0;
      for (const file of files) {
        if (typeof file.content !== "string") throw new SandboxError("write_failed");
        bytes += Buffer.byteLength(file.content, "utf8");
      }
      if (bytes > maxSandboxWriteBytes(limits)) throw new SandboxError("too_large");
      if (files.length === 0) return;

      const targets = paths.map((path) => `${DOCKER_WORKDIR}/${path}`);
      // Replace, do not follow: a command may have left a symlink at a path (contained either way: read-only root,
      // non-root user), so the fix phase removes the paths before writing them again.
      if (commandRan) await helper(["exec", id, "rm", "-f", ...targets], "write_failed", signal);
      const directories = [
        ...new Set(
          paths.filter((path) => path.includes("/")).map((path) => path.slice(0, path.lastIndexOf("/"))),
        ),
      ];
      if (directories.length > 0) {
        await helper(
          ["exec", id, "mkdir", "-p", ...directories.map((directory) => `${DOCKER_WORKDIR}/${directory}`)],
          "write_failed",
          signal,
        );
      }
      for (let index = 0; index < files.length; index++) {
        await helper(["exec", "-i", id, "tee", targets[index]], "write_failed", signal, files[index].content);
      }
    },

    async run(argv, options): Promise<SandboxCommandResult> {
      const { signal } = options;
      signal?.throwIfAborted();
      if (disposal !== null) throw new SandboxError("run_failed");
      if (!validArgv(argv)) throw new SandboxError("run_failed");
      const limitMs = Math.min(options.timeoutMs, limits.commandTimeoutMs);
      if (!isPositiveFinite(limitMs)) throw new SandboxError("run_failed");
      const seconds = Math.ceil(limitMs / 1_000);

      commandRan = true;
      const started = now();
      let result: DockerCommandResult;
      try {
        result = await run(
          ["exec", "--workdir", DOCKER_WORKDIR, id, "timeout", "-s", "KILL", String(seconds), ...argv],
          { timeoutMs: limitMs + DOCKER_HOST_KILL_GRACE_MS, signal, maxOutputBytes: limits.maxOutputBytes },
        );
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        throw new SandboxError("run_failed", { cause: error });
      }
      signal?.throwIfAborted();
      const durationMs = Math.max(0, Math.round(now() - started));
      const output = combinedOutput(result.stdout, result.stderr, limits.maxOutputBytes);

      // The host killed `docker exec` after the limit plus a grace period: the in-container kill did not end it.
      if (result.timedOut) return { exitCode: null, output, durationMs, timedOut: true };
      // The CLI was ended by a signal it did not get from us: the command's fate is unknown.
      if (result.exitCode === null) throw new SandboxError("run_failed", { cause: failure("docker exec", result) });
      // SIGKILL: the in-container `timeout` at the limit, or a resource limit (memory) before it.
      if (result.exitCode === SIGKILL_EXIT_CODE) {
        return { exitCode: null, output, durationMs, timedOut: durationMs >= limitMs };
      }
      if (COMMAND_NOT_RUN_EXIT_CODES.has(result.exitCode)) {
        throw new SandboxError("run_failed", { cause: failure("docker exec", result) });
      }
      // `docker exec` also exits non-zero when the container is gone; never present that as a failing test.
      if (result.exitCode !== 0 && !(await isRunning(signal))) {
        signal?.throwIfAborted();
        throw new SandboxError("run_failed", { cause: failure("docker exec", result) });
      }
      return { exitCode: result.exitCode, output, durationMs, timedOut: false };
    },

    dispose() {
      disposal ??= removeQuietly(run, id);
      return disposal;
    },
  };
}

export interface DockerSandboxProviderOptions {
  /** Runs the docker CLI; defaults to `defaultDockerRunner`. Tests inject a fake. */
  run?: DockerCommandRunner;
  /** Image per runtime; defaults to `DOCKER_IMAGES`. */
  images?: DockerImages;
  /** Monotonic clock in ms for command durations; defaults to `performance.now()`. */
  now?: () => number;
}

async function createDockerSandbox(
  run: DockerCommandRunner,
  images: DockerImages,
  now: () => number,
  options: SandboxCreateOptions,
): Promise<Sandbox> {
  const { runtime, limits, signal } = options;
  signal?.throwIfAborted();
  const image = Object.hasOwn(images, runtime) ? images[runtime] : undefined;
  if (image === undefined || !validLimits(limits)) {
    throw new SandboxError("create_failed", { cause: new Error("Unknown sandbox runtime or invalid limits.") });
  }

  const name = `${DOCKER_CONTAINER_NAME_PREFIX}${randomUUID()}`;
  let result: DockerCommandResult;
  try {
    result = await run(dockerRunArgs(name, image, limits), {
      timeoutMs: DOCKER_CREATE_TIMEOUT_MS,
      signal,
      maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
    });
  } catch (error) {
    // The daemon may have created the container before the CLI failed or was killed: remove it by name.
    await removeQuietly(run, name);
    if (signal?.aborted) throw signal.reason;
    throw new SandboxError(isCliNotFound(error) ? "unavailable" : "create_failed", { cause: error });
  }

  const id = result.stdout.trim();
  if (result.timedOut || result.exitCode !== 0 || !CONTAINER_ID_PATTERN.test(id)) {
    await removeQuietly(run, name);
    signal?.throwIfAborted();
    const cause =
      result.timedOut || result.exitCode !== 0 ? failure("docker run", result) : new Error("No container id.");
    throw new SandboxError("create_failed", { cause });
  }
  if (signal?.aborted) {
    await removeQuietly(run, id);
    throw signal.reason;
  }
  return dockerSandbox({ run, id, limits, now });
}

/**
 * A `SandboxProvider` (`kind: "docker"`) that starts one hardened container per sandbox. It does not check that
 * Docker works; use `checkDockerAvailability` first. Throws `TypeError` for an invalid image reference.
 */
export function createDockerSandboxProvider(options: DockerSandboxProviderOptions = {}): SandboxProvider {
  const run = options.run ?? defaultDockerRunner;
  const images = checkedImages(options.images ?? DOCKER_IMAGES);
  const now = options.now ?? (() => performance.now());
  return {
    kind: "docker",
    create: (createOptions) => createDockerSandbox(run, images, now, createOptions),
  };
}

/** Fixed reasons of `checkDockerAvailability` (shown to operators; never stderr). */
export const DOCKER_CLI_NOT_FOUND_REASON = "Docker CLI not found";
export const DOCKER_DAEMON_UNREACHABLE_REASON = "Docker daemon not reachable";

/** The reason for an image that is not present, with the command that fixes it. */
export function dockerImageMissingReason(image: string): string {
  return `Docker image ${image} is not present (run: docker pull ${image})`;
}

/**
 * Whether Docker sandboxes can run here: `docker version --format {{.Server.Version}}` (5 s) answers, then each
 * image is present (`docker image inspect`). Never pulls. Resolves to the provider (same runner and images) or a
 * fixed reason; never rejects for Docker failures (throws `TypeError` only for an invalid image reference).
 */
export async function checkDockerAvailability(
  options: DockerSandboxProviderOptions = {},
): Promise<SandboxAvailability> {
  const run = options.run ?? defaultDockerRunner;
  const images = checkedImages(options.images ?? DOCKER_IMAGES);
  const unavailable = (reason: string): SandboxAvailability => ({ available: false, reason });

  try {
    const version = await run(["version", "--format", "{{.Server.Version}}"], {
      timeoutMs: DOCKER_VERSION_TIMEOUT_MS,
      maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
    });
    if (version.timedOut || version.exitCode !== 0 || version.stdout.trim() === "") {
      return unavailable(DOCKER_DAEMON_UNREACHABLE_REASON);
    }
  } catch (error) {
    return unavailable(isCliNotFound(error) ? DOCKER_CLI_NOT_FOUND_REASON : DOCKER_DAEMON_UNREACHABLE_REASON);
  }

  for (const image of new Set(SANDBOX_RUNTIMES.map((runtime) => images[runtime]))) {
    let result: DockerCommandResult;
    try {
      result = await run(["image", "inspect", "--format", "{{.Id}}", image], {
        timeoutMs: DOCKER_INSPECT_TIMEOUT_MS,
        maxOutputBytes: DOCKER_CONTROL_OUTPUT_BYTES,
      });
    } catch {
      return unavailable(DOCKER_DAEMON_UNREACHABLE_REASON);
    }
    if (result.timedOut) return unavailable(DOCKER_DAEMON_UNREACHABLE_REASON);
    if (result.exitCode !== 0) return unavailable(dockerImageMissingReason(image));
  }

  return { available: true, provider: createDockerSandboxProvider({ ...options, run, images }) };
}
