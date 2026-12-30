import { describe, expect, it } from 'vitest';

import type { HistoryItem } from '@/lib/account-protocol';
import {
  buildDashboard,
  EXAMPLES_KEY,
  inPeriod,
  type Period,
  repositoryKey,
  type SeverityCounts,
  totalFindings,
} from '@/lib/dashboard';
import { historyItem } from '@/test/history-items';

/** A Tuesday. */
const NOW = new Date('2026-12-29T14:05:00.000Z');

const dashboard = (items: HistoryItem[], period: Period = '13w', repository: string | null = null, now = NOW) =>
  buildDashboard(items, { period, repository, now });

describe('the period', () => {
  it.each<[Period, number, string, string]>([
    ['5w', 5, '2026-11-30', '2026-12-28'],
    ['13w', 13, '2026-10-05', '2026-12-28'],
    ['12m', 12, '2026-01-01', '2026-12-01'],
  ])('%s has %i whole units, the current one last', (period, count, first, last) => {
    const { buckets } = dashboard([], period);
    expect(buckets).toHaveLength(count);
    expect(buckets[0].start).toBe(first);
    expect(buckets.at(-1)?.start).toBe(last);
  });

  it.each([
    ['a Monday at midnight', '2026-12-28T00:00:00.000Z', '2026-12-28'],
    ['a Sunday, the last day of its week', '2026-12-27T23:59:59.999Z', '2026-12-21'],
    ['the first day of a year', '2027-01-01T10:00:00.000Z', '2026-12-28'],
  ])('starts weeks on Monday in UTC on %s', (_day, now, start) => {
    expect(dashboard([], '5w', null, new Date(now)).buckets.at(-1)?.start).toBe(start);
  });

  it('counts months across the end of a year, also from a day that a month before does not have', () => {
    const { buckets } = dashboard([], '12m', null, new Date('2027-03-31T12:00:00.000Z'));
    expect(buckets.map(({ start }) => start.slice(0, 7))).toEqual([
      '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12',
      '2027-01', '2027-02', '2027-03',
    ]);
  });

  it.each<[Period, string, boolean]>([
    ['13w', '2026-10-05T00:00:00.000Z', true],
    ['13w', '2026-10-04T23:59:59.999Z', false],
    ['12m', '2026-01-01T00:00:00.000Z', true],
    ['12m', '2025-12-31T23:59:59.999Z', false],
    // The browser's clock is behind that of the server.
    ['5w', '2027-01-05T00:00:00.000Z', true],
  ])('%s with a review from %s: %s', (period, createdAt, expected) => {
    const item = historyItem({ createdAt });
    expect(inPeriod(item, period, NOW)).toBe(expected);
    expect(dashboard([item], period).reviews).toBe(expected ? 1 : 0);
  });

  it('puts a review from the future into the current week', () => {
    const { buckets } = dashboard([historyItem({ createdAt: '2027-01-05T00:00:00.000Z' })], '5w');
    expect(buckets.at(-1)?.reviews).toBe(1);
  });
});

describe('the figures', () => {
  const items = [
    historyItem({ createdAt: '2026-12-29T09:00:00.000Z', critical: 2, warning: 3, info: 1, resolved: 2, dismissed: 1 }),
    historyItem({ createdAt: '2026-12-28T09:00:00.000Z', critical: 0, warning: 1, info: 0, costUsd: null }),
    historyItem({ createdAt: '2026-11-04T09:00:00.000Z', critical: 1, warning: 0, info: 4, costUsd: 0.5 }),
    historyItem({ createdAt: '2026-11-03T09:00:00.000Z', status: 'error', score: null, critical: 7, resolved: 5 }),
    historyItem({ createdAt: '2026-06-03T09:00:00.000Z', critical: 9 }),
  ];

  it('are the sums of the weeks', () => {
    const result = dashboard(items);
    const sum = (key: keyof SeverityCounts | 'reviews') =>
      result.buckets.reduce((total, bucket) => total + bucket[key], 0);
    expect(result).toMatchObject({ reviews: 4, critical: 3, warning: 4, info: 5 });
    for (const key of ['reviews', 'critical', 'warning', 'info'] as const) expect(sum(key)).toBe(result[key]);
    expect(totalFindings(result)).toBe(12);
    expect(result.buckets.map(({ reviews }) => reviews)).toEqual([0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 2]);
  });

  it('count a failed review, but nothing of what it had found', () => {
    expect(dashboard(items)).toMatchObject({ failed: 1, resolved: 2, dismissed: 1 });
  });

  it('say for how many reviews the cost is known', () => {
    const { cost } = dashboard(items);
    expect(cost).toMatchObject({ known: 3, of: 4 });
    expect(cost?.usd).toBeCloseTo(0.5 + 2 * 0.04);
  });

  it('have no cost when none is known', () => {
    expect(dashboard([historyItem({ costUsd: null }), historyItem({ costUsd: null })]).cost).toBeNull();
    expect(dashboard([]).cost).toBeNull();
  });

  it('are nothing without reviews', () => {
    expect(dashboard([])).toMatchObject({
      reviews: 0,
      failed: 0,
      critical: 0,
      warning: 0,
      info: 0,
      resolved: 0,
      dismissed: 0,
      simulated: false,
      simulatedLeftOut: 0,
      repositories: [],
    });
  });
});

describe('simulated reviews', () => {
  const real = historyItem({ critical: 1, warning: 0, info: 0 });
  const simulated = historyItem({ simulated: true, critical: 5, costUsd: null, target: githubRepo('acme', 'web') });

  it('are left out beside a real one, and the number of them is known', () => {
    expect(dashboard([real, simulated, simulated])).toMatchObject({
      reviews: 1,
      critical: 1,
      simulated: false,
      simulatedLeftOut: 2,
    });
  });

  it('count when there are no others', () => {
    expect(dashboard([simulated, simulated])).toMatchObject({
      reviews: 2,
      critical: 10,
      simulated: true,
      simulatedLeftOut: 0,
    });
  });

  it('go by the period and the repository in view', () => {
    const old = historyItem({ createdAt: '2026-03-03T09:00:00.000Z' });
    expect(dashboard([simulated, old], '13w').simulated).toBe(true);
    expect(dashboard([simulated, old], '12m')).toMatchObject({ simulated: false, simulatedLeftOut: 1 });
    expect(dashboard([real, simulated], '13w', 'acme/web')).toMatchObject({ reviews: 1, simulated: true });
  });
});

describe('repositories', () => {
  const items = [
    historyItem({ target: githubRepo('Acme', 'Web') }),
    historyItem({ target: { kind: 'demo', slug: 'ts-sql-injection' } }),
    historyItem({ target: { kind: 'demo', slug: 'py-off-by-one' } }),
    historyItem({ target: { kind: 'github_pr', owner: 'acme', repo: 'web', number: 7 }, simulated: true }),
    historyItem({ target: githubRepo('acme', 'api') }),
    historyItem({ target: githubRepo('acme', 'old'), createdAt: '2026-03-03T09:00:00.000Z' }),
  ];

  it('come with most reviews first, examples as one entry, whatever the spelling of a name', () => {
    expect(dashboard(items).repositories).toEqual([
      { key: 'acme/web', label: 'Acme/Web', reviews: 2 },
      { key: EXAMPLES_KEY, label: 'Examples', reviews: 2 },
      { key: 'acme/api', label: 'acme/api', reviews: 1 },
    ]);
  });

  it('stay when one is chosen, and the figures are only about that one', () => {
    const result = dashboard(items, '13w', EXAMPLES_KEY);
    expect(result.repositories).toHaveLength(3);
    expect(result.reviews).toBe(2);
    expect(items.filter((item) => repositoryKey(item) === EXAMPLES_KEY)).toHaveLength(2);
  });

  it('keep the chosen one without a review in the period', () => {
    const result = dashboard(items, '13w', 'acme/old');
    expect(result.reviews).toBe(0);
    expect(result.repositories.at(-1)).toEqual({ key: 'acme/old', label: 'acme/old', reviews: 0 });
  });

  it('do not take a repository named like the key of the examples for them', () => {
    const own = historyItem({ target: githubRepo('examples', 'examples') });
    expect(dashboard([own], '13w', EXAMPLES_KEY).reviews).toBe(0);
  });
});

function githubRepo(owner: string, repo: string): HistoryItem['target'] {
  return { kind: 'github_repo', owner, repo, ref: null };
}
