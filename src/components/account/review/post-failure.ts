import type { GitHubPrTarget } from '@/core/source/types';
import type { AccountFailure } from '@/lib/account-client';
import { ACCOUNT_ERRORS, isAccountErrorCode } from '@/lib/account-protocol';
import { targetUrl } from '@/lib/source-links';

/** Why a preview could not be made, or why nothing was posted, as the dialog shows it. */
export type PostFailure = Pick<AccountFailure, 'code' | 'message' | 'body'>;

/** What a person can do about it: the button that takes the place of "Preview" or "Post". */
export type WayOn =
  /** Asks for a new preview; nothing is posted without another look. `body`: everything in one comment. */
  | { kind: 'preview'; label: string; placement?: 'body' }
  /** Back to the choice. `fresh`: after the marks were read again. */
  | { kind: 'choose'; label: string; fresh: boolean }
  /** Starts a new review of the pull request. */
  | { kind: 'review'; url: string }
  | { kind: 'link'; label: string; href: string }
  | { kind: 'sign-in' }
  | { kind: 'close' };

const REPOSITORY_NAME = /^[\w.-]+\/[\w.-]+$/;

function field(body: unknown, name: string): string | null {
  const value: unknown = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[name] : null;
  return typeof value === 'string' ? value : null;
}

/**
 * A failure in the words of this dialog. `posting`: the text was already sent. Then an answer that is lost, or that is not
 * one of the server's own, says nothing about whether the review is on GitHub.
 */
export function postFailure({ code, message, body }: AccountFailure, posting: boolean): PostFailure {
  const noAnswer = code === 'network' || (code === 'unavailable' && !isAccountErrorCode(field(body, 'code')));
  if (posting && noAnswer) return { code: 'post_unknown', message: ACCOUNT_ERRORS.post_unknown.message, body };
  if (code === 'not_found') return { code, message: 'This review is no longer in your reviews, so it cannot be posted.', body };
  return { code, message, body };
}

export function wayOn({ code, body }: PostFailure, target: GitHubPrTarget): WayOn {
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
        ? { kind: 'link', label: 'Install the GitHub App', href: installUrl }
        : { kind: 'close' };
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
