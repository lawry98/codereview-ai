/**
 * What somebody notes on a review stays with them. Everything that anybody with the link can get is asked for before and
 * after, also with the cookie of the owner, and has to be the same to the last byte.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { GET as getSharedRun } from '@/app/api/runs/[id]/route';
import { POST as mcp } from '@/app/api/mcp/route';
import RunPage, { generateMetadata } from '@/app/r/[id]/page';
import { runKey } from '@/core';
import { installAccounts, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';

import { GET as getHistory } from '../../history/route';
import { accountIdOf, callRoute, OTHER_USER, routeStore, saveReview } from '../../testing';
import { POST as postComment } from './findings/[finding]/comments/route';
import { PUT as putStatus } from './findings/[finding]/status/route';
import { GET as getRun } from './route';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('Not found.');
  },
  usePathname: () => '/r/x',
  useRouter: () => ({ replace: () => undefined }),
}));

let app: TestAccounts;
beforeEach(() => {
  app = installAccounts();
});
afterEach(() => app.restore());

/** Every way to look at a run that has nothing to do with accounts. */
async function publicViews(id: string, cookie?: string): Promise<Record<string, string>> {
  const page = { params: Promise.resolve({ id }), searchParams: Promise.resolve({}) };
  const element = await RunPage(page);
  const shared = await getSharedRun(app.request(`/api/runs/${id}`, { cookie }), page);
  const tool = await mcp(
    app.request('/api/mcp', {
      method: 'POST',
      cookie,
      headers: { accept: 'application/json, text/event-stream' },
      json: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_run', arguments: { id } } },
    }),
  );
  return {
    'GET /api/runs': `${JSON.stringify([...shared.headers])}${await shared.text()}`,
    'the HTML of /r': renderToStaticMarkup(element),
    // What Next.js sends along for the browser code.
    'the data of /r': JSON.stringify(element.props),
    'title and tags of /r': JSON.stringify(await generateMetadata(page)),
    'get_run of MCP': await tool.text(),
    'what is stored': JSON.stringify(await routeStore().get(runKey(id))),
  };
}

it('shows no status, comment, account or history on a share link', async () => {
  const cookie = await app.signIn();
  const { id } = await saveReview();
  const before = await publicViews(id);
  // They do show the review.
  for (const [name, view] of Object.entries(before)) {
    expect(view, name).toContain(name.startsWith('title') ? 'acme/projects-api#42' : 'jwt.decode');
  }

  const status = await callRoute(
    app, putStatus, { method: 'PUT', cookie, json: { status: 'dismissed' } }, { id, finding: 'f1' },
  );
  const comment = await callRoute(
    app, postComment, { method: 'POST', cookie, json: { text: 'Zebra-stripes note' } }, { id, finding: 'f4' },
  );
  expect([status.status, comment.status]).toEqual([200, 201]);
  expect((await callRoute(app, getRun, { cookie }, { id })).text).toContain('Zebra-stripes note');

  const stranger = await app.signIn(OTHER_USER);
  for (const as of [undefined, stranger, cookie]) {
    const views = await publicViews(id, as);
    expect(views).toEqual(before);
    for (const [name, view] of Object.entries(views)) {
      for (const secret of ['Zebra', 'dismissed', OCTOCAT.login, accountIdOf(OCTOCAT), comment.body.id]) {
        expect(view, `${secret} in ${name}`).not.toContain(secret);
      }
    }
  }
});

it('gives private answers to nobody but the owner, and lets nothing in between keep them', async () => {
  const cookie = await app.signIn();
  const { id } = await saveReview();
  await callRoute(app, postComment, { method: 'POST', cookie, json: { text: 'Zebra' } }, { id, finding: 'f4' });
  for (const [handler, params] of [[getRun, { id }], [getHistory, {}]] as const) {
    const { headers } = await callRoute(app, handler, { cookie }, params);
    expect(headers.get('cache-control')).toBe('private, no-store');
    expect(headers.get('vary')).toBe('Cookie');
    expect(headers.get('access-control-allow-origin')).toBeNull();
    expect((await callRoute(app, handler, {}, params)).text).not.toMatch(/Zebra|acme/);
  }
});
