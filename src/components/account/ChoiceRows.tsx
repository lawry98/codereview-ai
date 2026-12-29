'use client';

import { type ReactNode, useId } from 'react';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { DESKTOP_QUERY, useMediaQuery } from '@/hooks/use-media-query';
import { cn } from '@/lib/utils';

export interface Choice {
  /** Not empty, and different for each choice. */
  value: string;
  name: string;
  /** One short fact at the end of the row: "11 reviews". The list for one column has no room for it. */
  fact?: ReactNode;
}

export interface ChoiceRowsProps {
  /** Names the rows for screen readers: "Repositories". The heading above them belongs to the page. */
  listLabel: string;
  /** The visible label in one column: "Repository". */
  label: string;
  choices: readonly Choice[];
  /** Null while nothing is chosen. */
  value: string | null;
  onChange: (value: string) => void;
}

const rowClasses = 'grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 px-5 py-[9px] text-left text-base';

/**
 * One of several, and the pane shows it: rows in the sheet beside the pane, a menu in one column, where rows would push
 * the content off the screen. In one column it brings its own sides, but no space above or below.
 */
export default function ChoiceRows({ listLabel, label, choices, value, onChange }: ChoiceRowsProps) {
  const twoColumns = useMediaQuery(DESKTOP_QUERY, true);
  const id = useId();

  if (!twoColumns) {
    return (
      <div className="px-5 max-md:px-4">
        <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
          {label}
        </label>
        {/* An empty text, not undefined, is what shows the placeholder again. */}
        <Select value={value ?? ''} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full max-w-80 max-md:h-11 max-md:max-w-none">
            <SelectValue placeholder="Choose one" />
          </SelectTrigger>
          <SelectContent className="max-w-[calc(100vw-1rem)]">
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  }

  return (
    <ul role="list" aria-label={listLabel} className="border-t border-border">
      {choices.map((choice) => {
        const selected = choice.value === value;
        return (
          <li
            key={choice.value}
            // The selected row has the colour of the pane and covers the line between the two.
            className={cn(
              'border-b border-border',
              selected ? 'bg-surface-code shadow-[inset_3px_0_0_var(--foreground)]' : 'lg:mr-px',
            )}
          >
            <button
              type="button"
              aria-pressed={selected}
              onClick={() => onChange(choice.value)}
              className={cn(
                rowClasses,
                'outline-offset-[-2px] transition-colors duration-(--dur-1) ease-out',
                !selected && 'hover:bg-surface-hover active:bg-surface-selected lg:pr-[19px]',
              )}
            >
              {/* The space keeps the two apart in the accessible name. */}
              <span className="truncate" title={choice.name}>
                {choice.name}
              </span>{' '}
              {choice.fact !== undefined && <span className="text-sm text-muted-foreground">{choice.fact}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The place of the rows, or of the menu, while they load. Put it in `Loading`. */
export function ChoiceRowsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <>
      <div className="border-t border-border max-lg:hidden lg:mr-px">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className={cn(rowClasses, 'border-b border-border')}>
            <Skeleton className={cn('my-1 h-[13px]', index % 2 === 0 ? 'w-44' : 'w-36')} />
            <Skeleton className="my-1 h-[13px] w-16" />
          </div>
        ))}
      </div>
      <div className="px-5 max-md:px-4 lg:hidden">
        <Skeleton className="mb-1.5 h-[18px] w-20" />
        <Skeleton className="h-(--control-h) max-w-80 max-md:h-11 max-md:max-w-none" />
      </div>
    </>
  );
}
