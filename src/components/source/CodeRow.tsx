import { memo, type CSSProperties } from 'react';

import type { Severity } from '@/core/review/schema';
import SeverityMark from '@/components/review/SeverityMark';
import { MAX_LINE_CHARS, renderLine, type LineTokens } from '@/components/source/highlight';
import { PROSE_IN_CODE } from '@/components/source/layout-classes';
import { formatNumber, pluralise } from '@/lib/format';
import type { RowBracket, SourceRow } from '@/lib/source-rows';
import { cn } from '@/lib/utils';

export interface CodeRowProps extends Partial<RowBracket> {
  row: SourceRow;
  tokens: LineTokens | null;
  /** A click on the gutter selects `owner`. */
  selectable?: boolean;
  /** Says what the mark means where no note follows it (a planted bug); a note says it itself. */
  markLabel?: string;
}

const LINE_TINTS = { context: '', add: 'bg-diff-add', del: 'bg-diff-del' } as const;
const GUTTER_TINTS = { context: 'bg-surface-code', add: 'bg-diff-add-gutter', del: 'bg-diff-del-gutter' } as const;
const SIGNS = {
  context: null,
  add: { sign: '+', className: 'text-diff-add-mark', label: 'Added: ', words: 'bg-diff-add-word' },
  del: { sign: '−', className: 'text-diff-del-mark', label: 'Removed: ', words: 'bg-diff-del-word' },
} as const;

/** What the app says about a line, after its code. It is not part of a copy. */
const ROW_REMARK = 'ml-2 inline-block text-xs text-muted-foreground select-none [text-indent:0] ' + PROSE_IN_CODE;

/**
 * One line: gutter (bracket, number, sign) and code. Numbers and signs are not selectable, so a copy holds the code
 * alone; screen readers get "Added" and "Removed" as words. Every prop is a primitive or keeps its identity, so a row
 * renders again only when something about it changed.
 */
function CodeRow({
  row,
  tokens,
  selectable = false,
  markLabel,
  bar = null,
  barStart = false,
  barEnd = false,
  mark = null,
  owner = null,
  starts = '',
}: CodeRowProps) {
  const sign = SIGNS[row.type];
  const cut = row.text.length - MAX_LINE_CHARS;
  return (
    <div
      data-line={row.line}
      data-row={row.type}
      data-finding-start={starts || undefined}
      className={cn('grid scroll-mt-24 grid-cols-[var(--gutter)_minmax(0,1fr)]', LINE_TINTS[row.type])}
    >
      <div
        aria-hidden
        data-select={selectable && owner !== null ? owner : undefined}
        className={cn(
          'relative grid grid-cols-[var(--gutter-mark)_var(--gutter-num)_var(--gutter-sign)] select-none',
          'in-data-[wrap=off]:sticky in-data-[wrap=off]:left-0 in-data-[wrap=off]:z-1',
          GUTTER_TINTS[row.type],
          selectable && owner !== null && 'cursor-pointer',
        )}
      >
        {bar !== null && <BracketLine severity={bar} start={barStart} end={barEnd} crossed={mark !== null} />}
        {mark !== null && (
          <SeverityMark
            severity={mark}
            className="absolute top-[calc((var(--lh-code)-12px)/2)] left-[calc((var(--gutter-mark)-12px)/2)]"
          />
        )}
        <span className="col-start-2 pr-1.5 text-right text-[12px] text-line-number">{row.line}</span>
        {sign !== null && <span className={cn('text-center font-semibold', sign.className)}>{sign.sign}</span>}
      </div>
      <code
        style={hangingIndent(row.text)}
        className="relative block pr-5 pl-[calc(var(--hang)+2px)] font-[inherit] [text-indent:calc(var(--hang)*-1)]"
      >
        {(sign !== null || markLabel !== undefined) && (
          <span className="sr-only select-none">
            {markLabel}
            {sign?.label}
          </span>
        )}
        {/* An empty line needs a character to have a height and to survive a copy. */}
        {row.text === '' ? '\n' : renderLine(row.text, tokens, row.words, sign?.words)}
        {cut > 0 && (
          <span className={ROW_REMARK}>Line cut, {pluralise(cut, 'more character')}</span>
        )}
        {row.noNewline && (
          <span className={ROW_REMARK}>No line end at the end of the file</span>
        )}
      </code>
    </div>
  );
}

export default memo(CodeRow);

const BAR_COLOURS: Record<Severity, string> = {
  critical: 'bg-critical-mark',
  warning: 'bg-warning-mark',
  info: 'bg-info-mark',
};

/**
 * One row's part of a bracket: a 2px line, with a foot on the last row. It starts below the mark of its own finding (the
 * info mark is an open ring), and leaves room for the mark of another one that starts inside it.
 */
export function BracketLine({
  severity,
  start,
  end,
  crossed,
}: {
  severity: Severity;
  start: boolean;
  end: boolean;
  crossed: boolean;
}) {
  const line = cn('absolute left-[calc(var(--gutter-mark)/2-1px)] w-0.5 forced-colors:bg-[CanvasText]', BAR_COLOURS[severity] ?? BAR_COLOURS.info);
  return (
    <>
      {crossed && !start && <span className={cn(line, 'top-0 h-[3px]')} />}
      <span className={cn(line, crossed ? 'top-[15px]' : 'top-0', end ? 'bottom-0.5' : 'bottom-0')} />
      {end && <span className={cn(line, 'bottom-0.5 h-0.5 w-[7px]')} />}
    </>
  );
}

const TAB = 4;
/** Deep code would leave no room for its own continuation on a phone. */
const MAX_HANG = 12;

/**
 * Where a wrapped line goes on: two characters past the line's own indentation, so it never reads as less nested than
 * it is. Lines with tabs hang by a multiple of the tab size, because tab stops count from there.
 */
function hangingIndent(text: string): CSSProperties | undefined {
  let columns = 0;
  for (const character of text) {
    if (character === ' ') columns += 1;
    else if (character === '\t') columns += TAB - (columns % TAB);
    else break;
  }
  const hang = text.includes('\t') ? (Math.floor(columns / TAB) + 1) * TAB : columns + 2;
  return hang === 2 ? undefined : ({ '--hang': `${Math.min(hang, MAX_HANG)}ch` } as CSSProperties);
}

/** Lines that are missing from a patch without its file: nothing to open, so it only says so. */
export function GapRow({ count }: { count: number }) {
  return (
    <p className={cn('py-1 pl-[calc(var(--gutter)+2px)] text-xs text-muted-foreground', PROSE_IN_CODE)}>
      {count === 1 ? '1 line' : `${formatNumber(count)} lines`} not shown
    </p>
  );
}
