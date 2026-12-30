import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Settings, { metadata } from '@/app/settings/page';
import type { SettingsPageProps } from '@/components/account/settings/SettingsPage';
import { installAccounts, type TestAccounts } from '@/test/account-fixtures';

const { requestHeaders } = vi.hoisted(() => ({ requestHeaders: { current: new Headers() } }));
vi.mock('next/headers', () => ({ headers: async () => requestHeaders.current }));

let app: TestAccounts;
beforeEach(() => {
  app = installAccounts({ env: { GITHUB_APP_SLUG: 'acme-reviewer', SHARE_TTL_DAYS: '7' } });
  requestHeaders.current = new Headers({ host: 'reviews.example.com' });
});
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

/** All that the server gives to the browser. */
const props = async () => ((await Settings()) as ReactElement<SettingsPageProps>).props;

describe('/settings', () => {
  it('is not there while accounts are off', async () => {
    vi.stubEnv('GITHUB_APP_CLIENT_ID', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(Settings()).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
  });

  it('is not for search engines', () => {
    expect(metadata).toMatchObject({ title: 'Settings', robots: { index: false } });
  });

  it('knows whether somebody is signed in, and hands over nothing about them', async () => {
    const keeps = { maxReviews: 300, days: 365, shareLinkDays: 7 };
    const repositoriesUrl = 'https://github.com/apps/acme-reviewer/installations/new';
    expect(await props()).toEqual({ signedIn: false, keeps, repositoriesUrl });
    requestHeaders.current.set('cookie', await app.signIn());
    expect(await props()).toEqual({ signedIn: true, keeps, repositoriesUrl });
  });

  it('leads to the own list at GitHub when it does not know the name of the App', async () => {
    vi.stubEnv('GITHUB_APP_SLUG', '');
    expect(await props()).toMatchObject({ repositoriesUrl: 'https://github.com/settings/installations' });
  });
});
