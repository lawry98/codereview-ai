'use client';

import { useId, useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useCopy } from '@/hooks/use-copy';
import { sharePath } from '@/lib/run-protocol';

/** The absolute address of a run's share page on `origin`. */
export function shareUrl(shareId: string, origin: string): string {
  return `${origin}${sharePath(shareId)}`;
}

/**
 * Copies the link to a run's share page (`/r/<id>`; a share id or a bundled `demo-<slug>`). Where the browser refuses
 * the clipboard (an insecure origin, blocked permission), a small dialog shows the link, selected, to copy by hand.
 */
export default function CopyLink({ shareId }: { shareId: string }) {
  const { copy } = useCopy();
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();

  const copyLink = async () => {
    const url = shareUrl(shareId, window.location.origin);
    if (await copy(url)) toast.success('Link copied');
    else setManualUrl(url);
  };

  return (
    <>
      <Button ref={button} type="button" variant="quiet" size="sm" onClick={() => void copyLink()}>
        <Copy aria-hidden className="size-3.5" />
        Copy link
      </Button>
      <Dialog open={manualUrl !== null} onOpenChange={(open) => !open && setManualUrl(null)}>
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
            value={manualUrl ?? ''}
            onFocus={(event) => event.currentTarget.select()}
            className="font-mono text-code"
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
