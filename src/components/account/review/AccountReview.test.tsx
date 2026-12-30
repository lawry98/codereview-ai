// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  installOwnRun,
  noted,
  NOW,
  OCTOCAT,
  refusal,
  review,
  RUN_ID,
  showReview,
  signIn,
} from '@/components/account/review/own-review-fixture';
import { MAX_COMMENT_CHARS } from '@/core/account/limits';
import { buildReviewModel } from '@/lib/review-model';
import { SIGNED_IN_COOKIE } from '@/lib/account-protocol';
import { setClientSession } from '@/lib/session-client';
import { richRun, singleRun } from '@/test/run-fixtures';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

const list = () => screen.getByRole('list', { name: 'Findings' });
const rows = () => [...list().children].map((row) => (row as HTMLElement).dataset.findingId);
const row = (id: string) => list().querySelector<HTMLElement>(`[data-finding-id="${id}"]`)!;
const pane = () => screen.getByRole('region', { name: 'Source' });
const note = (id: string) => pane().querySelector<HTMLElement>(`section#${id}`)!;
const notes = (id: string) => within(note(id));
const button = (id: string, name: string | RegExp) => notes(id).getByRole('button', { name });
const announced = () => document.querySelector('[role="status"].sr-only')?.textContent;
/** The owner's parts are there. */
const ready = () => screen.findByRole('button', { name: 'Handled' });
/** Lets everything that is under way arrive. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 50))));

beforeEach(() => {
  window.history.replaceState(null, '', `/r/${RUN_ID}`);
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  document.cookie = `${SIGNED_IN_COOKIE}=; max-age=0`;
  setClientSession({ state: 'unknown' });
  vi.spyOn(toast, 'success').mockReturnValue('');
  vi.spyOn(toast, 'error').mockReturnValue('');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('for anybody but the owner', () => {
  const html = async ({ container }: { container: HTMLElement }) => {
    // The ids React makes up count with every component.
    const read = () => container.innerHTML.replaceAll(/_r_\w+_/g, 'id');
    // Until nothing more comes: other parts load on demand too, once for all pages here.
    for (let before = ''; before !== read(); ) {
      before = read();
      await settle();
    }
    return read();
  };

  it('is the page as it was, and asks the server nothing without a sign-in', async () => {
    const { calls } = installOwnRun();
    const nobody = showReview({ shareId: 'demo-js-jwt-decode' });
    const plain = await html(nobody);
    nobody.unmount();

    for (const session of [{ state: 'unknown' }, { state: 'off' }, { state: 'signed_out' }] as const) {
      setClientSession(session);
      const page = showReview();
      expect(await html(page)).toBe(plain);
      page.unmount();
    }
    expect(plain).not.toMatch(/Your notes|Handled|Post to pull request|your reviews/i);
    expect(calls).toEqual([]);
  });

  it('asks once whose review it is when somebody else is signed in, and shows no sign of it', async () => {
    const { calls } = installOwnRun({ owned: false });
    const before = showReview();
    const plain = await html(before);
    before.unmount();
    signIn();
    const page = showReview();
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(await html(page)).toBe(plain);
    expect(calls).toEqual([{ method: 'GET', path: `/api/account/runs/${RUN_ID}`, body: undefined }]);
  });

  it('asks nothing about a demo recording, or while a run or a replay is on screen', async () => {
    const { calls } = installOwnRun();
    signIn();
    const demo = showReview({ shareId: 'demo-js-jwt-decode-22c' });
    await settle();
    demo.unmount();
    showReview({ model: buildReviewModel({ events: richRun('review'), status: 'running', error: null }) });
    await settle();
    expect(calls).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Handled' })).not.toBeInTheDocument();
  });

  it('does nothing for r and d, and does not list them', async () => {
    const { calls } = installOwnRun();
    showReview();
    await userEvent.keyboard('rd');
    expect(calls).toEqual([]);
    await userEvent.keyboard('?');
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).not.toHaveTextContent(/Resolve|Dismiss/);
  });
});

describe('marks', () => {
  it('resolves at once, says so everywhere, and opens again with the same button', async () => {
    const { calls } = installOwnRun();
    signIn();
    showReview();
    await ready();
    expect(row('f1')).toHaveTextContent('Proven');
    expect(note('f1')).toHaveTextContent('Your notes');
    expect(note('f1')).toHaveTextContent('Only you can see this.');

    const resolve = button('f1', 'Resolve');
    await userEvent.click(resolve);
    expect(row('f1')).toHaveTextContent(/auth\.js:23 Security Resolved$/);
    expect(row('f1')).not.toHaveTextContent('Proven');
    // The note still has what the checks said.
    expect(note('f1')).toHaveTextContent('Kept.');
    expect(note('f1')).toHaveTextContent('Resolved 29 Dec 2026');
    expect(resolve).toHaveTextContent('Reopen');
    expect(resolve).toHaveFocus();
    expect(notes('f1').queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
    expect(announced()).toBe('Finding f1 resolved');
    expect(screen.getByText('1 of 6 handled')).toBeInTheDocument();

    await userEvent.click(resolve);
    expect(row('f1')).toHaveTextContent('Proven');
    expect(announced()).toBe('Finding f1 open again');
    expect(calls.slice(1)).toEqual([
      { method: 'PUT', path: `/api/account/runs/${RUN_ID}/findings/f1/status`, body: { status: 'resolved' } },
      { method: 'PUT', path: `/api/account/runs/${RUN_ID}/findings/f1/status`, body: { status: 'open' } },
    ]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('shows what was stored: words, dates, comments and posts, in the list and on closed notes', async () => {
    installOwnRun({
      triage: {
        f1: noted({ status: 'dismissed', statusAt: '2026-12-24T09:00:00.000Z' }),
        f8: noted({ comments: [{ id: 'c1', text: 'Asked Mira.\nWaiting.', at: NOW }] }),
      },
    });
    signIn();
    showReview();
    await ready();
    expect(note('f1')).toHaveTextContent('Dismissed 24 Dec 2026');
    expect(row('f1').querySelector('[data-handled]')).toHaveTextContent('Dismissed');
    expect(row('f8')).toHaveTextContent(/has your comments$/);
    expect(row('f1')).not.toHaveTextContent('has your comments');
    const comments = notes('f8').getByRole('list', { name: 'Your comments' });
    expect(comments).toHaveTextContent(/^Asked Mira\. Waiting\.29 Dec 2026, 14:20 UTC Delete$/);
  });

  it('goes back when it could not be saved, and says so below the buttons', async () => {
    const own = installOwnRun();
    signIn();
    showReview();
    await ready();
    own.answer('/f1/status', 'unavailable');
    await userEvent.click(button('f1', 'Dismiss'));
    expect(await notes('f1').findByRole('alert')).toHaveTextContent('Not saved. Try again.');
    expect(row('f1')).toHaveTextContent('Proven');
    expect(button('f1', 'Dismiss')).toBeInTheDocument();
    expect(screen.getByText('0 of 6 handled')).toBeInTheDocument();

    await userEvent.click(button('f1', 'Dismiss'));
    await settle();
    expect(notes('f1').queryByRole('alert')).not.toBeInTheDocument();
    expect(row('f1')).toHaveTextContent('Dismissed');

    own.answer('/f1/status', 'not_found');
    await userEvent.click(button('f1', 'Reopen'));
    expect(await notes('f1').findByRole('alert')).toHaveTextContent('Not saved. This review is no longer in your reviews.');
    expect(row('f1')).toHaveTextContent('Dismissed');
  });

  it('sends the last of several quick changes, one request at a time', async () => {
    const own = installOwnRun();
    signIn();
    showReview();
    await ready();
    const release = own.hold('/f1/status');
    await userEvent.click(button('f1', 'Resolve'));
    await userEvent.click(button('f1', 'Reopen'));
    await userEvent.click(button('f1', 'Dismiss'));
    expect(own.bodiesOf('/f1/status')).toEqual([{ status: 'resolved' }]);
    release(Response.json(noted({ status: 'resolved', statusAt: NOW })));
    await waitFor(() => expect(own.bodiesOf('/f1/status')).toEqual([{ status: 'resolved' }, { status: 'dismissed' }]));
    await settle();
    expect(row('f1')).toHaveTextContent('Dismissed');
    expect(own.notes.f1.status).toBe('dismissed');
  });

  it('has nothing to mark in "Left out"', async () => {
    installOwnRun();
    signIn();
    showReview();
    await ready();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Status' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^Merged/ }));
    await user.keyboard('{Escape}');
    expect(rows()).toEqual(['f3']);
    expect(note('f3')).toHaveTextContent('Merged into f1');
    expect(note('f3')).not.toHaveTextContent('Your notes');
    await user.keyboard('r');
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('the filter', () => {
  const choose = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(screen.getByRole('button', { name: /^Handled/ }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: new RegExp(`^${name}`) }));
    await user.keyboard('{Escape}');
  };

  it('counts and narrows by status', async () => {
    installOwnRun({ triage: { f1: noted({ status: 'resolved' }), f8: noted({ status: 'dismissed' }) } });
    signIn();
    showReview();
    const user = userEvent.setup();
    await user.click(await ready());
    expect(screen.getAllByRole('menuitemcheckbox').map((item) => item.textContent)).toEqual(['Open 4', 'Resolved 1', 'Dismissed 1']);
    await user.click(screen.getByRole('menuitemcheckbox', { name: /^Resolved/ }));
    await user.keyboard('{Escape}');
    expect(rows()).toEqual(['f1']);
    expect(screen.getByTestId('shown-count')).toHaveTextContent('1 shown');
  });

  it('keeps a row whose status changes, until a filter changes', async () => {
    installOwnRun();
    signIn();
    showReview();
    await ready();
    const user = userEvent.setup();
    await choose(user, 'Open');
    expect(rows()).toEqual(['f1', 'f8', 'f4', 'f2', 'f5', 'f7']);

    await user.click(button('f1', 'Resolve'));
    await settle();
    expect(rows()).toContain('f1');
    expect(row('f1')).toHaveTextContent('Resolved');
    expect(button('f1', 'Reopen')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^2 warnings/ }));
    await user.click(screen.getByRole('button', { name: /^2 warnings/ }));
    expect(rows()).toEqual(['f8', 'f4', 'f2', 'f5', 'f7']);
    expect(screen.getByText('Post to pull request')).toBeInTheDocument();
  });

  it('goes with the account', async () => {
    installOwnRun({ triage: { f1: noted({ status: 'resolved' }) } });
    signIn();
    showReview();
    await ready();
    const user = userEvent.setup();
    await choose(user, 'Resolved');
    expect(rows()).toEqual(['f1']);
    act(() => setClientSession({ state: 'signed_out' }));
    expect(rows()).toHaveLength(6);
    expect(screen.getByTestId('shown-count')).toHaveTextContent('6 findings');
  });
});

describe('the keys r and d', () => {
  it('set and take back the status of the selected finding, and answer with a toast', async () => {
    const own = installOwnRun();
    signIn();
    showReview();
    await ready();
    const user = userEvent.setup();
    await user.keyboard('j');
    await user.keyboard('r');
    expect(row('f8')).toHaveTextContent('Resolved');
    await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith('f8 resolved'));
    await user.keyboard('d');
    expect(row('f8')).toHaveTextContent('Dismissed');
    await user.keyboard('d');
    expect(row('f8')).not.toHaveTextContent('Dismissed');
    await waitFor(() => expect(toast.success).toHaveBeenLastCalledWith('f8 open again'));
    await settle();
    expect(own.notes.f8.status).toBe('open');

    own.answer('/f8/status', 'network');
    await user.keyboard('d');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('f8 was not saved. Try again.'));
  });

  it('hand the focus on when they take away the button that has it', async () => {
    installOwnRun();
    signIn();
    showReview();
    await ready();
    button('f1', 'Dismiss').focus();
    await userEvent.keyboard('r');
    expect(button('f1', 'Reopen')).toHaveFocus();
  });

  it('are in the list of shortcuts, and off with the others', async () => {
    const { calls } = installOwnRun();
    localStorage.setItem('codereview:shortcuts', 'false');
    signIn();
    showReview();
    await ready();
    await userEvent.keyboard('rd');
    expect(calls).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(dialog).toHaveTextContent('rResolve or reopen');
    expect(dialog).toHaveTextContent('dDismiss or reopen');
  });
});

describe('comments', () => {
  const field = (id: string) => notes(id).getByRole('textbox', { name: 'Comment' });

  it('saves one, takes it back, and keeps the focus in the note', async () => {
    const own = installOwnRun();
    signIn();
    showReview();
    await ready();
    const user = userEvent.setup();
    await user.click(button('f1', 'Add a comment'));
    expect(field('f1')).toHaveFocus();
    expect(note('f1')).toHaveTextContent('2,000 characters left');
    await user.keyboard('Use $1 here, like the list route.');
    expect(note('f1')).toHaveTextContent('1,967 characters left');
    await user.click(button('f1', 'Save comment'));
    expect(await notes('f1').findByText('Use $1 here, like the list route.')).toBeInTheDocument();
    expect(notes('f1').queryByRole('textbox')).not.toBeInTheDocument();
    expect(button('f1', 'Add a comment')).toHaveFocus();
    expect(announced()).toBe('Comment saved');
    expect(row('f1')).toHaveTextContent('has your comments');
    expect(own.bodiesOf('/f1/comments')).toEqual([{ text: 'Use $1 here, like the list route.' }]);

    own.answer('DELETE /api/account/runs/' + RUN_ID + '/findings/f1/comments/c1', 'unavailable');
    const name = 'Delete the comment from 29 Dec 2026, 14:20 UTC';
    await user.click(button('f1', name));
    expect(await notes('f1').findByRole('alert')).toHaveTextContent('Not deleted. Try again.');
    await user.click(button('f1', name));
    await waitFor(() => expect(notes('f1').queryByRole('list', { name: 'Your comments' })).not.toBeInTheDocument());
    expect(button('f1', 'Add a comment')).toHaveFocus();
    expect(announced()).toBe('Comment deleted');
    expect(row('f1')).not.toHaveTextContent('has your comments');
  });

  it('counts a comment that is already gone as deleted', async () => {
    const own = installOwnRun({ triage: { f1: noted({ comments: [{ id: 'c1', text: 'Old.', at: NOW }] }) } });
    signIn();
    showReview();
    await ready();
    own.answer('/comments/c1', 'not_found');
    await userEvent.click(button('f1', /^Delete/));
    await waitFor(() => expect(notes('f1').queryByText('Old.')).not.toBeInTheDocument());
  });

  it('asks for text first, and keeps the text of one that could not be saved', async () => {
    const own = installOwnRun();
    signIn();
    showReview();
    await ready();
    const user = userEvent.setup();
    await user.click(button('f1', 'Add a comment'));
    await user.click(button('f1', 'Save comment'));
    expect(notes('f1').getByRole('alert')).toHaveTextContent('Write something first.');
    expect(field('f1')).toHaveFocus();
    expect(field('f1')).toBeInvalid();
    expect(field('f1')).toHaveAccessibleDescription(/^Write something first\./);
    expect(own.bodiesOf('/comments')).toEqual([]);

    own.answer('/f1/comments', refusal('invalid', { error: 'This review already has 100 comments. Delete one to add another.' }));
    await user.keyboard('Later.{Control>}{Enter}{/Control}');
    expect(await notes('f1').findByText(/already has 100 comments/)).toBeInTheDocument();
    expect(field('f1')).toHaveValue('Later.');
    own.answer('/f1/comments', 'network');
    await user.keyboard('{Meta>}{Enter}{/Meta}');
    expect(await notes('f1').findByText('The connection was lost. Try again.')).toBeInTheDocument();
    expect(field('f1')).toHaveValue('Later.');
    expect(row('f1')).not.toHaveTextContent('has your comments');
  });

  it('closes an empty form on Esc, never one with text, and does not go to the list', async () => {
    installOwnRun();
    signIn();
    showReview();
    await ready();
    const user = userEvent.setup();
    await user.click(button('f1', 'Add a comment'));
    await user.keyboard('x{Escape}');
    expect(field('f1')).toHaveFocus();
    await user.keyboard('{Backspace}{Escape}');
    expect(notes('f1').queryByRole('textbox')).not.toBeInTheDocument();
    expect(button('f1', 'Add a comment')).toHaveFocus();
    // From anywhere else in the note it still leads to the list.
    await user.keyboard('{Escape}');
    expect(within(row('f1')).getByRole('link')).toHaveFocus();
  });

  it('says once that there is little room left', async () => {
    installOwnRun();
    signIn();
    showReview();
    await ready();
    await userEvent.click(button('f1', 'Add a comment'));
    fireEvent.change(field('f1'), { target: { value: 'x'.repeat(MAX_COMMENT_CHARS - 200) } });
    expect(announced()).toBe('200 characters left');
    fireEvent.change(field('f1'), { target: { value: 'x'.repeat(MAX_COMMENT_CHARS - 199) } });
    expect(announced()).toBe('200 characters left');
    expect(note('f1')).toHaveTextContent('199 characters left');
  });

  it('keeps unsent text while another finding is selected, and drops it with the sign-in', async () => {
    installOwnRun();
    signIn();
    // With the code in the pane, a note that is not selected is closed.
    const files = { kind: 'files', files: ['src/middleware/auth.js', 'src/config.js', 'src/routes/projects.js'].map((path) => ({
      path, previousPath: null, status: 'added' as const, additions: 1, deletions: 0, patch: null, head: 'x\n'.repeat(90),
    })) } as const;
    showReview({ source: files });
    await ready();
    const user = userEvent.setup();
    await user.click(button('f1', 'Add a comment'));
    await user.keyboard('Half a thought');
    await user.click(within(row('f4')).getByRole('link'));
    expect(note('f1')).toBeNull();
    await user.click(within(row('f1')).getByRole('link'));
    expect(field('f1')).toHaveValue('Half a thought');
    expect(field('f1')).not.toHaveFocus();

    act(() => setClientSession({ state: 'signed_out', leaving: true }));
    expect(document.body).not.toHaveTextContent('Half a thought');
    expect(screen.queryByText('Your notes')).not.toBeInTheDocument();
    act(() => signIn());
    await ready();
    expect(notes('f1').queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('the end of the sign-in', () => {
  it('takes everything private off the page at once', async () => {
    installOwnRun({ triage: { f1: noted({ status: 'resolved', comments: [{ id: 'c1', text: 'Private words', at: NOW }] }) } });
    signIn();
    showReview();
    await ready();
    expect(document.body).toHaveTextContent('Private words');
    act(() => setClientSession({ state: 'unknown' }));
    expect(document.body).not.toHaveTextContent(/Private words|Resolved|Your notes|handled|Post to pull request/i);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says what did not happen when the server ended it, with the way back to this review', async () => {
    const own = installOwnRun();
    signIn();
    window.history.replaceState(null, '', `/r/${RUN_ID}#f1`);
    showReview();
    await ready();
    own.answer('/f1/status', 'signed_out');
    await userEvent.click(button('f1', 'Resolve'));
    const dialog = await screen.findByRole('dialog', { name: 'Your sign-in has ended' });
    expect(dialog).toHaveTextContent('Your change was not saved. Sign in again to go on. You come back to this review.');
    expect(document.body).not.toHaveTextContent('Your notes');
    expect(dialog.querySelector('input[name="returnTo"]')).toHaveValue(`/r/${RUN_ID}#f1`);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
  });

  it('shows nothing of one person to the next', async () => {
    const own = installOwnRun({ triage: { f1: noted({ comments: [{ id: 'c1', text: 'Private words', at: NOW }] }) } });
    signIn();
    showReview();
    await ready();
    own.answer(`GET /api/account/runs/${RUN_ID}`, Response.json({ owned: false }));
    act(() => signIn({ ...OCTOCAT, login: 'mira-k' }));
    await settle();
    expect(document.body).not.toHaveTextContent('Private words');
    expect(screen.queryByRole('button', { name: 'Handled' })).not.toBeInTheDocument();
  });
});

describe('loading', () => {
  it('asks again after a moment when there was no answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const own = installOwnRun();
    own.answer(RUN_ID, 'network');
    signIn();
    showReview();
    await waitFor(() => expect(own.calls).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Handled' })).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(await screen.findByRole('button', { name: 'Handled' })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('puts the notes away during a replay, with the text that is not sent', async () => {
    const own = installOwnRun();
    signIn();
    const { rerender } = showReview();
    await ready();
    await userEvent.click(button('f1', 'Add a comment'));
    await userEvent.keyboard('Half a thought');
    rerender(review({ model: buildReviewModel({ events: richRun('review'), status: 'running', error: null }), playback: 'replay' }));
    expect(screen.queryByText('Your notes')).not.toBeInTheDocument();
    rerender(review());
    expect(notes('f1').getByRole('textbox', { name: 'Comment' })).toHaveValue('Half a thought');
    expect(own.calls).toHaveLength(1);
  });

  it('draws only the rows and notes that changed', async () => {
    installOwnRun();
    signIn();
    showReview();
    await ready();
    const untouched = row('f4');
    const seen: string[] = [];
    const observer = new MutationObserver((records) => seen.push(...records.map(({ target }) => target.nodeName)));
    observer.observe(untouched, { subtree: true, childList: true, attributes: true, characterData: true });
    await userEvent.click(button('f1', 'Resolve'));
    await settle();
    observer.disconnect();
    expect(row('f1')).toHaveTextContent('Resolved');
    expect(seen).toEqual([]);
  });
});

describe('run details', () => {
  const detail = () => within(screen.getByRole('complementary')).queryByText('Your reviews', { selector: 'dt' })?.nextElementSibling;

  it('leads to the reviews of the account, or says that the review is not among them', async () => {
    installOwnRun();
    signIn();
    const own = showReview();
    await ready();
    expect(detail()).toHaveTextContent('In your reviews');
    expect(within(detail() as HTMLElement).getByRole('link')).toHaveAttribute('href', '/reviews');
    own.unmount();

    installOwnRun({ owned: false });
    showReview({ playback: 'live', saved: undefined, inHistory: false });
    await settle();
    expect(detail()).toHaveTextContent('Could not be added to your reviews.');
  });

  it('says nothing about it without a sign-in, or about somebody else’s review', async () => {
    installOwnRun({ owned: false });
    const live = showReview({ playback: 'live', saved: undefined, inHistory: false });
    expect(detail()).toBeUndefined();
    live.unmount();
    signIn();
    showReview();
    await settle();
    expect(detail()).toBeUndefined();
  });
});

describe('the bar below the list', () => {
  const bar = () => screen.queryByRole('button', { name: 'Post to pull request' });

  it('is only there when something can be posted', async () => {
    installOwnRun({ posting: 'not_a_pull_request' });
    signIn();
    const repository = showReview({ target: { kind: 'github_repo', owner: 'acme', repo: 'projects-api', ref: null } });
    await ready();
    expect(bar()).not.toBeInTheDocument();
    repository.unmount();

    installOwnRun();
    const none = singleRun({ findingCount: 0 }).filter((event) => event.type !== 'finding');
    const empty = showReview({ model: buildReviewModel({ events: none, status: 'done', error: null }) });
    await settle();
    expect(bar()).not.toBeInTheDocument();
    empty.unmount();

    render(review());
    await ready();
    expect(bar()).toBeInTheDocument();
    // Below the list, above what was left out.
    expect(list().compareDocumentPosition(bar()!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(bar()!.compareDocumentPosition(screen.getByText('Left out'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
