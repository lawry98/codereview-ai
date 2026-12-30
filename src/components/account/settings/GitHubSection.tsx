'use client';

import { useState } from 'react';

import FactRow from '@/components/account/FactRow';
import { GitHubSettingsLink, SettingsSection } from '@/components/account/settings/parts';
import type { LeaveAccount } from '@/components/account/settings/use-leave-account';
import SignInButton from '@/components/account/SignInButton';
import { Loading } from '@/components/account/states';
import FieldError from '@/components/launch/FieldError';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { signOutEverywhere } from '@/lib/account-client';
import type { Viewer } from '@/lib/account-protocol';

/** What this site may do on GitHub, and how to end that on every device. */
export default function GitHubSection({
  viewer,
  repositoriesUrl,
  leave,
}: {
  viewer: Viewer | null;
  /** Where GitHub lets people choose the repositories of the App. */
  repositoriesUrl: string;
  leave: LeaveAccount;
}) {
  return (
    <SettingsSection id="github">
      {viewer?.github === 'expired' ? (
        <FactRow
          title="Connection"
          control={
            <SignInButton variant="outline" size="sm">
              Sign in again
            </SignInButton>
          }
        >
          GitHub needs you to sign in again before you can list repositories or post.
        </FactRow>
      ) : (
        <FactRow title="Connection">
          {viewer === null ? (
            <Loading>
              <div className="flex h-[1lh] items-center">
                <Skeleton className="h-3.5 w-40" />
              </div>
              <div className="mt-1 flex h-[1lh] items-center">
                <Skeleton className="h-3.5 w-56" />
              </div>
            </Loading>
          ) : (
            <>
              <p className="[overflow-wrap:anywhere]">Connected as {viewer.login}.</p>
              <p className="mt-1">
                <GitHubSettingsLink href={repositoriesUrl}>Change repositories on GitHub</GitHubSettingsLink>
              </p>
            </>
          )}
        </FactRow>
      )}
      <OtherDevicesRow leave={leave} />
    </SettingsSection>
  );
}

function OtherDevicesRow({ leave }: { leave: LeaveAccount }) {
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const end = async () => {
    setEnding(true);
    setError(null);
    const failure = await leave('signed_out', signOutEverywhere);
    if (failure === null) return;
    setEnding(false);
    setError(failure.message);
  };

  return (
    <FactRow
      title="Other devices"
      control={
        <Button type="button" variant="outline" size="sm" loading={ending} onClick={() => void end()}>
          {ending ? 'Signing out' : 'Sign out everywhere'}
        </Button>
      }
    >
      Ends every sign-in of this account and removes this site&apos;s access on GitHub.
      {error !== null && <FieldError className="mt-1">{error}</FieldError>}
    </FactRow>
  );
}
