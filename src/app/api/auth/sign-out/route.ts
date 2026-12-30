/**
 * Ends the sign-in of this browser, or with `everywhere` every sign-in of the account and the access of this site on
 * GitHub. The sessions end before GitHub is asked: a slow answer from there must not keep them alive.
 */
import { z } from 'zod';

import { endAllSessions, endSession, holdGitHubAccess } from '@/core';
import { accountDone, accountJson, accountRoute, signedOutCookies } from '@/lib/account-guard';
import type { GithubRevokedBody } from '@/lib/account-protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { POST } = accountRoute(
  'POST',
  { bucket: 'write', body: { everywhere: z.literal(true).optional() } },
  async ({ ctx, body }) => {
    const { origin, session, store } = ctx;
    const cookies = signedOutCookies(origin);
    // The stored token goes with its session, so it is taken out first.
    const access = await holdGitHubAccess(ctx, session);
    if (body.everywhere) {
      await endAllSessions(store, session.accountId);
      return accountJson<GithubRevokedBody>({ githubRevoked: await access.revokeGrant() }, { cookies });
    }
    await endSession(store, session);
    await access.revokeToken();
    return accountDone({ cookies });
  },
);
