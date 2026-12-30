import { PULLS_PATH, REVIEWS_PATH } from '@/lib/account-protocol';

/** The app's own places of a signed-in person: beside the wordmark, on phones in the menu. */
export const ACCOUNT_LINKS = [
  { href: REVIEWS_PATH, label: 'Reviews' },
  { href: PULLS_PATH, label: 'Pull requests' },
] as const;

/**
 * From this width on they stand beside the wordmark. The same as `md` in the classes: in rem, so it follows the text size
 * that somebody set in the browser. Otherwise the links could be missing in the bar and in the menu.
 */
export const LINKS_IN_BAR_QUERY = '(min-width: 48rem)';
