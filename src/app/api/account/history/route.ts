import { z } from 'zod';

import { deleteHistory, listHistory } from '@/core';
import { accountDone, accountJson, accountRoute } from '@/lib/account-guard';
import { DELETE_HISTORY_CONFIRMATION, type HistoryBody } from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';

/** GET /api/account/history: the person's reviews, newest first. */
export const { GET } = accountRoute('GET', { bucket: 'read' }, async ({ ctx }) =>
  accountJson<HistoryBody>({ items: await listHistory(ctx.store, ctx.session.accountId, ctx.now) }),
);

/** DELETE /api/account/history: all of them, with the notes on them and their share links. */
export const { DELETE } = accountRoute(
  'DELETE',
  { bucket: 'write', body: { confirm: z.literal(DELETE_HISTORY_CONFIRMATION) } },
  async ({ ctx }) => {
    await deleteHistory(ctx.store, ctx.session.accountId);
    return accountDone();
  },
);
