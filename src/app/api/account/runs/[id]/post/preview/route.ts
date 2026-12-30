import { z } from 'zod';

import { appInstallUrl, type CoreConfig, createPostPreview, formatTargetLabel, reviewsAutomatically, targetUrl } from '@/core';
import { accountError, accountJson, accountRoute } from '@/lib/account-guard';
import { ACCOUNT_ERRORS, type AccountErrorBody, type PostPreviewBody } from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/account/runs/[id]/post/preview: the exact text that `POST .../post` would send to the pull request, after
 * looking whether it could be sent at all. Nothing is written to GitHub.
 */
export const { POST } = accountRoute(
  'POST',
  {
    bucket: 'github',
    params: { id: 'run' },
    body: { findingIds: z.array(z.string()), placement: z.enum(['inline', 'body']) },
  },
  async ({ ctx, run, body, signal }) => {
    const result = await createPostPreview(ctx, { entry: run, ...body, signal });
    if (!result.ok) {
      const { code, message, movedTo } = result;
      return code === 'not_installed'
        ? notInstalled(ctx.config)
        : accountError(code, { error: message, movedTo });
    }
    const { preview, expiresAt } = result;
    const { contentHash, number, owner, payload, previewId, repo } = preview;
    const target = { kind: 'github_pr' as const, owner, repo, number };
    return accountJson<PostPreviewBody>({
      previewId,
      contentHash,
      expiresAt,
      login: ctx.session.login,
      pullRequest: formatTargetLabel(target),
      url: targetUrl(target),
      body: payload.body,
      comments: payload.comments.map((comment) => ({
        path: comment.path,
        line: comment.line,
        startLine: comment.start_line ?? null,
        body: comment.body,
      })),
    });
  },
);

/** The one refusal that people can put right somewhere else, so it says where, and what else that brings. */
function notInstalled(config: CoreConfig): Response {
  const { status, message } = ACCOUNT_ERRORS.not_installed;
  return accountJson<AccountErrorBody>(
    {
      error: message,
      code: 'not_installed',
      installUrl: appInstallUrl(config.accounts.appSlug),
      automaticReviews: reviewsAutomatically(config),
    },
    { status },
  );
}
