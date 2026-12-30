'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import AccountFrame from '@/components/account/AccountFrame';
import { LIST_EDGES } from '@/components/account/edges';
import PullsPane, { PullRowsSkeleton, PullsHeadSkeleton } from '@/components/account/pulls/PullsPane';
import {
  chosenRepository,
  InstallApp,
  Lead,
  PullRunOptions,
  RepositoryChoice,
  RepositoryChoiceSkeleton,
  RepositoryNotes,
  StartByAddress,
} from '@/components/account/pulls/PullsSheet';
import { pullUrl } from '@/components/account/pulls/repository';
import { usePullList } from '@/components/account/pulls/use-pull-list';
import SheetEnd from '@/components/account/SheetEnd';
import SignInPanel from '@/components/account/SignInPanel';
import type { SiteFacts } from '@/components/account/site-facts';
import { EmptyPane, Loading, LoadFailed, SignInNotice, useRetryFocus } from '@/components/account/states';
import { nameFailure } from '@/components/account/use-account-data';
import { useAccountPage } from '@/components/account/use-account-page';
import { useHeadingAtEnd } from '@/components/account/use-heading-at-end';
import { creditsTone, useCredits } from '@/components/CreditsNotice';
import { requestStart, takePendingStart } from '@/components/launch/pending-start';
import type { PullItem, RepositoriesBody } from '@/lib/account-protocol';
import { cn } from '@/lib/utils';

const TITLE = 'Pull requests';
const NOTICE_EDGES = cn(LIST_EDGES, 'pt-[22px] pb-6');

/**
 * The public repositories that the GitHub App may read, and the pull requests of one of them. A press on Review opens the
 * start page, and the review begins there.
 */
export default function PullsPage({
  signedIn,
  returnTo,
  simulated,
  facts,
}: {
  signedIn: boolean;
  /** Where to go after signing in: this page, with the repository of its address. */
  returnTo: string;
  /** The server has no AI provider. */
  simulated: boolean;
  facts: SiteFacts;
}) {
  const page = useAccountPage(signedIn);
  const list = usePullList(page);
  const { repositories, selected, gone, filters } = list;
  const { credits } = useCredits();
  const mode = filters.mode ?? (page.view === 'signed_in' ? page.viewer.reviewMode : 'single-agent');

  const router = useRouter();
  const [starting, setStarting] = useState<number | null>(null);
  const review = ({ number }: PullItem) => {
    if (selected === null) return;
    setStarting(number);
    requestStart({ url: pullUrl(selected, number), mode, credits }, router.push);
  };
  useEffect(
    () => () => {
      // Whoever went somewhere else instead has changed their mind.
      if (window.location.pathname !== '/') takePendingStart();
    },
    [],
  );

  const heading = useRef<HTMLHeadingElement>(null);
  useHeadingAtEnd(page.view === 'ended' || list.reauth, list.pulls.is === 'loaded', heading);
  const onRetried = useRetryFocus(
    repositories.is === 'loaded',
    useCallback(() => chosenRepository() ?? heading.current, []),
  );

  if (page.view === 'sign_in') {
    return (
      <SignInPanel
        title={TITLE}
        lead="Sign in to choose a pull request from your public repositories."
        returnTo={returnTo}
        facts={facts}
      />
    );
  }

  /** One frame for every state, so a control in the sheet keeps the focus while the rest changes. */
  const frame = (sheet: ReactNode, pane: ReactNode) => (
    <AccountFrame title={TITLE} headingRef={heading} sheet={sheet} label="Pull requests to review">
      {pane}
    </AccountFrame>
  );
  if (page.view === 'ended') return frame(<SheetEnd />, <SignInNotice />);

  const freeRunsLeft = creditsTone({ credits, byokActive: false, exhausted: false }) !== 'exhausted';
  const lead = <Lead>{freeRunsLeft ? 'Pick one, and its review starts at once.' : 'Pick one to review.'}</Lead>;
  if (list.reauth) {
    return frame(
      <>
        {lead}
        <SheetEnd />
      </>,
      <SignInNotice code="github_reauth" />,
    );
  }

  const body = repositories.is === 'loaded' ? repositories.body : null;
  if (body !== null && body.repositories.length === 0) {
    return body.installations.length === 0
      ? frame(
          <>
            <Lead>
              Install the GitHub App on your public repositories to choose a pull request here. Private repositories
              cannot be reviewed.
            </Lead>
            <InstallApp body={body} />
          </>,
          <EmptyPane title="No repositories yet">
            <StartByAddress />
          </EmptyPane>,
        )
      : frame(
          <>
            <Lead>Connect a public repository to choose a pull request here.</Lead>
            <SheetEnd />
          </>,
          <EmptyPane title="No public repositories">
            <p>{whyNoRepository(body)}</p>
            <RepositoryNotes body={{ ...body, hiddenPrivate: 0 }} className="mt-3" />
          </EmptyPane>,
        );
  }

  return frame(
    <>
      {lead}
      <PullRunOptions mode={mode} onModeChange={(next) => list.changeFilters({ mode: next })} credits={credits} simulated={simulated} />
      {repositories.is === 'failed' && <SheetEnd />}
      {repositories.is === 'loading' && (
        <Loading label="your repositories">
          <RepositoryChoiceSkeleton />
        </Loading>
      )}
      {repositories.is === 'loaded' && (
        <>
          <RepositoryChoice
            body={repositories.body}
            now={repositories.at}
            selected={selected}
            onChange={list.choose}
          />
          <RepositoryNotes body={repositories.body} className="px-5 pt-3 pb-5 max-lg:hidden" />
        </>
      )}
    </>,
    repositories.is === 'failed' ? (
      <LoadFailed
        failure={nameFailure(repositories.failure, 'Your repositories')}
        label="your repositories"
        retrying={repositories.retrying}
        onRetry={() => {
          onRetried();
          repositories.retry();
        }}
        className={NOTICE_EDGES}
      />
    ) : gone !== null || (body !== null && selected === null) ? (
      <div className={cn(NOTICE_EDGES, 'text-base')}>
        <p role="alert">
          {gone === null
            ? 'The repository in the address is not among those that can be reviewed here.'
            : `${gone} is not public any more, or it is gone.`}
        </p>
        <p className="mt-1 text-foreground-soft">Choose a repository.</p>
      </div>
    ) : (
      <>
        {selected === null ? (
          <>
            <PullsHeadSkeleton />
            <PullRowsSkeleton />
          </>
        ) : (
          <PullsPane list={list} repository={selected} starting={starting} onReview={review} />
        )}
        {/* In one column at the end of the page, so the list starts on the first screen. */}
        {body !== null && (
          // Without what is said beside the choice.
          <RepositoryNotes body={{ ...body, automaticReviews: false }} className="px-5 pt-3 pb-5 max-md:px-4 lg:hidden" />
        )}
      </>
    ),
  );
}

function whyNoRepository({ hiddenPrivate, installations }: RepositoriesBody): string {
  if (hiddenPrivate === 1) {
    return 'Your connected repository is private. This version reviews public repositories only.';
  }
  if (hiddenPrivate > 0) {
    return `Your ${hiddenPrivate} connected repositories are private. This version reviews public repositories only.`;
  }
  return installations.every(({ suspended }) => suspended)
    ? 'The GitHub App may not read your repositories at the moment.'
    : 'The GitHub App has no repository that can be reviewed here. Archived ones are left out.';
}
