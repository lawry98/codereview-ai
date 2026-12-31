/**
 * The rows of a source view, as data: a file's head text and its patch become numbered lines with their diff state,
 * folds and the brackets of findings. Pure, no React, client-safe. What changed inside a line comes from
 * `lib/changed-words.ts`, which the browser loads after the text.
 *
 * Rows come from the full head text, not from the hunks, because a finding may point at a line the change did not
 * touch. Text is untrusted code: nothing here interprets it, and it must only ever render as text.
 */
import type { Severity } from '@/core/review/schema';
import type { DemoSourceFile } from '@/lib/demo-source';
import { splitLines } from '@/lib/split-lines';

export { splitLines };

/** Character offsets in a line: `start` included, `end` not. */
export interface TextRange {
  start: number;
  end: number;
}

export interface SourceRow {
  type: 'context' | 'add' | 'del';
  /** Line number at the head revision; at the base revision for a removed line. */
  line: number;
  /** Without its line end, CRLF included. */
  text: string;
  /** What changed inside the line, once `withWords` has looked, and when its counterpart is still recognisable. */
  words: readonly TextRange[] | null;
  /** The file ends here without a line end. */
  noNewline?: boolean;
  /** Unchanged lines before this row that are not known (a patch without the file's text). */
  gapBefore?: number;
}

export interface SourceRows {
  rows: readonly SourceRow[];
  /**
   * `whole`: every line is shown in the plain colour and nothing folds, for new files and snippets, where a tint on
   * every line would say nothing. `diff`: changes are marked and long unchanged stretches fold.
   */
  mode: 'whole' | 'diff';
}

const NO_ROWS: SourceRows = { rows: [], mode: 'whole' };

/** Lines around a change or a finding that stay visible. */
export const CONTEXT_LINES = 3;
/** Shorter stretches stay open: a fold row in their place would save nothing. */
export const MIN_FOLD = 4;

/* ---- Text to lines ------------------------------------------------------------------------------------------------ */

/** A text nobody changed: a pasted snippet, say. */
export function plainRows(text: string): SourceRows {
  return { rows: splitLines(text).map((line, index) => contextRow(index + 1, line)), mode: 'whole' };
}

export const contextRow = (line: number, text: string): SourceRow => ({ type: 'context', line, text, words: null });

/* ---- Files and their patches -------------------------------------------------------------------------------------- */

/** All lines of a file at the head revision with the removed ones in place, or the lines of its patch when that is all. */
export function fileRows({ head, patch, status }: Pick<DemoSourceFile, 'head' | 'patch' | 'status'>): SourceRows {
  if (head === null) {
    if (patch === null) return NO_ROWS;
    const rows = patchOnlyRows(parseHunks(patch));
    // A new file reads the same whether its text came by itself or as a patch of added lines.
    return status === 'added' && rows.every((row) => row.type === 'add')
      ? { rows: rows.map((row) => ({ ...row, type: 'context' })), mode: 'whole' }
      : { rows, mode: 'diff' };
  }
  if (status === 'added') return plainRows(head);
  const lines = splitLines(head);
  if (patch === null) {
    return { rows: lines.map((text, index) => contextRow(index + 1, text)), mode: 'diff' };
  }
  const hunks = parseHunks(patch);
  // A patch of another revision would put changes on the wrong lines, so then only its own lines are shown.
  return { rows: headRows(lines, hunks) ?? patchOnlyRows(hunks), mode: 'diff' };
}

interface HunkLine {
  type: SourceRow['type'];
  text: string;
  noNewline: boolean;
}
interface Hunk {
  baseStart: number;
  headStart: number;
  lines: HunkLine[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const LINE_TYPES: Readonly<Record<string, SourceRow['type'] | undefined>> = { '+': 'add', '-': 'del', ' ': 'context' };

/** The hunks of one file's unified diff. The counts in each header decide what belongs to it, not what a line looks like. */
function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  let baseLeft = 0;
  let headLeft = 0;
  for (const raw of patch.split('\n')) {
    const hunk = hunks.at(-1);
    if (hunk !== undefined && raw.startsWith('\\')) {
      const last = hunk.lines.at(-1);
      if (last !== undefined) last.noNewline = true;
      continue;
    }
    if (hunk !== undefined && (baseLeft > 0 || headLeft > 0)) {
      // Some tools strip the space of an empty context line.
      const type = raw === '' || raw === '\r' ? 'context' : LINE_TYPES[raw[0]];
      if (type === undefined) continue;
      if (type !== 'add') baseLeft -= 1;
      if (type !== 'del') headLeft -= 1;
      hunk.lines.push({ type, text: raw.slice(1).replace(/\r$/, ''), noNewline: false });
      continue;
    }
    const header = HUNK_HEADER.exec(raw);
    if (header === null) continue;
    baseLeft = Number(header[2] ?? 1);
    headLeft = Number(header[4] ?? 1);
    // An empty side is written as the line before it: `-12,0` means "after line 12".
    hunks.push({
      baseStart: Number(header[1]) + (baseLeft === 0 ? 1 : 0),
      headStart: Number(header[3]) + (headLeft === 0 ? 1 : 0),
      lines: [],
    });
  }
  return hunks;
}

/** The head text with the hunks laid into it; null when they do not fit. */
function headRows(lines: readonly string[], hunks: readonly Hunk[]): SourceRow[] | null {
  const rows: SourceRow[] = [];
  let next = 1;
  for (const hunk of hunks) {
    if (hunk.headStart < next || hunk.headStart > lines.length + 1) return null;
    for (; next < hunk.headStart; next += 1) rows.push(contextRow(next, lines[next - 1]));
    let baseLine = hunk.baseStart;
    for (const { type, text, noNewline } of hunk.lines) {
      const line = type === 'del' ? baseLine : next;
      if (type !== 'del') {
        if (lines[next - 1] !== text) return null;
        next += 1;
      }
      if (type !== 'add') baseLine += 1;
      rows.push({ type, line, text, words: null, ...(noNewline ? { noNewline } : {}) });
    }
  }
  for (; next <= lines.length; next += 1) rows.push(contextRow(next, lines[next - 1]));
  return rows;
}

/** Only the lines of the patch, for a removed file or a patch that does not fit the text. */
function patchOnlyRows(hunks: readonly Hunk[]): SourceRow[] {
  const rows: SourceRow[] = [];
  let known = 1;
  for (const hunk of hunks) {
    let { baseStart: baseLine, headStart: headLine } = hunk;
    const missing = Math.max(0, headLine - known);
    hunk.lines.forEach(({ type, text, noNewline }, index) => {
      rows.push({
        type,
        line: type === 'del' ? baseLine : headLine,
        text,
        words: null,
        ...(noNewline ? { noNewline } : {}),
        ...(index === 0 && missing > 0 ? { gapBefore: missing } : {}),
      });
      if (type !== 'add') baseLine += 1;
      if (type !== 'del') headLine += 1;
    });
    known = headLine;
  }
  return rows;
}

/* ---- Findings on lines -------------------------------------------------------------------------------------------- */

/** The lines a finding names, 1-based and inclusive, at the head revision. They come from a model: any number can be here. */
export interface LineSpan {
  id: string;
  severity: Severity;
  line: number | null;
  endLine: number | null;
}

/** What the gutter of one row draws. All fields are primitives, so memoised rows can compare them. */
export interface RowBracket {
  /** The line of the worst finding whose range covers this row. A finding on a single line has a mark and no line. */
  bar: Severity | null;
  barStart: boolean;
  barEnd: boolean;
  /** The mark of the worst finding that starts on this row. */
  mark: Severity | null;
  /** The finding a click on the gutter selects. */
  owner: string | null;
  /** Ids of all findings that start on this row, separated by spaces; empty when none does. */
  starts: string;
}

export type LayoutItem =
  | { kind: 'row'; index: number; bracket: RowBracket | null }
  /** `count` unchanged rows from row `first` on, shown or hidden. */
  | { kind: 'fold'; first: number; count: number; open: boolean }
  /** The notes of the findings whose last line is row `after`. `bar` is the bracket that goes on below them. */
  | { kind: 'notes'; after: number; ids: string[]; bar: Severity | null };

/** What a row shows of the planted bugs it belongs to: they are the answer key, so they never mix with the brackets. */
export interface PlantedRow {
  /** A bug starts, or ends, on this row. */
  first: boolean;
  last: boolean;
  /** One goes on below this row, past a note that stands there. */
  goesOn: boolean;
  /** Ids of the bugs that start on this row. */
  starts: readonly string[];
}

export interface LayoutInput {
  source: SourceRows;
  /** In the order their notes should have when they end on the same line; that is also what settles equal severities. */
  spans: readonly LineSpan[];
  /** Planted bugs that were revealed: their lines are shown, and they get no note. */
  planted?: readonly LineSpan[];
  /** Row indexes the reader has unfolded. They stay open when a new finding splits their fold. */
  unfolded: ReadonlySet<number>;
}

export interface Layout {
  /** Everything between a file's header and its end, in order. */
  items: LayoutItem[];
  /** Ids of the spans that name no line, or only lines that are not here: they stand above the first line. */
  unplaced: string[];
  /** Rows of planted bugs, by row index. */
  planted: ReadonlyMap<number, PlantedRow>;
}

export function layoutRows({ source: { rows, mode }, spans, planted = [], unfolded }: LayoutInput): Layout {
  const { ranges, unplaced } = placeSpans(rows, spans);
  const plantedRanges = placeSpans(rows, planted).ranges;
  const brackets = rowBrackets(ranges);
  const notes = new Map<number, string[]>();
  for (const { id, last } of ranges) notes.set(last, [...(notes.get(last) ?? []), id]);

  const items: LayoutItem[] = [];
  const pushRows = (from: number, to: number) => {
    for (let index = from; index < to; index += 1) {
      const bracket = brackets.get(index) ?? null;
      items.push({ kind: 'row', index, bracket });
      const ids = notes.get(index);
      if (ids === undefined) continue;
      const goesOn = bracket !== null && !bracket.barEnd;
      items.push({ kind: 'notes', after: index, ids, bar: goesOn ? bracket.bar : null });
    }
  };

  const visible = mode === 'whole' ? null : visibleRows(rows, [...ranges, ...plantedRanges]);
  for (let index = 0; index < rows.length; ) {
    let end = index + 1;
    const shown = visible === null || visible[index];
    while (end < rows.length && (visible === null || visible[end]) === shown) end += 1;
    if (!shown && end - index >= MIN_FOLD) {
      const open = unfolded.has(index);
      items.push({ kind: 'fold', first: index, count: end - index, open });
      if (open) pushRows(index, end);
    } else {
      pushRows(index, end);
    }
    index = end;
  }
  return { items, unplaced, planted: plantedRows(plantedRanges) };
}

function plantedRows(ranges: readonly RowRange[]): Map<number, PlantedRow> {
  const rows = new Map<number, PlantedRow>();
  for (const { id, first, last } of ranges) {
    for (let index = first; index <= last; index += 1) {
      const row = rows.get(index);
      rows.set(index, {
        first: index === first || (row?.first ?? false),
        last: index === last || (row?.last ?? false),
        goesOn: index < last || (row?.goesOn ?? false),
        starts: index === first ? [...(row?.starts ?? []), id] : (row?.starts ?? []),
      });
    }
  }
  return rows;
}

interface RowRange {
  id: string;
  severity: Severity;
  /** Indexes of the first and last row. Removed lines between them belong to the range. */
  first: number;
  last: number;
}

function placeSpans(
  rows: readonly SourceRow[],
  spans: readonly LineSpan[],
): { ranges: RowRange[]; unplaced: string[] } {
  const ranges: RowRange[] = [];
  const unplaced: string[] = [];
  if (spans.length === 0) return { ranges, unplaced };

  // Findings speak of the head revision. A removed file has none, so there its old lines count.
  const isRemoved = rows.every((row) => row.type === 'del');
  for (const { id, severity, line, endLine } of spans) {
    // The rows that are here count: a range can begin above a hunk, end below the last line, or have a gap in it.
    const end = line !== null && endLine !== null && endLine > line ? endLine : line;
    const isInside = (row: SourceRow) =>
      line !== null && end !== null && row.line >= line && row.line <= end && (row.type !== 'del' || isRemoved);
    const first = rows.findIndex(isInside);
    if (first === -1) unplaced.push(id);
    else ranges.push({ id, severity, first, last: rows.findLastIndex(isInside) });
  }
  return { ranges, unplaced };
}

/** Worst first, as core orders them. Not core's own list: that one comes with the schema library. */
const SEVERITY_RANKS: Readonly<Record<Severity, number>> = { critical: 0, warning: 1, info: 2 };

function severityRank(severity: Severity): number {
  return SEVERITY_RANKS[severity] ?? Object.keys(SEVERITY_RANKS).length;
}

function rowBrackets(ranges: readonly RowRange[]): Map<number, RowBracket> {
  const brackets = new Map<number, RowBracket>();
  // The worst comes first (the sort keeps the given order among equals), so whatever a row has already is worse.
  for (const { id, severity, first, last } of [...ranges].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity),
  )) {
    for (let index = first; index <= last; index += 1) {
      const bracket = brackets.get(index) ?? {
        bar: null,
        barStart: false,
        barEnd: false,
        mark: null,
        owner: null,
        starts: '',
      };
      if (bracket.bar === null && last > first) {
        bracket.bar = severity;
        bracket.barStart = index === first;
        bracket.barEnd = index === last;
        bracket.owner ??= id;
      }
      if (index === first) {
        if (bracket.mark === null) {
          bracket.mark = severity;
          bracket.owner = id;
        }
        bracket.starts = bracket.starts === '' ? id : `${bracket.starts} ${id}`;
      }
      brackets.set(index, bracket);
    }
  }
  return brackets;
}

function visibleRows(rows: readonly SourceRow[], ranges: readonly RowRange[]): boolean[] {
  const visible = new Array<boolean>(rows.length).fill(false);
  const show = (first: number, last: number) => {
    const end = Math.min(rows.length - 1, last + CONTEXT_LINES);
    for (let index = Math.max(0, first - CONTEXT_LINES); index <= end; index += 1) visible[index] = true;
  };
  rows.forEach((row, index) => {
    if (row.type !== 'context') show(index, index);
  });
  for (const { first, last } of ranges) show(first, last);
  return visible;
}
