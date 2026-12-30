import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * Sticks below the header and the bar above the pane. A page whose bar has another height says so in `--source-bar-h`.
 * In a short window (a page at 400%) it scrolls away: three bars would leave no room for the code.
 */
export const STICKY_TOP =
  'sticky top-[calc(var(--header-h)+var(--source-bar-h,var(--panebar-h)))] short:relative short:top-auto';

/**
 * The bar of one file. It stays in view while its lines scroll by, and the whole bar opens and closes the file. Without
 * `onToggle` there is nothing to open.
 */
export default function FileHeader({
  path,
  open = false,
  onToggle,
  meta,
  link,
  note,
}: {
  path: string;
  open?: boolean;
  onToggle?: () => void;
  /** What changed: "New file, 40 lines". */
  meta?: ReactNode;
  link?: ReactNode;
  /** Right-aligned: "2 findings". */
  note?: ReactNode;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div
      className={cn(
        'stays-in-view z-5 flex h-9 items-center gap-3.5 border-b border-border bg-surface-code pr-(--pane-end) font-sans text-sm text-muted-foreground max-md:h-11 pointer-coarse:h-11',
        '@max-[600px]/pane:gap-2.5',
        STICKY_TOP,
      )}
    >
      <h3 className="flex h-full min-w-0 text-code">
        {onToggle === undefined ? (
          <span className="flex min-w-0 items-center pl-(--gutter-mark)">
            <FilePath path={path} />
          </span>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className="flex min-w-0 items-center outline-offset-[-2px] after:absolute after:inset-0"
          >
            <span className="flex w-(--gutter-mark) shrink-0 justify-center">
              <Chevron aria-hidden className="size-4 max-md:size-3.5" />
            </span>
            <FilePath path={path} />
          </button>
        )}
      </h3>
      {meta !== undefined && <span className="shrink-0 whitespace-nowrap @max-[30rem]/pane:sr-only">{meta}</span>}
      {link}
      {note !== undefined && <span className="ml-auto shrink-0 whitespace-nowrap">{note}</span>}
    </div>
  );
}

/** Characters that print nothing, or turn the text after them around: `gpj.exe` could pass for `exe.jpg`. */
const HIDDEN_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A path as text that hides nothing. For the screen only: links and lookups need the path itself. */
export const visiblePath = (path: string) => path.replace(HIDDEN_CHARACTERS, '\ufffd');

/** A path that gives way from the left, so the file name goes last. The full path is in the title and in the name. */
function FilePath({ path: rawPath }: { path: string }) {
  const path = visiblePath(rawPath);
  const nameStart = path.lastIndexOf('/') + 1;
  const directory = path.slice(0, nameStart);
  return (
    <span title={path} className="relative flex min-w-0 font-mono font-medium text-foreground">
      <span className="sr-only">{path}</span>
      {directory !== '' && (
        // Right to left only decides which end is cut; `bdi` keeps the text itself in order.
        <span aria-hidden dir="rtl" className="shrink-[9999] truncate">
          <bdi dir="ltr">{directory}</bdi>
        </span>
      )}
      <span aria-hidden className="truncate">
        {path.slice(nameStart)}
      </span>
    </span>
  );
}
