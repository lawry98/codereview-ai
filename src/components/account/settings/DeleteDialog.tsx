'use client';

import { type ReactNode, useRef } from 'react';

import FieldError from '@/components/launch/FieldError';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

/**
 * A button that deletes something for good, and the question before it. The first focus is on Cancel. While it deletes, the
 * question stays: leaving it would look as if nothing happened.
 */
export default function DeleteDialog({
  open,
  onOpenChange,
  title,
  action,
  description,
  deleting,
  error,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** The name of both buttons. */
  action: string;
  description: ReactNode;
  deleting: boolean;
  error: string | null;
  onDelete: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !deleting && onOpenChange(next)}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {action}
        </Button>
      </DialogTrigger>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error !== null && <FieldError>{error}</FieldError>}
        <DialogFooter>
          <Button ref={cancel} type="button" variant="outline" onClick={() => !deleting && onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" loading={deleting} onClick={onDelete}>
            {deleting ? 'Deleting' : action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
