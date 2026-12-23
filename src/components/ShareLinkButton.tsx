'use client';

import { useId, useRef, useSyncExternalStore } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { sharePath } from '@/lib/run-protocol';
import { cn } from '@/lib/utils';

/**
 * Shows a run's share link (`<origin>/r/<id>`) in a read-only field and copies it. Used on the share page and after
 * live runs. Copies with the async Clipboard API; where that is missing or refused (insecure origin, permissions),
 * it selects the field instead so the visitor can copy it by hand. Either way a toast says what happened.
 */

export interface ShareLinkButtonProps {
  /** A share id or a bundled recording id (`demo-<slug>`). */
  shareId: string;
  className?: string;
}

export const SHARE_LINK_MESSAGES = {
  copied: 'Share link copied',
  manual: 'Copy the selected link',
  manualHint: 'Your browser blocked automatic copying: press Ctrl+C (or Cmd+C) to copy it.',
} as const;

// The origin never changes while the page is open, and the server has none: hydrate with the relative path, then
// show the full URL (no hydration mismatch, no state set in an effect).
const subscribeToNothing = () => () => {};
const getBrowserOrigin = () => window.location.origin;
const getServerOrigin = () => null;

/** The absolute share URL of `shareId` on `origin`. */
export function shareUrl(shareId: string, origin: string): string {
  return `${origin}${sharePath(shareId)}`;
}

export default function ShareLinkButton({ shareId, className }: ShareLinkButtonProps) {
  const origin = useSyncExternalStore(subscribeToNothing, getBrowserOrigin, getServerOrigin);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const displayed = origin === null ? sharePath(shareId) : shareUrl(shareId, origin);

  const selectLink = () => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  };

  const copy = async () => {
    const url = shareUrl(shareId, window.location.origin);
    try {
      // `navigator.clipboard` is undefined on insecure origins despite its DOM type.
      const clipboard = navigator.clipboard as Clipboard | undefined;
      if (!clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await clipboard.writeText(url);
      toast.success(SHARE_LINK_MESSAGES.copied, { description: url });
    } catch {
      selectLink();
      toast.info(SHARE_LINK_MESSAGES.manual, { description: SHARE_LINK_MESSAGES.manualHint });
    }
  };

  return (
    <div className={cn('flex w-full min-w-0 items-center gap-2 sm:w-auto', className)}>
      <label htmlFor={inputId} className="sr-only">
        Share link
      </label>
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        readOnly
        value={displayed}
        onFocus={(event) => event.currentTarget.select()}
        className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2.5 font-mono text-xs text-muted-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:w-72 sm:flex-none dark:bg-input/30"
      />
      <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
        <Copy aria-hidden />
        Copy link
      </Button>
    </div>
  );
}
