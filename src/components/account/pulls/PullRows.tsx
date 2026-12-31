'use client';

import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { LIST_EDGES } from '@/components/account/edges';
import { pullUrl, repositoryName } from '@/components/account/pulls/repository';
import TimeAgo from '@/components/account/TimeAgo';
import { Button } from '@/components/ui/button';
import { type AccountFailure, accountRequest } from '@/lib/account-client';
import {
  type ConnectedRepository,
  pullsEndpoint,
  type PullItem,
  type PullsBody,
  type PullState,
} from '@/lib/account-protocol';
import { pluralise } from '@/lib/format';
import { sharePath } from '@/lib/run-protocol';
import { cn } from '@/lib/utils';

export default function PullRows({
  repository,
  pulls,
  now,
  starting,
  onReview,
}: {
  repository: ConnectedRepository;
  pulls: readonly PullItem[];
  now: number;
  /** The pull request whose review is about to start. The others wait. */
  starting: number | null;
  onReview: (pull: PullItem) => void;
}) {
  return (
    // In a narrow pane the filters above take two lines, more than the page keeps clear for what gets the focus.
    <ul role="list" aria-label={`Pull requests of ${repositoryName(repository)}`} className="@max-[600px]/pane:**:scroll-mt-7">
      {pulls.map((pull) => (
        <PullRow
          key={pull.number}
          pull={pull}
          href={pullUrl(repository, pull.number)}
          now={now}
          button={starting === null ? 'ready' : starting === pull.number ? 'starting' : 'waiting'}
          onReview={onReview}
        />
      ))}
    </ul>
  );
}

function PullRow({
  pull,
  href,
  now,
  button,
  onReview,
}: {
  pull: PullItem;
  href: string;
  now: number;
  button: 'ready' | 'starting' | 'waiting';
  onReview: (pull: PullItem) => void;
}) {
  const { number, title, author, draft, state, updatedAt, lastReview } = pull;
  const words = [draft && 'Draft', state === 'merged' && 'Merged', state === 'closed' && 'Closed'].filter(Boolean);
  return (
    <li
      data-pull={number}
      // The gutter is as wide as everywhere, and wider only for a number that has no room in it.
      className="grid grid-cols-[minmax(calc(var(--gutter-mark)+var(--gutter-num)),max-content)_minmax(0,1fr)_auto] border-b border-border pr-(--pane-end) hover:bg-background"
    >
      {/* Where line numbers stand. */}
      <span className="pt-[11px] text-right font-mono text-[0.75rem] leading-(--lh-code) text-line-number">#{number}</span>
      <div className="min-w-0 pt-2.5 pb-2 pl-[calc(var(--gutter-sign)+2px)]">
        {/* The whole title on hover. On the link, screen readers would read it twice. */}
        <p className="text-base leading-5 font-medium" title={title}>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="line-clamp-2 rounded-sm underline-offset-3 [overflow-wrap:anywhere] hover:underline"
          >
            {title} <span className="sr-only">on GitHub, in a new tab</span>
          </a>
        </p>
        {/* Both lines can be links, so there is room between them for a finger. */}
        <p className="mt-[5px] flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          <span className="[overflow-wrap:anywhere]">
            {/* Words, not marks: a colour here would look like a severity. */}
            {words.length > 0 && <span className="mr-3 text-foreground">{words.join(', ')}</span>}
            {author}, updated <TimeAgo iso={updatedAt} now={now} />
          </span>
          {lastReview !== null && <LastReview review={lastReview} now={now} />}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={button === 'starting'}
        disabled={button === 'waiting'}
        aria-label={`${button === 'starting' ? 'Starting' : lastReview?.current ? 'Review again' : 'Review'} #${number}, ${title}`}
        onClick={() => onReview(pull)}
        className="my-auto ml-4 min-w-28 @max-[600px]/pane:min-w-0"
      >
        {button === 'starting' ? (
          'Starting'
        ) : (
          <span>
            Review{lastReview?.current && <span className="@max-[600px]/pane:sr-only"> again</span>}
          </span>
        )}
      </Button>
    </li>
  );
}

function LastReview({ review, now }: { review: NonNullable<PullItem['lastReview']>; now: number }) {
  const { runId, at, findings, current, linkAlive, simulated, stoppedEarly } = review;
  const linked = (text: ReactNode) =>
    linkAlive ? (
      <Button asChild variant="link" className="inline-block whitespace-normal">
        <Link href={sharePath(runId)} prefetch={false}>
          {text}
        </Link>
      </Button>
    ) : (
      text
    );
  if (!current) return <span>New commits since the {linked(simulated ? 'last simulated review' : 'last review')}</span>;
  // "No findings" is a verdict: not of patterns that did not match, nor of a review that did not read everything.
  const outcome = [
    simulated && 'simulated',
    stoppedEarly && 'stopped early',
    findings > 0 ? pluralise(findings, 'finding') : !stoppedEarly && (simulated ? 'nothing reported' : 'no findings'),
  ].filter(Boolean);
  return (
    <span>
      {linked(
        <span>
          Reviewed <TimeAgo iso={at} now={now} unit="day" />, {outcome.join(', ')}
        </span>,
      )}
    </span>
  );
}

/** Loads the next page. Give it a `key` per list, so an answer for another one is dropped. */
export function LoadOlder({
  repository,
  state,
  page,
  loaded,
  onLoaded,
  onRefused,
}: {
  repository: ConnectedRepository;
  state: PullState;
  page: number;
  /** How many are there already. */
  loaded: number;
  onLoaded: (body: PullsBody, page: number) => void;
  /** Another try will not help: then the whole list has to go. True when it does. */
  onRefused: (failure: AccountFailure) => boolean;
}) {
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<AccountFailure | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const load = async () => {
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    const { owner, name } = repository;
    const result = await accountRequest<PullsBody>(pullsEndpoint({ owner, repo: name, state, page }), {
      signal: controller.signal,
    });
    if (controller.signal.aborted || (!result.ok && onRefused(result))) return;
    setLoading(false);
    setFailure(result.ok ? null : result);
    if (result.ok) onLoaded(result.body, page);
  };

  return (
    <div className={cn(LIST_EDGES, 'flex flex-wrap items-center gap-x-4 gap-y-2 py-4 text-sm text-muted-foreground')}>
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={loading}
        onClick={() => void load()}
        // Large text on a small screen needs a second line.
        className="h-auto min-h-(--control-h-sm) max-w-full whitespace-normal"
      >
        {loading ? 'Loading' : 'Load older pull requests'}
      </Button>
      {failure === null ? (
        <span>Search covers the {loaded} loaded so far.</span>
      ) : (
        <span role="alert" className="text-destructive">
          {failure.message}
        </span>
      )}
    </div>
  );
}
