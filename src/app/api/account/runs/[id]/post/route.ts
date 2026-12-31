import { z } from 'zod';

import { postReview } from '@/core';
import { accountError, accountJson, accountRoute } from '@/lib/account-guard';
import type { PostResultBody } from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';
/** Longer than a post may take, so that its outcome is always written down. */
export const maxDuration = 90;

/** POST /api/account/runs/[id]/post: sends the preview that the person has seen to GitHub, as one review in their name. */
export const { POST } = accountRoute(
  'POST',
  { bucket: 'post', params: { id: 'run' }, body: { previewId: z.string(), contentHash: z.string() } },
  async ({ ctx, run, body }) => {
    const result = await postReview(ctx, { entry: run, ...body });
    if (!result.ok) return accountError(result.code, { error: result.message, movedTo: result.movedTo });
    const { url, inlineCount, bodyCount } = result;
    return accountJson<PostResultBody>({ url, inlineCount, bodyCount }, { status: 201 });
  },
);
