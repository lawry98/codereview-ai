import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * One line of a document about the account: what it is on the left, what holds for it on the right, and at the end the
 * control that changes it. The heading is one below the `h2` of its section.
 */
export default function FactRow({
  title,
  control,
  children,
  className,
}: {
  title: string;
  /** A switch stays beside the text at every width; a button goes below it on phones. */
  control?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'grid grid-cols-[13rem_minmax(0,1fr)] gap-x-4 border-t border-border py-3 max-md:grid-cols-[minmax(0,1fr)] max-md:gap-y-1',
        className,
      )}
    >
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="flex min-w-0 items-start justify-between gap-6 max-md:has-[>[data-control]_button:not([role=switch])]:flex-col max-md:has-[>[data-control]_button:not([role=switch])]:gap-2.5">
        <div className="max-w-[62ch] min-w-0 text-base text-foreground-soft">{children}</div>
        {control !== undefined && (
          <div data-control className="flex shrink-0">
            {control}
          </div>
        )}
      </div>
    </div>
  );
}
