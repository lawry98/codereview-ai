import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Settings, { generateMetadata } from '@/app/settings/page';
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
  it('is not there while accounts are off, in the tab neither', async () => {
    vi.stubEnv('GITHUB_APP_CLIENT_ID', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(Settings()).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(await generateMetadata()).toMatchObject({ title: 'Page not found', robots: { index: false } });
  });

  it('is not for search engines', async () => {
    expect(await generateMetadata()).toMatchObject({ title: 'Settings', robots: { index: false } });
  });

  it('knows whether somebody is signed in, and hands over nothing about them', async () => {
    const facts = { shareLinkDays: 7, automaticReviews: false };
    const repositoriesUrl = 'https://github.com/apps/acme-reviewer/installations/new';
    expect(await props()).toEqual({ signedIn: false, facts, repositoriesUrl });
    requestHeaders.current.set('cookie', await app.signIn());
    expect(await props()).toEqual({ signedIn: true, facts, repositoriesUrl });
  });

  it('knows whether the App reviews by itself here', async () => {
    vi.stubEnv('GITHUB_APP_ID', '12345');
    vi.stubEnv('GITHUB_APP_PRIVATE_KEY', ['-----BEGIN RSA PRIVATE KEY-----', 'AAAA', '-----END RSA PRIVATE KEY-----'].join('\n'));
    vi.stubEnv('GITHUB_APP_WEBHOOK_SECRET', 'made-up-for-this-test');
    expect(await props()).toMatchObject({ facts: { automaticReviews: true } });
  });

  it('leads to the own list at GitHub when it does not know the name of the App', async () => {
    vi.stubEnv('GITHUB_APP_SLUG', '');
    expect(await props()).toMatchObject({ repositoriesUrl: 'https://github.com/settings/installations' });
  });
});
