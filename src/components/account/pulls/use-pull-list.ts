'use client';

import { useSearchParams } from 'next/navigation';
import { useState } from 'react';

import type { PullFilter } from '@/components/account/pulls/PullsPane';
import { findRepository, REPOSITORY_PARAM, repositoryName } from '@/components/account/pulls/repository';
import { type DataView, useAccountData } from '@/components/account/use-account-data';
import type { AccountPage } from '@/components/account/use-account-page';
import type { AccountFailure } from '@/lib/account-client';
import {
  type ConnectedRepository,
  PULLS_PATH,
  type PullsBody,
  pullsEndpoint,
  REPOSITORIES_ENDPOINT,
  type RepositoriesBody,
} from '@/lib/account-protocol';

const FIRST_FILTER: PullFilter = { state: 'open', drafts: true, search: '' };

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
  filter: PullFilter;
  changeFilter: (change: Partial<PullFilter>) => void;
  /** The next page. */
  addOlder: (body: PullsBody) => void;
  /** GitHub wants a new sign-in: nothing on the page works any more. */
  reauth: boolean;
  /** For a request that failed. True: this takes care of it. */
  handle: (failure: Pick<AccountFailure, 'code'>) => boolean;
}

/** The connected repositories, the one in view (it is in the address) and its pull requests. */
export function usePullList(page: AccountPage): PullList {
  const connected = useAccountData<RepositoriesBody>(page, REPOSITORIES_ENDPOINT);
  const repositories = connected.view;

  const asked = useSearchParams().get(REPOSITORY_PARAM);
  const [gone, setGone] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);
  const [filter, setFilter] = useState(FIRST_FILTER);

  const listed = repositories.is === 'loaded' ? repositories.body.repositories : [];
  // Nothing takes the place of one that is gone or unknown, or a press on Review could meet the wrong repository.
  const selected = gone !== null ? null : asked === null ? (listed[0] ?? null) : findRepository(listed, asked);
  const path =
    selected === null
      ? null
      : pullsEndpoint({ owner: selected.owner, repo: selected.name, state: filter.state, page: 1 });
  const loaded = useAccountData<PullsBody>(page, path);
  const pulls = loaded.view;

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
      setFilter((current) => ({ ...current, search: '' }));
    },
    pulls,
    listKey: path ?? '',
    filter,
    changeFilter: (change) => setFilter((current) => ({ ...current, ...change })),
    addOlder: (older) =>
      loaded.update(({ pulls: before }) => {
        // One that was updated in between moves to another page and can come twice.
        const known = new Set(before.map(({ number }) => number));
        return { ...older, pulls: [...before, ...older.pulls.filter(({ number }) => !known.has(number))] };
      }),
    reauth: reauth || (repositories.is === 'failed' && repositories.failure.code === 'github_reauth'),
    handle,
  };
}
