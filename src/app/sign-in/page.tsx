/**
 * /sign-in: the way in, and what the site would keep about somebody. A sign-in that did not work ends here as well, with
 * the reason. Of the address only a known reason is shown, and only a path of this site is followed.
 */
import type { Metadata } from 'next';

import SignInPanel from '@/components/account/SignInPanel';
import { safeReturnTo } from '@/lib/account-guard';
import { accountMetadata, openAccountPage } from '@/lib/account-page.server';
import { parseSignInReason, RETURN_TO_FIELD, SIGN_IN_REASON_PARAM } from '@/lib/account-protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What comes out is a path, so it does not matter which site it is read against. */
const ANY_ORIGIN = 'http://localhost';

export interface SignInPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** The title is the first thing that a screen reader says after coming back from GitHub, so it has the bad news. */
export async function generateMetadata({ searchParams }: SignInPageProps): Promise<Metadata> {
  const failed = parseSignInReason((await searchParams)[SIGN_IN_REASON_PARAM]) !== null;
  return accountMetadata(failed ? 'Not signed in' : 'Sign in')();
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const { signedIn, facts } = await openAccountPage();
  const query = await searchParams;

  return (
    <SignInPanel
      title="Sign in"
      lead="After signing in, your reviews are kept in one list. You can start them from your pull requests in public repositories, and post what they find to GitHub."
      returnTo={safeReturnTo(query[RETURN_TO_FIELD], ANY_ORIGIN)}
      reason={parseSignInReason(query[SIGN_IN_REASON_PARAM])}
      signedIn={signedIn}
      facts={facts}
    />
  );
}
