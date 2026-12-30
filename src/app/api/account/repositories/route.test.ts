/** GET /api/account/repositories over a fake GitHub. What the lists of GitHub can hold is tested in `connected.test.ts`. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import userAccess from '@/core/github/__fixtures__/user-access.json';
import { createFixtureFetch, type GitHubFixture } from '@/core/github/fixtures';
import { installAccounts, type TestAccounts } from '@/test/account-fixtures';

import { callRoute, WEBHOOK_ENV } from '../testing';
import { GET } from './route';

let app: TestAccounts;
let cookie: string;
const start = async (env: Record<string, string> = {}) => {
  app = installAccounts({ env });
  cookie = await app.signIn();
  const github = createFixtureFetch(userAccess as GitHubFixture);
  app.github.intercept = (request) => (request.url.includes('/user/installations') ? github(request) : undefined);
};
beforeEach(() => start());
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

const list = () => callRoute(app, GET, { cookie });

describe('GET /api/account/repositories', () => {
  it('lists the public repositories and tells only the number of the others', async () => {
    app.restore();
    await start({ GITHUB_APP_SLUG: 'codereview-ai' });
    const { status, body, text, headers } = await list();
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('private, no-store');
    expect(body).toMatchObject({
      repositories: [{ owner: 'acme', name: 'projects-api' }, { name: 'web' }, { owner: 'mira-k', name: 'dotfiles' }],
      hiddenPrivate: 2,
      truncated: false,
      installations: [{ account: 'acme' }, { account: 'mira-k', selectedOnly: true }, { account: 'oldcorp', suspended: true }],
      installUrl: 'https://github.com/apps/codereview-ai/installations/new',
    });
    expect(text).not.toMatch(/billing-secrets|handbook|Never show/);
  });

  it('says whether the App also reviews pull requests by itself', async () => {
    expect((await list()).body.automaticReviews).toBe(false);
    app.restore();
    await start(WEBHOOK_ENV);
    const { body, text } = await list();
    expect(body.automaticReviews).toBe(true);
    for (const secret of Object.values(WEBHOOK_ENV)) expect(text).not.toContain(secret);
  });

  it('has no address of the App without its name', async () => {
    expect((await list()).body.installUrl).toBeNull();
  });

  it('asks with the token of the person, not with the one of the server', async () => {
    app.restore();
    await start({ GITHUB_TOKEN: `ghp_${'q1W2'.repeat(9)}` });
    const { intercept } = app.github;
    const used = new Set<string | null>();
    app.github.intercept = (request) => {
      if (request.url.includes('/user/installations')) used.add(request.headers.get('authorization'));
      return intercept?.(request);
    };
    expect((await list()).status).toBe(200);
    expect([...used]).toEqual([`token ${app.github.tokens[0].accessToken}`]);
  });

  it.each([
    ['the sign-in at GitHub has ended', { status: 401 }, 401, 'github_reauth'],
    ['GitHub limits requests', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }, 503, 'github_limited'],
    ['GitHub is down', { status: 502 }, 503, 'unavailable'],
  ])('says so when %s', async (_, answer, status, code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    app.github.intercept = (request) =>
      request.url.includes('/user/installations') ? Response.json({ message: 'PRIVATE-NAME' }, answer) : undefined;
    const result = await list();
    expect(result).toMatchObject({ status, body: { code } });
    expect(result.text + log.mock.calls.join()).not.toContain('PRIVATE-NAME');
  });
});
