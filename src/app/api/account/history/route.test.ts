/** GET and DELETE /api/account/history over a fake Upstash. What the guard refuses is tested in `account-routes.test.ts`. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  accountRunsKey,
  accountTallyKey,
  accountTriageKey,
  addComment,
  HISTORY_DAYS,
  historyEntryOf,
  MAX_HISTORY_ENTRIES,
  type ReviewTarget,
  runKey,
  setFindingStatus,
} from '@/core';
import type { HistoryBody } from '@/lib/account-protocol';
import { installAccounts, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';
import { failure, singleRun, stampRun } from '@/test/run-fixtures';

import { accountIdOf, callRoute, DAY_MS, OTHER_USER, privateKeys, routeStore, saveReview, watchStore } from '../testing';
import { DELETE, GET } from './route';

const ACCOUNT = accountIdOf(OCTOCAT);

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

const list = async (as = cookie): Promise<HistoryBody> => (await callRoute(app, GET, { cookie: as })).body;
const remove = (json: unknown) => callRoute(app, DELETE, { method: 'DELETE', cookie, json });

describe('GET /api/account/history', () => {
  it('lists nothing for a new account', async () => {
    const { status, body, headers } = await callRoute(app, GET, { cookie });
    expect(status).toBe(200);
    expect(body).toEqual({ items: [] });
    expect(headers.get('cache-control')).toBe('private, no-store');
  });

  it('lists the reviews of the account only, newest first, with what is handled', async () => {
    const older = await saveReview({ at: new Date(Date.now() - 2 * DAY_MS) });
    const newer = await saveReview();
    await saveReview({ user: OTHER_USER });
    await setFindingStatus(routeStore(), { accountId: ACCOUNT, runId: older.id, findingId: 'f1', status: 'resolved' });
    await setFindingStatus(routeStore(), { accountId: ACCOUNT, runId: older.id, findingId: 'f4', status: 'dismissed' });

    const { items } = await list();
    expect(items.map(({ runId }) => runId)).toEqual([newer.id, older.id]);
    expect(items[1]).toEqual({
      runId: older.id,
      createdAt: older.createdAt,
      expiresAt: older.expiresAt,
      target: { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 },
      label: 'acme/projects-api#42',
      title: 'Sign users in with a JWT instead of a session',
      status: 'done',
      stoppedEarly: false,
      simulated: false,
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      mode: 'single-agent',
      score: 3,
      critical: 1,
      warning: 1,
      info: 0,
      durationMs: 74_300,
      costUsd: null,
      headSha: '3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394',
      resolved: 1,
      dismissed: 1,
      linkAlive: true,
    });
    expect(items[0]).toMatchObject({ resolved: 0, dismissed: 0 });
  });

  it('keeps a review whose link has ended, without saying that the link works', async () => {
    const { id } = await saveReview({ at: new Date(Date.now() - 40 * DAY_MS) });
    expect((await list()).items).toEqual([expect.objectContaining({ runId: id, linkAlive: false })]);
  });

  it('says that a review stopped early', async () => {
    await saveReview({ events: singleRun({ stopReason: 'time_limit' }) });
    expect((await list()).items[0].stoppedEarly).toBe(true);
  });

  it('lists failed reviews and those of a repository', async () => {
    const target: ReviewTarget = { kind: 'github_repo', owner: 'acme', repo: 'projects-api', ref: null };
    await saveReview({ target, events: stampRun([failure()]) });
    expect((await list()).items).toEqual([
      expect.objectContaining({ status: 'error', stoppedEarly: false, score: null, title: null, headSha: null, target }),
    ]);
  });

  it(`holds ${MAX_HISTORY_ENTRIES} reviews of the last ${HISTORY_DAYS} days; what is over goes with its notes`, async () => {
    const recording = await saveReview();
    const entry = historyEntryOf(recording);
    const idOf = (n: number) => `${String(n).padStart(4, '0')}${'x'.repeat(18)}`;
    const put = (n: number, daysAgo: number) => {
      const createdAt = new Date(Date.now() - daysAgo * DAY_MS).toISOString();
      return routeStore().hashSet(accountRunsKey(ACCOUNT), idOf(n), { ...entry, runId: idOf(n), createdAt }, { ttlSeconds: 1e6 });
    };
    // With the one above one more than fits, and one that is too old.
    await Promise.all(Array.from({ length: MAX_HISTORY_ENTRIES }, (_, n) => put(n, 1 + n / 1000)));
    await put(MAX_HISTORY_ENTRIES, HISTORY_DAYS + 1);
    const oldest = idOf(MAX_HISTORY_ENTRIES - 1);
    const finding = { accountId: ACCOUNT, runId: oldest, findingId: 'f1' };
    await setFindingStatus(routeStore(), { ...finding, status: 'resolved' });
    await addComment(routeStore(), { ...finding, text: 'Fixed in the next one.', secrets: [] });

    const { items } = await list();
    expect(items).toHaveLength(MAX_HISTORY_ENTRIES);
    expect(items[0].runId).toBe(recording.id);
    expect(items.map(({ runId }) => runId)).not.toContain(oldest);
    expect((await routeStore().hashGetAll(accountRunsKey(ACCOUNT))).size).toBe(MAX_HISTORY_ENTRIES);
    expect(app.upstash.keys()).not.toContain(accountTriageKey(ACCOUNT, oldest));
    expect(await routeStore().hashGet(accountTallyKey(ACCOUNT), oldest)).toBeNull();
  });
});

describe('DELETE /api/account/history', () => {
  it('deletes the reviews, notes and share links of this account, and nothing of another one', async () => {
    const theirs = await saveReview({ user: OTHER_USER });
    await setFindingStatus(routeStore(), {
      accountId: accountIdOf(OTHER_USER), runId: theirs.id, findingId: 'f1', status: 'resolved',
    });
    const before = privateKeys(app);
    const [first, second] = [await saveReview(), await saveReview()];
    const finding = { accountId: ACCOUNT, runId: first.id, findingId: 'f1' };
    await setFindingStatus(routeStore(), { ...finding, status: 'resolved' });
    await addComment(routeStore(), { ...finding, text: 'Only for me.', secrets: [] });
    expect(app.upstash.keys()).toContain(runKey(second.id));

    const { status, text } = await remove({ confirm: 'delete-history' });
    expect([status, text]).toEqual([204, '']);
    // The sign-in is still there.
    expect(privateKeys(app)).toEqual(before);
    expect(await list()).toEqual({ items: [] });
    expect((await list(await app.signIn(OTHER_USER))).items).toEqual([
      expect.objectContaining({ runId: theirs.id, resolved: 1 }),
    ]);
  });

  it.each([{}, { confirm: 'delete-everything' }, { confirm: true }, { confirm: 'delete-history', all: true }])(
    'deletes nothing for %j',
    async (json) => {
      await saveReview();
      const { status, body } = await remove(json);
      expect(status).toBe(400);
      expect(body).toEqual({ code: 'invalid', error: expect.any(String) });
      expect((await list()).items).toHaveLength(1);
    },
  );

  it('can be repeated after the store failed in the middle of it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { id } = await saveReview();
    const store = watchStore(app);
    store.fail(([name, key]) => name.toUpperCase() === 'DEL' && key === runKey(id));
    expect(await remove({ confirm: 'delete-history' })).toMatchObject({ status: 503, body: { code: 'unavailable' } });
    store.recover();
    // Still listed, so the person sees that it is not gone and can do it again.
    expect((await list()).items).toHaveLength(1);
    expect((await remove({ confirm: 'delete-history' })).status).toBe(204);
    expect(app.upstash.keys()).not.toContain(runKey(id));
  });
});
