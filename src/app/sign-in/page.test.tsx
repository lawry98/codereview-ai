// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SignInPage, { metadata } from '@/app/sign-in/page';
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
const returnTo = () => {
  const form = screen.getByRole('button', { name: 'Sign in with GitHub' }).closest('form') as HTMLFormElement;
  return new FormData(form).get('returnTo');
};

describe('/sign-in', () => {
  it('is not there while accounts are off', async () => {
    vi.stubEnv('SESSION_SECRET', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(show()).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
  });

  it('is not for search engines', () => {
    expect(metadata).toMatchObject({ title: 'Sign in', robots: { index: false } });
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
  });

  it('prints nothing of the address, and follows it to no other site', async () => {
    await show({ reason: '<b>Call 555-0100</b>', returnTo: '//evil.example' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('555-0100');
    expect(returnTo()).toBe('/');
  });

  it('takes a doubled parameter for none', async () => {
    await show({ reason: ['denied', 'failed'], returnTo: ['/pulls', '/reviews'] });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(returnTo()).toBe('/');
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
