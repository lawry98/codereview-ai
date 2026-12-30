/**
 * What POST /api/review does for people who are signed in: a finished review goes into their history, and nothing about
 * accounts can harm a review. The default Mock provider, a fake Upstash and the recorded GitHub fixtures.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  accountRunsKey,
  type CreateProviderOptions,
  createMockProvider,
  endSession,
  HISTORY_DAYS,
  historyEntryOf,
  type HistoryEntry,
  type LLMProvider,
  MAX_HISTORY_ENTRIES,
  runKey,
  SHARE_ID_PATTERN,
} from '@/core';
import prJson from '@/core/github/__fixtures__/pr-1.json';
import { createFixtureFetch, type GitHubFixture } from '@/core/github/fixtures';
import { DELETE as deleteData } from '@/app/api/account/data/route';
import { GET as getHistory } from '@/app/api/account/history/route';
import {
  accountIdOf, callRoute, OTHER_USER, privateKeys, routeStore, saveReview, type StoreWatch, watchStore, writes,
} from '@/app/api/account/testing';
import type { HistoryItem } from '@/lib/account-protocol';
import { type SavedFrame, SHARE_ID_HEADER } from '@/lib/run-protocol';
import { readRunEventStream } from '@/lib/sse';
import { installAccounts, OCTOCAT, type RequestOptions, type TestAccounts } from '@/test/account-fixtures';

import { POST } from './route';
import { MAX_OWN_KEY_SAVES_PER_DAY } from './save-limit';

const providerOverride = vi.hoisted(() => ({ current: null as null | ((options: CreateProviderOptions) => LLMProvider) }));
vi.mock('@/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core')>();
  return {
    ...actual,
    createProvider: (options: CreateProviderOptions = {}) =>
      providerOverride.current ? providerOverride.current(options) : actual.createProvider(options),
  };
});

const ACCOUNT = accountIdOf(OCTOCAT);
const PR_URL = 'https://github.com/lawry98/codereview-ai/pull/1';
const DEMO = { demo: 'ts-sql-injection', extras: true };
// Matches none of the patterns for keys, so only its exact value can be redacted.
const OWN_KEY = ['visitor', 'personal', 'key', 'Qw7Er9Ty3Ui5Op1As'].join('_');
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

let app: TestAccounts;
let cookie: string;
let store: StoreWatch;
beforeEach(async () => {
  app = installAccounts({ env: { GITHUB_TOKEN: undefined, RATE_LIMIT_PER_DAY: '50', DEMO_DAILY_LIMIT: '50' } });
  store = watchStore(app);
  const fixtures = createFixtureFetch([prJson as GitHubFixture]);
  app.github.intercept = (request) =>
    new URL(request.url).pathname.startsWith('/repos/lawry98/') ? fixtures(request) : undefined;
  for (const method of CONSOLE_METHODS) vi.spyOn(console, method).mockImplementation(() => undefined);
  cookie = await app.signIn();
});
afterEach(() => {
  providerOverride.current = null;
  app.restore();
  vi.restoreAllMocks();
});

const logged = (): string => JSON.stringify(CONSOLE_METHODS.map((method) => vi.mocked(console[method]).mock.calls));

/** Sends a review and reads it to the end. Signed in as the octocat unless `options` say otherwise. */
async function review(json: unknown = DEMO, options: RequestOptions = {}) {
  const response = await POST(new NextRequest(app.request('/api/review', { method: 'POST', cookie, json, ...options })));
  const id = response.headers.get(SHARE_ID_HEADER) ?? '';
  const text = await response.text();
  const order: string[] = [];
  let saved: SavedFrame | null = null;
  if (response.ok) {
    await readRunEventStream(new Response(text).body!, ({ type }) => order.push(type), {
      onSaved: (frame) => {
        saved = frame;
      },
    });
  }
  return { status: response.status, headers: response.headers, id, text, order, saved: saved as SavedFrame | null };
}

const history = async (as = cookie): Promise<HistoryItem[]> =>
  (await callRoute(app, getHistory, { cookie: as })).body.items;

const isStored = (id: string) => app.upstash.keys().includes(runKey(id));

/** The review as it looks to its reader, without what is different every time: ids, times and durations. */
const comparable = (text: string) =>
  text
    .replace(/"(?:runId|id|ts|expiresAt)":"[^"]*"/g, '')
    .replace(/"(?:durationMs|ms)":\d+/g, '');

describe('a review of somebody who is signed in', () => {
  it('is in their history as soon as the page hears that it is saved', async () => {
    const { id, saved, order } = await review({ url: PR_URL, extras: true, mode: 'multi-agent' });
    expect(id).toMatch(SHARE_ID_PATTERN);
    expect(order.at(-1)).toBe('done');
    expect(saved).toEqual({ id, expiresAt: expect.any(String), durable: true, inHistory: true });

    const items = await history();
    expect(items).toEqual([
      expect.objectContaining({
        runId: id,
        expiresAt: saved?.expiresAt,
        target: { kind: 'github_pr', owner: 'lawry98', repo: 'codereview-ai', number: 1 },
        label: 'lawry98/codereview-ai#1',
        title: 'Move to claude-opus-5-5 so reviews work again',
        status: 'done',
        mode: 'multi-agent',
        simulated: true,
        provider: 'mock',
        headSha: expect.stringMatching(/^[0-9a-f]{40}$/),
        resolved: 0,
        dismissed: 0,
        linkAlive: true,
      }),
    ]);
    // What is stored for everybody with the link knows nothing of an account.
    const stored = JSON.stringify(await routeStore().get(runKey(id)));
    for (const text of [ACCOUNT, OCTOCAT.login, 'inHistory']) expect(stored).not.toContain(text);
    expect(await history(await app.signIn(OTHER_USER))).toEqual([]);
  });

  it('is there without `extras` too, and when it failed, with the mode that was asked for', async () => {
    const plain = await review({ demo: DEMO.demo });
    expect(plain.saved).toBeNull();
    app.github.intercept = () => Response.json({ message: 'Not Found' }, { status: 404 });
    const failed = await review({ url: PR_URL, extras: true, mode: 'multi-agent' });
    expect(failed.order.at(-1)).toBe('error');
    expect(failed.saved).toMatchObject({ inHistory: true });
    expect(await history()).toEqual([
      expect.objectContaining({ runId: failed.id, status: 'error', mode: 'multi-agent', score: null }),
      expect.objectContaining({ runId: plain.id, status: 'done', target: { kind: 'demo', slug: DEMO.demo } }),
    ]);
  });

  it('pushes the oldest one out of a full history; the link of that one still works', async () => {
    const oldest = await saveReview({ at: new Date(Date.now() - 2 * 86_400_000) });
    const entry = historyEntryOf(oldest);
    const createdAt = new Date(Date.now() - 86_400_000).toISOString();
    for (let n = 1; n < MAX_HISTORY_ENTRIES; n += 1) {
      const runId = String(n).padStart(22, 'x');
      await routeStore().hashSet(accountRunsKey(ACCOUNT), runId, { ...entry, runId, createdAt } satisfies HistoryEntry, {
        ttlSeconds: HISTORY_DAYS * 86_400,
      });
    }
    const { id } = await review();
    const items = await history();
    expect(items).toHaveLength(MAX_HISTORY_ENTRIES);
    expect(items[0].runId).toBe(id);
    expect(items.some(({ runId }) => runId === oldest.id)).toBe(false);
    expect(isStored(oldest.id)).toBe(true);
  });

  it("never stores a visitor's own key, wherever the provider puts it", async () => {
    providerOverride.current = ({ apiKey }) => {
      const mock = createMockProvider();
      return {
        ...mock,
        id: 'anthropic',
        model: `model-${apiKey}`,
        chat: async (request, options) => {
          const response = await mock.chat(request, options);
          const toolCalls = response.toolCalls.map((call) =>
            call.name === 'finish' ? { ...call, input: { ...(call.input as object), summary: `Done with ${apiKey}` } } : call,
          );
          const content = response.message.content.map((part) =>
            part.type === 'tool_call' ? { ...part, call: toolCalls.find(({ id }) => id === part.call.id) ?? part.call } : part,
          );
          return { ...response, model: `model-${apiKey}`, toolCalls, message: { ...response.message, content } };
        },
      };
    };
    const { saved, text } = await review({ ...DEMO, byok: { provider: 'anthropic', apiKey: OWN_KEY } });
    expect(saved).toMatchObject({ inHistory: true });
    const [item] = await history();
    expect(item).toMatchObject({ provider: 'anthropic' });
    expect(item.model).toContain('[REDACTED]');
    for (const place of [text, app.upstash.dump(), JSON.stringify(app.upstash.commands), logged()]) {
      expect(place).not.toContain(OWN_KEY);
      expect(place).not.toContain('byok"');
    }
  });

  it('is not listed when it was not saved, because of the daily limit for own keys', async () => {
    providerOverride.current = () => createMockProvider();
    const own = { ...DEMO, byok: { provider: 'anthropic', apiKey: OWN_KEY } };
    const first = await review(own);
    const counter = app.upstash.keys().find((key) => key.startsWith('rl:byok-save:'))!;
    await routeStore().set(counter, MAX_OWN_KEY_SAVES_PER_DAY, { ttlSeconds: 600 });
    const second = await review(own);
    expect(second.order.at(-1)).toBe('done');
    expect(second.saved).toBeNull();
    expect((await history()).map(({ runId }) => runId)).toEqual([first.id]);
  });
});

describe('everybody else', () => {
  it('gets the same review as before, and nothing of accounts is read or written', async () => {
    const signedIn = await review();
    app.upstash.commands.length = 0;
    const { saved, text, headers, id } = await review(DEMO, { cookie: undefined });
    expect(saved).toMatchObject({ id, inHistory: false });
    expect(isStored(id)).toBe(true);
    expect(app.upstash.commands.filter(([, key]) => /^(?:sess|acct):/.test(key))).toEqual([]);
    // Signed in or not, only the last word is different.
    expect(comparable(text).replace('"inHistory":false', '"inHistory":true')).toBe(comparable(signedIn.text));
    expect([...headers.keys()]).toEqual([...signedIn.headers.keys()]);
  });

  it('gets the same review from a server without accounts', async () => {
    const before = await review(DEMO, { cookie: undefined });
    for (const name of ['GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'SESSION_SECRET']) vi.stubEnv(name, '');
    app.upstash.commands.length = 0;
    // Also with the cookie from the time when it had them.
    const after = await review();
    expect(comparable(after.text)).toBe(comparable(before.text));
    expect(app.upstash.commands.filter(([, key]) => /^(?:sess|acct):/.test(key))).toEqual([]);
  });

  it.each([
    ['another site', { origin: 'https://evil.example' }],
    ['no site at all', { origin: null }],
    ['a page without an origin', { origin: 'null' }],
  ])('runs a request from %s without touching the history', async (_what, options) => {
    const { status, saved } = await review(DEMO, options);
    expect(status).toBe(200);
    expect(saved).toMatchObject({ inHistory: false });
    expect(await history()).toEqual([]);
  });

  it.each([
    ['forged', () => cookie.replace(/(cr_session=[^.]+\.)[^;]+/, `$1${'A'.repeat(43)}`)],
    ['meaningless', () => '__Host-cr_session=%00; cr_signed_in=1'],
    ['doubled', () => `${cookie}; ${cookie}`],
    ['far too long', () => `${cookie}; x=${'y'.repeat(20_000)}`],
  ])('runs a review with a cookie that is %s, without asking the store about it', async (_what, bad) => {
    app.upstash.commands.length = 0;
    const { saved, order } = await review(DEMO, { cookie: bad() });
    expect(order.at(-1)).toBe('done');
    expect(saved).toMatchObject({ inHistory: false });
    expect(app.upstash.commands.filter(([, key]) => /^(?:sess|acct):/.test(key))).toEqual([]);
    expect(await history()).toEqual([]);
  });

  it('runs a review with the cookie of a sign-in that is over', async () => {
    await routeStore().del(app.upstash.keys().find((key) => /^sess:[0-9a-f]{64}$/.test(key))!);
    const { saved, id } = await review();
    expect(saved).toMatchObject({ inHistory: false });
    expect(isStored(id)).toBe(true);
    expect(app.upstash.keys()).not.toContain(accountRunsKey(ACCOUNT));
  });
});

describe('a store that fails for accounts only', () => {
  it.each([
    ['who is signed in', /^sess:/],
    ['the history', /^acct:\d+:runs/],
    // The run is written and read by nobody else; the look at the session comes after it.
    ['everything of accounts', /^(?:sess|acct):/],
  ])('does not harm a review when it cannot tell %s', async (_what, keys) => {
    store.fail(([, key]) => keys.test(key));
    const { saved, order, id } = await review();
    expect(order.at(-1)).toBe('done');
    expect(saved).toMatchObject({ id, inHistory: false });
    expect(isStored(id)).toBe(true);
    // The error of the store quotes what it was asked. Only its name is for the log.
    expect(logged()).toMatch(/UpstashError/);
    for (const text of [ACCOUNT, OCTOCAT.login, id, 'the store is down']) expect(logged()).not.toContain(text);
  });

  it('keeps the review when only the last look at the sign-in fails', async () => {
    store.after(writes(accountRunsKey(ACCOUNT)), async () => store.fail(([, key]) => key.startsWith('sess:')));
    const { saved, id } = await review();
    expect(store.hasActed()).toBe(true);
    expect(saved).toMatchObject({ id, inHistory: false });
    expect(isStored(id)).toBe(true);
  });

  it('does not wait for a slow answer about the sign-in before the review begins', async () => {
    let answer = () => undefined as void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    store.after(([name, key]) => name.toUpperCase() === 'GET' && key.startsWith('sess:'), () => held);
    const response = await POST(new NextRequest(app.request('/api/review', { method: 'POST', cookie, json: DEMO })));
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('event: done')) text += decoder.decode((await reader.read()).value, { stream: true });
    expect(store.hasActed()).toBe(true);
    expect(text).not.toContain('event: saved');
    answer();
    for (let part = await reader.read(); !part.done; part = await reader.read()) text += decoder.decode(part.value);
    expect(text).toContain('"inHistory":true');
  });
});

describe('a sign-in that ends while the review runs', () => {
  const session = () => {
    const key = app.upstash.keys().find((name) => /^sess:[0-9a-f]{64}$/.test(name))!;
    return { hash: key.slice('sess:'.length), accountId: ACCOUNT };
  };
  const deleteEverything = () =>
    callRoute(app, deleteData, { method: 'DELETE', cookie, json: { confirm: 'delete-everything' } });

  it.each([
    ['before the run is saved', () => writes('run:'), () => endSession(routeStore(), session())],
    ['after the entry was written', () => writes(accountRunsKey(ACCOUNT)), () => endSession(routeStore(), session())],
    ['by deleting everything, before', () => writes('run:'), deleteEverything],
    ['by deleting everything, after', () => writes(accountRunsKey(ACCOUNT)), deleteEverything],
  ] as const)('takes the run back and hands out no link: %s', async (_when, matches, end) => {
    store.after(matches(), end);
    const { order, saved, id, status } = await review();
    expect(store.hasActed()).toBe(true);
    expect([status, order.at(-1)]).toEqual([200, 'done']);
    expect(saved).toBeNull();
    expect(isStored(id)).toBe(false);
    expect(privateKeys(app)).toEqual([]);
  });

  it('keeps the review when the same person signs in again in another tab meanwhile', async () => {
    let after = '';
    store.after(writes('run:'), async () => {
      after = await app.signIn(OCTOCAT, cookie);
    });
    const { saved, id } = await review();
    expect(store.hasActed()).toBe(true);
    expect(saved).toMatchObject({ id, inHistory: true });
    expect(isStored(id)).toBe(true);
    expect((await callRoute(app, getHistory, { cookie })).status).toBe(401);
    expect((await history(after)).map(({ runId }) => runId)).toEqual([id]);
  });

  it('takes it back when somebody else signs in there meanwhile', async () => {
    let after = '';
    store.after(writes('run:'), async () => {
      after = await app.signIn(OTHER_USER, cookie);
    });
    const { saved, id } = await review();
    expect(saved).toBeNull();
    expect(isStored(id)).toBe(false);
    expect(await history(after)).toEqual([]);
  });

  it('hands out no link either when taking the run back fails', async () => {
    store.after(writes(accountRunsKey(ACCOUNT)), async () => {
      await endSession(routeStore(), session());
      store.fail(([name]) => ['DEL', 'HDEL'].includes(name.toUpperCase()));
    });
    const { order, saved } = await review();
    expect(order.at(-1)).toBe('done');
    expect(saved).toBeNull();
  });
});
