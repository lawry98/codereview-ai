/** GET /api/account/pulls over a fake GitHub. What the list of GitHub can hold is tested in `connected.test.ts`. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deleteHistoryRun } from '@/core';
import userAccess from '@/core/github/__fixtures__/user-access.json';
import { pullsEndpoint, type PullsBody, type PullsQuery } from '@/lib/account-protocol';
import { installAccounts, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';
import { failure, SINGLE_INPUTS, singleRun, stampRun } from '@/test/run-fixtures';

import { accountIdOf, DAY_MS, OTHER_USER, routeStore, saveReview } from '../testing';
import { GET } from './route';

interface PullJson {
  head: { sha: string };
  base: { repo: Record<string, unknown> };
}
const PULLS = userAccess.entries.find(({ path }) => path.includes('/pulls?'))?.body as unknown as PullJson[];
const REVIEWED = '3f2a9c41d0b7e6583a1c4d9e2f70b8865d1ac394';

let app: TestAccounts;
let cookie: string;
let pulls: PullJson[];
let answer: () => Response;
let asked: URL[];
const NEXT = '<https://api.github.com/x?page=2>; rel="next"';

beforeEach(async () => {
  app = installAccounts();
  cookie = await app.signIn();
  pulls = structuredClone(PULLS);
  answer = () => Response.json(pulls);
  asked = [];
  app.github.intercept = (request) => {
    if (!request.url.startsWith('https://api.github.com/repos/')) return undefined;
    asked.push(new URL(request.url));
    return answer();
  };
});
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

async function get(path: string, as = cookie) {
  const response = await GET(app.request(path, { cookie: as }));
  return { status: response.status, body: (await response.json()) as PullsBody & { code?: string; error?: string } };
}
const list = (query: Partial<PullsQuery> = {}, as?: string) =>
  get(pullsEndpoint({ owner: 'acme', repo: 'projects-api', state: 'open', page: 1, ...query }), as);
const reviewOf = async (number: number, as?: string) =>
  (await list({}, as)).body.pulls.find((pull) => pull.number === number)?.lastReview;
const target = (number: number, name = 'acme/projects-api') => {
  const [owner, repo] = name.split('/');
  return { kind: 'github_pr' as const, owner, repo, number };
};

describe('GET /api/account/pulls', () => {
  it('lists what GitHub has for the question', async () => {
    const { status, body } = await list({ state: 'all', page: 3 });
    expect(status).toBe(200);
    expect(body.nextPage).toBeNull();
    expect(body.pulls[0]).toEqual({
      number: 418,
      title: 'Rotate refresh tokens on every use',
      author: 'mira-k',
      draft: false,
      state: 'open',
      updatedAt: '2026-12-28T09:00:00Z',
      headSha: '1'.repeat(40),
      lastReview: null,
    });
    expect(asked.map(({ pathname, search }) => pathname + search)).toEqual([
      '/repos/acme/projects-api/pulls?state=all&sort=updated&direction=desc&per_page=50&page=3',
    ]);
  });

  it('starts with the open ones on the first page', async () => {
    await get('/api/account/pulls?owner=acme&repo=projects-api');
    expect(asked[0].searchParams.get('state')).toBe('open');
    expect(asked[0].searchParams.get('page')).toBe('1');
  });

  it('names the next page as long as there is one, up to 20', async () => {
    answer = () => Response.json(pulls, { headers: { link: NEXT } });
    expect((await list()).body.nextPage).toBe(2);
    expect((await list({ page: 19 })).body.nextPage).toBe(20);
    expect((await list({ page: 20 })).body.nextPage).toBeNull();
  });

  it('adds the newest finished review of each, and whether it is about the newest commit', async () => {
    await saveReview({ target: target(418), at: new Date(Date.now() - 3 * DAY_MS) });
    const newest = await saveReview({ target: target(418, 'Acme/Projects-API'), at: new Date(Date.now() - DAY_MS) });
    const failed = stampRun([...SINGLE_INPUTS, failure()]);
    await saveReview({ target: target(418), events: failed });
    await saveReview({ target: target(417), events: failed });
    await saveReview({ target: target(415, 'acme/web') });
    await saveReview({ target: { kind: 'demo', slug: 'js-jwt-decode' } });

    const { body } = await list();
    const expected = { runId: newest.id, at: newest.createdAt, findings: 2, current: false, linkAlive: true, simulated: false, stoppedEarly: false };
    expect(body.pulls.map(({ number, lastReview }) => [number, lastReview])).toEqual([
      [418, expected],
      [417, null],
      [415, null],
      [409, null],
    ]);
    pulls[0].head.sha = REVIEWED;
    expect(await reviewOf(418)).toEqual({ ...expected, current: true });
  });

  it('says that a review stopped early, or that it was simulated', async () => {
    const stopped = await saveReview({ target: target(418), events: singleRun({ stopReason: 'time_limit' }) });
    expect(await reviewOf(418)).toMatchObject({ runId: stopped.id, simulated: false, stoppedEarly: true });
    const mock = { simulated: true, provider: 'mock', model: 'mock-1' } as const;
    const simulated = await saveReview({ target: target(417), events: singleRun(mock) });
    expect(await reviewOf(417)).toMatchObject({ runId: simulated.id, simulated: true, stoppedEarly: false });
  });

  it('prefers a real review to a newer simulated one', async () => {
    const mock = { simulated: true, provider: 'mock', model: 'mock-1' } as const;
    const at = (days: number) => new Date(Date.now() - days * DAY_MS);
    await saveReview({ target: target(418), at: at(4), events: singleRun() });
    await saveReview({ target: target(418), at: at(3), events: singleRun(mock) });
    const real = await saveReview({ target: target(418), at: at(2) });
    await saveReview({ target: target(418), at: at(1), events: singleRun(mock) });
    expect(await reviewOf(418)).toMatchObject({ runId: real.id, simulated: false });
  });

  it('knows a review whose link has ended, and forgets a deleted one', async () => {
    const old = await saveReview({ target: target(418), at: new Date(Date.now() - 40 * DAY_MS) });
    expect(await reviewOf(418)).toMatchObject({ runId: old.id, linkAlive: false });
    await deleteHistoryRun(routeStore(), accountIdOf(OCTOCAT), old.id);
    expect(await reviewOf(418)).toBeNull();
  });

  it("shows nobody somebody else's review", async () => {
    const run = await saveReview({ target: target(418) });
    const other = await app.signIn(OTHER_USER);
    expect(await reviewOf(418, other)).toBeNull();
    expect(await reviewOf(418)).toMatchObject({ runId: run.id });
  });

  it.each([
    '',
    'owner=acme',
    'owner=acme&repo=..',
    'owner=acme/x&repo=y',
    'owner=acme&repo=a%2Fb',
    'owner=acme&repo=x&state=merged',
    'owner=acme&repo=x&page=0',
    'owner=acme&repo=x&page=21',
    'owner=acme&repo=x&page=1e1',
    'owner=acme&repo=x&page=%201',
    'owner=acme&repo=x&page=-1',
  ])('asks GitHub nothing for ?%s', async (query) => {
    expect(await get(`/api/account/pulls?${query}`)).toEqual({
      status: 400,
      body: { code: 'invalid', error: 'The repository, state or page is not valid.' },
    });
    expect(asked).toEqual([]);
  });

  it.each([
    ['private', { private: true, visibility: 'private' }, 403, 'not_public'],
    ['internal', { visibility: 'internal' }, 403, 'not_public'],
    ['renamed', { full_name: 'acme/other' }, 404, 'not_found'],
  ])('gives nothing of a repository that is %s', async (_, repo, status, code) => {
    pulls.forEach((pull) => Object.assign(pull.base.repo, repo));
    const { body, ...rest } = await list();
    expect(rest.status).toBe(status);
    expect(body).toEqual({ code, error: expect.any(String) });
  });

  it.each([
    [404, {}, 404, 'not_found'],
    [401, {}, 401, 'github_reauth'],
    [429, {}, 503, 'github_limited'],
    [500, {}, 503, 'unavailable'],
  ])('says what is wrong when GitHub answers %i', async (from, headers, status, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answer = () => Response.json({}, { status: from, headers });
    expect(await list()).toMatchObject({ status, body: { code } });
  });
});
