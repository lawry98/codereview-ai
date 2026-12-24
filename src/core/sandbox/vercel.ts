/**
 * Vercel Sandbox adapter (P4; Node-only): a `SandboxProvider` over the official `@vercel/sandbox` SDK (DECISIONS
 * P4-plan-14), which is imported lazily (`loadVercelSandboxSdk`, a dynamic `import()`), so nothing loads it unless
 * this adapter is used (`SANDBOX_PROVIDER=vercel`; the SDK needs Node >= 22.19, our `engines` say >= 20.9).
 *
 * Each sandbox is one Firecracker microVM from a Vercel managed image (`vercel/sandbox/node:22`,
 * `vercel/sandbox/python:3.14`; SDK 5 has images instead of the older `runtime` union) with 1 vCPU (Vercel gives
 * 2048 MB per vCPU; memory, pids and disk limits are not settable), a lifetime of `limits.lifetimeMs`, the SDK's
 * `"deny-all"` network policy, no exposed ports and no persistence (`persistent: false`: no snapshot, no restore).
 * Nothing from the host reaches it: no sandbox-level `env`, every command runs with `env: {}` and `sudo: false`, files
 * are uploaded as in-memory content under `/vercel/sandbox` (never `localPath`), and commands are argv under an
 * in-sandbox `timeout -s KILL` plus the SDK's own kill and a local watchdog.
 *
 * Exit status: the SDK reports `exitCode ?? 0`, so a code lost on its reconnect path would read as a passing test.
 * `run` therefore wraps the fixed argv in a constant `sh` script that prints the real status after the command, on a
 * last stdout line carrying a per-run random marker (`VERCEL_RUN_SCRIPT`; the argv is passed as positional
 * parameters, never interpolated into the script). Only that line decides the exit code; it is removed from the
 * output, and a missing or garbled line is `run_failed`, never an exit code (DECISIONS orchestrator-02).
 *
 * Every call after `create` goes through the create call's `Session`, never the `Sandbox` wrapper: the wrapper
 * resumes a stopped sandbox and retries, which here would rerun a test in a fresh, empty VM and could present
 * "file not found" as a failing test.
 *
 * Credentials: on Vercel the SDK's own OIDC (nothing passed); elsewhere `{ token, teamId, projectId }` passed
 * explicitly. Failures throw `SandboxError` with fixed messages; the `cause` names the operation, the error class and
 * the HTTP status only (SDK errors carry the response body). Aborts reject with the signal's reason. Tests inject a
 * fake SDK, so no Vercel API call is made.
 */
import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import { normaliseSourcePath } from "../source/paths";
import { maxSandboxWriteBytes, maxSandboxWriteFiles } from "./docker";
import {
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

// ---------------------------------------------------------------------------------------------------------------
// Narrow view of the SDK: only the calls this adapter makes. `loadVercelSandboxSdk` returns the real module typed as
// this interface, so `tsc` checks the shapes against the installed `.d.ts`.
// ---------------------------------------------------------------------------------------------------------------

/** Explicit API credentials (off Vercel). On Vercel none are passed and the SDK uses the deployment's OIDC token. */
export type VercelSdkCredentials = {
  token: string;
  teamId: string;
  projectId: string;
};

/** `Sandbox.create` parameters this adapter always sends (a type alias: the SDK's parameter has an index signature). */
export type VercelSandboxBaseCreateParams = {
  image: string;
  resources: { vcpus: number };
  /** Lifetime in ms before the sandbox auto-terminates. */
  timeout: number;
  networkPolicy: "deny-all";
  persistent: false;
  signal?: AbortSignal;
};

/** `Sandbox.create` parameters: no credentials (OIDC on Vercel) or all three (as the SDK requires). */
export type VercelSandboxCreateParams =
  | VercelSandboxBaseCreateParams
  | (VercelSandboxBaseCreateParams & VercelSdkCredentials);

/** One file for `Session.writeFiles`: in-memory content only (the SDK's `localPath` would read a host file). */
export interface VercelSandboxFileWrite {
  path: string;
  content: string;
}

/** `Session.runCommand` parameters this adapter sends (waits for the exit; output streamed into `stdout`/`stderr`). */
export interface VercelSandboxCommandParams {
  cmd: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  sudo: false;
  stdout: Writable;
  stderr: Writable;
  signal: AbortSignal;
  /** The sandbox kills the process with SIGKILL after this long. */
  timeoutMs: number;
}

export interface VercelSandboxCommandFinished {
  exitCode: number;
}

/** The running VM of a sandbox. Calls on it never resume or recreate anything. */
export interface VercelSandboxSession {
  writeFiles(files: VercelSandboxFileWrite[], opts?: { signal?: AbortSignal }): Promise<void>;
  runCommand(params: VercelSandboxCommandParams): Promise<VercelSandboxCommandFinished>;
}

export interface VercelSandboxInstance {
  currentSession(): VercelSandboxSession;
  stop(opts?: { signal?: AbortSignal }): Promise<unknown>;
}

/** The part of the `@vercel/sandbox` module this adapter uses. */
export interface VercelSandboxSdk {
  Sandbox: {
    create(params: VercelSandboxCreateParams): Promise<VercelSandboxInstance>;
  };
}

/** Loads the SDK module (lazy: called only when a Vercel sandbox is checked or created). Injectable for tests. */
export type VercelSandboxSdkLoader = () => Promise<VercelSandboxSdk>;

/** The real SDK, imported on first use only (never at module load; client bundles and default deploys skip it). */
export const loadVercelSandboxSdk: VercelSandboxSdkLoader = () => import("@vercel/sandbox");

// ---------------------------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------------------------

/** Vercel managed image per runtime (the SDK's `ManagedImage` union has `node:22` and `python:3.14`). */
export const VERCEL_SANDBOX_IMAGES: Readonly<Record<SandboxRuntime, string>> = Object.freeze({
  node: "vercel/sandbox/node:22",
  python: "vercel/sandbox/python:3.14",
});

/** Workspace root inside the VM (the managed images' default working directory); file paths are relative to it. */
export const VERCEL_SANDBOX_ROOT = "/vercel/sandbox";
/** vCPUs per sandbox (the plan's 1 CPU; Vercel allocates 2048 MB of memory per vCPU). */
export const VERCEL_SANDBOX_VCPUS = 1;
/** Network policy of every sandbox: no outbound traffic at all. */
export const VERCEL_NETWORK_POLICY = "deny-all";

/** Wall time of `Sandbox.create` (a microVM boots in seconds). */
export const VERCEL_CREATE_TIMEOUT_MS = 60_000;
/** Wall time of one `writeFiles` upload (at most `maxSandboxWriteBytes`, about 1.2 MB). */
export const VERCEL_WRITE_TIMEOUT_MS = 30_000;
/** Wall time of each helper command (`rm -f`, `mkdir -p`) before a write. */
export const VERCEL_HELPER_TIMEOUT_MS = 15_000;
/** Wall time of `stop` on dispose (the sandbox also ends by itself after its lifetime). */
export const VERCEL_STOP_TIMEOUT_MS = 30_000;
/** The SDK kills a command this long after its time limit (the in-sandbox `timeout` acts first). */
export const VERCEL_COMMAND_KILL_GRACE_MS = 5_000;
/** The adapter stops waiting for a command this long after its time limit (the SDK's kill or result came late). */
export const VERCEL_COMMAND_ABANDON_GRACE_MS = 15_000;

/** Fixed reasons of `checkVercelAvailability` (shown to operators). */
export const VERCEL_CREDENTIALS_MISSING_REASON =
  "Vercel Sandbox needs VERCEL_TOKEN, VERCEL_ORG_ID and VERCEL_PROJECT_ID when not running on Vercel";
export const VERCEL_SDK_UNAVAILABLE_REASON = "Vercel Sandbox SDK (@vercel/sandbox) could not be loaded";

/**
 * The constant script `run` executes as `sh -c VERCEL_RUN_SCRIPT sh <marker> timeout -s KILL <s> <argv...>`: it runs
 * the positional parameters as one command (no word splitting, globbing or parsing of the argv), then prints a newline,
 * the marker and the command's exit status as the last line of stdout. The shell finds `timeout` even with `env: {}`
 * (shells fall back to a default PATH).
 */
export const VERCEL_RUN_SCRIPT = `m=$1; shift; "$@"; printf '\\n%s%s\\n' "$m" "$?"`;
/** Start of the per-run exit marker (`<prefix><32 random hex digits>=`, followed by the status). */
export const VERCEL_EXIT_MARKER_PREFIX = "CODEREVIEW_AI_EXIT_";
/** Trailing stdout bytes kept apart from the capped output, so the exit line is found after any amount of output. */
const EXIT_LINE_TAIL_BYTES = 256;
/** The exit line after its marker: a plain status 0..255 and the final newline, nothing else. */
const EXIT_STATUS_PATTERN = /^(0|[1-9][0-9]{0,2})\n$/;

/** Exit codes of a command ended by the time limit or SIGKILL: `timeout` (124) and 128 + 9 (time or memory kill). */
const KILLED_EXIT_CODES: ReadonlySet<number> = new Set([124, 137]);
/**
 * Exit codes that mean the command never ran as asked: `timeout` itself failed (125), the program cannot be invoked
 * (126) or found (127). The test runners exit 0 or 1, so treating these as a failing test could present an
 * infrastructure failure as a reproduced bug.
 */
const COMMAND_NOT_RUN_EXIT_CODES: ReadonlySet<number> = new Set([125, 126, 127]);
/** Most vCPUs Vercel offers (Enterprise). */
const MAX_VCPUS = 32;

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

/** Credentials as configuration may hold them (unset, null or blank means missing). */
export interface VercelSandboxCredentials {
  token?: string | null;
  teamId?: string | null;
  projectId?: string | null;
}

const present = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** All three credentials, trimmed, or null when any is missing or blank. */
export function completeVercelCredentials(
  credentials: VercelSandboxCredentials | null | undefined,
): VercelSdkCredentials | null {
  if (typeof credentials !== "object" || credentials === null) return null;
  const { token, teamId, projectId } = credentials;
  if (!present(token) || !present(teamId) || !present(projectId)) return null;
  return { token: token.trim(), teamId: teamId.trim(), projectId: projectId.trim() };
}

/** Whether a loaded module has the one entry point the adapter starts from. */
function isSdk(value: unknown): value is VercelSandboxSdk {
  const sandbox = (value as { Sandbox?: { create?: unknown } } | null | undefined)?.Sandbox;
  return typeof sandbox?.create === "function";
}

/**
 * A description of a failed SDK call for `SandboxError.cause`: the operation, the error's class name and the HTTP
 * status only. Never the SDK's message, URL, response body or the token.
 */
function sdkFailure(operation: string, error: unknown): Error {
  const details: string[] = [];
  const name = error instanceof Error ? error.name : undefined;
  if (typeof name === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name)) details.push(name);
  const status = (error as { response?: { status?: unknown } } | null | undefined)?.response?.status;
  if (Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599) {
    details.push(`HTTP ${status as number}`);
  }
  return new Error(`Vercel Sandbox ${operation} failed${details.length > 0 ? ` (${details.join(", ")})` : ""}.`);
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

interface CappedSink {
  stream: Writable;
  /** The first `maxBytes` bytes as text, cut on a character boundary. */
  text(): string;
  /** The first `maxBytes + 3` bytes (raw). */
  head(): Buffer;
  /** The last `tailBytes` bytes (raw). */
  tail(): Buffer;
  /** Every byte written, counted. */
  total(): number;
}

/**
 * A writable stream that keeps a stream's first `maxBytes` bytes (plus a few for a character boundary), its last
 * `tailBytes` bytes and its total size.
 */
function cappedSink(maxBytes: number, tailBytes = 0): CappedSink {
  const keep = maxBytes + 3;
  const chunks: Buffer[] = [];
  let size = 0;
  let total = 0;
  let tail = Buffer.alloc(0);
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (size < keep) {
        const part = buffer.subarray(0, keep - size);
        chunks.push(part);
        size += part.length;
      }
      total += buffer.length;
      if (tailBytes > 0) {
        tail = Buffer.concat([tail, buffer.subarray(Math.max(0, buffer.length - tailBytes))]);
        tail = tail.subarray(Math.max(0, tail.length - tailBytes));
      }
      callback();
    },
  });
  const head = () => Buffer.concat(chunks);
  return {
    stream,
    text: () => truncateUtf8(head(), maxBytes).toString("utf8"),
    head,
    tail: () => tail,
    total: () => total,
  };
}

/**
 * Splits `run`'s exit line off the stdout `sink`: the stdout the command itself wrote (the first `maxBytes`, without
 * the exit line) and the status printed after `marker`. `exitCode` is null when the last line is missing or is not
 * exactly `<marker><0..255>` followed by the final newline (output after it, a cut stream, any other text).
 */
function splitExitLine(
  sink: CappedSink,
  marker: string,
  maxBytes: number,
): { stdout: string; exitCode: number | null } {
  const tail = sink.tail();
  const at = tail.lastIndexOf(`\n${marker}`);
  if (at < 0) return { stdout: sink.text(), exitCode: null };
  const match = EXIT_STATUS_PATTERN.exec(tail.subarray(at + 1 + marker.length).toString("latin1"));
  const status = match ? Number(match[1]) : null;
  // The command's own stdout ends where the exit line's leading newline starts.
  const ownBytes = sink.total() - (tail.length - at);
  return {
    stdout: truncateUtf8(sink.head().subarray(0, Math.max(0, ownBytes)), maxBytes).toString("utf8"),
    exitCode: status !== null && status <= 255 ? status : null,
  };
}

/** stdout then stderr (a newline between them when stdout does not end with one), capped at `maxBytes`. */
function combinedOutput(stdout: string, stderr: string, maxBytes: number): string {
  const separator = stdout !== "" && stderr !== "" && !stdout.endsWith("\n") ? "\n" : "";
  return capUtf8(`${stdout}${separator}${stderr}`, maxBytes);
}

type SdkOutcome<T> = { status: "ok"; value: T } | { status: "timeout" } | { status: "error"; error: unknown };

/**
 * Runs one SDK call with its own abort signal: resolves with its value, its error, or `timeout` after `timeoutMs`
 * (the call is then aborted and no longer awaited); rejects with `signal.reason` when the caller aborts. A value that
 * arrives after a timeout or an abort goes to `onLate` (used to stop a sandbox created too late).
 */
async function settleSdkCall<T>(
  call: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
  onLate?: (value: T) => void,
): Promise<SdkOutcome<T>> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  // Set synchronously when the timeout or the abort wins, so a value arriving afterwards goes to `onLate`.
  let interruptedFirst = false;
  const interrupted = new Promise<SdkOutcome<T>>((resolve, reject) => {
    timer = setTimeout(() => {
      interruptedFirst = true;
      controller.abort(new Error("The Vercel Sandbox call timed out."));
      resolve({ status: "timeout" });
    }, timeoutMs);
    if (signal) {
      onAbort = () => {
        interruptedFirst = true;
        controller.abort(signal.reason);
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  let attempt: Promise<SdkOutcome<T>>;
  try {
    attempt = call(controller.signal).then(
      (value): SdkOutcome<T> => {
        if (interruptedFirst) onLate?.(value);
        return { status: "ok", value };
      },
      (error: unknown): SdkOutcome<T> => ({ status: "error", error }),
    );
  } catch (error) {
    attempt = Promise.resolve({ status: "error", error });
  }
  try {
    return await Promise.race([attempt, interrupted]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

/** Stops a sandbox; best effort (never throws, no caller signal: cleanup must run after an abort). */
async function stopQuietly(sandbox: VercelSandboxInstance): Promise<void> {
  try {
    await settleSdkCall((signal) => sandbox.stop({ signal }), VERCEL_STOP_TIMEOUT_MS);
  } catch {
    // Best effort: the sandbox also ends by itself after its lifetime (`timeout`).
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

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/** Limits the adapter turns into SDK parameters or caps must be plain positive numbers. */
function validLimits(limits: SandboxLimits): boolean {
  return (
    typeof limits === "object" &&
    limits !== null &&
    isPositiveFinite(limits.cpus) &&
    Math.ceil(limits.cpus) <= MAX_VCPUS &&
    isPositiveFinite(limits.commandTimeoutMs) &&
    isPositiveFinite(limits.lifetimeMs) &&
    Number.isSafeInteger(limits.maxOutputBytes) &&
    limits.maxOutputBytes > 0 &&
    Number.isSafeInteger(limits.maxWorkspaceFiles) &&
    limits.maxWorkspaceFiles >= 0 &&
    Number.isSafeInteger(limits.maxWorkspaceBytes) &&
    limits.maxWorkspaceBytes >= 0
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Sandbox
// ---------------------------------------------------------------------------------------------------------------

interface VercelSandboxContext {
  sandbox: VercelSandboxInstance;
  session: VercelSandboxSession;
  limits: SandboxLimits;
  now: () => number;
}

function vercelSandbox({ sandbox, session, limits, now }: VercelSandboxContext): Sandbox {
  let disposal: Promise<void> | null = null;
  // Once a command has run, the workspace may hold symlinks it created; writes then remove paths first.
  let commandRan = false;
  const dispose = () => {
    disposal ??= stopQuietly(sandbox);
    return disposal;
  };

  /** One helper command (exit 0 expected); any failure is a `SandboxError(kind)`, an abort rejects with the reason. */
  async function helper(args: string[], kind: SandboxErrorKind, signal?: AbortSignal): Promise<void> {
    const sink = cappedSink(1);
    const outcome = await settleSdkCall(
      (callSignal) =>
        session.runCommand({
          cmd: args[0],
          args: args.slice(1),
          cwd: VERCEL_SANDBOX_ROOT,
          env: {},
          sudo: false,
          stdout: sink.stream,
          stderr: sink.stream,
          signal: callSignal,
          timeoutMs: VERCEL_HELPER_TIMEOUT_MS,
        }),
      VERCEL_HELPER_TIMEOUT_MS + VERCEL_COMMAND_KILL_GRACE_MS,
      signal,
    );
    signal?.throwIfAborted();
    if (outcome.status === "timeout") {
      throw new SandboxError(kind, { cause: new Error(`Vercel Sandbox ${args[0]} timed out.`) });
    }
    if (outcome.status === "error") throw new SandboxError(kind, { cause: sdkFailure(args[0], outcome.error) });
    const exitCode = outcome.value?.exitCode;
    if (exitCode !== 0) {
      throw new SandboxError(kind, {
        cause: new Error(`Vercel Sandbox ${args[0]} exited with code ${Number.isInteger(exitCode) ? exitCode : "?"}.`),
      });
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

      const targets = paths.map((path) => `${VERCEL_SANDBOX_ROOT}/${path}`);
      try {
        // Replace, do not follow: a command may have left a symlink at a path (contained either way: an isolated VM
        // with no network), so the fix phase removes the paths before writing them again.
        if (commandRan) await helper(["rm", "-f", ...targets], "write_failed", signal);
        const directories = [
          ...new Set(
            paths.filter((path) => path.includes("/")).map((path) => path.slice(0, path.lastIndexOf("/"))),
          ),
        ];
        if (directories.length > 0) {
          await helper(
            ["mkdir", "-p", ...directories.map((directory) => `${VERCEL_SANDBOX_ROOT}/${directory}`)],
            "write_failed",
            signal,
          );
        }
        const outcome = await settleSdkCall(
          (callSignal) =>
            session.writeFiles(
              files.map((file, index) => ({ path: targets[index], content: file.content })),
              { signal: callSignal },
            ),
          VERCEL_WRITE_TIMEOUT_MS,
          signal,
        );
        signal?.throwIfAborted();
        if (outcome.status === "timeout") {
          throw new SandboxError("write_failed", { cause: new Error("Vercel Sandbox writeFiles timed out.") });
        }
        if (outcome.status === "error") {
          throw new SandboxError("write_failed", { cause: sdkFailure("writeFiles", outcome.error) });
        }
      } catch (error) {
        // A failed write leaves the workspace in an unknown state: stop the VM now (dispose stays idempotent).
        if (!signal?.aborted) await dispose();
        throw error;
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
      const marker = `${VERCEL_EXIT_MARKER_PREFIX}${randomUUID().replaceAll("-", "")}=`;
      const stdout = cappedSink(limits.maxOutputBytes, EXIT_LINE_TAIL_BYTES);
      const stderr = cappedSink(limits.maxOutputBytes);
      const started = now();
      const outcome = await settleSdkCall(
        (callSignal) =>
          session.runCommand({
            cmd: "sh",
            // The argv stays separate positional parameters: never part of the script text.
            args: ["-c", VERCEL_RUN_SCRIPT, "sh", marker, "timeout", "-s", "KILL", String(seconds), ...argv],
            cwd: VERCEL_SANDBOX_ROOT,
            env: {},
            sudo: false,
            stdout: stdout.stream,
            stderr: stderr.stream,
            signal: callSignal,
            timeoutMs: limitMs + VERCEL_COMMAND_KILL_GRACE_MS,
          }),
        limitMs + VERCEL_COMMAND_ABANDON_GRACE_MS,
        signal,
      );
      signal?.throwIfAborted();
      const durationMs = Math.max(0, Math.round(now() - started));
      const exitLine = splitExitLine(stdout, marker, limits.maxOutputBytes);
      const output = combinedOutput(exitLine.stdout, stderr.text(), limits.maxOutputBytes);

      // No result long after the limit: the in-sandbox and SDK kills did not end the call. Unknown outcome, killed.
      if (outcome.status === "timeout") return { exitCode: null, output, durationMs, timedOut: true };
      if (outcome.status === "error") {
        throw new SandboxError("run_failed", { cause: sdkFailure("runCommand", outcome.error) });
      }
      // Only the exit line gives the exit code, never the SDK's `exitCode` (it defaults a lost code to 0). No exit line
      // (the shell was killed, e.g. by the SDK's kill, or the logs were lost) or a garbled one is an unknown fate. The
      // shell itself exits 0 once it printed the line; any other status it reports means it did not end normally.
      const { exitCode } = exitLine;
      if (exitCode === null || outcome.value?.exitCode !== 0) {
        throw new SandboxError("run_failed", { cause: new Error("Vercel Sandbox runCommand gave no exit status.") });
      }
      // The in-sandbox `timeout` at the limit, or SIGKILL (memory) before it.
      if (KILLED_EXIT_CODES.has(exitCode)) {
        return { exitCode: null, output, durationMs, timedOut: durationMs >= limitMs };
      }
      if (COMMAND_NOT_RUN_EXIT_CODES.has(exitCode)) {
        throw new SandboxError("run_failed", {
          cause: new Error(`Vercel Sandbox runCommand exited with code ${exitCode}.`),
        });
      }
      return { exitCode, output, durationMs, timedOut: false };
    },

    dispose,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Provider and availability
// ---------------------------------------------------------------------------------------------------------------

export interface VercelSandboxProviderOptions {
  /** Running on Vercel (`VERCEL` set): the SDK authenticates with the deployment's OIDC token; nothing is passed. */
  onVercel: boolean;
  /** Off Vercel: all three are required and passed to `Sandbox.create` explicitly. Ignored on Vercel. */
  credentials?: VercelSandboxCredentials | null;
  /** Loads the SDK; defaults to `loadVercelSandboxSdk` (dynamic import). Tests inject a fake module. */
  loadSdk?: VercelSandboxSdkLoader;
  /** Monotonic clock in ms for command durations; defaults to `performance.now()`. */
  now?: () => number;
}

async function createVercelSandbox(
  options: VercelSandboxProviderOptions,
  loadSdk: VercelSandboxSdkLoader,
  now: () => number,
  createOptions: SandboxCreateOptions,
): Promise<Sandbox> {
  const { runtime, limits, signal } = createOptions;
  signal?.throwIfAborted();
  const image = Object.hasOwn(VERCEL_SANDBOX_IMAGES, runtime) ? VERCEL_SANDBOX_IMAGES[runtime] : undefined;
  if (image === undefined || !validLimits(limits)) {
    throw new SandboxError("create_failed", { cause: new Error("Unknown sandbox runtime or invalid limits.") });
  }
  const credentials = options.onVercel === true ? null : completeVercelCredentials(options.credentials);
  if (options.onVercel !== true && credentials === null) {
    throw new SandboxError("unavailable", { cause: new Error("Vercel Sandbox credentials are missing.") });
  }

  let sdk: unknown;
  try {
    sdk = await loadSdk();
  } catch (error) {
    signal?.throwIfAborted();
    throw new SandboxError("unavailable", { cause: sdkFailure("SDK import", error) });
  }
  signal?.throwIfAborted();
  if (!isSdk(sdk)) throw new SandboxError("unavailable", { cause: new Error("Vercel Sandbox SDK has no Sandbox.") });
  const { Sandbox: SdkSandbox } = sdk;

  const base: VercelSandboxBaseCreateParams = {
    image,
    resources: { vcpus: Math.max(VERCEL_SANDBOX_VCPUS, Math.ceil(limits.cpus)) },
    timeout: Math.ceil(limits.lifetimeMs),
    networkPolicy: VERCEL_NETWORK_POLICY,
    persistent: false,
  };
  const params: VercelSandboxCreateParams = credentials === null ? base : { ...base, ...credentials };
  const outcome = await settleSdkCall(
    (callSignal) => SdkSandbox.create({ ...params, signal: callSignal }),
    VERCEL_CREATE_TIMEOUT_MS,
    signal,
    // Created after we stopped waiting (timeout or abort): stop it instead of leaving it to its lifetime.
    (late) => void stopQuietly(late),
  );
  if (outcome.status === "timeout") {
    throw new SandboxError("create_failed", { cause: new Error("Vercel Sandbox create timed out.") });
  }
  if (outcome.status === "error") {
    signal?.throwIfAborted();
    throw new SandboxError("create_failed", { cause: sdkFailure("create", outcome.error) });
  }
  const sandbox = outcome.value;
  if (signal?.aborted) {
    await stopQuietly(sandbox);
    throw signal.reason;
  }
  let session: VercelSandboxSession;
  try {
    session = sandbox.currentSession();
    if (typeof session?.runCommand !== "function" || typeof session.writeFiles !== "function") {
      throw new Error("No usable session.");
    }
  } catch (error) {
    await stopQuietly(sandbox);
    throw new SandboxError("create_failed", { cause: sdkFailure("session", error) });
  }
  return vercelSandbox({ sandbox, session, limits, now });
}

/**
 * A `SandboxProvider` (`kind: "vercel"`) that starts one Vercel Sandbox microVM per sandbox. It makes no network call
 * until `create`; use `checkVercelAvailability` first. Off Vercel without all three credentials, `create` throws
 * `SandboxError("unavailable")` before loading the SDK.
 */
export function createVercelSandboxProvider(options: VercelSandboxProviderOptions): SandboxProvider {
  const loadSdk = options.loadSdk ?? loadVercelSandboxSdk;
  const now = options.now ?? (() => performance.now());
  return {
    kind: "vercel",
    create: (createOptions) => createVercelSandbox(options, loadSdk, now, createOptions),
  };
}

/**
 * Whether Vercel sandboxes can run here, without any network call: on Vercel (OIDC) or with all three credentials,
 * and the SDK module loads. Resolves to the provider (reusing the loaded module) or a fixed reason; never rejects.
 */
export async function checkVercelAvailability(options: VercelSandboxProviderOptions): Promise<SandboxAvailability> {
  if (options.onVercel !== true && completeVercelCredentials(options.credentials) === null) {
    return { available: false, reason: VERCEL_CREDENTIALS_MISSING_REASON };
  }
  let sdk: unknown;
  try {
    sdk = await (options.loadSdk ?? loadVercelSandboxSdk)();
  } catch {
    return { available: false, reason: VERCEL_SDK_UNAVAILABLE_REASON };
  }
  if (!isSdk(sdk)) return { available: false, reason: VERCEL_SDK_UNAVAILABLE_REASON };
  const loaded = sdk;
  return { available: true, provider: createVercelSandboxProvider({ ...options, loadSdk: async () => loaded }) };
}
