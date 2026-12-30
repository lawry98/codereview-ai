import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Pulls, { generateMetadata } from '@/app/pulls/page';
import type PullsPage from '@/components/account/pulls/PullsPage';
import { installAccounts, type TestAccounts } from '@/test/account-fixtures';

const { requestHeaders } = vi.hoisted(() => ({ requestHeaders: { current: new Headers() } }));
vi.mock('next/headers', () => ({ headers: async () => requestHeaders.current }));

let app: TestAccounts;
beforeEach(() => {
  app = installAccounts();
  requestHeaders.current = new Headers({ host: 'reviews.example.com' });
});
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

type Query = Record<string, string | string[]>;
const page = (query: Query = {}) => Pulls({ searchParams: Promise.resolve(query) });
const props = async (query?: Query) =>
  ((await page(query)) as ReactElement<Parameters<typeof PullsPage>[0]>).props;

describe('/pulls', () => {
  it('is not there while accounts are off, in the tab neither', async () => {
    vi.stubEnv('GITHUB_APP_CLIENT_ID', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(page()).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(await generateMetadata()).toMatchObject({ title: 'Page not found', robots: { index: false } });
  });

  it('is not for search engines', async () => {
    expect(await generateMetadata()).toMatchObject({ title: 'Pull requests', robots: { index: false } });
  });

  it.each<[Query, string]>([
    [{}, '/pulls'],
    [{ repo: 'acme/web' }, '/pulls?repo=acme%2Fweb'],
    [{ repo: ['a/b', 'c/d'] }, '/pulls'],
    // What GitHub adds after an installation.
    [{ installation_id: '1', setup_action: 'install' }, '/pulls'],
  ])('comes back after signing in with its repository and nothing else: %o', async (query, returnTo) => {
    expect(await props(query)).toMatchObject({ signedIn: false, returnTo });
  });

  it('knows whether reviews are made up here', async () => {
    expect((await props()).simulated).toBe(true);
    vi.stubEnv('AI_PROVIDER', 'anthropic');
    vi.stubEnv('ANTHROPIC_API_KEY', ['sk', 'ant', 'made-up-for-this-test'].join('-'));
    expect((await props()).simulated).toBe(false);
  });
});
