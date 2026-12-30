'use client';

import { type PointerEvent, type ReactNode, useId, useState } from 'react';

import { LIST_EDGES } from '@/components/account/edges';
import {
  bucketText,
  chartText,
  type ChartUnit,
  insteadOfChart,
  rowText,
  tickText,
  unitOf,
} from '@/components/account/reviews/chart-text';
import SeverityLabel from '@/components/review/SeverityLabel';
import SeverityMark from '@/components/review/SeverityMark';
import { Disclosure } from '@/components/ui/disclosure';
import { PHONE_QUERY, useMediaQuery } from '@/hooks/use-media-query';
import { type Bucket, type Dashboard, type Period, totalFindings } from '@/lib/dashboard';
import { cn } from '@/lib/utils';

const LANES = [
  { severity: 'critical', heading: 'Critical', bar: 'bg-critical-mark' },
  { severity: 'warning', heading: 'Warnings', bar: 'bg-warning-mark' },
  { severity: 'info', heading: 'Info', bar: 'bg-info-mark' },
] as const;

/** All lanes together get this many pixels, and one finding no more than the second number. */
const LANES_HEIGHT = 120;
const MAX_UNIT = 12;

/** Gutter, name and plot; in a narrow pane the name stands above its lane. */
const laneClasses =
  'grid grid-cols-[var(--pane-text)_7rem_minmax(0,1fr)] pr-(--pane-end) @max-[600px]/pane:grid-cols-[minmax(0,1fr)] @max-[600px]/pane:pl-4';

/**
 * Findings per week or month, one lane per severity on one scale. The mark, the word and the lane say which severity it
 * is, so nothing depends on colour, and each lane has a base of its own, so its course can be read. Every column has its
 * number, which makes an axis needless. The table below has the same numbers.
 */
export default function LaneChart({ dashboard, period, now }: { dashboard: Dashboard; period: Period; now: Date }) {
  const phone = useMediaQuery(PHONE_QUERY);
  const headingId = useId();
  const { buckets } = dashboard;
  // It belongs to the columns it was set on, and ends with them.
  const [pointed, setPointed] = useState<{ buckets: Bucket[]; index: number } | null>(null);
  const index = pointed?.buckets === buckets ? pointed.index : null;

  const unit = unitOf(period);
  const title = `Findings per ${unit}`;
  const instead = insteadOfChart(dashboard, unit);

  // Always in its place, two lines where one may not do, so the chart stays where it is under the pointer.
  const detail = (
    <p className="min-h-[1lh] text-sm text-muted-foreground @max-[600px]/pane:min-h-[2lh]">
      {index === null ? 'A problem found again in a later review counts again.' : bucketText(buckets[index], unit, dashboard.simulated)}
    </p>
  );
  const lanes = (
    <Lanes
      dashboard={dashboard}
      unit={unit}
      label={chartText(dashboard, unit, now)}
      pointed={index}
      onPoint={(next) => setPointed(next === null ? null : { buckets, index: next })}
    />
  );
  const table = (className: string) => (
    <Disclosure summary="Show as a table" summaryClassName={cn('w-fit pr-2.5', className)}>
      <ChartTable title={title} buckets={buckets} unit={unit} />
    </Disclosure>
  );

  // Closed on a phone, so the list starts on the first screen.
  if (phone && instead === null) {
    return (
      <Disclosure
        summary={<h2>{title}</h2>}
        className="border-b border-border py-1.5"
        summaryClassName="mx-2.5 font-semibold text-foreground"
        contentClassName="pt-1 pb-2"
      >
        <div className="px-4 pb-1">{detail}</div>
        {lanes}
        <div className="mt-1 px-4">{table('-ml-1.5')}</div>
      </Disclosure>
    );
  }

  return (
    <section aria-labelledby={headingId} className="border-b border-border pt-[22px] pb-4">
      <div className={cn(LIST_EDGES, 'flex flex-wrap items-baseline gap-x-4 gap-y-1')}>
        <h2 id={headingId} className="text-lg font-semibold tracking-[-0.005em]">
          {title}
        </h2>
        {instead === null && detail}
      </div>
      {instead !== null ? (
        <div className={LIST_EDGES}>
          <p className="mt-1 max-w-[62ch] text-base text-foreground-soft">{instead}</p>
        </div>
      ) : (
        <>
          <div className="mt-1">{lanes}</div>
          <div className={cn(LIST_EDGES, 'mt-2')}>{table('-ml-1.5 @min-[600px]/pane:-ml-[26px]')}</div>
        </>
      )}
    </section>
  );
}

function Lanes({
  dashboard,
  unit,
  label,
  pointed,
  onPoint,
}: {
  dashboard: Dashboard;
  unit: ChartUnit;
  label: string;
  /** The column under the pointer. */
  pointed: number | null;
  onPoint: (index: number | null) => void;
}) {
  const { buckets } = dashboard;
  const highest = LANES.map(({ severity }) => Math.max(...buckets.map((bucket) => bucket[severity])));
  const perFinding = Math.min(MAX_UNIT, LANES_HEIGHT / Math.max(1, highest[0] + highest[1] + highest[2]));
  const columns = { gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` };
  const lastIndex = buckets.length - 1;
  /** Where the dates are close, only every fourth week or third month has one. */
  const step = unit === 'week' ? 4 : 3;

  const cells = (render: (bucket: Bucket, index: number) => ReactNode, className: string) =>
    buckets.map((bucket, index) => (
      <div key={bucket.start} data-column={index} className={cn(className, pointed === index && 'bg-surface-hover')}>
        {render(bucket, index)}
      </div>
    ));

  const columnAt = (target: EventTarget) => {
    const column = target instanceof Element ? target.closest<HTMLElement>('[data-column]') : null;
    return column === null ? null : Number(column.dataset.column);
  };
  // A finger points by a tap: it leaves the screen, and what it chose stays.
  const byMouse = (event: PointerEvent, index: number | null) => {
    if (event.pointerType !== 'touch') onPoint(index);
  };

  return (
    <div
      role="img"
      aria-label={label}
      onPointerOver={(event) => byMouse(event, columnAt(event.target))}
      onPointerLeave={(event) => byMouse(event, null)}
      onClick={(event) => onPoint(columnAt(event.target))}
    >
      {LANES.map(({ severity, bar }, lane) => (
        <div key={severity} className={laneClasses}>
          <div className="flex items-end justify-center pr-[calc(var(--pane-text)-var(--gutter-mark))] pb-[7px] @max-[600px]/pane:hidden">
            <SeverityMark severity={severity} />
          </div>
          <p className="flex items-center gap-2 self-end pb-1 text-sm @max-[600px]/pane:pt-2">
            <SeverityMark severity={severity} className="hidden @max-[600px]/pane:block" />
            <SeverityLabel severity={severity} />
            <span className="font-semibold">{dashboard[severity]}</span>
          </p>
          <div
            className="grid border-b border-border-strong text-xs text-muted-foreground"
            // The line of text above the highest column.
            style={{ ...columns, height: `calc(${highest[lane] * perFinding}px + 1.375rem)` }}
          >
            {cells((bucket) => {
              const count = bucket[severity];
              if (count === 0) return null;
              return (
                <>
                  {count}
                  <span
                    className={cn('w-[min(24px,64%)] shrink-0 rounded-t-sm forced-colors:bg-[CanvasText]', bar)}
                    style={{ height: Math.max(2, count * perFinding) }}
                  />
                </>
              );
            }, 'flex min-w-0 flex-col items-center justify-end')}
          </div>
        </div>
      ))}
      <div className={cn(laneClasses, 'text-xs text-muted-foreground')}>
        <p className="col-start-2 flex items-baseline gap-2 pt-1 text-sm @max-[600px]/pane:col-start-1 @max-[600px]/pane:pt-2">
          Reviews <span className="font-semibold text-foreground">{dashboard.reviews}</span>
        </p>
        {/* More reviews find more, and a week without findings is not a week without reviews. */}
        <div className="grid text-center" style={columns}>
          {cells(({ reviews }) => (reviews === 0 ? '–' : reviews), 'pt-1.5')}
        </div>
        <div className="col-start-3 grid whitespace-nowrap @max-[600px]/pane:col-start-1" style={columns}>
          {cells(
            (bucket, index) => (
              <span
                className={cn(
                  // In em, because it is about the size of the words.
                  (lastIndex - index) % step !== 0 && '@max-[64em]/pane:hidden',
                  lastIndex - index === step && '@max-[23em]/pane:hidden',
                )}
              >
                {index === lastIndex ? `This ${unit}` : tickText(bucket, unit)}
              </span>
            ),
            // The words of the last one are wider than a column: they end where the plot ends.
            'flex justify-center pt-1.5 pb-1 last:justify-end',
          )}
        </div>
      </div>
    </div>
  );
}

function ChartTable({ title, buckets, unit }: { title: string; buckets: readonly Bucket[]; unit: ChartUnit }) {
  const numbers = (bucket: Bucket) => [bucket.reviews, bucket.critical, bucket.warning, bucket.info, totalFindings(bucket)];
  return (
    <div
      role="region"
      aria-label={`${title}, table`}
      tabIndex={0}
      className="scrollbar-thin mt-1.5 max-w-[40rem] overflow-x-auto border-y border-border"
    >
      {/* Columns of one width, so the numbers do not follow the length of their headings. */}
      <table className="w-full min-w-[26rem] table-fixed text-sm whitespace-nowrap">
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th scope="col" className="w-1/4 py-1.5 pr-4 text-left font-normal">
              {unit === 'week' ? 'Week' : 'Month'}
            </th>
            {['Reviews', ...LANES.map(({ heading }) => heading), 'All'].map((heading) => (
              <th key={heading} scope="col" className="px-2 py-1.5 text-right font-normal last:pr-0.5">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {buckets.map((bucket) => (
            <tr key={bucket.start} className="border-t border-border">
              <th scope="row" className="py-1.5 pr-4 text-left font-normal">
                {rowText(bucket, unit)}
              </th>
              {numbers(bucket).map((count, index) => (
                <td
                  key={index}
                  className={cn('px-2 py-1.5 text-right last:pr-0.5', count === 0 && 'text-muted-foreground')}
                >
                  {count}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
