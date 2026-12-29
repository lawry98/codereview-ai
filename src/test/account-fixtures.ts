/**
 * Accounts for tests: a configured server, a store and a GitHub that signs people in, all inside the test process. The
 * routes and the SDK of the store run as they are; only `fetch` is replaced. Every secret is made up at run time.
 *
 *     const app = installAccounts();
 *     const cookie = await app.signIn({ id: 583231, login: 'octocat' });
 *     const response = await PATCH(app.request('/api/account/settings', { method: 'PATCH', json: {...}, cookie }));
 *     afterEach(() => app.restore());
 *
 * Test-only: nothing outside `*.test.ts(x)` files may import this module.
 */
import { createHash, randomBytes } from 'node:crypto';

import { vi } from 'vitest';

import { resetAccountsWarningForTests } from '@/core/config';
import { createFakeUpstash, type FakeUpstash } from '@/core/store/fake-upstash';
import { resetStoreForTests } from '@/core/store';
import { completeSignIn, startSignIn } from '@/lib/account-guard';
import { SIGN_IN_CALLBACK_PATH, SIGN_IN_ENDPOINT } from '@/lib/account-protocol';

const random = (prefix: string, bytes = 24) => prefix + randomBytes(bytes).toString('hex');

export interface FakeUser {
  id: number;
  login: string;
}

export interface IssuedToken {
  user: FakeUser;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Ended at GitHub: by us, or because a refresh replaced it. */
  revoked: boolean;
}

export interface FakeGitHub {
  fetch: (request: Request) => Promise<Response>;
  /** What the person does on GitHub's page: agrees, and is sent to the address this returns. */
  approve: (location: string, user?: FakeUser) => string;
  /** Tokens as after a sign-in, without one. */
  issueToken: (user?: FakeUser) => IssuedToken;
  /** `POST /login/oauth/access_token` and so on, in order. */
  requests: string[];
  tokens: IssuedToken[];
  /** The tokens that still work. */
  liveTokens: () => IssuedToken[];
  /**
   * Answers before the rules below do; undefined leaves the request to them. For other endpoints, for refusals, and to
   * hold an answer back until something else has happened.
   */
  intercept: ((request: Request) => Promise<Response | undefined> | Response | undefined) | null;
  /** Tokens end after eight hours, like those of a GitHub App. False: never, and there is nothing to refresh. */
  tokensExpire: boolean;
}

export const OCTOCAT: FakeUser = { id: 583231, login: 'octocat' };
const EIGHT_HOURS = 8 * 60 * 60;
const SIX_MONTHS = 184 * 24 * 60 * 60;

export function createFakeGitHub(app: { clientId: string; clientSecret: string }): FakeGitHub {
  const codes = new Map<string, { user: FakeUser; challenge: string; redirectUri: string }>();
  const tokens: IssuedToken[] = [];

  function issueToken(user: FakeUser): IssuedToken {
    const token: IssuedToken = {
      user,
      accessToken: random('ghu_'),
      refreshToken: random('ghr_'),
      expiresAt: github.tokensExpire ? Date.now() + EIGHT_HOURS * 1000 : Infinity,
      revoked: false,
    };
    tokens.push(token);
    return token;
  }

  function answerWithToken(user: FakeUser): Response {
    const token = issueToken(user);
    return Response.json({
      access_token: token.accessToken,
      token_type: 'bearer',
      scope: '',
      ...(github.tokensExpire && {
        expires_in: EIGHT_HOURS,
        refresh_token: token.refreshToken,
        refresh_token_expires_in: SIX_MONTHS,
      }),
    });
  }

  function answerTokenRequest(form: URLSearchParams): Response {
    if (form.get('client_id') !== app.clientId || form.get('client_secret') !== app.clientSecret) {
      return Response.json({ error: 'incorrect_client_credentials' });
    }
    if (form.get('grant_type') === 'refresh_token') {
      const old = tokens.find((token) => token.refreshToken === form.get('refresh_token'));
      if (old === undefined || old.revoked) return Response.json({ error: 'bad_refresh_token' });
      old.revoked = true;
      return answerWithToken(old.user);
    }
    const code = codes.get(form.get('code') ?? '');
    codes.delete(form.get('code') ?? '');
    const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    if (code === undefined || code.challenge !== challenge) return Response.json({ error: 'bad_verification_code' });
    if (code.redirectUri !== form.get('redirect_uri')) return Response.json({ error: 'redirect_uri_mismatch' });
    return answerWithToken(code.user);
  }

  async function answerRevocation(request: Request, what: string): Promise<Response> {
    const basic = `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}`;
    if (request.headers.get('authorization') !== basic) return new Response(null, { status: 401 });
    const { access_token: accessToken } = (await request.json()) as { access_token: string };
    const token = github.liveTokens().find((live) => live.accessToken === accessToken);
    if (token === undefined) return Response.json({ message: 'Not Found' }, { status: 404 });
    for (const other of tokens) {
      if (other === token || (what === 'grant' && other.user.id === token.user.id)) other.revoked = true;
    }
    return new Response(null, { status: 204 });
  }

  const github: FakeGitHub = {
    issueToken: (user = OCTOCAT) => issueToken(user),
    requests: [],
    tokens,
    liveTokens: () => tokens.filter((token) => !token.revoked && token.expiresAt > Date.now()),
    intercept: null,
    tokensExpire: true,
    approve(location, user = OCTOCAT) {
      const { origin, pathname, searchParams } = new URL(location);
      if (origin + pathname !== 'https://github.com/login/oauth/authorize') throw new Error('Not the page of GitHub.');
      const get = (name: string) => searchParams.get(name) ?? '';
      if (get('client_id') !== app.clientId || get('code_challenge_method') !== 'S256') throw new Error('Not this App.');
      const code = random('', 10);
      codes.set(code, { user, challenge: get('code_challenge'), redirectUri: get('redirect_uri') });
      return `${get('redirect_uri')}?${new URLSearchParams({ code, state: get('state') })}`;
    },
    async fetch(request) {
      const url = new URL(request.url);
      github.requests.push(`${request.method} ${url.pathname}`);
      const intercepted = await github.intercept?.(request.clone());
      if (intercepted !== undefined) return intercepted;
      if (url.href === 'https://github.com/login/oauth/access_token') {
        return answerTokenRequest(new URLSearchParams(await request.text()));
      }
      const revoked = /^\/applications\/([^/]+)\/(token|grant)$/.exec(url.pathname);
      if (request.method === 'DELETE' && revoked?.[1] === app.clientId) return answerRevocation(request, revoked[2]);
      const accessToken = request.headers.get('authorization')?.replace(/^(?:token|bearer) /i, '');
      const token = github.liveTokens().find((live) => live.accessToken === accessToken);
      if (token === undefined) return Response.json({ message: 'Bad credentials' }, { status: 401 });
      if (url.pathname === '/user') return Response.json({ ...token.user, email: 'private@example.com' });
      return Response.json({ message: 'Not Found' }, { status: 404 });
    },
  };
  return github;
}

export interface RequestOptions {
  method?: string;
  /** Sent as JSON. */
  json?: unknown;
  /** From `signIn`. */
  cookie?: string;
  /** Default: our own for everything but GET. Null: no such header. */
  origin?: string | null;
  headers?: Record<string, string>;
}

export interface TestAccounts {
  origin: string;
  github: FakeGitHub;
  upstash: FakeUpstash;
  /** The values that must never turn up anywhere. */
  secrets: { clientSecret: string; sessionSecret: string };
  request: (path: string, options?: RequestOptions) => Request;
  /** A whole sign-in through the real handlers. Returns the `Cookie` header of that browser. */
  signIn: (user?: FakeUser, cookie?: string) => Promise<string>;
  restore: () => void;
}

/** `Cookie` for the next request: what an answer set, over what the browser had. */
export function nextCookies(response: Response, before = ''): string {
  const jar = new Map(before.split('; ').filter(Boolean).map((pair) => [pair.slice(0, pair.indexOf('=')), pair]));
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(';', 1)[0];
    const name = pair.slice(0, pair.indexOf('='));
    if (/;\s*Max-Age=0\b/i.test(line)) jar.delete(name);
    else jar.set(name, pair);
  }
  return [...jar.values()].join('; ');
}

export function installAccounts({
  origin = 'https://reviews.example.com',
  env = {},
}: { origin?: string; env?: Record<string, string | undefined> } = {}): TestAccounts {
  const clientId = 'Iv23.testclient';
  const secrets = { clientSecret: random('', 20), sessionSecret: random('', 32) };
  const upstash = createFakeUpstash();
  const github = createFakeGitHub({ clientId, clientSecret: secrets.clientSecret });

  const settings: Record<string, string | undefined> = {
    NODE_ENV: 'production',
    AI_PROVIDER: 'mock',
    GITHUB_APP_CLIENT_ID: clientId,
    GITHUB_APP_CLIENT_SECRET: secrets.clientSecret,
    SESSION_SECRET: secrets.sessionSecret,
    PUBLIC_BASE_URL: origin,
    UPSTASH_REDIS_REST_URL: upstash.url,
    UPSTASH_REDIS_REST_TOKEN: upstash.token,
    ...env,
  };
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  resetStoreForTests();
  resetAccountsWarningForTests();
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const request = new Request(...args);
    return new URL(request.url).origin === upstash.url ? upstash.fetch(request) : github.fetch(request);
  });

  const request = (path: string, options: RequestOptions = {}): Request => {
    const { method = 'GET', json, cookie, origin: from = method === 'GET' ? null : origin } = options;
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.7', ...options.headers });
    if (cookie) headers.set('cookie', cookie);
    if (from !== null) headers.set('origin', from);
    if (json !== undefined) headers.set('content-type', 'application/json');
    return new Request(origin + path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  };

  return {
    origin,
    github,
    upstash,
    secrets,
    request,
    async signIn(user = OCTOCAT, cookie = '') {
      const form = new Request(origin + SIGN_IN_ENDPOINT, {
        method: 'POST',
        headers: { origin, cookie },
        body: new URLSearchParams({ returnTo: '/' }),
      });
      const started = await startSignIn(form);
      const atGitHub = nextCookies(started, cookie);
      const callback = new URL(github.approve(started.headers.get('location') ?? '', user));
      if (callback.pathname !== SIGN_IN_CALLBACK_PATH) throw new Error('GitHub sent the browser somewhere else.');
      const finished = await completeSignIn(request(callback.pathname + callback.search, { cookie: atGitHub }));
      if (finished.headers.get('location') !== `${origin}/`) throw new Error('The sign-in failed.');
      return nextCookies(finished, atGitHub);
    },
    restore() {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      resetStoreForTests();
      resetAccountsWarningForTests();
    },
  };
}
