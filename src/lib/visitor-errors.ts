import type { ReviewModel } from '@/lib/review-model';

/**
 * What visitors read instead of server advice: they cannot set the server's GITHUB_TOKEN. A refused token (`source_auth`)
 * gets the general text: it is the server's problem, and a repository that is not public counts as not found.
 */
const VISITOR_MESSAGES: Readonly<Record<string, string>> = {
  source_rate_limit:
    'GitHub is limiting requests from this server right now. Try again in a few minutes, or watch a recorded review.',
  source_not_found:
    'GitHub has no public repository or pull request at this address. Check the owner, the name and the number.',
};

const FALLBACK = 'GitHub refused this request. Try again later, or watch a recorded review.';

/**
 * How `use-review-run` says that a stream broke off: its `REVIEW_RUN_MESSAGES` `incomplete`, `connectionLost` and (the
 * start of) `malformed`. Written out, because the module comes with the schema library and a saved review has no stream.
 */
const STREAM_BROKE_OFF: readonly string[] = [
  'The review stream ended before the run finished. Please try again.',
  'The connection to the server was lost before the review finished. Please try again.',
];
const STREAM_MALFORMED = 'The review stream was malformed';

/** The same without the words of the protocol it came through. */
const BROKEN_OFF = 'The connection was lost before the review finished. Please try again.';
const UNREADABLE = 'The server sent a reply that this page could not read. Please try again.';

function withoutProtocol(message: string): string {
  if (STREAM_BROKE_OFF.includes(message)) return BROKEN_OFF;
  return message.startsWith(STREAM_MALFORMED) ? UNREADABLE : message;
}

/**
 * The failure of a run in words for a visitor. Core's messages for GitHub errors also serve the CLI and server owners,
 * and some of them say to set `GITHUB_TOKEN`; only those are replaced, so more specific messages stay as they are.
 */
export function visitorFailure(failure: ReviewModel['failure']): ReviewModel['failure'] {
  if (failure === null) return failure;
  const { code } = failure;
  if (!failure.message.includes('GITHUB_TOKEN')) {
    const plain = withoutProtocol(failure.message);
    return plain === failure.message ? failure : { ...failure, message: plain };
  }
  const message = code !== null && Object.hasOwn(VISITOR_MESSAGES, code) ? VISITOR_MESSAGES[code] : FALLBACK;
  return { ...failure, message };
}

/**
 * A refusal as a visitor should read it. The reply about used-up free runs also names the internal limit and the exact
 * reset time ("(visitor limit)", "(2026-01-02T00:00:00.000Z)"); the sentence around them already says both in words.
 */
export function visitorRefusal(message: string): string {
  return withoutProtocol(message).replace(/ \((?:visitor|ip|global) limit\)/, '').replace(/ \(\d{4}-\d{2}-\d{2}T[\d:.]+Z\)/, '');
}
