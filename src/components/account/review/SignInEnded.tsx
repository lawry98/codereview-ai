'use client';

import { useId } from 'react';

import SignInButton from '@/components/account/SignInButton';
import type { SignedOut } from '@/components/account/review/review-notes';
import { Button } from '@/components/ui/button';
import { CopiedStatus, CopyLabel } from '@/components/ui/copied';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useCopy } from '@/hooks/use-copy';
import { sharePath } from '@/lib/run-protocol';

/** The way back to a review after signing in, with the finding that is open. */
export function returnToReview(shareId: string): string {
  return `${sharePath(shareId)}${window.location.hash}`;
}

/**
 * The server ended the sign-in, and the person finds out by something that did not work. The control that they used has
 * left the page with everything private, so there is no place beside it to say so. A comment that was not sent is only
 * here now, so it can be copied until the dialog is closed.
 */
export default function SignInEnded({
  shareId,
  lost,
  unsent,
  onClose,
}: SignedOut & { shareId: string; onClose: () => void }) {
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
        {unsent.length > 0 && <Unsent texts={unsent} />}
        <DialogFooter>
          <SignInButton returnTo={returnToReview(shareId)}>Sign in again</SignInButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Unsent({ texts }: { texts: readonly string[] }) {
  const id = useId();
  const { copied, copy } = useCopy();
  const text = texts.join('\n\n');
  const what = texts.length === 1 ? 'your comment' : 'your comments';
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {texts.length === 1 ? 'Your comment, not saved' : 'Your comments, not saved'}
      </label>
      {/* It can be selected as well, where the browser refuses the clipboard. */}
      <Textarea id={id} readOnly rows={4} value={text} aria-describedby={`${id}-note`} />
      <p id={`${id}-note`} className="mt-1.5 text-sm text-muted-foreground">
        It is gone once you leave. Copy it to keep it.
      </p>
      <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void copy(text)}>
        <CopyLabel copied={copied}>Copy {what}</CopyLabel>
      </Button>
      <CopiedStatus copied={copied}>Copied</CopiedStatus>
    </div>
  );
}
