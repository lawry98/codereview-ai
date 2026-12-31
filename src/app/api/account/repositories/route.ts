import { appInstallUrl, listConnectedRepositories, reviewsAutomatically, withUserClient } from '@/core';
import { accountJson, accountRoute, accountTokenError } from '@/lib/account-guard';
import type { RepositoriesBody } from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** An organisation with many repositories takes a few requests, one after the other. */
const TIMEOUT_MS = 45_000;

/**
 * GET /api/account/repositories: the public repositories that the GitHub App is installed on and that the person can
 * reach. Of the others only the number is told.
 */
export const { GET } = accountRoute('GET', { bucket: 'github' }, async ({ ctx, signal }) => {
  const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) };
  const result = await withUserClient(ctx, ctx.session, (client) => listConnectedRepositories(client, options));
  if (!result.ok) return accountTokenError(result);
  return accountJson<RepositoriesBody>({
    ...result.value,
    installUrl: appInstallUrl(ctx.config.accounts.appSlug),
    automaticReviews: reviewsAutomatically(ctx.config),
  });
});
