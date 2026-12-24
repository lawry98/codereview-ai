/**
 * GitHub App authentication: the RS256 App JWT and short-lived, repository-scoped installation tokens.
 *
 * Node only (`node:crypto`); hand-rolled instead of `@octokit/auth-app` (P5-plan-04). The App JWT follows GitHub's
 * rules: `iat` backdated 60 s against clock drift, `exp` 9 minutes ahead (10 minutes after `iat`, GitHub's maximum),
 * `iss` = the App ID. An installation token is requested only for the one installation and repository named by the
 * caller, with only the three permissions the App manifest asks for, and is kept in memory (never written to disk or
 * a store) until 5 minutes before it expires.
 *
 * Secrets never leave this module through text: the private key, the JWT and the installation token never appear in
 * an error message, a cause chain built here or a log (nothing here logs; Octokit's loggers are silenced and its
 * `RequestError` redacts the `authorization` header). Failures are `SourceError`s with fixed messages.
 */
import { createPrivateKey, sign, type KeyObject } from "node:crypto";

import { z } from "zod";

import { base64UrlEncode } from "../base64url";
import { InputError, SourceError } from "../errors";
import { isValidGitHubRepoName } from "../source/types";
import { createGitHubClient, toSourceError } from "./client";

/** Seconds `iat` is backdated by (GitHub recommends 60 s to absorb clock drift). */
export const APP_JWT_BACKDATE_SECONDS = 60;

/** Seconds from now until the JWT's `exp` (GitHub rejects `exp` more than 10 minutes ahead; 600 s after `iat`). */
export const APP_JWT_LIFETIME_SECONDS = 540;

/** The only permissions an installation token is requested with (the App manifest's three; least privilege). */
export const INSTALLATION_TOKEN_PERMISSIONS = Object.freeze({
  contents: "read",
  pull_requests: "write",
  metadata: "read",
} as const);

/** A cached installation token is used until this long before its `expires_at`, then requested again. */
export const INSTALLATION_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** A token request that has not answered after this long fails as `unavailable` (no caller waits forever). */
export const INSTALLATION_TOKEN_TIMEOUT_MS = 30_000;

export const APP_PRIVATE_KEY_INVALID_MESSAGE = "The GitHub App private key is not valid.";
export const APP_ID_INVALID_MESSAGE = "The GitHub App ID is not valid.";
export const APP_CREDENTIALS_REJECTED_MESSAGE = "The GitHub App credentials were rejected.";
export const APP_NOT_INSTALLED_MESSAGE = "The GitHub App is not installed for this repository.";
export const APP_RATE_LIMIT_MESSAGE =
  "The GitHub API rate limit for the GitHub App was reached. Please try again later.";
export const APP_TOKEN_RESPONSE_INVALID_MESSAGE = "GitHub returned an unexpected installation token response.";
export const APP_TOKEN_TIMEOUT_MESSAGE = "Could not reach GitHub. Please try again shortly.";
export const APP_TOKEN_REQUEST_INVALID_MESSAGE = "The installation id or repository name is not valid.";

/**
 * Normalises a private key read from an environment variable: literal `\n` sequences (how one-line env values carry
 * a PEM) become newlines, and surrounding whitespace is trimmed.
 */
export function normalisePrivateKey(raw: string): string {
  return raw.replaceAll("\\n", "\n").trim();
}

function invalidKey(): SourceError {
  // No `cause`: Node's key-parsing errors are not needed and must not carry key material anywhere.
  return new SourceError("auth", APP_PRIVATE_KEY_INVALID_MESSAGE, { retryable: false });
}

/**
 * Parses a PKCS#1 (`BEGIN RSA PRIVATE KEY`) or PKCS#8 (`BEGIN PRIVATE KEY`) PEM RSA private key, escaped or not.
 * Anything else (garbage, a public key, a non-RSA key, an encrypted key) throws the fixed `auth` error.
 */
function parsePrivateKey(raw: string): KeyObject {
  if (typeof raw !== "string") throw invalidKey();
  let key: KeyObject;
  try {
    key = createPrivateKey({ key: normalisePrivateKey(raw), format: "pem" });
  } catch {
    throw invalidKey();
  }
  if (key.type !== "private" || key.asymmetricKeyType !== "rsa") throw invalidKey();
  return key;
}

function checkAppId(appId: string | number): string | number {
  if (typeof appId === "number" && Number.isSafeInteger(appId) && appId > 0) return appId;
  if (typeof appId === "string" && appId.trim() !== "") return appId.trim();
  throw new SourceError("auth", APP_ID_INVALID_MESSAGE, { retryable: false });
}

const textEncoder = new TextEncoder();

function encodeJsonSegment(value: unknown): string {
  return base64UrlEncode(textEncoder.encode(JSON.stringify(value)));
}

function signAppJwt(key: KeyObject, appId: string | number, nowMs: number): string {
  const nowSeconds = Math.floor(nowMs / 1000);
  const header = encodeJsonSegment({ alg: "RS256", typ: "JWT" });
  const claims = encodeJsonSegment({
    iat: nowSeconds - APP_JWT_BACKDATE_SECONDS,
    exp: nowSeconds + APP_JWT_LIFETIME_SECONDS,
    iss: appId,
  });
  const signingInput = `${header}.${claims}`;
  let signature: Uint8Array;
  try {
    // RSA keys sign with PKCS#1 v1.5 padding by default: RSASSA-PKCS1-v1_5 + SHA-256 = RS256.
    signature = sign("sha256", textEncoder.encode(signingInput), key);
  } catch {
    throw invalidKey();
  }
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

export interface AppJwtOptions {
  /** The GitHub App's ID (`GITHUB_APP_ID`); becomes the `iss` claim as given. */
  appId: string | number;
  /** PEM RSA private key, PKCS#1 or PKCS#8; literal `\n` sequences are accepted (see `normalisePrivateKey`). */
  privateKey: string;
  /** Clock in epoch milliseconds (default `Date.now`). */
  now?: () => number;
}

/**
 * Creates the App JWT GitHub expects for `/app/...` endpoints: header `{ alg: "RS256", typ: "JWT" }`, claims
 * `{ iat: now - 60, exp: now + 540, iss: appId }` (seconds), base64url segments, RS256 signature. An unusable key
 * throws `SourceError("auth", "The GitHub App private key is not valid.")` with no key material in it.
 */
export function createAppJwt(options: AppJwtOptions): string {
  const appId = checkAppId(options.appId);
  const key = parsePrivateKey(options.privateKey);
  return signAppJwt(key, appId, (options.now ?? Date.now)());
}

export interface InstallationTokenRequestOptions {
  /** Repository name without the owner (e.g. `codereview-ai`): the only repository the token can access. */
  repository: string;
  /**
   * Abandons this caller's wait (rejecting with the signal's reason, unchanged). The request itself is shared with
   * concurrent callers, so it keeps running and its token is still cached; it is bounded by its own timeout.
   */
  signal?: AbortSignal;
}

export interface InstallationTokenProvider {
  /**
   * Returns an installation token for `installationId` scoped to `repository` with `INSTALLATION_TOKEN_PERMISSIONS`,
   * from the in-memory cache while it is more than 5 minutes from expiry. Concurrent calls for the same installation
   * and repository share one request.
   */
  getToken(installationId: number, options: InstallationTokenRequestOptions): Promise<string>;
}

export interface InstallationTokenProviderOptions {
  appId: string | number;
  /** PEM RSA private key (PKCS#1 or PKCS#8, escaped or not). Parsed on first use, so construction never throws. */
  privateKey: string;
  /** Fetch implementation for the GitHub client (tests pass a fixture fetch); defaults to `globalThis.fetch`. */
  fetch?: typeof fetch;
  /** Clock in epoch milliseconds (default `Date.now`); drives the JWT claims and the cache expiry. */
  now?: () => number;
}

const InstallationTokenResponseSchema = z.object({
  // Printable ASCII without spaces: it is sent back as an `authorization` header value.
  token: z.string().regex(/^[\x21-\x7e]+$/),
  expires_at: z.iso.datetime({ offset: true }),
});

interface CachedToken {
  token: string;
  /** Epoch ms after which the token is requested again (`expires_at` minus the refresh margin). */
  refreshAt: number;
}

/** Maps a failed token request onto `SourceError` with App-specific fixed messages (never GitHub's response text). */
function toAppAuthError(error: unknown): SourceError {
  const mapped = toSourceError(error, { authenticated: true });
  let message: string | null = null;
  if (mapped.kind === "auth") message = APP_CREDENTIALS_REJECTED_MESSAGE;
  else if (mapped.kind === "not_found") message = APP_NOT_INSTALLED_MESSAGE;
  else if (mapped.kind === "rate_limit") message = APP_RATE_LIMIT_MESSAGE;
  if (message === null || message === mapped.message) return mapped;
  return new SourceError(mapped.kind, message, {
    status: mapped.status,
    cause: mapped.cause,
    retryable: mapped.retryable,
  });
}

/** Waits for `promise`, or rejects with `signal.reason` (unchanged) as soon as `signal` aborts. */
function waitFor<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Creates the provider of repository-scoped installation tokens. Each request signs a fresh App JWT and calls
 * `POST /app/installations/{installation_id}/access_tokens` through `createGitHubClient({ token: jwt, fetch })`
 * (Octokit sends `authorization: bearer <jwt>`) with `{ repositories: [repository], permissions }`; the response
 * is validated (`token`, ISO `expires_at`). Errors: 401 -> `auth` "The GitHub App credentials were rejected.",
 * 404/422 -> `not_found` "The GitHub App is not installed for this repository.", a timeout -> `unavailable`, an
 * invalid response -> `unavailable` (not retryable), anything else through `toSourceError` with App wording.
 * Failures are not cached. Tokens live only in this provider's memory.
 */
export function createInstallationTokenProvider(options: InstallationTokenProviderOptions): InstallationTokenProvider {
  const now = options.now ?? Date.now;
  const cache = new Map<string, CachedToken>();
  const inflight = new Map<string, Promise<CachedToken>>();
  let key: KeyObject | null = null;

  function appKey(): KeyObject {
    key ??= parsePrivateKey(options.privateKey);
    return key;
  }

  async function requestToken(installationId: number, repository: string): Promise<CachedToken> {
    const jwt = signAppJwt(appKey(), checkAppId(options.appId), now());
    const client = createGitHubClient({ token: jwt, fetch: options.fetch });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), INSTALLATION_TOKEN_TIMEOUT_MS);
    let data: unknown;
    try {
      const response = await client.rest.apps.createInstallationAccessToken({
        installation_id: installationId,
        repositories: [repository],
        permissions: { ...INSTALLATION_TOKEN_PERMISSIONS },
        request: { signal: controller.signal },
      });
      data = response.data;
    } catch (error) {
      if (controller.signal.aborted) throw new SourceError("unavailable", APP_TOKEN_TIMEOUT_MESSAGE);
      throw toAppAuthError(error);
    } finally {
      clearTimeout(timer);
    }

    const parsed = InstallationTokenResponseSchema.safeParse(data);
    // No `cause`: the validation error could quote the response, which may hold a token.
    if (!parsed.success) throw new SourceError("unavailable", APP_TOKEN_RESPONSE_INVALID_MESSAGE, { retryable: false });
    return {
      token: parsed.data.token,
      refreshAt: Date.parse(parsed.data.expires_at) - INSTALLATION_TOKEN_REFRESH_MARGIN_MS,
    };
  }

  function remember(cacheKey: string, entry: CachedToken): void {
    const at = now();
    for (const [otherKey, other] of cache) if (other.refreshAt <= at) cache.delete(otherKey);
    if (entry.refreshAt > at) cache.set(cacheKey, entry);
  }

  return {
    async getToken(installationId, { repository, signal }) {
      if (
        !Number.isSafeInteger(installationId) ||
        installationId <= 0 ||
        typeof repository !== "string" ||
        !isValidGitHubRepoName(repository)
      ) {
        throw new InputError(APP_TOKEN_REQUEST_INVALID_MESSAGE);
      }
      signal?.throwIfAborted();

      // Repository names are case-insensitive on GitHub.
      const cacheKey = `${installationId}:${repository.toLowerCase()}`;
      const cached = cache.get(cacheKey);
      if (cached !== undefined && now() < cached.refreshAt) return cached.token;

      let pending = inflight.get(cacheKey);
      if (pending === undefined) {
        pending = requestToken(installationId, repository)
          .then((entry) => {
            remember(cacheKey, entry);
            return entry;
          })
          .finally(() => inflight.delete(cacheKey));
        inflight.set(cacheKey, pending);
      }
      const entry = await waitFor(pending, signal);
      return entry.token;
    },
  };
}
