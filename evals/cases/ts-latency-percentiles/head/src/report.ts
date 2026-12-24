export interface CheckResult {
  endpoint: string;
  ok: boolean;
  durationMs: number;
  checkedAt: Date;
}

export interface LatencySummary {
  p50: number;
  p95: number;
  max: number;
}

export interface EndpointReport {
  endpoint: string;
  checks: number;
  uptimePercent: number;
  /** Over successful checks only; null when there were none. */
  latencyMs: LatencySummary | null;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Nearest-rank percentile (`p` in 1..100) of a non-empty list sorted in ascending order. */
function percentile(sorted: readonly number[], p: number): number {
  return sorted[Math.ceil((p * sorted.length) / 100) - 1];
}

export function summarizeLatency(durations: readonly number[]): LatencySummary | null {
  if (durations.length === 0) return null;
  const sorted = [...durations].sort();
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1],
  };
}

/** One report per endpoint, in the order the endpoints first appear in `results`. */
export function buildReport(results: readonly CheckResult[]): EndpointReport[] {
  const byEndpoint = new Map<string, CheckResult[]>();
  for (const result of results) {
    const checks = byEndpoint.get(result.endpoint);
    if (checks) checks.push(result);
    else byEndpoint.set(result.endpoint, [result]);
  }
  return [...byEndpoint].map(([endpoint, checks]) => {
    const successful = checks.filter((check) => check.ok);
    return {
      endpoint,
      checks: checks.length,
      uptimePercent: round((successful.length / checks.length) * 100, 2),
      latencyMs: summarizeLatency(successful.map((check) => check.durationMs)),
    };
  });
}
