import { z } from 'zod';

import { setFindingStatus } from '@/core';
import { accountError, accountJson, accountRoute } from '@/lib/account-guard';
import type { FindingTriage } from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';

/** PUT /api/account/runs/[id]/findings/[finding]/status: resolves, dismisses or reopens a finding. */
export const { PUT } = accountRoute(
  'PUT',
  {
    bucket: 'write',
    params: { id: 'run', finding: 'finding' },
    body: { status: z.enum(['open', 'resolved', 'dismissed']) },
  },
  async ({ ctx, params, run, body: { status } }) => {
    const { now, session, store } = ctx;
    const ref = { accountId: session.accountId, runId: run.runId, findingId: params.finding, now };
    const notes = await setFindingStatus(store, { ...ref, status });
    return notes === null ? accountError('not_found') : accountJson<FindingTriage>(notes);
  },
);
