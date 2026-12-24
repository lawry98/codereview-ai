import { afterEach, describe, expect, it, vi } from "vitest";

import { createRunEmitter, type RunEvent, type RunEventInput } from "../events";
import {
  clampReplaySpeed,
  DEFAULT_REPLAY_PACING,
  defaultReplaySleep,
  replayDelays,
  replayEvents,
  resolveReplayPacing,
  type ReplayableEvent,
  type ReplaySleep,
} from "./replay";

const T0 = Date.parse("2026-12-23T10:00:00.000Z");

/** Events stamped at T0 + each offset (ms). */
function at(...offsets: number[]): ReplayableEvent[] {
  return offsets.map((offset) => ({ ts: new Date(T0 + offset).toISOString() }));
}

/** Sleep that records each wait and resolves at once. */
function fakeSleep(onSleep?: (ms: number, index: number) => void) {
  const waits: number[] = [];
  const sleep = vi.fn<ReplaySleep>(async (ms) => {
    onSleep?.(ms, waits.length);
    waits.push(ms);
  });
  return { sleep, waits };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("clampReplaySpeed", () => {
  it.each<[unknown, number]>([
    [1, 1],
    [2, 2],
    [0.75, 0.75],
    [0.1, 0.5],
    [0, 0.5],
    [-3, 0.5],
    [100, 8],
    [Number.POSITIVE_INFINITY, 8],
    [Number.NaN, 1],
    [undefined, 1],
    [null, 1],
    ["2", 2],
    ["16", 8],
    ["", 1],
    ["fast", 1],
    [{}, 1],
  ])("%s -> %s", (value, expected) => {
    expect(clampReplaySpeed(value)).toBe(expected);
  });
});

describe("resolveReplayPacing", () => {
  it("fills in the defaults and keeps durations sane", () => {
    expect(resolveReplayPacing()).toEqual(DEFAULT_REPLAY_PACING);
    expect(resolveReplayPacing({ speed: 99, minGapMs: -5, maxGapMs: Number.NaN, initialDelayMs: -1 })).toEqual({
      ...DEFAULT_REPLAY_PACING,
      speed: 8,
    });
    // maxGapMs never falls below minGapMs.
    expect(resolveReplayPacing({ minGapMs: 500, maxGapMs: 100 })).toMatchObject({ minGapMs: 500, maxGapMs: 500 });
  });
});

describe("replayDelays", () => {
  it("returns nothing for no events and only the initial delay for one", () => {
    expect(replayDelays([])).toEqual([]);
    expect(replayDelays(at(0))).toEqual([DEFAULT_REPLAY_PACING.initialDelayMs]);
  });

  it("uses ts gaps clamped to minGapMs..maxGapMs", () => {
    // gaps: 1000 (kept), 10 (-> 250), 9000 (-> 2500), 0 (-> 250)
    expect(replayDelays(at(0, 1000, 1010, 10_010, 10_010))).toEqual([300, 1000, 250, 2500, 250]);
  });

  it("divides gaps by the clamped speed before clamping", () => {
    const events = at(0, 1000, 5000);
    expect(replayDelays(events, { speed: 2 })).toEqual([300, 500, 2000]);
    expect(replayDelays(events, { speed: 0.5 })).toEqual([300, 2000, 2500]);
    // Speeds outside 0.5..8 are clamped: 8x makes 1000 ms -> 125 -> the 250 ms floor.
    expect(replayDelays(events, { speed: 50 })).toEqual([300, 250, 500]);
    expect(replayDelays(events, { speed: Number.NaN })).toEqual(replayDelays(events));
    // Fractional results are whole milliseconds.
    expect(replayDelays(at(0, 1000), { speed: 3 })).toEqual([300, 333]);
  });

  it("uses minGapMs for unparseable and negative gaps", () => {
    const events: ReplayableEvent[] = [...at(0, 2000), { ts: "not a date" }, ...at(3000, 1000)];
    // 2000 kept; the bad ts gives 250 for the gap to it and the gap from it; 3000 -> 1000 runs backwards -> 250.
    expect(replayDelays(events)).toEqual([300, 2000, 250, 250, 250]);
  });

  it("scales every delay down proportionally when the total exceeds maxTotalMs", () => {
    const offsets = Array.from({ length: 41 }, (_, i) => i * 2500); // 40 gaps of 2500 = 100 s + 300 ms
    const delays = replayDelays(at(...offsets));
    const total = delays.reduce((sum, delay) => sum + delay, 0);
    expect(total).toBeLessThanOrEqual(DEFAULT_REPLAY_PACING.maxTotalMs);
    expect(total).toBeGreaterThan(DEFAULT_REPLAY_PACING.maxTotalMs - delays.length);
    const factor = DEFAULT_REPLAY_PACING.maxTotalMs / (300 + 40 * 2500);
    expect(delays[0]).toBe(Math.floor(300 * factor));
    expect(delays.slice(1).every((delay) => delay === Math.floor(2500 * factor))).toBe(true);

    expect(replayDelays(at(0, 1000, 2000), { maxTotalMs: 1150, initialDelayMs: 300 })).toEqual([150, 500, 500]);
    expect(replayDelays(at(0, 1000), { maxTotalMs: 0 })).toEqual([0, 0]);
  });

  it("is deterministic for real run events", () => {
    const events: RunEvent[] = [];
    const stamps = [0, 400, 3400, 3450];
    let tick = 0;
    const emitter = createRunEmitter("run_replay", (event) => events.push(event), {
      now: () => new Date(T0 + stamps[tick++]),
    });
    const inputs: RunEventInput[] = [
      { type: "step_started", stepId: "s1", label: "Read the diff", kind: "tool" },
      { type: "tool_call", stepId: "s1", callId: "c1", name: "get_pr_diff", input: {} },
      { type: "tool_result", stepId: "s1", callId: "c1", name: "get_pr_diff", ok: true, summary: "2 files" },
      { type: "error", code: "internal_error", message: "Stopped", retryable: false },
    ];
    for (const input of inputs) emitter.emit(input);
    expect(replayDelays(events)).toEqual([300, 400, 2500, 250]);
    expect(replayDelays(events)).toEqual(replayDelays(events));
  });
});

describe("replayEvents", () => {
  it("yields every event in order after its delay", async () => {
    const events = at(0, 1000, 1010, 10_010);
    const { sleep, waits } = fakeSleep();
    const seen: ReplayableEvent[] = [];
    for await (const event of replayEvents(events, { sleep })) seen.push(event);
    expect(seen).toEqual(events);
    expect(waits).toEqual(replayDelays(events));
  });

  it("passes pacing through", async () => {
    const events = at(0, 1000, 5000);
    const { sleep, waits } = fakeSleep();
    for await (const event of replayEvents(events, { sleep, pacing: { speed: 2 } })) void event;
    expect(waits).toEqual([300, 500, 2000]);
  });

  it("stops on abort: nothing further is yielded", async () => {
    const events = at(0, 1000, 2000, 3000);
    const controller = new AbortController();
    const { sleep } = fakeSleep((_ms, index) => {
      if (index === 2) controller.abort();
    });
    const seen: ReplayableEvent[] = [];
    for await (const event of replayEvents(events, { sleep, signal: controller.signal })) seen.push(event);
    expect(seen).toEqual(events.slice(0, 2));
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls[0][1]).toBe(controller.signal);
  });

  it("yields nothing when the signal is already aborted", async () => {
    const { sleep } = fakeSleep();
    const seen: ReplayableEvent[] = [];
    for await (const event of replayEvents(at(0, 1000), { sleep, signal: AbortSignal.abort() })) seen.push(event);
    expect(seen).toEqual([]);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("waits in real time with the default sleep (fake timers)", async () => {
    vi.useFakeTimers();
    const events = at(0, 1000);
    const seen: ReplayableEvent[] = [];
    const run = (async () => {
      for await (const event of replayEvents(events)) seen.push(event);
    })();

    await vi.advanceTimersByTimeAsync(299);
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(events.slice(0, 1));
    await vi.advanceTimersByTimeAsync(999);
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(seen).toEqual(events);
  });
});

describe("defaultReplaySleep", () => {
  it("resolves early and clears its timer on abort", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let resolved = false;
    const pending = defaultReplaySleep(10_000, controller.signal).then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(resolved).toBe(false);
    controller.abort();
    await pending;
    expect(resolved).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves at once for an aborted signal", async () => {
    vi.useFakeTimers();
    await defaultReplaySleep(10_000, AbortSignal.abort());
    expect(vi.getTimerCount()).toBe(0);
  });
});
