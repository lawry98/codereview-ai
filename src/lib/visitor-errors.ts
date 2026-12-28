import type { ReviewModel } from '@/lib/review-model';

/** What visitors read instead of server advice: they cannot set the server's GITHUB_TOKEN. */
const VISITOR_MESSAGES: Readonly<Record<string, string>> = {
  source_rate_limit:
    'GitHub is limiting requests from this server right now. Try again in a few minutes, or watch a recorded review.',
  source_auth: 'GitHub did not let this server read that repository. Only public repositories can be reviewed here.',
  source_not_found:
    'GitHub has no public repository or pull request at this address. Check the owner, the name and the number.',
};

const FALLBACK = 'GitHub refused this request. Try again later, or watch a recorded review.';

/**
 * The failure of a run in words for a visitor. Core's messages for GitHub errors also serve the CLI and server owners,
 * and some of them say to set `GITHUB_TOKEN`; only those are replaced, so more specific messages stay as they are.
 */
export function visitorFailure(failure: ReviewModel['failure']): ReviewModel['failure'] {
  if (failure === null || !failure.message.includes('GITHUB_TOKEN')) return failure;
  const { code } = failure;
  const message = code !== null && Object.hasOwn(VISITOR_MESSAGES, code) ? VISITOR_MESSAGES[code] : FALLBACK;
  return { ...failure, message };
}

/**
 * A refusal as a visitor should read it. The reply about used-up free runs also names the internal limit and the exact
 * reset time ("(visitor limit)", "(2026-01-02T00:00:00.000Z)"); the sentence around them already says both in words.
 */
export function visitorRefusal(message: string): string {
  return message.replace(/ \((?:visitor|ip|global) limit\)/, '').replace(/ \(\d{4}-\d{2}-\d{2}T[\d:.]+Z\)/, '');
}
