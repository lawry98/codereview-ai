import { describe, expect, it } from 'vitest';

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
    expect(way('not_installed', { installUrl })).toEqual({ kind: 'link', label: 'Install the GitHub App', href: installUrl });
    expect(way('not_installed', { installUrl: null })).toEqual({ kind: 'close' });
    expect(way('not_installed', { installUrl: 'javascript:alert(1)' })).toEqual({ kind: 'close' });
  });
});

describe('a failure while posting', () => {
  it('is unknown when no answer came, or one that is not from this server', () => {
    const cut: AccountFailure = { ok: false, code: 'unavailable', message: 'x', retryAt: null, body: null };
    for (const lost of [failure('network'), cut]) {
      expect(postFailure(lost, true)).toMatchObject({ code: 'post_unknown', message: ACCOUNT_ERRORS.post_unknown.message });
      expect(postFailure(lost, false).code).toBe(lost.code);
    }
  });

  it('is what the server says otherwise', () => {
    expect(postFailure(failure('unavailable'), true).code).toBe('unavailable');
    expect(postFailure(failure('stale_head'), true).message).toBe(ACCOUNT_ERRORS.stale_head.message);
    expect(postFailure(failure('not_found'), true).message).toBe(
      'This review is no longer in your reviews, so it cannot be posted.',
    );
  });
});
