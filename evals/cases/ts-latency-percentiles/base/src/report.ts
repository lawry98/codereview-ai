export interface CheckResult {
  endpoint: string;
  ok: boolean;
  durationMs: number;
  checkedAt: Date;
}

export interface EndpointReport {
  endpoint: string;
  checks: number;
  uptimePercent: number;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** One report per endpoint, in the order the endpoints first appear in `results`. */
export function buildReport(results: readonly CheckResult[]): EndpointReport[] {
  const byEndpoint = new Map<string, CheckResult[]>();
  for (const result of results) {
    const checks = byEndpoint.get(result.endpoint);
    if (checks) checks.push(result);
    else byEndpoint.set(result.endpoint, [result]);
  }
  return [...byEndpoint].map(([endpoint, checks]) => ({
    endpoint,
    checks: checks.length,
    uptimePercent: round((checks.filter((check) => check.ok).length / checks.length) * 100, 2),
  }));
}
