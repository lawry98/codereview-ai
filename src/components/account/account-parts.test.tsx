// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AccountFrame from '@/components/account/AccountFrame';
import ChoiceRows from '@/components/account/ChoiceRows';
import FactRow from '@/components/account/FactRow';
import SignInButton from '@/components/account/SignInButton';
import SignInPanel from '@/components/account/SignInPanel';
import { EmptyPane, Loading, LoadFailed, type LoadFailure, SignInNotice, useRetryFocus } from '@/components/account/states';
import TimeAgo from '@/components/account/TimeAgo';
import { useAccountPage } from '@/components/account/use-account-page';
import { CheckboxField } from '@/components/ui/checkbox';
import { CopyStatusRegion } from '@/components/ui/copied';
import { Textarea } from '@/components/ui/textarea';
import { ACCOUNT_ERRORS, type SessionBody, type Viewer } from '@/lib/account-protocol';
import { setClientSession } from '@/lib/session-client';

const OCTOCAT: Viewer = { login: 'octocat', github: 'connected', reviewMode: 'single-agent' };
const fetchMock = vi.fn<typeof fetch>();

const FACTS = { shareLinkDays: 30, automaticReviews: false };

/** Every request for the session gets this. */
function session(body: SessionBody | 'broken') {
  fetchMock.mockImplementation(async () =>
    body === 'broken' ? new Response('', { status: 500 }) : Response.json(body),
  );
}
const at = (viewer: Viewer | null, origin = window.location.origin): SessionBody => ({ enabled: true, origin, viewer });

/** Lets what was asked arrive. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve))));

function narrow() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: !query.includes('min-width'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

/** jsdom has no navigation. This reads what the form would send, after React has seen the press, as a browser does. */
function sentBy(form: HTMLFormElement) {
  let sent: Record<string, FormDataEntryValue> | null = null;
  const onSubmit = (event: Event) => {
    event.preventDefault();
    sent = Object.fromEntries(new FormData(form));
  };
  window.addEventListener('submit', onSubmit, { once: true });
  return () => sent;
}

beforeEach(() => {
  setClientSession({ state: 'unknown' });
  fetchMock.mockReset();
  session(at(null));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('AccountFrame', () => {
  it('names sheet and pane, and gives the heading the focus when asked', () => {
    render(
      <AccountFrame title="Reviews" label="Your reviews" sheet={<p>figures</p>}>
        <p>list</p>
      </AccountFrame>,
    );
    const heading = screen.getByRole('heading', { level: 1, name: 'Reviews' });
    expect(within(screen.getByRole('region', { name: 'Reviews' })).getByText('figures')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Your reviews' })).getByText('list')).toBeInTheDocument();
    act(() => heading.focus());
    expect(heading).toHaveFocus();
    expect(screen.getByRole('separator', { name: 'Resize the side panel' })).toHaveAttribute(
      'aria-controls',
      screen.getByRole('region', { name: 'Reviews' }).id,
    );
  });

  it('has nothing to resize on a document', () => {
    render(
      <AccountFrame title="Settings" label="Your settings" sheet={null} resizable={false}>
        text
      </AccountFrame>,
    );
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
  });
});

describe('SignInButton', () => {
  it('posts the path to come back to, and says that GitHub opens', async () => {
    render(<SignInButton returnTo="/reviews" />);
    const button = screen.getByRole('button', { name: 'Sign in with GitHub' });
    const form = button.closest('form') as HTMLFormElement;
    expect(form).toHaveAttribute('method', 'post');
    expect(form).toHaveAttribute('action', '/api/auth/github/start');
    const sent = sentBy(form);
    await userEvent.click(button);
    expect(sent()).toEqual({ returnTo: '/reviews' });
    expect(screen.getByRole('button', { name: 'Opening GitHub' })).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveFocus();
  });

  it('comes back to the page that is open at the moment of the press', async () => {
    render(<SignInButton />);
    const button = screen.getByRole('button');
    const sent = sentBy(button.closest('form') as HTMLFormElement);
    window.history.replaceState(null, '', '/r/AbCdEfGhIjKlMnOpQrStU_?x=1#f2');
    await userEvent.click(button);
    expect(sent()).toEqual({ returnTo: '/r/AbCdEfGhIjKlMnOpQrStU_?x=1#f2' });
  });

  it('can be pressed again on a page that came back', async () => {
    render(<SignInButton />);
    sentBy(screen.getByRole('button').closest('form') as HTMLFormElement);
    await userEvent.click(screen.getByRole('button'));
    act(() => void window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })));
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).not.toHaveAttribute('aria-busy');
  });
});

describe('SignInPanel', () => {
  const panel = <SignInPanel facts={FACTS} title="Reviews" lead="Sign in to see the reviews you started." returnTo="/reviews" />;

  it('has the way in, the way without an account, and what is kept', async () => {
    render(panel);
    await settle();
    expect(screen.getByRole('heading', { level: 1, name: 'Reviews' })).toBeInTheDocument();
    expect(screen.getByText('Sign in to see the reviews you started.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a review' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'From GitHub',
      'Your reviews',
      'Your notes',
      'Never kept',
      'Private repositories',
      'On GitHub',
    ]);
    expect(screen.getByText(/^The list keeps up to 300 reviews for 12 months\. .* for 30 days\./)).toBeInTheDocument();
  });

  it('is complete in the HTML of the server', () => {
    const html = renderToString(panel);
    expect(html).toContain('Sign in with GitHub');
    expect(html).toContain('value="/reviews"');
  });

  it('says why the last try did not work, above the button', () => {
    render(<SignInPanel facts={FACTS} title="Sign in" lead="Lead" returnTo="/" reason="denied" />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('You did not allow access on GitHub, so you are not signed in.');
    expect(alert.compareDocumentPosition(screen.getByRole('button'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('puts the reason in anew once the page runs: an alert that came with the page is not read out', async () => {
    const page = <SignInPanel facts={FACTS} title="Sign in" lead="Lead" returnTo="/" reason="denied" />;
    const container = document.body.appendChild(document.createElement('div'));
    container.innerHTML = renderToString(page);
    const fromServer = within(container).getByRole('alert');
    const root = await act(async () => hydrateRoot(container, page));
    expect(within(container).getAllByRole('alert')).toHaveLength(1);
    expect(within(container).getByRole('alert')).not.toBe(fromServer);
    expect(within(container).getByRole('alert')).toHaveTextContent('You did not allow access on GitHub');
    act(() => root.unmount());
    container.remove();
  });

  it('puts what the page offers without an account first in the pane', () => {
    render(
      <SignInPanel facts={FACTS} title="Settings" lead="Lead" returnTo="/settings">
        <h2>Appearance and keyboard</h2>
      </SignInPanel>,
    );
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Appearance and keyboard',
      'What this site keeps when you sign in',
    ]);
  });

  it('leads somebody who is signed in to a review', async () => {
    session(at(OCTOCAT));
    render(<SignInPanel facts={FACTS} title="Sign in" lead="Lead" returnTo="/" signedIn reason="failed" />);
    expect(screen.getByText('You are signed in.')).toBeInTheDocument();
    await settle();
    expect(screen.getByText('You are signed in as octocat.')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Start a review' })).toHaveLength(1);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('names the address where sign-in works, instead of a button that must fail', async () => {
    session(at(null, 'https://review.example.com'));
    render(<SignInPanel facts={FACTS} title="Reviews" lead="Lead" returnTo="/reviews" />);
    await settle();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://review.example.com' })).toHaveAttribute(
      'href',
      'https://review.example.com/sign-in?returnTo=%2Freviews',
    );
  });
});

describe('FactRow', () => {
  it('is a heading with its text and its control', () => {
    render(
      <FactRow title="Review history" control={<button type="button">Delete history</button>}>
        Deletes your list of reviews.
      </FactRow>,
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Review history' })).toBeInTheDocument();
    expect(screen.getByText('Deletes your list of reviews.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete history' })).toBeInTheDocument();
  });
});

describe('ChoiceRows', () => {
  const choices = [
    { value: 'all', name: 'All repositories', fact: '16 reviews' },
    { value: 'acme/web', name: 'acme/web', fact: '11 reviews' },
    { value: 'examples', name: 'Examples', fact: '5 reviews' },
  ];
  function Repositories({ onChange }: { onChange: (value: string) => void }) {
    const [value, setValue] = useState<string | null>('all');
    return (
      <ChoiceRows
        listLabel="Repositories"
        label="Repository"
        choices={choices}
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
      />
    );
  }

  it('are rows beside the pane, one of them pressed', async () => {
    const onChange = vi.fn();
    render(<Repositories onChange={onChange} />);
    const list = screen.getByRole('list', { name: 'Repositories' });
    expect(within(list).getAllByRole('button').map((row) => row.textContent)).toEqual([
      'All repositories 16 reviews',
      'acme/web 11 reviews',
      'Examples 5 reviews',
    ]);
    expect(within(list).getByRole('button', { pressed: true })).toHaveAccessibleName('All repositories 16 reviews');
    await userEvent.click(screen.getByRole('button', { name: 'acme/web 11 reviews' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('acme/web');
    expect(screen.getByRole('button', { pressed: true })).toHaveFocus();
  });

  it('are a menu with a visible label in one column', () => {
    narrow();
    render(<Repositories onChange={vi.fn()} />);
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.getByText('Repository')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Repository' })).toHaveTextContent('All repositories');
  });

  it('ask for a choice while there is none', () => {
    narrow();
    render(<ChoiceRows listLabel="Repositories" label="Repository" choices={choices} value={null} onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Repository' })).toHaveTextContent('Choose one');
  });
});

describe('Loading', () => {
  it('says once what loads, and shows its skeletons only when that takes a moment', () => {
    vi.useFakeTimers();
    render(
      <Loading label="your reviews">
        <span data-testid="skeleton" />
      </Loading>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Loading your reviews');
    const place = screen.getByTestId('skeleton').parentElement as HTMLElement;
    expect(place).toHaveClass('invisible');
    act(() => vi.advanceTimersByTime(199));
    expect(place).toHaveClass('invisible');
    act(() => vi.advanceTimersByTime(1));
    expect(place).not.toHaveClass('invisible');
  });
});

describe('LoadFailed', () => {
  const failed = (code: LoadFailure['code'], retryAt: number | null = null, message = 'What went wrong.'): LoadFailure => ({ code, message, retryAt });

  it('says why and tries again, with the focus kept on the button', async () => {
    const onRetry = vi.fn();
    const { rerender } = render(<LoadFailed failure={failed('unavailable')} label="your reviews" retrying={false} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('What went wrong.');
    const button = screen.getByRole('button', { name: 'Try again' });
    await userEvent.click(button);
    expect(onRetry).toHaveBeenCalledOnce();

    rerender(<LoadFailed failure={failed('unavailable')} label="your reviews" retrying onRetry={onRetry} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading your reviews');
    expect(screen.getByRole('button', { name: 'Loading' })).toHaveFocus();
    await userEvent.click(button);
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('offers no try before one can work', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    render(<LoadFailed failure={failed('rate_limited', 1_000_000 + 240_000)} label="x" retrying={false} onRetry={vi.fn()} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(239_000));
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1_100));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('asks for a new sign-in where only that helps', () => {
    render(<LoadFailed failure={failed('github_reauth')} label="x" retrying={false} onRetry={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(ACCOUNT_ERRORS.github_reauth.message);
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('hands its focus to the content that takes its place', async () => {
    function List() {
      const [loaded, setLoaded] = useState(false);
      const retried = useRetryFocus(loaded, () => document.querySelector('a'));
      const onRetry = () => {
        retried();
        setLoaded(true);
      };
      return loaded ? <a href="#first">First review</a> : <LoadFailed failure={failed('network')} label="x" retrying={false} onRetry={onRetry} />;
    }
    render(<List />);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('link', { name: 'First review' })).toHaveFocus();
  });
});

describe('useAccountPage', () => {
  function Page({ signedIn }: { signedIn: boolean }) {
    const page = useAccountPage(signedIn);
    if (page.view === 'signed_in') return <p>private to {page.viewer.login}</p>;
    if (page.view === 'failed') return <LoadFailed label="your reviews" {...page} />;
    if (page.view === 'ended') return <SignInNotice />;
    return <p>{page.view}</p>;
  }

  it('shows private content only after the browser has its own answer', async () => {
    session(at(OCTOCAT));
    render(<Page signedIn />);
    expect(screen.getByText('loading')).toBeInTheDocument();
    await settle();
    expect(screen.getByText('private to octocat')).toBeInTheDocument();
  });

  it('takes it away when the sign-in ends, and offers a new one', async () => {
    session(at(OCTOCAT));
    render(<Page signedIn />);
    await settle();
    act(() => setClientSession({ state: 'signed_out' }));
    expect(screen.queryByText(/private/)).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your sign-in has ended. Sign in again.');
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });

  it('says nothing about it while the person is leaving', async () => {
    session(at(OCTOCAT));
    const { container } = render(<Page signedIn />);
    await settle();
    act(() => setClientSession({ state: 'signed_out', leaving: true }));
    expect(container).toBeEmptyDOMElement();
  });

  it('asks nobody to wait whom the server saw signed out', async () => {
    render(<Page signedIn={false} />);
    expect(screen.getByText('sign_in')).toBeInTheDocument();
    await settle();
    expect(screen.getByText('sign_in')).toBeInTheDocument();
  });

  it('can ask again when there was no answer', async () => {
    session('broken');
    render(<Page signedIn />);
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('This did not work. Try again in a moment.');
    session(at(OCTOCAT));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('button', { name: 'Loading' })).toBeInTheDocument();
    await settle();
    expect(screen.getByText('private to octocat')).toBeInTheDocument();
  });
});

describe('small parts', () => {
  it('EmptyPane is a heading and what to do', () => {
    render(<EmptyPane title="No reviews yet">Enter an address on the start page.</EmptyPane>);
    expect(screen.getByRole('heading', { level: 2, name: 'No reviews yet' })).toBeInTheDocument();
    expect(screen.getByText('Enter an address on the start page.')).toBeInTheDocument();
  });

  it('EmptyPane says its title after "Loading", in a live region that was there before', async () => {
    const page = (empty: boolean) => (
      <>
        <CopyStatusRegion />
        {empty ? <EmptyPane title="No reviews yet">Text</EmptyPane> : <Loading label="your reviews" />}
      </>
    );
    const { rerender } = render(page(false));
    const region = document.getElementById('copy-status');
    expect(region).toBeEmptyDOMElement();
    rerender(page(true));
    await waitFor(() => expect(region).toHaveTextContent('No reviews yet'));
    rerender(page(false));
    expect(region).toBeEmptyDOMElement();
  });

  it('TimeAgo has the exact time', () => {
    const now = Date.parse('2026-12-29T10:30:00.000Z');
    render(
      <>
        <TimeAgo iso="2026-12-29T08:29:00.000Z" now={now} />
        <TimeAgo iso="2026-12-29T10:29:59.000Z" now={now} unit="day" />
      </>,
    );
    const time = screen.getByText('2 hours ago');
    expect(time.tagName).toBe('TIME');
    expect(time).toHaveAttribute('datetime', '2026-12-29T08:29:00.000Z');
    expect(time).toHaveAttribute('title', '29 Dec 2026, 08:29 UTC');
    expect(screen.getByText('today')).toBeInTheDocument();
  });

  it('CheckboxField is pressed by its text and by the space bar', async () => {
    const onChange = vi.fn();
    render(
      <CheckboxField defaultChecked onChange={(event) => onChange(event.target.checked)}>
        Drafts
      </CheckboxField>,
    );
    const box = screen.getByRole('checkbox', { name: 'Drafts' });
    expect(box).toBeChecked();
    await userEvent.click(screen.getByText('Drafts'));
    expect(box).not.toBeChecked();
    act(() => box.focus());
    await userEvent.keyboard(' ');
    expect(onChange.mock.calls).toEqual([[false], [true]]);
  });

  it('Textarea is a field like the others', async () => {
    render(
      <>
        <label htmlFor="comment">Comment</label>
        <Textarea id="comment" rows={3} aria-invalid />
      </>,
    );
    const field = screen.getByRole('textbox', { name: 'Comment' });
    await userEvent.type(field, 'one{Enter}two');
    expect(field).toHaveValue('one\ntwo');
    expect(field).toHaveAttribute('aria-invalid', 'true');
  });
});
