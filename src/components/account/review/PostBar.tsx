'use client';

import { useCallback, useRef, useState, useSyncExternalStore } from 'react';

import PostDialog, { type PostDialogProps } from '@/components/account/review/PostDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

/**
 * Below the list of findings: the way to the pull request, and how many findings are on it and handled. Beside the source it stays
 * at the lower edge of the sheet while a long list scrolls behind it.
 */
export default function PostBar(props: Omit<PostDialogProps, 'onClose' | 'onLock'>) {
  const { notes, findings } = props;
  const marks = useSyncExternalStore(notes.subscribe, notes.marks, notes.marks);
  const handled = findings.filter(({ finding }) => (marks.get(finding.id)?.status ?? 'open') !== 'open').length;
  const posted = findings.filter(({ finding }) => marks.get(finding.id)?.posted?.unconfirmed === false).length;

  const [open, setOpen] = useState(false);
  /** While it posts, the dialog stays: whoever closed it would never see the answer. */
  const locked = useRef(false);
  const lock = useCallback((on: boolean) => {
    locked.current = on;
  }, []);

  return (
    <div
      data-post-bar
      className={cn(
        'flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-background px-4 py-1.5 text-sm md:px-5',
        // The line above it lies on that of the last row, and is there for a row that scrolls behind the bar.
        'lg:sticky lg:bottom-0 lg:z-1 lg:mr-px lg:pr-[19px] lg:shadow-[0_-1px_0_var(--border)] short:static',
      )}
    >
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next || !locked.current) setOpen(next);
        }}
      >
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-w-full @max-[19rem]/sheet:h-auto @max-[19rem]/sheet:py-1 @max-[19rem]/sheet:whitespace-normal"
          >
            Post to pull request
          </Button>
        </DialogTrigger>
        <PostDialog
          {...props}
          onClose={() => setOpen(false)}
          onLock={lock}
        />
      </Dialog>
      <p className="ml-auto text-muted-foreground">
        {posted > 0 && `${posted} posted, `}
        {handled} of {findings.length} handled
      </p>
    </div>
  );
}
