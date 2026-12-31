'use client';

import { type ReactNode, type Ref, useId } from 'react';

import FooterNote from '@/components/shell/FooterNote';
import Splitter from '@/components/workspace/Splitter';
import { useSheetWidth } from '@/components/workspace/use-sheet-width';
import { cn } from '@/lib/utils';

export interface AccountFrameProps {
  /** The page's heading. */
  title: string;
  /** Takes the focus when the page turns into something else ("You are signed out"). */
  headingRef?: Ref<HTMLHeadingElement>;
  /** What stands below the heading. Each part brings its own sides: `px-5 max-md:px-4`. */
  sheet: ReactNode;
  /** Names the pane for screen readers. */
  label: string;
  /** The pane. `edges.ts` has where its content starts and ends. */
  children: ReactNode;
  /** The sheet holds a list, so its width can be changed. Off for pages that are a document. */
  resizable?: boolean;
}

/** The two planes of every account page: the sheet with heading and choices, the pane with what they lead to. */
export default function AccountFrame({
  title,
  headingRef,
  sheet,
  label,
  children,
  resizable = true,
}: AccountFrameProps) {
  const id = useId();
  const sheetId = `${id}-sheet`;
  const titleId = `${id}-title`;
  const { style } = useSheetWidth();

  return (
    <div
      className={cn(
        'lg:grid lg:items-start',
        resizable ? 'lg:grid-cols-[var(--sheet-w)_0_minmax(0,1fr)]' : 'lg:grid-cols-[var(--sheet-w)_minmax(0,1fr)]',
      )}
      style={resizable ? style : undefined}
    >
      <section
        id={sheetId}
        aria-labelledby={titleId}
        className="flex flex-col lg:sheet-scroll lg:stays-in-view lg:sticky lg:top-(--header-h) lg:h-[calc(100dvh-var(--header-h))] lg:shadow-[inset_-1px_0_0_var(--border)]"
      >
        <h1
          ref={headingRef}
          id={titleId}
          tabIndex={-1}
          className="px-5 pt-[22px] text-xl font-semibold tracking-[-0.01em] outline-none max-md:px-4"
        >
          {title}
        </h1>
        {sheet}
        <FooterNote className="mt-auto px-5 pt-4 pb-3.5 max-lg:hidden" />
      </section>

      {resizable && <Splitter controls={sheetId} label="Resize the side panel" />}

      <section
        aria-label={label}
        className="@container/pane min-w-0 bg-surface-code max-lg:border-t max-lg:border-border lg:min-h-[calc(100dvh-var(--header-h))]"
      >
        {children}
      </section>
      {/* In one column the page ends here. */}
      <FooterNote className="-mt-px border-t border-border px-5 pt-3 pb-3.5 max-md:px-4 lg:hidden" />
    </div>
  );
}
