'use client';

import { useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { FIRST_FILTERS, type PullFilters, readFilters } from '@/components/account/pulls/pull-filters';
import { findRepository, REPOSITORY_PARAM, repositoryName } from '@/components/account/pulls/repository';
import { type DataView, useAccountData } from '@/components/account/use-account-data';
import type { AccountPage } from '@/components/account/use-account-page';
import { useKeptView } from '@/components/account/use-kept-view';
import { type AccountFailure, accountRequest, type AccountResult } from '@/lib/account-client';
import {
  type ConnectedRepository,
  PULLS_PATH,
  type PullsBody,
  pullsEndpoint,
  type PullsQuery,
  REPOSITORIES_ENDPOINT,
  type RepositoriesBody,
} from '@/lib/account-protocol';

/** The list that the repository was chosen from is out of date: it was removed, renamed, or is not public any more. */
const isGone = (code: AccountFailure['code']): boolean =>
  code === 'not_found' || code === 'not_public' || code === 'not_installed';

export interface PullList {
  repositories: DataView<RepositoriesBody>;
  /** Null: the address names one that is not in the list, or the one that was open is gone. */
  selected: ConnectedRepository | null;
  /** The name of the one that is gone, until another is chosen. */
  gone: string | null;
  choose: (name: string) => void;
  pulls: DataView<PullsBody>;
  /** Names the list: the repository and the state. */
  listKey: string;
  filters: PullFilters;
  changeFilters: (change: Partial<PullFilters>) => void;
  /** `page` of the list has arrived. */
  addOlder: (body: PullsBody, page: number) => void;
  /** GitHub wants a new sign-in: nothing on the page works any more. */
  reauth: boolean;
  /** For a request that failed. True: this takes care of it. */
  handle: (failure: Pick<AccountFailure, 'code'>) => boolean;
}

type ListQuery = Omit<PullsQuery, 'page'>;

/** The connected repositories, the one in view (it is in the address) and its pull requests. */
export function usePullList(page: AccountPage): PullList {
  const connected = useAccountData<RepositoriesBody>(page, REPOSITORIES_ENDPOINT);
  const repositories = connected.view;
  const asked = useSearchParams().get(REPOSITORY_PARAM);
  const [gone, setGone] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);
  const [isListed, setIsListed] = useState(false);
  const { view: filters, change: changeFilters } = useKeptView({
    page: PULLS_PATH,
    initial: FIRST_FILTERS,
    read: readFilters,
    login: page.view === 'signed_in' ? page.viewer.login : null,
    ready: isListed,
    rowAttribute: 'data-pull',
  });

  const listed = repositories.is === 'loaded' ? repositories.body.repositories : [];
  // Nothing takes the place of one that is gone or unknown, or a press on Review could meet the wrong repository.
  const selected = gone !== null ? null : asked === null ? (listed[0] ?? null) : findRepository(listed, asked);
  const query: ListQuery | null =
    selected === null ? null : { owner: selected.owner, repo: selected.name, state: filters.state };
  const path = query === null ? null : pullsEndpoint({ ...query, page: 1 });
  const loaded = useAccountData<PullsBody>(page, path, (first, signal) =>
    // As many pages as there were, so that Back finds the row that was opened.
    query === null ? accountRequest(first, { signal }) : loadPages(query, filters.pages, signal),
  );
  const pulls = loaded.view;
  if (isListed !== (pulls.is === 'loaded')) setIsListed(pulls.is === 'loaded');

  const name = selected === null ? null : repositoryName(selected);
  const handle = ({ code }: Pick<AccountFailure, 'code'>): boolean => {
    if (code === 'github_reauth') {
      setReauth(true);
    } else if (isGone(code) && name !== null) {
      setGone(name);
      connected.reload();
    } else {
      return false;
    }
    return true;
  };
  const failure = pulls.is === 'failed' ? pulls.failure : null;
  const [seen, setSeen] = useState(failure);
  if (failure !== seen) {
    setSeen(failure);
    if (failure !== null) handle(failure);
  }

  return {
    repositories,
    selected,
    gone,
    choose: (next) => {
      window.history.replaceState(null, '', `${PULLS_PATH}?${REPOSITORY_PARAM}=${next}`);
      setGone(null);
      changeFilters({ search: '', pages: 1 });
    },
    pulls,
    listKey: path ?? '',
    filters,
    changeFilters: (change) => changeFilters(change.state === undefined ? change : { ...change, pages: 1 }),
    addOlder: (older, pageNumber) => {
      loaded.update((before) => joined(before, older));
      changeFilters({ pages: pageNumber });
    },
    reauth: reauth || (repositories.is === 'failed' && repositories.failure.code === 'github_reauth'),
    handle,
  };
}

/** The first pages at once. When one of the later ones does not come, the list ends before it and offers it. */
async function loadPages(query: ListQuery, pages: number, signal: AbortSignal): Promise<AccountResult<PullsBody>> {
  const [first, ...others] = await Promise.all(
    Array.from({ length: pages }, (_, index) =>
      accountRequest<PullsBody>(pullsEndpoint({ ...query, page: index + 1 }), { signal }),
    ),
  );
  if (!first.ok) return first;
  let body = first.body;
  for (const other of others) {
    if (!other.ok || body.nextPage === null) break;
    body = joined(body, other.body);
  }
  return { ok: true, body };
}

function joined({ pulls }: PullsBody, older: PullsBody): PullsBody {
  // One that was updated in between moves to another page and can come twice.
  const known = new Set(pulls.map(({ number }) => number));
  return { ...older, pulls: [...pulls, ...older.pulls.filter(({ number }) => !known.has(number))] };
}
