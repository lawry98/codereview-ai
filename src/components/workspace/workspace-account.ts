import type { ReactNode } from 'react';

import type { FindingStatus } from '@/lib/account-protocol';

/**
 * What an account adds to a review: the owner's marks and comments, and posting. The workspace knows only this form and
 * asks for the parts to show, so the code behind them loads for signed-in owners alone. Without an account it is null and
 * the workspace shows no sign of it.
 *
 * It is a new object whenever anything in it changes, so a memoised row can compare it.
 */
export interface WorkspaceAccount {
  statusOf: (findingId: string) => FindingStatus;
  hasComments: (findingId: string) => boolean;
  /** At the end of an open note. Null for a finding that was not kept. */
  renderActions: (findingId: string) => ReactNode;
  /** Right below the list of findings: "Post to pull request". Null when there is nothing to post. */
  sheet: ReactNode;
  /** For the keys: sets the status, or opens the finding again when it has it. Nothing for one that was not kept. */
  toggleStatus: (findingId: string, status: Exclude<FindingStatus, 'open'>) => void;
}

/** Whose review it is, for somebody who is signed in. */
export interface ReviewOwnership {
  isOwn: boolean;
  /** In words, for the run details. */
  text: ReactNode;
  /** Why nothing can be noted or posted here, for somebody who has just signed in. In the place of the post bar. */
  notice: ReactNode;
  /** It was their own until they deleted it: its link leads nowhere. */
  isDeleted: boolean;
  /** Starts the same review again, on the start page. Null where that cannot be done. */
  onRunAgain: (() => void) | null;
}
