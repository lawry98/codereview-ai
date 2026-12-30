'use client';

import Link from 'next/link';
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';

import AccountFrame from '@/components/account/AccountFrame';
import { LIST_EDGES } from '@/components/account/edges';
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
import { EmptyPane, Loading, LoadFailed, SignInNotice, useRetryFocus } from '@/components/account/states';
import { nameFailure, useAccountData } from '@/components/account/use-account-data';
import { useAccountPage } from '@/components/account/use-account-page';
import { Button } from '@/components/ui/button';
import { HISTORY_ENDPOINT, type HistoryBody, PULLS_PATH, REVIEWS_PATH } from '@/lib/account-protocol';
import { buildDashboard, type Period, repositoryKey } from '@/lib/dashboard';
import { cn } from '@/lib/utils';

const TITLE = 'Reviews';
const LOADING_LABEL = 'your reviews';

/**
 * The reviews of the person who is signed in: figures and a chart over time, and the list. All of it is computed here,
 * from the entries of the history. Period, repository and search last as long as the page.
 */
export default function ReviewsPage({ signedIn, examples }: { signedIn: boolean; examples: ExampleNames }) {
  const page = useAccountPage(signedIn);
  const { view, update } = useAccountData<HistoryBody>(page, HISTORY_ENDPOINT);
  const [period, setPeriod] = useState<Period>('13w');
  const [chosen, setChosen] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const items = view.is === 'loaded' ? view.body.items : null;
  const at = view.is === 'loaded' ? view.at : null;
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
    return <SignInPanel title={TITLE} lead="Sign in to see the reviews you started." returnTo={REVIEWS_PATH} />;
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
  const changePeriod = (next: Period) => {
    toTop();
    setPeriod(next);
  };
  const changeRepository = (next: string | null) => {
    toTop();
    setChosen(next);
  };

  return frame(
    <>
      <PeriodSwitch period={period} onChange={changePeriod} />
      {view.is === 'failed' && <SheetEnd />}
      {view.is === 'loading' && (
        <Loading label={LOADING_LABEL}>
          <PeriodFiguresSkeleton />
        </Loading>
      )}
      {dashboard !== null && (
        <PeriodFigures dashboard={dashboard} repository={repository} onRepositoryChange={changeRepository} />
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
        period={period}
        repository={repository}
        examples={examples}
        onLongerPeriod={() => {
          changePeriod('12m');
          // The button that was pressed goes with the empty period.
          document.querySelector<HTMLElement>('[data-period="12m"]')?.focus();
        }}
        onDeleted={(runId) => update((body) => ({ items: body.items.filter((item) => item.runId !== runId) }))}
        focusHeading={() => heading.current?.focus()}
      />
    ),
  );
}
