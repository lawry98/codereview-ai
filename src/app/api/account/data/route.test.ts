/**
 * DELETE /api/account/data: nothing is left, whatever else is under way, and the person hears whether GitHub confirmed.
 * The other routes run for real, because the point is what they leave behind.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { accountPreviewKey, runKey } from '@/core';
import { installAccounts, nextCookies, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';

import { GET as getHistory } from '../history/route';
import { POST as postComment } from '../runs/[id]/findings/[finding]/comments/route';
import { PUT as putStatus } from '../runs/[id]/findings/[finding]/status/route';
import { PATCH as patchSettings } from '../settings/route';
import { accountIdOf, callRoute, OTHER_USER, privateKeys, routeStore, saveReview, watchStore, writes } from '../testing';
import { DELETE } from './route';

const ACCOUNT = accountIdOf(OCTOCAT);
const CONFIRMED = { confirm: 'delete-everything' };

let app: TestAccounts;
let cookie: string;
beforeEach(async () => {
  app = installAccounts();
  cookie = await app.signIn();
});
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

const deleteData = (json: unknown = CONFIRMED) => callRoute(app, DELETE, { method: 'DELETE', cookie, json });
const setStatus = (id: string, status = 'resolved') =>
  callRoute(app, putStatus, { method: 'PUT', cookie, json: { status } }, { id, finding: 'f1' });
const comment = (id: string, text: string) =>
  callRoute(app, postComment, { method: 'POST', cookie, json: { text } }, { id, finding: 'f1' });
const changeSettings = () =>
  callRoute(app, patchSettings, { method: 'PATCH', cookie, json: { reviewMode: 'multi-agent' } });
const readHistory = (as: string) => callRoute(app, getHistory, { cookie: as });

describe('DELETE /api/account/data', () => {
  it('leaves only counters and the epoch, ends every sign-in and the access on GitHub', async () => {
    const otherBrowser = await app.signIn();
    const { id } = await saveReview();
    await setStatus(id);
    await comment(id, 'My private words.');
    await changeSettings();
    await routeStore().set(accountPreviewKey(ACCOUNT, id), { v: 1 }, { ttlSeconds: 900 });
    expect(privateKeys(app).length).toBeGreaterThan(8);

    const { status, body, headers } = await deleteData();
    expect(status).toBe(200);
    expect(body).toEqual({ githubRevoked: true });
    expect(privateKeys(app)).toEqual([]);
    expect(app.upstash.dump()).not.toContain('My private words.');
    expect(app.github.liveTokens()).toEqual([]);

    // The browser forgets the sign-in, and the old cookies are worth nothing.
    expect(nextCookies(new Response(null, { headers }), cookie)).toBe('');
    for (const old of [cookie, otherBrowser]) expect((await readHistory(old)).status).toBe(401);
    // Someone who signs in again starts with nothing.
    expect((await readHistory(await app.signIn())).body).toEqual({ items: [] });
  });

  it('touches nothing of another account', async () => {
    const theirCookie = await app.signIn(OTHER_USER);
    const theirs = await saveReview({ user: OTHER_USER });
    await saveReview();
    await deleteData();
    expect(app.upstash.keys()).toContain(runKey(theirs.id));
    expect((await readHistory(theirCookie)).body.items).toHaveLength(1);
    expect(app.github.liveTokens().map(({ user }) => user.id)).toEqual([OTHER_USER.id]);
  });

  it.each([{}, { confirm: 'delete-history' }, { ...CONFIRMED, more: 1 }])('does nothing for %j', async (json) => {
    await saveReview();
    const before = privateKeys(app);
    expect(await deleteData(json)).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(privateKeys(app)).toEqual(before);
    expect(app.github.liveTokens()).toHaveLength(1);
  });

  it.each([
    ['refuses', () => new Response(null, { status: 500 })],
    ['cannot be reached', () => Promise.reject(new TypeError('fetch failed'))],
  ])('deletes everything also when GitHub %s, and says so', async (_what, answer) => {
    await saveReview();
    app.github.intercept = (request) => (request.method === 'DELETE' ? answer() : undefined);
    expect(await deleteData()).toMatchObject({ status: 200, body: { githubRevoked: false } });
    expect(privateKeys(app)).toEqual([]);
  });

  it('changes nothing when the store fails before the first step', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await saveReview();
    const store = watchStore(app);
    store.fail(([name, key]) => name.toUpperCase() === 'SET' && key.endsWith(':epoch'));
    const { status, body, headers } = await deleteData();
    expect([status, body.code]).toEqual([503, 'unavailable']);
    expect(headers.getSetCookie()).toEqual([]);
    store.recover();
    expect((await readHistory(cookie)).body.items).toHaveLength(1);
    expect((await deleteData()).status).toBe(200);
    expect(privateKeys(app)).toEqual([]);
  });

  it('says what to do when the store fails after the sign-ins have ended', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { id } = await saveReview();
    const store = watchStore(app);
    store.fail(([name, key]) => name.toUpperCase() === 'DEL' && key === runKey(id));
    const { status, body, headers } = await deleteData();
    expect(status).toBe(503);
    expect(body).toEqual({
      code: 'unavailable',
      error: 'You are signed out, but some of your data is still here. Sign in again and delete it once more.',
    });
    expect(nextCookies(new Response(null, { headers }), cookie)).toBe('');
    // The access on GitHub ends all the same: its token is gone, so nobody could end it later.
    expect(app.github.liveTokens()).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(id);

    store.recover();
    cookie = await app.signIn();
    expect((await readHistory(cookie)).body.items).toHaveLength(1);
    expect((await deleteData()).body).toEqual({ githubRevoked: true });
    expect(privateKeys(app)).toEqual([]);
  });
});

describe('a request that is writing while everything is deleted', () => {
  it.each([
    ['a status', `acct:${ACCOUNT}:triage:`, (id: string) => setStatus(id), 404],
    ['the count of handled findings', `acct:${ACCOUNT}:tally`, (id: string) => setStatus(id), 404],
    ['a comment', `acct:${ACCOUNT}:triage:`, (id: string) => comment(id, 'Too late.'), 404],
    ['a setting', `acct:${ACCOUNT}:settings`, () => changeSettings(), 401],
  ])('takes %s back', async (_what, key, write, refusal) => {
    const { id } = await saveReview();
    const store = watchStore(app);
    let deletion: Awaited<ReturnType<typeof deleteData>> | undefined;
    store.after(writes(key), async () => (deletion = await deleteData()));

    expect((await write(id)).status).toBe(refusal);
    expect(store.hasActed()).toBe(true);
    expect(deletion).toMatchObject({ status: 200, body: { githubRevoked: true } });
    expect(privateKeys(app)).toEqual([]);
    expect(app.upstash.dump()).not.toContain('Too late.');
    expect(app.github.liveTokens()).toEqual([]);
  });
});
