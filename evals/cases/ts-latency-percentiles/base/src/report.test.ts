import { describe, expect, it } from "vitest";
import { buildReport, type CheckResult } from "./report";

function check(endpoint: string, ok: boolean, durationMs: number): CheckResult {
  return { endpoint, ok, durationMs, checkedAt: new Date("2025-02-03T09:00:00Z") };
}

describe("buildReport", () => {
  it("reports uptime per endpoint in first-seen order", () => {
    const report = buildReport([
      check("/health", true, 41),
      check("/login", true, 87),
      check("/health", false, 5000),
      check("/health", true, 38),
    ]);
    expect(report).toEqual([
      { endpoint: "/health", checks: 3, uptimePercent: 66.67 },
      { endpoint: "/login", checks: 1, uptimePercent: 100 },
    ]);
  });

  it("returns an empty report without results", () => {
    expect(buildReport([])).toEqual([]);
  });
});
