/**
 * The four routes of a sign-in as a browser meets them, from the press on "Sign in" to signing out on every device. What
 * the handlers of the guard do in every odd case is in `src/lib/account-guard.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GET as callback } from '@/app/api/auth/github/callback/route';
import { POST as start } from '@/app/api/auth/github/start/route';
import { GET as readSession } from '@/app/api/auth/session/route';
import { POST as signOut } from '@/app/api/auth/sign-out/route';
import { accountSettingsKey, getConfig, getStore, saveAccountSettings } from '@/core';
import {
  RETURN_TO_FIELD,
  SESSION_ENDPOINT,
  type SessionBody,
  SIGN_IN_ENDPOINT,
  SIGN_OUT_ENDPOINT,
} from '@/lib/account-protocol';
import { installAccounts, nextCookies, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';

const SOMEBODY = { id: 42, login: 'somebody' };

let app: TestAccounts;
beforeEach(() => {
  app = installAccounts();
});
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

const press = (returnTo: string, cookie = '') =>
  start(
    new Request(app.origin + SIGN_IN_ENDPOINT, {
      method: 'POST',
      headers: { origin: app.origin, cookie },
      body: new URLSearchParams({ [RETURN_TO_FIELD]: returnTo }),
    }),
  );
const comeBack = (address: string, cookie: string) => {
  const { pathname, search } = new URL(address);
  return callback(app.request(pathname + search, { cookie }));
};
const placeOf = (response: Response) => {
  expect(response.status).toBe(303);
  return response.headers.get('location') ?? '';
};
async function sessionOf(cookie: string): Promise<SessionBody> {
  const response = await readSession(app.request(SESSION_ENDPOINT, { cookie }));
  expect(response.status).toBe(200);
  return (await response.json()) as SessionBody;
}
const viewerOf = async (cookie: string) => {
  const body = await sessionOf(cookie);
  return body.enabled ? body.viewer : 'off';
};
const leave = (cookie: string, json: unknown = {}) =>
  signOut(app.request(SIGN_OUT_ENDPOINT, { method: 'POST', json, cookie }));
const sessionKeys = () => app.upstash.keys().filter((key) => key.startsWith('sess:'));

const CLEARED = [
  '__Host-cr_session=; Path=/; SameSite=Lax; Max-Age=0; HttpOnly; Secure',
  'cr_signed_in=; Path=/; SameSite=Lax; Max-Age=0; Secure',
];

describe('signing in', () => {
  it('goes to GitHub and comes back signed in, to the page where it began', async () => {
    const started = await press('/settings#github');
    expect(placeOf(started)).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?/);
    const finished = await comeBack(app.github.approve(placeOf(started)), nextCookies(started));
    expect(placeOf(finished)).toBe(`${app.origin}/settings#github`);
    expect(await sessionOf(nextCookies(finished, nextCookies(started)))).toEqual({
      enabled: true,
      origin: app.origin,
      viewer: { login: 'octocat', github: 'connected', reviewMode: 'single-agent' },
    });
  });

  it('signs nobody in who did not begin in this browser, and no code twice', async () => {
    const attacker = await press('/');
    const address = app.github.approve(placeOf(attacker));
    const victim = await press('/reviews');
    for (const cookie of ['', nextCookies(victim)]) {
      const refused = await comeBack(address, cookie);
      expect(placeOf(refused)).toMatch(/\/sign-in\?reason=(?:expired|failed)&/);
      expect(await viewerOf(nextCookies(refused, cookie))).toBeNull();
    }
    expect(placeOf(await comeBack(address, nextCookies(attacker)))).toBe(`${app.origin}/`);
    expect(placeOf(await comeBack(address, nextCookies(attacker)))).toContain('/sign-in?reason=failed');
  });

  it('never ends on another site', async () => {
    const started = await press('/.//evil.example');
    expect(placeOf(await comeBack(app.github.approve(placeOf(started)), nextCookies(started)))).toBe(`${app.origin}/`);
  });

  it('starts a new session each time and ends the one before', async () => {
    const first = await app.signIn();
    const second = await app.signIn(SOMEBODY, first);
    expect(second).not.toBe(first);
    expect(await viewerOf(first)).toBeNull();
    expect(await viewerOf(second)).toMatchObject({ login: 'somebody' });
    expect(app.github.liveTokens().map(({ user }) => user.login)).toEqual(['somebody']);
  });

  it.each([
    ['the person did not agree', 'denied', { error: 'access_denied' }, 200],
    ['GitHub is down', 'failed', { code: 'abc' }, 502],
  ])('leads back to the sign-in page, with the reason, when %s', async (_what, reason, answer, status) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    app.github.intercept = () => new Response('', { status });
    const started = await press('/pulls?repo=acme/web');
    const state = new URL(placeOf(started)).searchParams.get('state') ?? '';
    const address = `${app.origin}/api/auth/github/callback?${new URLSearchParams({ ...answer, state })}`;
    const finished = await comeBack(address, nextCookies(started));
    const query = new URLSearchParams({ reason, returnTo: '/pulls?repo=acme/web' });
    expect(placeOf(finished)).toBe(`${app.origin}/sign-in?${query}`);
    expect(await viewerOf(nextCookies(finished, nextCookies(started)))).toBeNull();
  });
});

describe('GET /api/auth/session', () => {
  it('has the default that the account chose', async () => {
    const cookie = await app.signIn();
    const store = getStore(getConfig());
    await saveAccountSettings(store, String(OCTOCAT.id), { reviewMode: 'multi-agent' }, { stillAllowed: async () => true });
    expect(await viewerOf(cookie)).toMatchObject({ reviewMode: 'multi-agent' });
    await store.set(accountSettingsKey(String(OCTOCAT.id)), { v: 1, reviewMode: 'everything' });
    expect(await viewerOf(cookie)).toMatchObject({ reviewMode: 'single-agent' });
  });

  it('says that GitHub wants a new sign-in once there is no token left that works', async () => {
    const cookie = await app.signIn();
    // What is left after GitHub refused one: the sign-in here goes on without it.
    const tokenKey = sessionKeys().find((key) => key.endsWith(':token')) ?? '';
    await getStore(getConfig()).del(tokenKey);
    expect(await viewerOf(cookie)).toMatchObject({ login: 'octocat', github: 'expired' });
  });

  it('says that there are no accounts here', async () => {
    vi.stubEnv('GITHUB_APP_CLIENT_SECRET', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await sessionOf('')).toEqual({ enabled: false });
  });
});

describe('POST /api/auth/sign-out', () => {
  it('ends this sign-in and its token, and no other', async () => {
    const laptop = await app.signIn();
    const phone = await app.signIn();
    const response = await leave(laptop);
    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()).toEqual(CLEARED);
    // Not only the cookie: a copy of it is worth nothing either.
    expect(await viewerOf(laptop)).toBeNull();
    expect((await leave(laptop)).status).toBe(401);
    expect(await viewerOf(phone)).toMatchObject({ login: 'octocat', github: 'connected' });
    expect(app.github.tokens.map(({ revoked }) => revoked)).toEqual([true, false]);
  });

  it('ends the sign-in although GitHub does not answer', async () => {
    const cookie = await app.signIn();
    app.github.intercept = () => new Response('', { status: 502 });
    const response = await leave(cookie);
    expect(response.status).toBe(204);
    expect(await viewerOf(cookie)).toBeNull();
    expect(sessionKeys()).toEqual([]);
  });

  it('everywhere: ends every sign-in of the account and its access, and nobody else\'s', async () => {
    const laptop = await app.signIn();
    const phone = await app.signIn();
    const other = await app.signIn(SOMEBODY);
    let leftWhenAsked: string[] | null = null;
    app.github.intercept = () => {
      leftWhenAsked ??= sessionKeys();
      return undefined;
    };
    const response = await leave(laptop, { everywhere: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ githubRevoked: true });
    expect(response.headers.getSetCookie()).toEqual(CLEARED);
    expect([await viewerOf(laptop), await viewerOf(phone)]).toEqual([null, null]);
    expect(await viewerOf(other)).toMatchObject({ login: 'somebody' });
    expect(app.github.liveTokens().map(({ user }) => user.login)).toEqual(['somebody']);
    // A record and a token each: only those of the other person, and that before GitHub was asked.
    expect(sessionKeys()).toHaveLength(2);
    expect(leftWhenAsked).toHaveLength(2);
  });

  it('everywhere: says so when GitHub does not confirm it, and signs out all the same', async () => {
    const laptop = await app.signIn();
    const phone = await app.signIn();
    app.github.intercept = () => new Response('', { status: 500 });
    const response = await leave(laptop, { everywhere: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ githubRevoked: false });
    expect(response.headers.getSetCookie()).toEqual(CLEARED);
    expect([await viewerOf(laptop), await viewerOf(phone)]).toEqual([null, null]);
    expect(sessionKeys()).toEqual([]);
  });

  it.each([{ everywhere: false }, { everywhere: 'yes' }, { everywhere: true, account: '42' }, null])(
    'refuses %j and changes nothing',
    async (json) => {
      const cookie = await app.signIn();
      const response = await leave(cookie, json);
      expect(response.status).toBe(400);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await viewerOf(cookie)).toMatchObject({ login: 'octocat', github: 'connected' });
    },
  );

  it('leaves everything as it was when the store does not answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const cookie = await app.signIn();
    const works = globalThis.fetch;
    vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));
    const response = await leave(cookie, { everywhere: true });
    expect(response.status).toBe(503);
    expect(response.headers.getSetCookie()).toEqual([]);
    vi.stubGlobal('fetch', works);
    expect(await viewerOf(cookie)).toMatchObject({ login: 'octocat' });
  });
});
