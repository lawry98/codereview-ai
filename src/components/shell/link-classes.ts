import { cn } from '@/lib/utils';

/**
 * The links of the header. On small screens text and sides grow with the browser's setting only as far as the window has
 * room for all of it; zooming the page still makes them larger.
 */
export const linkClasses = cn(
  'flex h-8 items-center rounded-md px-2.5 text-center text-[length:min(var(--fs-sm),4.4cqi)] leading-[1.1] text-muted-foreground transition-colors duration-(--dur-1) ease-out',
  'hover:bg-surface-hover hover:text-foreground active:bg-surface-selected max-md:h-11 max-md:px-[min(0.5rem,2.5cqi)] pointer-coarse:h-11',
  'aria-[current=page]:font-medium aria-[current=page]:text-foreground',
);
