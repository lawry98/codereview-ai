import { memo, type ReactNode } from 'react';

import type { Severity } from '@/core/review/schema';
import SeverityMark from '@/components/review/SeverityMark';
import { hangingIndent } from '@/components/source/hanging-indent';
import { MAX_LINE_CHARS, renderLine, type LineTokens } from '@/components/source/highlight';
import { PINNED, PROSE_IN_CODE } from '@/components/source/layout-classes';
import { pluralise } from '@/lib/format';
import type { RowBracket, SourceRow } from '@/lib/source-rows';
import { cn } from '@/lib/utils';

export interface CodeRowProps extends Partial<RowBracket> {
  row: SourceRow;
  tokens: LineTokens | null;
  /** A click on the gutter selects `owner`. */
  selectable?: boolean;
  /** Off for a removed line beside lines that are still there: two rows would have the same number. Default true. */
  numbered?: boolean;
  /** What starts on this line, as a sentence for screen readers, who do not get the marks in the gutter. */
  label?: string;
  /** The row's place in the lines of a planted bug. */
  planted?: PlantedPlace | null;
}

export type PlantedPlace = 'only' | 'first' | 'inside' | 'last';

const LINE_TINTS = { context: '', add: 'bg-diff-add', del: 'bg-diff-del' } as const;
const GUTTER_TINTS = { context: 'bg-surface-code', add: 'bg-diff-add-gutter', del: 'bg-diff-del-gutter' } as const;
const SIGNS = {
  context: null,
  add: { sign: '+', className: 'text-diff-add-mark', word: 'added', words: { tag: 'ins', className: 'bg-diff-add-word' } },
  del: { sign: '−', className: 'text-diff-del-mark', word: 'removed', words: { tag: 'del', className: 'bg-diff-del-word' } },
} as const;

/** What the app says about a line, after its code. It is not part of a copy. */
const ROW_REMARK = 'ml-2 inline-block text-xs text-muted-foreground select-none [text-indent:0] ' + PROSE_IN_CODE;

/**
 * One line: gutter (bracket, number, sign) and code. Numbers and signs are not selectable, so a copy holds the code
 * alone; screen readers get them as words ("Line 6, added"), because the notes speak of lines. Every prop is a primitive or keeps its identity, so a row
 * renders again only when something about it changed.
 */
function CodeRow({
  row,
  tokens,
  selectable = false,
  numbered = true,
  label,
  planted = null,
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
      className={cn('relative grid scroll-mt-24 grid-cols-[var(--gutter)_minmax(0,1fr)]', LINE_TINTS[row.type])}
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
        {planted !== null && <PlantedLine place={planted} />}
        {mark !== null && (
          <SeverityMark
            severity={mark}
            className="absolute top-[calc((var(--lh-code)-12px)/2)] left-[calc((var(--gutter-mark)-12px)/2)]"
          />
        )}
        {/* A number with a digit too many reaches into the column of the marks. It never breaks into two lines. */}
        <span className="col-start-2 flex justify-end pr-1.5 text-[0.75rem] whitespace-nowrap text-line-number max-md:pr-1">
          {numbered && row.line}
        </span>
        {sign !== null && <span className={cn('text-center font-semibold', sign.className)}>{sign.sign}</span>}
      </div>
      <code
        style={hangingIndent(row.text)}
        className="relative block pr-(--pane-end) pl-[calc(var(--hang)+2px)] font-[inherit] [text-indent:calc(var(--hang)*-1)]"
      >
        <span className="sr-only select-none">{inWords(numbered ? row.line : null, sign?.word, label)}</span>
        {/* An empty line needs a character to have a height and to survive a copy. */}
        {row.text === '' ? '\n' : renderLine(row.text, tokens, row.words, sign?.words)}
        {cut > 0 && (
          <span className={ROW_REMARK}>Line cut, {pluralise(cut, 'more character')}</span>
        )}
        {row.noNewline && (
          <span className={ROW_REMARK}>No line end at the end of the file</span>
        )}
        {(planted === 'first' || planted === 'only') && (
          <span aria-hidden className={cn(ROW_REMARK, 'ml-3 font-medium text-foreground')}>
            Planted bug
          </span>
        )}
      </code>
    </div>
  );
}

export default memo(CodeRow);

/** "Line 6, added: ", "Removed: " or "Line 23, added. Start of finding f1. ": what the gutter shows. */
function inWords(line: number | null, change: string | undefined, label: string | undefined): string {
  const place = [line !== null && `Line ${line}`, change].filter(Boolean).join(', ');
  return `${place.charAt(0).toUpperCase()}${place.slice(1)}${label === undefined ? ':' : `. ${label}`} `;
}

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

/**
 * One row's part of a planted bug, the answer key of a demo: a dotted bracket in ink at the edge of the gutter, with a
 * foot at both ends. A finding on the same lines keeps its own bracket beside it, solid, in the colour of its severity.
 */
export function PlantedLine({ place }: { place: PlantedPlace }) {
  return (
    <span
      data-planted={place}
      className={cn(
        'absolute left-px w-[5px] border-l-2 border-dotted border-foreground',
        place === 'first' || place === 'only' ? 'top-0.5 border-t-2' : 'top-0',
        place === 'last' || place === 'only' ? 'bottom-0.5 border-b-2' : 'bottom-0',
      )}
    />
  );
}

/** A remark in the place of lines that are not here. It looks like a fold, without the arrow: there is nothing to open. */
export function RemarkRow({ bar = null, children }: { bar?: Severity | null; children: ReactNode }) {
  return (
    <div
      className={cn(
        'relative grid min-h-[30px] grid-cols-[var(--gutter)_minmax(0,1fr)] items-center text-xs text-muted-foreground select-none',
        PROSE_IN_CODE,
        PINNED,
      )}
    >
      {bar !== null && <BracketLine severity={bar} start={false} end={false} crossed={false} />}
      <p className="col-start-2 flex flex-wrap gap-x-3 pr-(--pane-end) pl-0.5">{children}</p>
    </div>
  );
}

/** Unchanged lines that a patch leaves out. `bar`: the bracket of a finding goes on past them. */
export function GapRow({ count, bar }: { count: number; bar: Severity | null }) {
  return <RemarkRow bar={bar}>{pluralise(count, 'unchanged line')} not shown</RemarkRow>;
}
