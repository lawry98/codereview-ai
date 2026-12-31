'use client';

import { useId, useMemo, useRef, useState } from 'react';

import Announcement from '@/components/account/Announcement';
import { LIST_EDGES } from '@/components/account/edges';
import { periodText, unitOf } from '@/components/account/reviews/chart-text';
import DeleteReview from '@/components/account/reviews/DeleteReview';
import LaneChart from '@/components/account/reviews/LaneChart';
import { type ReviewFilters, ROWS_PER_PAGE } from '@/components/account/reviews/review-filters';
import { type ExampleNames, reviewsText, rowTitle, targetName } from '@/components/account/reviews/review-text';
import ReviewRows, { focusReview } from '@/components/account/reviews/ReviewRows';
import { howLongTheyLast } from '@/components/account/reviews/ReviewsSheet';
import SearchField, { matchesSearch } from '@/components/account/SearchField';
import { Loading } from '@/components/account/states';
import { SEARCH_PAUSE_MS } from '@/components/account/use-paused';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { Skeleton } from '@/components/ui/skeleton';
import type { HistoryItem } from '@/lib/account-protocol';
import { type Dashboard, inPeriod, type Period, repositoryKey, totalFindings } from '@/lib/dashboard';
import { pluralise } from '@/lib/format';
import { cn } from '@/lib/utils';

const barClasses = cn(
  LIST_EDGES,
  'stays-in-view sticky top-(--header-h) z-(--z-sticky) flex min-h-(--panebar-h) items-center justify-between gap-4 border-b border-border bg-surface-code py-1 text-sm short:static max-md:py-2',
  // A field is 44px high on touch.
  'md:pointer-coarse:min-h-14',
);

/** The chart and the list of what is in the period, for one repository or all. */
export default function ReviewsPane({
  items,
  now,
  dashboard,
  filters,
  onFiltersChange,
  examples,
  shareLinkDays,
  onLongerPeriod,
  onDeleted,
  focusHeading,
}: {
  items: readonly HistoryItem[];
  /** When they were loaded. */
  now: number;
  dashboard: Dashboard;
  filters: ReviewFilters;
  onFiltersChange: (change: Partial<ReviewFilters>) => void;
  examples: ExampleNames;
  /** How long a review can be opened. */
  shareLinkDays: number;
  /** Changes to 12 months. */
  onLongerPeriod: () => void;
  onDeleted: (runId: string) => void;
  /** To the heading of the page, when nothing of the list is left. */
  focusHeading: () => void;
}) {
  const { period, repository, search, shown } = filters;
  const setSearch = (next: string) => onFiltersChange({ search: next, shown: ROWS_PER_PAGE });
  const field = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const titleId = useId();

  const listed = useMemo(
    () =>
      items.filter(
        (item) =>
          inPeriod(item, period, new Date(now)) && (repository === null || repositoryKey(item) === repository),
      ),
    [items, period, repository, now],
  );
  const found = useMemo(
    () =>
      listed.filter((item) => matchesSearch(search, rowTitle(item, examples), targetName(item, examples), item.label)),
    [listed, search, examples],
  );

  const [deleting, setDeleting] = useState<HistoryItem | null>(null);
  /** The review that takes the place of the deleted one. */
  const next = useRef<string | null>(null);
  const [deletions, setDeletions] = useState(0);

  // One thing at a time is announced: a deletion until something else changes, else what is in view.
  const filter = `${period} ${repository} ${search}`;
  const [deletedIn, setDeletedIn] = useState<string | null>(null);
  if (deletedIn !== null && deletedIn !== filter) setDeletedIn(null);
  const figures = `${reviewsText(dashboard.reviews)}, ${pluralise(totalFindings(dashboard), 'finding')}`;

  return (
    <>
      <Announcement
        text={deletedIn === filter ? 'Review deleted' : search.trim() === '' ? figures : reviewsText(found.length)}
        // Or a second deletion would not be heard.
        id={deletions}
        pause={search === '' ? 0 : SEARCH_PAUSE_MS}
      />
      {listed.length === 0 ? (
        <NoneInPeriod period={period} repository={repositoryName(dashboard, repository)} onLongerPeriod={onLongerPeriod} />
      ) : (
        <>
          <LaneChart dashboard={dashboard} period={period} now={new Date(now)} />
          <section aria-labelledby={titleId}>
            <div className={barClasses}>
              <h2
                ref={title}
                id={titleId}
                tabIndex={-1}
                className="font-semibold whitespace-nowrap outline-none max-md:sr-only"
              >
                {search.trim() === '' ? reviewsText(listed.length) : `${found.length} of ${reviewsText(listed.length)}`}
              </h2>
              <SearchField
                ref={field}
                label="Search reviews"
                placeholder="Search by repository or title"
                value={search}
                onChange={setSearch}
                className="max-w-64 max-md:max-w-none"
              />
            </div>
            {found.length === 0 ? (
              <div className={cn(LIST_EDGES, 'py-4 text-sm')}>
                <p className="text-muted-foreground">No reviews match this search.</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    setSearch('');
                    field.current?.focus();
                  }}
                >
                  Clear search
                </Button>
              </div>
            ) : (
              <ReviewRows
                labelledBy={titleId}
                items={found}
                shown={shown}
                onShownChange={(next) => onFiltersChange({ shown: next })}
                examples={examples}
                onDelete={setDeleting}
              />
            )}
          </section>
          {dashboard.unavailable > 0 && (
            <p className={cn(LIST_EDGES, 'py-4 text-sm text-muted-foreground lg:hidden')}>{howLongTheyLast(shareLinkDays)}</p>
          )}
        </>
      )}
      {deleting !== null && (
        <DeleteReview
          key={deleting.runId}
          item={deleting}
          examples={examples}
          onDeleted={() => {
            const index = found.indexOf(deleting);
            next.current = (found[index + 1] ?? found[index - 1])?.runId ?? null;
            setDeletedIn(filter);
            setDeletions(deletions + 1);
            onDeleted(deleting.runId);
          }}
          onClosed={() => {
            setDeleting(null);
            // Nothing was deleted: back to the button that asked.
            if (focusReview(deleting.runId, 'delete')) return;
            if (next.current !== null && focusReview(next.current)) return;
            if (title.current !== null) title.current.focus();
            else focusHeading();
          }}
        />
      )}
    </>
  );
}

function repositoryName({ repositories }: Dashboard, key: string | null): string | null {
  return repositories.find((choice) => choice.key === key)?.label ?? null;
}

function NoneInPeriod({
  period,
  repository,
  onLongerPeriod,
}: {
  period: Period;
  repository: string | null;
  onLongerPeriod: () => void;
}) {
  return (
    <p className={cn(LIST_EDGES, 'pt-[22px] pb-6 text-base text-foreground-soft')}>
      No reviews {repository !== null && `of ${repository} `}in the last {periodText(period)}.{' '}
      {period !== '12m' && (
        <Button type="button" variant="link" onClick={onLongerPeriod}>
          Show 12 months
        </Button>
      )}
    </p>
  );
}

/** The pane while the reviews load. The heading is there at once; the sheet says what is loading. */
export function ReviewsPaneSkeleton({ period }: { period: Period }) {
  const title = `Findings per ${unitOf(period)}`;
  return (
    <>
      <div className="border-b border-border pt-[22px] pb-4 max-md:hidden">
        <h2 className={cn(LIST_EDGES, 'text-lg font-semibold tracking-[-0.005em]')}>{title}</h2>
        <Loading className={cn(LIST_EDGES, 'mt-1')}>
          {/* The lanes with their numbers, two lines of text, and the button for the table. */}
          <Skeleton className="h-[calc(120px+7.25rem)]" />
          <div className="mt-2 h-[30px] pointer-coarse:h-11" />
        </Loading>
      </div>
      {/* As the chart on a phone: closed. */}
      <Disclosure
        summary={<h2>{title}</h2>}
        className="border-b border-border py-1.5 md:hidden"
        summaryClassName="mx-2.5 font-semibold text-foreground"
      >
        {null}
      </Disclosure>
      <Loading>
        <div className={barClasses}>
          <Skeleton className="h-3.5 w-20 max-md:hidden" />
          <Skeleton className="h-7 w-64 max-md:h-11 max-md:w-full" />
        </div>
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} data-row-placeholder className={cn(LIST_EDGES, 'border-b border-border py-2.5')}>
            <Skeleton className={cn('my-1 h-3.5', index % 2 === 0 ? 'w-72' : 'w-56')} />
            <Skeleton className="mt-2 h-2.5 w-44" />
          </div>
        ))}
      </Loading>
    </>
  );
}
