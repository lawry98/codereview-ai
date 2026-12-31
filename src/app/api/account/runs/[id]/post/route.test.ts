/**
 * POST /api/account/runs/[id]/post/preview and .../post, as the browser uses them: fake GitHub, fake Upstash, a real
 * sign-in. Every answer of GitHub and every race is tested in `posting.test.ts`, every hostile text in
 * `user-review.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { accountPreviewKey, accountTriageKey, deleteHistoryRun, endAllSessions, readRunNotes } from '@/core';
import { createFakeUserApi, type FakeUserApi, type PostedJson } from '@/core/github/__fixtures__/user-api';
import type { RunRecording } from '@/core/runs/recording';
import type { PostPreviewBody } from '@/lib/account-protocol';
import { installAccounts, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';
import { reviewedSource } from '@/test/run-fixtures';

import { accountIdOf, callRoute, OTHER_USER, privateKeys, routeStore, saveReview, WEBHOOK_ENV, watchStore, writes } from '../../../testing';
import { POST as PREVIEW } from './preview/route';
import { POST } from './route';

const ME = accountIdOf(OCTOCAT);
const URL_OF_REVIEW = 'https://github.com/acme/projects-api/pull/42#pullrequestreview-1000';

let app: TestAccounts;
let api: FakeUserApi;
let cookie: string;
let run: RunRecording;

async function start(env: Record<string, string> = {}) {
  app = installAccounts({ env });
  api = createFakeUserApi({
    userOf: (request) => {
      const token = request.headers.get('authorization')?.replace(/^token /, '');
      return app.github.liveTokens().find((live) => live.accessToken === token)?.user ?? null;
    },
    headSha: reviewedSource().headSha,
    files: reviewedSource().files,
  });
  app.github.intercept = (request) => api.answer(request);
  cookie = await app.signIn();
  run = await saveReview();
}
beforeEach(() => start());
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

const send = (handler: typeof POST, json: unknown, { id = run.id, as = cookie } = {}) =>
  callRoute(app, handler, { method: 'POST', cookie: as, json }, { id });
const preview = (json: object = {}, options?: { id?: string; as?: string }) =>
  send(PREVIEW, { findingIds: ['f1', 'f4'], placement: 'inline', ...json }, options);
const post = ({ previewId, contentHash }: PostPreviewBody, options?: { id?: string; as?: string }) =>
  send(POST, { previewId, contentHash }, options);

describe('the way to a posted review', () => {
  it('shows the exact text, then posts that and nothing else', async () => {
    const before = Date.now();
    const shown = await preview();
    expect(shown.status).toBe(200);
    const body = shown.body as PostPreviewBody;
    expect(body).toEqual({
      previewId: expect.stringMatching(/^[\w-]{22}$/),
      contentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      expiresAt: expect.any(String),
      login: 'octocat',
      pullRequest: 'acme/projects-api#42',
      url: 'https://github.com/acme/projects-api/pull/42',
      body: expect.stringContaining('2 findings, selected by the person posting this.'),
      comments: [
        { path: 'src/middleware/auth.js', startLine: 23, line: 28, body: expect.stringContaining('**Critical - Security**') },
        { path: 'src/routes/projects.js', startLine: 9, line: 12, body: expect.stringContaining('parseId accepts') },
      ],
    });
    expect(Math.abs(Date.parse(body.expiresAt) - before - 15 * 60_000)).toBeLessThan(10_000);
    expect(api.posts).toEqual([]);

    const posted = await post(body);
    expect(posted).toMatchObject({ status: 201, body: { url: URL_OF_REVIEW, inlineCount: 2, bodyCount: 0 } });
    // Every text that arrived is one that was shown, unchanged, in the same place.
    const arrived = JSON.parse(api.posts[0]) as PostedJson;
    expect(arrived.event).toBe('COMMENT');
    expect(arrived.body).toBe(body.body);
    expect(
      arrived.comments?.map((comment) => ({
        path: comment.path,
        line: comment.line,
        startLine: comment.start_line ?? null,
        body: comment.body,
      })),
    ).toEqual(body.comments);

    // The notes say so at once, and there is no second time.
    const notes = await readRunNotes(routeStore(), { accountId: ME, runId: run.id });
    expect(notes?.notes.f1.posted).toEqual({ url: URL_OF_REVIEW, unconfirmed: false });
    expect(await post(body)).toMatchObject({ status: 410, body: { code: 'preview_expired' } });
    expect(await preview()).toMatchObject({ status: 409, body: { code: 'already_posted' } });
    expect(api.posts).toHaveLength(1);
  });

  it('gives somebody else nothing, whatever they know', async () => {
    const { body } = await preview();
    const other = await app.signIn(OTHER_USER);
    expect(await preview({}, { as: other })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await post(body, { as: other })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    // Not with a review of their own either.
    const own = await saveReview({ user: OTHER_USER });
    expect(await post(body, { as: other, id: own.id })).toMatchObject({ status: 410 });
    expect(await post(body, { id: own.id })).toMatchObject({ status: 404 });
    expect(api.posts).toEqual([]);
  });

  it.each([
    [PREVIEW, {}],
    [PREVIEW, { findingIds: 'f1', placement: 'inline' }],
    [PREVIEW, { findingIds: [1], placement: 'inline' }],
    [PREVIEW, { findingIds: ['f1'], placement: 'suggestion' }],
    [PREVIEW, { findingIds: ['f1'], placement: 'inline', event: 'APPROVE' }],
    [PREVIEW, { findingIds: ['f1'], placement: 'inline', body: 'my own text' }],
    [POST, {}],
    [POST, { previewId: 'x', contentHash: 'y', body: 'my own text' }],
    [POST, { previewId: null, contentHash: null }],
  ])('takes no other input (%#)', async (handler, json) => {
    expect(await send(handler, json)).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(api.posts).toEqual([]);
  });

  it('says what is wrong with the choice', async () => {
    const { status, body } = await preview({ findingIds: ['f1', 'f77'] });
    expect({ status, body }).toEqual({ status: 400, body: { code: 'invalid', error: 'Choose findings of this review.' } });
  });
});

describe('refusals', () => {
  it('says where to install the App', async () => {
    api.installations = [];
    const error = 'The GitHub App is not installed on this repository.';
    expect(await preview()).toMatchObject({
      status: 403,
      body: { code: 'not_installed', error, installUrl: null, automaticReviews: false },
    });
    app.restore();
    await start({ GITHUB_APP_SLUG: 'codereview-ai', ...WEBHOOK_ENV });
    api.installations = [];
    const { body, headers } = await preview();
    expect(body).toEqual({
      code: 'not_installed',
      error,
      installUrl: 'https://github.com/apps/codereview-ai/installations/new',
      automaticReviews: true,
    });
    expect(headers.get('cache-control')).toBe('private, no-store');
  });

  it('names the new place of a public repository, and never that of another one', async () => {
    const shown = await preview();
    api.pull.base.repo.full_name = 'newcorp/projects-api';
    expect(await preview()).toMatchObject({ status: 409, body: { code: 'moved', movedTo: 'newcorp/projects-api' } });
    api.pull.base.repo = { full_name: 'newcorp/top-secret', private: true, visibility: 'private' };
    for (const { status, text, body } of [await preview(), await post(shown.body)]) {
      expect({ status, code: body.code }).toEqual({ status: 403, code: 'not_public' });
      expect(text).not.toContain('top-secret');
    }
    expect(api.posts).toEqual([]);
  });

  it.each([
    [307, 409, { code: 'moved', movedTo: null }],
    [401, 401, { code: 'github_reauth' }],
    [403, 403, { code: 'cannot_post', error: 'GitHub does not let you review this pull request.' }],
    [422, 409, { code: 'positions_rejected' }],
    [429, 503, { code: 'github_limited' }],
    [500, 502, { code: 'post_unknown' }],
  ])('passes on what GitHub made of the post: %i', async (from, status, body) => {
    const shown = await preview();
    api.onPost = () => Response.json({ message: 'ANSWER-OF-GITHUB' }, { status: from });
    const result = await post(shown.body);
    expect(result).toMatchObject({ status, body });
    expect(result.text).not.toContain('ANSWER-OF-GITHUB');
  });

  it('posts ten times in ten minutes at most, and says when it goes on', async () => {
    const nothing = { previewId: 'A'.repeat(22), contentHash: '0'.repeat(64) };
    for (let count = 0; count < 10; count += 1) expect((await send(POST, nothing)).status).toBe(410);
    const { status, body, headers } = await send(POST, nothing);
    expect({ status, code: body.code }).toEqual({ status: 429, code: 'rate_limited' });
    expect(Number(headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await preview()).status).toBe(200);
  });
});

describe('a request that is under way while something is deleted', () => {
  it.each([
    ['the review', () => deleteHistoryRun(routeStore(), ME, run.id)],
    ['all sessions', () => endAllSessions(routeStore(), ME)],
  ])('keeps no preview when %s went meanwhile', async (_, remove) => {
    const watch = watchStore(app);
    watch.after(writes(accountPreviewKey(ME, run.id)), remove);
    expect(await preview()).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(watch.hasActed()).toBe(true);
    expect(privateKeys(app)).not.toContain(accountPreviewKey(ME, run.id));
  });

  it('posts nothing when the review went right after its findings were marked', async () => {
    const shown = await preview();
    const watch = watchStore(app);
    watch.after(writes(accountTriageKey(ME, run.id)), () => deleteHistoryRun(routeStore(), ME, run.id));
    expect(await post(shown.body)).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(watch.hasActed()).toBe(true);
    expect(api.posts).toEqual([]);
    expect(privateKeys(app).join()).not.toMatch(/triage|preview|post-lock/);
  });
});

it('writes nothing that is private into the log when the store fails', async () => {
  const written: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void written.push(args.map(String).join(' ')));
  }
  const watch = watchStore(app);
  watch.fail(writes(accountPreviewKey(ME, run.id)));
  expect(await preview()).toMatchObject({ status: 503, body: { code: 'unavailable' } });
  expect(written).toHaveLength(1);
  const { accessToken } = app.github.tokens[0];
  for (const text of [accessToken, app.secrets.sessionSecret, 'requireUser', 'preview']) expect(written.join()).not.toContain(text);
});
