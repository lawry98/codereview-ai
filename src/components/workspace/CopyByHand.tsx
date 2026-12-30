'use client';

import { useId, useRef, type RefObject } from 'react';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

/** The link, selected, for a browser that refuses the clipboard. `CopyLink` loads it then. */
export default function CopyByHand({
  url,
  button,
  onClose,
}: {
  /** Null: closed. */
  url: string | null;
  /** What was pressed: it gets the focus back. */
  button: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  return (
    <Dialog open={url !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          field.current?.focus();
          field.current?.select();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          button.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Copy this link</DialogTitle>
          <DialogDescription>
            Your browser blocked copying. The link is selected: press Ctrl+C, or Cmd+C on a Mac.
          </DialogDescription>
        </DialogHeader>
        <label htmlFor={fieldId} className="sr-only">
          Link to this review
        </label>
        <Input
          ref={field}
          id={fieldId}
          readOnly
          value={url ?? ''}
          onFocus={(event) => event.currentTarget.select()}
          className="font-mono text-code"
        />
      </DialogContent>
    </Dialog>
  );
}
