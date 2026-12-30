'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, CircleUserRound } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { ACCOUNT_LINKS, ACCOUNT_LINKS_ID } from '@/components/shell/account-links';
import type { AccountMenuProps } from '@/components/shell/AccountMenu';
import { linkClasses } from '@/components/shell/link-classes';
import { useSessionInOtherTabs } from '@/components/shell/session-tabs';
import { useMenuOnDemand } from '@/components/shell/use-menu-on-demand';
import { Button } from '@/components/ui/button';
import { RETURN_TO_FIELD, SIGN_IN_PATH } from '@/lib/account-protocol';
import { loadSession, useClientSession } from '@/lib/session-client';

const loadMenu = () => import('@/components/shell/AccountMenu');

/** Where a signed-in person works, beside the wordmark. Without room for them they are in the menu. */
export function AccountLinks() {
  const session = useClientSession();
  const pathname = usePathname();
  if (session.state !== 'signed_in') return null;
  return (
    <nav
      id={ACCOUNT_LINKS_ID}
      aria-label="Your account"
      className="ml-4 flex shrink-0 items-center gap-1 @max-[48rem]/header:hidden"
    >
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
  const pathname = usePathname();
  // Known already, this does nothing. After a failure the next page is another chance.
  useEffect(() => void loadSession(), [pathname]);
  useSessionInOtherTabs(session);

  if (session.state === 'signed_in') return <AccountButton login={session.viewer.login} />;
  // After signing out the page is about to go.
  if (session.state === 'signed_out' && !session.leaving) return <SignInLink key={pathname} />;
  return null;
}

/**
 * Leads to the page that says what signing in is for and what the site then keeps; the button there leads to GitHub. The
 * way back has the finding in it that is open right now, so it is read when somebody comes near.
 */
function SignInLink() {
  const pathname = usePathname();
  const [href, setHref] = useState(signInHref);
  const refresh = () => setHref(signInHref());
  return (
    <Link
      href={href}
      prefetch={false}
      aria-current={pathname === SIGN_IN_PATH ? 'page' : undefined}
      onPointerEnter={refresh}
      onFocus={refresh}
      className={linkClasses}
    >
      Sign in
    </Link>
  );
}

function signInHref(): string {
  const { pathname, search, hash } = window.location;
  // On the page itself it leads nowhere new, and keeps the way back that is in the address.
  if (pathname === SIGN_IN_PATH) return pathname + search;
  return `${SIGN_IN_PATH}?${new URLSearchParams({ [RETURN_TO_FIELD]: pathname + search + hash })}`;
}

/** The name, or a figure where there is no room for it. */
function AccountButton({ login }: { login: string }) {
  const [signingOut, setSigningOut] = useState(false);
  const { Menu, open, setOpen, button, buttonProps } = useMenuOnDemand<AccountMenuProps>(loadMenu, 'The account menu');

  return (
    <span className="relative inline-flex">
      <Button
        ref={button}
        type="button"
        variant="quiet"
        aria-label={signingOut ? 'Signing out' : `Account, ${login}`}
        loading={signingOut}
        className="gap-1 px-2.5 text-[length:min(var(--fs-sm),4.4cqi)] font-normal text-muted-foreground not-disabled:hover:text-foreground pointer-coarse:h-11 @max-[48rem]/header:w-(--control-h) @max-[48rem]/header:px-0"
        {...buttonProps}
      >
        <span className="max-w-[16ch] truncate @max-[48rem]/header:hidden">{signingOut ? 'Signing out' : login}</span>
        {!signingOut && (
          <>
            <ChevronDown aria-hidden className="size-3.5 @max-[48rem]/header:hidden" />
            <CircleUserRound aria-hidden className="size-4 @min-[48rem]/header:hidden" />
          </>
        )}
      </Button>
      {Menu !== null && (
        <Menu open={open} onOpenChange={setOpen} button={button} login={login} onSigningOut={setSigningOut} />
      )}
    </span>
  );
}
