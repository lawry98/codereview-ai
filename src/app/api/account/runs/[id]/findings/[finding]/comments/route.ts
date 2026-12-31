import { z } from 'zod';

import {
  addComment,
  type AddCommentResult,
  MAX_COMMENT_CHARS,
  MAX_COMMENTS_PER_RUN,
  RECORD_ID_PATTERN,
  secretValues,
} from '@/core';
import { accountError, accountJson, accountRoute } from '@/lib/account-guard';
import type { CommentView } from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';

type Refusal = Exclude<Extract<AddCommentResult, { ok: false }>['reason'], 'not_found'>;

const REFUSALS: Record<Refusal, string> = {
  empty: 'Write something first.',
  too_long: `A comment can have at most ${MAX_COMMENT_CHARS.toLocaleString('en-US')} characters.`,
  too_many: `This review already has ${MAX_COMMENTS_PER_RUN} comments. Delete one to add another.`,
};

/** POST /api/account/runs/[id]/findings/[finding]/comments: adds a private comment. The answer has it as it was stored. */
export const { POST } = accountRoute(
  'POST',
  { bucket: 'write', params: { id: 'run', finding: 'finding' }, body: { id: z.string().regex(RECORD_ID_PATTERN).optional(), text: z.string() } },
  async ({ ctx, params, run, body: { id, text } }) => {
    const { config, now, session, store } = ctx;
    const result = await addComment(store, {
      accountId: session.accountId,
      runId: run.runId,
      findingId: params.finding,
      commentId: id,
      text,
      secrets: secretValues(config),
      now,
    });
    if (result.ok) return accountJson<CommentView>(result.comment, { status: 201 });
    if (result.reason === 'not_found') return accountError('not_found');
    return accountError('invalid', { error: REFUSALS[result.reason] });
  },
);
