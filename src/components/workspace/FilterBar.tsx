'use client';

import { ChevronDown } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { pluralise } from '@/lib/format';
import { NO_FILE, type FilterOption, type FilterOptions, type FindingFilters } from '@/lib/review-model';
import { cn } from '@/lib/utils';

export type FilterName = keyof FindingFilters;

/** Whether any control narrows the list. */
export function hasFilters(filters: FindingFilters): boolean {
  return Object.values(filters).some((values: ReadonlySet<string>) => values.size > 0);
}

/**
 * Category, file, status and, for the owner of the review, progress (open, resolved, dismissed): each a menu of tick boxes with counts, and how many
 * findings the list shows. Severity is a filter too: the figures above are its switches.
 */
export default function FilterBar({
  options,
  filters,
  shown,
  arriving,
  onToggle,
  onClear,
}: {
  options: FilterOptions;
  filters: FindingFilters;
  /** Rows in the list. */
  shown: number;
  /** More may come: the reviewers are still at work. */
  arriving: boolean;
  onToggle: (filter: FilterName, value: string) => void;
  onClear: () => void;
}) {
  const filtered = hasFilters(filters);

  return (
    <div
      data-filter-bar
      className={cn(
        'flex shrink-0 flex-wrap items-center gap-x-0.5 pt-0 pr-4 pb-1.5 pl-2 text-sm text-muted-foreground md:pt-1.5 md:pr-5 md:pl-3',
        // Beside the source the list scrolls in the sheet, and this stays with it, under the bar at the sheet's top.
        'lg:sticky lg:top-(--tools-h,var(--panebar-h)) lg:z-1 lg:mr-px lg:bg-background lg:pr-[19px] short:static',
      )}
    >
      <FilterMenu name="category" label="Category" options={options.category} selected={filters.category} onToggle={onToggle} />
      <FilterMenu name="file" label="File" options={options.file} selected={filters.file} onToggle={onToggle} code />
      <FilterMenu name="status" label="Status" options={options.status} selected={filters.status} onToggle={onToggle} />
      <FilterMenu name="handled" label="Progress" options={options.handled} selected={filters.handled} onToggle={onToggle} />
      <p
        className={cn(
          'ml-auto flex items-center gap-2.5 whitespace-nowrap',
          // Four menus take the line of a phone. The figures above say how many findings there are.
          options.handled.length > 0 && !filtered && 'max-md:hidden @max-[379px]/sheet:hidden',
        )}
      >
        <span data-testid="shown-count">
          {filtered ? `${shown} shown` : arriving ? `${shown} so far` : pluralise(shown, 'finding')}
        </span>
        {filtered && (
          <Button type="button" variant="link" size="sm" aria-label="Clear filters" onClick={onClear}>
            Clear
          </Button>
        )}
      </p>
    </div>
  );
}

function FilterMenu({
  name,
  label,
  options,
  selected,
  onToggle,
  code = false,
}: {
  name: FilterName;
  label: string;
  /** None: this run has nothing to choose here, so there is no menu. */
  options: readonly FilterOption[];
  selected: ReadonlySet<string>;
  onToggle: (filter: FilterName, value: string) => void;
  /** The labels are paths. */
  code?: boolean;
}) {
  if (options.length === 0) return null;
  return (
    // Not modal: the list behind it changes with every tick, and the page stays scrollable.
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="quiet"
          size="sm"
          className={cn(
            'gap-0.5 border-0 pr-1 font-normal hover:text-foreground data-[state=open]:bg-surface-hover data-[state=open]:text-foreground',
            selected.size > 0 ? 'font-medium text-foreground' : 'text-muted-foreground',
          )}
        >
          {label}
          {selected.size > 0 && (
            <>
              {' '}
              <span className="ml-1 rounded-sm bg-surface-selected px-1 text-xs">
                {selected.size} <span className="sr-only">selected</span>
              </span>
            </>
          )}
          <ChevronDown aria-hidden className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {options.map(({ value, label: text, count }) => (
          <DropdownMenuCheckboxItem
            key={value}
            checked={selected.has(value)}
            onCheckedChange={() => onToggle(name, value)}
            meta={count}
          >
            {code && value !== NO_FILE ? <code className="font-mono text-code">{text}</code> : text}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
