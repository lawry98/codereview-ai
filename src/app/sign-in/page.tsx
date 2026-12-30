/**
 * /sign-in: the way in, and what the site would keep about somebody. A sign-in that did not work ends here as well, with
 * the reason. Of the address only a known reason is shown, and only a path of this site is followed.
 */
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import SignInPanel from '@/components/account/SignInPanel';
import { readPageAccess, safeReturnTo } from '@/lib/account-guard';
import { parseSignInReason, RETURN_TO_FIELD, SIGN_IN_REASON_PARAM } from '@/lib/account-protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Sign in', robots: { index: false, follow: false } };

/** What comes out is a path, so it does not matter which site it is read against. */
const ANY_ORIGIN = 'http://localhost';

export interface SignInPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const access = await readPageAccess(await headers());
  if (!access.enabled) notFound();
  const query = await searchParams;

  return (
    <SignInPanel
      title="Sign in"
      lead="Keep your reviews in one list, start one from your pull requests, and post findings to GitHub."
      returnTo={safeReturnTo(query[RETURN_TO_FIELD], ANY_ORIGIN)}
      reason={parseSignInReason(query[SIGN_IN_REASON_PARAM])}
      signedIn={access.signedIn}
    />
  );
}
