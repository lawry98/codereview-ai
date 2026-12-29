/**
 * Share links: every live run is stored, sanitized, under an unguessable id at `run:<id>` with a TTL, and `/r/<id>`
 * resolves either a stored run or a bundled demo recording (`demo-<slug>`).
 *
 * Server-only (it reaches the bundled demo catalog and the `KeyValueStore`): use it through the barrel. Clients never
 * upload runs; only the review route saves them, and every saved run goes through `sanitizeRecording` first.
 */
import { base64UrlEncode } from "../base64url";
import { getBundledRecording } from "../demo/catalog";
import { DEMO_RECORDING_ID_PREFIX } from "../demo/schema";
import { InputError } from "../errors";
import type { KeyValueStore } from "../store/types";
import {
  MAX_RECORDING_BYTES,
  parseRecording,
  RECORDING_ID_PATTERN,
  recordingByteLength,
  type RunRecording,
} from "./recording";
import { type RedactOptions, sanitizeRecording, type SecretList } from "./sanitize";

/** Share ids: 16 random bytes as unpadded base64url (128 bits, 22 characters). */
export const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** Random bytes in a share id. */
export const SHARE_ID_BYTES = 16;

/** Ids starting with this name a bundled demo recording (`demo-<slug>`), never a stored run. */
export const BUNDLED_RECORDING_PREFIX = DEMO_RECORDING_ID_PREFIX;

/**
 * Longest TTL on the in-memory store. Its data lives in one process, so a short cap keeps memory bounded on a
 * long-lived instance; Upstash honours the configured `SHARE_TTL_DAYS`.
 */
export const MEMORY_STORE_MAX_TTL_SECONDS = 24 * 60 * 60;

/**
 * True when `value` is a share id: `SHARE_ID_PATTERN` and not starting with `BUNDLED_RECORDING_PREFIX`, so the two
 * id spaces never overlap (a 22-character `demo-...` id always means a bundled recording).
 */
export function isShareId(value: unknown): value is string {
  return typeof value === "string" && SHARE_ID_PATTERN.test(value) && !value.startsWith(BUNDLED_RECORDING_PREFIX);
}

/** A new share id: 16 bytes from `crypto.getRandomValues`, base64url (22 characters, 128 bits of randomness). */
export function createShareId(): string {
  for (;;) {
    const id = base64UrlEncode(globalThis.crypto.getRandomValues(new Uint8Array(SHARE_ID_BYTES)));
    // Rejects the ~1 in 10^9 draw that starts with `demo-`, which `getRun` would route to the bundled catalog.
    if (isShareId(id)) return id;
  }
}

/** Store key of a shared run. */
export function runKey(id: string): string {
  return `run:${id}`;
}

export interface SaveRunOptions extends RedactOptions {
  /** Requested lifetime (`config.share.ttlSeconds`); capped at `MEMORY_STORE_MAX_TTL_SECONDS` on the memory store. */
  ttlSeconds: number;
  /**
   * Exact secret values to redact: `secretValues(config)` plus any per-request secret (a BYOK key). Key-shaped
   * patterns are redacted whatever is passed.
   */
  secrets: SecretList;
  /** Current time, for `expiresAt`. Defaults to now. */
  now?: Date;
}

export type SaveRunResult = { saved: true; expiresAt: string } | { saved: false; reason: "too_large" };

/**
 * Stores `recording` at `run:<id>` for `ttlSeconds`: sanitized (`sanitizeRecording` with `secrets` and `cutSecrets`),
 * with `expiresAt` set, and only when the stored JSON fits `MAX_RECORDING_BYTES` (else
 * `{ saved: false, reason: 'too_large' }`, with nothing written). Throws `InputError` when the id is not a share id or
 * the run cannot be sanitized, `RangeError` for a bad TTL; store failures propagate.
 */
export async function saveRun(
  store: KeyValueStore,
  recording: RunRecording,
  options: SaveRunOptions,
): Promise<SaveRunResult> {
  if (!isShareId(recording.id)) {
    throw new InputError("Shared runs need a share id (createShareId).");
  }
  const { ttlSeconds } = options;
  if (!(Number.isSafeInteger(ttlSeconds) && ttlSeconds > 0)) {
    throw new RangeError("ttlSeconds must be a positive integer.");
  }
  const effectiveTtl = store.kind === "memory" ? Math.min(ttlSeconds, MEMORY_STORE_MAX_TTL_SECONDS) : ttlSeconds;
  const now = options.now ?? new Date();
  const expiresAt = new Date(now.getTime() + effectiveTtl * 1000).toISOString();

  const stored = sanitizeRecording({ ...recording, expiresAt }, options);
  if (recordingByteLength(stored) > MAX_RECORDING_BYTES) {
    return { saved: false, reason: "too_large" };
  }
  await store.set(runKey(stored.id), stored, { ttlSeconds: effectiveTtl });
  return { saved: true, expiresAt };
}

export interface LoadRunOptions {
  /** Current time: a run whose `expiresAt` has passed is treated as gone even if the store still holds it. */
  now?: Date;
}

/**
 * The stored run for `id`, or null when the id is not a share id (the store is not touched), nothing is stored, the
 * stored value is not a valid `RunRecording` for this id, or it has expired. Store failures propagate.
 */
export async function loadRun(
  store: KeyValueStore,
  id: string,
  options: LoadRunOptions = {},
): Promise<RunRecording | null> {
  if (!isShareId(id)) return null;
  const recording = parseRecording(await store.get(runKey(id)));
  if (recording === null || recording.id !== id) return null;
  if (recording.expiresAt !== null) {
    const now = (options.now ?? new Date()).getTime();
    if (Date.parse(recording.expiresAt) <= now) return null;
  }
  return recording;
}

export interface GetRunOptions extends LoadRunOptions {
  store: KeyValueStore;
}

/**
 * Resolves a `/r/<id>` id: `demo-<slug>` -> the bundled recording (no store access), a share id -> `loadRun`,
 * anything else -> null.
 */
export async function getRun(id: string, options: GetRunOptions): Promise<RunRecording | null> {
  if (typeof id !== "string" || !RECORDING_ID_PATTERN.test(id)) return null;
  if (id.startsWith(BUNDLED_RECORDING_PREFIX)) return getBundledRecording(id);
  if (isShareId(id)) return loadRun(options.store, id, { now: options.now });
  return null;
}
