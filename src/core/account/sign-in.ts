/**
 * One sign-in, from the button to the session. Between the two requests everything about it is in one sealed cookie of the
 * same browser, so strangers cannot fill the store by starting sign-ins, and nobody can be signed in with a code that
 * another browser asked for.
 */
import { createHash } from "node:crypto";

import { z } from "zod";

import type { AccountsCredentials } from "../config";
import { type AccountKeys, openSealed, randomId, sameText, seal } from "./crypto";
import { authorizeUrl, exchangeCode, fetchGitHubAccount, revokeToken } from "./oauth";
import { createSession, type LiveSession, readTokens, replaceSession } from "./sessions";
import { holdGitHubAccess, type UserTokenDeps } from "./user-token";

/** How long somebody can take on GitHub's page. A code lives as long. */
export const SIGN_IN_FLOW_SECONDS = 10 * 60;
/** Clocks of two server instances may differ by this. */
const CLOCK_SKEW_MS = 60_000;
const FLOW_CONTEXT = "oauth";

const secret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const SignInFlowSchema = z.object({
  state: secret,
  verifier: secret,
  /** The path to open afterwards. Check it again before it is used. */
  returnTo: z.string().max(2_000),
  /** When it began, in epoch milliseconds. */
  at: z.number().int(),
});
export type SignInFlow = z.infer<typeof SignInFlowSchema>;

/** Why nobody was signed in. The same words as in the address of the sign-in page. */
export type SignInFailure = "denied" | "expired" | "failed";

/** `location` is for the browser, `sealedFlow` for its cookie. */
export function beginSignIn(options: {
  clientId: string;
  keys: AccountKeys;
  redirectUri: string;
  returnTo: string;
  now: Date;
}): { location: string; sealedFlow: string } {
  const { clientId, keys, redirectUri, returnTo, now } = options;
  const flow: SignInFlow = { state: randomId(32), verifier: randomId(32), returnTo, at: now.getTime() };
  const challenge = createHash("sha256").update(flow.verifier).digest("base64url");
  return {
    location: authorizeUrl({ clientId, redirectUri, state: flow.state, challenge }),
    sealedFlow: seal(keys.flowSeal, JSON.stringify(flow), FLOW_CONTEXT),
  };
}

/** The sign-in this browser began, or null: no cookie, not one of ours, or too old. */
export function openSignInFlow(keys: AccountKeys, sealedFlow: string | null, now: Date): SignInFlow | null {
  const text = openSealed(keys.flowSeal, sealedFlow, FLOW_CONTEXT);
  if (text === null) return null;
  const flow = SignInFlowSchema.safeParse(JSON.parse(text));
  if (!flow.success) return null;
  const age = now.getTime() - flow.data.at;
  return age >= -CLOCK_SKEW_MS && age < SIGN_IN_FLOW_SECONDS * 1000 ? flow.data : null;
}

export interface FinishSignInOptions {
  credentials: AccountsCredentials;
  /** From `openSignInFlow`. */
  flow: SignInFlow | null;
  /** What GitHub added to the callback address: `code` and `state`, or `error`. */
  params: URLSearchParams;
  /** The same as at the beginning. */
  redirectUri: string;
  /** The valid session this browser had until now. It ends, so a new sign-in always means a new session id. */
  previous: LiveSession | null;
}

const CODE_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

/** Nothing is asked of GitHub, and nothing is written, before the state has proven that this browser began the sign-in. */
export async function finishSignIn(
  deps: UserTokenDeps,
  { credentials, flow, params, redirectUri, previous }: FinishSignInOptions,
): Promise<{ ok: true; cookieValue: string; session: LiveSession } | { ok: false; reason: SignInFailure }> {
  if (flow === null) return { ok: false, reason: "expired" };
  if (!sameText(params.get("state") ?? "", flow.state)) return { ok: false, reason: "failed" };
  const error = params.get("error");
  if (error !== null) return { ok: false, reason: error === "access_denied" ? "denied" : "failed" };
  const code = params.get("code") ?? "";
  if (!CODE_PATTERN.test(code)) return { ok: false, reason: "failed" };

  const exchanged = await exchangeCode(credentials, { code, verifier: flow.verifier, redirectUri }, deps.now);
  if (!exchanged.ok) {
    if (exchanged.code === "misconfigured") {
      console.error("GitHub refused GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET or the callback URL, so nobody can sign in.");
    }
    return { ok: false, reason: "failed" };
  }

  const tokens = exchanged.value;
  let created: Awaited<ReturnType<typeof createSession>> = null;
  try {
    const account = await fetchGitHubAccount(tokens.accessToken);
    if (!account.ok) return { ok: false, reason: "failed" };
    created = await createSession(deps.store, deps.keys, { ...account.value, tokens, now: deps.now });
    // Everything of this account was signed out or deleted in the same moment.
    if (created === null) return { ok: false, reason: "expired" };
  } finally {
    // A token that no session holds would live on at GitHub, out of everybody's reach.
    if (created === null) await revokeToken(credentials, tokens.accessToken);
  }
  if (previous !== null) await endReplacedSession(deps, previous, created.session, tokens.accessToken);
  return { ok: true, ...created };
}

/** The new session is there already, so a failure only leaves an old one behind that no browser has a cookie for. */
async function endReplacedSession(
  deps: UserTokenDeps,
  previous: LiveSession,
  successor: LiveSession,
  newToken: string,
): Promise<void> {
  try {
    const access = await holdGitHubAccess(deps, previous);
    const oldToken = (await readTokens(deps.store, deps.keys, previous))?.accessToken;
    await replaceSession(deps.store, previous, successor);
    // GitHub does not promise that a second sign-in brings another token, and the new session needs this one.
    if (oldToken !== newToken) await access.revokeToken();
  } catch (error) {
    console.error("The session before a new sign-in was not removed:", error instanceof Error ? error.name : "unknown");
  }
}
