/**
 * What the tests of the account routes share: reviews that are in a history without running them, and a store that fails or
 * lets something else happen between two of its commands. Test-only: nothing outside `*.test.ts(x)` files may import this.
 */
import { vi } from 'vitest';

import {
  createShareId,
  formatTargetLabel,
  getConfig,
  getStore,
  historyEntryOf,
  recordHistory,
  type ReviewTarget,
  type RunEvent,
  type RunRecording,
  saveRun,
} from '@/core';
import type { AccountRouteHandler } from '@/lib/account-guard';
import { type FakeUser, OCTOCAT, type RequestOptions, type TestAccounts } from '@/test/account-fixtures';
import { reviewedSource, singleRun } from '@/test/run-fixtures';

export const DAY_MS = 24 * 60 * 60 * 1000;

export const OTHER_USER: FakeUser = { id: 9_919, login: 'somebody-else' };

/** With these, the GitHub App reviews pull requests by itself. Assembled here, so the repository holds no key. */
export const WEBHOOK_ENV = {
  GITHUB_APP_ID: '4711',
  GITHUB_APP_PRIVATE_KEY: ['BEGIN', 'END'].map((word) => `-----${word} RSA PRIVATE KEY-----`).join('\nbm90IGEga2V5\n'),
  GITHUB_APP_WEBHOOK_SECRET: 'a webhook secret for tests',
};

/** The store of the routes. */
export const routeStore = () => getStore(getConfig());

export const accountIdOf = (user: FakeUser): string => String(user.id);

export interface SavedReviewOptions {
  user?: FakeUser;
  target?: ReviewTarget;
  /** Default: finished, with the findings f1 and f4. */
  events?: RunEvent[];
  /** When it ran. Its link works for 30 days from then on. */
  at?: Date;
}

/** A review in the history of `user`, saved as `/api/review` saves one. */
export async function saveReview({
  user = OCTOCAT,
  target = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 42 },
  events = singleRun(),
  at = new Date(),
}: SavedReviewOptions = {}): Promise<RunRecording> {
  const end = events.at(-1);
  const { provider, model, simulated } =
    end?.type === 'done' ? end : { provider: 'anthropic' as const, model: 'claude-opus-5-5', simulated: false };
  const recording: RunRecording = {
    v: 1,
    id: createShareId(),
    createdAt: at.toISOString(),
    expiresAt: null,
    target,
    label: formatTargetLabel(target),
    provider,
    model,
    simulated,
    events,
    ...(target.kind === 'github_pr' && { source: reviewedSource() }),
  };
  const saved = await saveRun(routeStore(), recording, { ttlSeconds: 30 * 24 * 60 * 60, secrets: [], now: at });
  if (!saved.saved) throw new Error('The review was too large.');
  await recordHistory(routeStore(), accountIdOf(user), historyEntryOf(saved.recording), { stillAllowed: async () => true });
  return saved.recording;
}

/** Calls a route as Next.js does. `params` are the parts of the address in `[ ]`. */
export async function callRoute(
  app: TestAccounts,
  handler: AccountRouteHandler,
  options: RequestOptions = {},
  params: Record<string, string> = {},
) {
  const response = await handler(app.request('/api/account/x', options), { params: Promise.resolve(params) });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, body: text === '' ? null : JSON.parse(text) };
}

type Command = readonly string[];

export interface StoreWatch {
  /** Runs `act` once, after the store has carried out a command that `matches` and before anybody hears of it. */
  after: (matches: (command: Command) => boolean, act: () => Promise<unknown>) => void;
  /** From now on the store refuses every request with a command that `matches`, and quotes it as the real one does. */
  fail: (matches?: (command: Command) => boolean) => void;
  recover: () => void;
  /** Whether what `after` waits for has happened. */
  hasActed: () => boolean;
}

/** Call it after `installAccounts`; `restore` takes it away as well. */
export function watchStore(app: TestAccounts): StoreWatch {
  const answer = globalThis.fetch;
  let pending: { matches: (command: Command) => boolean; act: () => Promise<unknown> } | null = null;
  let failing: ((command: Command) => boolean) | null = null;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const request = new Request(...args);
    if (new URL(request.url).origin !== app.upstash.url) return answer(request);
    const body = (await request.clone().json()) as unknown[];
    const commands = (Array.isArray(body[0]) ? body : [body]).map((command) => (command as unknown[]).map(String));
    if (failing !== null && commands.some(failing)) {
      return Response.json({ error: `ERR the store is down: ${JSON.stringify(commands)}` }, { status: 500 });
    }
    const response = await answer(request);
    if (pending !== null && commands.some(pending.matches)) {
      const { act } = pending;
      pending = null;
      await act();
    }
    return response;
  });
  return {
    after: (matches, act) => void (pending = { matches, act }),
    fail: (matches = () => true) => void (failing = matches),
    recover: () => void (failing = null),
    hasActed: () => pending === null,
  };
}

/** A command on a key that starts with `prefix`: `writes('acct:42:triage:')`. */
export const writes =
  (prefix: string) =>
  ([name, key]: Command): boolean =>
    ['SET', 'HSET'].includes(name.toUpperCase()) && key.startsWith(prefix);

const COUNTER = /^(?:rl|credits):/;

/** The keys in the store, without counters and the epoch, which outlive everything else. */
export const privateKeys = (app: TestAccounts): string[] =>
  app.upstash.keys().filter((key) => !COUNTER.test(key) && !key.endsWith(':epoch')).sort();
