// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  installOwnRun,
  noted,
  refusal,
  RUN_ID,
  showReview,
  signIn,
  TARGET,
} from '@/components/account/review/own-review-fixture';
import { AUTOMATIC_REVIEWS_NOTE } from '@/components/account/site-facts';
import { MAX_POST_FINDINGS } from '@/core/account/limits';
import type { AccountErrorCode } from '@/lib/account-protocol';
import { ACCOUNT_ERRORS, SIGNED_IN_COOKIE } from '@/lib/account-protocol';
import { buildReviewModel } from '@/lib/review-model';
import { setClientSession } from '@/lib/session-client';
import { done, makeFinding, report, stampRun } from '@/test/run-fixtures';

const { requestStart, router } = vi.hoisted(() => ({ requestStart: vi.fn(), router: { push: vi.fn() } }));
// One router for all renders, as in Next.js.
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/components/launch/pending-start', () => ({ requestStart }));

const PULL_REQUEST = `https://github.com/${TARGET.owner}/${TARGET.repo}/pull/${TARGET.number}`;
const PREVIEW = 'POST /api/account/runs/' + RUN_ID + '/post/preview';
const POST = 'POST /api/account/runs/' + RUN_ID + '/post';

const opener = () => screen.getByRole('button', { name: 'Post to pull request' });
const dialog = () => screen.getByRole('dialog');
const inside = () => within(dialog());
const press = (name: string | RegExp) => userEvent.click(inside().getByRole('button', { name }));
const boxes = () =>
  inside()
    .getAllByRole<HTMLInputElement>('checkbox')
    .map((box) => `${box.checked ? 'x' : '-'}${box.disabled ? '!' : ''}`)
    .join(' ');
const box = (name: RegExp) => inside().getByRole('checkbox', { name });
const note = (id: string) => within(document.querySelector<HTMLElement>(`section#${id}`)!);
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

async function open(own?: ReturnType<typeof installOwnRun>, overrides?: Parameters<typeof showReview>[0]) {
  const server = own ?? installOwnRun();
  signIn();
  showReview(overrides);
  // Asked for, loaded and drawn, which takes over a second on a busy machine.
  await userEvent.click(await screen.findByRole('button', { name: 'Post to pull request' }, { timeout: 4_000 }));
  return server;
}
/** To the second step. */
async function preview() {
  await press('Preview');
  await screen.findByRole('dialog', { name: 'Check what will be posted' });
}

beforeEach(() => {
  window.history.replaceState(null, '', `/r/${RUN_ID}#f1`);
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  document.cookie = `${SIGNED_IN_COOKIE}=; max-age=0`;
  setClientSession({ state: 'unknown' });
  requestStart.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('choosing', () => {
  it('starts with the open findings, in the order of the list, and never with a posted one', async () => {
    await open(
      installOwnRun({
        triage: {
          f8: noted({ posted: { url: `${PULL_REQUEST}#pullrequestreview-1`, unconfirmed: false } }),
          f4: noted({ status: 'resolved' }),
          f2: noted({ posted: { url: null, unconfirmed: true } }),
          f5: noted({ status: 'dismissed' }),
        },
      }),
    );
    expect(screen.getByRole('dialog', { name: 'Choose findings to post' })).toHaveAccessibleDescription(
      'They go to acme/projects-api#418 as one review from you. You see the exact text first.',
    );
    expect(inside().getByRole('heading', { name: 'Choose findings to post' })).toHaveFocus();
    // f1, f8, f4, f2, f5, f7
    expect(boxes()).toBe('x -! - - - x');
    expect(inside().getByText('2 selected')).toHaveAttribute('role', 'status');
    expect(box(/^Critical: requireUser reads/)).toHaveAccessibleDescription('auth.js:23');
    expect(box(/^Warning: parseId/)).toHaveAccessibleDescription('projects.js:9 Resolved');
    expect(box(/^Info: The list is cut/)).toHaveAccessibleDescription('projects.js:16 Dismissed');
    expect(box(/^Info: The API key/)).toHaveAccessibleDescription('auth.js:34 Not confirmed by GitHub');

    const posted = inside().getByRole('link', { name: /^Already posted/ });
    expect(posted).toHaveAttribute('href', `${PULL_REQUEST}#pullrequestreview-1`);
    expect(posted.closest('label')).toBeNull();

    // An unconfirmed one can be tried again: the server looks on GitHub first.
    await userEvent.click(box(/^Info: The API key/));
    expect(inside().getByText('3 selected')).toBeInTheDocument();
  });

  it('takes all or none with one press, and previews nothing without a choice', async () => {
    const own = await open(
      installOwnRun({ triage: { f8: noted({ posted: { url: null, unconfirmed: false } }), f4: noted({ status: 'resolved' }) } }),
    );
    await press('Select all');
    expect(boxes()).toBe('x -! x x x x');
    await press('Select none');
    expect(boxes()).toBe('- -! - - - -');
    expect(inside().getByText('0 selected')).toBeInTheDocument();
    expect(inside().getByRole('button', { name: 'Preview' })).toBeDisabled();
    await userEvent.click(box(/^Critical/));
    await preview();
    expect(own.bodiesOf(PREVIEW)).toEqual([{ findingIds: ['f1'], placement: 'inline' }]);
  });

  it('says when there are too many', async () => {
    const findings = Array.from({ length: MAX_POST_FINDINGS + 1 }, (_, index) => makeFinding({ id: `f${index + 1}`, line: index + 1 }));
    const events = stampRun([...findings.flatMap((finding) => report('s', finding.id, finding)), done()]);
    await open(undefined, { model: buildReviewModel({ events, status: 'done', error: null }) });
    expect(inside().getByText('31 selected, 30 at most')).toBeInTheDocument();
    expect(inside().getByRole('button', { name: 'Preview' })).toBeDisabled();
    await userEvent.click(inside().getAllByRole('checkbox')[0]);
    expect(inside().getByRole('button', { name: 'Preview' })).toBeEnabled();
  });

  it('starts anew every time it is opened', async () => {
    await open();
    await press('Select none');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener()).toHaveFocus();
    await userEvent.click(opener());
    expect(boxes()).toBe('x x x x x x');
  });

  it('works out nothing more once it is closed', async () => {
    const own = await open();
    const release = own.hold(PREVIEW);
    await press('Preview');
    expect(inside().getByRole('button', { name: 'Preparing' })).toHaveAttribute('aria-busy', 'true');
    await userEvent.keyboard('{Escape}');
    release(refusal('stale_head'));
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(opener());
    expect(inside().queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('checking and posting', () => {
  it('shows the exact text as text, and posts only that, after a press of its own', async () => {
    const own = await open();
    await press('Select none');
    await userEvent.click(box(/^Critical/));
    await userEvent.click(box(/^Warning: parseId/));
    await preview();
    expect(inside().getByRole('heading', { name: 'Check what will be posted' })).toHaveFocus();
    expect(dialog()).toHaveAccessibleDescription(
      'Goes to acme/projects-api#418 as @octocat. GitHub shows this text as formatted comments. Bots on this repository can react to it.',
    );
    expect(inside().getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Review comment',
      'src/f1.js:51-55',
      'src/f4.js:51-55',
    ]);
    const text = inside().getByRole('group', { name: 'Comment on src/f1.js:51-55' });
    expect(text.textContent).toBe('**f1** <b>&</b>');
    expect(text.querySelector('b')).toBeNull();
    expect(text).toHaveAttribute('tabindex', '0');
    expect(own.bodiesOf(POST)).toEqual([]);

    await press('Post 2 findings');
    expect(await screen.findByRole('dialog', { name: 'Posted' })).toHaveAccessibleDescription(
      '2 findings are on acme/projects-api#418. To change or delete a comment, open it on GitHub.',
    );
    expect(inside().getByRole('heading', { name: 'Posted' })).toHaveFocus();
    const [{ previewId }] = own.bodiesOf(POST) as { previewId: string }[];
    expect(own.bodiesOf(POST)).toEqual([{ previewId, contentHash: 'hash' }]);
    expect(previewId).toMatch(/^preview-/);
    expect(inside().getByRole('link', { name: /^Open the review on GitHub/ })).toHaveAttribute(
      'href',
      `${PULL_REQUEST}#pullrequestreview-7`,
    );

    await press('Done');
    expect(opener()).toHaveFocus();
    expect(note('f1').getByText(/^Posted to the pull request\./)).toBeInTheDocument();
    expect(note('f1').getByRole('link', { name: /^Open on GitHub/ })).toHaveAttribute('href', `${PULL_REQUEST}#pullrequestreview-7`);
    // Not only in the open note: the bar below the list says it as well.
    expect(screen.getByText('2 posted, 0 of 6 handled')).toBeInTheDocument();
    await userEvent.click(opener());
    expect(boxes()).toBe('-! x -! x x x');
  });

  it('goes back with the choice as it was', async () => {
    await open();
    await userEvent.click(box(/^Critical/));
    await preview();
    await press('Back');
    expect(inside().getByRole('heading', { name: 'Choose findings to post' })).toHaveFocus();
    expect(boxes()).toBe('- x x x x x');
  });

  it('stays open while it posts, whatever is pressed, and posts once', async () => {
    const own = await open();
    await preview();
    const release = own.hold(POST);
    await press('Post 6 findings');
    expect(inside().getByText('Posting 6 findings')).toHaveAttribute('role', 'status');
    await press('Posting');
    await press('Close');
    await userEvent.keyboard('{Escape}');
    expect(dialog()).toBeInTheDocument();
    expect(inside().getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(own.bodiesOf(POST)).toHaveLength(1);
    release(refusal('github_limited'));
    expect(await inside().findByRole('alert')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('can be used with the keyboard alone', async () => {
    const own = await open(installOwnRun({ triage: { f8: noted({ posted: { url: null, unconfirmed: false } }) } }));
    const user = userEvent.setup();
    await user.keyboard('{Escape}');
    expect(opener()).toHaveFocus();
    await user.keyboard('{Enter}');
    await user.tab();
    expect(inside().getByRole('button', { name: 'Select none' })).toHaveFocus();
    await user.tab();
    await user.keyboard(' ');
    // Enter in a checkbox sends nothing.
    await user.keyboard('{Enter}');
    expect(boxes()).toBe('- -! x x x x');
    expect(own.bodiesOf(PREVIEW)).toEqual([]);
    await user.tab();
    expect(inside().getByRole('link', { name: /^Already posted/ })).toHaveFocus();
    while (document.activeElement !== inside().getByRole('button', { name: 'Preview' })) await user.tab();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Check what will be posted' });
    await user.tab();
    expect(inside().getByRole('group', { name: 'Review comment' })).toHaveFocus();
    while (document.activeElement !== inside().getByRole('button', { name: /^Post 4/ })) await user.tab();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Posted' });
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(opener()).toHaveFocus();
  });
});

describe('when it does not work', () => {
  const alert = () => inside().findByRole('alert');

  it.each(['cannot_post', 'not_public', 'invalid'] as const)('%s: says why, and only closes', async (code) => {
    const own = await open();
    own.answer(PREVIEW, code);
    await press('Preview');
    expect(await alert()).toHaveTextContent(ACCOUNT_ERRORS[code].message);
    expect(inside().queryByRole('button', { name: /Preview|Try/ })).not.toBeInTheDocument();
    // The button that was pressed is gone: the reason has the focus, and the way on is right after it.
    expect(await alert()).toHaveFocus();
    await userEvent.tab();
    expect(inside().getByText('Close', { selector: 'button' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(own.bodiesOf(POST)).toEqual([]);
  });

  it.each(['in_progress', 'github_limited', 'rate_limited', 'unavailable', 'network'] as const)(
    '%s: tries the preview again, with the focus where it was',
    async (code) => {
      const own = await open();
      own.answer(PREVIEW, code);
      await press('Preview');
      await alert();
      expect(inside().getByRole('button', { name: 'Try again' })).toHaveFocus();
      await userEvent.keyboard('{Enter}');
      expect(await screen.findByRole('dialog', { name: 'Check what will be posted' })).toBeInTheDocument();
      expect(inside().queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it.each([
    ['in_progress', 'Try again', 'inline'],
    ['github_limited', 'Try again', 'inline'],
    ['preview_expired', 'Preview again', 'inline'],
    ['positions_rejected', 'Preview in one comment', 'body'],
  ] as const)('%s while posting: takes a new preview, and posts only after another press', async (code, label, placement) => {
    const own = await open();
    await preview();
    own.answer(POST, code);
    await press('Post 6 findings');
    expect(await alert()).toHaveTextContent(
      code === 'in_progress' ? ACCOUNT_ERRORS[code].message : `Nothing was posted. ${ACCOUNT_ERRORS[code].message}`,
    );
    await press(label);
    await waitFor(() => expect(inside().getByRole('heading', { name: 'Check what will be posted' })).toHaveFocus());
    expect(own.bodiesOf(PREVIEW).at(-1)).toEqual({ findingIds: ['f1', 'f8', 'f4', 'f2', 'f5', 'f7'], placement });
    expect(own.bodiesOf(POST)).toHaveLength(1);
    expect(inside().getAllByRole('heading', { level: 3 })).toHaveLength(placement === 'body' ? 1 : 7);
    await press('Post 6 findings');
    expect(await screen.findByRole('dialog', { name: 'Posted' })).toBeInTheDocument();
    const ids = (own.bodiesOf(POST) as { previewId: string }[]).map(({ previewId }) => previewId);
    expect(new Set(ids).size).toBe(2);
  });

  it('stale_head: starts a new review of the same pull request, never by a second press of Enter', async () => {
    const own = await open();
    own.answer(PREVIEW, 'stale_head');
    await press('Preview');
    expect(await alert()).toHaveTextContent('The pull request has new commits since this review.');
    await userEvent.keyboard('{Enter}');
    expect(requestStart).not.toHaveBeenCalled();
    await press('Review it again');
    expect(requestStart).toHaveBeenCalledExactlyOnceWith({ url: PULL_REQUEST, mode: 'multi-agent' }, expect.any(Function));
    requestStart.mock.calls[0][1]('/');
    expect(router.push).toHaveBeenCalledWith('/');
    expect(inside().getByRole('button', { name: 'Starting' })).toBeInTheDocument();
  });

  it('moved: reviews it under the new name', async () => {
    const own = await open();
    own.answer(PREVIEW, refusal('moved', { movedTo: 'acme-labs/projects' }));
    await press('Preview');
    await alert();
    await press('Review it again');
    expect(requestStart.mock.calls[0][0]).toEqual({ url: 'https://github.com/acme-labs/projects/pull/418', mode: 'multi-agent' });
  });

  it('moved, without the new name: opens the pull request', async () => {
    const own = await open();
    await preview();
    own.answer(POST, refusal('moved', { movedTo: null }));
    await press('Post 6 findings');
    await alert();
    expect(inside().getByRole('link', { name: /^Open the pull request/ })).toHaveAttribute('href', PULL_REQUEST);
    expect(inside().queryByRole('button', { name: /Review it again|Post/ })).not.toBeInTheDocument();
  });

  it('not_installed: leads to the app, when the server knows where', async () => {
    const own = await open();
    const installUrl = 'https://github.com/apps/codereview-ai/installations/new';
    own.answer(PREVIEW, refusal('not_installed', { installUrl }));
    await press('Preview');
    await alert();
    expect(inside().getByRole('link', { name: /^Install the GitHub App/ })).toHaveAttribute('href', installUrl);
    // Another choice is another try.
    await userEvent.click(box(/^Critical/));
    expect(inside().queryByRole('alert')).not.toBeInTheDocument();
    own.answer(PREVIEW, refusal('not_installed', { installUrl: null }));
    await press('Preview');
    await alert();
    expect(inside().queryByRole('link', { name: /Install/ })).not.toBeInTheDocument();
    expect(inside().getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('not_installed: says what else the App does, and goes on with the same choice once it is there', async () => {
    const own = await open();
    await userEvent.click(box(/^Critical/));
    const installUrl = 'https://github.com/apps/codereview-ai/installations/new';
    own.answer(PREVIEW, refusal('not_installed', { installUrl, automaticReviews: true }));
    await press('Preview');
    expect(await alert()).toHaveTextContent(AUTOMATIC_REVIEWS_NOTE);
    // Installed in the other tab meanwhile.
    await press('Try again');
    await screen.findByRole('dialog', { name: 'Check what will be posted' });
    expect(own.bodiesOf(PREVIEW).at(-1)).toEqual({ findingIds: ['f8', 'f4', 'f2', 'f5', 'f7'], placement: 'inline' });
  });

  it('already_posted: reads the marks again, and chooses again', async () => {
    const own = await open();
    await preview();
    own.answer(POST, 'already_posted');
    own.notes.f1 = noted({ posted: { url: PULL_REQUEST, unconfirmed: false } });
    await press('Post 6 findings');
    await alert();
    await press('Choose again');
    expect(await screen.findByRole('dialog', { name: 'Choose findings to post' })).toBeInTheDocument();
    expect(boxes()).toBe('-! x x x x x');
    expect(inside().getByText('5 selected')).toBeInTheDocument();
    expect(note('f1').getByText(/^Posted to the pull request/)).toBeInTheDocument();
  });

  it('too_large: chooses fewer', async () => {
    const own = await open();
    own.answer(PREVIEW, 'too_large');
    await press('Preview');
    await alert();
    await press('Choose fewer');
    expect(inside().queryByRole('alert')).not.toBeInTheDocument();
    expect(inside().getByRole('heading', { name: 'Choose findings to post' })).toHaveFocus();
    expect(inside().getByRole('button', { name: 'Preview' })).toBeEnabled();
  });

  it('github_reauth: signs in again and comes back to this review', async () => {
    const own = await open();
    own.answer(PREVIEW, 'github_reauth');
    await press('Preview');
    expect(await alert()).toHaveTextContent('GitHub needs you to sign in again.');
    expect(inside().getByText('You come back to this review.')).toBeInTheDocument();
    expect(inside().getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    expect(dialog().querySelector('input[name="returnTo"]')).toHaveValue(`/r/${RUN_ID}#f1`);
  });

  it('signed_out: only the way back is left on the page', async () => {
    const own = await open();
    await preview();
    own.answer(POST, 'signed_out');
    await press('Post 6 findings');
    expect(await screen.findByRole('dialog', { name: 'Your sign-in has ended' })).toHaveAccessibleDescription(
      'Nothing was posted. Sign in again to go on. You come back to this review.',
    );
    expect(document.body).not.toHaveTextContent('Findings from CodeReview AI');
    expect(screen.queryByText('Your notes')).not.toBeInTheDocument();
  });

  it.each([
    ['the server says so', 'post_unknown'],
    ['the connection is lost', 'network'],
    ['something in between answers', new Response('<html>', { status: 504 })],
  ] as const)('post_unknown, because %s: no other try, and the marks say so', async (_why, answer) => {
    const own = await open();
    await preview();
    own.answer(POST, answer);
    await press('Post 6 findings');
    expect(await alert()).toHaveTextContent(
      'GitHub did not confirm the review. Check the pull request before you try again.',
    );
    expect(inside().getByRole('link', { name: /^Open the pull request/ })).toHaveAttribute('href', PULL_REQUEST);
    expect(inside().queryByRole('button', { name: /Try again|Post/ })).not.toBeInTheDocument();
    expect(note('f1').getByText(/^GitHub did not confirm this post\./)).toBeInTheDocument();
    // The page behind the dialog is hidden from assistive technology.
    expect(note('f1').getByRole('link', { name: /^Check the pull request/, hidden: true })).toHaveAttribute('href', PULL_REQUEST);
    await press('Back');
    expect(boxes()).toBe('- - - - - -');
    expect(inside().getAllByText('Not confirmed by GitHub')).toHaveLength(6);
  });

  it('not_found: the review is no longer there', async () => {
    const own = await open();
    own.answer(PREVIEW, 'not_found');
    await press('Preview');
    expect(await alert()).toHaveTextContent('This review is no longer in your reviews, so it cannot be posted.');
  });

  // Longer than usual: a preview and an answer for each of the codes, one after the other.
  it('has a way on for every code', { timeout: 20_000 }, async () => {
    const own = await open();
    const codes = (Object.keys(ACCOUNT_ERRORS) as AccountErrorCode[]).filter((code) => code !== 'signed_out');
    for (const code of codes) {
      own.answer(PREVIEW, code);
      await press('Preview');
      const { parentElement } = await alert();
      const ways = parentElement!.querySelectorAll('button, a');
      expect(ways, code).toHaveLength(1);
      await userEvent.click(inside().getAllByRole('checkbox')[0]);
    }
  });
});
