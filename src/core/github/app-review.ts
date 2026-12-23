/**
 * The GitHub App review orchestrator: the one function the webhook route defers to with `after()` (P5-plan-20). For
 * one `pull_request` opened/synchronize event it claims, caps, authenticates, reviews through the engine, builds,
 * redacts and posts, in that order:
 *
 * 1. `githubAppStatus(config)` not configured -> skipped `not_configured` (no store or network access).
 * 2. Store claim `ghapp:pr:<installationId>:<owner>/<repo>#<number>:<headSha>` (`incr`, 7-day TTL); a second claim
 *    -> skipped `duplicate` (P5-plan-06, first dedupe layer).
 * 3. Daily cap `ghapp:quota:<installationId>:<utcDay>` (`incr`, 2-day TTL) above `GITHUB_APP_DAILY_LIMIT` -> skipped
 *    `daily_limit`, claim released (P5-plan-11).
 * 4. Provider (default `createProvider({ config })`: the server key, else the Mock, labelled simulated), installation
 *    token for the event's repository (scoped, cached per process) and the App's bot login from `GET /app` with the
 *    App JWT (cached per process; the poster's marker check counts only this bot's reviews, P5-BV3-02).
 * 5. The pull request source (`createSourceForTarget` with the installation token, wrapped in `cachedSource` with the
 *    default limits) reviewed by `reviewSource` in `GITHUB_APP_REVIEW_MODE` with no sandbox (P5-plan-03); the report
 *    is built from the run's events (`buildRunReport`), then the review (`buildPullRequestReview`, on the head sha
 *    from `info().ref`; the PR files are fetched once thanks to `cachedSource`).
 * 6. The payload is redacted (`redactSecrets` with the installation token and `secretValues(config)`) and posted as
 *    one `COMMENT` review (`postPullRequestReview`, second dedupe layer: a marked review by the App's bot for this
 *    commit -> skipped `duplicate`).
 *
 * It never throws: nothing can observe an `after()` rejection, so every failure (token, source, a run that ends in
 * `error`, build, post, store) becomes `{ status: "failed", code }` (`toErrorInfo(error).code`), the claim is released
 * so a redelivery can retry, and nothing is posted (P5-plan-08). Logs are fixed texts carrying only the status, a
 * code or skip reason, the installation id and `owner/repo#n`: never a token, a key, the payload, PR or model text.
 * App runs are not saved as share links (P5-plan-10).
 *
 * Node only: App authentication uses `node:crypto` (`./app-auth`).
 */
import { buildRunReport } from "../agent/report";
import { reviewSource } from "../agent/review-target";
import { DEFAULT_AGENT_LIMITS } from "../agent/types";
import { type CoreConfig, githubAppStatus, secretValues } from "../config";
import { utcDay } from "../credits";
import { InputError, SourceError, toErrorInfo } from "../errors";
import type { RunEvent } from "../events";
import { createProvider } from "../llm";
import type { LLMProvider } from "../llm/types";
import { redactSecrets } from "../runs/sanitize";
import { cachedSource } from "../source/cache";
import { createSourceForTarget } from "../source/resolve";
import { GITHUB_OWNER_PATTERN, isValidGitHubRepoName, MAX_PR_NUMBER } from "../source/types";
import type { KeyValueStore } from "../store/types";
import {
  APP_CREDENTIALS_REJECTED_MESSAGE,
  APP_RATE_LIMIT_MESSAGE,
  APP_TOKEN_TIMEOUT_MESSAGE,
  createAppJwt,
  createInstallationTokenProvider,
  INSTALLATION_TOKEN_TIMEOUT_MS,
  type InstallationTokenProvider,
} from "./app-auth";
import { createGitHubClient, toSourceError } from "./client";
import { BOT_LOGIN_PATTERN, postPullRequestReview } from "./post-review";
import { buildPullRequestReview } from "./review-comments";
import { type PullRequestWebhookEvent, pullRequestLabel, pullRequestTarget } from "./webhook";

/** How long a pull request head stays claimed: redeliveries and duplicate events within it never run twice. */
export const APP_REVIEW_CLAIM_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Lifetime of a per-installation daily counter (two days, so it outlives its UTC day in every time zone). */
export const APP_REVIEW_QUOTA_TTL_SECONDS = 2 * 24 * 60 * 60;

/** `InputError` message for an event that is not a valid `PullRequestWebhookEvent` (only reachable by misuse). */
export const APP_REVIEW_EVENT_INVALID_MESSAGE = "The pull request event is not valid.";

/** `SourceError` message for a `GET /app` response without a usable App slug. */
export const APP_SLUG_RESPONSE_INVALID_MESSAGE = "GitHub returned an unexpected GitHub App response.";

export type AppReviewSkipReason = "not_configured" | "duplicate" | "daily_limit";

export type AppReviewResult =
  | {
      status: "posted";
      /** Id of the created review. */
      reviewId: number;
      /** Inline comments GitHub accepted (0 when they were folded into the body after a 422). */
      inlineCount: number;
      /** Findings listed in the review body (every finding when `folded`). */
      bodyCount: number;
      /** True when GitHub rejected an inline position and every comment was folded into the body. */
      folded: boolean;
      /** True for a Mock run: the review carries the Simulated banner and prefixes (P5-plan-09). */
      simulated: boolean;
    }
  | { status: "skipped"; reason: AppReviewSkipReason }
  | { status: "failed"; code: string };

export interface AppReviewDeps {
  /** Resolved configuration: `githubApp` (credentials, review mode, daily limit) and the secrets to redact. */
  config: CoreConfig;
  /** Holds the claim and the daily counter (a shared store makes the claim hold across instances). */
  store: KeyValueStore;
  /** Defaults to `createProvider({ config })` (the configured server key, else the Mock). */
  provider?: LLMProvider;
  /** Fetch for every GitHub request (tests pass a fixture fetch). Defaults to a late-bound `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Clock for the daily counter's UTC day and the App credentials (JWT claims, token expiry). Default: now. */
  now?: () => Date;
  /** Installation tokens; defaults to one provider per process built from `config.githubApp`. */
  tokens?: InstallationTokenProvider;
  /** Receives one fixed-text line per outcome. Defaults to `console`. */
  log?: Pick<Console, "info" | "warn" | "error">;
}

/** The store claim key of one pull request head: `ghapp:pr:<installationId>:<owner>/<repo>#<number>:<headSha>`. */
export function appReviewClaimKey(event: PullRequestWebhookEvent): string {
  return `ghapp:pr:${event.installationId}:${event.owner}/${event.repo}#${event.number}:${event.headSha}`;
}

/** The daily counter key of one installation: `ghapp:quota:<installationId>:<YYYY-MM-DD in UTC>`. */
export function appReviewQuotaKey(installationId: number, now: Date): string {
  return `ghapp:quota:${installationId}:${utcDay(now)}`;
}

const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Re-checks the fields the keys, the token request and the source use (the route passes `parseWebhookEvent`'s). */
function isValidEvent(event: PullRequestWebhookEvent): boolean {
  return (
    typeof event === "object" &&
    event !== null &&
    Number.isSafeInteger(event.installationId) &&
    event.installationId > 0 &&
    typeof event.owner === "string" &&
    GITHUB_OWNER_PATTERN.test(event.owner) &&
    typeof event.repo === "string" &&
    isValidGitHubRepoName(event.repo) &&
    Number.isSafeInteger(event.number) &&
    event.number >= 1 &&
    event.number <= MAX_PR_NUMBER &&
    typeof event.headSha === "string" &&
    SHA_PATTERN.test(event.headSha)
  );
}

/**
 * Process-wide App credentials state: one installation token provider (its cache spans webhook deliveries) and the
 * App's bot login (looked up once). Kept for the latest credentials, fetch and clock: production passes the same
 * values on every delivery, so there is one per process; a change (new key, a test's fixture fetch) starts afresh.
 */
interface AppCredentialsState {
  appId: string;
  privateKey: string;
  fetch: typeof fetch | undefined;
  now: (() => Date) | undefined;
  tokens: InstallationTokenProvider | null;
  botLogin: Promise<string> | null;
}

let appState: AppCredentialsState | null = null;

function credentialsState(appId: string, privateKey: string, deps: AppReviewDeps): AppCredentialsState {
  const current = appState;
  if (
    current !== null &&
    current.appId === appId &&
    current.privateKey === privateKey &&
    current.fetch === deps.fetch &&
    current.now === deps.now
  ) {
    return current;
  }
  appState = { appId, privateKey, fetch: deps.fetch, now: deps.now, tokens: null, botLogin: null };
  return appState;
}

function epochClock(now: (() => Date) | undefined): (() => number) | undefined {
  return now === undefined ? undefined : () => now().getTime();
}

function defaultTokens(state: AppCredentialsState): InstallationTokenProvider {
  state.tokens ??= createInstallationTokenProvider({
    appId: state.appId,
    privateKey: state.privateKey,
    fetch: state.fetch,
    now: epochClock(state.now),
  });
  return state.tokens;
}

/** Maps a failed `GET /app` onto `SourceError` with App wording (never GitHub's response text). */
function toAppLookupError(error: unknown): SourceError {
  const mapped = toSourceError(error, { authenticated: true });
  let message: string | null = null;
  if (mapped.kind === "auth" || mapped.kind === "not_found") message = APP_CREDENTIALS_REJECTED_MESSAGE;
  else if (mapped.kind === "rate_limit") message = APP_RATE_LIMIT_MESSAGE;
  if (message === null || message === mapped.message) return mapped;
  return new SourceError(mapped.kind, message, {
    status: mapped.status,
    cause: mapped.cause,
    retryable: mapped.retryable,
  });
}

/** `GET /app` with a fresh App JWT -> `<slug>[bot]`, the login GitHub shows on the App's reviews. */
async function requestBotLogin(state: AppCredentialsState): Promise<string> {
  const jwt = createAppJwt({ appId: state.appId, privateKey: state.privateKey, now: epochClock(state.now) });
  const client = createGitHubClient({ token: jwt, fetch: state.fetch });
  const timeout = AbortSignal.timeout(INSTALLATION_TOKEN_TIMEOUT_MS);
  let data: unknown;
  try {
    const response = await client.rest.apps.getAuthenticated({ request: { signal: timeout } });
    data = response.data;
  } catch (error) {
    if (timeout.aborted) throw new SourceError("unavailable", APP_TOKEN_TIMEOUT_MESSAGE);
    throw toAppLookupError(error);
  }
  const slug: unknown = typeof data === "object" && data !== null ? (data as { slug?: unknown }).slug : undefined;
  const login = typeof slug === "string" ? `${slug}[bot]` : "";
  // No `cause`: nothing from the response is kept.
  if (!BOT_LOGIN_PATTERN.test(login)) {
    throw new SourceError("unavailable", APP_SLUG_RESPONSE_INVALID_MESSAGE, { retryable: false });
  }
  return login;
}

/** The App's bot login, looked up once per credentials state; a failed lookup is forgotten so the next one retries. */
function appBotLogin(state: AppCredentialsState): Promise<string> {
  if (state.botLogin === null) {
    const pending = requestBotLogin(state);
    state.botLogin = pending;
    pending.catch(() => {
      if (state.botLogin === pending) state.botLogin = null;
    });
  }
  return state.botLogin;
}

/** Calls the logger without ever letting it throw (a broken logger must not turn into an `after()` rejection). */
function safeLog(deps: AppReviewDeps, level: "info" | "warn" | "error", line: string): void {
  try {
    (deps.log ?? console)[level](line);
  } catch {
    // Logging is best effort.
  }
}

/**
 * Runs the GitHub App review of one pull request event (see the module comment for the order) and reports what
 * happened. Never throws and never posts more than one review per pull request head commit.
 */
export async function handleAppReview(event: PullRequestWebhookEvent, deps: AppReviewDeps): Promise<AppReviewResult> {
  let where = "(invalid event)";
  let claimKey: string | null = null;
  // Every failure ends here: release the claim (a redelivery may retry), log the code only, post nothing.
  const failed = async (code: string): Promise<AppReviewResult> => {
    if (claimKey !== null) await releaseClaim(deps.store, claimKey);
    safeLog(deps, "error", `GitHub App review failed ${where}: ${code}`);
    return { status: "failed", code };
  };
  try {
    if (isValidEvent(event)) where = `(installation ${event.installationId}, ${pullRequestLabel(event)})`;

    const { config, store } = deps;
    if (!githubAppStatus(config).configured) {
      safeLog(deps, "warn", `GitHub App review skipped ${where}: not_configured`);
      return { status: "skipped", reason: "not_configured" };
    }
    if (!isValidEvent(event)) throw new InputError(APP_REVIEW_EVENT_INVALID_MESSAGE);
    // `githubAppStatus` guarantees both are non-empty strings.
    const appId = config.githubApp.appId as string;
    const privateKey = config.githubApp.privateKey as string;

    // 1. Claim this head commit, so redeliveries and duplicate events never start a second run.
    const key = appReviewClaimKey(event);
    const claims = await store.incr(key, { ttlSeconds: APP_REVIEW_CLAIM_TTL_SECONDS });
    if (claims > 1) {
      safeLog(deps, "info", `GitHub App review skipped ${where}: duplicate`);
      return { status: "skipped", reason: "duplicate" };
    }
    claimKey = key;

    // 2. Per-installation daily cap (attempts count, so a failing redelivery loop is bounded too).
    const now = deps.now?.() ?? new Date();
    const used = await store.incr(appReviewQuotaKey(event.installationId, now), {
      ttlSeconds: APP_REVIEW_QUOTA_TTL_SECONDS,
    });
    if (used > config.githubApp.dailyLimit) {
      await releaseClaim(store, claimKey);
      claimKey = null;
      safeLog(deps, "warn", `GitHub App review skipped ${where}: daily_limit`);
      return { status: "skipped", reason: "daily_limit" };
    }

    // 3. Provider, installation token (repository name without the owner) and the App's bot login.
    const provider = deps.provider ?? createProvider({ config });
    const state = credentialsState(appId, privateKey, deps);
    const tokens = deps.tokens ?? defaultTokens(state);
    const token = await tokens.getToken(event.installationId, { repository: event.repo });
    const botLogin = await appBotLogin(state);

    // 4. Review the pull request through the engine (configured mode, never a sandbox).
    const source = cachedSource(
      createSourceForTarget(pullRequestTarget(event), {
        config: { github: { token } },
        fetch: deps.fetch,
        maxFileBytes: DEFAULT_AGENT_LIMITS.maxFileBytes,
      }),
      { maxFileReads: DEFAULT_AGENT_LIMITS.maxFileReads },
    );
    const label = pullRequestLabel(event);
    const mode = config.githubApp.reviewMode;
    const events: RunEvent[] = [];
    await reviewSource(source, { provider, mode, sandbox: null, label, emit: (item) => events.push(item) });
    const report = buildRunReport(events, {
      label,
      runBy: { provider: provider.id, model: provider.model, simulated: provider.simulated, mode },
    });
    // `reviewSource` throws after a failed run's `error` event; this only guards that contract.
    if (report.status !== "done") return await failed(report.error?.code ?? "internal_error");

    // 5. Build on the head commit the source read, redact, post.
    const built = buildPullRequestReview(report, {
      changedFiles: await source.changedFiles(),
      commitId: (await source.info()).ref,
    });
    const payload = redactSecrets(built.payload, [token, ...secretValues(config)]);
    const posted = await postPullRequestReview({
      client: createGitHubClient({ token, fetch: deps.fetch }),
      owner: event.owner,
      repo: event.repo,
      number: event.number,
      payload,
      botLogin,
    });
    if (posted.status === "duplicate") {
      safeLog(deps, "info", `GitHub App review skipped ${where}: duplicate`);
      return { status: "skipped", reason: "duplicate" };
    }
    safeLog(deps, "info", `GitHub App review posted ${where}.`);
    return {
      status: "posted",
      reviewId: posted.reviewId,
      inlineCount: posted.inlineCount,
      bodyCount: posted.folded ? built.bodyCount + built.inlineCount : built.bodyCount,
      folded: posted.folded,
      simulated: report.simulated,
    };
  } catch (error) {
    return await failed(toErrorInfo(error).code);
  }
}

/** Deletes the claim so a redelivery can retry; a store failure here is ignored (the claim then expires). */
async function releaseClaim(store: KeyValueStore, key: string): Promise<void> {
  try {
    await store.del(key);
  } catch {
    // Best effort: the 7-day TTL ends the claim anyway.
  }
}
