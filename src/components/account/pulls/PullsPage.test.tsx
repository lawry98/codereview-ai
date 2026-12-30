// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PullsPage from '@/components/account/pulls/PullsPage';
import { AUTOMATIC_REVIEWS_NOTE } from '@/components/account/site-facts';
import { peekPendingStart, takePendingStart } from '@/components/launch/pending-start';
import {
  ACCOUNT_ERRORS,
  type AccountErrorCode,
  type Installation,
  type PullItem,
  type PullsBody,
  REPOSITORIES_ENDPOINT,
  type RepositoriesBody,
  SESSION_ENDPOINT,
  type Viewer,
} from '@/lib/account-protocol';
import { CREDITS_ENDPOINT, type CreditsStatusBody } from '@/lib/run-protocol';
import { getClientSession, setClientSession } from '@/lib/session-client';
import { router } from '@/test/navigation';

vi.mock('next/navigation', () => import('@/test/navigation'));
vi.mock('next/link', async () => ({ default: (await import('@/test/navigation')).Link }));

const NOW = new Date('2026-12-29T14:05:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const OCTOCAT: Viewer = { login: 'octocat', github: 'connected', reviewMode: 'single-agent' };
const CREDITS: CreditsStatusBody = {
  limit: 3,
  remaining: 2,
  globalLimit: 100,
  globalRemaining: 90,
  resetAt: '2026-12-30T00:00:00.000Z',
};
const acme: Installation = {
  account: 'acme',
  suspended: false,
  selectedOnly: true,
  manageUrl: 'https://github.com/organizations/acme/settings/installations/1',
};
const FACTS = { shareLinkDays: 30, automaticReviews: false };
const INSTALL_URL = 'https://github.com/apps/review/installations/new';
const repository = (name: string, hours: number | null = 2) => ({
  owner: 'acme',
  name,
  description: name === 'api' ? 'Projects over HTTP' : null,
  pushedAt: hours === null ? null : hoursAgo(hours),
});
const CONNECTED: RepositoriesBody = {
  repositories: [repository('api'), repository('web', 30)],
  hiddenPrivate: 0,
  truncated: false,
  installations: [acme],
  installUrl: INSTALL_URL,
  automaticReviews: false,
};
const pull = (number: number, change: Partial<PullItem> = {}): PullItem => ({
  number,
  title: `Change ${number}`,
  author: 'mira-k',
  draft: false,
  state: 'open',
  updatedAt: hoursAgo(2),
  headSha: 'a'.repeat(40),
  lastReview: null,
  ...change,
});
const reviewed = (change: Partial<NonNullable<PullItem['lastReview']>> = {}) => ({
  runId: 'AbCdEfGhIjKlMnOpQrStU_',
  at: hoursAgo(1),
  findings: 6,
  current: true,
  linkAlive: true,
  simulated: false,
  stoppedEarly: false,
  ...change,
});
const PULLS: PullItem[] = [
  pull(418, { title: 'Rotate refresh tokens', lastReview: reviewed() }),
  pull(417, { title: 'Validate webhooks', draft: true, author: 'octocat' }),
  pull(415, { lastReview: reviewed({ current: false }) }),
];

const refusal = (code: AccountErrorCode) =>
  Response.json({ code, error: ACCOUNT_ERRORS[code].message }, { status: ACCOUNT_ERRORS[code].status });

let viewer: Viewer | null;
let credits: CreditsStatusBody;
let connected: () => Response | Promise<Response>;
let pulls: (query: Record<string, string>) => PullsBody | Response | Promise<Response>;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.setSystemTime(NOW);
  viewer = OCTOCAT;
  credits = CREDITS;
  connected = () => Response.json(CONNECTED);
  pulls = () => ({ pulls: PULLS, nextPage: null });
  setClientSession({ state: 'unknown' });
  router.push.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(String(input), window.location.origin);
    switch (url.pathname) {
      case SESSION_ENDPOINT:
        return Response.json({ enabled: true, origin: window.location.origin, viewer });
      case CREDITS_ENDPOINT:
        return Response.json(credits);
      case REPOSITORIES_ENDPOINT:
        return connected();
      case '/api/account/pulls': {
        const answer = await pulls(Object.fromEntries(url.searchParams));
        return answer instanceof Response ? answer : Response.json(answer);
      }
      default:
        throw new Error(`Unexpected request: ${url.pathname}`);
    }
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  takePendingStart();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

async function open({ at = '/pulls', signedIn = true, simulated = false, facts = FACTS } = {}) {
  window.history.replaceState(null, '', at);
  const user = userEvent.setup();
  const view = render(<PullsPage signedIn={signedIn} returnTo={at} simulated={simulated} facts={facts} />);
  await waitFor(() => expect(getClientSession().state).not.toBe('unknown'));
  return { user, ...view };
}
const list = (name = 'acme/api') => screen.findByRole('list', { name: `Pull requests of ${name}` });
const titles = async (name?: string) =>
  within(await list(name))
    .getAllByRole('listitem')
    .map((row) => row.querySelector('a')?.firstChild?.textContent);
const reviewButton = (number: number) => screen.getByRole('button', { name: new RegExp(`#${number},`) });
const asked = (path: string) =>
  fetchMock.mock.calls.map(([input]) => String(input)).filter((url) => url.startsWith(path));
/** The free runs have a region of their own, before this one. */
const announced = () => screen.getAllByRole('status').at(-1)?.textContent;

describe('the list', () => {
  it('opens with the repository of the last push, and says what each pull request is', async () => {
    await open();
    expect(await titles()).toEqual(['Rotate refresh tokens', 'Validate webhooks', 'Change 415']);
    expect(asked('/api/account/pulls')).toEqual(['/api/account/pulls?owner=acme&repo=api&state=open&page=1']);

    const [first, second, third] = within(await list()).getAllByRole('listitem');
    expect(within(first).getByRole('link', { name: 'Rotate refresh tokens on GitHub, in a new tab' })).toHaveAttribute(
      'href',
      'https://github.com/acme/api/pull/418',
    );
    expect(first).toHaveTextContent('mira-k, updated 2 hours ago');
    expect(within(first).getByRole('link', { name: 'Reviewed today, 6 findings' })).toHaveAttribute(
      'href',
      '/r/AbCdEfGhIjKlMnOpQrStU_',
    );
    expect(within(first).getByRole('button')).toHaveAccessibleName('Review again #418, Rotate refresh tokens');
    expect(second).toHaveTextContent('Draftoctocat, updated');
    expect(within(second).getByRole('button')).toHaveAccessibleName('Review #417, Validate webhooks');
    expect(third).toHaveTextContent('New commits since the last review');
    expect(within(third).getByRole('button')).toHaveAccessibleName('Review #415, Change 415');
    await waitFor(() => expect(announced()).toBe('3 pull requests in acme/api'));
  });

  it.each([
    [{ simulated: true, findings: 0 }, 'Reviewed today, simulated, nothing reported'],
    [{ simulated: true }, 'Reviewed today, simulated, 6 findings'],
    [{ stoppedEarly: true, findings: 0 }, 'Reviewed today, stopped early'],
    [{ stoppedEarly: true, findings: 1 }, 'Reviewed today, stopped early, 1 finding'],
    [{ findings: 0 }, 'Reviewed today, no findings'],
  ])('says what kind of review the last one was: %o', async (change, name) => {
    pulls = () => ({ pulls: [pull(1, { lastReview: reviewed(change) })], nextPage: null });
    await open();
    await list();
    expect(screen.getByRole('link', { name })).toBeInTheDocument();
  });

  it('says it also of a simulated review of older commits', async () => {
    pulls = () => ({ pulls: [pull(1, { lastReview: reviewed({ simulated: true, current: false }) })], nextPage: null });
    await open();
    expect((await list()).textContent).toContain('New commits since the last simulated review');
  });

  it('reads each title once', async () => {
    await open();
    const link = within(await list()).getByRole('link', { name: /^Rotate refresh tokens/ });
    expect(link).not.toHaveAccessibleDescription();
    expect(link.closest('p')).toHaveAttribute('title', 'Rotate refresh tokens');
  });

  it('says how many there are when a list with older ones comes up again', async () => {
    pulls = ({ repo, page }) =>
      repo === 'web' ? { pulls: [pull(1)], nextPage: null } : page === '1' ? { pulls: PULLS, nextPage: 2 } : { pulls: [pull(9)], nextPage: null };
    const { user } = await open();
    await user.click(await screen.findByRole('button', { name: 'Load older pull requests' }));
    await waitFor(() => expect(announced()).toBe('1 more pull request'));
    await user.click(screen.getByRole('button', { name: /^acme\/web/ }));
    await waitFor(() => expect(announced()).toBe('1 pull request in acme/web'));
    await user.click(screen.getByRole('button', { name: /^acme\/api/ }));
    await waitFor(() => expect(announced()).toBe('3 pull requests in acme/api'));
  });

  it('says how a pull request ended, and links no review whose link has expired', async () => {
    pulls = () => ({
      pulls: [
        pull(3, { state: 'merged', lastReview: reviewed({ linkAlive: false, findings: 0 }) }),
        pull(2, { state: 'closed', draft: true, lastReview: reviewed({ linkAlive: false, current: false }) }),
      ],
      nextPage: null,
    });
    await open();
    const [merged, closed] = within(await list()).getAllByRole('listitem');
    expect(merged).toHaveTextContent('Mergedmira-k');
    expect(merged).toHaveTextContent('Reviewed today, no findings');
    expect(closed).toHaveTextContent('Draft, Closedmira-k');
    expect(closed).toHaveTextContent('New commits since the last review');
    for (const row of [merged, closed]) expect(within(row).getAllByRole('link')).toHaveLength(1);
  });

  it('asks GitHub for closed ones, and filters drafts and words itself', async () => {
    const { user } = await open();
    await list();
    await user.click(screen.getByRole('button', { name: 'Closed' }));
    expect(screen.getByRole('button', { name: 'Closed' })).toHaveFocus();
    await list();
    expect(asked('/api/account/pulls').at(-1)).toContain('state=closed');
    const requests = fetchMock.mock.calls.length;

    await user.click(screen.getByRole('checkbox', { name: 'Drafts' }));
    expect(await titles()).toEqual(['Rotate refresh tokens', 'Change 415']);
    await user.click(screen.getByRole('checkbox', { name: 'Drafts' }));
    const field = screen.getByRole('textbox', { name: 'Search pull requests' });
    for (const [text, found] of [
      ['#418', 'Rotate refresh tokens'],
      ['417', 'Validate webhooks'],
      ['OCTOCAT valid', 'Validate webhooks'],
    ]) {
      await user.clear(field);
      await user.type(field, text);
      expect(await titles()).toEqual([found]);
    }
    await waitFor(() => expect(announced()).toBe('1 pull request'));
    await user.keyboard('{Escape}');
    expect(field).toHaveValue('');
    expect(fetchMock.mock.calls).toHaveLength(requests);
  });

  it('gets older ones, each once, and the first of them takes the focus when the button goes', async () => {
    pulls = ({ page }) =>
      page === '1'
        ? { pulls: PULLS, nextPage: 2 }
        : page === '2'
          ? { pulls: [pull(415), pull(400), pull(399)], nextPage: 3 }
          : { pulls: [pull(398)], nextPage: null };
    const { user } = await open();
    await list();
    expect(screen.getByText('Search covers the 3 loaded so far.')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Load older pull requests' });
    await user.click(button);
    await screen.findByText('Search covers the 5 loaded so far.');
    expect(button).toHaveFocus();
    expect(await titles()).toEqual(['Rotate refresh tokens', 'Validate webhooks', 'Change 415', 'Change 400', 'Change 399']);
    await user.click(button);
    await waitFor(() => expect(screen.getByRole('link', { name: /^Change 398/ })).toHaveFocus());
    await waitFor(() => expect(announced()).toBe('1 more pull request'));
    expect(screen.queryByText(/Search covers/)).not.toBeInTheDocument();
  });

  it('keeps what is there when the older ones do not come', async () => {
    pulls = ({ page }) => (page === '1' ? { pulls: PULLS, nextPage: 2 } : refusal('github_limited'));
    const { user } = await open();
    await list();
    await user.click(screen.getByRole('button', { name: 'Load older pull requests' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub is limiting requests right now.');
    expect(await titles()).toHaveLength(3);
    pulls = () => ({ pulls: [pull(1)], nextPage: null });
    await user.click(screen.getByRole('button', { name: 'Load older pull requests' }));
    await waitFor(async () => expect(await titles()).toHaveLength(4));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('the repository', () => {
  it('is the one of the address, in any letter case', async () => {
    await open({ at: '/pulls?repo=Acme/WEB' });
    await list('acme/web');
    expect(screen.getByRole('button', { name: /^acme\/web/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it.each(['acme/secret', 'https://evil.example/x', ''])(
    'in the address that is not in the list is not used, and nothing takes its place: "%s"',
    async (name) => {
      const { user } = await open({ at: `/pulls?repo=${encodeURIComponent(name)}` });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The repository in the address is not among those that can be reviewed here.',
      );
      expect(screen.getByText('Choose a repository.')).toBeInTheDocument();
      expect(asked('/api/account/pulls')).toEqual([]);
      if (name !== '') expect(document.body).not.toHaveTextContent(name);
      await user.click(screen.getByRole('button', { name: /^acme\/web/ }));
      await list('acme/web');
    },
  );

  it('changes at once, also in the address, and empties the search', async () => {
    const { user } = await open();
    await list();
    await user.type(screen.getByRole('textbox', { name: 'Search pull requests' }), 'rotate');
    const length = window.history.length;
    pulls = () => ({ pulls: [pull(1)], nextPage: null });
    await user.click(screen.getByRole('button', { name: /^acme\/web/ }));
    expect(screen.getByRole('button', { name: /^acme\/web/ })).toHaveFocus();
    expect(window.location.search).toBe('?repo=acme/web');
    expect(window.history).toHaveLength(length);
    expect(screen.getByRole('textbox', { name: 'Search pull requests' })).toHaveValue('');
    expect(await titles('acme/web')).toEqual(['Change 1']);
    await waitFor(() => expect(announced()).toBe('1 pull request in acme/web'));
  });

  it.each<AccountErrorCode>(['not_found', 'not_public'])(
    'that is gone (%s) is named, the list is asked for again, and nothing takes its place',
    async (code) => {
      pulls = () => refusal(code);
      const { user } = await open();
      expect(await screen.findByText('acme/api is not public any more, or it is gone.')).toBeInTheDocument();
      connected = () => Response.json({ ...CONNECTED, repositories: [repository('web')] });
      await waitFor(() => expect(asked(REPOSITORIES_ENDPOINT)).toHaveLength(2));
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(asked('/api/account/pulls')).toHaveLength(1);
      const other = await screen.findByRole('button', { name: /^acme\/web/ });
      expect(other).toHaveAttribute('aria-pressed', 'false');
      pulls = () => ({ pulls: PULLS, nextPage: null });
      await user.click(other);
      await list('acme/web');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('can be searched when there are many', async () => {
    const names = Array.from({ length: 12 }, (_, n) => repository(`service-${n}`, n));
    connected = () => Response.json({ ...CONNECTED, repositories: names });
    const { user } = await open();
    await list('acme/service-0');
    const field = screen.getByRole('textbox', { name: 'Search your repositories' });
    await user.type(field, '11');
    expect(within(screen.getByRole('list', { name: 'Your repositories' })).getAllByRole('button')).toHaveLength(1);
    await user.type(field, 'x');
    expect(screen.getByText(/^No repository matches this search\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(field).toHaveFocus();
  });

  it('may be missing, and the notes say why', async () => {
    connected = () =>
      Response.json({
        ...CONNECTED,
        hiddenPrivate: 3,
        truncated: true,
        installations: [acme, { ...acme, account: 'octocat' }, { ...acme, account: 'old', suspended: true }],
      });
    await open();
    await list();
    const sheet = screen.getByRole('region', { name: 'Pull requests' });
    expect(sheet).toHaveTextContent('3 private repositories are not listed. Only public ones can be reviewed here.');
    expect(sheet).toHaveTextContent('The GitHub App is suspended for old on GitHub.');
    expect(sheet).toHaveTextContent('Not all of your repositories are listed.');
    expect(within(sheet).getByRole('link', { name: /^Change repositories of acme/ })).toHaveAttribute('href', acme.manageUrl);
    expect(within(sheet).getByRole('link', { name: /^Change repositories of octocat/ })).toBeInTheDocument();
    expect(within(sheet).queryByRole('link', { name: /^Change repositories of old/ })).not.toBeInTheDocument();
  });
});

describe('nothing to choose from', () => {
  it('offers to install the app', async () => {
    connected = () => Response.json({ ...CONNECTED, repositories: [], installations: [] });
    await open();
    expect(await screen.findByRole('link', { name: 'Install the GitHub App' })).toHaveAttribute('href', INSTALL_URL);
    expect(screen.getByRole('heading', { name: 'No repositories yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a review' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('region', { name: 'Run options' })).not.toBeInTheDocument();
  });

  it('says before the installation that private ones cannot be used, and what the app does by itself', async () => {
    const none = { ...CONNECTED, repositories: [], installations: [] };
    connected = () => Response.json(none);
    const { unmount } = await open();
    const text = await screen.findByText(/^Install the GitHub App on your public repositories/);
    expect(text).toHaveTextContent('Private repositories cannot be reviewed.');
    expect(screen.queryByText(AUTOMATIC_REVIEWS_NOTE)).not.toBeInTheDocument();
    unmount();

    connected = () => Response.json({ ...none, automaticReviews: true });
    await open();
    const note = await screen.findByText(AUTOMATIC_REVIEWS_NOTE);
    expect(note).toHaveTextContent('Separately from this website');
    expect(note).toHaveTextContent('in every repository it is given, private ones too');
    const button = screen.getByRole('link', { name: 'Install the GitHub App' });
    expect(note.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('says it also where more repositories can be added', async () => {
    connected = () => Response.json({ ...CONNECTED, automaticReviews: true });
    await open();
    await list();
    // Beside the rows, and in one column before the link that leads there, not only at the end of the page.
    const notes = screen.getAllByText(AUTOMATIC_REVIEWS_NOTE);
    expect(notes).toHaveLength(2);
    const link = screen.getByRole('link', { name: /^Change repositories \(/ });
    expect(notes[0].compareDocumentPosition(link)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('says whom to ask when the server does not know its app', async () => {
    connected = () => Response.json({ ...CONNECTED, repositories: [], installations: [], installUrl: null });
    await open();
    expect(await screen.findByText('Ask the owner of this site how to install the GitHub App.')).toBeInTheDocument();
  });

  it.each<[string, Partial<RepositoriesBody>, string]>([
    ['one private repository', { hiddenPrivate: 1 }, 'Your connected repository is private. This version reviews public repositories only.'],
    ['only private ones', { hiddenPrivate: 3 }, 'Your 3 connected repositories are private. This version reviews public repositories only.'],
    ['only a suspended installation', { installations: [{ ...acme, suspended: true }] }, 'The GitHub App may not read your repositories at the moment.'],
    ['only archived ones', {}, 'The GitHub App has no repository that can be reviewed here. Archived ones are left out.'],
  ])('says why with %s', async (_case, change, text) => {
    connected = () => Response.json({ ...CONNECTED, repositories: [], ...change });
    await open();
    expect(await screen.findByRole('heading', { name: 'No public repositories' })).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: change.installations ? /^Manage/ : /^Change repositories on GitHub/ }),
    ).toHaveAttribute('href', acme.manageUrl);
    expect(asked('/api/account/pulls')).toEqual([]);
  });

  it.each([
    ['Open', 'No open pull requests in acme/api.'],
    ['Closed', 'No closed pull requests in acme/api.'],
    ['All', 'No pull requests in acme/api.'],
  ])('says so for the state "%s"', async (state, text) => {
    pulls = () => ({ pulls: [], nextPage: null });
    const { user } = await open();
    await user.click(await screen.findByRole('button', { name: state }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('brings hidden drafts back, and clears a search', async () => {
    pulls = () => ({ pulls: [pull(1, { draft: true }), pull(2, { draft: true })], nextPage: null });
    const { user } = await open();
    await list();
    await user.click(screen.getByRole('checkbox', { name: 'Drafts' }));
    expect(screen.getByText(/^2 drafts are hidden\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show drafts' }));
    expect(screen.getByRole('link', { name: /^Change 1/ })).toHaveFocus();
    await user.type(screen.getByRole('textbox', { name: 'Search pull requests' }), 'zzz');
    expect(screen.getByText('No loaded pull request matches this search.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('textbox', { name: 'Search pull requests' })).toHaveFocus();
    expect(await titles()).toHaveLength(2);
  });
});

describe('when it fails', () => {
  it('offers to sign in when nobody is, with the way back', async () => {
    viewer = null;
    await open({ at: '/pulls?repo=acme/web', signedIn: false });
    expect(screen.getByText('Sign in to choose a pull request from your public repositories.')).toBeInTheDocument();
    expect(document.querySelector('input[name="returnTo"]')).toHaveValue('/pulls?repo=acme/web');
    expect(asked(REPOSITORIES_ENDPOINT)).toEqual([]);
  });

  it.each<[AccountErrorCode, string]>([
    ['github_limited', 'GitHub is limiting requests right now. Try again in a few minutes.'],
    ['unavailable', 'Your repositories could not be loaded. Try again in a moment.'],
  ])('tries the repositories again (%s)', async (code, text) => {
    connected = () => refusal(code);
    const { user } = await open();
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByRole('region', { name: 'Run options' })).toBeInTheDocument();
    connected = () => Response.json(CONNECTED);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await list();
    expect(screen.getByRole('button', { name: /^acme\/api/ })).toHaveFocus();
  });

  it('tries the pull requests again, with the filters in place', async () => {
    pulls = () => refusal('unavailable');
    const { user } = await open();
    expect(await screen.findByRole('alert')).toHaveTextContent('The pull requests could not be loaded. Try again in a moment.');
    expect(screen.getByRole('group', { name: 'State' })).toBeInTheDocument();
    pulls = () => ({ pulls: PULLS, nextPage: null });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('link', { name: /^Rotate refresh tokens/ })).toHaveFocus());
  });

  it.each(['repositories', 'pulls', 'older pulls', 'closed pulls'])('asks for a new sign-in when GitHub wants one (%s)', async (where) => {
    if (where === 'repositories') connected = () => refusal('github_reauth');
    pulls = ({ page, state }) =>
      where === 'pulls' || page === '2' || state === 'closed' ? refusal('github_reauth') : { pulls: PULLS, nextPage: 2 };
    const { user } = await open();
    if (where === 'older pulls') await user.click(await screen.findByRole('button', { name: 'Load older pull requests' }));
    if (where === 'closed pulls') {
      await list();
      await user.click(screen.getByRole('button', { name: 'Closed' }));
    }
    // What was pressed is gone. At the first request nobody has pressed anything.
    if (where.includes(' ')) await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    else expect(screen.getByRole('heading', { level: 1 })).not.toHaveFocus();
    expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('GitHub needs you to sign in again.');
    expect(screen.getByText('Pick one, and its review starts at once.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/acme|Multi-agent/);
  });

  it('takes everything private away when the sign-in has ended', async () => {
    const { user } = await open();
    await list();
    pulls = () => refusal('signed_out');
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/acme|Rotate|Multi-agent/);
  });
});

describe('Review', () => {
  it('asks the start page for the review, in the chosen mode, and lets no other start', async () => {
    const { user } = await open();
    await list();
    await user.click(screen.getByRole('switch', { name: 'Multi-agent review' }));
    await screen.findByText('2 of 3 free live runs left today');
    await user.click(reviewButton(417));
    expect(router.push).toHaveBeenCalledExactlyOnceWith('/');
    expect(peekPendingStart()).toEqual({ url: 'https://github.com/acme/api/pull/417', mode: 'multi-agent', credits: CREDITS });
    expect(reviewButton(417)).toHaveAttribute('aria-busy', 'true');
    expect(reviewButton(417)).toHaveTextContent('Starting');
    expect(reviewButton(418)).toBeDisabled();
    await user.click(reviewButton(417));
    expect(router.push).toHaveBeenCalledOnce();
  });

  it('starts with the mode of the account', async () => {
    viewer = { ...OCTOCAT, reviewMode: 'multi-agent' };
    const { user } = await open();
    await list();
    expect(screen.getByRole('switch', { name: 'Multi-agent review' })).toBeChecked();
    await user.click(screen.getByRole('switch', { name: 'Multi-agent review' }));
    await user.click(reviewButton(418));
    expect(peekPendingStart()?.mode).toBe('single-agent');
  });

  it('is forgotten when the person goes somewhere else instead', async () => {
    const { user, unmount } = await open();
    await list();
    await user.click(reviewButton(418));
    act(() => window.history.pushState(null, '', '/evals'));
    unmount();
    expect(peekPendingStart()).toBeNull();
  });

  it('stays possible without free runs, and the page says what happens then', async () => {
    credits = { ...CREDITS, remaining: 0 };
    await open({ simulated: true });
    await list();
    const options = screen.getByRole('region', { name: 'Run options' });
    await waitFor(() =>
      expect(options).toHaveTextContent(
        'No free live runs left today. They reset at midnight UTC. Review opens the start page, where you can use your own API key.',
      ),
    );
    // The key is entered on the start page, so nothing here speaks of one as a way to better results.
    expect(options).toHaveTextContent('Results here are simulated.');
    expect(options).not.toHaveTextContent('Without your own key');
    expect(screen.getByText('Pick one to review.')).toBeInTheDocument();
    expect(screen.queryByText(/starts at once/)).not.toBeInTheDocument();
    expect(reviewButton(418)).toBeEnabled();
  });
});

describe('coming back', () => {
  it('finds the filters, the mode, as many pages as before, and the row that was opened', async () => {
    vi.stubGlobal('scrollTo', vi.fn());
    pulls = ({ state, page }) =>
      state === 'all'
        ? { pulls: Array.from({ length: 3 }, (_, n) => pull(Number(page) * 10 + n)), nextPage: page === '3' ? null : Number(page) + 1 }
        : { pulls: PULLS, nextPage: null };
    const { user, unmount } = await open({ at: '/pulls?repo=acme/web' });
    await user.click(await screen.findByRole('switch', { name: 'Multi-agent review' }));
    await user.click(await screen.findByRole('button', { name: 'All' }));
    await user.click(await screen.findByRole('button', { name: 'Load older pull requests' }));
    await screen.findByText(/^Search covers the 6/);
    await user.click(screen.getByRole('checkbox', { name: 'Drafts' }));
    await user.type(screen.getByRole('textbox', { name: 'Search pull requests' }), 'change');
    vi.stubGlobal('scrollY', 700);
    await user.click(reviewButton(21));
    const entry = window.history.state;
    unmount();
    takePendingStart();

    fetchMock.mockClear();
    window.history.pushState(null, '', '/');
    window.history.replaceState(entry, '', '/pulls?repo=acme/web');
    vi.mocked(window.scrollTo).mockClear();
    act(() => setClientSession({ state: 'unknown' }));
    render(<PullsPage signedIn returnTo="/pulls" simulated={false} facts={FACTS} />);
    expect(await titles('acme/web')).toHaveLength(6);
    expect(asked('/api/account/pulls').map((url) => new URL(url, 'http://x').searchParams.get('page'))).toEqual(['1', '2']);
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('checkbox', { name: 'Drafts' })).not.toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Search pull requests' })).toHaveValue('change');
    expect(screen.getByRole('switch', { name: 'Multi-agent review' })).toBeChecked();
    expect(window.scrollTo).toHaveBeenCalledWith(0, 700);
    expect(screen.getByRole('link', { name: /^Change 21/ })).toHaveFocus();
  });

  describe('to another entry of the same page', () => {
    const stateIs = (name: string) =>
      waitFor(() => expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true'));
    /** What a link of the header does: a new entry, without anything of this page in it. */
    const follow = (href: string) => act(() => window.history.pushState(null, '', href));
    async function step(by: 1 | -1) {
      const arrived = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      await act(async () => {
        window.history.go(by);
        await arrived;
      });
    }
    beforeEach(() => vi.stubGlobal('scrollTo', vi.fn()));

    it('finds the filters of that entry, and a new one starts with the first ones', async () => {
      const { user } = await open({ at: '/pulls?repo=acme/web' });
      await list('acme/web');
      await user.click(screen.getByRole('button', { name: 'Closed' }));
      await list('acme/web');
      follow('/pulls');
      await list('acme/api');
      await stateIs('Open');
      await user.click(screen.getByRole('button', { name: 'All' }));
      await list('acme/api');

      await step(-1);
      await list('acme/web');
      await stateIs('Closed');
      await step(1);
      await list('acme/api');
      await stateIs('All');
      // Every list was asked for once per visit, and none with the filters of the other entry.
      expect(asked('/api/account/pulls').map((url) => /repo=(\w+).*state=(\w+)/.exec(url)?.slice(1).join(' '))).toEqual([
        'web open',
        'web closed',
        'api open',
        'api all',
        'web closed',
        'api all',
      ]);
    });

    it('also when both have the same address', async () => {
      const { user } = await open({ at: '/pulls?repo=acme/web' });
      await list('acme/web');
      await user.type(screen.getByRole('textbox', { name: 'Search pull requests' }), 'rotate');
      vi.stubGlobal('scrollY', 300);
      act(() => void window.dispatchEvent(new Event('scroll')));
      await waitFor(() => expect(window.history.state.accountView.top).toBe(300));
      follow('/pulls');
      await list('acme/api');
      expect(screen.getByRole('textbox', { name: 'Search pull requests' })).toHaveValue('');
      await user.click(screen.getByRole('button', { name: 'Closed' }));
      await user.click(await screen.findByRole('button', { name: /^acme\/web/ }));
      await list('acme/web');
      // Another repository, the same entry: only the search is emptied.
      await stateIs('Closed');
      await user.click(screen.getByRole('button', { name: 'Open' }));
      await list('acme/web');
      expect(window.location.search).toBe('?repo=acme/web');

      await step(-1);
      expect(screen.getByRole('textbox', { name: 'Search pull requests' })).toHaveValue('rotate');
      expect(window.scrollTo).toHaveBeenLastCalledWith(0, 300);
    });
  });

  it('starts another list at its top', async () => {
    vi.stubGlobal('scrollTo', vi.fn());
    const { user } = await open();
    await list();
    vi.stubGlobal('scrollY', 700);
    await user.click(screen.getByRole('button', { name: 'Closed' }));
    await list();
    expect(window.scrollTo).not.toHaveBeenCalledWith(0, 700);
  });
});
