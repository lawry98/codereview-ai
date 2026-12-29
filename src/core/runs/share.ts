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
import { jsonByteLength, omitPatch, type ReviewedFile } from "../source/reviewed";
import type { KeyValueStore } from "../store/types";
import {
  MAX_RECORDING_BYTES,
  parseRecording,
  RECORDING_ID_PATTERN,
  recordingByteLength,
  type RunRecording,
} from "./recording";
import { sanitizeRecording, type RedactOptions, type SecretList } from "./sanitize";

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

/**
 * `recording` as it is worth storing in `maxBytes` of JSON, or null when even its events are too large. Findings win over
 * patches: patches go one at a time, the largest first and those of files with a finding last, then the list of files,
 * then the whole source. A failed run never keeps its source: with a key that does not work, anyone can make as many of
 * them as they like, and the patches would fill the store.
 */
export function fitRecording(recording: RunRecording, maxBytes: number = MAX_RECORDING_BYTES): RunRecording | null {
  const { source, ...run } = recording;
  if (source !== undefined && run.events.at(-1)?.type !== "error") {
    let excess = recordingByteLength(recording) - maxBytes;
    if (excess <= 0) return recording;

    const withFinding = new Set(run.events.flatMap((event) => (event.type === "finding" ? [event.finding.file] : [])));
    const candidates = source.files
      .filter((file) => file.patch !== null)
      .map((file) => ({
        file,
        saves: jsonByteLength(file) - jsonByteLength(omitPatch(file, "budget")),
        last: withFinding.has(file.path) ? 1 : 0,
      }))
      .sort((a, b) => a.last - b.last || b.saves - a.saves);
    const omitted = new Set<ReviewedFile>();
    for (const { file, saves } of candidates) {
      if (excess <= 0) break;
      excess -= saves;
      omitted.add(file);
    }
    if (excess <= 0) {
      const files = source.files.map((file) => (omitted.has(file) ? omitPatch(file, "budget") : file));
      return { ...run, source: { ...source, files } };
    }

    const listless: RunRecording = { ...run, source: { ...source, files: [], moreFiles: true } };
    if (source.files.length > 0 && recordingByteLength(listless) <= maxBytes) return listless;
  }
  return recordingByteLength(run) <= maxBytes ? run : null;
}

/** Store key of a shared run. */
export function runKey(id: string): string {
  return `run:${id}`;
}

export interface SaveRunOptions extends Pick<RedactOptions, "cutSecrets"> {
  /** Requested lifetime (`config.share.ttlSeconds`); capped at `MEMORY_STORE_MAX_TTL_SECONDS` on the memory store. */
  ttlSeconds: number;
  /**
   * Exact secret values to redact: `secretValues(config)` plus any per-request secret (a BYOK key, which goes into
   * `cutSecrets` as well). Key-shaped patterns are redacted whatever is passed.
   */
  secrets: SecretList;
  /** Current time, for `expiresAt`. Defaults to now. */
  now?: Date;
}

export type SaveRunResult =
  /** `recording` is the run as it was stored: sanitized, and without the patches that did not fit. */
  | { saved: true; expiresAt: string; recording: RunRecording }
  | { saved: false; reason: "too_large" };

/**
 * Stores `recording` at `run:<id>` for `ttlSeconds`: sanitized (`sanitizeRecording` with `secrets` and `cutSecrets`), with
 * `expiresAt` set and cut to `MAX_RECORDING_BYTES` of JSON by `fitRecording`. When its events alone do not fit, the result
 * is `{ saved: false, reason: 'too_large' }` and nothing is written. Throws `InputError` when the id is not a share id or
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

  const { secrets, cutSecrets } = options;
  const stored = fitRecording(sanitizeRecording({ ...recording, expiresAt }, { secrets, cutSecrets }));
  if (stored === null) return { saved: false, reason: "too_large" };
  await store.set(runKey(stored.id), stored, { ttlSeconds: effectiveTtl });
  return { saved: true, expiresAt, recording: stored };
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
