'use client';

import Link from 'next/link';
import { type ReactNode, useEffect } from 'react';

import { Button } from '@/components/ui/button';
import type { ReviewMode } from '@/core/events';
import { PULLS_PATH } from '@/lib/account-protocol';
import { useClientSession } from '@/lib/session-client';

/** What the start page changes for somebody who is signed in. */
export interface AccountStart {
  /** Which way the multi-agent switch stands at first. */
  reviewMode: ReviewMode;
  /** Below the address: their own pull requests, instead of addresses to try. */
  hint: ReactNode;
}

const HINT = (
  <>
    Public repositories on github.com, or pick one of{' '}
    <Button asChild variant="link">
      <Link href={PULLS_PATH} prefetch={false}>
        your pull requests
      </Link>
    </Button>
    .
  </>
);

/**
 * Tells the start page who is there; draws nothing. It loads only in a browser where somebody signed in, so the page stays
 * as small as it was for everybody else.
 */
export default function AccountStartWatch({ onChange }: { onChange: (account: AccountStart | null) => void }) {
  const session = useClientSession();
  const reviewMode = session.state === 'signed_in' ? session.viewer.reviewMode : null;
  useEffect(() => {
    onChange(reviewMode === null ? null : { reviewMode, hint: HINT });
  }, [reviewMode, onChange]);
  return null;
}
