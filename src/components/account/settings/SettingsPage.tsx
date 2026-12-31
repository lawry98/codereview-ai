'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';

import AccountFrame from '@/components/account/AccountFrame';
import { DOCUMENT_EDGES } from '@/components/account/edges';
import FactRow from '@/components/account/FactRow';
import BrowserSettings from '@/components/account/settings/BrowserSettings';
import GitHubSection from '@/components/account/settings/GitHubSection';
import { Contents, GitHubSettingsLink, SettingsSection } from '@/components/account/settings/parts';
import ReviewModeRow from '@/components/account/settings/ReviewModeRow';
import StoredData from '@/components/account/settings/StoredData';
import { type Farewell, useLeaveAccount } from '@/components/account/settings/use-leave-account';
import SignInButton from '@/components/account/SignInButton';
import SignInPanel from '@/components/account/SignInPanel';
import type { SiteFacts } from '@/components/account/site-facts';
import { Loading, LoadFailed, SignInNotice, useRetryFocus } from '@/components/account/states';
import { useAccountPage } from '@/components/account/use-account-page';
import FieldError from '@/components/launch/FieldError';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { signOut } from '@/lib/account-client';
import { GITHUB_AUTHORIZATIONS_URL, SETTINGS_PATH, type Viewer } from '@/lib/account-protocol';
import { cn } from '@/lib/utils';

const TITLE = 'Settings';
const SHEET_EDGES = 'px-5 max-md:px-4';
const NOTICE_EDGES = cn(DOCUMENT_EDGES, 'pt-[22px] pb-6');
/** Below the heading when nothing else is in the sheet: in one column the pane follows. */
const EMPTY_SHEET = <div className="h-5 shrink-0" />;

export interface SettingsPageProps {
  /** What the server saw. */
  signedIn: boolean;
  facts: SiteFacts;
  /** Where GitHub lets people choose the repositories of the App. */
  repositoriesUrl: string;
}

/** The options of the account and of this browser, in every state of the sign-in. */
export default function SettingsPage({ signedIn, facts, repositoriesUrl }: SettingsPageProps) {
  const page = useAccountPage(signedIn);
  const { leaving, farewell, leave } = useLeaveAccount();
  const heading = useRef<HTMLHeadingElement>(null);
  const onRetried = useRetryFocus(
    page.view === 'signed_in',
    useCallback(() => heading.current, []),
  );

  if (farewell !== null && page.view !== 'signed_in') return <FarewellPage farewell={farewell} />;
  if (page.view === 'sign_in') {
    return (
      <SignInPanel
        title={TITLE}
        lead="Sign in to change what is saved to your account."
        returnTo={SETTINGS_PATH}
        facts={facts}
      >
        <BrowserSettings />
      </SignInPanel>
    );
  }

  const frame = (sheet: ReactNode, pane: ReactNode) => (
    <AccountFrame title={TITLE} headingRef={heading} sheet={sheet} label="Your settings" resizable={false}>
      {pane}
    </AccountFrame>
  );
  if (page.view === 'failed') {
    return frame(
      EMPTY_SHEET,
      <LoadFailed
        failure={page.failure}
        label="your settings"
        retrying={page.retrying}
        onRetry={() => {
          onRetried();
          page.onRetry();
        }}
        className={NOTICE_EDGES}
      />,
    );
  }
  // Whoever just pressed "Sign out everywhere" knows why the sign-in is over.
  if (page.view === 'ended') return frame(EMPTY_SHEET, !leaving && <SignInNotice inPlace className={NOTICE_EDGES} />);

  // Until the answer is there the page has all its controls. Only what is about the person is missing.
  const viewer = page.view === 'signed_in' ? page.viewer : null;
  return frame(
    <>
      <SignedInAs viewer={viewer} />
      <Contents />
    </>,
    <>
      <SettingsSection id="reviews">
        <ReviewModeRow viewer={viewer} />
        <FactRow title="Your own API key">
          Set it on the{' '}
          <Button asChild variant="link">
            <Link href="/">start page</Link>
          </Button>
          . It is kept only while that page is open, and never saved.
        </FactRow>
      </SettingsSection>
      <BrowserSettings />
      <GitHubSection viewer={viewer} facts={facts} repositoriesUrl={repositoriesUrl} leave={leave} />
      <StoredData known={viewer !== null} facts={facts} leave={leave} />
    </>,
  );
}

function SignedInAs({ viewer }: { viewer: Viewer | null }) {
  const [signingOut, setSigningOut] = useState(false);
  const [failed, setFailed] = useState(false);

  const leave = async () => {
    setSigningOut(true);
    setFailed(false);
    if ((await signOut()).ok) return;
    setSigningOut(false);
    setFailed(true);
  };

  return (
    <div className={SHEET_EDGES}>
      {viewer === null ? (
        <Loading label="your settings" className="mt-1 flex h-[1lh] items-center text-base">
          <Skeleton className="h-3.5 w-48" />
        </Loading>
      ) : (
        <p className="mt-1 text-base [overflow-wrap:anywhere] text-foreground-soft">You are signed in as {viewer.login}.</p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        loading={signingOut}
        onClick={() => void leave()}
        className="mt-3 max-lg:mb-5"
      >
        {signingOut ? 'Signing out' : 'Sign out'}
      </Button>
      {failed && <FieldError className="mt-2 max-lg:-mt-3 max-lg:mb-5">You are still signed in. Try again.</FieldError>}
    </div>
  );
}

const FAREWELL_TITLES: Record<Farewell['kind'], string> = {
  signed_out: 'You are signed out',
  deleted: 'Your data is deleted',
  not_deleted: 'Not everything is deleted',
};

/** The page after every sign-in of the account has ended, when there is something left that the person has to do. */
function FarewellPage({ farewell }: { farewell: Farewell }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // What was pressed is gone with the page it was on.
  useEffect(() => heading.current?.focus(), []);

  return (
    <AccountFrame
      title={FAREWELL_TITLES[farewell.kind]}
      headingRef={heading}
      label="This browser"
      resizable={false}
      sheet={
        <div className={cn(SHEET_EDGES, 'pb-5')}>
          {farewell.kind === 'not_deleted' ? (
            <>
              <p className="mt-1 max-w-[62ch] text-base text-foreground-soft">{farewell.message}</p>
              <SignInButton returnTo={SETTINGS_PATH} size="field" className="mt-3.5" buttonClassName="max-md:w-full" />
            </>
          ) : (
            <>
              <p className="mt-1 max-w-[62ch] text-base text-foreground-soft">
                GitHub did not confirm that access has ended. You can end it on GitHub.
              </p>
              <p className="mt-2 text-base">
                <GitHubSettingsLink href={GITHUB_AUTHORIZATIONS_URL}>Open GitHub settings</GitHubSettingsLink>
              </p>
            </>
          )}
        </div>
      }
    >
      <BrowserSettings />
    </AccountFrame>
  );
}
