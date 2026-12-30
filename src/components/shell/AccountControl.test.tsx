// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Header from '@/components/shell/Header';
import type { SessionBody, Viewer } from '@/lib/account-protocol';
import { getClientSession, setClientSession } from '@/lib/session-client';

const { pathname, notify } = vi.hoisted(() => ({ pathname: { current: '/' }, notify: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => pathname.current }));
vi.mock('@/lib/notify', () => ({ notify, registerToaster: () => () => {} }));

const HERE = 'https://review.example.com';
const OCTOCAT: Viewer = { login: 'octocat', github: 'connected', reviewMode: 'single-agent' };
const at = (viewer: Viewer | null, origin = HERE): SessionBody => ({ enabled: true, origin, viewer });

const fetchMock = vi.fn<typeof fetch>();
const assign = vi.fn();
const reload = vi.fn();
/** The answers to the question who is signed in; signing out has its own. */
let session: SessionBody | 'missing' = at(null);
let signOut: () => Response | Promise<Response> = () => new Response(null, { status: 204 });
/** What the browser would do later. */
let idle: (() => void)[] = [];

/** Tabs of one browser: everything that is sent reaches the others. */
class Channel {
  static open = new Set<Channel>();
  static sent: unknown[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    Channel.open.add(this);
  }
  postMessage(data: unknown) {
    Channel.sent.push(data);
  }
  close() {
    Channel.open.delete(this);
  }
  static async say(data: unknown) {
    await act(async () => Channel.open.forEach((channel) => channel.onmessage?.({ data })));
  }
}

function setWidth(phone: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: !phone && query === '(min-width: 48rem)',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

/** Loads the header and lets everything arrive that comes after the page. */
async function show(body: SessionBody | 'missing') {
  session = body;
  const view = render(<Header />);
  await arrive();
  return view;
}
async function arrive() {
  await act(async () => idle.splice(0).forEach((task) => task()));
  await settle();
}
async function settle() {
  await act(async () => {
    await import('@/components/shell/AccountControl');
    await new Promise((resolve) => setTimeout(resolve));
  });
}
const main = () => screen.getByRole('navigation', { name: 'Main' });
const namesIn = (element: HTMLElement) =>
  [...element.querySelectorAll('a, button')].map((item) => item.getAttribute('aria-label') ?? item.textContent);

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Account, octocat' }));
  return screen.findByRole('menu', { name: 'Account' });
}

beforeEach(() => {
  setClientSession({ state: 'unknown' });
  pathname.current = '/';
  idle = [];
  Channel.open.clear();
  Channel.sent = [];
  signOut = () => new Response(null, { status: 204 });
  for (const mock of [notify, assign, reload]) mock.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url, init) => {
    if (init?.method === 'POST') return signOut();
    expect(url).toBe('/api/auth/session');
    return session === 'missing' ? new Response('', { status: 404 }) : Response.json(session);
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('location', { origin: HERE, href: `${HERE}/`, pathname: '/', search: '', hash: '', assign, reload });
  vi.stubGlobal('BroadcastChannel', Channel);
  vi.stubGlobal('requestIdleCallback', (task: () => void) => idle.push(task));
  vi.stubGlobal('cancelIdleCallback', () => undefined);
  setWidth(false);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = 'cr_signed_in=; Max-Age=0';
});

describe('the header without an account', () => {
  it.each<[string, SessionBody | 'missing']>([
    ['accounts are off', { enabled: false }],
    ['the server does not know the question', 'missing'],
    ['accounts work at another address only', at(OCTOCAT, 'https://reviews.example.org')],
  ])('is as it was when %s', async (_what, body) => {
    await show(body);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(namesIn(screen.getByRole('banner'))).toEqual(['CodeReview AI', 'Evals', 'GitHub', 'Theme']);
    expect(Channel.open.size).toBe(0);
  });

  it('is as it was when the question fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await show(at(OCTOCAT));
    expect(namesIn(screen.getByRole('banner'))).toEqual(['CodeReview AI', 'Evals', 'GitHub', 'Theme']);
  });

  it('asks only when the page has nothing better to do, and at once where somebody signed in', async () => {
    const { unmount } = render(<Header />);
    await settle();
    expect(idle).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
    unmount();

    document.cookie = 'cr_signed_in=1';
    idle = [];
    render(<Header />);
    await settle();
    expect(idle).toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('offers to sign in, before everything that was there already', async () => {
    await show(at(null));
    expect(namesIn(main())).toEqual(['Sign in', 'Evals', 'GitHub', 'Theme']);
    expect(screen.queryByRole('navigation', { name: 'Your account' })).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Sign in' });
    const form = button.closest('form') as HTMLFormElement;
    expect(form).toHaveAttribute('method', 'post');
    expect(form).toHaveAttribute('action', '/api/auth/github/start');

    window.location.pathname = '/r/AbCdEfGhIjKlMnOpQrStU_';
    window.location.hash = '#f2';
    const sent = vi.fn((event: Event) => event.preventDefault());
    form.addEventListener('submit', sent);
    fireEvent.click(button);
    expect(new FormData(form).get('returnTo')).toBe('/r/AbCdEfGhIjKlMnOpQrStU_#f2');
    fireEvent.click(button);
    expect(sent).toHaveBeenCalledOnce();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});

describe('the header of a signed-in person', () => {
  it('has their places beside the wordmark and the account before the rest', async () => {
    pathname.current = '/pulls';
    await show(at(OCTOCAT));
    expect(namesIn(screen.getByRole('banner'))).toEqual([
      'CodeReview AI',
      'Reviews',
      'Pull requests',
      'Account, octocat',
      'Evals',
      'GitHub',
      'Theme',
    ]);
    const places = within(screen.getByRole('navigation', { name: 'Your account' }));
    expect(places.getByRole('link', { name: 'Reviews' })).toHaveAttribute('href', '/reviews');
    expect(places.getByRole('link', { name: 'Reviews' })).not.toHaveAttribute('aria-current');
    expect(places.getByRole('link', { name: 'Pull requests' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Account, octocat' })).toHaveTextContent('octocat');
  });

  it('has a menu with Settings and Sign out, and gives the focus back', async () => {
    await show(at(OCTOCAT));
    const user = userEvent.setup();
    const menu = await openMenu(user);
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Settings', 'Sign out']);
    expect(items[0]).toHaveAttribute('href', '/settings');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Account, octocat' })).toHaveFocus());
  });

  it('has everything in the menu on a phone, and says whose it is', async () => {
    setWidth(true);
    await show(at(OCTOCAT));
    expect(screen.getByRole('button', { name: 'Account, octocat' })).toHaveTextContent('');
    const menu = await openMenu(userEvent.setup());
    expect(within(menu).getByText('Signed in as octocat')).toBeInTheDocument();
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Reviews',
      'Pull requests',
      'Settings',
      'Sign out',
    ]);
  });
});

describe('signing out in the header', () => {
  it('takes everything of the account off the page before it opens the start page', async () => {
    await show(at(OCTOCAT));
    const user = userEvent.setup();
    let answer: (response: Response) => void = () => undefined;
    signOut = () => new Promise((resolve) => (answer = resolve));
    assign.mockImplementation(() => {
      expect(namesIn(screen.getByRole('banner'))).toEqual(['CodeReview AI', 'Evals', 'GitHub', 'Theme']);
      expect(document.body).not.toHaveTextContent('octocat');
    });

    const menu = await openMenu(user);
    await user.click(within(menu).getByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Signing out' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('link', { name: 'Reviews' })).toBeInTheDocument();

    await act(async () => answer(new Response(null, { status: 204 })));
    await waitFor(() => expect(assign).toHaveBeenCalledOnce());
    expect(String(assign.mock.calls[0][0])).toBe(`${HERE}/`);
    expect(notify).not.toHaveBeenCalled();
    // The other tabs hear of it.
    expect(Channel.sent).toEqual([{ login: 'octocat' }, { login: null }]);
  });

  it('says so when it did not work, and stays', async () => {
    await show(at(OCTOCAT));
    const user = userEvent.setup();
    signOut = () => new Response('', { status: 503 });
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(notify).toHaveBeenCalledExactlyOnceWith('error', 'You are still signed in. Try again.'));
    expect(screen.getByRole('button', { name: 'Account, octocat' })).not.toHaveAttribute('aria-busy');
    expect(assign).not.toHaveBeenCalled();
    expect(Channel.sent).toEqual([{ login: 'octocat' }]);
  });
});

describe('several tabs', () => {
  it('ask again, with nothing private on them, when one of them has signed out', async () => {
    await show(at(OCTOCAT));
    let answer: (response: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await Channel.say({ login: null });
    expect(getClientSession()).toEqual({ state: 'unknown' });
    expect(namesIn(screen.getByRole('banner'))).toEqual(['CodeReview AI', 'Evals', 'GitHub', 'Theme']);
    await act(async () => answer(Response.json(at(null))));
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    // Nobody is left to listen, so nothing goes back and forth.
    expect(Channel.open.size).toBe(0);
  });

  it('load again when somebody else is signed in now', async () => {
    await show(at(OCTOCAT));
    session = at({ ...OCTOCAT, login: 'somebody' });
    await Channel.say({ login: 'somebody' });
    expect(reload).toHaveBeenCalledOnce();
  });

  it('leave each other alone while they agree, or when the server says that nothing changed', async () => {
    await show(at(OCTOCAT));
    await Channel.say({ login: 'octocat' });
    expect(fetchMock).toHaveBeenCalledOnce();
    await Channel.say('nonsense');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Account, octocat' })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it('do not hold a page back that the browser keeps for Back', async () => {
    await show(at(OCTOCAT));
    expect(Channel.open.size).toBe(1);
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(Channel.open.size).toBe(0);
  });

  it('are no reason to fail in a browser that cannot tell them', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    await show(at(OCTOCAT));
    expect(screen.getByRole('button', { name: 'Account, octocat' })).toBeInTheDocument();
  });
});
