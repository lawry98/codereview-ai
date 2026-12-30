import { type Bucket, type Dashboard, type Period, PERIODS, type SeverityCounts, totalFindings } from '@/lib/dashboard';
import { pluralise } from '@/lib/format';

/** What the chart says in words. All dates are in UTC, as its weeks and months are. */

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
  return (date: string | Date) => formatter.format(new Date(date));
};
const day = format({ day: 'numeric', month: 'long' });
const dayAndYear = format({ day: 'numeric', month: 'long', year: 'numeric' });
const shortDay = format({ day: 'numeric', month: 'short' });
const shortDayAndYear = format({ day: 'numeric', month: 'short', year: 'numeric' });
const month = format({ month: 'long' });
const monthAndYear = format({ month: 'long', year: 'numeric' });
const shortMonth = format({ month: 'short' });
const shortMonthAndYear = format({ month: 'short', year: 'numeric' });

export type ChartUnit = 'week' | 'month';
export const unitOf = (period: Period): ChartUnit => PERIODS[period].unit;

/** "13 weeks" */
export function periodText(period: Period): string {
  const { unit, count } = PERIODS[period];
  return pluralise(count, unit);
}

/** Under a column: "5 Oct", "Oct". */
export function tickText({ start }: Bucket, unit: ChartUnit): string {
  return unit === 'week' ? shortDay(start) : shortMonth(start);
}

/** In the table, where the year matters too: "5 Oct 2026", "Oct 2026". */
export function rowText({ start }: Bucket, unit: ChartUnit): string {
  return unit === 'week' ? shortDayAndYear(start) : shortMonthAndYear(start);
}

/** "2 critical, 5 warnings, 1 info", or "no findings". */
export function findingsText(counts: SeverityCounts): string {
  if (totalFindings(counts) === 0) return 'no findings';
  const { critical, warning, info } = counts;
  return [
    critical > 0 && `${critical} critical`,
    warning > 0 && pluralise(warning, 'warning'),
    info > 0 && `${info} info`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** For the column under the pointer: "Week of 2 Nov 2026: 2 reviews, 6 critical, 10 warnings, 3 info". */
export function bucketText(bucket: Bucket, unit: ChartUnit): string {
  const name = unit === 'week' ? `Week of ${shortDayAndYear(bucket.start)}` : monthAndYear(bucket.start);
  if (bucket.reviews === 0) return `${name}: no reviews`;
  return `${name}: ${pluralise(bucket.reviews, 'review')}, ${findingsText(bucket)}`;
}

/** The whole chart for whoever cannot see it; the table below it has the rest. */
export function chartText({ buckets, reviews, critical, warning, info }: Dashboard, unit: ChartUnit, now: Date): string {
  const first = buckets[0].start;
  const sameYear = new Date(first).getUTCFullYear() === now.getUTCFullYear();
  const [short, long] = unit === 'week' ? [day, dayAndYear] : [month, monthAndYear];
  const range = `from ${(sameYear ? short : long)(first)} to ${long(now)}`;
  // Of two that are equally high, the newer one.
  const highest = buckets.reduce((best, next) => (totalFindings(next) >= totalFindings(best) ? next : best));
  const where = unit === 'week' ? `in the week of ${day(highest.start)}` : `in ${month(highest.start)}`;
  return (
    `Findings per ${unit} ${range}: ${critical} critical, ${pluralise(warning, 'warning')} and ${info} info in ` +
    `${pluralise(reviews, 'review')}. The most were ${where}: ${totalFindings(highest)}.`
  );
}

/** Instead of the chart, when all reviews are from one week, or none of them found anything. Null: draw it. */
export function insteadOfChart(dashboard: Dashboard, unit: ChartUnit): string | null {
  const used = dashboard.buckets.filter(({ reviews }) => reviews > 0);
  const [only] = used;
  if (used.length === 1) {
    const when = unit === 'week' ? `the week of ${dayAndYear(only.start)}` : monthAndYear(only.start);
    const who = only.reviews === 1 ? `The only review is from ${when}` : `All ${only.reviews} reviews are from ${when}`;
    return `${who}: ${findingsText(only)}. The chart appears once there are reviews in two ${unit}s.`;
  }
  return totalFindings(dashboard) === 0 ? `${pluralise(dashboard.reviews, 'review')}, no findings.` : null;
}
