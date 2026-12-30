/** What working with GitHub as a signed-in person adds to the public API of core. `src/core/index.ts` re-exports it. */
export {
  appInstallUrl,
  listConnectedRepositories,
  listPullRequests,
  type ConnectedRepositories,
  type ConnectedRepository,
  type Installation,
  type ListedPullRequest,
  type PullRequestList,
} from "./connected";
