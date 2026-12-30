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
 */
export default function Header() {
  const pathname = usePathname();
  const account = useAccountParts();

  return (
    <header className="stays-in-view sticky top-0 z-(--z-header) flex h-(--header-h) items-center border-b border-border bg-background pr-3 pl-5 max-md:pr-1 max-md:pl-4">
      <Link
        href="/"
        className="flex h-full min-w-0 items-center text-md font-semibold tracking-[-0.005em] outline-offset-[-4px]"
      >
        {/* Only very large text on a phone needs this: cutting the name is better than a page that scrolls sideways. */}
        <span className="truncate">CodeReview AI</span>
      </Link>
      {account && <account.AccountLinks />}
      <nav aria-label="Main" className="ml-auto flex shrink-0 items-center gap-1 text-sm">
        {account && <account.AccountControl />}
        <Link href="/evals" aria-current={pathname === '/evals' ? 'page' : undefined} className={linkClasses}>
          Evals
        </Link>
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className={cn(linkClasses, 'max-[22.4375rem]:hidden')}>
          GitHub
        </a>
        <ThemeMenu />
      </nav>
    </header>
  );
}
