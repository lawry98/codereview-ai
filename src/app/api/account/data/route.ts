import { z } from 'zod';

import { deleteAccountData, endAllSessions, holdGitHubAccess } from '@/core';
import { accountJson, accountRoute, signedOutCookies } from '@/lib/account-guard';
import {
  ACCOUNT_ERRORS,
  type AccountErrorBody,
  DELETE_DATA_CONFIRMATION,
  type GithubRevokedBody,
} from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';

const PARTLY_DELETED_MESSAGE =
  'You are signed out, but some of your data is still here. Sign in again and delete it once more.';

/**
 * DELETE /api/account/data: everything the account has here, every sign-in, and the access of this site on GitHub.
 *
 * The order matters. The GitHub token is stored with the session, so it is taken first. Then all sessions end, which makes
 * requests that are still writing take their writes back. Only after that nothing can come after the deletion.
 */
export const { DELETE } = accountRoute(
  'DELETE',
  { bucket: 'write', body: { confirm: z.literal(DELETE_DATA_CONFIRMATION) } },
  async ({ ctx }) => {
    const { origin, session, store } = ctx;
    const access = await holdGitHubAccess(ctx, session);
    await endAllSessions(store, session.accountId);
    // Together, so that neither one is left undone because the other one is slow or fails.
    const [deletion, githubRevoked] = await Promise.all([
      deleteAccountData(store, session.accountId).then(
        () => ({ ok: true }) as const,
        (error: unknown) => ({ ok: false, name: error instanceof Error ? error.name : 'unknown' }) as const,
      ),
      access.revokeGrant(),
    ]);
    const cookies = signedOutCookies(origin);
    if (deletion.ok) return accountJson<GithubRevokedBody>({ githubRevoked }, { cookies });

    // The person can no longer just try again, so the answer has to say what to do.
    console.error('The data of an account was not deleted completely:', deletion.name);
    const { status } = ACCOUNT_ERRORS.unavailable;
    return accountJson<AccountErrorBody>({ error: PARTLY_DELETED_MESSAGE, code: 'unavailable' }, { status, cookies });
  },
);
