import { type AccountStore, deleteHistoryRun, type HistoryEntry, readRunNotes } from '@/core';
import { accountDone, accountError, accountJson, accountRoute } from '@/lib/account-guard';
import type { AccountRunBody } from '@/lib/account-protocol';

export const dynamic = 'force-dynamic';

/**
 * GET /api/account/runs/[id]: what the person noted on a review, or `{ owned: false }` when it is not in their history. A
 * page asks this about any review it shows, so somebody else's is a normal answer and not an error.
 */
export const { GET } = accountRoute('GET', { bucket: 'read', params: { id: 'optional-run' } }, async ({ ctx, run }) => {
  const { now, session, store } = ctx;
  return accountJson<AccountRunBody>(
    run === null ? { owned: false } : await notesOn(store, session.accountId, run, now),
  );
});

/** DELETE /api/account/runs/[id]: the review, the notes on it and its share link. */
export const { DELETE } = accountRoute(
  'DELETE',
  { bucket: 'write', params: { id: 'run' }, body: null },
  async ({ ctx, run }) => {
    const deleted = await deleteHistoryRun(ctx.store, ctx.session.accountId, run.runId);
    return deleted ? accountDone() : accountError('not_found');
  },
);

async function notesOn(
  store: AccountStore,
  accountId: string,
  { runId, status, target }: HistoryEntry,
  now: Date,
): Promise<AccountRunBody> {
  // Null too when the notes have ended with the run, which the history outlives: there is nothing left to work on.
  const found = await readRunNotes(store, { accountId, runId, now });
  if (found === null) return { owned: false };
  // A review that failed has nothing to post either, whatever it is about.
  const posting = target.kind === 'github_pr' && status === 'done' ? 'possible' : 'not_a_pull_request';
  return { owned: true, triage: found.notes, posting };
}
