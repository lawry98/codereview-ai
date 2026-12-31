/**
 * Every route under `/api/account` and `/api/auth`, found on disk: a new one that goes around the guard fails here, before
 * anybody has to remember a test for it.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installAccounts, type TestAccounts } from '@/test/account-fixtures';

import { accountDone, accountRoute, type AccountRouteHandler, isGuardedRoute, startSignIn } from './account-guard';
import { ACCOUNT_ERRORS } from './account-protocol';

const API = resolve(import.meta.dirname, '../app/api');
const CHANGES = ['POST', 'PUT', 'PATCH', 'DELETE'];
const METHODS = ['GET', 'HEAD', 'OPTIONS', ...CHANGES];
/** `GET /api/auth/session` answers 200 when accounts are off, and nobody is signed in on the way to a sign-in. */
const SESSION_ROUTE = 'auth/session/route.ts';

type RouteModule = Record<string, unknown>;

async function loadRoutes(): Promise<[string, RouteModule][]> {
  const files = ['account', 'auth']
    .filter((folder) => existsSync(join(API, folder)))
    .flatMap((folder) => readdirSync(join(API, folder), { recursive: true }).map((file) => join(folder, String(file))))
    .filter((file) => /(^|[\\/])route\.tsx?$/.test(file))
    .sort();
  return Promise.all(
    files.map(async (file) => [file, (await import(/* @vite-ignore */ join(API, file))) as RouteModule] as const),
  ).then((routes) => routes.map(([file, route]) => [file.replaceAll('\\', '/'), route]));
}

/** What is wrong with a route module, without calling it. */
function problemsOf(route: RouteModule): string[] {
  const methods = METHODS.filter((method) => method in route);
  return [
    ...(methods.length === 0 ? ['no handler'] : []),
    ...methods.filter((method) => !isGuardedRoute(route[method])).map((method) => `${method} is not from account-guard`),
    ...(route.dynamic === 'force-dynamic' ? [] : ["no `export const dynamic = 'force-dynamic'`"]),
    ...(route.runtime === undefined || route.runtime === 'nodejs' ? [] : ['not the Node.js runtime']),
  ];
}

let app: TestAccounts;
beforeEach(() => {
  app = installAccounts();
});
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

const call = (route: RouteModule, method: string, options: { origin?: string | null; cookie?: string } = {}) =>
  (route[method] as AccountRouteHandler)(app.request('/api/x', { method, ...options }), { params: Promise.resolve({}) });

async function codeOf(response: Response): Promise<unknown> {
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('vary')).toBe('Cookie');
  const body = (await response.json()) as { code?: keyof typeof ACCOUNT_ERRORS };
  if (body.code !== undefined) expect(response.status).toBe(ACCOUNT_ERRORS[body.code].status);
  return body.code;
}

describe('every route of the account API', () => {
  it('is made by the guard and never cached', async () => {
    const found = (await loadRoutes()).map(([file, route]) => [file, problemsOf(route)] as const);
    expect(found.filter(([, problems]) => problems.length > 0)).toEqual([]);
  });

  it('refuses a change from another site, signed in or not, and touches nothing', async () => {
    const cookie = await app.signIn();
    app.upstash.commands.length = 0;
    app.github.requests.length = 0;
    for (const [file, route] of await loadRoutes()) {
      for (const method of CHANGES.filter((name) => name in route)) {
        for (const origin of [null, 'null', 'https://evil.example']) {
          for (const options of [{ origin }, { origin, cookie }]) {
            expect(await codeOf(await call(route, method, options)), `${method} ${file}`).toBe('bad_origin');
          }
        }
      }
    }
    expect(app.upstash.commands).toEqual([]);
    expect(app.github.requests).toEqual([]);
  });

  it('refuses people who are not signed in', async () => {
    for (const [file, route] of await loadRoutes()) {
      if (!file.startsWith('account/')) continue;
      for (const method of METHODS.filter((name) => name in route)) {
        expect(await codeOf(await call(route, method)), `${method} ${file}`).toBe('signed_out');
      }
    }
    expect(app.upstash.commands).toEqual([]);
  });

  it('does not exist while accounts are off', async () => {
    const cookie = await app.signIn();
    vi.stubEnv('GITHUB_APP_CLIENT_ID', '');
    vi.stubEnv('GITHUB_APP_CLIENT_SECRET', '');
    vi.stubEnv('SESSION_SECRET', '');
    for (const [file, route] of await loadRoutes()) {
      if (file === SESSION_ROUTE) continue;
      for (const method of METHODS.filter((name) => name in route)) {
        expect(await codeOf(await call(route, method, { cookie })), `${method} ${file}`).toBe('not_found');
      }
    }
  });

  it('is looked at closely enough: a route that goes its own way has a problem', () => {
    const dynamic = 'force-dynamic';
    const { GET } = accountRoute('GET', { bucket: 'read' }, async () => accountDone());
    expect(problemsOf({ GET, POST: startSignIn, dynamic })).toEqual([]);
    expect(problemsOf({ GET: async () => Response.json({}), dynamic })).toEqual(['GET is not from account-guard']);
    expect(problemsOf({ GET, POST: async (request: Request) => GET(request), dynamic })).toEqual([
      'POST is not from account-guard',
    ]);
    expect(problemsOf({ GET })).toHaveLength(1);
    expect(problemsOf({ dynamic })).toEqual(['no handler']);
    expect(problemsOf({ GET, dynamic, runtime: 'edge' })).toHaveLength(1);
  });
});
