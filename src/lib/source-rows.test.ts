import { describe, expect, it } from 'vitest';

import { SEVERITIES } from '@/core/review/schema';
import { rewriteRows, withWords } from '@/lib/changed-words';
import { getDemoSource } from '@/lib/demo-source.server';
import {
  fileRows,
  layoutRows,
  plainRows,
  splitLines,
  type LayoutItem,
  type LineSpan,
  type SourceRow,
  type SourceRows,
} from '@/lib/source-rows';

/** `+15`, `-19`, ` 14`: sign and line number, as the gutter shows them. */
const gutter = (row: SourceRow) => `${{ add: '+', del: '-', context: ' ' }[row.type]}${row.line}`;
const words = (row: SourceRow) => (row.words ?? []).map(({ start, end }) => row.text.slice(start, end));
const span = (id: string, line: number | null, endLine: number | null = null, severity: LineSpan['severity'] = 'warning'): LineSpan => ({
  id,
  severity,
  line,
  endLine,
});
const layout = (source: SourceRows, spans: LineSpan[] = [], unfolded: number[] = []) =>
  layoutRows({ source, spans, unfolded: new Set(unfolded) });
/** The layout as short text: rows by gutter, folds and notes by what they say. */
const outline = (source: SourceRows, items: LayoutItem[]) =>
  items.map((item) => {
    if (item.kind === 'row') return gutter(source.rows[item.index]);
    return item.kind === 'fold' ? `fold ${item.count}${item.open ? ' open' : ''}` : `notes ${item.ids.join(',')}`;
  });
const bracketAt = (source: SourceRows, items: LayoutItem[], key: string) => {
  const item = items.find((candidate) => candidate.kind === 'row' && gutter(source.rows[candidate.index]) === key);
  return item?.kind === 'row' ? item.bracket : undefined;
};

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join('');
const modified = (head: string, patch: string) => fileRows({ head, patch, status: 'modified' });

describe('splitLines', () => {
  it('numbers lines like the reviewer does: a line end is no extra line, and CRLF counts once', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\r\n\r\nb')).toEqual(['a', '', 'b']);
    expect(splitLines('\n')).toEqual(['']);
  });
});

describe('fileRows', () => {
  it('puts removed lines in place, with their old numbers, between the lines of the head text', () => {
    const { rows, mode } = modified('one\nTWO\nthree\n', '@@ -1,4 +1,3 @@\n one\n-two\n-gone\n+TWO\n three');
    expect(mode).toBe('diff');
    expect(rows.map((row) => `${gutter(row)} ${row.text}`)).toEqual([' 1 one', '-2 two', '-3 gone', '+2 TWO', ' 3 three']);
  });

  it('keeps every head line of every demo file, in order, and every changed line of its patch', () => {
    for (const slug of ['js-jwt-decode', 'go-path-traversal', 'py-pagination-off-by-one', 'react-stale-interval']) {
      for (const file of getDemoSource(slug)!.files) {
        const { rows, mode } = fileRows(file);
        const head = rows.filter((row) => row.type !== 'del');
        expect(head.map((row) => row.text)).toEqual(splitLines(file.head!));
        expect(head.map((row) => row.line)).toEqual(head.map((_, index) => index + 1));
        if (file.status !== 'modified') continue;
        expect(mode).toBe('diff');
        expect(rows.filter((row) => row.type === 'add')).toHaveLength(file.additions);
        expect(rows.filter((row) => row.type === 'del')).toHaveLength(file.deletions);
      }
    }
  });

  it('shows a wholly new file as plain lines that never fold', () => {
    const source = fileRows({ head: numbered(40), patch: '@@ -0,0 +1,40 @@\n+line 1', status: 'added' });
    expect(source.mode).toBe('whole');
    expect(source.rows.every((row) => row.type === 'context')).toBe(true);
    expect(layout(source).items.filter((item) => item.kind === 'row')).toHaveLength(40);
  });

  it('reads CRLF text and patches without showing the carriage returns', () => {
    const { rows } = modified('a\r\nB\r\n', '@@ -1,2 +1,2 @@\r\n a\r\n-b\r\n+B\r');
    expect(rows.map((row) => `${gutter(row)} ${row.text}`)).toEqual([' 1 a', '-2 b', '+2 B']);
  });

  it('notes the side without a line end at the end of the file', () => {
    const { rows } = modified('a\nb\n', '@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+b');
    expect(rows.map((row) => [gutter(row), row.noNewline ?? false])).toEqual([[' 1', false], ['-2', true], ['+2', false]]);
    expect(withWords(rows)[1].words).toBeNull();
  });

  it('is not misled by code that looks like a patch', () => {
    const { rows } = modified('+++ b/x\n@@ -1 +1 @@\n', '@@ -1,2 +1,2 @@\n--- a/x\n++++ b/x\n @@ -1 +1 @@\n');
    expect(rows.map((row) => `${gutter(row)} ${row.text}`)).toEqual(['-1 -- a/x', '+1 +++ b/x', ' 2 @@ -1 +1 @@']);
  });

  it('shows only the patch of a removed file, and of a patch that does not fit the text', () => {
    const removed = fileRows({ head: null, patch: '@@ -1,2 +0,0 @@\n-a\n-b', status: 'removed' });
    expect(removed.rows.map(gutter)).toEqual(['-1', '-2']);
    const other = modified('nothing like it\n', '@@ -10,2 +10,2 @@\n x\n-y\n+z\n@@ -30 +30 @@\n-p\n+q');
    expect(other.rows.map((row) => [gutter(row), row.gapBefore])).toEqual([
      [' 10', 9], ['-11', undefined], ['+11', undefined], ['-30', 18], ['+30', undefined],
    ]);
    expect(fileRows({ head: null, patch: null, status: 'other' }).rows).toEqual([]);
  });
});

describe('changed words', () => {
  const change = (before: string, after: string) => rewriteRows(before, after).rows;

  it('marks only what changed inside an edited line', () => {
    const [removed, added] = change('  [owner, name.trim()],', '  [req.user.id, name.trim()],');
    expect(words(removed)).toEqual(['owner']);
    expect(words(added)).toEqual(['req.user.id']);
  });

  it('marks an insertion even when it is longer than the line was', () => {
    const [removed, added] = change('[id],', '[id, req.user.id],');
    expect(words(removed)).toEqual([]);
    expect(words(added)).toEqual([', req.user.id']);
  });

  it('pairs each line with the one it became, not with its neighbour', () => {
    const rows = change('const a = load(first);\nconst b = load(second);', 'log("start");\nconst a = read(first);\nconst b = read(second);');
    expect(rows.map((row) => [gutter(row), words(row)])).toEqual([
      ['-1', ['load']], ['-2', ['load']], ['+1', []], ['+2', ['read']], ['+3', ['read']],
    ]);
  });

  it('marks the lines of a patch in place and hands every other row back as it was', () => {
    const { rows } = modified('a\nconst b = read(x);\nc\n', '@@ -1,3 +1,3 @@\n a\n-const b = load(x);\n+const b = read(x);\n c');
    expect(rows.every((row) => row.words === null)).toBe(true);
    const marked = withWords(rows);
    expect(marked.map(words)).toEqual([[], ['load'], ['read'], []]);
    expect(marked[0]).toBe(rows[0]);
    expect(marked[3]).toBe(rows[3]);
    // The rows it was given are shared with whoever built them.
    expect(rows[1].words).toBeNull();
  });

  it('leaves lines that have nothing in common to their line colour', () => {
    expect(change('return null;', 'throw new TypeError("no");').every((row) => row.words === null)).toBe(true);
  });
});

describe('rewriteRows', () => {
  it('is the whole of both texts: head lines give the new one back, the others the old one', () => {
    const before = 'a\nb\nc\nd';
    const after = 'a\nB\nc\ne\nd\n';
    const { rows } = rewriteRows(before, after);
    expect(rows.filter((row) => row.type !== 'del').map((row) => row.text)).toEqual(splitLines(after));
    expect(rows.filter((row) => row.type !== 'add').map((row) => row.text)).toEqual(splitLines(before));
  });

  it('does not call a different line end a change', () => {
    expect(rewriteRows('a\r\nb\r\n', 'a\nb').rows.every((row) => row.type === 'context')).toBe(true);
  });

  it('gives up on two long texts with nothing in common, instead of comparing them for seconds', () => {
    const text = (prefix: string) => Array.from({ length: 6_000 }, (_, index) => `${prefix}${index}`).join('\n');
    const started = performance.now();
    expect(rewriteRows(text('a'), text('b')).rows).toHaveLength(12_000);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe('layoutRows: folds', () => {
  const head = numbered(40).replace('line 20\n', 'LINE 20\n');
  const patch = '@@ -19,3 +19,3 @@\n line 19\n-line 20\n+LINE 20\n line 21';
  const source = modified(head, patch);

  it('shows changes with three lines of context and folds the rest', () => {
    expect(outline(source, layout(source).items)).toEqual([
      'fold 16', ' 17', ' 18', ' 19', '-20', '+20', ' 21', ' 22', ' 23', 'fold 17',
    ]);
  });

  it('opens around a finding outside the hunks', () => {
    const { items } = layout(source, [span('f1', 5, 6)]);
    expect(outline(source, items).slice(0, 10)).toEqual([
      ' 1', ' 2', ' 3', ' 4', ' 5', ' 6', 'notes f1', ' 7', ' 8', ' 9',
    ]);
    expect(outline(source, items)[10]).toBe('fold 7');
  });

  it('keeps the fold above the lines it opened, and leaves short stretches open', () => {
    const { items } = layout(source, [], [0]);
    expect(outline(source, items).slice(0, 3)).toEqual(['fold 16 open', ' 1', ' 2']);
    const near = layout(source, [span('f1', 10)]);
    // Lines 14 to 16 would fold, but a fold row would be no shorter.
    expect(outline(source, near.items).filter((entry) => entry.startsWith('fold'))).toEqual(['fold 6', 'fold 17']);
  });
});

describe('layoutRows: findings', () => {
  const source = modified(
    'a\nb\nNEW\nd\ne\nf\n',
    '@@ -1,7 +1,6 @@\n a\n b\n-old 1\n-old 2\n+NEW\n d\n e\n f',
  );

  it('draws a bracket over exactly the lines of a range, removed lines inside it included', () => {
    const { items } = layout(source, [span('f1', 2, 4, 'critical')]);
    expect(bracketAt(source, items, ' 1')).toBeNull();
    expect(bracketAt(source, items, ' 2')).toEqual({
      bar: 'critical', barStart: true, barEnd: false, mark: 'critical', owner: 'f1', starts: 'f1',
    });
    for (const key of ['-3', '-4', '+3']) {
      expect(bracketAt(source, items, key)).toMatchObject({ bar: 'critical', barStart: false, barEnd: false, mark: null });
    }
    expect(bracketAt(source, items, ' 4')).toMatchObject({ bar: 'critical', barEnd: true });
    expect(bracketAt(source, items, ' 5')).toBeNull();
  });

  it('ranks severities as core does', () => {
    const plain = plainRows(numbered(3));
    const { items } = layout(plain, [...SEVERITIES].reverse().map((severity) => span(severity, 2, 3, severity)));
    expect(bracketAt(plain, items, ' 2')).toMatchObject({ bar: SEVERITIES[0], mark: SEVERITIES[0], owner: SEVERITIES[0] });
    const milder = layout(plain, SEVERITIES.slice(1).reverse().map((severity) => span(severity, 2, 3, severity)));
    expect(bracketAt(plain, milder.items, ' 2')).toMatchObject({ bar: SEVERITIES[1] });
  });

  it('gives a finding on one line a mark and no line', () => {
    const { items } = layout(source, [span('f1', 5), span('f2', 6, 6)]);
    expect(bracketAt(source, items, ' 5')).toMatchObject({ bar: null, mark: 'warning', starts: 'f1' });
    expect(bracketAt(source, items, ' 6')).toMatchObject({ bar: null, mark: 'warning', starts: 'f2' });
  });

  it('lets the worst of overlapping ranges draw, while the others keep their mark on their first line', () => {
    const plain = plainRows(numbered(12));
    const { items } = layout(plain, [span('f2', 4, 6, 'critical'), span('f1', 2, 9, 'info'), span('f3', 5, 5, 'warning')]);
    expect(bracketAt(plain, items, ' 3')).toMatchObject({ bar: 'info', mark: null, owner: 'f1' });
    expect(bracketAt(plain, items, ' 4')).toMatchObject({ bar: 'critical', barStart: true, mark: 'critical', owner: 'f2' });
    expect(bracketAt(plain, items, ' 5')).toMatchObject({ bar: 'critical', barStart: false, mark: 'warning', owner: 'f3' });
    expect(bracketAt(plain, items, ' 6')).toMatchObject({ bar: 'critical', barEnd: true });
    // The milder range goes on below the worse one.
    expect(bracketAt(plain, items, ' 7')).toMatchObject({ bar: 'info', barStart: false, owner: 'f1' });
    // The bracket around a note goes on past it.
    expect(items.filter((item) => item.kind === 'notes')).toEqual([
      { kind: 'notes', after: 4, ids: ['f3'], bar: 'critical' },
      { kind: 'notes', after: 5, ids: ['f2'], bar: null },
      { kind: 'notes', after: 8, ids: ['f1'], bar: null },
    ]);
  });

  it('puts the notes of findings that end together in the given order, and names all that start together', () => {
    const { items } = layout(source, [span('f1', 4, 5, 'critical'), span('f2', 4, 5), span('f3', 5)]);
    expect(outline(source, items)).toContain('notes f1,f2,f3');
    expect(bracketAt(source, items, ' 4')).toMatchObject({ mark: 'critical', owner: 'f1', starts: 'f1 f2' });
  });

  it('never loses a finding: no line, a line the file does not have, or numbers that make no sense', () => {
    const { items, unplaced } = layout(source, [
      span('none', null), span('zero', 0), span('beyond', 7), span('half', 1.5),
      span('long', 5, 1_000_000_000), span('reversed', 4, 2),
    ]);
    expect(unplaced).toEqual(['none', 'zero', 'beyond', 'half']);
    expect(bracketAt(source, items, ' 6')).toMatchObject({ barEnd: true, owner: 'long' });
    expect(bracketAt(source, items, ' 4')).toMatchObject({ bar: null, mark: 'warning' });
  });

  it('does not take the number of a removed line for a line of the file', () => {
    const shrunk = modified('a\n', '@@ -1,4 +1 @@\n a\n-b\n-c\n-d');
    expect(layout(shrunk, [span('f1', 3)]).unplaced).toEqual(['f1']);
    const removed = fileRows({ head: null, patch: '@@ -1,2 +0,0 @@\n-a\n-b', status: 'removed' });
    expect(layout(removed, [span('f1', 2)]).unplaced).toEqual([]);
  });
});

describe('layoutRows: a patch without its file', () => {
  const patch = '@@ -4,3 +4,3 @@\n four\n-five\n+FIVE\n six\n@@ -20,2 +20,2 @@\n-twenty\n+TWENTY\n end';
  const source = fileRows({ head: null, patch, status: 'modified' });

  it('takes the lines and the gaps between them from the hunks', () => {
    expect(source.rows.map(({ type, line, gapBefore }) => [type, line, gapBefore])).toEqual([
      ['context', 4, 3], ['del', 5, undefined], ['add', 5, undefined], ['context', 6, undefined],
      ['del', 20, 13], ['add', 20, undefined], ['context', 21, undefined],
    ]);
  });

  it('puts a range on those of its lines that are there, and only one without any above the code', () => {
    const { items, unplaced } = layout(source, [
      span('into', 1, 5), span('across', 6, 20), span('past', 21, 30), span('between', 7, 19), span('far', 900, 1_000_000_000),
    ]);
    expect(unplaced).toEqual(['between', 'far']);
    expect(bracketAt(source, items, ' 4')).toMatchObject({ barStart: true, starts: 'into' });
    expect(bracketAt(source, items, '+5')).toMatchObject({ barEnd: true });
    expect(bracketAt(source, items, ' 6')).toMatchObject({ barStart: true, starts: 'across' });
    expect(bracketAt(source, items, '-20')).toMatchObject({ bar: 'warning', barStart: false, barEnd: false });
    expect(bracketAt(source, items, '+20')).toMatchObject({ barEnd: true });
    expect(bracketAt(source, items, ' 21')).toMatchObject({ bar: null, starts: 'past' });
  });

  it('reads a new file like one whose text is there, unless the patch says something else', () => {
    const added = fileRows({ head: null, patch: '@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file', status: 'added' });
    expect(added).toEqual({
      mode: 'whole',
      rows: [
        { type: 'context', line: 1, text: 'a', words: null },
        { type: 'context', line: 2, text: 'b', words: null, noNewline: true },
      ],
    });
    expect(fileRows({ head: null, patch: '@@ -1 +1 @@\n-a\n+b', status: 'added' }).mode).toBe('diff');
  });
});

describe('layoutRows: planted bugs', () => {
  const source = plainRows(numbered(12));

  it('keeps them apart from the findings on the same lines: a lane of their own, no note, nothing to select', () => {
    const findings = [span('f1', 3, 5, 'critical')];
    const { items, planted, unplaced } = layoutRows({
      source,
      spans: findings,
      planted: [span('b1', 4, 7), span('b2', 7)],
      unfolded: new Set(),
    });
    expect(items).toEqual(layout(source, findings).items);
    expect(unplaced).toEqual([]);
    expect([...planted.keys()]).toEqual([3, 4, 5, 6]);
    expect(planted.get(3)).toEqual({ first: true, last: false, goesOn: true, starts: ['b1'] });
    // The note of f1 stands below line 5, inside the lines of b1.
    expect(planted.get(4)).toEqual({ first: false, last: false, goesOn: true, starts: [] });
    expect(planted.get(6)).toEqual({ first: true, last: true, goesOn: false, starts: ['b2'] });
  });

  it('unfolds the lines of a bug the change did not touch', () => {
    const changed = modified(numbered(40), '@@ -1 +1 @@\n-line 0\n+line 1');
    const { items } = layoutRows({ source: changed, spans: [], planted: [span('b1', 20, 21)], unfolded: new Set() });
    expect(outline(changed, items)).toEqual(expect.arrayContaining([' 17', ' 20', ' 21', ' 24']));
    expect(items.some((item) => item.kind === 'notes')).toBe(false);
  });
});
