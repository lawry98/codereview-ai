import { describe, expect, it } from "vitest";
import { buildReport, summarizeLatency, type CheckResult } from "./report";

function check(endpoint: string, ok: boolean, durationMs: number): CheckResult {
  return { endpoint, ok, durationMs, checkedAt: new Date("2025-02-03T09:00:00Z") };
}

describe("buildReport", () => {
  it("reports uptime and latency per endpoint in first-seen order", () => {
    const report = buildReport([
      check("/health", true, 41),
      check("/login", true, 87),
      check("/health", false, 5000),
      check("/health", true, 38),
    ]);
    expect(report).toEqual([
      { endpoint: "/health", checks: 3, uptimePercent: 66.67, latencyMs: { p50: 38, p95: 41, max: 41 } },
      { endpoint: "/login", checks: 1, uptimePercent: 100, latencyMs: { p50: 87, p95: 87, max: 87 } },
    ]);
  });

  it("has no latency for an endpoint without successful checks", () => {
    expect(buildReport([check("/export", false, 5000)])[0].latencyMs).toBeNull();
  });

  it("returns an empty report without results", () => {
    expect(buildReport([])).toEqual([]);
  });
});

describe("summarizeLatency", () => {
  it("returns nearest-rank percentiles and the maximum", () => {
    expect(summarizeLatency([42, 17, 88, 23, 65, 31, 54, 12, 76, 39])).toEqual({ p50: 39, p95: 88, max: 88 });
  });

  it("does not reorder the caller's array", () => {
    const durations = [30, 10, 20];
    summarizeLatency(durations);
    expect(durations).toEqual([30, 10, 20]);
  });

  it("returns null without samples", () => {
    expect(summarizeLatency([])).toBeNull();
  });
});
