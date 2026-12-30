'use client';

import { useRef, useState } from 'react';

import { type ExampleNames, reviewName } from '@/components/account/reviews/review-text';
import FieldError from '@/components/launch/FieldError';
import { forgetSavedRun } from '@/components/launch/review-memory';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { accountRequest } from '@/lib/account-client';
import { accountRunEndpoint, type HistoryItem } from '@/lib/account-protocol';

/**
 * Asks before a review is deleted, says what goes with it, and stays open when it did not work. Give it a `key` per
 * review.
 */
export default function DeleteReview({
  item,
  examples,
  onDeleted,
  onClosed,
}: {
  item: HistoryItem;
  examples: ExampleNames;
  onDeleted: () => void;
  /** The dialog has gone, and the focus has to go somewhere. */
  onClosed: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [state, setState] = useState<'asking' | 'deleting' | 'deleted'>('asking');
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  /** Not while it deletes: leaving the question would look as if nothing happened. */
  const close = () => state === 'asking' && setOpen(false);

  const confirm = async () => {
    setState('deleting');
    setError(null);
    const result = await accountRequest<undefined>(accountRunEndpoint(item.runId), { method: 'DELETE' });
    // Not found: it was deleted in another window, or the first try had worked and only its answer was lost.
    if (result.ok || result.code === 'not_found') {
      setState('deleted');
      forgetSavedRun(item.runId);
      setOpen(false);
      onDeleted();
    } else {
      setState('asking');
      setError(result.message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <DialogHeader>
          <DialogTitle>Delete this review?</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {/* The words of the row that was pressed. */}
            {item.title !== null && <span className="line-clamp-2 text-foreground">{item.title}</span>}
            {reviewName(item, examples)}
          </DialogDescription>
        </DialogHeader>
        <p className="text-base">
          This deletes the findings and your notes. {item.linkAlive && 'The share link stops working for everyone. '}
          {item.target.kind === 'github_pr' && 'What you posted to GitHub stays there. '}
          This cannot be undone.
        </p>
        {error !== null && <FieldError>{error}</FieldError>}
        <DialogFooter>
          <Button ref={cancel} type="button" variant="outline" onClick={() => close()}>
            Cancel
          </Button>
          <Button type="button" loading={state !== 'asking'} onClick={() => void confirm()}>
            {state === 'asking' ? 'Delete review' : 'Deleting'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
