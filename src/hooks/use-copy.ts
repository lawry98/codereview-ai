'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { copyToClipboard } from '@/lib/utils';

/** How long a control says "Copied" before it returns to its normal label. */
export const COPIED_MS = 2_000;

export interface UseCopy {
  /** True for a moment after a successful copy: swap the icon or the label while it lasts. */
  copied: boolean;
  /** Copies `text`; resolves false when the browser refused, so the caller can offer another way. Never rejects. */
  copy: (text: string) => Promise<boolean>;
}

export function useCopy(): UseCopy {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const copy = useCallback(async (text: string) => {
    const ok = await copyToClipboard(text);
    if (!mounted.current) return ok;
    clearTimeout(timer.current);
    setCopied(ok);
    if (ok) timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    return ok;
  }, []);

  return { copied, copy };
}
