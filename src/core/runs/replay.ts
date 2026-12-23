/**
 * Replay pacing: plays a recorded run back at a realistic pace from the gaps between its events' `ts` stamps, without
 * a provider, a key or credits. Used by the share page and the "Watch recorded run" gallery (paced in the browser).
 *
 * SDK-free and deterministic: delays depend only on the events and the pacing, and `replayEvents` waits through an
 * injectable `sleep`, so tests drive it without real time. Client components may import it (`@/core/runs/replay`).
 */
import type { RunEvent } from "../events";

export interface ReplayPacing {
  /** Playback speed multiplier, 0.5..8 (see `clampReplaySpeed`). */
  speed: number;
  /** Shortest wait between two events, in ms (applied after `speed`). */
  minGapMs: number;
  /** Longest wait between two events, in ms (applied after `speed`). */
  maxGapMs: number;
  /** Longest whole replay, in ms: longer replays are scaled down proportionally. */
  maxTotalMs: number;
  /** Wait before the first event, in ms. */
  initialDelayMs: number;
}

export const DEFAULT_REPLAY_PACING: Readonly<ReplayPacing> = Object.freeze({
  speed: 1,
  minGapMs: 250,
  maxGapMs: 2500,
  maxTotalMs: 60_000,
  initialDelayMs: 300,
});

export const MIN_REPLAY_SPEED = 0.5;
export const MAX_REPLAY_SPEED = 8;

/** Anything carrying an ISO `ts` stamp, e.g. a `RunEvent`. */
export type ReplayableEvent = Pick<RunEvent, "ts">;

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

/** A non-negative, finite number of milliseconds, else `fallback`. */
const toMs = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

/**
 * A playback speed in `MIN_REPLAY_SPEED..MAX_REPLAY_SPEED`. Accepts a number or a numeric string (a `?speed=` query
 * value); `undefined`, `null`, an empty string and anything that is not a number give 1.
 */
export function clampReplaySpeed(value: unknown): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isNaN(parsed) ? 1 : clamp(parsed, MIN_REPLAY_SPEED, MAX_REPLAY_SPEED);
}

/** `pacing` filled in from `DEFAULT_REPLAY_PACING`, with the speed clamped and every duration non-negative. */
export function resolveReplayPacing(pacing: Partial<ReplayPacing> = {}): ReplayPacing {
  const minGapMs = toMs(pacing.minGapMs, DEFAULT_REPLAY_PACING.minGapMs);
  return {
    speed: clampReplaySpeed(pacing.speed ?? DEFAULT_REPLAY_PACING.speed),
    minGapMs,
    maxGapMs: Math.max(minGapMs, toMs(pacing.maxGapMs, DEFAULT_REPLAY_PACING.maxGapMs)),
    maxTotalMs: toMs(pacing.maxTotalMs, DEFAULT_REPLAY_PACING.maxTotalMs),
    initialDelayMs: toMs(pacing.initialDelayMs, DEFAULT_REPLAY_PACING.initialDelayMs),
  };
}

/**
 * The wait before each event, in whole ms (one entry per event). The first is `initialDelayMs`; each later one is the
 * `ts` gap to the previous event divided by `speed` and clamped to `minGapMs..maxGapMs` (an unparseable or negative
 * gap gives `minGapMs`). When the total exceeds `maxTotalMs`, every delay is scaled down proportionally (rounded
 * down, so the total never exceeds it).
 */
export function replayDelays(events: readonly ReplayableEvent[], pacing?: Partial<ReplayPacing>): number[] {
  const { speed, minGapMs, maxGapMs, maxTotalMs, initialDelayMs } = resolveReplayPacing(pacing);
  const delays = events.map((event, index) => {
    if (index === 0) return Math.round(initialDelayMs);
    const gap = Date.parse(event.ts) - Date.parse(events[index - 1].ts);
    if (!Number.isFinite(gap) || gap < 0) return Math.round(minGapMs);
    return Math.round(clamp(gap / speed, minGapMs, maxGapMs));
  });
  const total = delays.reduce((sum, delay) => sum + delay, 0);
  if (total <= maxTotalMs) return delays;
  const factor = maxTotalMs / total;
  return delays.map((delay) => Math.floor(delay * factor));
}

/** Waits `ms`, resolving early (not rejecting) when `signal` aborts. */
export type ReplaySleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** `setTimeout`-based sleep that clears its timer and resolves as soon as `signal` aborts. */
export const defaultReplaySleep: ReplaySleep = (ms, signal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export interface ReplayOptions {
  pacing?: Partial<ReplayPacing>;
  /** Stops the replay: no further event is yielded once it aborts. */
  signal?: AbortSignal;
  /** Injected wait (tests pass a fake); defaults to `defaultReplaySleep`. */
  sleep?: ReplaySleep;
}

/** Yields each event, in order, after its `replayDelays` wait; returns early once `signal` aborts. */
export async function* replayEvents<E extends ReplayableEvent>(
  events: readonly E[],
  options: ReplayOptions = {},
): AsyncGenerator<E, void, undefined> {
  const { signal, sleep = defaultReplaySleep } = options;
  const delays = replayDelays(events, options.pacing);
  for (let index = 0; index < events.length; index += 1) {
    if (signal?.aborted) return;
    await sleep(delays[index], signal);
    if (signal?.aborted) return;
    yield events[index];
  }
}
