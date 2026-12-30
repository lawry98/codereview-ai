/** Who is signed in here, for every page: always 200, also without accounts. */
import { isGitHubConnected, readAccountSettings } from '@/core';
import { sessionRoute } from '@/lib/account-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const { GET } = sessionRoute(async (ctx) => {
  const [connected, { reviewMode }] = await Promise.all([
    isGitHubConnected(ctx, ctx.session),
    readAccountSettings(ctx.store, ctx.session.accountId),
  ]);
  return { login: ctx.session.login, github: connected ? 'connected' : 'expired', reviewMode };
});
