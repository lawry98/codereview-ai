import { cn } from '@/lib/utils';

/** One key, as in the list of shortcuts. */
export default function Kbd({ className, ...props }: React.ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm border border-border-strong px-1 font-sans text-xs whitespace-nowrap text-foreground',
        className,
      )}
      {...props}
    />
  );
}
