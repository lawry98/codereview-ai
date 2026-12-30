'use client';

import { useState } from 'react';

import type { AccountFailure, AccountResult } from '@/lib/account-client';
import type { GithubRevokedBody } from '@/lib/account-protocol';
import { getClientSession, hasSignInHint, setClientSession } from '@/lib/session-client';

/** What the page has to say once every sign-in of the account is over, when it does not simply open the start page. */
export type Farewell =
  /** GitHub did not confirm that this site has no access any more. */
  | { kind: 'signed_out' | 'deleted' }
  /** The sign-ins are over, but the server could not delete everything. `message` is its own. */
  | { kind: 'not_deleted'; message: string };

/**
 * Runs a request that ends every sign-in of the account and, when it works, `endSession`. Resolves with the failure while
 * the person is still signed in, and with null when this page has nothing more to offer.
 */
export type LeaveAccount = (
  kind: 'signed_out' | 'deleted',
  request: () => Promise<AccountResult<GithubRevokedBody>>,
) => Promise<AccountFailure | null>;

/** `leaving`: from the press on. The sign-in then ends because the person wanted it, which needs no message. */
export function useLeaveAccount(): { leaving: boolean; farewell: Farewell | null; leave: LeaveAccount } {
  const [leaving, setLeaving] = useState(false);
  const [farewell, setFarewell] = useState<Farewell | null>(null);

  const leave: LeaveAccount = async (kind, request) => {
    setLeaving(true);
    const result = await request();
    if (result.ok) {
      if (!result.body.githubRevoked) setFarewell({ kind });
      return null;
    }
    if (kind === 'deleted' && getClientSession().state === 'signed_in' && !hasSignInHint()) {
      // The answer took the cookies with it: signed out, although it is a failure.
      setFarewell({ kind: 'not_deleted', message: result.message });
      setClientSession({ state: 'signed_out' });
      return null;
    }
    setLeaving(false);
    return getClientSession().state === 'signed_out' ? null : result;
  };
  return { leaving, farewell, leave };
}
