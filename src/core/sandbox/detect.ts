/**
 * Sandbox capability detection (P4; Node-only): the one place that decides whether sandbox proofs can run and with
 * which adapter (DECISIONS P4-plan-11). Surfaces call `resolveSandbox(config)` and inject the provider it returns;
 * evals and recordings pass none.
 *
 * `SANDBOX_PROVIDER` (`config.sandbox`): `off` -> off; an invalid value -> off with a reason naming the variable;
 * `docker` -> Docker; `vercel` -> Vercel Sandbox (only when chosen: it bills the Vercel account); `auto` (unset) -> off
 * on Vercel, else Docker when its CLI, daemon and both images answer, else off with Docker's reason. Results are
 * memoised for 60 s per (setting, on Vercel) on `globalThis` (so dev reloads share them); `resetSandboxDetection`
 * clears them. It never throws or rejects: any unexpected failure is off with a fixed reason. Reasons are fixed,
 * secret-free sentences (the adapters' reasons are fixed texts too).
 */
import type { CoreConfig, SandboxConfig } from "../config";
import { checkDockerAvailability } from "./docker";
import type { SandboxAvailability, SandboxProvider } from "./types";
import { checkVercelAvailability, type VercelSandboxProviderOptions } from "./vercel";

/** How long a detection result is reused. */
export const SANDBOX_DETECTION_TTL_MS = 60_000;

export const SANDBOX_OFF_REASON = "Sandbox proofs are turned off (SANDBOX_PROVIDER=off).";
export const SANDBOX_INVALID_PROVIDER_REASON =
  "Sandbox proofs are turned off: SANDBOX_PROVIDER must be one of auto, docker, vercel or off.";
export const SANDBOX_AUTO_ON_VERCEL_REASON =
  "Sandbox proofs are off on Vercel unless chosen: set SANDBOX_PROVIDER=vercel to use Vercel Sandbox.";
export const SANDBOX_DETECTION_FAILED_REASON = "Sandbox detection failed.";

/** An adapter's fixed reason as a sentence naming the adapter. */
function adapterReason(adapter: string, reason: string): string {
  return `${adapter} unavailable: ${reason.trim().replace(/\.+$/, "")}.`;
}

/** The reason shown when Docker cannot run sandboxes (`reason` is one of `checkDockerAvailability`'s). */
export function dockerUnavailableReason(reason: string): string {
  return adapterReason("Docker sandbox", reason);
}

/** The reason shown when Vercel Sandbox cannot run (`reason` is one of `checkVercelAvailability`'s). */
export function vercelUnavailableReason(reason: string): string {
  return adapterReason("Vercel Sandbox", reason);
}

/** Injectable boundaries (tests pass fakes; production uses the adapters' checks and a monotonic clock). */
export interface SandboxDetectionDeps {
  /** Docker availability; defaults to `checkDockerAvailability()` (the docker CLI). */
  checkDocker?: () => Promise<SandboxAvailability>;
  /** Vercel Sandbox availability; defaults to `checkVercelAvailability` (loads the SDK, no network call). */
  checkVercel?: (options: VercelSandboxProviderOptions) => Promise<SandboxAvailability>;
  /** Clock in ms for the memo TTL; defaults to `performance.now()`. */
  now?: () => number;
}

interface MemoEntry {
  expiresAt: number;
  result: Promise<SandboxAvailability>;
}

const MEMO_KEY = Symbol.for("codereview-ai.sandboxDetection");

function memo(): Map<string, MemoEntry> {
  const holder = globalThis as typeof globalThis & { [MEMO_KEY]?: Map<string, MemoEntry> };
  holder[MEMO_KEY] ??= new Map();
  return holder[MEMO_KEY];
}

/** Forgets every memoised detection result (tests; or after changing the sandbox setup at runtime). */
export function resetSandboxDetection(): void {
  memo().clear();
}

const failed = (): SandboxAvailability => ({ available: false, reason: SANDBOX_DETECTION_FAILED_REASON });

/** An adapter check's answer, re-shaped (only `available` + `provider`, or a sentence reason); anything else fails. */
function fromAdapter(value: unknown, explain: (reason: string) => string): SandboxAvailability {
  const answer = value as { available?: unknown; provider?: SandboxProvider; reason?: unknown } | null | undefined;
  if (answer?.available === true && typeof answer.provider?.create === "function") {
    return { available: true, provider: answer.provider };
  }
  if (answer?.available === false && typeof answer.reason === "string" && answer.reason.trim() !== "") {
    return { available: false, reason: explain(answer.reason) };
  }
  return failed();
}

async function detect(sandbox: SandboxConfig, deps: SandboxDetectionDeps): Promise<SandboxAvailability> {
  try {
    if (sandbox.provider === "vercel") {
      const check = deps.checkVercel ?? checkVercelAvailability;
      const answer = await check({ onVercel: sandbox.onVercel, credentials: sandbox.vercel });
      return fromAdapter(answer, vercelUnavailableReason);
    }
    // `docker`, or `auto` off Vercel. `checkDockerAvailability` only throws for an invalid image constant.
    const check = deps.checkDocker ?? (() => checkDockerAvailability());
    return fromAdapter(await check(), dockerUnavailableReason);
  } catch {
    return failed();
  }
}

/**
 * Whether sandbox proofs can run, and the provider to use. Never throws or rejects. `off`, an invalid setting and
 * `auto` on Vercel answer at once; Docker and Vercel checks are memoised for `SANDBOX_DETECTION_TTL_MS` per (setting,
 * on Vercel), concurrent callers sharing one check.
 */
export async function resolveSandbox(
  config: Pick<CoreConfig, "sandbox">,
  deps: SandboxDetectionDeps = {},
): Promise<SandboxAvailability> {
  try {
    const { sandbox } = config;
    if (sandbox.invalidProvider !== null) return { available: false, reason: SANDBOX_INVALID_PROVIDER_REASON };
    if (sandbox.provider === "off") return { available: false, reason: SANDBOX_OFF_REASON };
    if (sandbox.provider === "auto" && sandbox.onVercel) {
      return { available: false, reason: SANDBOX_AUTO_ON_VERCEL_REASON };
    }
    if (sandbox.provider !== "auto" && sandbox.provider !== "docker" && sandbox.provider !== "vercel") return failed();

    const now = deps.now ?? (() => performance.now());
    const key = `${sandbox.provider}|${sandbox.onVercel ? "vercel" : "local"}`;
    const entries = memo();
    const time = now();
    const cached = entries.get(key);
    if (cached !== undefined && time < cached.expiresAt) return await cached.result;
    const result = detect(sandbox, deps);
    entries.set(key, { expiresAt: time + SANDBOX_DETECTION_TTL_MS, result });
    return await result;
  } catch {
    return failed();
  }
}
