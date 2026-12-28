/**
 * The rows of a source view, as data: a file's head text and its patch become numbered lines with their diff state,
 * changed words, folds and the brackets of findings. Pure, no React, client-safe.
 *
 * Rows come from the full head text, not from the hunks, because a finding may point at a line the change did not
 * touch. Text is untrusted code: nothing here interprets it, and it must only ever render as text.
 */
import { diffArrays, diffWordsWithSpace } from 'diff';

import { SEVERITIES, type Severity } from '@/core/review/schema';
import type { DemoSourceFile } from '@/lib/demo-source';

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
  /** What changed inside the line, when it has a counterpart that is still recognisable. */
  words: readonly TextRange[] | null;
  /** The file ends here without a line end. */
  noNewline?: boolean;
  /** Lines before this row that are not known (a patch without the file's text). */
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

const withoutCarriageReturn = (line: string) => (line.endsWith('\r') ? line.slice(0, -1) : line);

/** The lines of a text, numbered like the reviewer's own view of it (`\n` ends a line, a `\r` before it is dropped). */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n').map(withoutCarriageReturn);
  if (lines.at(-1) === '' && text.endsWith('\n')) lines.pop();
  return lines;
}

/** A text nobody changed: a pasted snippet, say. */
export function plainRows(text: string): SourceRows {
  return { rows: splitLines(text).map((line, index) => contextRow(index + 1, line)), mode: 'whole' };
}

const contextRow = (line: number, text: string): SourceRow => ({ type: 'context', line, text, words: null });

/* ---- Files and their patches -------------------------------------------------------------------------------------- */

/** All lines of a file at the head revision with the removed ones in place. */
export function fileRows({ head, patch, status }: Pick<DemoSourceFile, 'head' | 'patch' | 'status'>): SourceRows {
  if (head === null) return patch === null ? NO_ROWS : { rows: patchOnlyRows(parseHunks(patch)), mode: 'diff' };
  if (status === 'added') return plainRows(head);
  const lines = splitLines(head);
  if (patch === null) {
    return { rows: lines.map((text, index) => contextRow(index + 1, text)), mode: 'diff' };
  }
  const hunks = parseHunks(patch);
  // A patch of another revision would put changes on the wrong lines, so then only its own lines are shown.
  return { rows: headRows(lines, hunks) ?? patchOnlyRows(hunks), mode: 'diff' };
}

/** What a rewritten text changed against its original, both known in full. */
export function rewriteRows(original: string, improved: string): SourceRows {
  const before = splitLines(original);
  const after = splitLines(improved);
  const changes = diffArrays(before, after, { maxEditLength: MAX_LINE_EDITS }) ?? [
    { value: before, removed: true, added: false },
    { value: after, removed: false, added: true },
  ];

  const rows: SourceRow[] = [];
  let baseLine = 1;
  let headLine = 1;
  for (const { value, added, removed } of changes) {
    for (const text of value) {
      if (removed) rows.push({ type: 'del', line: baseLine++, text, words: null });
      else if (added) rows.push({ type: 'add', line: headLine++, text, words: null });
      else {
        rows.push(contextRow(headLine++, text));
        baseLine += 1;
      }
    }
  }
  return { rows: withWords(rows), mode: 'diff' };
}

/** Lines that differ beyond this are shown as one replaced block instead of being compared for seconds. */
const MAX_LINE_EDITS = 4_000;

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
      hunk.lines.push({ type, text: withoutCarriageReturn(raw.slice(1)), noNewline: false });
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
  return withWords(rows);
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
  return withWords(rows);
}

/* ---- Changed words ------------------------------------------------------------------------------------------------ */

/** Lines longer than this, or blocks with more pairs to compare, only get their line tint. */
const MAX_WORD_DIFF_CHARS = 1_000;
const MAX_WORD_DIFF_PAIRS = 2_500;
/** Two lines are one edited line when they share at least this much of their words. */
const MIN_SIMILARITY = 0.5;

/** Marks the changed words in each block of removed lines followed by added ones. */
function withWords(rows: SourceRow[]): SourceRow[] {
  for (let index = 0; index < rows.length; ) {
    if (rows[index].type !== 'del') {
      index += 1;
      continue;
    }
    const firstRemoved = index;
    while (rows[index]?.type === 'del') index += 1;
    const firstAdded = index;
    while (rows[index]?.type === 'add') index += 1;
    for (const [removed, added] of pairLines(rows.slice(firstRemoved, firstAdded), rows.slice(firstAdded, index))) {
      const words = changedWords(rows[firstRemoved + removed].text, rows[firstAdded + added].text);
      if (words === null) continue;
      rows[firstRemoved + removed] = { ...rows[firstRemoved + removed], words: words.removed };
      rows[firstAdded + added] = { ...rows[firstAdded + added], words: words.added };
    }
  }
  return rows;
}

/** Which removed line became which added one, in order: the pairing that keeps the most text. */
function pairLines(removed: readonly SourceRow[], added: readonly SourceRow[]): [number, number][] {
  if (removed.length === 0 || added.length === 0 || removed.length * added.length > MAX_WORD_DIFF_PAIRS) return [];
  const removedWords = removed.map((row) => wordCounts(row.text));
  const addedWords = added.map((row) => wordCounts(row.text));
  const scores = removedWords.map((a) => addedWords.map((b) => similarity(a, b)));

  // best[i][j]: the most similarity that removed lines from i on and added lines from j on can share.
  const best = Array.from({ length: removed.length + 1 }, () => new Array<number>(added.length + 1).fill(0));
  const paired = (i: number, j: number) => (scores[i][j] >= MIN_SIMILARITY ? scores[i][j] + best[i + 1][j + 1] : -1);
  for (let i = removed.length - 1; i >= 0; i -= 1) {
    for (let j = added.length - 1; j >= 0; j -= 1) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], paired(i, j));
    }
  }

  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < removed.length && j < added.length; ) {
    if (paired(i, j) === best[i][j]) pairs.push([i++, j++]);
    else if (best[i + 1][j] === best[i][j]) i += 1;
    else j += 1;
  }
  return pairs;
}

interface WordCounts {
  counts: Map<string, number>;
  size: number;
}

function wordCounts(text: string): WordCounts {
  const counts = new Map<string, number>();
  let size = 0;
  if (text.length > MAX_WORD_DIFF_CHARS) return { counts, size };
  for (const word of text.match(/[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu) ?? []) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
    size += word.length;
  }
  return { counts, size };
}

function similarity(a: WordCounts, b: WordCounts): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const [word, count] of a.counts) shared += word.length * Math.min(count, b.counts.get(word) ?? 0);
  const score = (2 * shared) / (a.size + b.size);
  // `[id]` to `[id, user.id]`: nothing was lost, however much was added. A lone bracket is no evidence of that.
  const shorter = a.size <= b.size ? a : b;
  const isContained = shared === shorter.size && [...shorter.counts.keys()].some((word) => /[\p{L}\p{N}]/u.test(word));
  return isContained ? Math.max(score, MIN_SIMILARITY) : score;
}

/** The changed parts of an edited line on both sides; null when only its line end changed. */
function changedWords(before: string, after: string): { removed: TextRange[]; added: TextRange[] } | null {
  const removed: TextRange[] = [];
  const added: TextRange[] = [];
  let atBefore = 0;
  let atAfter = 0;
  for (const change of diffWordsWithSpace(before, after)) {
    const { length } = change.value;
    if (change.removed) removed.push({ start: atBefore, end: (atBefore += length) });
    else if (change.added) added.push({ start: atAfter, end: (atAfter += length) });
    else {
      atBefore += length;
      atAfter += length;
    }
  }
  if (removed.length === 0 && added.length === 0) return null;
  return { removed: joinRanges(before, removed), added: joinRanges(after, added) };
}

/** Ranges with only a space or a sign or two between them read as one change, so they become one. */
function joinRanges(text: string, ranges: readonly TextRange[]): TextRange[] {
  const joined: TextRange[] = [];
  for (const range of ranges) {
    const previous = joined.at(-1);
    if (previous !== undefined && /^[^\p{L}\p{N}_$]{0,2}$/u.test(text.slice(previous.end, range.start))) {
      previous.end = range.end;
    } else {
      joined.push({ ...range });
    }
  }
  // Moved spaces are only worth a highlight when nothing else changed.
  const visible = joined.filter(({ start, end }) => text.slice(start, end).trim() !== '');
  return visible.length > 0 ? visible : joined;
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

export interface LayoutInput {
  source: SourceRows;
  /** In the order their notes should have when they end on the same line; that is also what settles equal severities. */
  spans: readonly LineSpan[];
  /** Row indexes the reader has unfolded. They stay open when a new finding splits their fold. */
  unfolded: ReadonlySet<number>;
}

export interface Layout {
  /** Everything between a file's header and its end, in order. */
  items: LayoutItem[];
  /** Ids of the spans that name no line, or one that is not here: they are about the file as a whole. */
  unplaced: string[];
}

export function layoutRows({ source: { rows, mode }, spans, unfolded }: LayoutInput): Layout {
  const { ranges, unplaced } = placeSpans(rows, spans);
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

  const visible = mode === 'whole' ? null : visibleRows(rows, ranges);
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
  return { items, unplaced };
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
  const indexOf = new Map<number, number>();
  let lastLine = 0;
  rows.forEach((row, index) => {
    if (row.type === 'del' && !isRemoved) return;
    indexOf.set(row.line, index);
    lastLine = Math.max(lastLine, row.line);
  });

  for (const { id, severity, line, endLine } of spans) {
    const first = line === null ? undefined : indexOf.get(line);
    if (line === null || first === undefined) {
      unplaced.push(id);
      continue;
    }
    // A range that goes past the known lines stops at the last one of them.
    let end = endLine !== null && endLine > line ? Math.min(endLine, lastLine) : line;
    while (end > line && !indexOf.has(end)) end -= 1;
    ranges.push({ id, severity, first, last: indexOf.get(end) ?? first });
  }
  return { ranges, unplaced };
}

function severityRank(severity: Severity): number {
  const rank = SEVERITIES.indexOf(severity);
  return rank === -1 ? SEVERITIES.length : rank;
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
