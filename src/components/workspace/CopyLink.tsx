'use client';

import { useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { CopiedStatus, CopyLabel } from '@/components/ui/copied';
import { useModule } from '@/components/workspace/use-module';
import { useCopy } from '@/hooks/use-copy';
import { notify } from '@/lib/notify';
import { sharePath } from '@/lib/run-protocol';

/** The absolute address of a run's share page on `origin`. */
export function shareUrl(shareId: string, origin: string): string {
  return `${origin}${sharePath(shareId)}`;
}

const loadCopyByHand = () => import('@/components/workspace/CopyByHand');

/**
 * Copies the link to a run's share page (`/r/<id>`; a share id or a bundled `demo-<slug>`). Where the browser refuses
 * the clipboard (an insecure origin, blocked permission), a small dialog shows the link, selected, to copy by hand.
 */
export default function CopyLink({ shareId }: { shareId: string }) {
  const { copied, copy } = useCopy();
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const byHand = useModule(manualUrl !== null, loadCopyByHand, (error) => {
    console.error('The link could not be shown:', error);
    setManualUrl(null);
    void notify('error', 'Your browser blocked copying. Try again.');
  });

  const copyLink = async () => {
    const url = shareUrl(shareId, window.location.origin);
    if (!(await copy(url))) setManualUrl(url);
  };

  return (
    <>
      <Button ref={button} type="button" variant="quiet" size="sm" onClick={() => void copyLink()}>
        {copied ? <Check aria-hidden className="size-3.5 text-pass" /> : <Copy aria-hidden className="size-3.5" />}
        <CopyLabel copied={copied}>Copy link</CopyLabel>
      </Button>
      <CopiedStatus copied={copied}>Link copied</CopiedStatus>
      {byHand !== null && <byHand.default url={manualUrl} button={button} onClose={() => setManualUrl(null)} />}
    </>
  );
}
