/**
 * The one rule for what counts as a public repository. `GITHUB_TOKEN` and the token of a signed-in person can read more
 * than that, and nothing of it may be reviewed, stored or shown.
 */

/** The fields of a repository in any answer of GitHub that say who can read it. Not trusted to be what they should. */
export interface RepositoryAccess {
  private?: unknown;
  visibility?: unknown;
}

/**
 * True only when GitHub says so in every field it sends. An `internal` repository is not public, and neither is one about
 * which nothing is known.
 */
export function isPublicRepository(repository: RepositoryAccess | null | undefined): boolean {
  if (repository?.private !== false) return false;
  return repository.visibility === undefined || repository.visibility === "public";
}
