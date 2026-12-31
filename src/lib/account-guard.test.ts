import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  ACCOUNT_LIMITS,
  accountRunsKey,
  createShareId,
  deriveAccountKeys,
  endAllSessions,
  getConfig,
  getStore,
  type HistoryEntry,
  randomId,
  rateCounterKey,
  SourceError,
} from '@/core';
import { installAccounts, nextCookies, OCTOCAT, type TestAccounts } from '@/test/account-fixtures';

import {
  accountDone,
  accountError,
  accountJson,
  accountRoute,
  accountTokenError,
  completeSignIn,
  isGuardedRoute,
  optionalAccount,
  readPageAccess,
  safeReturnTo,
  sessionRoute,
  signedOutCookies,
  startSignIn,
} from './account-guard';
import {
  ACCOUNT_ERRORS,
  type AccountErrorCode,
  SESSION_ENDPOINT,
  SIGN_IN_ENDPOINT,
} from './account-protocol';

const ORIGIN = 'https://reviews.example.com';
const ME = String(OCTOCAT.id);
const OTHER = { id: 42, login: 'somebody' };

let app: TestAccounts;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-29T12:00:00.000Z'), toFake: ['Date'] });
  app = installAccounts({ origin: ORIGIN });
});
afterEach(() => {
  app.restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const silence = () => vi.spyOn(console, 'error').mockImplementation(() => {});

async function expectRefusal(response: Response, code: AccountErrorCode, error?: string) {
  const { status, message } = ACCOUNT_ERRORS[code];
  expect({ status: response.status, body: await response.json() }).toEqual({
    status,
    body: { error: error ?? message, code },
  });
  expectPrivate(response);
}

function expectPrivate(response: Response) {
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('vary')).toBe('Cookie');
}

function entryOf(runId: string, overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    v: 1,
    runId,
    createdAt: '2026-12-29T11:00:00.000Z',
    expiresAt: '2027-01-28T11:00:00.000Z',
    target: { kind: 'github_pr', owner: 'acme', repo: 'api', number: 7 },
    label: 'acme/api#7',
    title: null,
    status: 'done',
    simulated: true,
    provider: 'mock',
    model: 'mock',
    mode: 'single-agent',
    score: 7,
    critical: 0,
    warning: 2,
    info: 0,
    findingIds: ['f1', 'f3'],
    durationMs: 1000,
    costUsd: null,
    headSha: null,
    ...overrides,
  };
}

async function addRun(accountId = ME): Promise<string> {
  const runId = createShareId();
  await getStore().hashSet(accountRunsKey(accountId), runId, entryOf(runId), { ttlSeconds: 1000 });
  return runId;
}

describe('accountRoute', () => {
  const read = vi.fn();
  const write = vi.fn();
  const { GET } = accountRoute('GET', { bucket: 'read' }, async ({ ctx }) => {
    read(ctx);
    return accountJson({ login: ctx.session.login });
  });
  const { PUT } = accountRoute(
    'PUT',
    { bucket: 'write', body: { status: z.enum(['open', 'done'], { error: 'Choose open or done.' }), note: z.string().optional() } },
    async ({ body }) => {
      write(body);
      return accountJson(body, { status: 201 });
    },
  );
  const put = (options: Parameters<TestAccounts['request']>[1] = {}) =>
    app.request('/api/account/x', { method: 'PUT', json: { status: 'open' }, ...options });
  beforeEach(() => {
    read.mockClear();
    write.mockClear();
  });

  it('hands the account to the handler, and the answer is private', async () => {
    const cookie = await app.signIn();
    const response = await GET(app.request('/api/account/x', { cookie }));
    expect(await response.json()).toEqual({ login: 'octocat' });
    expectPrivate(response);
    expect(read.mock.lastCall?.[0]).toMatchObject({ origin: ORIGIN, session: { accountId: ME, login: 'octocat' } });

    const changed = await PUT(put({ cookie }));
    expect(changed.status).toBe(201);
    expect(await changed.json()).toEqual({ status: 'open' });
  });

  it('answers HEAD like GET, and no other method', async () => {
    const cookie = await app.signIn();
    expect((await GET(app.request('/api/account/x', { cookie, method: 'HEAD', origin: null }))).status).toBe(200);
    await expectRefusal(await GET(app.request('/api/account/x', { cookie, method: 'POST' })), 'not_found');
    await expectRefusal(await PUT(app.request('/api/account/x', { cookie })), 'not_found');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not exist while accounts are off, whoever asks', async () => {
    const cookie = await app.signIn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const name of ['GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'SESSION_SECRET', 'PUBLIC_BASE_URL']) {
      vi.stubEnv(name, '');
      await expectRefusal(await GET(app.request('/api/account/x', { cookie })), 'not_found');
      await expectRefusal(await PUT(put({ cookie, origin: 'https://evil.example' })), 'not_found');
      app.restore();
      app = installAccounts({ origin: ORIGIN });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses a change without our own Origin before it looks at anything else', async () => {
    const cookie = await app.signIn();
    app.upstash.commands.length = 0;
    for (const origin of [
      null,
      '',
      'null',
      'https://evil.example',
      'http://reviews.example.com',
      'https://reviews.example.com:8443',
      'https://reviews.example.com.evil.example',
      'https://sub.reviews.example.com',
      `${ORIGIN}, https://evil.example`,
      `${ORIGIN}/`,
      ORIGIN.toUpperCase(),
    ]) {
      await expectRefusal(await PUT(put({ cookie, origin })), 'bad_origin');
      await expectRefusal(await PUT(put({ origin })), 'bad_origin');
    }
    expect(app.upstash.commands).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });

  it('goes by the configured address, not by what the request says about itself', async () => {
    const cookie = await app.signIn();
    const request = new Request('https://evil.example/api/account/x', {
      method: 'PUT',
      headers: {
        cookie,
        origin: 'https://evil.example',
        host: 'evil.example',
        'x-forwarded-host': 'evil.example',
        'content-type': 'application/json',
      },
      body: '{"status":"open"}',
    });
    await expectRefusal(await PUT(request), 'bad_origin');
  });

  it('refuses everybody without a valid session, and a forged cookie costs nothing', async () => {
    const cookie = await app.signIn();
    app.upstash.commands.length = 0;
    const value = cookie.split('__Host-cr_session=')[1].split(';')[0];
    for (const wrong of [
      undefined,
      'cr_signed_in=1',
      `cr_session=${value}`,
      `__Host-cr_session=${'A'.repeat(43)}.${'B'.repeat(43)}`,
      // Two of one name: a neighbour can have set one of them.
      `__Host-cr_session=${value}; __Host-cr_session=${value}`,
      `__Host-cr_session=x; ${cookie}`,
      `${cookie}; filler=${'x'.repeat(17_000)}`,
    ]) {
      await expectRefusal(await GET(app.request('/api/account/x', { cookie: wrong })), 'signed_out');
      await expectRefusal(await PUT(put({ cookie: wrong })), 'signed_out');
    }
    expect(app.upstash.commands).toEqual([]);

    await endAllSessions(getStore(), ME);
    await expectRefusal(await GET(app.request('/api/account/x', { cookie })), 'signed_out');
    expect(read).not.toHaveBeenCalled();
  });

  it('counts per account and says when to come back', async () => {
    const cookie = await app.signIn();
    const other = await app.signIn(OTHER);
    expect((await GET(app.request('/x', { cookie }))).status).toBe(200);
    // All but one of the others have been here meanwhile.
    const counter = rateCounterKey('read', ME, Math.floor(Date.now() / 600_000));
    expect(await getStore().get(counter)).toBe(1);
    await getStore().set(counter, ACCOUNT_LIMITS.read[0].max - 1, { ttlSeconds: 1200 });
    expect((await GET(app.request('/x', { cookie }))).status).toBe(200);
    vi.setSystemTime(new Date('2026-12-29T12:04:00.000Z'));
    const refused = await GET(app.request('/x', { cookie }));
    expect(refused.headers.get('retry-after')).toBe('360');
    await expectRefusal(refused, 'rate_limited');
    expect(read).toHaveBeenCalledTimes(2);
    // Another bucket, another account, another window.
    expect((await PUT(put({ cookie }))).status).toBe(201);
    expect((await GET(app.request('/x', { cookie: other }))).status).toBe(200);
    vi.setSystemTime(new Date('2026-12-29T12:10:00.000Z'));
    expect((await GET(app.request('/x', { cookie }))).status).toBe(200);
  });

  it('checks the body last, and lets no unknown field through', async () => {
    const cookie = await app.signIn();
    const send = (body: string, contentType = 'application/json') =>
      PUT(
        new Request(`${ORIGIN}/api/account/x`, {
          method: 'PUT',
          headers: { cookie, origin: ORIGIN, 'content-type': contentType },
          body,
        }),
      );
    await expectRefusal(await send('{"status":"open"}', 'text/plain'), 'invalid', 'Content-Type must be application/json');
    await expectRefusal(await send('{'), 'invalid', 'Request body must be valid JSON');
    await expectRefusal(await send('[]'), 'invalid', 'Request body must be a JSON object');
    await expectRefusal(await send(`{"note":"${'x'.repeat(16_384)}"}`), 'invalid', 'Request body is too large');
    await expectRefusal(await send('{"status":"closed"}'), 'invalid', 'Choose open or done.');
    await expectRefusal(await send('{"status":"open","note":7}'), 'invalid', 'The field "note" is missing or not valid.');
    const unknown = 'The request has a field that does not belong there.';
    await expectRefusal(await send('{"status":"open","accountId":"42"}'), 'invalid', unknown);
    await expectRefusal(await send('{"status":"open","__proto__":{"note":"x"}}'), 'invalid', unknown);
    expect(write).not.toHaveBeenCalled();
  });

  it('turns every failure of a handler into a fixed text', async () => {
    const cookie = await app.signIn();
    const error = silence();
    const fail = (problem: unknown) =>
      accountRoute('GET', { bucket: 'read' }, async () => {
        throw problem;
      }).GET(app.request('/x', { cookie }));
    await expectRefusal(await fail(new Error('command was: ["SET","sess:abc","secret"]')), 'unavailable');
    await expectRefusal(await fail('text'), 'unavailable');
    await expectRefusal(await fail(new SourceError('unavailable')), 'unavailable');
    expect(error.mock.calls).toEqual([
      ['An account request failed:', 'Error'],
      ['An account request failed:', 'unknown'],
      ['An account request failed:', 'source_unavailable'],
    ]);
    await expectRefusal(await fail(new SourceError('rate_limit')), 'github_limited');
  });

  it('fails closed when the store or the configuration does', async () => {
    const cookie = await app.signIn();
    silence();
    vi.stubGlobal('fetch', async () => Response.json({ error: 'ERR down' }, { status: 400 }));
    await expectRefusal(await GET(app.request('/x', { cookie })), 'unavailable');
    await expectRefusal(await PUT(put({ cookie })), 'unavailable');
    vi.stubEnv('AI_PROVIDER', 'nonsense');
    await expectRefusal(await GET(app.request('/x', { cookie })), 'unavailable');
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('makes an answer private even when the handler built it alone', async () => {
    const cookie = await app.signIn();
    const { DELETE } = accountRoute('DELETE', { bucket: 'write', body: null }, async () => {
      const headers = new Headers({ 'Cache-Control': 'public, max-age=60', 'X-Own': '1' });
      headers.append('Set-Cookie', 'a=1');
      headers.append('Set-Cookie', 'b=2');
      return new Response('text', { status: 202, headers });
    });
    const response = await DELETE(app.request('/x', { method: 'DELETE', cookie }));
    expectPrivate(response);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('text');
    expect(response.headers.get('x-own')).toBe('1');
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });

  it('hands over query and signal', async () => {
    const cookie = await app.signIn();
    const seen = vi.fn();
    const route = accountRoute('GET', { bucket: 'github' }, async ({ query, signal }) => {
      seen(query.get('page'), signal.aborted);
      return accountDone();
    });
    expect((await route.GET(app.request('/x?page=2', { cookie }))).status).toBe(204);
    expect(seen).toHaveBeenCalledWith('2', false);
  });

  it('keeps the secrets of the server out of a context that is printed or sent', async () => {
    const cookie = await app.signIn();
    await GET(app.request('/x', { cookie }));
    const ctx = read.mock.lastCall?.[0];
    expect(ctx.config.accounts.clientSecret).toBe(app.secrets.clientSecret);
    const shown = JSON.stringify(ctx) + JSON.stringify({ ...ctx }) + inspect(ctx, { depth: 9 });
    for (const secret of [...Object.values(app.secrets), app.upstash.token]) expect(shown).not.toContain(secret);
  });
});

describe('accountRoute with a review in the address', () => {
  const handle = vi.fn();
  const { DELETE } = accountRoute(
    'DELETE',
    { bucket: 'write', params: { id: 'run', findingId: 'finding', commentId: 'comment' }, body: null },
    async ({ params, run }) => {
      handle(params, run.runId);
      return accountDone();
    },
  );
  const call = (cookie: string, params: Record<string, string | string[]>) =>
    DELETE(app.request('/x', { method: 'DELETE', cookie }), { params: Promise.resolve(params) });
  beforeEach(() => handle.mockClear());

  it('hands over the person\'s own review', async () => {
    const cookie = await app.signIn();
    const id = await addRun();
    const params = { id, findingId: 'f3', commentId: randomId() };
    expect((await call(cookie, params)).status).toBe(204);
    expect(handle).toHaveBeenCalledWith(params, id);
  });

  it('gives one and the same answer for foreign, unknown, malformed and left-out things', async () => {
    const cookie = await app.signIn();
    const mine = await addRun();
    const foreign = await addRun(String(OTHER.id));
    const broken = createShareId();
    await getStore().hashSet(accountRunsKey(ME), broken, { v: 9 }, { ttlSeconds: 1000 });
    const moved = createShareId();
    await getStore().hashSet(accountRunsKey(ME), moved, entryOf(mine), { ttlSeconds: 1000 });
    const commentId = randomId();
    const wrong: Record<string, string | string[]>[] = [
      { id: foreign, findingId: 'f1', commentId },
      { id: createShareId(), findingId: 'f1', commentId },
      { id: broken, findingId: 'f1', commentId },
      { id: moved, findingId: 'f1', commentId },
      { id: '__proto__', findingId: 'f1', commentId },
      { id: `../${mine}`, findingId: 'f1', commentId },
      { id: [mine], findingId: 'f1', commentId },
      // A finding that was left out of the review, and none at all.
      { id: mine, findingId: 'f2', commentId },
      { id: mine, findingId: 'f1:c', commentId },
      { id: mine, findingId: 'f1', commentId: 'x' },
      { id: mine, findingId: 'f1', commentId: `${commentId}:` },
      { id: mine, findingId: 'f1' },
      {},
    ];
    const answers = new Set<string>();
    for (const params of wrong) {
      const response = await call(cookie, params);
      answers.add(JSON.stringify([response.status, [...response.headers], await response.text()]));
    }
    expect(answers.size).toBe(1);
    await expectRefusal(await call(cookie, {}), 'not_found');
    await expectRefusal(await DELETE(app.request('/x', { method: 'DELETE', cookie })), 'not_found');
    expect(handle).not.toHaveBeenCalled();
  });

  it('lets a route look at a review that may not be theirs, but only as null', async () => {
    const cookie = await app.signIn();
    const { GET } = accountRoute('GET', { bucket: 'read', params: { id: 'optional-run' } }, async ({ run }) =>
      accountJson({ owned: run !== null }),
    );
    const ask = async (id: string) =>
      (await GET(app.request('/x', { cookie }), { params: Promise.resolve({ id }) })).json();
    expect(await ask(await addRun())).toEqual({ owned: true });
    expect(await ask(await addRun(String(OTHER.id)))).toEqual({ owned: false });
    expect(await ask(createShareId())).toEqual({ owned: false });
    expect(await ask('no id')).toMatchObject({ code: 'not_found' });
  });

  it('checks whose review it is before it reads the body', async () => {
    const cookie = await app.signIn();
    const { PUT } = accountRoute('PUT', { bucket: 'write', params: { id: 'run' }, body: { a: z.string() } }, async () =>
      accountDone(),
    );
    const request = app.request('/x', { method: 'PUT', cookie, json: {} });
    await expectRefusal(await PUT(request, { params: Promise.resolve({ id: createShareId() }) }), 'not_found');
    expect(request.bodyUsed).toBe(false);
  });
});

describe('misuse of accountRoute', () => {
  it('does not compile', () => {
    const answer = async () => accountDone();
    expect(() => {
      // @ts-expect-error A change needs `body`, if only to say that there is none.
      accountRoute('POST', { bucket: 'write' }, answer);
      // @ts-expect-error A change does not count as a read.
      accountRoute('POST', { bucket: 'read', body: null }, answer);
      // @ts-expect-error A read has no body.
      accountRoute('GET', { bucket: 'read', body: { a: z.string() } }, answer);
      // @ts-expect-error Nobody may leave the limit out.
      accountRoute('GET', {}, answer);
      // @ts-expect-error A handler for GET cannot be exported as POST, where it would have been checked as a read.
      const { POST } = accountRoute('GET', { bucket: 'read' }, answer);
      // @ts-expect-error A review that may not be theirs has to be looked at first.
      accountRoute('GET', { bucket: 'read', params: { id: 'optional-run' } }, async ({ run }) => accountJson(run.label));
      // @ts-expect-error Only named parts of the address are checked, so only those are there.
      accountRoute('GET', { bucket: 'read', params: { id: 'run' } }, async ({ params }) => accountJson(params.runId));
      // @ts-expect-error Without a run in the address there is none.
      accountRoute('GET', { bucket: 'read' }, async ({ run }) => accountJson(run.label));
      return POST;
    }).not.toThrow();
  });

  it('does not start with a finding that has no run', () => {
    expect(() => accountRoute('GET', { bucket: 'read', params: { f: 'finding' } }, async () => accountDone())).toThrow(TypeError);
  });

  it('is told apart from handlers made elsewhere', () => {
    const { GET } = accountRoute('GET', { bucket: 'read' }, async () => accountDone());
    const session = sessionRoute(async () => ({ login: 'x', github: 'connected', reviewMode: 'single-agent' }));
    for (const handler of [GET, session.GET, startSignIn, completeSignIn]) expect(isGuardedRoute(handler)).toBe(true);
    for (const handler of [async () => new Response(), undefined, null, 'GET']) expect(isGuardedRoute(handler)).toBe(false);
  });
});

describe('signing in', () => {
  const start = (returnTo: string | null, headers: Record<string, string> = {}) =>
    startSignIn(
      new Request(ORIGIN + SIGN_IN_ENDPOINT, {
        method: 'POST',
        headers: { origin: ORIGIN, 'x-forwarded-for': '203.0.113.7', ...headers },
        body: returnTo === null ? undefined : new URLSearchParams({ returnTo }),
      }),
    );
  const come = (callback: string, cookie: string) => {
    const { pathname, search } = new URL(callback);
    return completeSignIn(app.request(pathname + search, { cookie }));
  };
  const locationOf = (response: Response) => response.headers.get('location') ?? '';
  const CLEARED = '__Host-cr_oauth=; Path=/; SameSite=Lax; Max-Age=0; HttpOnly; Secure';

  it('leads to GitHub and back to where it began', async () => {
    const started = await start('/reviews?period=5w#list');
    expect(started.status).toBe(303);
    expectPrivate(started);
    expect(started.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-cr_oauth=v1\.[\w.-]+; Path=\/; SameSite=Lax; Max-Age=600; HttpOnly; Secure$/),
    ]);
    const target = new URL(locationOf(started));
    expect(target.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/github/callback`);
    // Starting costs the store nothing but the counter, which has no address in it.
    expect(app.upstash.keys()).toEqual([expect.stringMatching(/^rl:sign-in:[\w-]{43}:\d+$/)]);

    const finished = await come(app.github.approve(target.href), nextCookies(started));
    expect(finished.status).toBe(303);
    expectPrivate(finished);
    expect(locationOf(finished)).toBe(`${ORIGIN}/reviews?period=5w#list`);
    expect(finished.headers.getSetCookie()).toEqual([
      expect.stringMatching(
        /^__Host-cr_session=[\w-]{43}\.[\w-]{43}; Path=\/; SameSite=Lax; Max-Age=2592000; HttpOnly; Secure$/,
      ),
      'cr_signed_in=1; Path=/; SameSite=Lax; Max-Age=2592000; Secure',
      CLEARED,
    ]);
    expect(finished.headers.getSetCookie().join()).not.toMatch(/domain/i);
  });

  it('uses names without a prefix, and no Secure, on this computer', async () => {
    app.restore();
    app = installAccounts({ origin: 'http://localhost:3000', env: { NODE_ENV: 'development', PUBLIC_BASE_URL: '' } });
    const cookie = await app.signIn();
    expect(cookie).toMatch(/^cr_session=[\w.-]+; cr_signed_in=1$/);
    expect(signedOutCookies(app.origin)).toEqual([
      'cr_session=; Path=/; SameSite=Lax; Max-Age=0; HttpOnly',
      'cr_signed_in=; Path=/; SameSite=Lax; Max-Age=0',
    ]);
    const { GET } = accountRoute('GET', { bucket: 'read' }, async () => accountDone());
    expect((await GET(app.request('/x', { cookie }))).status).toBe(204);
  });

  it('needs our own Origin and POST to start', async () => {
    for (const origin of ['null', 'https://evil.example']) await expectRefusal(await start('/', { origin }), 'bad_origin');
    await expectRefusal(await startSignIn(app.request(SIGN_IN_ENDPOINT, { method: 'POST', origin: null })), 'bad_origin');
    await expectRefusal(await startSignIn(app.request(SIGN_IN_ENDPOINT)), 'not_found');
    expect(app.upstash.commands).toEqual([]);
  });

  it('does not finish in a browser that did not begin', async () => {
    const attacker = await start('/');
    const callback = app.github.approve(locationOf(attacker));
    const victim = await start('/pulls');
    const attackersCookie = nextCookies(attacker);
    for (const [cookie, reason, returnTo] of [
      ['', 'expired', '/'],
      [nextCookies(victim), 'failed', '/pulls'],
      // The attacker's cookie, planted next to the victim's own.
      [`${attackersCookie}; ${nextCookies(victim)}`, 'expired', '/'],
      // Planted without the prefix, which a neighbour could do.
      [attackersCookie.replace('__Host-', ''), 'expired', '/'],
    ]) {
      const response = await come(callback, cookie);
      expect(response.status).toBe(303);
      expect(locationOf(response)).toBe(`${ORIGIN}/sign-in?${new URLSearchParams({ reason, returnTo })}`);
      expect(response.headers.getSetCookie()).toEqual([CLEARED]);
    }
    expect(app.github.requests).toEqual([]);
  });

  it('works once', async () => {
    const started = await start('/');
    const callback = app.github.approve(locationOf(started));
    const first = await come(callback, nextCookies(started));
    expect(locationOf(first)).toBe(`${ORIGIN}/`);
    expect(locationOf(await come(callback, nextCookies(first, nextCookies(started))))).toContain('reason=expired');
    // Also for somebody who kept the cookie.
    expect(locationOf(await come(callback, nextCookies(started)))).toContain('reason=failed');
  });

  it('ends after ten minutes', async () => {
    const started = await start('/pulls');
    const callback = app.github.approve(locationOf(started));
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(locationOf(await come(callback, nextCookies(started)))).toBe(`${ORIGIN}/sign-in?reason=expired&returnTo=%2F`);
  });

  it('says that the person did not agree', async () => {
    const started = await start('/pulls');
    const state = new URL(locationOf(started)).searchParams.get('state') ?? '';
    const back = `${ORIGIN}/api/auth/github/callback?${new URLSearchParams({ error: 'access_denied', state })}`;
    const response = await come(back, nextCookies(started));
    expect(locationOf(response)).toBe(`${ORIGIN}/sign-in?reason=denied&returnTo=%2Fpulls`);
    expect(response.headers.getSetCookie()).toEqual([CLEARED]);
  });

  it('gives a new session every time and ends the old one', async () => {
    const { GET } = accountRoute('GET', { bucket: 'read' }, async () => accountDone());
    const first = await app.signIn();
    const second = await app.signIn(OTHER, first);
    expect(second).not.toBe(first);
    await expectRefusal(await GET(app.request('/x', { cookie: first })), 'signed_out');
    expect((await GET(app.request('/x', { cookie: second }))).status).toBe(204);
    expect(app.github.liveTokens().map(({ user }) => user.login)).toEqual(['somebody']);
  });

  it('does not take a session id from the browser', async () => {
    const planted = `__Host-cr_session=${randomId(32)}.${randomId(32)}`;
    const cookie = await app.signIn(OCTOCAT, planted);
    expect(cookie).not.toContain(planted);
  });

  it('allows 20 tries per address in ten minutes, on both steps', async () => {
    for (let i = 0; i < 20; i += 1) expect(locationOf(await start('/'))).toContain('github.com');
    const refused = await start('/pulls');
    expect(refused.status).toBe(303);
    expect(locationOf(refused)).toBe(`${ORIGIN}/sign-in?reason=busy&returnTo=%2Fpulls`);
    expect(refused.headers.getSetCookie()).toEqual([]);
    const other = await start('/', { 'x-forwarded-for': '198.51.100.1' });
    expect(locationOf(other)).toContain('github.com');

    const callback = app.github.approve(locationOf(other));
    for (let i = 0; i < 20; i += 1) expect(locationOf(await come(callback, ''))).toContain('reason=expired');
    const late = await come(callback, nextCookies(other));
    expect(locationOf(late)).toBe(`${ORIGIN}/sign-in?reason=busy&returnTo=%2F`);
    expect(late.headers.getSetCookie()).toEqual([CLEARED]);
  });

  it('leads back to the sign-in page when the store does not answer', async () => {
    const error = silence();
    const started = await start('/pulls');
    const callback = app.github.approve(locationOf(started));
    vi.stubGlobal('fetch', async () => Response.json({ error: 'ERR down' }, { status: 400 }));
    for (const response of [await start('/pulls'), await come(callback, nextCookies(started))]) {
      expect(locationOf(response)).toBe(`${ORIGIN}/sign-in?reason=failed&returnTo=%2Fpulls`);
    }
    expect(error.mock.calls).toEqual(Array(2).fill(['A sign-in failed:', 'UpstashError']));
  });

  it('is not there while accounts are off', async () => {
    vi.stubEnv('SESSION_SECRET', 'short');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expectRefusal(await start('/'), 'not_found');
    await expectRefusal(await completeSignIn(app.request('/api/auth/github/callback?code=a&state=b')), 'not_found');
  });

  it('ignores a form that is no form, or a very long one', async () => {
    const send = async (body: BodyInit, contentType?: string) => {
      const response = await startSignIn(
        new Request(ORIGIN + SIGN_IN_ENDPOINT, {
          method: 'POST',
          headers: { origin: ORIGIN, ...(contentType && { 'content-type': contentType }) },
          body,
        }),
      );
      const finished = await come(app.github.approve(locationOf(response)), nextCookies(response));
      return locationOf(finished);
    };
    const form = 'application/x-www-form-urlencoded';
    expect(await send('returnTo=%2Fpulls', `${form};charset=UTF-8`)).toBe(`${ORIGIN}/pulls`);
    expect(await send('{"returnTo":"/pulls"}', 'application/json')).toBe(`${ORIGIN}/`);
    expect(await send(`x=${'y'.repeat(20_000)}&returnTo=%2Fpulls`, form)).toBe(`${ORIGIN}/`);
    expect(await send('nothing', form)).toBe(`${ORIGIN}/`);
  });

  it('never leads to another site, from the start to the end', async () => {
    for (const returnTo of ['//evil.example', '/.//evil.example', 'https://evil.example', '/x/../api/account/data']) {
      const started = await start(returnTo);
      const finished = await come(app.github.approve(locationOf(started)), nextCookies(started));
      expect(locationOf(finished)).toBe(`${ORIGIN}/`);
    }
  });
});

describe('safeReturnTo', () => {
  it.each([
    ['/', '/'],
    ['/reviews', '/reviews'],
    ['/pulls?repo=acme/api&x=%2F#top', '/pulls?repo=acme/api&x=%2F#top'],
    ['/r/AbC-_123?next=//evil.example', '/r/AbC-_123?next=//evil.example'],
    ['/a/../reviews', '/reviews'],
    ['/apiary', '/apiary'],
    ['/sign-in-help', '/sign-in-help'],
    ['/ünï', '/%C3%BCn%C3%AF'],
    [`/${'x'.repeat(499)}`, `/${'x'.repeat(499)}`],
  ])('keeps %s', (raw, expected) => {
    expect(safeReturnTo(raw, ORIGIN)).toBe(expected);
  });

  it.each([
    '//evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    '/\\/evil.com',
    'https:',
    'https://evil.com',
    'https:evil.com',
    'javascript:alert(1)',
    'reviews',
    '',
    '/.//evil.com',
    '/x/..//evil.com',
    '/%2e%2e//evil.com',
    '/%2E/%2e%2E//evil.com',
    '/x/../api/account/data',
    '/api',
    '/api/',
    '/api/account/history',
    '/api?x',
    '/%61pi/account/history',
    '/API/account',
    '/sign-in',
    '/sign-in?returnTo=/sign-in',
    '/sign-in/',
    '/x/%2e%2e/sign-in',
    '/\t/evil.com',
    '/\n/evil.com',
    '/a\r\nSet-Cookie: x=1',
    '/a\u0000',
    '/a\u0085',
    '/%',
    '/%E0%A4%A',
    `/${'x'.repeat(500)}`,
    `/${'ü'.repeat(200)}`,
    null,
    undefined,
    7,
    ['/reviews'],
  ])('replaces %j', (raw) => {
    expect(safeReturnTo(raw, ORIGIN)).toBe('/');
  });

  it('always stays on the origin when it is put behind it', () => {
    const parts = ['/', '//', '/.', '/..', '/x', '/%2e%2e', '/%2F', '/\\', '/api', '/sign-in', 'evil.com', '@', ':80', '?', '#', '.'];
    const leads = (raw: string): boolean => {
      const result = safeReturnTo(raw, ORIGIN);
      const [behind, parsed] = [new URL(ORIGIN + result), new URL(result, ORIGIN)];
      return behind.origin === ORIGIN && parsed.href === behind.href && !/^\/(?:api|sign-in)(?:\/|$)/.test(parsed.pathname);
    };
    const all = parts.flatMap((a) => parts.flatMap((b) => parts.flatMap((c) => [a + b + c, `${a}${b}${c}//evil.com`])));
    expect(all.filter((raw) => !leads(raw))).toEqual([]);
  });
});

describe('sessionRoute', () => {
  const { GET } = sessionRoute(async ({ session }) => ({
    login: session.login,
    github: 'connected',
    reviewMode: 'single-agent',
  }));
  const ask = async (cookie?: string) => {
    const response = await GET(app.request(SESSION_ENDPOINT, { cookie }));
    expectPrivate(response);
    return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie() };
  };

  it('says who is signed in', async () => {
    expect(await ask(await app.signIn())).toEqual({
      status: 200,
      body: { enabled: true, origin: ORIGIN, viewer: { login: 'octocat', github: 'connected', reviewMode: 'single-agent' } },
      cookies: [],
    });
    expect(await ask()).toEqual({ status: 200, body: { enabled: true, origin: ORIGIN, viewer: null }, cookies: [] });
  });

  it('removes the cookies of a session that is over', async () => {
    const cookie = await app.signIn();
    await endAllSessions(getStore(), ME);
    for (const left of [cookie, 'cr_signed_in=1', '__Host-cr_session=x']) {
      expect(await ask(left)).toEqual({
        status: 200,
        body: { enabled: true, origin: ORIGIN, viewer: null },
        cookies: [
          '__Host-cr_session=; Path=/; SameSite=Lax; Max-Age=0; HttpOnly; Secure',
          'cr_signed_in=; Path=/; SameSite=Lax; Max-Age=0; Secure',
        ],
      });
    }
  });

  it('is 200 while accounts are off', async () => {
    vi.stubEnv('GITHUB_APP_CLIENT_ID', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await ask()).toEqual({ status: 200, body: { enabled: false }, cookies: [] });
  });

  it('signs nobody out because the store does not answer', async () => {
    const cookie = await app.signIn();
    silence();
    vi.stubGlobal('fetch', async () => Response.json({ error: 'ERR down' }, { status: 400 }));
    expect(await ask(cookie)).toMatchObject({ status: 503, body: { code: 'unavailable' }, cookies: [] });
  });
});

describe('optionalAccount', () => {
  const ask = (options: Parameters<TestAccounts['request']>[1]) =>
    optionalAccount(app.request('/api/review', { method: 'POST', ...options }), getConfig());

  it('knows who started a review from our own page', async () => {
    const cookie = await app.signIn();
    expect(await ask({ cookie })).toMatchObject({ origin: ORIGIN, session: { accountId: ME } });
  });

  it('is null for everybody else, and never fails', async () => {
    const cookie = await app.signIn();
    expect(await ask({})).toBeNull();
    for (const origin of [null, 'null', 'https://evil.example']) expect(await ask({ cookie, origin })).toBeNull();

    const error = silence();
    vi.stubGlobal('fetch', async () => Response.json({ error: 'ERR down' }, { status: 400 }));
    expect(await ask({ cookie })).toBeNull();
    expect(error.mock.calls).toEqual([['Could not read who is signed in:', 'UpstashError']]);
    vi.stubEnv('SESSION_SECRET', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await ask({ cookie })).toBeNull();
  });
});

describe('readPageAccess', () => {
  const ask = (headers: Record<string, string>) => readPageAccess(new Headers(headers));

  it('tells a page whether there are accounts, and whether somebody is signed in', async () => {
    const cookie = await app.signIn();
    expect(await ask({ cookie, host: 'evil.example' })).toEqual({ enabled: true, signedIn: true });
    expect(await ask({})).toEqual({ enabled: true, signedIn: false });
    expect(await ask({ host: 'not a host', cookie: cookie.replace('.', '.x') })).toEqual({ enabled: true, signedIn: false });
    vi.stubEnv('PUBLIC_BASE_URL', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await ask({ cookie })).toEqual({ enabled: false });
  });

  it('works in development without a configured address', async () => {
    app.restore();
    app = installAccounts({ origin: 'http://localhost:3000', env: { NODE_ENV: 'development', PUBLIC_BASE_URL: '' } });
    const cookie = await app.signIn();
    expect(await ask({ cookie, host: 'localhost:3000' })).toEqual({ enabled: true, signedIn: true });
  });

  it('leaves it to the page to find out when the store does not answer', async () => {
    const cookie = await app.signIn();
    silence();
    vi.stubGlobal('fetch', async () => Response.json({ error: 'ERR down' }, { status: 400 }));
    expect(await ask({ cookie })).toEqual({ enabled: true, signedIn: true });
    expect(await ask({})).toEqual({ enabled: true, signedIn: false });
    vi.stubEnv('AI_PROVIDER', 'nonsense');
    expect(await ask({ cookie })).toEqual({ enabled: false });
  });
});

describe('answers', () => {
  it('have the status and text of the protocol, and nothing that slipped in', async () => {
    for (const code of Object.keys(ACCOUNT_ERRORS) as AccountErrorCode[]) {
      if (code !== 'moved') await expectRefusal(accountError(code), code);
    }
    await expectRefusal(accountError('invalid', { error: 'Write something first.' }), 'invalid', 'Write something first.');
    expect(await accountError('moved', { movedTo: 'new/name' }).json()).toMatchObject({ code: 'moved', movedTo: 'new/name' });
    expect(await accountError('moved').json()).toMatchObject({ code: 'moved', movedTo: null });
    const loose: object = { movedTo: 'secret/repo', stack: 'secret', message: 'secret' };
    await expectRefusal(accountError('stale_head', loose), 'stale_head');
  });

  it('exist for a token that is missing', async () => {
    await expectRefusal(accountTokenError({ ok: false, reason: 'reauth' }), 'github_reauth');
    await expectRefusal(accountTokenError({ ok: false, reason: 'unavailable' }), 'unavailable');
  });
});

describe('secrets', () => {
  it('reach no log, no body and no header but the ones they belong to, whatever goes wrong', async () => {
    const output: string[] = [];
    for (const level of ['debug', 'log', 'info', 'warn', 'error', 'trace', 'dir'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void output.push(inspect(args, { depth: 9 })));
    }
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => output.push(String(chunk)) > 0);
    }

    const secrets = new Set([...Object.values(app.secrets), app.upstash.token]);
    for (const key of Object.values(deriveAccountKeys(app.secrets.sessionSecret))) {
      secrets.add(key.export().toString('hex')).add(key.export().toString('base64url'));
    }
    const answers: string[] = [];
    /** Notes what a browser holds and what an answer says; cookies and the way to GitHub are where secrets belong. */
    const look = async (response: Response) => {
      for (const line of response.headers.getSetCookie()) {
        const value = line.split(';', 1)[0].replace(/^[^=]*=/, '');
        if (value.length > 1) value.split('.').forEach((part) => part.length > 20 && secrets.add(part));
      }
      const headers = [...response.headers].filter(([name]) => name !== 'set-cookie');
      const location = response.headers.get('location') ?? '';
      const toGitHub = location.startsWith('https://github.com/');
      if (toGitHub) secrets.add(new URL(location).searchParams.get('state') ?? '');
      answers.push(JSON.stringify(toGitHub ? [] : headers), await response.clone().text());
      return response;
    };
    const signIn = async () => {
      const form = { method: 'POST', headers: { origin: ORIGIN }, body: new URLSearchParams({ returnTo: '/' }) };
      const started = await look(await startSignIn(new Request(ORIGIN + SIGN_IN_ENDPOINT, form)));
      const location = started.headers.get('location') ?? '';
      if (!location.startsWith('https://github.com/')) return '';
      const callback = new URL(app.github.approve(location));
      secrets.add(callback.searchParams.get('code') ?? '');
      const { pathname, search } = callback;
      const finished = await look(await completeSignIn(app.request(pathname + search, { cookie: nextCookies(started) })));
      return nextCookies(finished);
    };
    const { withUserClient } = await import('@/core');
    const { POST } = accountRoute('POST', { bucket: 'github', body: null }, async ({ ctx }) => {
      const result = await withUserClient(ctx, ctx.session, async (client) => (await client.rest.users.getAuthenticated()).data.login);
      return result.ok ? accountJson(result.value) : accountTokenError(result);
    });
    const post = async (cookie: string) => look(await POST(app.request('/x', { method: 'POST', cookie })));

    // What GitHub and the store can do wrong, each time quoting what they were sent.
    const quote = async (request: Request) => `${request.url} ${inspect([...request.headers])} ${await request.text()}`;
    const failures: ((request: Request) => Promise<Response>)[] = [
      async (request) => Response.json({ error: 'incorrect_client_credentials', error_description: await quote(request) }),
      async (request) => Response.json({ error: 'bad_refresh_token', error_description: await quote(request) }),
      async (request) => Response.json({ message: await quote(request) }, { status: 401 }),
      async (request) => Response.json({ message: await quote(request) }, { status: 403 }),
      async (request) => new Response(await quote(request), { status: 500 }),
      async (request) => {
        throw new Error(`connect failed: ${await quote(request)}`);
      },
    ];
    const cookie = await signIn();
    expect((await post(cookie)).status).toBe(200);
    for (const fail of failures) {
      app.github.intercept = fail;
      await signIn();
      await post(cookie);
      app.github.intercept = null;
      const current = await signIn();
      vi.setSystemTime(Date.now() + 9 * 60 * 60 * 1000);
      app.github.intercept = fail;
      await post(current);
      app.github.intercept = null;
    }

    // The error of the store's client has the whole command in its message.
    const throughFetch = globalThis.fetch;
    const started = await signIn();
    let calls = 0;
    for (let failAt = 1; failAt <= 16; failAt += 1) {
      calls = 0;
      vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
        const request = new Request(...args);
        calls += 1;
        if (request.url.startsWith(app.upstash.url) && calls >= failAt) {
          return Response.json({ error: `ERR ${await quote(request)}` }, { status: 400 });
        }
        return throughFetch(...args);
      });
      await signIn();
      await post(started);
    }

    for (const { accessToken, refreshToken } of app.github.tokens) secrets.add(accessToken).add(refreshToken);
    secrets.delete('');
    expect(secrets.size).toBeGreaterThan(60);
    const everything = `${output.join('\n')}\n${answers.join('\n')}`;
    expect(output.length).toBeGreaterThan(10);
    for (const secret of secrets) {
      expect(everything.includes(secret), `${secret.slice(0, 6)}... of ${secret.length} characters`).toBe(false);
    }
    // And the store has none of them in a form that can be read.
    const stored = app.upstash.dump();
    for (const secret of secrets) expect(stored.includes(secret), secret.slice(0, 6)).toBe(false);
    expect(app.upstash.commands.flat().join('\n')).not.toContain('203.0.113.7');
  });
});
