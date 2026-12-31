/** What sign-in, sessions and stored GitHub tokens add to the public API of core. `src/core/index.ts` re-exports it. */
export { type AccountKeys, deriveAccountKeys, randomId, sha256Hex } from "./crypto";
export {
  createSession,
  endAllSessions,
  endSession,
  isEpochCurrent,
  isSessionLive,
  isSignInAlive,
  type LiveSession,
  type NewSession,
  resolveSession,
} from "./sessions";
export {
  ACCOUNT_LIMITS,
  type AccountLimitBucket,
  addressSubject,
  countRequest,
  type LimitResult,
} from "./rate-limit";
export {
  getUserToken,
  type HeldGitHubAccess,
  holdGitHubAccess,
  isGitHubConnected,
  type UserTokenDeps,
  type UserTokenFailure,
  withUserClient,
} from "./user-token";
export {
  beginSignIn,
  finishSignIn,
  type FinishSignInOptions,
  openSignInFlow,
  SIGN_IN_FLOW_SECONDS,
  type SignInFailure,
  type SignInFlow,
} from "./sign-in";
