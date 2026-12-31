import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * One line of a document about the account: what it is on the left, what holds for it on the right, and at the end the
 * control that changes it. Without room for that, measured in the text's own size, all stand below each other. The heading is
 * one below the `h2` of its section. Needs `AccountFrame`, whose pane it measures.
 */
export default function FactRow({
  title,
  control,
  children,
  className,
}: {
  title: string;
  /** A switch stays beside the text at every width; a button goes below it in a narrow pane. */
  control?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'grid grid-cols-[13rem_minmax(0,1fr)] gap-x-4 border-t border-border py-3 @max-[38rem]/pane:grid-cols-[minmax(0,1fr)] @max-[38rem]/pane:gap-y-1',
        className,
      )}
    >
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="flex min-w-0 items-start justify-between gap-6 @max-[38rem]/pane:has-[>[data-control]_button:not([role=switch])]:flex-col @max-[38rem]/pane:has-[>[data-control]_button:not([role=switch])]:gap-2.5">
        <div className="max-w-[62ch] min-w-0 text-base text-foreground-soft">{children}</div>
        {control !== undefined && (
          <div
            data-control
            // Very large text can need a second line in a button.
            className="flex max-w-full shrink-0 [&_button:not([role=switch])]:h-auto [&_button:not([role=switch])]:min-h-(--control-h-sm) [&_button:not([role=switch])]:shrink [&_button:not([role=switch])]:whitespace-normal"
          >
            {control}
          </div>
        )}
      </div>
    </div>
  );
}
