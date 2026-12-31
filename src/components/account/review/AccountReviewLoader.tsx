'use client';

import { mayBeSignedIn } from '@/components/shell/sign-in-hint';
import { useHydrated } from '@/components/source/use-hydrated';
import { useModule } from '@/components/workspace/use-module';
import type { ReviewOwnership, WorkspaceAccount } from '@/components/workspace/workspace-account';
import type { ReviewMode } from '@/core/events';
import { isShareId } from '@/core/runs/share-id';
import type { ReviewTarget } from '@/core/source/types';
import type { FindingView } from '@/lib/review-model';

export interface AccountReviewProps {
  shareId: string;
  /** A replay is on screen: the notes are not shown, and what was not sent yet is kept. */
  running: boolean;
  target: ReviewTarget | null;
  /** The findings that were kept. Only these can be marked and posted. */
  findings: readonly FindingView[];
  mode: ReviewMode;
  /** A live run: whether the server added it to the reviews of the account. */
  inHistory: boolean | undefined;
  /** Null for a review that is not the person's own, and once this part is gone. */
  onChange: (account: WorkspaceAccount | null) => void;
  /** Null while that is not known, and for somebody who is not signed in. */
  onOwnership: (ownership: ReviewOwnership | null) => void;
  /** Says something in the live region of the page. */
  onSay: (text: string) => void;
}

const loadAccountReview = () => import('@/components/account/review/AccountReview');

/**
 * Brings what an account adds to a review: marks, comments and posting. This is in the first load of the page, so it only
 * looks whether somebody may be signed in here. Without that, nothing loads and nothing is asked.
 */
export default function AccountReviewLoader(props: AccountReviewProps) {
  // A bundled recording is nobody's review. Signing in loads the page anew, so what is true now stays true.
  const wanted = useHydrated() && isShareId(props.shareId) && mayBeSignedIn();
  const parts = useModule(wanted, loadAccountReview, (error) => console.error('Your notes could not be loaded:', error));
  return parts !== null && <parts.default {...props} />;
}
