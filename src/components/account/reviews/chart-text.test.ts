import { describe, expect, it } from 'vitest';

import {
  bucketText,
  chartText,
  insteadOfChart,
  outcomeText,
  periodText,
  rowText,
  tickText,
} from '@/components/account/reviews/chart-text';
import { type Bucket, buildDashboard, type Period } from '@/lib/dashboard';
import type { HistoryItem } from '@/lib/account-protocol';
import { historyItem } from '@/test/history-items';

const NOW = new Date('2026-12-29T14:05:00.000Z');
const dashboard = (items: HistoryItem[], period: Period = '13w', now = NOW) =>
  buildDashboard(items, { period, repository: null, now });
const bucket = (change: Partial<Bucket>): Bucket => ({
  start: '2026-11-02',
  reviews: 2,
  failed: 0,
  stoppedEarly: 0,
  critical: 0,
  warning: 0,
  info: 0,
  ...change,
});

describe('one week or month', () => {
  it('has a short date under its column and a full one in the table', () => {
    expect([tickText(bucket({}), 'week'), rowText(bucket({}), 'week')]).toEqual(['2 Nov', '2 Nov 2026']);
    expect([tickText(bucket({}), 'month'), rowText(bucket({}), 'month')]).toEqual(['Nov', 'Nov 2026']);
  });

  it.each([
    [bucket({ critical: 6, warning: 10, info: 3 }), 'Week of 2 Nov 2026: 2 reviews, 6 critical, 10 warnings, 3 info'],
    [bucket({ reviews: 1, warning: 1 }), 'Week of 2 Nov 2026: 1 review, 1 warning'],
    [bucket({ reviews: 1 }), 'Week of 2 Nov 2026: 1 review, no findings'],
    [bucket({ reviews: 0 }), 'Week of 2 Nov 2026: no reviews'],
  ])('reads as one line (%#)', (value, text) => {
    expect(bucketText(value, 'week', false)).toBe(text);
  });

  it('names a month', () => {
    expect(bucketText(bucket({ start: '2026-11-01', info: 1 }), 'month', false)).toBe('November 2026: 2 reviews, 1 info');
  });
});

describe('what a week found', () => {
  it.each<[string, Partial<Bucket>, boolean, string]>([
    ['one that failed', { reviews: 1, failed: 1 }, false, 'failed'],
    ['two that failed', { reviews: 2, failed: 2 }, false, 'all failed'],
    ['one that a limit ended', { reviews: 1, stoppedEarly: 1 }, false, 'stopped early'],
    ['one failed and one stopped', { reviews: 2, failed: 1, stoppedEarly: 1 }, false, 'none finished'],
    ['one that finished beside one that failed', { reviews: 2, failed: 1 }, false, 'no findings'],
    ['a simulated one', { reviews: 1 }, true, 'nothing reported'],
    ['findings before a limit', { reviews: 1, stoppedEarly: 1, info: 2 }, false, '2 info'],
  ])('is no verdict where nothing judged all of it: %s', (_case, change, simulated, text) => {
    expect(outcomeText(bucket(change), simulated)).toBe(text);
  });
});

it.each<[Period, string]>([
  ['5w', '5 weeks'],
  ['13w', '13 weeks'],
  ['12m', '12 months'],
])('calls %s "%s"', (period, text) => expect(periodText(period)).toBe(text));

describe('the chart in words', () => {
  const items = [
    historyItem({ createdAt: '2026-12-29T09:00:00.000Z', critical: 2, warning: 1 }),
    historyItem({ createdAt: '2026-12-15T09:00:00.000Z', critical: 3, warning: 4, info: 1 }),
    historyItem({ createdAt: '2026-10-06T09:00:00.000Z', info: 1 }),
  ];

  it('has the range, the totals and the highest week', () => {
    expect(chartText(dashboard(items), 'week', NOW)).toBe(
      'Findings per week from 5 October to 29 December 2026: 5 critical, 5 warnings and 2 info in 3 reviews. ' +
        'The most were in the week of 14 December: 8.',
    );
  });

  it('names months, and both years when there are two', () => {
    const now = new Date('2027-01-10T09:00:00.000Z');
    expect(chartText(dashboard(items, '12m', now), 'month', now)).toBe(
      'Findings per month from February 2026 to January 2027: 5 critical, 5 warnings and 2 info in 3 reviews. ' +
        'The most were in December: 11.',
    );
  });
});

describe('without a chart', () => {
  it.each<[string, HistoryItem[], Period, string]>([
    [
      'one review',
      [historyItem({ critical: 1 })],
      '13w',
      'The only review is from the week of 28 December 2026: 1 critical. The chart appears once there are reviews in two weeks.',
    ],
    [
      'three of one week',
      [historyItem({ critical: 2, warning: 5 }), historyItem({ info: 1 }), historyItem()],
      '13w',
      'All 3 reviews are from the week of 28 December 2026: 2 critical, 5 warnings, 1 info. The chart appears once there are reviews in two weeks.',
    ],
    [
      'three of one month',
      [historyItem({ critical: 2 }), historyItem({ createdAt: '2026-12-02T09:00:00.000Z' }), historyItem()],
      '12m',
      'All 3 reviews are from December 2026: 2 critical. The chart appears once there are reviews in two months.',
    ],
    [
      'no findings in several weeks',
      [historyItem(), historyItem({ createdAt: '2026-12-02T09:00:00.000Z' })],
      '13w',
      '2 reviews, no findings.',
    ],
  ])('says what there is: %s', (_case, items, period, text) => {
    expect(insteadOfChart(dashboard(items, period), period === '12m' ? 'month' : 'week')).toBe(text);
  });

  it.each<[Partial<HistoryItem>, string]>([
    [{ status: 'error' }, 'failed'],
    [{ stoppedEarly: true }, 'stopped early'],
    [{ simulated: true }, 'nothing reported'],
  ])('does not take %o for a clean one', (change, text) => {
    expect(insteadOfChart(dashboard([historyItem(change)]), 'week')).toMatch(
      new RegExp(`^The only review is from the week of 28 December 2026: ${text}\\.`),
    );
  });

  it('draws it with findings in two weeks', () => {
    const items = [historyItem({ info: 1 }), historyItem({ createdAt: '2026-12-02T09:00:00.000Z' })];
    expect(insteadOfChart(dashboard(items), 'week')).toBeNull();
  });
});
