/**
 * The routes of one review: GET and DELETE /api/account/runs/[id], and the status and comments of its findings, over a
 * fake Upstash. `account-routes.test.ts` tests what the guard refuses on every route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  accountTallyKey,
  accountTriageKey,
  addComment,
  getConfig,
  MAX_COMMENT_CHARS,
  MAX_COMMENTS_PER_RUN,
  runKey,
  secretValues,
} from '@/core';
import { ACCOUNT_LIMITS } from '@/core/account/rate-limit';
import { rateCounterKey } from '@/core/account/keys';
import type { AccountRouteHandler } from '@/lib/account-guard';
import { type AccountRunBody, type CommentView, type FindingStatus, newCommentId } from '@/lib/account-protocol';
import { GET as getSharedRun } from '@/app/api/runs/[id]/route';
import { installAccounts, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';
import { failure, SINGLE_INPUTS, stampRun } from '@/test/run-fixtures';

import { GET as getHistory } from '../../history/route';
import { GET as getSettings } from '../../settings/route';
import {
  accountIdOf, callRoute, DAY_MS, OTHER_USER, privateKeys, routeStore, saveReview, watchStore, writes,
} from '../../testing';
import { DELETE as deleteCommentRoute } from './findings/[finding]/comments/[comment]/route';
import { POST as postComment } from './findings/[finding]/comments/route';
import { PUT as putStatus } from './findings/[finding]/status/route';
import { DELETE as deleteRun, GET as getRun } from './route';

const ACCOUNT = accountIdOf(OCTOCAT);
const UNKNOWN_RUN = 'AbCdEfGhIjKlMnOpQrStUv';
const UNKNOWN_COMMENT = 'ZyXwVuTsRqPoNmLkJiHgFe';
const NOT_FOUND = { status: 404, body: { error: 'Not found.', code: 'not_found' } };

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

const read = (id: string, as = cookie) => callRoute(app, getRun, { cookie: as }, { id });
const notes = async (id: string) => {
  const body = (await read(id)).body as AccountRunBody;
  if (!body.owned) throw new Error('Not in the history.');
  return body.triage;
};
const setStatus = (id: string, status: unknown, finding = 'f1', as = cookie) =>
  callRoute(app, putStatus, { method: 'PUT', cookie: as, json: { status } }, { id, finding });
const comment = (id: string, text: unknown, finding = 'f1', as = cookie) =>
  callRoute(app, postComment, { method: 'POST', cookie: as, json: { text } }, { id, finding });
const removeComment = (id: string, commentId: string, finding = 'f1', as = cookie) =>
  callRoute(app, deleteCommentRoute, { method: 'DELETE', cookie: as }, { id, finding, comment: commentId });
const removeRun = (id: string, as = cookie) => callRoute(app, deleteRun, { method: 'DELETE', cookie: as }, { id });

describe('GET /api/account/runs/[id]', () => {
  it('says what is noted, and only for findings with a note', async () => {
    const { id } = await saveReview();
    expect(await read(id)).toMatchObject({ status: 200, body: { owned: true, triage: {}, posting: 'possible' } });
    await setStatus(id, 'dismissed', 'f4');
    const { body: added } = await comment(id, 'Known, see the ticket.', 'f4');
    expect((await read(id)).body).toEqual({
      owned: true,
      triage: { f4: { status: 'dismissed', statusAt: expect.any(String), comments: [added], posted: null } },
      posting: 'possible',
    });
  });

  it.each([
    ['a repository', { target: { kind: 'github_repo', owner: 'acme', repo: 'projects-api', ref: null } }],
    ['a demo example', { target: { kind: 'demo', slug: 'ts-sql-injection' } }],
    ['a pull request whose review failed', { events: stampRun([...SINGLE_INPUTS, failure()]) }],
  ] as const)('offers no posting for %s', async (_what, options) => {
    const { id } = await saveReview(options);
    expect((await read(id)).body).toMatchObject({ owned: true, posting: 'not_a_pull_request' });
  });

  it("answers the same for somebody else's, an unknown and a deleted review", async () => {
    const theirs = await saveReview({ user: OTHER_USER });
    const deleted = await saveReview();
    await removeRun(deleted.id);
    for (const id of [theirs.id, UNKNOWN_RUN, deleted.id]) {
      expect(await read(id)).toMatchObject({ status: 200, body: { owned: false }, text: '{"owned":false}' });
    }
    expect(await read('demo-ts-sql-injection')).toMatchObject(NOT_FOUND);
  });

  it('keeps the notes for a day after the link has ended, and then has nothing left to say', async () => {
    const hoursAfterTheEnd = (hours: number) => new Date(Date.now() - 30 * DAY_MS - hours * 3_600_000);
    const justEnded = await saveReview({ at: hoursAfterTheEnd(1) });
    expect((await setStatus(justEnded.id, 'resolved')).status).toBe(200);
    expect((await read(justEnded.id)).body).toMatchObject({ owned: true, triage: { f1: { status: 'resolved' } } });

    const longEnded = await saveReview({ at: hoursAfterTheEnd(25) });
    expect((await read(longEnded.id)).body).toEqual({ owned: false });
    expect(await setStatus(longEnded.id, 'resolved')).toMatchObject(NOT_FOUND);
    expect(await comment(longEnded.id, 'Too late.')).toMatchObject(NOT_FOUND);
    // It is still a review of this person, who can delete it.
    expect((await removeRun(longEnded.id)).status).toBe(204);
  });
});

describe('DELETE /api/account/runs/[id]', () => {
  it('deletes the review, its notes and its share link, and nothing else', async () => {
    const other = await saveReview();
    const before = privateKeys(app);
    const { id } = await saveReview();
    await setStatus(id, 'resolved');
    await comment(id, 'Only for me.');
    const shared = () => getSharedRun(new Request(`${app.origin}/api/runs/${id}`), { params: Promise.resolve({ id }) });
    expect((await shared()).status).toBe(200);

    expect(await removeRun(id)).toMatchObject({ status: 204, text: '' });
    expect((await shared()).status).toBe(404);
    expect(privateKeys(app)).toEqual(before);
    expect(await routeStore().hashGet(accountTallyKey(ACCOUNT), id)).toBeNull();
    expect((await callRoute(app, getHistory, { cookie })).body.items).toEqual([
      expect.objectContaining({ runId: other.id }),
    ]);
    expect(await removeRun(id)).toMatchObject(NOT_FOUND);
  });

  it('is done once when two of them come at the same time', async () => {
    const { id } = await saveReview();
    const store = watchStore(app);
    let first: Awaited<ReturnType<typeof removeRun>> | undefined;
    // The second one has just been told that the review is theirs.
    store.after(([name, key]) => name.toUpperCase() === 'HGET' && key.endsWith(':runs'), async () => {
      first = await removeRun(id);
    });
    expect(await removeRun(id)).toMatchObject(NOT_FOUND);
    expect(first?.status).toBe(204);
  });
});

describe('PUT .../findings/[finding]/status', () => {
  it('resolves, dismisses and reopens, and counts what is handled', async () => {
    const { id } = await saveReview();
    const handled = async () => {
      const [item] = (await callRoute(app, getHistory, { cookie })).body.items;
      return [item.resolved, item.dismissed];
    };
    const steps: [FindingStatus, number[]][] = [['resolved', [1, 0]], ['dismissed', [0, 1]], ['open', [0, 0]]];
    for (const [status, counted] of steps) {
      expect(await setStatus(id, status)).toMatchObject({
        status: 200,
        body: { status, statusAt: status === 'open' ? null : expect.any(String), comments: [], posted: null },
      });
      expect(await handled()).toEqual(counted);
    }
    expect(await notes(id)).toEqual({});
  });

  it.each([undefined, null, 'done', 'Resolved', ['resolved']])('refuses the status %j', async (status) => {
    const { id } = await saveReview();
    expect(await setStatus(id, status)).toMatchObject({
      status: 400,
      body: { code: 'invalid', error: 'The field "status" is missing or not valid.' },
    });
    expect(await notes(id)).toEqual({});
  });
});

describe('POST and DELETE .../findings/[finding]/comments', () => {
  it('stores a comment as it answers it, and deletes it again', async () => {
    const { id } = await saveReview();
    const { status, body } = await comment(id, '  First line\r\nsecond \u202eline\u0007  ');
    expect(status).toBe(201);
    expect(body).toEqual({
      id: expect.stringMatching(/^[\w-]{22}$/), text: 'First line\nsecond line', at: expect.any(String),
    } satisfies Record<keyof CommentView, unknown>);
    expect((await notes(id)).f1.comments).toEqual([body]);

    // Only with its own finding in the address.
    expect(await removeComment(id, body.id, 'f4')).toMatchObject(NOT_FOUND);
    expect(await removeComment(id, body.id)).toMatchObject({ status: 204, text: '' });
    expect(await removeComment(id, body.id)).toMatchObject(NOT_FOUND);
    expect(await notes(id)).toEqual({});
  });

  it('adds a comment once when a request is repeated because its answer was lost', async () => {
    const { id } = await saveReview();
    const send = (json: unknown) =>
      callRoute(app, postComment, { method: 'POST', cookie, json }, { id, finding: 'f1' });
    const request = { id: newCommentId(), text: 'Only once' };
    const first = await send(request);
    expect(first).toMatchObject({ status: 201, body: request });
    expect(await send(request)).toMatchObject({ status: 201, text: first.text });
    expect((await notes(id)).f1.comments).toEqual([first.body]);
    // A new id is a new comment, also with the same text.
    await send({ ...request, id: newCommentId() });
    expect((await notes(id)).f1.comments).toHaveLength(2);

    for (const bad of ['', 'x', `${request.id}x`, 7, null, `${'a'.repeat(21)}:`]) {
      expect(await send({ id: bad, text: 'No' })).toMatchObject({
        status: 400,
        body: { code: 'invalid', error: 'The field "id" is missing or not valid.' },
      });
    }
    expect((await notes(id)).f1.comments).toHaveLength(2);
  });

  it('keeps markup as text, and takes out the secrets of the server and anything like a key', async () => {
    const { id } = await saveReview();
    const key = ['ghp', 'Qz7Lm4Xp9Rt2Vb6Nc0Xs5Hq4Zt8Lm2Vb6Nc0'].join('_');
    const { clientSecret, sessionSecret } = app.secrets;
    expect(secretValues(getConfig())).toContain(sessionSecret);
    const { body } = await comment(id, `<b>&amp;</b> ${key} ${clientSecret} ${sessionSecret}`);
    expect(body.text).toBe('<b>&amp;</b> [REDACTED] [REDACTED] [REDACTED]');
    // One cut in half is not looked for, or this would be a way to find one out piece by piece.
    const half = sessionSecret.slice(0, 20);
    expect((await comment(id, `Is it ${half}`)).body.text).toBe(`Is it ${half}`);
    for (const secret of [key, clientSecret, sessionSecret]) expect(app.upstash.dump()).not.toContain(secret);
  });

  it.each([
    ['no text', undefined, 'The field "text" is missing or not valid.'],
    ['a number', 7, 'The field "text" is missing or not valid.'],
    ['nothing but space', ' \n\u0000 ', 'Write something first.'],
    ['one character too many', 'x'.repeat(MAX_COMMENT_CHARS + 1), 'A comment can have at most 2,000 characters.'],
    ['more than any request may have', 'x'.repeat(17 * 1024), 'Request body is too large'],
  ])('refuses %s', async (_what, text, error) => {
    const { id } = await saveReview();
    expect(await comment(id, text)).toMatchObject({ status: 400, body: { code: 'invalid', error } });
    expect(await notes(id)).toEqual({});
  });

  it('takes the longest comment in any script', async () => {
    const { id } = await saveReview();
    const text = '\u6f22'.repeat(MAX_COMMENT_CHARS);
    expect(await comment(id, text)).toMatchObject({ status: 201, body: { text } });
  });

  it(`takes ${MAX_COMMENTS_PER_RUN} comments per review`, async () => {
    const { id } = await saveReview();
    const ref = { accountId: ACCOUNT, runId: id, findingId: 'f1', secrets: [] };
    for (let n = 1; n < MAX_COMMENTS_PER_RUN; n += 1) await addComment(routeStore(), { ...ref, text: `Comment ${n}` });
    const { body: last } = await comment(id, 'The last one.', 'f4');
    expect(await comment(id, 'One more.')).toMatchObject({
      status: 400,
      body: { code: 'invalid', error: 'This review already has 100 comments. Delete one to add another.' },
    });
    expect((await notes(id)).f1.comments).toHaveLength(MAX_COMMENTS_PER_RUN - 1);
    await removeComment(id, last.id, 'f4');
    expect((await comment(id, 'One more.')).status).toBe(201);
  });
});

describe('several changes at the same time', () => {
  it('loses none of them, and the count is right in the end', async () => {
    const { id } = await saveReview();
    const answers = await Promise.all([
      setStatus(id, 'resolved', 'f1'),
      setStatus(id, 'dismissed', 'f4'),
      ...Array.from({ length: 8 }, (_, n) => comment(id, `Comment ${n}`, n % 2 ? 'f1' : 'f4')),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200, ...Array<number>(8).fill(201)]);
    const { f1, f4 } = await notes(id);
    expect([f1.status, f4.status]).toEqual(['resolved', 'dismissed']);
    expect([...f1.comments, ...f4.comments].map(({ text }) => text).sort()).toEqual(
      Array.from({ length: 8 }, (_, n) => `Comment ${n}`),
    );
    expect((await callRoute(app, getHistory, { cookie })).body.items[0]).toMatchObject({ resolved: 1, dismissed: 1 });
  });

  it.each([
    ['a status', (id: string) => setStatus(id, 'resolved')],
    ['a comment', (id: string) => comment(id, 'Too late.')],
  ])('leaves nothing of %s when the review is deleted meanwhile', async (_what, write) => {
    const before = privateKeys(app);
    const { id } = await saveReview();
    const store = watchStore(app);
    store.after(writes(accountTriageKey(ACCOUNT, id)), () => removeRun(id));
    expect(await write(id)).toMatchObject(NOT_FOUND);
    expect(store.hasActed()).toBe(true);
    expect(privateKeys(app)).toEqual(before);
  });
});

/** Every request about one review, as `person` sends it. */
function requestsAbout(id: string, commentId: string, as: string): [string, () => ReturnType<typeof callRoute>][] {
  return [
    ['status', () => setStatus(id, 'dismissed', 'f1', as)],
    ['comment', () => comment(id, 'Not mine.', 'f1', as)],
    ['delete comment', () => removeComment(id, commentId, 'f1', as)],
    ['delete review', () => removeRun(id, as)],
  ];
}

describe('whose review it is', () => {
  it("lets nobody read or change somebody else's review, or learn that it exists", async () => {
    const { id } = await saveReview();
    await setStatus(id, 'resolved');
    const { body: mine } = await comment(id, 'My private words.');
    const { text: before } = await read(id);
    const stranger = await app.signIn(OTHER_USER);

    expect((await read(id, stranger)).text).toBe((await read(UNKNOWN_RUN, stranger)).text);
    const unknown = requestsAbout(UNKNOWN_RUN, UNKNOWN_COMMENT, stranger);
    for (const [n, [what, send]] of requestsAbout(id, mine.id, stranger).entries()) {
      const answer = await send();
      expect(answer, what).toMatchObject(NOT_FOUND);
      expect(answer.text, what).toBe((await unknown[n][1]()).text);
    }
    // Also when they have a review of their own to put in front of it.
    const own = await saveReview({ user: OTHER_USER });
    expect(await removeComment(own.id, mine.id, 'f1', stranger)).toMatchObject(NOT_FOUND);
    expect((await callRoute(app, getHistory, { cookie: stranger })).text).not.toContain(id);

    expect((await read(id)).text).toBe(before);
    expect(app.upstash.keys()).toContain(runKey(id));
    expect(app.upstash.keys().filter((key) => key.includes(`acct:${OTHER_USER.id}:triage`))).toEqual([]);
  });

  it('knows only findings that the review kept', async () => {
    const { id } = await saveReview();
    for (const finding of ['f2', 'f999', 'F1', '__proto__', 'f1:x', '../f1', '']) {
      expect(await setStatus(id, 'resolved', finding), finding).toMatchObject(NOT_FOUND);
      expect(await comment(id, 'Hello', finding), finding).toMatchObject(NOT_FOUND);
    }
    for (const run of ['', 'x', `${id}x`, 'demo-ts-sql-injection', '../../settings']) {
      expect(await setStatus(run, 'resolved'), run).toMatchObject(NOT_FOUND);
    }
    expect(app.upstash.keys()).not.toContain(accountTriageKey(ACCOUNT, id));
  });
});

describe('when nothing may be done', () => {
  it('stops at the limit of requests, says for how long, and changes nothing', async () => {
    const { id } = await saveReview();
    const { body: mine } = await comment(id, 'Still here.');
    for (const [bucket, methods] of [['read', ['GET']], ['write', ['PUT', 'POST', 'DELETE']]] as const) {
      const { max, seconds } = ACCOUNT_LIMITS[bucket][0];
      const window = Math.floor(Date.now() / 1000 / seconds);
      // The next window too, should it begin right now.
      for (const at of [window, window + 1]) {
        await routeStore().set(rateCounterKey(bucket, ACCOUNT, at), max, { ttlSeconds: seconds });
      }
      const requests =
        methods[0] === 'GET'
          ? [() => read(id), () => callRoute(app, getHistory, { cookie }), () => callRoute(app, getSettings, { cookie })]
          : requestsAbout(id, mine.id, cookie).map(([, send]) => send);
      for (const send of requests) {
        const { status, body, headers } = await send();
        expect([status, body.code]).toEqual([429, 'rate_limited']);
        expect(Number(headers.get('retry-after'))).toBeGreaterThan(0);
        expect(Number(headers.get('retry-after'))).toBeLessThanOrEqual(seconds);
      }
    }
    const fields = await routeStore().hashGetAll(accountTriageKey(ACCOUNT, id));
    expect([...fields.keys()]).toEqual([`c:f1:${mine.id}`]);
    expect(app.upstash.keys()).toContain(runKey(id));
  });

  it('is `unavailable` for every request while the store is down, and nothing private is logged', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { id } = await saveReview();
    const { body: mine } = await comment(id, 'Still here.');
    const store = watchStore(app);
    const requests: [string, () => ReturnType<typeof callRoute>][] = [
      ['read', () => read(id)],
      ['history', () => callRoute(app, getHistory, { cookie })],
      ['settings', () => callRoute(app, getSettings, { cookie })],
      ...requestsAbout(id, mine.id, cookie),
    ];
    // At once, and only after the guard has let the request in.
    for (const fail of [() => true, ([, key]: readonly string[]) => /^(?:acct:\d+:(?:triage|runs|settings|tally)|run:)/.test(key)]) {
      store.fail(fail);
      for (const [what, send] of requests) {
        expect(await send(), what).toMatchObject({
          status: 503,
          body: { code: 'unavailable', error: 'This did not work. Try again in a moment.' },
        });
      }
    }
    store.recover();
    expect((await notes(id)).f1).toMatchObject({ status: 'open', comments: [mine] });
    const logged = JSON.stringify(log.mock.calls);
    for (const text of ['Not mine.', id, ACCOUNT, mine.id]) expect(logged).not.toContain(text);
  });

  it('is `signed_out` with a cookie of a session that is over', async () => {
    const { id } = await saveReview();
    const hash = app.upstash.keys().find((key) => /^sess:[0-9a-f]{64}$/.test(key))!;
    await routeStore().del(hash);
    const handlers: [AccountRouteHandler, string][] = [
      [getRun, 'GET'], [deleteRun, 'DELETE'], [putStatus, 'PUT'], [postComment, 'POST'], [deleteCommentRoute, 'DELETE'],
    ];
    for (const [handler, method] of handlers) {
      const params = { id, finding: 'f1', comment: UNKNOWN_COMMENT };
      expect(await callRoute(app, handler, { method, cookie, json: method === 'GET' ? undefined : {} }, params)).toMatchObject({
        status: 401,
        body: { code: 'signed_out' },
      });
    }
    expect(app.upstash.keys()).toContain(runKey(id));
  });
});
