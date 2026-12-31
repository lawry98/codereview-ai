'use client';

import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import Announcement from '@/components/account/Announcement';
import { LIST_EDGES } from '@/components/account/edges';
import type { PullFilters } from '@/components/account/pulls/pull-filters';
import PullRows, { LoadOlder } from '@/components/account/pulls/PullRows';
import { GitHubLink } from '@/components/account/pulls/PullsSheet';
import { repositoryName, repositoryUrl } from '@/components/account/pulls/repository';
import type { PullList } from '@/components/account/pulls/use-pull-list';
import SearchField, { matchesSearch } from '@/components/account/SearchField';
import { Loading, LoadFailed, useRetryFocus } from '@/components/account/states';
import { nameFailure } from '@/components/account/use-account-data';
import { SEARCH_PAUSE_MS } from '@/components/account/use-paused';
import { Button } from '@/components/ui/button';
import { CheckboxField } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { tabClasses } from '@/components/ui/tab-classes';
import type { ConnectedRepository, PullItem, PullState } from '@/lib/account-protocol';
import { pluralise } from '@/lib/format';
import { cn } from '@/lib/utils';

const STATES: readonly { value: PullState; label: string; adjective: string }[] = [
  { value: 'open', label: 'Open', adjective: 'open ' },
  { value: 'closed', label: 'Closed', adjective: 'closed ' },
  { value: 'all', label: 'All', adjective: '' },
];

type ListFilters = Pick<PullFilters, 'state' | 'drafts' | 'search'>;

function filterPulls(pulls: readonly PullItem[], { drafts, search }: ListFilters): PullItem[] {
  return pulls.filter(
    (pull) => (drafts || !pull.draft) && matchesSearch(search, `#${pull.number}`, pull.title, pull.author),
  );
}

const pullsText = (count: number): string => pluralise(count, 'pull request');

/** The first title from `number` on, or of the list. */
function pullLink(number?: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-pull${number === undefined ? '' : `="${number}"`}] a`);
}

/** The pull requests of one repository, with what filters them. */
export default function PullsPane({
  list,
  repository,
  starting,
  onReview,
}: {
  list: PullList;
  repository: ConnectedRepository;
  /** The number of the pull request whose review is about to start. */
  starting: number | null;
  onReview: (pull: PullItem) => void;
}) {
  const { pulls: view, filters, changeFilters, listKey } = list;
  const searchField = useRef<HTMLInputElement>(null);
  const loaded = view.is === 'loaded' ? view.body.pulls : null;
  const found = loaded === null ? [] : filterPulls(loaded, filters);
  const onRetried = useRetryFocus(
    loaded !== null,
    useCallback(() => pullLink() ?? searchField.current, []),
  );

  /** What the last press on "Load older" brought. */
  const [older, setOlder] = useState<{ listKey: string; first: number; count: number } | null>(null);
  // It is no news any more once another list was there, or this one had to be loaded again.
  if (older !== null && (older.listKey !== listKey || loaded === null)) setOlder(null);
  useEffect(() => {
    // After the last page the button is gone. The first of the new ones is what comes next.
    if (older !== null && document.activeElement === document.body) pullLink(older.first)?.focus();
  }, [older]);

  const searching = filters.search.trim() !== '';

  return (
    <>
      <Announcement
        text={
          loaded === null
            ? ''
            : searching
              ? pullsText(found.length)
              : older !== null
                ? pluralise(older.count, 'more pull request')
                : `${pullsText(found.length)} in ${repositoryName(repository)}`
        }
        // A second page of the same size has the same words.
        id={loaded?.length}
        pause={searching ? SEARCH_PAUSE_MS : 0}
      />
      <PullsHead repository={repository} filters={filters} onFiltersChange={changeFilters} searchRef={searchField} />
      {view.is === 'loading' && <PullRowsSkeleton label="pull requests" />}
      {view.is === 'failed' && (
        <LoadFailed
          failure={nameFailure(view.failure, 'The pull requests')}
          label="pull requests"
          retrying={view.retrying}
          onRetry={() => {
            onRetried();
            view.retry();
          }}
          className={cn(LIST_EDGES, 'py-4')}
        />
      )}
      {view.is === 'loaded' && (
        <>
          {found.length > 0 ? (
            <PullRows repository={repository} pulls={found} now={view.at} starting={starting} onReview={onReview} />
          ) : (
            <NoPulls
              repository={repository}
              pulls={view.body.pulls}
              filters={filters}
              onShowDrafts={() => {
                flushSync(() => changeFilters({ drafts: true }));
                pullLink()?.focus();
              }}
              onClearSearch={() => {
                changeFilters({ search: '' });
                searchField.current?.focus();
              }}
            />
          )}
          {view.body.nextPage !== null && (
            <LoadOlder
              key={listKey}
              repository={repository}
              state={filters.state}
              page={view.body.nextPage}
              loaded={view.body.pulls.length}
              onLoaded={(body, page) => {
                list.addOlder(body, page);
                if (body.pulls.length > 0) setOlder({ listKey, first: body.pulls[0].number, count: body.pulls.length });
              }}
              onRefused={list.handle}
            />
          )}
        </>
      )}
    </>
  );
}

/** What is above the rows and stays while they load. */
function PullsHead({
  repository,
  filters,
  onFiltersChange,
  searchRef,
}: {
  repository: ConnectedRepository;
  filters: ListFilters;
  onFiltersChange: (change: Partial<ListFilters>) => void;
  searchRef: Ref<HTMLInputElement>;
}) {
  return (
    <>
      {/* In one column the menu above says which repository it is. */}
      <div className={cn(LIST_EDGES, 'pt-[22px] pb-[18px] max-lg:sr-only')}>
        <h2 className="text-lg font-semibold tracking-[-0.005em] [overflow-wrap:anywhere]">
          {repositoryName(repository)}
        </h2>
        <p className="mt-1 flex flex-wrap gap-x-3 text-base text-foreground-soft max-lg:hidden">
          {repository.description !== null && (
            <span className="[overflow-wrap:anywhere]">{repository.description}</span>
          )}
          <GitHubLink href={repositoryUrl(repository)} alone>
            Open on GitHub
          </GitHubLink>
        </p>
      </div>
      <div
        className={cn(
          LIST_EDGES,
          'stays-in-view sticky top-(--header-h) z-(--z-sticky) flex min-h-(--panebar-h) flex-wrap items-stretch gap-x-5 gap-y-2 border-y border-border bg-surface-code text-sm short:static max-lg:border-t-0',
          '@max-[600px]/pane:pb-2',
          // A field is 44px high on touch.
          '@min-[600px]/pane:pointer-coarse:min-h-14',
        )}
      >
        <div role="group" aria-label="State" className="flex min-h-[calc(var(--panebar-h)-2px)] gap-4 max-md:h-11">
          {STATES.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === filters.state}
              data-label={label}
              onClick={() => onFiltersChange({ state: value })}
              className={cn(tabClasses, 'px-0 outline-offset-2')}
            >
              {label}
            </button>
          ))}
        </div>
        <CheckboxField
          checked={filters.drafts}
          onChange={(event) => onFiltersChange({ drafts: event.target.checked })}
          className="text-muted-foreground @max-[600px]/pane:ml-auto"
        >
          Drafts
        </CheckboxField>
        <div className="ml-auto flex w-full items-center @min-[600px]/pane:my-1 @min-[600px]/pane:w-64 @min-[600px]/pane:pointer-coarse:w-72">
          <SearchField
            ref={searchRef}
            label="Search pull requests"
            placeholder="Search by title, number or author"
            value={filters.search}
            onChange={(search) => onFiltersChange({ search })}
          />
        </div>
      </div>
    </>
  );
}

/** Why no row is left, and how to get one back. */
function NoPulls({
  repository,
  pulls,
  filters,
  onShowDrafts,
  onClearSearch,
}: {
  repository: ConnectedRepository;
  /** All that are loaded. */
  pulls: readonly PullItem[];
  filters: ListFilters;
  onShowDrafts: () => void;
  onClearSearch: () => void;
}) {
  const adjective = STATES.find(({ value }) => value === filters.state)?.adjective ?? '';
  const hidden = filterPulls(pulls, { ...filters, drafts: true }).length;
  let content: ReactNode;
  if (pulls.length === 0) {
    content = (
      <p>
        No {adjective}pull requests in {repositoryName(repository)}.
      </p>
    );
  } else if (hidden > 0) {
    content = (
      <p>
        {hidden === 1 ? '1 draft is' : `${hidden} drafts are`} hidden.{' '}
        <Button type="button" variant="link" onClick={onShowDrafts}>
          Show drafts
        </Button>
      </p>
    );
  } else {
    content = (
      <>
        <p>No loaded pull request matches this search.</p>
        <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onClearSearch}>
          Clear search
        </Button>
      </>
    );
  }
  return <div className={cn(LIST_EDGES, 'py-4 text-sm text-muted-foreground')}>{content}</div>;
}

/** The rows while they load. */
export function PullRowsSkeleton({ label }: { label?: string }) {
  return (
    <Loading label={label}>
      {Array.from({ length: 6 }, (_, index) => (
        <div
          key={index}
          data-row-placeholder
          className={cn(LIST_EDGES, 'flex items-center gap-4 border-b border-border py-2.5')}
        >
          <div className="min-w-0 flex-1">
            <Skeleton className={cn('my-1 h-3.5 max-w-full', index % 2 === 0 ? 'w-72' : 'w-56')} />
            <Skeleton className="mt-2 h-2.5 w-44" />
          </div>
          <Skeleton className="h-(--control-h-sm) w-28 @max-[600px]/pane:w-20" />
        </div>
      ))}
    </Loading>
  );
}

/** The head while the repositories load. */
export function PullsHeadSkeleton() {
  return (
    <Loading>
      <div className={cn(LIST_EDGES, 'pt-[22px] pb-[18px] max-lg:hidden')}>
        <Skeleton className="my-1 h-4 w-52" />
        <Skeleton className="mt-3 h-3 w-80 max-w-full" />
      </div>
      <div
        className={cn(
          LIST_EDGES,
          'flex min-h-(--panebar-h) flex-wrap items-center justify-between gap-x-5 gap-y-2 border-y border-border max-lg:border-t-0 @max-[600px]/pane:pb-2',
          '@min-[600px]/pane:pointer-coarse:min-h-14',
        )}
      >
        <div className="flex h-(--panebar-h) items-center max-md:h-11">
          <Skeleton className="h-3.5 w-48" />
        </div>
        <Skeleton className="h-7 w-64 max-md:h-11 @max-[600px]/pane:w-full" />
      </div>
    </Loading>
  );
}
