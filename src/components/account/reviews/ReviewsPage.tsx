'use client';

import Link from 'next/link';
import { type ReactNode, useCallback, useMemo, useRef } from 'react';

import AccountFrame from '@/components/account/AccountFrame';
import { LIST_EDGES } from '@/components/account/edges';
import {
  FIRST_FILTERS,
  readFilters,
  type ReviewFilters,
  ROWS_PER_PAGE,
} from '@/components/account/reviews/review-filters';
import type { ExampleNames } from '@/components/account/reviews/review-text';
import ReviewsPane, { ReviewsPaneSkeleton } from '@/components/account/reviews/ReviewsPane';
import {
  FirstReview,
  PeriodFigures,
  PeriodFiguresSkeleton,
  PeriodSwitch,
} from '@/components/account/reviews/ReviewsSheet';
import SheetEnd from '@/components/account/SheetEnd';
import SignInPanel from '@/components/account/SignInPanel';
import type { SiteFacts } from '@/components/account/site-facts';
import { EmptyPane, Loading, LoadFailed, SignInNotice, useRetryFocus } from '@/components/account/states';
import { nameFailure, useAccountData } from '@/components/account/use-account-data';
import { useAccountPage } from '@/components/account/use-account-page';
import { useHeadingAtEnd } from '@/components/account/use-heading-at-end';
import { useKeptView } from '@/components/account/use-kept-view';
import { Button } from '@/components/ui/button';
import { HISTORY_ENDPOINT, type HistoryBody, PULLS_PATH, REVIEWS_PATH } from '@/lib/account-protocol';
import { buildDashboard, repositoryKey } from '@/lib/dashboard';
import { cn } from '@/lib/utils';

const TITLE = 'Reviews';
const LOADING_LABEL = 'your reviews';

/**
 * The reviews of the person who is signed in: figures and a chart over time, and the list. All of it is computed here,
 * from the entries of the history. What was chosen comes back with Back.
 */
export default function ReviewsPage({
  signedIn,
  examples,
  facts,
}: {
  signedIn: boolean;
  examples: ExampleNames;
  facts: SiteFacts;
}) {
  const page = useAccountPage(signedIn);
  const { view, update } = useAccountData<HistoryBody>(page, HISTORY_ENDPOINT);
  const items = view.is === 'loaded' ? view.body.items : null;
  const at = view.is === 'loaded' ? view.at : null;
  const { view: filters, change: changeFilters } = useKeptView({
    page: REVIEWS_PATH,
    initial: FIRST_FILTERS,
    read: readFilters,
    login: page.view === 'signed_in' ? page.viewer.login : null,
    ready: items !== null,
    rowAttribute: 'data-run',
  });
  const { period, repository: chosen } = filters;
  const heading = useRef<HTMLHeadingElement>(null);
  useHeadingAtEnd(page.view === 'ended', items !== null, heading);

  // The last review of a repository may have been deleted.
  const repository = items?.some((item) => repositoryKey(item) === chosen) ? chosen : null;
  const dashboard = useMemo(
    () => (items === null || at === null ? null : buildDashboard(items, { period, repository, now: new Date(at) })),
    [items, at, period, repository],
  );
  const onRetried = useRetryFocus(
    items !== null,
    useCallback(() => document.querySelector<HTMLElement>('[data-run] a') ?? heading.current, []),
  );

  if (page.view === 'sign_in') {
    return <SignInPanel title={TITLE} lead="Sign in to see the reviews you started." returnTo={REVIEWS_PATH} facts={facts} />;
  }

  /** One frame for every state, so a control in the sheet keeps the focus while the rest changes. */
  const frame = (sheet: ReactNode, pane: ReactNode) => (
    <AccountFrame title={TITLE} headingRef={heading} sheet={sheet} label="Your reviews">
      {pane}
    </AccountFrame>
  );
  if (page.view === 'ended') return frame(<SheetEnd />, <SignInNotice />);

  if (items?.length === 0) {
    return frame(
      <FirstReview />,
      <EmptyPane title="No reviews yet">
        <p>
          Enter an address on the start page, or choose one of{' '}
          <Button asChild variant="link">
            <Link href={PULLS_PATH} prefetch={false}>
              your pull requests
            </Link>
          </Button>
          . Pasted code, and reviews from the command line, MCP or the GitHub App, are not listed.
        </p>
      </EmptyPane>,
    );
  }

  const toTop = () => {
    // The list starts anew. Whoever was far down in it would see its middle or its end.
    const rows = document.querySelector('[data-run]')?.parentElement;
    if (rows && rows.getBoundingClientRect().top < 0) window.scrollTo(0, 0);
  };
  const choose = (change: Partial<ReviewFilters>) => {
    toTop();
    changeFilters({ ...change, shown: ROWS_PER_PAGE });
  };

  return frame(
    <>
      <PeriodSwitch period={period} onChange={(next) => choose({ period: next })} />
      {view.is === 'failed' && <SheetEnd />}
      {view.is === 'loading' && (
        <Loading label={LOADING_LABEL}>
          <PeriodFiguresSkeleton />
        </Loading>
      )}
      {dashboard !== null && (
        <PeriodFigures
          dashboard={dashboard}
          repository={repository}
          shareLinkDays={facts.shareLinkDays}
          onRepositoryChange={(next) => choose({ repository: next })}
        />
      )}
    </>,
    view.is === 'failed' ? (
      <LoadFailed
        failure={nameFailure(view.failure, 'Your reviews')}
        label={LOADING_LABEL}
        retrying={view.retrying}
        onRetry={() => {
          onRetried();
          view.retry();
        }}
        className={cn(LIST_EDGES, 'pt-[22px] pb-6')}
      />
    ) : items === null || at === null || dashboard === null ? (
      <ReviewsPaneSkeleton period={period} />
    ) : (
      <ReviewsPane
        items={items}
        now={at}
        dashboard={dashboard}
        filters={{ ...filters, repository }}
        onFiltersChange={changeFilters}
        examples={examples}
        shareLinkDays={facts.shareLinkDays}
        onLongerPeriod={() => {
          choose({ period: '12m' });
          // The button that was pressed goes with the empty period.
          document.querySelector<HTMLElement>('[data-period="12m"]')?.focus();
        }}
        onDeleted={(runId) => update((body) => ({ items: body.items.filter((item) => item.runId !== runId) }))}
        focusHeading={() => heading.current?.focus()}
      />
    ),
  );
}
