import { cn } from '@/lib/utils';

/** What the bar of the page is made of: links, and the button that leads to a sign-in. */
export const linkClasses = cn(
  'flex h-8 items-center rounded-md px-2.5 whitespace-nowrap text-muted-foreground transition-colors duration-(--dur-1) ease-out',
  'hover:bg-surface-hover hover:text-foreground active:bg-surface-selected max-md:h-11 max-md:px-2 pointer-coarse:h-11',
  'aria-[current=page]:font-medium aria-[current=page]:text-foreground',
);
