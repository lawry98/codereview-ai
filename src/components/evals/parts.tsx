/** Small pieces shared by the sections of the evals page. Server-renderable, no state. */
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * For what the contents list links to. The page-wide scroll padding leaves room for the workspace's pane bar and file
 * header, which this page does not have: a target lands right below the header here.
 */
export const ANCHOR_CLASSES = 'scroll-mt-[calc(-1*var(--panebar-h)-44px)]';

/** For a disclosure's summary: its arrow stands in the gutter, so its text starts where the rest does. */
export const GUTTER_SUMMARY = '-ml-1.5 lg:-ml-[26px]';

/**
 * How much of a whole, as a bar. The numbers always stand beside it, so it is hidden from screen readers. One neutral
 * ink: colour belongs to severity, and a rate is neither good nor bad by itself.
 */
export function Meter({ value, of, className }: { value: number; of: number; className?: string }) {
  if (of <= 0) return null;
  return (
    <span aria-hidden className={cn('flex h-1.5 min-w-0 gap-0.5', className)}>
      {value > 0 && <span className="rounded-r-sm bg-foreground-soft forced-colors:bg-[CanvasText]" style={{ flex: `${value} 1 0` }} />}
      {of > value && <span className="bg-border" style={{ flex: `${of - value} 1 0` }} />}
    </span>
  );
}

/** Something a reader must know before comparing numbers. */
export function Note({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="max-w-[74ch] rounded-md border border-border-strong px-3 py-2 text-sm">
      {children}
    </p>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono text-[0.94em] text-code-foreground">{children}</code>;
}

/** A wide table: it scrolls inside itself, by touch and with the arrow keys, and says so when it has to. */
export function ScrollTable({
  label,
  hint,
  minWidth,
  children,
}: {
  label: string;
  /** Shown while the table is wider than its frame. */
  hint: string;
  /** Tailwind classes: the container width below which `hint` shows, and nothing else. */
  minWidth: 'wide' | 'medium';
  children: ReactNode;
}) {
  return (
    <div className="@container min-w-0">
      <p className={cn('hidden pb-1.5 text-xs text-muted-foreground', minWidth === 'wide' ? '@max-[56rem]:block' : '@max-[46rem]:block')}>
        {hint}
      </p>
      <div
        role="region"
        aria-label={label}
        tabIndex={0}
        className="scrollbar-thin @container overflow-x-auto border-y border-border"
      >
        {children}
      </div>
    </div>
  );
}
