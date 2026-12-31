import { describe, expect, it } from 'vitest';

import { AUTOMATIC_REVIEWS_NOTE } from '@/components/account/site-facts';
import { postFailure, wayOn } from '@/components/account/review/post-failure';
import type { AccountFailure } from '@/lib/account-client';
import { ACCOUNT_ERRORS } from '@/lib/account-protocol';

const TARGET = { kind: 'github_pr', owner: 'acme', repo: 'projects-api', number: 418 } as const;
const PULL_REQUEST = 'https://github.com/acme/projects-api/pull/418';

function failure(code: AccountFailure['code'], extra: object = {}): AccountFailure {
  const message = code === 'network' ? 'The connection was lost. Try again.' : ACCOUNT_ERRORS[code].message;
  return { ok: false, code, message, retryAt: null, body: code === 'network' ? null : { error: message, code, ...extra } };
}
const way = (code: AccountFailure['code'], extra?: object) => wayOn(failure(code, extra), TARGET);

describe('the way on after a failure', () => {
  it.each([
    ['stale_head', { kind: 'review', url: PULL_REQUEST }],
    ['positions_rejected', { kind: 'preview', label: 'Preview in one comment', placement: 'body' }],
    ['preview_expired', { kind: 'preview', label: 'Preview again' }],
    ['already_posted', { kind: 'choose', label: 'Choose again', fresh: true }],
    ['too_large', { kind: 'choose', label: 'Choose fewer', fresh: false }],
    ['github_reauth', { kind: 'sign-in' }],
    ['signed_out', { kind: 'sign-in' }],
    ['post_unknown', { kind: 'link', label: 'Open the pull request', href: PULL_REQUEST }],
    ['cannot_post', { kind: 'close' }],
    ['not_public', { kind: 'close' }],
    ['not_found', { kind: 'close' }],
    ['invalid', { kind: 'close' }],
    ['bad_origin', { kind: 'close' }],
    ['in_progress', { kind: 'preview', label: 'Try again' }],
    ['github_limited', { kind: 'preview', label: 'Try again' }],
    ['rate_limited', { kind: 'preview', label: 'Try again' }],
    ['unavailable', { kind: 'preview', label: 'Try again' }],
    ['network', { kind: 'preview', label: 'Try again' }],
  ] as const)('%s', (code, expected) => {
    expect(way(code)).toEqual(expected);
  });

  it('moved: reviews under the new name, or only opens the pull request when that is not known', () => {
    expect(way('moved', { movedTo: 'acme-labs/projects.api' })).toEqual({
      kind: 'review',
      url: 'https://github.com/acme-labs/projects.api/pull/418',
    });
    const open = { kind: 'link', label: 'Open the pull request', href: PULL_REQUEST };
    expect(way('moved', { movedTo: null })).toEqual(open);
    expect(way('moved')).toEqual(open);
    expect(way('moved', { movedTo: 'acme/x/../../evil' })).toEqual(open);
  });

  it('not_installed: links to the app when the server knows its address', () => {
    const installUrl = 'https://github.com/apps/codereview-ai/installations/new';
    expect(way('not_installed', { installUrl })).toEqual({
      kind: 'link',
      label: 'Install the GitHub App',
      href: installUrl,
      retry: true,
    });
    // Somebody can have installed it meanwhile.
    const again = { kind: 'preview', label: 'Try again' };
    expect(way('not_installed', { installUrl: null })).toEqual(again);
    expect(way('not_installed', { installUrl: 'javascript:alert(1)' })).toEqual(again);
  });
});

describe('what a failure says', () => {
  const says = (failed: AccountFailure, step: 'choose' | 'check' | 'post') => postFailure(failed, { target: TARGET, step });

  it('is unknown when no answer came to a post, or one that is not from this server', () => {
    const cut: AccountFailure = { ok: false, code: 'unavailable', message: 'x', retryAt: null, body: null };
    for (const lost of [failure('network'), cut]) {
      expect(says(lost, 'post')).toMatchObject({ code: 'post_unknown', message: ACCOUNT_ERRORS.post_unknown.message });
      expect(says(lost, 'check').code).toBe(lost.code);
      expect(says(lost, 'choose').code).toBe(lost.code);
    }
  });

  it('begins with whether something was posted, once there was a text to post', () => {
    for (const step of ['check', 'post'] as const) {
      expect(says(failure('github_limited'), step).message).toBe(
        'Nothing was posted. GitHub is limiting requests right now. Try again in a few minutes.',
      );
      expect(says(failure('unavailable'), step).message).toBe('Nothing was posted. Try again in a moment.');
      // Here something is, or may be, on the pull request.
      for (const code of ['post_unknown', 'already_posted', 'in_progress'] as const) {
        expect(says(failure(code), step).message).toBe(ACCOUNT_ERRORS[code].message);
      }
    }
    expect(says(failure('github_limited'), 'choose').message).toBe(ACCOUNT_ERRORS.github_limited.message);
  });

  it('names what did not work', () => {
    expect(says(failure('unavailable'), 'choose').message).toBe('The preview could not be made. Try again in a moment.');
    expect(says(failure('not_found'), 'choose').message).toBe(
      'This review is no longer in your reviews, so it cannot be posted.',
    );
  });

  it('says where the App is missing and who can help, and what else the App does before anybody installs it', () => {
    const missing = says(failure('not_installed', { automaticReviews: true }), 'choose');
    expect(missing.message).toBe(
      'The GitHub App is not installed on acme/projects-api. Somebody who manages that repository has to install it.',
    );
    expect(missing.note).toBe(AUTOMATIC_REVIEWS_NOTE);
    expect(says(failure('not_installed', { automaticReviews: false }), 'choose').note).toBeNull();
    expect(says(failure('not_installed'), 'choose').note).toBeNull();
    expect(says(failure('stale_head', { automaticReviews: true }), 'choose').note).toBeNull();
  });
});
