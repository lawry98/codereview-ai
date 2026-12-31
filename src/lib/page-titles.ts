/**
 * What the browser's tab says. The server writes it into a page once, when the page opens; a review that takes over the
 * address of its own page in the browser has to say the same.
 */
export const START_TITLE = 'CodeReview AI - AI-Powered Code Analysis';

/** `name`: the label of the target, or the name of the example. */
export function reviewTitle(name: string): string {
  return `Review of ${name}`;
}
