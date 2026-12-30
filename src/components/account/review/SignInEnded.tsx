'use client';

import SignInButton from '@/components/account/SignInButton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { sharePath } from '@/lib/run-protocol';

/** The way back to a review after signing in, with the finding that is open. */
export function returnToReview(shareId: string): string {
  return `${sharePath(shareId)}${window.location.hash}`;
}

/**
 * The server ended the sign-in, and the person finds out by something that did not work. The control that they used has
 * left the page with everything private, so there is no place beside it to say so.
 */
export default function SignInEnded({ shareId, lost, onClose }: { shareId: string; lost: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById('review-title')?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>Your sign-in has ended</DialogTitle>
          <DialogDescription>{lost} Sign in again to go on. You come back to this review.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <SignInButton returnTo={returnToReview(shareId)}>Sign in again</SignInButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
