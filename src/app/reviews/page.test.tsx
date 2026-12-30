import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Reviews, { generateMetadata } from '@/app/reviews/page';
import type ReviewsPage from '@/components/account/reviews/ReviewsPage';
import { installAccounts, type TestAccounts } from '@/test/account-fixtures';

const { requestHeaders } = vi.hoisted(() => ({ requestHeaders: { current: new Headers() } }));
vi.mock('next/headers', () => ({ headers: async () => requestHeaders.current }));

let app: TestAccounts;
beforeEach(() => {
  app = installAccounts({ env: { SHARE_TTL_DAYS: '7' } });
  requestHeaders.current = new Headers({ host: 'reviews.example.com' });
});
afterEach(() => {
  app.restore();
  vi.restoreAllMocks();
});

const props = async () => ((await Reviews()) as ReactElement<Parameters<typeof ReviewsPage>[0]>).props;

describe('/reviews', () => {
  it('is not there while accounts are off, in the tab neither', async () => {
    vi.stubEnv('GITHUB_APP_CLIENT_ID', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(Reviews()).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(await generateMetadata()).toMatchObject({ title: 'Page not found', robots: { index: false } });
  });

  it('is not for search engines', async () => {
    expect(await generateMetadata()).toMatchObject({ title: 'Reviews', robots: { index: false } });
  });

  it('gets the names of the examples and the facts of this site, and nothing about the person', async () => {
    requestHeaders.current.set('cookie', await app.signIn());
    const { examples, ...others } = await props();
    expect(others).toEqual({ signedIn: true, facts: { shareLinkDays: 7, automaticReviews: false } });
    expect(examples['ts-sql-injection']).toMatch(/^[A-Z][^()]+$/);
  });
});
