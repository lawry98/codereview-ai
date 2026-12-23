'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, KeyRound, Sparkles } from 'lucide-react';
import { z } from 'zod';

import { CREDITS_ENDPOINT, type CreditsStatusBody } from '@/lib/run-protocol';
import { cn } from '@/lib/utils';

/**
 * How many free live runs (demo credits) this visitor has left today (ARCHITECTURE.md, "Demo credits").
 *
 * `useCredits()` reads `GET CREDITS_ENDPOINT`, which never consumes a credit; the page calls `refresh()` after each
 * live run or analysis. `CreditsNotice` renders the count, the BYOK state or the exhausted message in a polite live region.
 */

const count = z.number().int().nonnegative();

/** Validates the `GET CREDITS_ENDPOINT` body; a reply of any other shape is ignored. */
const CreditsStatusBodySchema = z.object({
  limit: count,
  remaining: count,
  globalLimit: count,
  globalRemaining: count,
  resetAt: z.string().min(1),
}) satisfies z.ZodType<CreditsStatusBody>;

export interface UseCreditsResult {
  /** Latest status from the server, or `null` before the first successful read (or if it failed). */
  credits: CreditsStatusBody | null;
  /** Re-reads the status; a failed read keeps the last known value. Never rejects. */
  refresh: () => Promise<void>;
}

/** Reads the credit status. Resolves `null` on an error status, a body of the wrong shape, a network failure or an abort. */
async function readCredits(signal: AbortSignal): Promise<CreditsStatusBody | null> {
  try {
    const response = await fetch(CREDITS_ENDPOINT, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      signal,
    });
    if (!response.ok) return null;
    const parsed = CreditsStatusBodySchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function useCredits(): UseCreditsResult {
  const [credits, setCredits] = useState<CreditsStatusBody | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    // A newer read supersedes an older one still in flight, so a slow stale reply never overwrites a fresh one.
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    return readCredits(controller.signal).then((status) => {
      // A failed read keeps the notice's last state.
      if (status && !controller.signal.aborted) setCredits(status);
      if (controllerRef.current === controller) controllerRef.current = null;
    });
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [refresh]);

  return { credits, refresh };
}

/** The part of a credit status the notice needs: `CreditsStatusBody` and `useReviewRun().credits` both fit. */
export interface CreditsSummary {
  remaining: number;
  limit: number;
  /** Shared free runs left today across all visitors, when known. */
  globalRemaining?: number;
}

export interface CreditsNoticeProps {
  credits: CreditsSummary | null;
  /** A personal API key is applied: runs do not use free credits. */
  byokActive: boolean;
  /** The latest live request was refused with `credits_exhausted`. */
  exhausted: boolean;
  className?: string;
}

type Notice = { tone: 'info' | 'byok' | 'exhausted'; text: string; detail?: string } | null;

function noticeFor({ credits, byokActive, exhausted }: CreditsNoticeProps): Notice {
  if (byokActive) {
    return { tone: 'byok', text: 'Using your own key: free runs are not used' };
  }
  // Any cap (visitor, IP or the shared daily one) ends free runs until the next UTC midnight.
  if (exhausted || credits?.remaining === 0 || credits?.globalRemaining === 0) {
    return {
      tone: 'exhausted',
      text: 'No free live runs left today.',
      detail:
        'Add your own API key to keep reviewing, or watch a recorded run (no key needed). ' +
        'Free runs reset at midnight UTC.',
    };
  }
  if (credits) {
    return { tone: 'info', text: `${credits.remaining} of ${credits.limit} free live runs left today` };
  }
  return null;
}

const ICONS = { info: Sparkles, byok: KeyRound, exhausted: Ban } as const;

export default function CreditsNotice(props: CreditsNoticeProps) {
  const notice = noticeFor(props);
  const Icon = notice ? ICONS[notice.tone] : null;

  // The live region is always mounted, so screen readers announce changes to its text.
  return (
    <div
      role="status"
      aria-live="polite"
      data-tone={notice?.tone ?? 'none'}
      className={cn(
        'text-sm',
        notice?.tone === 'exhausted'
          ? [
              'rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900',
              'dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
            ]
          : 'text-muted-foreground',
        !notice && 'sr-only',
        props.className,
      )}
    >
      {notice && Icon && (
        <p className="flex items-start gap-2">
          <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            <span className={cn(notice.tone === 'exhausted' && 'font-medium')}>{notice.text}</span>
            {notice.detail && (
              <>
                {' '}
                <span className="block">{notice.detail}</span>
              </>
            )}
          </span>
        </p>
      )}
    </div>
  );
}
