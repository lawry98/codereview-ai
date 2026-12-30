import { deleteComment } from '@/core';
import { accountDone, accountError, accountRoute } from '@/lib/account-guard';

export const dynamic = 'force-dynamic';

/** DELETE /api/account/runs/[id]/findings/[finding]/comments/[comment] */
export const { DELETE } = accountRoute(
  'DELETE',
  { bucket: 'write', params: { id: 'run', finding: 'finding', comment: 'comment' }, body: null },
  async ({ ctx, params, run }) => {
    const deleted = await deleteComment(ctx.store, {
      accountId: ctx.session.accountId,
      runId: run.runId,
      findingId: params.finding,
      commentId: params.comment,
    });
    return deleted ? accountDone() : accountError('not_found');
  },
);
