'use client';

import { useEffect, useState } from 'react';

import type { LoadFailure } from '@/components/account/states';
import { ACCOUNT_ERRORS, type Viewer } from '@/lib/account-protocol';
import { loadSession, useClientSession } from '@/lib/session-client';

export type AccountPage =
  /** The page without its data. Nothing private is on it. */
  | { view: 'loading' }
  /** The server did not say who is signed in: `LoadFailed`, which takes these three. */
  | { view: 'failed'; failure: LoadFailure; retrying: boolean; onRetry: () => void }
  /** The only view with private content. Mount it only here, so that it goes with the sign-in. */
  | { view: 'signed_in'; viewer: Viewer }
  /** Nobody was signed in when the page came: `SignInPanel`. */
  | { view: 'sign_in' }
  /** The sign-in ended while the page was open: `SignInNotice` in the pane, and nothing private in the sheet. */
  | { view: 'ended' };

const FAILURE: LoadFailure = { code: 'unavailable', message: ACCOUNT_ERRORS.unavailable.message, retryAt: null };

/**
 * What an account page shows right now. `signedIn` is what the server saw; the rest follows the browser's own answer,
 * also after Back, after signing out and after a request that was refused.
 */
export function useAccountPage(signedIn: boolean): AccountPage {
  const session = useClientSession();
  useEffect(() => void loadSession(), []);
  const [retrying, setRetrying] = useState(false);
  const onRetry = () => {
    setRetrying(true);
    void loadSession({ force: true }).then(() => setRetrying(false));
  };

  if (session.state === 'signed_in') return { view: 'signed_in', viewer: session.viewer };
  if (!signedIn) return { view: 'sign_in' };
  if (session.state !== 'unknown') return { view: 'ended' };
  if (session.failed) return { view: 'failed', failure: FAILURE, retrying, onRetry };
  return { view: 'loading' };
}
