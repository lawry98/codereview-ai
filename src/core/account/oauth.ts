/**
 * The requests to GitHub that sign people in with the GitHub App and end their access again.
 *
 * Every function takes and returns secrets. None of them throws, and a failure is one of a few fixed words: nothing that
 * GitHub answered, and nothing that was sent, reaches a log or an error text. Answers are checked before they are used.
 */
import { z } from "zod";

import type { AccountsCredentials } from "../config";
import { createGitHubClient, GITHUB_API_BASE_URL, GITHUB_USER_AGENT } from "../github/client";
import { AccountIdSchema, LoginSchema, parseRecord, type UserTokens } from "./types";

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";

/** Shorter than the lock around a refresh (`ACCOUNT_TTL_SECONDS.refreshLock`), with room for ending a token. */
const TOKEN_TIMEOUT_MS = 10_000;
const REVOKE_TIMEOUT_MS = 5_000;

/** For requests with a person's token: no copy of the answer may be kept for somebody else. */
export const uncachedFetch: typeof fetch = (input, init) => globalThis.fetch(input, { ...init, cache: "no-store" });

/**
 * - `rejected`: the code or refresh token is used up, too old or not ours. Only a new sign-in helps.
 * - `misconfigured`: GitHub does not know this client id and secret, or the callback address. Only the owner of the server
 *   can change that.
 * - `unavailable`: no answer, or none that can be used. Trying again may help.
 */
export type OAuthFailure = "rejected" | "misconfigured" | "unavailable";
export type OAuthResult<T> = { ok: true; value: T } | { ok: false; code: OAuthFailure };

export interface GitHubAccount {
  /** The numeric user id as text. */
  accountId: string;
  login: string;
}

/** Where the browser is sent. GitHub Apps have fixed permissions, so no scope is asked for. */
export function authorizeUrl(options: {
  clientId: string;
  redirectUri: string;
  state: string;
  /** SHA-256 of the PKCE verifier, as base64url. */
  challenge: string;
}): string {
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    state: options.state,
    code_challenge: options.challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

/** Trades the code of a finished authorisation for tokens. A code works once, and only with its verifier. */
export function exchangeCode(
  credentials: AccountsCredentials,
  grant: { code: string; verifier: string; redirectUri: string },
  now: Date,
): Promise<OAuthResult<UserTokens>> {
  return requestTokens(
    credentials,
    { code: grant.code, code_verifier: grant.verifier, redirect_uri: grant.redirectUri },
    now,
  );
}

/** Trades a refresh token for a new pair. The old pair is worthless afterwards. */
export function refreshTokens(
  credentials: AccountsCredentials,
  refreshToken: string,
  now: Date,
): Promise<OAuthResult<UserTokens>> {
  return requestTokens(credentials, { grant_type: "refresh_token", refresh_token: refreshToken }, now);
}

/** Goes into a header, so nothing but visible ASCII. */
const token = z.string().regex(/^[\x21-\x7e]{1,2000}$/);
const seconds = z.number().int().positive().max(10 * 366 * 86_400);

const TokenAnswerSchema = z.object({
  access_token: token,
  expires_in: seconds.nullish(),
  refresh_token: token.nullish(),
  refresh_token_expires_in: seconds.nullish(),
});
/** GitHub answers a refused request with 200 as well. */
const TokenErrorSchema = z.object({ error: z.string() });

const REJECTED = ["bad_verification_code", "bad_refresh_token"];
const MISCONFIGURED = ["incorrect_client_credentials", "redirect_uri_mismatch", "application_suspended"];

async function requestTokens(
  { clientId, clientSecret }: AccountsCredentials,
  grant: Record<string, string>,
  now: Date,
): Promise<OAuthResult<UserTokens>> {
  let answer: unknown;
  let status: number;
  try {
    const response = await uncachedFetch(TOKEN_URL, {
      method: "POST",
      headers: { Accept: "application/json", "User-Agent": GITHUB_USER_AGENT },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...grant }),
      // The secrets in the body are for this address only.
      redirect: "error",
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    status = response.status;
    answer = await response.json();
  } catch {
    return failed("unavailable");
  }

  const refused = parseRecord(TokenErrorSchema, answer);
  if (refused !== null) {
    if (REJECTED.includes(refused.error)) return failed("rejected");
    return failed(MISCONFIGURED.includes(refused.error) ? "misconfigured" : "unavailable");
  }
  const tokens = parseRecord(TokenAnswerSchema, answer);
  if (status !== 200 || tokens === null) return failed("unavailable");
  const after = (lifetime: number | null | undefined): string | null =>
    typeof lifetime === "number" ? new Date(now.getTime() + lifetime * 1000).toISOString() : null;
  return {
    ok: true,
    value: {
      accessToken: tokens.access_token,
      accessExpiresAt: after(tokens.expires_in),
      refreshToken: tokens.refresh_token ?? null,
      refreshExpiresAt: after(tokens.refresh_token_expires_in),
    },
  };
}

const failed = (code: OAuthFailure): { ok: false; code: OAuthFailure } => ({ ok: false, code });

const UserAnswerSchema = z.object({ id: z.number().int().positive(), login: LoginSchema });

/** Whose token this is. */
export async function fetchGitHubAccount(accessToken: string): Promise<OAuthResult<GitHubAccount>> {
  try {
    const client = createGitHubClient({ token: accessToken, fetch: uncachedFetch });
    const { data } = await client.rest.users.getAuthenticated({
      request: { signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS) },
    });
    const user = parseRecord(UserAnswerSchema, data);
    const accountId = parseRecord(AccountIdSchema, String(user?.id));
    return user === null || accountId === null
      ? failed("unavailable")
      : { ok: true, value: { accountId, login: user.login } };
  } catch {
    return failed("unavailable");
  }
}

/** Ends one access token at GitHub. True when GitHub confirmed it. */
export function revokeToken(credentials: AccountsCredentials, accessToken: string): Promise<boolean> {
  return revoke(credentials, "token", accessToken);
}

/** Ends the person's whole authorisation of this App, with every token of every browser. Needs a token that works. */
export function revokeGrant(credentials: AccountsCredentials, accessToken: string): Promise<boolean> {
  return revoke(credentials, "grant", accessToken);
}

async function revoke(
  { clientId, clientSecret }: AccountsCredentials,
  what: "token" | "grant",
  accessToken: string,
): Promise<boolean> {
  try {
    const response = await uncachedFetch(`${GITHUB_API_BASE_URL}/applications/${encodeURIComponent(clientId)}/${what}`, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/json",
        "User-Agent": GITHUB_USER_AGENT,
      },
      body: JSON.stringify({ access_token: accessToken }),
      redirect: "error",
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.status === 204;
  } catch {
    return false;
  }
}
