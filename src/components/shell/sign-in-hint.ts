import type { SIGNED_IN_COOKIE } from '@/lib/account-protocol';

/** Only the type is imported: this file is in the first load of pages that load everything about accounts later. */
const HINT: `${typeof SIGNED_IN_COOKIE}=1` = 'cr_signed_in=1';

/**
 * `hasSignInHint` for code that decides whether to load the account parts at all: without the hint nobody is signed in in
 * this browser, and there is nothing of an account to show.
 */
export function mayBeSignedIn(): boolean {
  return document.cookie.split('; ').includes(HINT);
}
