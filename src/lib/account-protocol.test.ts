import { describe, expect, it } from 'vitest';

import {
  accountRunEndpoint,
  commentEndpoint,
  commentsEndpoint,
  findingStatusEndpoint,
  isAccountErrorCode,
  parseSignInReason,
  postEndpoint,
  postPreviewEndpoint,
  pullsEndpoint,
} from './account-protocol';

const RUN = 'AbCdEfGhIjKlMnOpQrStU_';

describe('account endpoints', () => {
  it('are the documented ones', () => {
    expect([
      accountRunEndpoint(RUN),
      findingStatusEndpoint(RUN, 'f1'),
      commentsEndpoint(RUN, 'f1'),
      commentEndpoint(RUN, 'f1', 'c-1'),
      postEndpoint(RUN),
      postPreviewEndpoint(RUN),
      pullsEndpoint({ owner: 'acme', repo: 'web', state: 'open', page: 2 }),
    ]).toEqual([
      `/api/account/runs/${RUN}`,
      `/api/account/runs/${RUN}/findings/f1/status`,
      `/api/account/runs/${RUN}/findings/f1/comments`,
      `/api/account/runs/${RUN}/findings/f1/comments/c-1`,
      `/api/account/runs/${RUN}/post`,
      `/api/account/runs/${RUN}/post/preview`,
      '/api/account/pulls?owner=acme&repo=web&state=open&page=2',
    ]);
  });

  it('keep what does not belong in a path out of it', () => {
    expect(findingStatusEndpoint('../x', 'f1/../../data')).toBe('/api/account/runs/..%2Fx/findings/f1%2F..%2F..%2Fdata/status');
    expect(pullsEndpoint({ owner: 'a&b', repo: 'c d', state: 'all', page: 1 })).toBe(
      '/api/account/pulls?owner=a%26b&repo=c+d&state=all&page=1',
    );
  });
});

describe('what arrives as text', () => {
  it('is a reason only when it is one of the four', () => {
    expect(parseSignInReason('denied')).toBe('denied');
    for (const value of ['', 'other', 'toString', '__proto__', ['denied'], undefined, null]) {
      expect(parseSignInReason(value)).toBeNull();
    }
  });

  it('is an error code only when it is one', () => {
    expect(isAccountErrorCode('stale_head')).toBe(true);
    for (const value of ['constructor', 'STALE_HEAD', 404, null]) expect(isAccountErrorCode(value)).toBe(false);
  });
});
