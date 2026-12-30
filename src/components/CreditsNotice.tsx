'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { CREDITS_ENDPOINT, type CreditsStatusBody } from '@/lib/run-protocol';
import { cn } from '@/lib/utils';

/**
 * How many free live runs (demo credits) this visitor has left today (ARCHITECTURE.md, "Demo credits").
 *
 * `useCredits()` reads `GET CREDITS_ENDPOINT`, which never consumes a credit; the page calls `refresh()` after each
 * live run or analysis. `CreditsNotice` renders the count, the BYOK state or the exhausted message in a polite live region.
 */

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** The `GET CREDITS_ENDPOINT` body, or null for any other one. Checked by hand: a schema would bring its whole library. */
function creditsStatusOf(body: unknown): CreditsStatusBody | null {
  if (typeof body !== 'object' || body === null) return null;
  const { limit, remaining, globalLimit, globalRemaining, resetAt } = body as Record<string, unknown>;
  if (!isCount(limit) || !isCount(remaining) || !isCount(globalLimit) || !isCount(globalRemaining)) return null;
  if (typeof resetAt !== 'string' || resetAt === '') return null;
  return { limit, remaining, globalLimit, globalRemaining, resetAt };
}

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
    return response.ok ? creditsStatusOf(await response.json()) : null;
  } catch {
    return null;
  }
}

/** `known`: the status that another page has read a moment ago. It is read again all the same. */
export function useCredits(known: CreditsStatusBody | null = null): UseCreditsResult {
  const [credits, setCredits] = useState(known);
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
  /** What to do when no free runs are left; by default what the start page offers. */
  whenExhausted?: ReactNode;
  className?: string;
}

export type CreditsTone = 'info' | 'byok' | 'exhausted' | 'none';

/** Any cap (visitor, IP or the shared daily one) ends free runs until the next UTC midnight. */
export function creditsTone({
  credits,
  byokActive,
  exhausted,
}: Pick<CreditsNoticeProps, 'credits' | 'byokActive' | 'exhausted'>): CreditsTone {
  if (byokActive) return 'byok';
  if (exhausted || credits?.remaining === 0 || credits?.globalRemaining === 0) return 'exhausted';
  return credits === null ? 'none' : 'info';
}

export default function CreditsNotice(props: CreditsNoticeProps) {
  const { credits, whenExhausted = 'Use your own API key, or watch a recorded review.', className } = props;
  const tone = creditsTone(props);

  // The live region is always mounted, so screen readers announce changes to its text.
  return (
    <div
      role="status"
      aria-live="polite"
      data-tone={tone}
      className={cn('text-sm text-muted-foreground', tone === 'none' && 'sr-only', className)}
    >
      {tone === 'byok' && 'Free live runs are not used.'}
      {tone === 'info' && credits !== null && `${credits.remaining} of ${credits.limit} free live runs left today`}
      {tone === 'exhausted' && (
        <>
          <strong className="font-medium text-foreground">No free live runs left today.</strong> They reset at midnight
          UTC. {whenExhausted}
        </>
      )}
    </div>
  );
}
