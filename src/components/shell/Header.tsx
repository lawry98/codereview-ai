'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { linkClasses } from '@/components/shell/link-classes';
import ThemeMenu from '@/components/shell/ThemeMenu';
import { useAccountParts } from '@/components/shell/use-account-parts';
import { cn } from '@/lib/utils';

const REPO_URL = 'https://github.com/lawry98/codereview-ai';

/**
 * The one bar on every page: the wordmark, Evals, the repository and the theme. What belongs to an account comes later,
 * between the wordmark and the rest, so nothing that is there already moves. The rest leaves room for it at every width.
 *
 * What it shows follows its own width in rem, not the window's: with large text there is room for less. When even that is
 * too much, the name of the app takes two lines first, then "Sign in".
 *
 * Large text makes nothing in it taller than the bar, or it would lie on the page below. Where a control fills the bar,
 * its focus ring is inside: around it there is no room.
 */
export default function Header() {
  const pathname = usePathname();
  const account = useAccountParts();

  return (
    <header className="stays-in-view @container/header sticky top-0 z-(--z-header) h-(--header-h) border-b border-border bg-background">
      {/* The sides are in here, because a container is measured without its own. */}
      <div className="flex h-full items-center pr-3 pl-5 **:max-h-(--header-h) max-md:pr-1 max-md:pl-4 max-md:**:outline-offset-[-2px] pointer-coarse:**:outline-offset-[-2px]">
        <Link
          href="/"
          className="flex h-full min-w-min shrink-[999] items-center text-[length:min(var(--fs-md),5cqi)] leading-[1.1] font-semibold tracking-[-0.005em] outline-offset-[-4px]"
        >
          CodeReview AI
        </Link>
        {account && <account.AccountLinks />}
        <nav aria-label="Main" className="ml-auto flex min-w-min items-center gap-[min(0.25rem,1.25cqi)]">
          {account && <account.AccountControl />}
          <Link href="/evals" aria-current={pathname === '/evals' ? 'page' : undefined} className={linkClasses}>
            Evals
          </Link>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(linkClasses, '@max-[22.4375rem]/header:hidden')}
          >
            GitHub
          </a>
          <ThemeMenu />
        </nav>
      </div>
    </header>
  );
}
