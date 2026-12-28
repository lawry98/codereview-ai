import { ChevronDown, ChevronUp } from 'lucide-react';

import { PINNED, PROSE_IN_CODE } from '@/components/source/layout-classes';
import { pluralise } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * A stretch of unchanged lines. It stays above the lines it opened, so the keyboard keeps its place and the lines can be
 * folded again.
 */
export default function FoldRow({
  count,
  firstLine,
  lastLine,
  open,
  onToggle,
}: {
  count: number;
  firstLine: number;
  lastLine: number;
  open: boolean;
  onToggle: () => void;
}) {
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        'touch-target relative my-0.5 grid h-[26px] w-full grid-cols-[var(--gutter)_minmax(0,1fr)] items-center text-left text-xs text-muted-foreground select-none',
        'transition-colors duration-(--dur-1) ease-out outline-offset-[-2px] hover:bg-background hover:text-foreground active:bg-surface-selected',
        PROSE_IN_CODE,
        PINNED,
      )}
    >
      <Chevron aria-hidden className="mr-[calc(var(--gutter-sign)+5px)] size-3.5 justify-self-end" />
      <span className="pl-0.5">
        {pluralise(count, 'unchanged line')}
        <span className="sr-only">
          , {firstLine} to {lastLine}
        </span>
      </span>
    </button>
  );
}
