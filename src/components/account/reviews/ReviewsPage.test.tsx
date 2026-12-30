// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ReviewsPage from '@/components/account/reviews/ReviewsPage';
import {
  ACCOUNT_ERRORS,
  accountRunEndpoint,
  type AccountErrorCode,
  HISTORY_ENDPOINT,
  type HistoryItem,
  SESSION_ENDPOINT,
  type Viewer,
} from '@/lib/account-protocol';
import { getClientSession, setClientSession } from '@/lib/session-client';
import { historyItem } from '@/test/history-items';

vi.mock('next/navigation', () => import('@/test/navigation'));

const OCTOCAT: Viewer = { login: 'octocat', github: 'connected', reviewMode: 'single-agent' };
const FACTS = { shareLinkDays: 30, automaticReviews: false };
const EXAMPLES = { 'ts-sql-injection': 'Product search endpoint' };
/** A Tuesday. */
const NOW = new Date('2026-12-29T14:05:00.000Z');

const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const pull = (repo: string, number: number): Partial<HistoryItem> => ({
  target: { kind: 'github_pr', owner: 'acme', repo, number },
  label: `acme/${repo}#${number}`,
});

const TYPICAL: HistoryItem[] = [
  historyItem({ ...pull('api', 418), title: 'Rotate tokens', critical: 2, warning: 3, info: 1, resolved: 2, dismissed: 1 }),
  historyItem({
    ...pull('web', 7),
    title: 'Upgrade the router',
    createdAt: daysAgo(8),
    warning: 1,
    mode: 'multi-agent',
    costUsd: 0.004,
    score: 9,
  }),
  historyItem({
    target: { kind: 'demo', slug: 'ts-sql-injection' },
    label: 'demo/ts-sql-injection',
    title: null,
    createdAt: daysAgo(15),
    score: 10,
  }),
  historyItem({ ...pull('api', 409), title: null, createdAt: daysAgo(22), status: 'error', score: null, costUsd: null }),
  historyItem({ ...pull('api', 400), title: 'Old one', createdAt: daysAgo(80), info: 1, linkAlive: false, costUsd: null }),
];

const refusal = (code: AccountErrorCode, headers: Record<string, string> = {}) =>
  Response.json({ code, error: ACCOUNT_ERRORS[code].message }, { status: ACCOUNT_ERRORS[code].status, headers });

type Handler = () => Response | Promise<Response>;
let history: Handler;
let remove: (runId: string) => Response | Promise<Response>;
let viewer: Viewer | null;
const fetchMock = vi.fn<typeof fetch>();

const deleted = () =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([input]) => String(input));

beforeEach(() => {
  vi.setSystemTime(NOW);
  viewer = OCTOCAT;
  history = () => Response.json({ items: TYPICAL });
  remove = () => new Response(null, { status: 204 });
  setClientSession({ state: 'unknown' });
  window.history.replaceState(null, '', '/reviews');
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const path = String(input);
    if (path === SESSION_ENDPOINT) return Response.json({ enabled: true, origin: window.location.origin, viewer });
    if (path === HISTORY_ENDPOINT) return history();
    if (init?.method === 'DELETE') return remove(decodeURIComponent(path.split('/').at(-1) ?? ''));
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('scrollTo', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

const items = (entries: HistoryItem[]) => {
  history = () => Response.json({ items: entries });
};

async function open(signedIn = true) {
  const user = userEvent.setup();
  const view = render(<ReviewsPage signedIn={signedIn} examples={EXAMPLES} facts={FACTS} />);
  await waitFor(() => expect(getClientSession().state).not.toBe('unknown'));
  return { user, ...view };
}
/** Opened, with the list there. */
async function openList() {
  const opened = await open();
  await screen.findByRole('textbox', { name: 'Search reviews' });
  return opened;
}

const rows = () => within(screen.getByRole('list', { name: /reviews?$/ })).getAllByRole('listitem');
const rowOf = (text: string) => screen.getByText(text).closest('li') as HTMLElement;
const figures = () =>
  Object.fromEntries(
    [...screen.getByLabelText('In this period').querySelectorAll('div')].map((figure) => [
      figure.querySelector('dt')?.textContent,
      figure.querySelector('dd')?.textContent,
    ]),
  );
const announced = () => screen.getAllByRole('status').map((region) => region.textContent).join('|');

describe('before anything is there', () => {
  it('has the heading and the period at once, and says once what loads', async () => {
    history = () => new Promise(() => undefined);
    await open();
    expect(screen.getByRole('heading', { level: 1, name: 'Reviews' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '13 weeks' })).toHaveAttribute('aria-pressed', 'true');
    expect(announced()).toBe('Loading your reviews');
  });

  it('shows nothing private before it is known who is signed in', async () => {
    let answer: (response: Response) => void = () => undefined;
    const known = new Promise<Response>((resolve) => (answer = resolve));
    const real = fetchMock.getMockImplementation() as typeof fetch;
    fetchMock.mockImplementation((input, init) => (String(input) === SESSION_ENDPOINT ? known : real(input, init)));
    render(<ReviewsPage signedIn examples={EXAMPLES} facts={FACTS} />);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    // The data was asked for at once, together with the session.
    expect(fetchMock.mock.calls.map(([input]) => input)).toContain(HISTORY_ENDPOINT);
    expect(screen.queryByText('Rotate tokens')).not.toBeInTheDocument();
    await act(async () => answer(Response.json({ enabled: true, origin: window.location.origin, viewer })));
    expect(await screen.findByText('Rotate tokens')).toBeInTheDocument();
  });

  it('offers to sign in when nobody is, and asks for no reviews', async () => {
    viewer = null;
    await open(false);
    expect(screen.getByText('Sign in to see the reviews you started.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => input)).not.toContain(HISTORY_ENDPOINT);
  });
});

describe('the reviews', () => {
  it('have figures that are the sum of the chart, and a list of the same reviews', async () => {
    await openList();
    expect(figures()).toEqual({ reviews: '5', findings: '8', handled: '3' });
    expect(screen.getByText(/at list price/)).toHaveTextContent(
      'About $0.08 at list price for 3 of 5 reviews. 1 review failed. Handled means you resolved or dismissed it. ' +
        'Reviews stay in this list for 12 months and can be opened for 30 days.',
    );
    expect(rows()).toHaveLength(5);
    expect(screen.getByRole('heading', { level: 2, name: '5 reviews' })).toBeInTheDocument();

    const table = screen.getByRole('table', { name: 'Findings per week', hidden: true });
    const cells = within(table)
      .getAllByRole('row', { hidden: true })
      .slice(1)
      .map((row) => [...row.querySelectorAll('td')].map((cell) => Number(cell.textContent)));
    expect(cells).toHaveLength(13);
    const sums = cells.reduce((sum, row) => sum.map((value, index) => value + row[index]));
    expect(sums).toEqual([5, 2, 4, 2, 8]);
    expect(screen.getByRole('img')).toHaveAccessibleName(
      /^Findings per week from 5 October to 29 December 2026: 2 critical, 4 warnings and 2 info in 5 reviews\./,
    );
  });

  it('say in each row what it was, what it found and what is left', async () => {
    await openList();
    const first = rowOf('Rotate tokens');
    expect(within(first).getByRole('link', { name: 'Rotate tokens' })).toHaveAttribute('href', `/r/${TYPICAL[0].runId}`);
    expect(first).toHaveTextContent('acme/api#41829 Dec 2026About $0.04');
    expect(first).toHaveTextContent('2 critical,3 warning,1 info,3 handled,');
    expect(first).toHaveTextContent('score 4 of 10');

    const second = rowOf('Upgrade the router');
    expect(second).toHaveTextContent('Multi-agentUnder $0.01');
    expect(second).not.toHaveTextContent('critical');

    // An example has its name, a failed review no figures, and an expired one no link.
    expect(rowOf('Product search endpoint')).toHaveTextContent('No findings');
    expect(rowOf('Product search endpoint')).not.toHaveTextContent('demo/');
    expect(rowOf('acme/api#409')).toHaveTextContent('Failed');
    const old = rowOf('Old one');
    expect(old).toHaveTextContent('No longer available');
    expect(within(old).queryByRole('link')).not.toBeInTheDocument();
  });

  it.each<[string, Partial<HistoryItem>, string]>([
    ['a limit ended before it found anything', { stoppedEarly: true }, 'Stopped early'],
    ['no AI has judged', { simulated: true }, 'Nothing reported'],
  ])('that %s are not called clean and have no score', async (_case, change, words) => {
    items([historyItem({ title: 'This one', score: 9, ...change })]);
    await openList();
    const row = rowOf('This one');
    expect(row).toHaveTextContent(words);
    expect(row).not.toHaveTextContent(/No findings|score|\/10/);
  });

  it('that a limit ended say so beside what they found, in the row and for all of them', async () => {
    items([historyItem({ title: 'Cut off', stoppedEarly: true, info: 2 }), historyItem({ createdAt: daysAgo(9), info: 1 })]);
    await openList();
    expect(rowOf('Cut off')).toHaveTextContent('Stopped early');
    expect(rowOf('Cut off')).toHaveTextContent('score 4 of 10');
    expect(screen.getByText(/1 review stopped early and may be incomplete\./)).toBeInTheDocument();
  });

  it('name the score, also for those who see it', async () => {
    await openList();
    expect(within(rowOf('Rotate tokens')).getByTitle('Score 4 of 10')).toHaveTextContent('Score 4/10');
  });

  it('say how long they can be opened only when one can not any more', async () => {
    items([historyItem({ info: 1 })]);
    await openList();
    expect(screen.queryByText(/can be opened for/)).not.toBeInTheDocument();
  });

  it('change with the period, and the focus stays', async () => {
    const { user } = await openList();
    await user.click(screen.getByRole('button', { name: '5 weeks' }));
    expect(screen.getByRole('button', { name: '5 weeks' })).toHaveFocus();
    expect(figures()).toEqual({ reviews: '4', findings: '7', handled: '3' });
    expect(rows()).toHaveLength(4);
    await waitFor(() => expect(announced()).toBe('4 reviews, 7 findings'));
    await user.click(screen.getByRole('button', { name: '12 months' }));
    expect(screen.getByRole('heading', { name: 'Findings per month' })).toBeInTheDocument();
  });

  it('change with the repository; examples are one of them', async () => {
    const { user } = await openList();
    const choices = within(screen.getByRole('list', { name: 'Repositories' })).getAllByRole('button');
    expect(choices.map((choice) => choice.textContent)).toEqual([
      'All repositories 5 reviews',
      'acme/api 3 reviews',
      'acme/web 1 review',
      'Examples 1 review',
    ]);
    await user.click(choices[1]);
    expect(figures()).toEqual({ reviews: '3', findings: '7', handled: '3' });
    await user.click(screen.getByRole('button', { name: /^Examples/ }));
    expect(rows()).toHaveLength(1);
  });

  it('have no list of repositories for only one', async () => {
    items([historyItem(), historyItem({ createdAt: daysAgo(9), info: 1 })]);
    await openList();
    expect(screen.queryByRole('list', { name: 'Repositories' })).not.toBeInTheDocument();
  });

  it('that are simulated count only when there are no others, and the page says so', async () => {
    const simulated = historyItem({ simulated: true, critical: 3, costUsd: null });
    items([simulated, simulated, historyItem({ info: 1 })].map((item, n) => ({ ...item, runId: `s${n}` })));
    const { unmount } = await openList();
    expect(figures()).toMatchObject({ review: '1', finding: '1' });
    expect(screen.getByText(/2 simulated reviews are listed but not counted\./)).toBeInTheDocument();
    expect(rows()).toHaveLength(3);
    unmount();

    items([simulated]);
    await openList();
    expect(figures()).toMatchObject({ review: '1', findings: '3' });
    expect(screen.getByText('Simulated.')).toBeInTheDocument();
    expect(screen.queryByText(/not counted/)).not.toBeInTheDocument();
  });

  it('get no chart from one review, but words', async () => {
    items([historyItem({ critical: 1 })]);
    await openList();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByText(/^The only review is from the week of 28 December 2026: 1 critical\./)).toBeInTheDocument();
  });

  it('show what a week has when the pointer is on it', async () => {
    const { user } = await openList();
    const column = screen.getByRole('img').querySelector('[data-column="12"]') as Element;
    await user.hover(column);
    expect(screen.getByText('Week of 28 Dec 2026: 1 review, 2 critical, 3 warnings, 1 info')).toBeInTheDocument();
    await user.unhover(column);
    expect(screen.getByText('A problem found again in a later review counts again.')).toBeInTheDocument();
  });

  it('come 50 at a time, and the first new one takes the focus', async () => {
    items(Array.from({ length: 120 }, (_, n) => historyItem({ title: `Change ${n}`, info: n % 2, createdAt: daysAgo(n / 4) })));
    const { user } = await openList();
    expect(rows()).toHaveLength(50);
    await user.click(screen.getByRole('button', { name: 'Show 50 more' }));
    expect(rows()).toHaveLength(100);
    expect(screen.getByRole('link', { name: 'Change 50' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Show 20 more' }));
    expect(rows()).toHaveLength(120);
    expect(screen.queryByRole('button', { name: /^Show \d/ })).not.toBeInTheDocument();
  });
});

describe('search', () => {
  it('finds by repository, title and the name of an example, and says how many', async () => {
    const { user } = await openList();
    const field = screen.getByRole('textbox', { name: 'Search reviews' });
    await user.type(field, 'API tok');
    expect(rows()).toHaveLength(1);
    expect(screen.getByRole('heading', { name: '1 of 5 reviews' })).toBeInTheDocument();
    await waitFor(() => expect(announced()).toBe('1 review'));
    await user.keyboard('{Escape}');
    expect(field).toHaveValue('');
    expect(rows()).toHaveLength(5);
    await user.type(field, 'product search');
    expect(rows()).toHaveLength(1);
  });

  it('that finds nothing can be cleared, and the field gets the focus', async () => {
    const { user } = await openList();
    await user.type(screen.getByRole('textbox', { name: 'Search reviews' }), 'nothing like this');
    expect(screen.getByText('No reviews match this search.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('textbox', { name: 'Search reviews' })).toHaveFocus();
    expect(rows()).toHaveLength(5);
  });
});

describe('nothing to show', () => {
  it('says how to get a first review', async () => {
    items([]);
    await open();
    expect(await screen.findByRole('heading', { name: 'No reviews yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a review' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'your pull requests' })).toHaveAttribute('href', '/pulls');
    expect(screen.queryByRole('group', { name: 'Period' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('In this period')).not.toBeInTheDocument();
  });

  it('offers a longer period', async () => {
    items([historyItem({ createdAt: daysAgo(200), info: 1 })]);
    const { user } = await open();
    expect(await screen.findByText(/^No reviews in the last 13 weeks\./)).toBeInTheDocument();
    expect(figures()).toEqual({ reviews: '0', findings: '0', handled: '0' });
    expect(screen.queryByText(/Handled means/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show 12 months' }));
    expect(screen.getByRole('button', { name: '12 months' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '12 months' })).toHaveFocus();
    expect(rows()).toHaveLength(1);
  });

  it('names a repository without a review in the period', async () => {
    items([historyItem({ ...pull('api', 1), info: 1 }), historyItem({ ...pull('web', 2), createdAt: daysAgo(60) })]);
    const { user } = await openList();
    await user.click(screen.getByRole('button', { name: /^acme\/web/ }));
    await user.click(screen.getByRole('button', { name: '5 weeks' }));
    expect(screen.getByText(/^No reviews of acme\/web in the last 5 weeks\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'acme/web 0 reviews' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('when it fails', () => {
  it('says so, and tries again with the focus in place', async () => {
    history = () => refusal('unavailable');
    const { user } = await open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your reviews could not be loaded. Try again in a moment.');
    expect(screen.getByRole('group', { name: 'Period' })).toBeInTheDocument();
    items(TYPICAL);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Rotate tokens' })).toHaveFocus());
  });

  it('has no button before another try can work', async () => {
    history = () => refusal('rate_limited', { 'retry-after': '240' });
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests. Try again in 4 minutes.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('takes everything private away when the sign-in has ended', async () => {
    const { user } = await openList();
    remove = () => refusal('signed_out');
    await user.click(screen.getAllByRole('button', { name: /^Delete the review of/ })[0]);
    await user.click(screen.getByRole('button', { name: 'Delete review' }));
    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your sign-in has ended. Sign in again.');
    expect(document.body).not.toHaveTextContent(/acme|Rotate|reviews|\$/);
    expect(screen.getByRole('heading', { level: 1, name: 'Reviews' })).toBeInTheDocument();
  });

  it('asks for the reviews again when the sign-in had to be checked again', async () => {
    await openList();
    act(() => setClientSession({ state: 'unknown' }));
    expect(screen.queryByText('Rotate tokens')).not.toBeInTheDocument();
    items([historyItem({ title: 'A newer one' })]);
    act(() => setClientSession({ state: 'signed_in', viewer: OCTOCAT }));
    expect(screen.queryByText('Rotate tokens')).not.toBeInTheDocument();
  });
});

describe('deleting', () => {
  const ask = async (user: Awaited<ReturnType<typeof open>>['user'], row: string) => {
    await user.click(within(rowOf(row)).getByRole('button', { name: /^Delete the review of/ }));
    return screen.getByRole('dialog', { name: 'Delete this review?' });
  };

  it('asks first, with the focus on Cancel, and Cancel changes nothing', async () => {
    const { user } = await openList();
    const button = within(rowOf('Rotate tokens')).getByRole('button', {
      name: 'Delete the review of acme/api#418 from 29 Dec 2026',
    });
    await user.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Delete this review?' });
    expect(dialog).toHaveTextContent('acme/api#418, 29 Dec 2026');
    expect(dialog).toHaveTextContent(
      'This deletes the findings and your notes. The share link stops working for everyone. ' +
        'What you posted to GitHub stays there. This cannot be undone.',
    );
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    // The words of the row, or nobody knows whether it is the right one.
    expect(dialog).toHaveTextContent('Rotate tokens');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(button).toHaveFocus());
    expect(deleted()).toEqual([]);
  });

  it('speaks of GitHub only where something can be posted', async () => {
    const { user } = await openList();
    expect(await ask(user, 'Product search endpoint')).not.toHaveTextContent('GitHub');
  });

  it('removes the row and its figures, and the next row takes the focus', async () => {
    const { user } = await openList();
    const dialog = await ask(user, 'Rotate tokens');
    await user.click(within(dialog).getByRole('button', { name: 'Delete review' }));
    await waitFor(() => expect(screen.getByRole('link', { name: 'Upgrade the router' })).toHaveFocus());
    expect(deleted()).toEqual([accountRunEndpoint(TYPICAL[0].runId)]);
    expect(figures()).toEqual({ reviews: '4', findings: '2', handled: '0' });
    expect(announced()).toBe('Review deleted');
    // Another filter is news again.
    await user.click(screen.getByRole('button', { name: '5 weeks' }));
    await waitFor(() => expect(announced()).toBe('3 reviews, 1 finding'));
  });

  it('goes to the row before the last one, whose link has expired', async () => {
    const { user } = await openList();
    const dialog = await ask(user, 'Old one');
    expect(dialog).not.toHaveTextContent('share link');
    await user.click(within(dialog).getByRole('button', { name: 'Delete review' }));
    await waitFor(() => expect(screen.getByRole('link', { name: 'acme/api#409' })).toHaveFocus());
  });

  it('of the only review leads to the page for somebody without one', async () => {
    items([historyItem({ title: 'The only one' })]);
    const { user } = await openList();
    await user.click(within(await ask(user, 'The only one')).getByRole('button', { name: 'Delete review' }));
    expect(await screen.findByRole('heading', { name: 'No reviews yet' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });

  it('takes one that is gone already for deleted', async () => {
    remove = () => refusal('not_found');
    const { user } = await openList();
    await user.click(within(await ask(user, 'Rotate tokens')).getByRole('button', { name: 'Delete review' }));
    await waitFor(() => expect(screen.queryByText('Rotate tokens')).not.toBeInTheDocument());
  });

  it('that fails keeps the question open with the reason; it can be tried again', async () => {
    let answer: (response: Response) => void = () => undefined;
    remove = () => new Promise((resolve) => (answer = resolve));
    const { user } = await openList();
    const dialog = await ask(user, 'Rotate tokens');
    await user.click(within(dialog).getByRole('button', { name: 'Delete review' }));
    expect(within(dialog).getByRole('button', { name: 'Deleting' })).toHaveAttribute('aria-busy', 'true');
    // It cannot be left while it deletes.
    await user.keyboard('{Escape}');
    expect(dialog).toBeInTheDocument();
    await act(async () => answer(refusal('unavailable')));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('This did not work. Try again in a moment.');
    remove = () => new Response(null, { status: 204 });
    await user.click(within(dialog).getByRole('button', { name: 'Delete review' }));
    await waitFor(() => expect(screen.queryByText('Rotate tokens')).not.toBeInTheDocument());
  });
});

describe('coming back', () => {
  const many = Array.from({ length: 120 }, (_, n) =>
    historyItem({ ...pull(n % 2 ? 'web' : 'api', n), title: `Change ${n}`, info: 1, createdAt: daysAgo(n / 2) }),
  );
  /** Chooses, opens a review far down, and steps back to the entry that was left. */
  async function leaveAndReturn(as: Viewer = OCTOCAT) {
    items(many);
    const { user, unmount } = await openList();
    await user.click(screen.getByRole('button', { name: '12 months' }));
    await user.click(screen.getByRole('button', { name: /^acme\/api/ }));
    await user.type(screen.getByRole('textbox', { name: 'Search reviews' }), 'change');
    await user.click(screen.getByRole('button', { name: 'Show 10 more' }));
    vi.stubGlobal('scrollY', 1234);
    const link = screen.getByRole('link', { name: 'Change 110' });
    link.addEventListener('click', (event) => event.preventDefault());
    await user.click(link);
    const entry = window.history.state;
    unmount();

    vi.stubGlobal('scrollY', 0);
    window.history.pushState(null, '', '/r/x');
    window.history.replaceState(entry, '', '/reviews');
    vi.mocked(window.scrollTo).mockClear();
    viewer = as;
    act(() => setClientSession({ state: 'unknown' }));
    await openList();
  }

  it('finds everything as it was: period, repository, search, rows, place and the row that was opened', async () => {
    await leaveAndReturn();
    expect(screen.getByRole('button', { name: '12 months' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^acme\/api/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: 'Search reviews' })).toHaveValue('change');
    expect(rows()).toHaveLength(60);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 1234);
    expect(screen.getByRole('link', { name: 'Change 110' })).toHaveFocus();
    expect(window.location.href).not.toMatch(/api|change|12m/);
  });

  it('writes its entry again when a link to this page has emptied it', async () => {
    items(many);
    const { user, rerender } = await openList();
    await user.click(screen.getByRole('button', { name: '12 months' }));
    // What the router does for "Reviews" in the header: the same entry without anything of the page, and the page anew.
    window.history.replaceState(null, '', '/reviews');
    rerender(<ReviewsPage signedIn examples={EXAMPLES} facts={{ ...FACTS }} />);
    expect(window.history.state.accountView.view.period).toBe('12m');
  });

  it('starts anew for somebody else', async () => {
    await leaveAndReturn({ ...OCTOCAT, login: 'mira-k' });
    expect(screen.getByRole('button', { name: '13 weeks' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('textbox', { name: 'Search reviews' })).toHaveValue('');
    expect(rows()).toHaveLength(50);
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it.each([null, { page: '/pulls' }, { page: '/reviews', of: 'octocat', top: 5, view: { period: '99w' } }, 'text'])(
    'takes no notice of an entry that it did not write: %o',
    async (accountView) => {
      window.history.replaceState({ accountView }, '', '/reviews');
      await openList();
      expect(screen.getByRole('button', { name: '13 weeks' })).toHaveAttribute('aria-pressed', 'true');
      expect(window.scrollTo).not.toHaveBeenCalled();
    },
  );
});
