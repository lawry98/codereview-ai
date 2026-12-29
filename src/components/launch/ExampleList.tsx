'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';

import { DEMO_EXAMPLES_MESSAGES } from '@/components/launch/load-demo-examples';
import { exampleLanguages, type UseDemoExamples } from '@/components/launch/use-demo-examples';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { DemoExampleSummary } from '@/core/demo/schema';
import { exampleName } from '@/lib/demo-examples';
import { pluralise } from '@/lib/format';
import { cn } from '@/lib/utils';

export interface ExampleListProps extends UseDemoExamples {
  selectedSlug: string | null;
  /** Shows an example; nothing starts. */
  onSelect: (slug: string) => void;
  /**
   * Phones have no source pane: the selected example opens in its row, with what this returns. The row is a disclosure
   * then, and a toggle button otherwise.
   */
  renderDetails?: (example: DemoExampleSummary) => ReactNode;
}

const SKELETON_ROWS = 6;

const rowClasses =
  'grid w-full grid-cols-[minmax(0,1fr)_84px_44px] items-baseline gap-x-2 px-5 py-[9px] text-left text-base max-md:grid-cols-[minmax(0,1fr)_auto] max-md:px-4 max-md:py-3';

/** The example pull requests as one row each: title, language and how many bugs are planted. */
export default function ExampleList({
  examples,
  loading,
  error,
  retry,
  selectedSlug,
  onSelect,
  renderDetails,
}: ExampleListProps) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);

  // "Try again" goes once the list is there: its first row takes the focus, if the button had it.
  const retried = useRef(false);
  useEffect(() => {
    if (!retried.current || loading || error !== null) return;
    retried.current = false;
    if (document.activeElement === document.body) list.current?.querySelector('button')?.focus();
  }, [loading, error]);

  if (error !== null) {
    return (
      <div className="border-t border-border px-5 py-3 text-sm max-md:px-4 lg:mr-px">
        {/* An alert of its own each time, so a second failure is heard as well. */}
        {loading ? (
          <p role="status">Loading the examples</p>
        ) : (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {/* It stays while the list loads again, so it keeps the focus if that fails too. */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={loading}
          onClick={() => {
            retried.current = true;
            retry();
          }}
          className="mt-2"
        >
          {loading ? 'Loading' : 'Try again'}
        </Button>
      </div>
    );
  }

  if (loading) {
    return (
      <div role="status" aria-busy="true" className="border-t border-border lg:mr-px">
        <span className="sr-only">Loading examples</span>
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <div key={index} aria-hidden className={cn(rowClasses, 'border-b border-border')}>
            <Skeleton className={cn('my-1 h-[13px]', index % 2 === 0 ? 'w-44' : 'w-36')} />
            <Skeleton className="my-1 h-[13px] w-16" />
            <Skeleton className="my-1 ml-auto h-[13px] w-9 max-md:hidden" />
          </div>
        ))}
      </div>
    );
  }

  if (examples.length === 0) {
    return (
      <p className="border-t border-border px-5 py-3 text-sm text-muted-foreground max-md:px-4 lg:mr-px">
        {DEMO_EXAMPLES_MESSAGES.empty}
      </p>
    );
  }

  return (
    <ul ref={list} role="list" aria-label="Demo examples" className="border-t border-border">
      {examples.map((example) => {
        const selected = example.slug === selectedSlug;
        const detailsId = `${id}-${example.slug}`;
        return (
          <li
            key={example.slug}
            // The selected row has the colour of the source pane and covers the line between the two.
            className={cn(
              'border-b border-border',
              // On a phone the open row holds its details, which says it.
              selected ? 'bg-surface-code md:shadow-[inset_3px_0_0_var(--foreground)]' : 'lg:mr-px',
            )}
          >
            <button
              type="button"
              onClick={() => onSelect(example.slug)}
              {...(renderDetails
                ? { 'aria-expanded': selected, 'aria-controls': detailsId }
                : { 'aria-pressed': selected })}
              className={cn(
                rowClasses,
                'outline-offset-[-2px] transition-colors duration-(--dur-1) ease-out',
                selected ? '' : 'lg:pr-[19px] hover:bg-surface-hover active:bg-surface-selected',
              )}
            >
              {/* The spaces keep the columns apart in the accessible name. */}
              <span className="truncate" title={exampleName(example)}>
                {exampleName(example)}
              </span>{' '}
              <span className="text-sm text-muted-foreground">{exampleLanguages(example)}</span>{' '}
              <span className="text-right text-sm text-muted-foreground max-md:sr-only">
                {pluralise(example.bugCount, 'bug')}
              </span>
            </button>
            {renderDetails && (
              <div id={detailsId} hidden={!selected}>
                {selected && renderDetails(example)}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
