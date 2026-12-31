import { describe, expect, it } from 'vitest';

import { countDifference, formatRate, formatUsd, latencyDifference, rateDifference, usdDifference } from './eval-format';

describe('eval number formats', () => {
  it('shows rates to three decimals and amounts in cents', () => {
    expect(formatRate(0.8537)).toBe('0.854');
    expect(formatRate(1)).toBe('1.000');
    expect(formatRate(null)).toBe('n/a');
    expect(formatUsd(0.3581)).toBe('$0.36');
    expect(formatUsd(12)).toBe('$12.00');
    expect(formatUsd(0)).toBe('$0.00');
    // Never "free" when it was not.
    expect(formatUsd(0.0012)).toBe('under $0.01');
    expect(formatUsd(null)).toBe('n/a');
  });

  it('shows the difference between the figures a reader sees, with its sign', () => {
    // 0.7955 is shown as 0.795 and 0.6939 as 0.694: the difference of those is 0.101, whatever the unrounded one is.
    for (const [from, to] of [[0.6939, 0.7955], [0.854, 0.732], [0.5, 0.0004]]) {
      const shown = Number(formatRate(to)) - Number(formatRate(from));
      expect(Number(rateDifference(from, to).replace('−', '-'))).toBeCloseTo(shown, 6);
    }
    expect(rateDifference(0.6939, 0.7955)).toBe('+0.101');
    expect(rateDifference(0.854, 0.732)).toBe('−0.122');
    expect(rateDifference(0.5001, 0.5)).toBe('same');
    expect(rateDifference(null, 0.5)).toBe('n/a');
    expect(countDifference(4, 1)).toBe('−3');
    expect(usdDifference(0.133, 0.3581)).toBe('+$0.23');
    expect(latencyDifference({ mean: 0, p50: 39_500, p95: 51_500 }, { mean: 0, p50: 54_500, p95: 51_500 })).toBe('+15.0 s / same');
    expect(latencyDifference(null, { mean: 0, p50: 1, p95: 1 })).toBe('n/a');
  });
});
