import { z } from 'zod';

import { type HistoryListItem, listHistory, listPullRequests, withUserClient } from '@/core';
import { GitHubPrTargetSchema } from '@/core/source/types';
import { accountError, accountJson, accountRoute, accountTokenError } from '@/lib/account-guard';
import { MAX_PULLS_PAGE, type PullItem, type PullsBody } from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const TIMEOUT_MS = 25_000;

const QuerySchema = z.object({
  owner: GitHubPrTargetSchema.shape.owner,
  repo: GitHubPrTargetSchema.shape.repo,
  state: z.enum(['open', 'closed', 'all']).default('open'),
  // Digits only: for `Number`, "1e1" and " 1" are numbers too.
  page: z.string().regex(/^[1-9]\d?$/).default('1').transform(Number).pipe(z.number().max(MAX_PULLS_PAGE)),
});

/**
 * GET /api/account/pulls?owner&repo&state&page: the pull requests of a public repository, the last updated first, each
 * with the person's own last review of it.
 */
export const { GET } = accountRoute('GET', { bucket: 'github' }, async ({ ctx, query, signal }) => {
  const parsed = QuerySchema.safeParse(Object.fromEntries(query));
  if (!parsed.success) return accountError('invalid', { error: 'The repository, state or page is not valid.' });
  const { owner, repo, page } = parsed.data;

  const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) };
  const result = await withUserClient(ctx, ctx.session, (client) => listPullRequests(client, parsed.data, options));
  if (!result.ok) return accountTokenError(result);
  if (!result.value.ok) return accountError(result.value.code);

  const { pulls, hasMore } = result.value;
  const reviews = newestReviews(await listHistory(ctx.store, ctx.session.accountId, ctx.now), owner, repo);
  return accountJson<PullsBody>({
    pulls: pulls.map((pull) => ({ ...pull, lastReview: lastReviewOf(reviews.get(pull.number), pull.headSha) })),
    nextPage: hasMore && page < MAX_PULLS_PAGE ? page + 1 : null,
  });
});

/**
 * By pull request. A review that failed says nothing about the pull request, so it does not count. No AI looked at the code
 * for a simulated one, so it never hides a real one.
 */
function newestReviews(history: HistoryListItem[], owner: string, repo: string): Map<number, HistoryListItem> {
  const newest = new Map<number, HistoryListItem>();
  for (const review of history) {
    const { simulated, status, target } = review;
    if (status !== 'done' || target.kind !== 'github_pr') continue;
    // GitHub's names are the same in any letter case.
    if (`${target.owner}/${target.repo}`.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) continue;
    const newer = newest.get(target.number);
    if (newer === undefined || (newer.simulated && !simulated)) newest.set(target.number, review);
  }
  return newest;
}

function lastReviewOf(review: HistoryListItem | undefined, headSha: string): PullItem['lastReview'] {
  if (review === undefined) return null;
  const { runId, createdAt, critical, warning, info, linkAlive, simulated, stoppedEarly } = review;
  return {
    runId,
    at: createdAt,
    findings: critical + warning + info,
    current: review.headSha === headSha,
    linkAlive,
    simulated,
    stoppedEarly,
  };
}
