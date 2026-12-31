import type { GitHubPrTarget } from '@/core/source/types';
import type { AccountFailure } from '@/lib/account-client';
import { AUTOMATIC_REVIEWS_NOTE } from '@/components/account/site-facts';
import { ACCOUNT_ERRORS, isAccountErrorCode } from '@/lib/account-protocol';
import { targetUrl } from '@/lib/source-links';

/** Why a preview could not be made, or why nothing was posted, as the dialog shows it. */
export interface PostFailure extends Pick<AccountFailure, 'code' | 'message' | 'body'> {
  /** What to know before taking the way on. */
  note: string | null;
}

/** What a person can do about it: the button that takes the place of "Preview" or "Post". */
export type WayOn =
  /** Asks for a new preview; nothing is posted without another look. `body`: everything in one comment. */
  | { kind: 'preview'; label: string; placement?: 'body' }
  /** Back to the choice. `fresh`: after the marks were read again. */
  | { kind: 'choose'; label: string; fresh: boolean }
  /** Starts a new review of the pull request. */
  | { kind: 'review'; url: string }
  /** `retry`: what is behind the link can change the answer, so the preview can be tried again beside it. */
  | { kind: 'link'; label: string; href: string; retry?: true }
  | { kind: 'sign-in' }
  | { kind: 'close' };

const REPOSITORY_NAME = /^[\w.-]+\/[\w.-]+$/;

function valueOf(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[name] : null;
}

function field(body: unknown, name: string): string | null {
  const value = valueOf(body, name);
  return typeof value === 'string' ? value : null;
}

const isTrue = (body: unknown, name: string) => valueOf(body, name) === true;

/** After these it is not certain that nothing is on the pull request, or something is. */
const MAY_BE_POSTED: readonly AccountFailure['code'][] = ['post_unknown', 'already_posted', 'in_progress'];

/**
 * A failure in the words of this dialog. `step`: while choosing (`choose`), when another preview was asked for below the
 * text (`check`), or once the text was sent (`post`). Then an answer that is lost, or that is not one of the server's own,
 * says nothing about whether the review is on GitHub.
 */
export function postFailure(
  { code, message, body }: AccountFailure,
  { target, step }: { target: GitHubPrTarget; step: 'choose' | 'check' | 'post' },
): PostFailure {
  const noAnswer = code === 'network' || (code === 'unavailable' && !isAccountErrorCode(field(body, 'code')));
  if (step === 'post' && noAnswer) {
    return { code: 'post_unknown', message: ACCOUNT_ERRORS.post_unknown.message, body, note: null };
  }
  let text = message;
  let note: string | null = null;
  if (code === 'not_found') text = 'This review is no longer in your reviews, so it cannot be posted.';
  if (code === 'unavailable') text = step === 'choose' ? 'The preview could not be made. Try again in a moment.' : 'Try again in a moment.';
  if (code === 'not_installed') {
    text = `The GitHub App is not installed on ${target.owner}/${target.repo}. Somebody who manages that repository has to install it.`;
    if (isTrue(body, 'automaticReviews')) note = AUTOMATIC_REVIEWS_NOTE;
  }
  // The first question after pressing "Post".
  if (step !== 'choose' && !MAY_BE_POSTED.includes(code)) text = `Nothing was posted. ${text}`;
  return { code, message: text, body, note };
}

export function wayOn({ code, body }: Pick<PostFailure, 'code' | 'body'>, target: GitHubPrTarget): WayOn {
  switch (code) {
    case 'stale_head':
      return { kind: 'review', url: targetUrl(target) };
    case 'moved': {
      const movedTo = field(body, 'movedTo');
      // Under the old name, posting would end here again.
      if (movedTo === null || !REPOSITORY_NAME.test(movedTo)) return openPullRequest(target);
      const [owner, repo] = movedTo.split('/');
      return { kind: 'review', url: targetUrl({ ...target, owner, repo }) };
    }
    case 'not_installed': {
      const installUrl = field(body, 'installUrl');
      return installUrl?.startsWith('https://github.com/')
        ? { kind: 'link', label: 'Install the GitHub App', href: installUrl, retry: true }
        : { kind: 'preview', label: 'Try again' };
    }
    case 'positions_rejected':
      return { kind: 'preview', label: 'Preview in one comment', placement: 'body' };
    case 'preview_expired':
      return { kind: 'preview', label: 'Preview again' };
    case 'already_posted':
      return { kind: 'choose', label: 'Choose again', fresh: true };
    case 'too_large':
      return { kind: 'choose', label: 'Choose fewer', fresh: false };
    case 'github_reauth':
    case 'signed_out':
      return { kind: 'sign-in' };
    case 'post_unknown':
      // No other try: it could be there twice then.
      return openPullRequest(target);
    case 'in_progress':
    case 'github_limited':
    case 'rate_limited':
    case 'unavailable':
    case 'network':
      return { kind: 'preview', label: 'Try again' };
    case 'cannot_post':
    case 'not_public':
    case 'not_found':
    case 'bad_origin':
    case 'invalid':
      return { kind: 'close' };
  }
}

function openPullRequest(target: GitHubPrTarget): WayOn {
  return { kind: 'link', label: 'Open the pull request', href: targetUrl(target) };
}
