/** GET and PATCH /api/account/settings over a fake Upstash, and the numbers about what is kept. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { accountSettingsKey, endAllSessions, endSession, getConfig, sessionKey } from '@/core';
import { installAccounts, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';

import { accountIdOf, callRoute, OTHER_USER, routeStore, watchStore, writes } from '../testing';
import { accountKeeps } from './keeps';
import { GET, PATCH } from './route';

const ACCOUNT = accountIdOf(OCTOCAT);
const KEEPS = { maxReviews: 300, days: 365, shareLinkDays: 30 };

let app: TestAccounts;
let cookie: string;
beforeEach(async () => {
  app = installAccounts({ env: { SHARE_TTL_DAYS: undefined } });
  cookie = await app.signIn();
});
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

const read = (as = cookie) => callRoute(app, GET, { cookie: as });
const change = (json: unknown) => callRoute(app, PATCH, { method: 'PATCH', cookie, json });

describe('/api/account/settings', () => {
  it('begins with the defaults, and keeps a change for this account only', async () => {
    expect(await read()).toMatchObject({ status: 200, body: { reviewMode: 'single-agent', keeps: KEEPS } });
    expect(await change({ reviewMode: 'multi-agent' })).toMatchObject({
      status: 200,
      body: { reviewMode: 'multi-agent', keeps: KEEPS },
    });
    expect((await read()).body).toEqual({ reviewMode: 'multi-agent', keeps: KEEPS });
    expect((await read(await app.signIn(OTHER_USER))).body.reviewMode).toBe('single-agent');
  });

  it.each([{}, { reviewMode: 'fast' }, { reviewMode: null }, { reviewMode: 'multi-agent', keeps: { days: 9_999 } }])(
    'refuses %j and stores nothing',
    async (json) => {
      expect(await change(json)).toMatchObject({ status: 400, body: { code: 'invalid' } });
      expect(app.upstash.keys()).not.toContain(accountSettingsKey(ACCOUNT));
    },
  );

  it('keeps a change when this browser signs out at the same moment', async () => {
    const hash = app.upstash.keys().find((key) => /^sess:[0-9a-f]{64}$/.test(key))!.slice('sess:'.length);
    const store = watchStore(app);
    store.after(writes(accountSettingsKey(ACCOUNT)), () => endSession(routeStore(), { hash, accountId: ACCOUNT }));
    expect((await change({ reviewMode: 'multi-agent' })).status).toBe(200);
    expect(store.hasActed()).toBe(true);
    expect(app.upstash.keys()).not.toContain(sessionKey(hash));
    expect((await read(await app.signIn())).body.reviewMode).toBe('multi-agent');
  });

  it('takes a change back when everything was signed out at the same moment', async () => {
    const store = watchStore(app);
    store.after(writes(accountSettingsKey(ACCOUNT)), () => endAllSessions(routeStore(), ACCOUNT));
    expect(await change({ reviewMode: 'multi-agent' })).toMatchObject({ status: 401, body: { code: 'signed_out' } });
    expect(store.hasActed()).toBe(true);
    expect(app.upstash.keys()).not.toContain(accountSettingsKey(ACCOUNT));
  });
});

describe('accountKeeps', () => {
  it('follows SHARE_TTL_DAYS, and knows that runs in memory live a day at most', () => {
    vi.stubEnv('SHARE_TTL_DAYS', '7');
    expect(accountKeeps(getConfig())).toEqual({ ...KEEPS, shareLinkDays: 7 });
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    expect(accountKeeps(getConfig())).toEqual({ ...KEEPS, shareLinkDays: 1 });
  });
});
