import { historyEntryOf, isSignInAlive, recordHistory, type ReviewMode, type RunRecording } from '@/core';
import type { AccountContext } from '@/lib/account-guard';

/**
 * - `added`: the run is in the history of the person who started it.
 * - `not_added`: nobody is signed in, or it did not work. The run is saved all the same.
 * - `removed`: the person signed out while the review ran, so the run is deleted again and its link must not be handed out.
 *   Signing in again in the same browser is not signing out.
 */
export type HistoryOutcome = 'added' | 'not_added' | 'removed';

/**
 * Adds a saved run to the history of `account`. `stored` is the run as `saveRun` returned it, sanitized. Never throws: what
 * goes wrong here is logged by error name only and must not harm the review.
 */
export async function addToHistory(
  account: AccountContext | null,
  stored: RunRecording,
  mode: ReviewMode,
): Promise<HistoryOutcome> {
  if (account === null) return 'not_added';
  const { session, store } = account;
  let isOver = false;
  try {
    const added = await recordHistory(store, session.accountId, historyEntryOf(stored, { mode }), {
      stillAllowed: async () => {
        isOver = !(await isSignInAlive(store, session));
        return !isOver;
      },
    });
    return added ? 'added' : 'removed';
  } catch (error) {
    console.error('A review was not added to the history:', error instanceof Error ? error.name : 'non-Error value thrown');
    // Taking the run back was at least begun when the sign-in is over.
    return isOver ? 'removed' : 'not_added';
  }
}
