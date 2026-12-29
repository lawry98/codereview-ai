/**
 * What changed inside edited lines, and between two whole texts. Pure, no React.
 *
 * It holds the `diff` package, which the first view of a review does without: import it on demand (`useChangedWords`,
 * `LazyImprovedCode`). Text is untrusted code: nothing here interprets it.
 */
import { diffArrays, diffWordsWithSpace } from 'diff';

import { contextRow, splitLines, type SourceRow, type SourceRows, type TextRange } from '@/lib/source-rows';

/** Lines that differ beyond this are shown as one replaced block instead of being compared for seconds. */
const MAX_LINE_EDITS = 4_000;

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

/* ---- Changed words ------------------------------------------------------------------------------------------------ */

/** Lines longer than this, or blocks with more pairs to compare, only get their line tint. */
const MAX_WORD_DIFF_CHARS = 1_000;
const MAX_WORD_DIFF_PAIRS = 2_500;
/** Two lines are one edited line when they share at least this much of their words. */
const MIN_SIMILARITY = 0.5;

/** Marks the changed words in each block of removed lines followed by added ones. Rows without any stay the same objects. */
export function withWords(source: readonly SourceRow[]): SourceRow[] {
  const rows = [...source];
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
