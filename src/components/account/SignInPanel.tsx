'use client';

import Link from 'next/link';
import { type ReactNode, useEffect, useId } from 'react';

import AccountFrame from '@/components/account/AccountFrame';
import { DOCUMENT_EDGES } from '@/components/account/edges';
import FactRow from '@/components/account/FactRow';
import { markReturn } from '@/components/account/review/after-sign-in';
import SignInButton from '@/components/account/SignInButton';
import { howLongReviewsLast, type SiteFacts } from '@/components/account/site-facts';
import { useHydrated } from '@/components/source/use-hydrated';
import { Button } from '@/components/ui/button';
import { RETURN_TO_FIELD, SIGN_IN_PATH, SIGN_IN_REASONS, type SignInReason } from '@/lib/account-protocol';
import { loadSession, useClientSession } from '@/lib/session-client';
import { cn } from '@/lib/utils';

export interface SignInPanelProps {
  /** The page's heading. */
  title: string;
  /** What signing in is good for on this page. */
  lead: string;
  /** Where to go after signing in: a path of this site, checked by the server. */
  returnTo: string;
  /** Why the last try did not work. */
  reason?: SignInReason | null;
  /** The server saw a sign-in. Only `/sign-in` shows this panel then. */
  signedIn?: boolean;
  facts: SiteFacts;
  /** Shown in the pane first, for what a page offers without an account. */
  children?: ReactNode;
}

/** An account page as somebody sees it who is not signed in: the way in, and what the site would keep about them. */
export default function SignInPanel({
  title,
  lead,
  returnTo,
  reason = null,
  signedIn = false,
  facts,
  children,
}: SignInPanelProps) {
  const session = useClientSession();
  const hydrated = useHydrated();
  useEffect(() => void loadSession(), []);
  const login = session.state === 'signed_in' ? session.viewer.login : null;
  const elsewhere = session.state === 'off' ? (session.signInAt ?? null) : null;
  const inside = login !== null || (signedIn && session.state === 'unknown');

  return (
    <AccountFrame
      title={title}
      label={inside ? 'What this site keeps' : 'About signing in'}
      resizable={false}
      sheet={
        <div className="px-5 pb-5 max-md:px-4">
          <p className="mt-1 max-w-[62ch] text-base text-foreground-soft">
            {!inside ? lead : login === null ? 'You are signed in.' : `You are signed in as ${login}.`}
          </p>
          {reason !== null && !inside && (
            // New once the page runs: an alert that came with the page is not read out.
            <p key={String(hydrated)} role="alert" className="mt-3.5 text-sm text-destructive">
              {SIGN_IN_REASONS[reason]}
            </p>
          )}
          {inside ? (
            <Button asChild size="field" className="mt-3.5 max-md:w-full">
              <Link href="/">Start a review</Link>
            </Button>
          ) : (
            <>
              {elsewhere === null ? (
                <SignInButton
                  // A review from before the sign-in stays without notes, and its page then says so.
                  returnTo={markReturn(returnTo)}
                  size="field"
                  className="mt-3.5"
                  buttonClassName="max-md:w-full"
                />
              ) : (
                <p className="mt-3.5 text-base [overflow-wrap:anywhere]">
                  Sign-in works at{' '}
                  <Button asChild variant="link" className="whitespace-normal">
                    <a href={`${elsewhere}${SIGN_IN_PATH}?${new URLSearchParams({ [RETURN_TO_FIELD]: returnTo })}`}>
                      {elsewhere}
                    </a>
                  </Button>
                  .
                </p>
              )}
              <p className="mt-2.5 text-sm text-muted-foreground">
                You do not need an account to review public code.{' '}
                <Button asChild variant="link">
                  <Link href="/">Start a review</Link>
                </Button>
              </p>
            </>
          )}
        </div>
      }
    >
      {children}
      <WhatIsKept facts={facts} />
    </AccountFrame>
  );
}

function WhatIsKept({ facts }: { facts: SiteFacts }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={cn(DOCUMENT_EDGES, 'pt-[22px] pb-8')}>
      <div className="max-w-[60rem]">
        <h2 id={headingId} className="mb-3 text-lg font-semibold tracking-[-0.005em]">
          What this site keeps when you sign in
        </h2>
        <FactRow title="From GitHub">
          Your user name and id. Your GitHub sign-in is stored encrypted until you sign out.
        </FactRow>
        <FactRow title="Your reviews">
          {howLongReviewsLast(facts)} Reviews of pasted code are not kept.
        </FactRow>
        <FactRow title="Your notes">
          Comments, and what you resolved or dismissed. Only you see them. They are never part of a share link.
        </FactRow>
        <FactRow title="Never kept">Your own API key.</FactRow>
        <FactRow title="Private repositories">They cannot be reviewed here. Only public ones are listed.</FactRow>
        <FactRow title="On GitHub">
          {facts.automaticReviews ? (
            <>
              From this site, nothing is posted until you have seen the exact text and pressed Post. Where you install the
              GitHub App, it also reviews new and updated pull requests by itself, and posts the result there as a review.
            </>
          ) : (
            'Nothing is posted until you have seen the exact text and pressed Post.'
          )}
        </FactRow>
      </div>
    </section>
  );
}
