/**
 * How much an account may keep, and for how long. Plain numbers without imports, so the browser can show them too.
 */

/** Reviews in the history of one account. One more removes the oldest. */
export const MAX_HISTORY_ENTRIES = 300;
/** Older reviews are no longer listed. */
export const HISTORY_DAYS = 365;

/** Characters of one comment. */
export const MAX_COMMENT_CHARS = 2_000;
/** Comments on all findings of one review together. */
export const MAX_COMMENTS_PER_RUN = 100;

/** Findings posted to a pull request at once. */
export const MAX_POST_FINDINGS = 30;
/** Bytes of one posted review, as the JSON that goes to GitHub. */
export const MAX_POST_BYTES = 200 * 1024;

/** A sign-in ends after this, however much it is used. */
export const SESSION_DAYS = 30;
/** Sign-ins of one account at the same time. One more ends the oldest. */
export const MAX_SESSIONS = 20;
