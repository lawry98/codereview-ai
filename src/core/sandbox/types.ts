/**
 * The provider-neutral sandbox contract (P4). PR code and model-written tests run ONLY inside a `Sandbox`: no
 * network, a non-root user, CPU/memory/pid/disk/time limits and no secrets in its environment. The host never
 * executes them. Adapters (`docker.ts`, `vercel.ts`) implement `SandboxProvider`; the proof flow (`prove.ts`) only
 * sees these shapes, and tests inject fakes.
 *
 * Paths are relative to the adapter's workspace root and already normalised (`normaliseSourcePath`); adapters check
 * them again before writing. Commands are argv arrays chosen by core (`testCommand` in `runtimes.ts`), never a shell
 * string and never model-chosen.
 *
 * SDK-free and type-only imports (no Node or browser APIs), so client components may import it
 * (`@/core/sandbox/types`): the timeline derives a proof's status with the same `sandboxProofStatus`.
 */
import type { RunEventOf, SandboxKind, SandboxLanguage } from "../events";

export type { SandboxKind, SandboxLanguage };

/** Runtimes a sandbox can be created with: `node` runs JavaScript and TypeScript tests, `python` Python tests. */
export const SANDBOX_RUNTIMES = ["node", "python"] as const;
export type SandboxRuntime = (typeof SANDBOX_RUNTIMES)[number];

/** Resource and size limits of one sandbox and of the proof stage. */
export interface SandboxLimits {
  /** CPU cores. */
  cpus: number;
  /** Memory in MB (swap equals memory: no extra swap). */
  memoryMb: number;
  /** Most processes/threads inside the sandbox. */
  pids: number;
  /** Size of the writable workspace in MB. */
  diskMb: number;
  /** Wall time of one command; the process is killed at the limit (`timedOut`). */
  commandTimeoutMs: number;
  /** Lifetime of one sandbox; adapters stop it after this even if `dispose` is never called. */
  lifetimeMs: number;
  /** Most bytes of combined stdout + stderr kept from one command. */
  maxOutputBytes: number;
  /** Most findings proved per run. */
  maxProofs: number;
  /** Most files copied into a workspace (`buildSandboxWorkspace`). */
  maxWorkspaceFiles: number;
  /** Most UTF-8 bytes copied into a workspace (`buildSandboxWorkspace`). */
  maxWorkspaceBytes: number;
}

/** Defaults for every sandbox (ARCHITECTURE "Sandbox"). Frozen: copy before changing. */
export const DEFAULT_SANDBOX_LIMITS: Readonly<SandboxLimits> = Object.freeze({
  cpus: 1,
  memoryMb: 512,
  pids: 128,
  diskMb: 64,
  commandTimeoutMs: 30_000,
  lifetimeMs: 180_000,
  maxOutputBytes: 65_536,
  maxProofs: 2,
  maxWorkspaceFiles: 60,
  maxWorkspaceBytes: 1_000_000,
});

/** One text file written into a sandbox. `path` is normalised and relative to the workspace root. Untrusted. */
export interface SandboxFile {
  path: string;
  content: string;
}

/** Result of one command. `output` is stdout + stderr, capped by the adapter; untrusted (truncate and redact it). */
export interface SandboxCommandResult {
  /** Process exit code; `null` when the process was killed (time limit, resource limit). */
  exitCode: number | null;
  output: string;
  durationMs: number;
  /** True when the command hit its time limit and was killed (`exitCode` is then `null`). */
  timedOut: boolean;
}

export interface SandboxCallOptions {
  /** Aborts the call; it then rejects with the abort reason (adapters still kill what they started). */
  signal?: AbortSignal;
}

export interface SandboxRunOptions extends SandboxCallOptions {
  /** Wall-time limit of this command (at most the sandbox's `commandTimeoutMs`). */
  timeoutMs: number;
}

/**
 * One isolated, short-lived environment. Methods throw `SandboxError` (fixed messages) on infrastructure failures
 * and reject with the abort reason when their signal aborts. A non-zero exit code is a result, not an error.
 */
export interface Sandbox {
  /** Writes (creates or replaces) text files under the workspace root, creating parent directories. */
  writeFiles(files: readonly SandboxFile[], options?: SandboxCallOptions): Promise<void>;
  /** Runs `argv` (no shell) with the workspace root as working directory. */
  run(argv: readonly string[], options: SandboxRunOptions): Promise<SandboxCommandResult>;
  /** Stops and removes the sandbox. Idempotent; never throws. */
  dispose(): Promise<void>;
}

export interface SandboxCreateOptions extends SandboxCallOptions {
  runtime: SandboxRuntime;
  limits: SandboxLimits;
}

/** Creates sandboxes of one kind. One fresh sandbox per proof; the caller always disposes it. */
export interface SandboxProvider {
  readonly kind: SandboxKind;
  create(options: SandboxCreateOptions): Promise<Sandbox>;
}

/** Whether proofs can run: the provider to use, or a fixed, human-readable reason why not. */
export type SandboxAvailability =
  | { available: true; provider: SandboxProvider }
  | { available: false; reason: string };

export const SANDBOX_ERROR_KINDS = [
  "unavailable",
  "create_failed",
  "write_failed",
  "invalid_path",
  "too_large",
  "run_failed",
] as const;
export type SandboxErrorKind = (typeof SANDBOX_ERROR_KINDS)[number];

/** The fixed message of each `SandboxError` kind (also what `sandbox_result.error` shows). */
export const SANDBOX_ERROR_MESSAGES: Readonly<Record<SandboxErrorKind, string>> = Object.freeze({
  unavailable: "The sandbox is not available.",
  create_failed: "The sandbox could not be started.",
  write_failed: "The files could not be written to the sandbox.",
  invalid_path: "A file path for the sandbox is not valid.",
  too_large: "The files are too large for the sandbox.",
  run_failed: "The command could not be run in the sandbox.",
});

/** Message for any other failure of a sandbox step (`sandboxErrorMessage` of a non-`SandboxError`). */
export const GENERIC_SANDBOX_ERROR_MESSAGE = "The sandbox failed.";

/**
 * An infrastructure failure of a sandbox adapter (start, write, run). The message is always the kind's fixed text:
 * never raw stderr, an SDK message, a URL or a token. Keep the original error as `cause` for debugging only; it is
 * never shown, emitted or stored.
 */
export class SandboxError extends Error {
  readonly kind: SandboxErrorKind;

  constructor(kind: SandboxErrorKind, options: { cause?: unknown } = {}) {
    super(SANDBOX_ERROR_MESSAGES[kind], options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SandboxError";
    this.kind = kind;
  }
}

/** True when `error` is a `SandboxError`. */
export function isSandboxError(error: unknown): error is SandboxError {
  return error instanceof SandboxError;
}

/** The safe text for `sandbox_result.error`: a `SandboxError`'s fixed message, else a generic one. */
export function sandboxErrorMessage(error: unknown): string {
  return error instanceof SandboxError ? SANDBOX_ERROR_MESSAGES[error.kind] : GENERIC_SANDBOX_ERROR_MESSAGE;
}

/**
 * What a proof showed, derived only from its two runs (`sandboxProofStatus`):
 * - `proven`: the test failed on the current code (with an exit code) and passed after the edits;
 * - `reproduced`: the test failed on the current code; no fix run gave an answer (none, not applicable, killed);
 * - `fix_failed`: the test failed on the current code and still failed (with an exit code) after the edits;
 * - `not_reproduced`: the test passed on the current code, so the defect was not shown;
 * - `inconclusive`: no repro run, a sandbox failure (`error`), a timeout or a killed process.
 */
export const SANDBOX_PROOF_STATUSES = [
  "proven",
  "reproduced",
  "fix_failed",
  "not_reproduced",
  "inconclusive",
] as const;
export type SandboxProofStatus = (typeof SANDBOX_PROOF_STATUSES)[number];

/** The fields of a run that decide a proof's status. A `sandbox_result` event and a `SandboxRunOutcome` both fit. */
export interface SandboxRunLike {
  exitCode: number | null;
  timedOut?: boolean | null;
  error?: string | null;
}

/** True when a run gave a real answer: no sandbox failure, no timeout, and an exit code. */
function completed(run: SandboxRunLike): run is SandboxRunLike & { exitCode: number } {
  return (run.error === undefined || run.error === null) && run.timedOut !== true && run.exitCode !== null;
}

/**
 * Status of one proof from its `repro` and optional `fix` runs (both are usually `sandbox_result` events). The exit
 * code decides (exit 0 = the test passed); `passed` is not read. A fix run only counts after a repro run that failed
 * with an exit code: a passing fix proves the finding, a failing one is `fix_failed`, and a fix run that was killed,
 * timed out or hit a sandbox failure leaves the status at `reproduced`.
 */
export function sandboxProofStatus(
  repro: SandboxRunLike | null | undefined,
  fix?: SandboxRunLike | null,
): SandboxProofStatus {
  if (!repro || !completed(repro)) return "inconclusive";
  if (repro.exitCode === 0) return "not_reproduced";
  if (!fix || !completed(fix)) return "reproduced";
  return fix.exitCode === 0 ? "proven" : "fix_failed";
}

/** The payload of one `sandbox_result` event without its envelope, finding id and phase. */
export type SandboxRunOutcome = Omit<
  RunEventOf<"sandbox_result">,
  "v" | "runId" | "seq" | "ts" | "type" | "findingId" | "phase"
>;

/**
 * The outcome of trying to prove one finding (`MultiAgentOutcome.proofs`). `not_testable`: no test was run (the
 * prover declined, its plan was invalid, or no sandbox step happened); `reason` says why. Otherwise `status` is
 * `sandboxProofStatus(repro, fix)`.
 */
export interface SandboxProof {
  findingId: string;
  status: SandboxProofStatus | "not_testable";
  /** Why the finding was not testable (prover text or a core-written reason). Untrusted: render as plain text. */
  reason?: string;
  repro?: SandboxRunOutcome;
  fix?: SandboxRunOutcome;
}
