'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, CircleUserRound } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { SignInForm } from '@/components/account/SignInButton';
import { ACCOUNT_LINKS, LINKS_IN_BAR_QUERY } from '@/components/shell/account-links';
import type { AccountMenuProps } from '@/components/shell/AccountMenu';
import { linkClasses } from '@/components/shell/link-classes';
import { useSessionInOtherTabs } from '@/components/shell/session-tabs';
import { useMenuOnDemand } from '@/components/shell/use-menu-on-demand';
import { Button } from '@/components/ui/button';
import { RunningDot } from '@/components/ui/running-dot';
import { useMediaQuery } from '@/hooks/use-media-query';
import { loadSession, useClientSession } from '@/lib/session-client';

const loadMenu = () => import('@/components/shell/AccountMenu');

/** Where a signed-in person works, beside the wordmark. On phones they are in the menu. */
export function AccountLinks() {
  const session = useClientSession();
  const pathname = usePathname();
  if (session.state !== 'signed_in') return null;
  return (
    <nav aria-label="Your account" className="ml-4 flex shrink-0 items-center gap-1 text-sm max-md:hidden">
      {ACCOUNT_LINKS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          prefetch={false}
          aria-current={pathname === href ? 'page' : undefined}
          className={linkClasses}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** The way in, or the menu of the account. Nothing while that is not known, and nothing on a server without accounts. */
export function AccountControl() {
  const session = useClientSession();
  useEffect(() => void loadSession(), []);
  useSessionInOtherTabs(session);

  if (session.state === 'signed_in') return <AccountButton login={session.viewer.login} />;
  // After signing out the page is about to go.
  if (session.state === 'signed_out' && !session.leaving) return <SignIn />;
  return null;
}

function SignIn() {
  return (
    <SignInForm>
      {(pending) => (
        <button
          type="submit"
          aria-busy={pending || undefined}
          aria-disabled={pending || undefined}
          onClick={pending ? (event) => event.preventDefault() : undefined}
          className={`${linkClasses} gap-1.5 aria-busy:cursor-progress`}
        >
          {pending && <RunningDot className="bg-current" />}
          Sign in
        </button>
      )}
    </SignInForm>
  );
}

function AccountButton({ login }: { login: string }) {
  const phone = !useMediaQuery(LINKS_IN_BAR_QUERY);
  const [signingOut, setSigningOut] = useState(false);
  const { Menu, open, setOpen, button, buttonProps } = useMenuOnDemand<AccountMenuProps>(loadMenu, 'The account menu');

  return (
    <span className="relative inline-flex">
      <Button
        ref={button}
        type="button"
        variant={phone ? 'icon' : 'quiet'}
        aria-label={signingOut ? 'Signing out' : `Account, ${login}`}
        loading={signingOut}
        className={phone ? undefined : 'gap-1 px-2.5 font-normal text-muted-foreground not-disabled:hover:text-foreground pointer-coarse:h-11'}
        {...buttonProps}
      >
        {phone ? (
          !signingOut && <CircleUserRound aria-hidden />
        ) : (
          <>
            <span className="max-w-[16ch] truncate">{signingOut ? 'Signing out' : login}</span>
            {!signingOut && <ChevronDown aria-hidden className="size-3.5" />}
          </>
        )}
      </Button>
      {Menu !== null && (
        <Menu
          open={open}
          onOpenChange={setOpen}
          button={button}
          login={login}
          phone={phone}
          onSigningOut={setSigningOut}
        />
      )}
    </span>
  );
}
