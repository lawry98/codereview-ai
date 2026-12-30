import type { LaunchInputs } from '@/components/launch/LaunchScreen';
import type { ShownReview } from '@/components/launch/use-review-session';
import type { ReviewMode, RunEvent } from '@/core/events';
import { buildReviewModel, runningSnippetModel, type ReviewModel } from '@/lib/review-model';

/** The inputs as the page keeps them. */
export type StartInputs = Omit<LaunchInputs, 'reviewMode'> & {
  /** Null until the visitor touches the switch or starts a review: it stands as their account says, or off. */
  reviewMode: ReviewMode | null;
};

/** What a review that is still going has reported so far; no events for pasted code. */
interface Unfinished {
  events: readonly RunEvent[];
  simulated: boolean | null;
}

/**
 * The start page's last review and inputs, for a visitor who opens another page of the app and comes back. They live as
 * long as this page load: nothing is written to Web Storage, and the visitor's API key is not among them.
 */
let review: { shown: ShownReview; unfinished: Unfinished | null } | null = null;
let inputs: StartInputs | null = null;

export function rememberReview(shown: ShownReview | null, unfinished: Unfinished | null): void {
  review = shown === null ? null : { shown, unfinished };
}

/** Leaving the page ends a review that is still going, so it comes back as a stopped one, with what it had found. */
export function recallReview(): ShownReview | null {
  if (review === null) return null;
  const { shown, unfinished } = review;
  return unfinished === null ? shown : { ...shown, model: stoppedModel(unfinished) };
}

function stoppedModel({ events, simulated }: Unfinished): ReviewModel {
  if (events.length === 0) return { ...runningSnippetModel(), phase: 'cancelled', live: null };
  return buildReviewModel({ events, status: 'idle', error: null, simulated });
}

/** The multi-agent switch is not kept either: a slower review is chosen anew on every visit. */
export function rememberInputs(current: StartInputs): void {
  inputs = { ...current, byok: null, reviewMode: null };
}

export function recallInputs(): StartInputs | null {
  return inputs;
}

/** For tests: as after a reload. */
export function forgetReviewMemory(): void {
  review = null;
  inputs = null;
}
