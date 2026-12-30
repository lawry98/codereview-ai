'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { ACCOUNT_LINKS } from '@/components/shell/account-links';
import type { MenuOnDemandProps } from '@/components/shell/use-menu-on-demand';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { signOut } from '@/lib/account-client';
import { SETTINGS_PATH } from '@/lib/account-protocol';
import { notify } from '@/lib/notify';

export interface AccountMenuProps extends MenuOnDemandProps {
  login: string;
  /** The links that the bar has no room for are in here, and whose account it is. */
  phone: boolean;
  /** True from the press on, false when it did not work. */
  onSigningOut: (signingOut: boolean) => void;
}

/** The menu of `AccountControl`. Its own trigger is an empty box over the button, for the menu to stand under. */
export default function AccountMenu({ open, onOpenChange, button, login, phone, onSigningOut }: AccountMenuProps) {
  const pathname = usePathname();
  const links = [...(phone ? ACCOUNT_LINKS : []), { href: SETTINGS_PATH, label: 'Settings' }];

  const leave = async () => {
    onSigningOut(true);
    const result = await signOut();
    if (result.ok) return;
    onSigningOut(false);
    // The menu is closed, so nothing on the page can hold the message.
    void notify('error', 'You are still signed in. Try again.');
  };

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none absolute inset-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-labelledby={undefined}
        aria-label="Account"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          button.current?.focus({ preventScroll: true });
        }}
      >
        {phone && <DropdownMenuLabel className="[overflow-wrap:anywhere]">Signed in as {login}</DropdownMenuLabel>}
        {links.map(({ href, label }) => (
          <DropdownMenuItem key={href} asChild>
            <Link href={href} prefetch={false} aria-current={pathname === href ? 'page' : undefined}>
              {label}
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void leave()}>Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
