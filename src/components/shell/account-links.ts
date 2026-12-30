import { PULLS_PATH, REVIEWS_PATH } from '@/lib/account-protocol';

/** The app's own places of a signed-in person: beside the wordmark, or in the menu when there is no room for them. */
export const ACCOUNT_LINKS = [
  { href: REVIEWS_PATH, label: 'Reviews' },
  { href: PULLS_PATH, label: 'Pull requests' },
] as const;

/** Where they are in the bar. The menu looks there whether they can be seen. */
export const ACCOUNT_LINKS_ID = 'account-links';
