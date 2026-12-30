import { HISTORY_DAYS, MAX_HISTORY_ENTRIES } from '@/core/account/limits';
import { formatNumber, pluralise } from '@/lib/format';
import { daysAsMonths } from '@/lib/relative-time';

/** What people have to know about this deployment before they sign in or install its App. Pages get it from the server. */
export interface SiteFacts {
  /** How long a review can be opened, by its owner as well. */
  shareLinkDays: number;
  /** The App reviews pull requests by itself wherever it is installed. */
  automaticReviews: boolean;
}

/**
 * Stands wherever a button leads to installing the App, before it. Only with `automaticReviews`. It often follows a
 * sentence about what can be reviewed here, so it has to say that the App has other limits: private repositories too.
 */
export const AUTOMATIC_REVIEWS_NOTE =
  'Separately from this website, the GitHub App reviews new and updated pull requests by itself in every repository it is given, private ones too, and posts the result there as a review.';

/** The list lives longer than what it leads to: the findings, the code and the notes go with the review. */
export function howLongReviewsLast({ shareLinkDays }: Pick<SiteFacts, 'shareLinkDays'>): string {
  const [max, months, days] = [formatNumber(MAX_HISTORY_ENTRIES), daysAsMonths(HISTORY_DAYS), pluralise(shareLinkDays, 'day')];
  return `The list keeps up to ${max} reviews for ${months}. A review itself, with its findings and your notes, can be opened for ${days}.`;
}
