// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SignInPage, { generateMetadata } from '@/app/sign-in/page';
import { AUTOMATIC_REVIEWS_NOTE } from '@/components/account/site-facts';
import { setClientSession } from '@/lib/session-client';
import { installAccounts, type TestAccounts } from '@/test/account-fixtures';

const { requestHeaders } = vi.hoisted(() => ({ requestHeaders: { current: new Headers() } }));
vi.mock('next/headers', () => ({ headers: async () => requestHeaders.current }));

let app: TestAccounts;
beforeEach(() => {
  app = installAccounts();
  requestHeaders.current = new Headers({ host: 'reviews.example.com' });
  setClientSession({ state: 'signed_out' });
});
afterEach(() => {
  cleanup();
  app.restore();
  vi.restoreAllMocks();
});

const show = async (query: Record<string, string | string[]> = {}) =>
  render(await SignInPage({ searchParams: Promise.resolve(query) }));
const titleOf = async (query: Record<string, string | string[]> = {}) =>
  (await generateMetadata({ searchParams: Promise.resolve(query) })).title;
const returnTo = () => {
  const form = screen.getByRole('button', { name: 'Sign in with GitHub' }).closest('form') as HTMLFormElement;
  return new FormData(form).get('returnTo');
};

describe('/sign-in', () => {
  it('is not there while accounts are off', async () => {
    vi.stubEnv('SESSION_SECRET', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(show()).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    expect(await titleOf()).toBe('Page not found');
    expect(await titleOf({ reason: 'denied' })).toBe('Page not found');
  });

  it('is not for search engines', async () => {
    expect(await generateMetadata({ searchParams: Promise.resolve({}) })).toMatchObject({
      title: 'Sign in',
      robots: { index: false },
    });
  });

  it('has the way in and leads to the start page', async () => {
    await show();
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(returnTo()).toBe('/');
  });

  it.each([
    ['denied', 'You did not allow access on GitHub, so you are not signed in.'],
    ['expired', 'That took too long. Try again.'],
    ['busy', 'Too many attempts. Try again in a few minutes.'],
    ['failed', 'GitHub did not complete the sign-in. Try again.'],
  ])('says why it did not work (%s) and keeps the place to go to', async (reason, text) => {
    await show({ reason, returnTo: '/pulls?repo=acme/web' });
    expect(screen.getByRole('alert')).toHaveTextContent(text);
    expect(returnTo()).toBe('/pulls?repo=acme/web');
    expect(await titleOf({ reason })).toBe('Not signed in');
  });

  it('marks the way back to a review, so that its page can say what the sign-in does not change', async () => {
    await show({ returnTo: '/r/AbCdEfGhIjKlMnOpQrStU_#f2' });
    expect(returnTo()).toBe('/r/AbCdEfGhIjKlMnOpQrStU_?signed-in=1#f2');
  });

  it('prints nothing of the address, and follows it to no other site', async () => {
    const reason = '<b>Call 555-0100</b>';
    expect(await titleOf({ reason })).toBe('Sign in');
    await show({ reason, returnTo: '//evil.example' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('555-0100');
    expect(returnTo()).toBe('/');
  });

  it('takes a doubled parameter for none', async () => {
    await show({ reason: ['denied', 'failed'], returnTo: ['/pulls', '/reviews'] });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(returnTo()).toBe('/');
  });

  it('says what the App does by itself only where it does', async () => {
    const { unmount } = await show();
    expect(document.body).toHaveTextContent('Nothing is posted until you have seen the exact text and pressed Post.');
    expect(document.body).not.toHaveTextContent('by itself');
    unmount();
    vi.stubEnv('GITHUB_APP_ID', '12345');
    vi.stubEnv('GITHUB_APP_PRIVATE_KEY', ['-----BEGIN RSA PRIVATE KEY-----', 'AAAA', '-----END RSA PRIVATE KEY-----'].join('\n'));
    vi.stubEnv('GITHUB_APP_WEBHOOK_SECRET', 'made-up-for-this-test');
    await show();
    expect(document.body).toHaveTextContent('From this site, nothing is posted until');
    expect(document.body).toHaveTextContent(AUTOMATIC_REVIEWS_NOTE);
  });

  it('says how long a review can be opened, and that private repositories cannot be reviewed', async () => {
    vi.stubEnv('SHARE_TTL_DAYS', '7');
    await show();
    expect(document.body).toHaveTextContent('The list keeps up to 300 reviews for 12 months. A review itself, with its findings and your notes, can be opened for 7 days.');
    expect(document.body).toHaveTextContent('Private repositoriesThey cannot be reviewed here.');
  });

  it('has nothing to ask of somebody who is signed in', async () => {
    const cookie = await app.signIn();
    requestHeaders.current.set('cookie', cookie);
    setClientSession({ state: 'signed_in', viewer: { login: 'octocat', github: 'connected', reviewMode: 'single-agent' } });
    await show({ reason: 'failed' });
    expect(screen.getByText('You are signed in as octocat.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in with GitHub' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a review' })).toHaveAttribute('href', '/');
  });
});
