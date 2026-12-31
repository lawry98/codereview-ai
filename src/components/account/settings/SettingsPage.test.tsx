// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SettingsPage, { type SettingsPageProps } from '@/components/account/settings/SettingsPage';
import ThemeProvider from '@/components/ThemeProvider';
import { ACCOUNT_ERRORS, type AccountErrorCode, type SessionBody, type Viewer } from '@/lib/account-protocol';
import { getClientSession, setClientSession } from '@/lib/session-client';

const { forgetSavedRun } = vi.hoisted(() => ({ forgetSavedRun: vi.fn() }));
vi.mock('@/components/launch/review-memory', () => ({ forgetSavedRun }));

const HERE = 'https://review.example.com';
const OCTOCAT: Viewer = { login: 'octocat', github: 'connected', reviewMode: 'single-agent' };
const PROPS: SettingsPageProps = {
  signedIn: true,
  facts: { shareLinkDays: 30, automaticReviews: false },
  repositoriesUrl: 'https://github.com/apps/reviewer/installations/new',
};

type Answer = () => Response | Promise<Response>;
/** By method and path. What is not here fails. */
let answers: Record<string, Answer>;
const sent = vi.fn<(request: string, body: unknown) => void>();
const assign = vi.fn();

const at = (viewer: Viewer | null): SessionBody => ({ enabled: true, origin: HERE, viewer });
const refusal = (code: AccountErrorCode, error: string = ACCOUNT_ERRORS[code].message, headers?: HeadersInit): Answer =>
  () => Response.json({ error, code }, { status: ACCOUNT_ERRORS[code].status, headers });
/** An answer that comes when the test says so. */
function later() {
  let give: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => (give = resolve));
  return { answer: () => promise, give: (response: Response) => act(async () => give(response)) };
}

const page = (props: Partial<SettingsPageProps> = {}) => (
  <ThemeProvider>
    <SettingsPage {...PROPS} {...props} />
  </ThemeProvider>
);
async function show(viewer: Viewer | null = OCTOCAT, props: Partial<SettingsPageProps> = {}) {
  answers['GET /api/auth/session'] ??= () => Response.json(at(viewer));
  const view = render(page(props));
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
  return view;
}
const heading = () => screen.getByRole('heading', { level: 1 });
const sections = () => screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent);
const rowOf = (title: string) => screen.getByRole('heading', { level: 3, name: title }).parentElement as HTMLElement;
const press = (name: string, container = document.body) =>
  userEvent.click(within(container).getByRole('button', { name }));

beforeEach(() => {
  setClientSession({ state: 'unknown' });
  answers = {};
  sent.mockReset();
  forgetSavedRun.mockReset();
  assign.mockReset();
  document.cookie = 'cr_signed_in=1';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const request = `${init.method ?? 'GET'} ${url}`;
    sent(request, typeof init.body === 'string' ? JSON.parse(init.body) : undefined);
    const answer = answers[request];
    if (answer === undefined) throw new TypeError(`Failed to fetch ${request}`);
    return answer();
  });
  vi.stubGlobal('location', { origin: HERE, href: `${HERE}/settings`, pathname: '/settings', search: '', hash: '', assign });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.className = '';
  document.cookie = 'cr_signed_in=; Max-Age=0';
});

describe('/settings of a signed-in person', () => {
  it('has the account, this browser, GitHub and what is stored', async () => {
    await show();
    expect(heading()).toHaveTextContent('Settings');
    expect(screen.getByText('You are signed in as octocat.')).toBeInTheDocument();
    expect(sections()).toEqual(['Reviews', 'Appearance and keyboard', 'GitHub', 'Stored data']);
    const contents = within(screen.getByRole('navigation', { name: 'Contents' })).getAllByRole('link');
    for (const link of contents) {
      const target = document.querySelector(link.getAttribute('href') ?? '');
      expect(link).toHaveTextContent(within(target as HTMLElement).getByRole('heading', { level: 2 }).textContent ?? '?');
    }
    expect(contents).toHaveLength(4);
    expect(within(rowOf('Your own API key')).getByRole('link', { name: 'start page' })).toHaveAttribute('href', '/');
    expect(rowOf('Connection')).toHaveTextContent('Connected as octocat.');
    expect(screen.getByRole('link', { name: 'Change repositories on GitHub' })).toHaveAttribute('href', PROPS.repositoriesUrl);
    expect(rowOf('Connection')).toHaveTextContent('Only public repositories can be reviewed here.');
    expect(rowOf('What is kept')).toHaveTextContent(
      'The list keeps up to 300 reviews for 12 months. A review itself, with its findings and your notes, can be opened for 30 days.',
    );
  });

  it('is there before anybody knows who it is, with every control and nothing private', () => {
    const html = document.createElement('div');
    html.innerHTML = renderToString(page());
    expect([...html.querySelectorAll('h2')].map((item) => item.textContent)).toHaveLength(4);
    expect([...html.querySelectorAll('button:not([role=switch])')].map((item) => item.textContent)).toEqual([
      'Sign out',
      'Sign out everywhere',
      'Delete history',
      'Delete account data',
    ]);
    expect(html.querySelector('[role=status]')).toHaveTextContent('Loading your settings');
    expect(html).not.toHaveTextContent('octocat');
    expect(html.querySelectorAll('[type=radio]:checked')).toHaveLength(0);
  });

  it('says that the server does not answer, and tries again', async () => {
    answers['GET /api/auth/session'] = () => new Response('', { status: 503 });
    await show();
    expect(screen.getByRole('alert')).toHaveTextContent(ACCOUNT_ERRORS.unavailable.message);
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    answers['GET /api/auth/session'] = () => Response.json(at(OCTOCAT));
    await press('Try again');
    expect(await screen.findByText('You are signed in as octocat.')).toBeInTheDocument();
    await waitFor(() => expect(heading()).toHaveFocus());
  });

  it('says before the way to GitHub that the App also works by itself, when it does', async () => {
    // It follows "Only public repositories can be reviewed here", which does not hold for the App.
    const note = /^Only public .* here\. Separately from this website, the GitHub App reviews .* in every repository it is given, private ones too/;
    const { unmount } = await show();
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    unmount();
    await show(OCTOCAT, { facts: { shareLinkDays: 30, automaticReviews: true } });
    const link = screen.getByRole('link', { name: 'Change repositories on GitHub' });
    expect(screen.getByText(note).compareDocumentPosition(link)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('says that "Sign out everywhere" means this device as well', async () => {
    await show();
    expect(rowOf('All devices')).toHaveTextContent('Ends every sign-in of this account, this one included');
  });

  it('hands the focus on when the answer comes without a press', async () => {
    answers['GET /api/auth/session'] = () => new Response('', { status: 503 });
    await show();
    act(() => screen.getByRole('button', { name: 'Try again' }).focus());
    act(() => setClientSession({ state: 'signed_in', viewer: OCTOCAT }));
    expect(heading()).toHaveFocus();
  });

  it('asks for a new sign-in at GitHub when that is over', async () => {
    await show({ ...OCTOCAT, github: 'expired' });
    const row = rowOf('Connection');
    expect(row).toHaveTextContent('GitHub needs you to sign in again before you can list repositories or post.');
    const form = within(row).getByRole('button', { name: 'Sign in again' }).closest('form');
    expect(form).toHaveAttribute('action', '/api/auth/github/start');
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('/settings without a sign-in', () => {
  it('offers the way in and what the browser remembers', async () => {
    await show(null, { signedIn: false });
    expect(screen.getByText('Sign in to change what is saved to your account.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(sections()).toEqual(['Appearance and keyboard', 'What this site keeps when you sign in']);
  });

  it('takes everything of the account off the page when the sign-in ends meanwhile', async () => {
    await show();
    act(() => setClientSession({ state: 'signed_out' }));
    expect(heading()).toHaveTextContent('Settings');
    expect(screen.getByRole('alert')).toHaveTextContent('Your sign-in has ended. Sign in again.');
    expect(document.body).not.toHaveTextContent('octocat');
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
  });
});

describe('the multi-agent default', () => {
  const toggle = () => screen.getByRole('switch', { name: 'Multi-agent review by default' });

  it('moves at once and is saved', async () => {
    await show();
    const patch = later();
    answers['PATCH /api/account/settings'] = patch.answer;
    expect(toggle()).not.toBeChecked();
    await userEvent.click(toggle());
    expect(toggle()).toBeChecked();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    await patch.give(Response.json({ reviewMode: 'multi-agent', keeps: { maxReviews: 300, days: 365, shareLinkDays: 30 } }));
    expect(sent).toHaveBeenLastCalledWith('PATCH /api/account/settings', { reviewMode: 'multi-agent' });
    expect(screen.getByText('Saved')).toHaveAttribute('role', 'status');
    expect(toggle()).toBeChecked();
    // The start page reads it from here.
    expect(getClientSession()).toMatchObject({ viewer: { reviewMode: 'multi-agent' } });
  });

  it.each<[string, Answer, string]>([
    ['the connection is lost', () => Promise.reject(new TypeError()), 'Not saved. Try again.'],
    ['the server is down', refusal('unavailable'), 'Not saved. Try again.'],
    [
      'there were too many changes',
      refusal('rate_limited', undefined, { 'Retry-After': '61' }),
      'Not saved. Too many requests. Try again in 2 minutes.',
    ],
  ])('goes back when %s', async (_what, answer, message) => {
    await show();
    answers['PATCH /api/account/settings'] = answer;
    await userEvent.click(toggle());
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(toggle()).not.toBeChecked();
    expect(toggle()).toHaveAccessibleDescription(message);
  });

  it('keeps the last of several quick changes, and sends one at a time', async () => {
    await show();
    const first = later();
    answers['PATCH /api/account/settings'] = first.answer;
    await userEvent.click(toggle());
    await userEvent.click(toggle());
    await userEvent.click(toggle());
    const changes = () => sent.mock.calls.filter(([request]) => request.startsWith('PATCH'));
    expect(changes()).toHaveLength(1);
    const last = later();
    answers['PATCH /api/account/settings'] = last.answer;
    await first.give(Response.json({ reviewMode: 'multi-agent', keeps: { maxReviews: 300, days: 365, shareLinkDays: 30 } }));
    await waitFor(() => expect(changes()).toHaveLength(2));
    expect(changes()[1][1]).toEqual({ reviewMode: 'multi-agent' });
    await last.give(Response.json({ reviewMode: 'multi-agent', keeps: { maxReviews: 300, days: 365, shareLinkDays: 30 } }));
    expect(toggle()).toBeChecked();
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });
});

describe('what this browser remembers', () => {
  it('sets the theme and the single-key shortcuts at once, without the server', async () => {
    await show(null, { signedIn: false });
    sent.mockReset();
    const themes = screen.getByRole('radiogroup', { name: 'Theme' });
    expect(within(themes).getByRole('radio', { name: 'System' })).toBeChecked();
    await userEvent.click(within(themes).getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement).toHaveClass('dark');
    expect(within(themes).getByRole('radio', { name: 'Dark' })).toBeChecked();
    await userEvent.click(screen.getByRole('switch', { name: 'Single-key shortcuts' }));
    expect(localStorage.getItem('codereview:shortcuts')).toBe('false');
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('signing out', () => {
  it('leaves for the start page', async () => {
    await show();
    answers['POST /api/auth/sign-out'] = () => new Response(null, { status: 204 });
    assign.mockImplementation(() => expect(document.body).not.toHaveTextContent('octocat'));
    await press('Sign out');
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    // The person wanted it, so nothing says that the sign-in has ended.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says that it did not work, beside the button', async () => {
    await show();
    answers['POST /api/auth/sign-out'] = refusal('unavailable');
    await press('Sign out');
    expect(await screen.findByRole('alert')).toHaveTextContent('You are still signed in. Try again.');
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveFocus();
  });

  it('everywhere: leaves when GitHub has confirmed it', async () => {
    await show();
    const end = later();
    answers['POST /api/auth/sign-out'] = end.answer;
    await press('Sign out everywhere');
    expect(screen.getByRole('button', { name: 'Signing out' })).toHaveAttribute('aria-busy', 'true');
    await end.give(Response.json({ githubRevoked: true }));
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(sent).toHaveBeenLastCalledWith('POST /api/auth/sign-out', { everywhere: true });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('everywhere: says what is left to do when GitHub has not', async () => {
    await show();
    answers['POST /api/auth/sign-out'] = () => Response.json({ githubRevoked: false });
    // What a screen reader would hear on the way: that the sign-in has ended is no news to somebody who just ended it.
    const alerts: string[] = [];
    const observer = new MutationObserver(() => {
      const alert = screen.queryByRole('alert');
      if (alert !== null) alerts.push(alert.textContent ?? '');
    });
    observer.observe(document.body, { childList: true, subtree: true });
    await press('Sign out everywhere');
    await waitFor(() => expect(heading()).toHaveTextContent('You are signed out'));
    observer.disconnect();
    expect(alerts).toEqual([]);
    expect(heading()).toHaveFocus();
    expect(document.body).toHaveTextContent('GitHub did not confirm that access has ended. You can end it on GitHub.');
    expect(screen.getByRole('link', { name: 'Open GitHub settings' })).toHaveAttribute(
      'href',
      'https://github.com/settings/apps/authorizations',
    );
    expect(document.body).not.toHaveTextContent('octocat');
    expect(assign).not.toHaveBeenCalled();
  });

  it('everywhere: keeps the page when it did not work', async () => {
    await show();
    answers['POST /api/auth/sign-out'] = refusal('unavailable');
    await press('Sign out everywhere');
    expect(await within(rowOf('All devices')).findByRole('alert')).toHaveTextContent(ACCOUNT_ERRORS.unavailable.message);
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toHaveFocus();
    expect(screen.getByText('You are signed in as octocat.')).toBeInTheDocument();
  });

  it('everywhere: asks for a new sign-in when this one was over already', async () => {
    await show();
    answers['POST /api/auth/sign-out'] = refusal('signed_out');
    await press('Sign out everywhere');
    expect(await screen.findByText('Your sign-in has ended. Sign in again.')).toBeInTheDocument();
    expect(heading()).toHaveTextContent('Settings');
  });
});

describe('deleting', () => {
  const history = (count: number): Answer => () => Response.json({ items: Array.from({ length: count }, () => ({})) });

  it('the history: asks first, with the number of reviews and the focus on Cancel', async () => {
    await show();
    answers['GET /api/account/history'] = history(24);
    await press('Delete history');
    const dialog = await screen.findByRole('dialog', { name: 'Delete your review history?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await waitFor(() =>
      expect(dialog).toHaveAccessibleDescription(
        '24 reviews, your notes on them and their share links are deleted. Links of reviews that are no longer in your list end by themselves within 30 days. What you posted to GitHub stays there. This cannot be undone.',
      ),
    );
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Delete history' })).toHaveFocus();
    expect(sent.mock.calls.filter(([request]) => request.startsWith('DELETE'))).toEqual([]);
  });

  it.each([
    [1, '1 review, your notes on it and its share link are deleted.'],
    [0, 'Your reviews, your notes on them and their share links are deleted.'],
  ])('the history: has the right words for %i', async (count, words) => {
    await show();
    answers['GET /api/account/history'] = history(count);
    await press('Delete history');
    expect(await screen.findByText(words, { exact: false })).toBeInTheDocument();
  });

  it('the history: deletes it and says so where the button is', async () => {
    await show();
    answers['GET /api/account/history'] = refusal('unavailable');
    const remove = later();
    answers['DELETE /api/account/history'] = remove.answer;
    await press('Delete history');
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Your reviews, your notes on them');
    await press('Delete history', dialog);
    expect(within(dialog).getByRole('button', { name: 'Deleting' })).toHaveAttribute('aria-busy', 'true');
    // It is on its way: leaving the question would not stop it.
    await userEvent.keyboard('{Escape}');
    expect(dialog).toBeInTheDocument();
    await remove.give(new Response(null, { status: 204 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent).toHaveBeenLastCalledWith('DELETE /api/account/history', { confirm: 'delete-history' });
    expect(within(rowOf('Review history')).getByRole('status')).toHaveTextContent('Your history is deleted.');
    expect(forgetSavedRun).toHaveBeenCalledExactlyOnceWith('all');
    expect(screen.getByRole('button', { name: 'Delete history' })).toHaveFocus();
  });

  it('the history: keeps the question and says why when it did not work', async () => {
    await show();
    answers['DELETE /api/account/history'] = refusal('unavailable');
    await press('Delete history');
    const dialog = await screen.findByRole('dialog');
    await press('Delete history', dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(ACCOUNT_ERRORS.unavailable.message);
    expect(within(dialog).getByRole('button', { name: 'Delete history' })).toHaveFocus();
  });

  it('closes the question while the page does not know who is signed in', async () => {
    await show();
    answers['GET /api/account/history'] = history(24);
    await press('Delete history');
    await screen.findByText('24 reviews', { exact: false });
    act(() => setClientSession({ state: 'unknown' }));
    await waitFor(() => expect(document.body).not.toHaveTextContent('24 reviews'));
    expect(document.body).not.toHaveTextContent('octocat');
  });

  async function deleteData(answer: Answer) {
    await show();
    answers['DELETE /api/account/data'] = answer;
    await press('Delete account data');
    const dialog = await screen.findByRole('dialog', { name: 'Delete your account data?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await press('Delete account data', dialog);
    return dialog;
  }

  it('all data: leaves for the start page', async () => {
    await deleteData(() => Response.json({ githubRevoked: true }));
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(sent).toHaveBeenLastCalledWith('DELETE /api/account/data', { confirm: 'delete-everything' });
    expect(forgetSavedRun).toHaveBeenCalledExactlyOnceWith('all');
    expect(document.body).not.toHaveTextContent('octocat');
  });

  it('all data: says what is left to do when GitHub did not confirm its part', async () => {
    await deleteData(() => Response.json({ githubRevoked: false }));
    await waitFor(() => expect(heading()).toHaveTextContent('Your data is deleted'));
    expect(heading()).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Open GitHub settings' })).toBeInTheDocument();
  });

  it('all data: keeps the question when nothing was done', async () => {
    const dialog = await deleteData(refusal('unavailable'));
    expect(forgetSavedRun).not.toHaveBeenCalled();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(ACCOUNT_ERRORS.unavailable.message);
    expect(screen.getByRole('button', { name: 'Delete account data' })).toHaveFocus();
  });

  it('all data: asks to sign in once more when only the sign-ins could be ended', async () => {
    const message = 'You are signed out, but some of your data is still here. Sign in again and delete it once more.';
    await deleteData(() => {
      document.cookie = 'cr_signed_in=; Max-Age=0';
      return refusal('unavailable', message)();
    });
    await waitFor(() => expect(heading()).toHaveTextContent('Not everything is deleted'));
    expect(heading()).toHaveFocus();
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('octocat');
    expect(getClientSession()).toEqual({ state: 'signed_out' });
  });
});
