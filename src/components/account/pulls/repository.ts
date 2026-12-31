import type { ConnectedRepository, RepositoriesBody } from '@/lib/account-protocol';
import { targetUrl } from '@/lib/source-links';

/** The name of the repository in the address of `/pulls`. */
export const REPOSITORY_PARAM = 'repo';

export const repositoryName = ({ owner, name }: ConnectedRepository): string => `${owner}/${name}`;

/** Names on GitHub are the same in any letter case. Null for one that is not in the list. */
export function findRepository(
  repositories: readonly ConnectedRepository[],
  name: string | null,
): ConnectedRepository | null {
  const wanted = name?.toLowerCase();
  return repositories.find((repository) => repositoryName(repository).toLowerCase() === wanted) ?? null;
}

export function repositoryUrl({ owner, name }: ConnectedRepository): string {
  return targetUrl({ kind: 'github_repo', owner, repo: name, ref: null });
}

export function pullUrl({ owner, name }: ConnectedRepository, number: number): string {
  return targetUrl({ kind: 'github_pr', owner, repo: name, number });
}

/** One place on GitHub to change what the App may read: that of the only installation, or the one that asks which. */
export function changeUrl({ installations, installUrl }: RepositoriesBody): string | null {
  return installations.length === 1 ? installations[0].manageUrl : installUrl;
}
