'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import ThemeMenu from '@/components/shell/ThemeMenu';
import { cn } from '@/lib/utils';

const REPO_URL = 'https://github.com/lawry98/codereview-ai';

const linkClasses = cn(
  'flex h-8 items-center rounded-md px-2.5 text-muted-foreground transition-colors duration-(--dur-1) ease-out',
  'hover:bg-surface-hover hover:text-foreground active:bg-surface-selected max-md:h-11 pointer-coarse:h-11',
  'aria-[current=page]:font-medium aria-[current=page]:text-foreground',
);

/** The one bar on every page: the wordmark, Evals, the repository and the theme. */
export default function Header() {
  const pathname = usePathname();

  return (
    <header className="stays-in-view sticky top-0 z-(--z-header) flex h-(--header-h) items-center border-b border-border bg-background pr-3 pl-5 max-md:pr-1 max-md:pl-4">
      <Link
        href="/"
        className="flex h-full items-center text-md font-semibold tracking-[-0.005em] whitespace-nowrap outline-offset-[-4px]"
      >
        CodeReview AI
      </Link>
      <nav aria-label="Main" className="ml-auto flex items-center gap-1 text-sm">
        <Link href="/evals" aria-current={pathname === '/evals' ? 'page' : undefined} className={linkClasses}>
          Evals
        </Link>
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className={linkClasses}>
          GitHub
        </a>
        <ThemeMenu />
      </nav>
    </header>
  );
}
