'use client';

import { Fragment, useCallback, useMemo, useState, type ReactNode } from 'react';

import type { Severity } from '@/core/review/schema';
import { findingHeadline } from '@/core/review/title';
import type { SourceMark } from '@/components/source/SourcePane';
import CodeRow, { BracketLine, GapRow, PlantedLine, RemarkRow, type PlantedPlace } from '@/components/source/CodeRow';
import FindingNote from '@/components/source/FindingNote';
import FindingStub from '@/components/source/FindingStub';
import { sharedHeadlines } from '@/components/source/flagged-line';
import FoldRow from '@/components/source/FoldRow';
import { FileLink, LinesLink, type LinkedFile } from '@/components/source/GitHubLinks';
import { useHighlight, type CodeLanguage, type LineTokens } from '@/components/source/highlight';
import { CODE_INSET, PINNED, PROSE_IN_CODE } from '@/components/source/layout-classes';
import { useChangedWords } from '@/components/source/use-changed-words';
import { useHydrated } from '@/components/source/use-hydrated';
import { handledAs } from '@/components/workspace/handled';
import type { WorkspaceAccount } from '@/components/workspace/workspace-account';
import { SEVERITY_LABELS } from '@/lib/categories';
import { formatLines, pluralise } from '@/lib/format';
import type { FindingView } from '@/lib/review-model';
import {
  layoutRows,
  type LineSpan,
  type PlantedRow,
  type RowBracket,
  type SourceRow,
  type SourceRows,
} from '@/lib/source-rows';
import { cn } from '@/lib/utils';

export interface SourceCodeProps {
  source: SourceRows;
  language: CodeLanguage | null;
  /** Names the code: a path, or "Your code". */
  label: string;
  wrap: boolean;
  findings?: readonly FindingView[];
  /** Planted bugs that were revealed. */
  marks?: readonly SourceMark[];
  selectedId?: string | null;
  /** The location of a finding that names no line: "Whole file". */
  wholeLabel?: string;
  /** What to say when there are no lines. */
  emptyText?: string;
  /** The file on GitHub, when all that is here is its diff: locations are links to it. */
  linked?: LinkedFile | null;
  /** The lines are only the start of the diff. */
  isCut?: boolean;
  /** The level of a note's heading: one below the heading over this code. */
  noteLevel?: 3 | 4;
  /** The owner's marks, and what the owner can do in an open note. */
  account?: WorkspaceAccount | null;
}

const NO_FINDINGS: readonly FindingView[] = [];
const NO_MARKS: readonly SourceMark[] = [];
const NO_ROWS_UNFOLDED: ReadonlySet<number> = new Set();

/** For the link to the file: the bar above has it too, wherever there is room for it. */
const IN_NARROW_PANE = '@min-[600px]/pane:hidden';

/** Lines of code with their folds, and the notes of findings under the lines they are about. */
export default function SourceCode({
  source: plainSource,
  language,
  label,
  wrap,
  findings = NO_FINDINGS,
  marks = NO_MARKS,
  selectedId = null,
  wholeLabel = 'Whole file',
  emptyText = 'There is no text to show.',
  linked = null,
  isCut = false,
  noteLevel = 4,
  account = null,
}: SourceCodeProps) {
  const source = useChangedWords(plainSource);
  const { rows } = source;
  const [unfolded, setUnfolded] = useState(NO_ROWS_UNFOLDED);
  const tokens = useRowTokens(rows, language);
  const views = useMemo(() => new Map(findings.map((view) => [view.finding.id, view])), [findings]);

  const { items, unplaced, planted } = useMemo(() => {
    const spans: LineSpan[] = findings.map(({ finding: { id, severity, line, endLine } }) => ({ id, severity, line, endLine }));
    return layoutRows({ source, spans, planted: marks, unfolded });
  }, [findings, marks, source, unfolded]);
  const whole = unplaced.flatMap((id) => views.get(id) ?? []);
  // Several findings with one headline differ only in the line they are about, so their closed notes show it.
  const repeated = useMemo(() => sharedHeadlines(findings), [findings]);
  const flaggedText = ({ finding }: FindingView) =>
    repeated.has(findingHeadline(finding)) && finding.line !== null ? textOfLine(rows, finding.line) : null;
  // A removed line has the number of another one, unless the whole file is gone.
  const onlyRemoved = useMemo(() => rows.every((row) => row.type === 'del'), [rows]);

  const toggleFold = useCallback((first: number, count: number, open: boolean) => {
    setUnfolded((current) => {
      const next = new Set(current);
      for (let index = first; index < first + count; index += 1) {
        if (open) next.delete(index);
        else next.add(index);
      }
      return next;
    });
  }, []);

  const placeInCode = ({ finding: { line, endLine } }: FindingView): NotePlace => ({
    label: line === null ? wholeLabel : formatLines(line, endLine),
    remark: '',
  });
  const placeAbove = (view: FindingView): NotePlace => ({
    ...placeInCode(view),
    remark: view.finding.line === null ? '' : remarkOn(view.finding.line, rows, linked !== null, isCut),
  });

  const note = (view: FindingView, showMark: boolean) => (
    <FindingSlot
      key={view.finding.id}
      view={view}
      open={view.finding.id === selectedId}
      place={showMark ? placeAbove(view) : placeInCode(view)}
      linked={linked}
      language={language}
      showMark={showMark}
      flagged={flaggedText(view)}
      level={noteLevel}
      wrap={wrap}
      account={account}
    />
  );

  const body = (
    <>
      {rows.length === 0 && !isCut && (
        <p className={cn('py-3 text-sm text-muted-foreground', CODE_INSET, PROSE_IN_CODE, PINNED)}>
          {emptyText} {linked !== null && <FileLink file={linked} className={IN_NARROW_PANE} />}
        </p>
      )}
      {whole.length > 0 && <NoteGroup>{whole.map((view) => note(view, true))}</NoteGroup>}
      {items.map((item) => {
        switch (item.kind) {
          case 'row': {
            const row = rows[item.index];
            const bugs = planted.get(item.index);
            const code = (
              <CodeRow
                key={rowKey(row)}
                row={row}
                tokens={tokens?.[item.index] ?? null}
                selectable={item.bracket !== null && views.has(item.bracket.owner ?? '')}
                {...item.bracket}
                numbered={row.type !== 'del' || onlyRemoved}
                planted={placeOf(bugs)}
                label={rowLabel(row, item.bracket, bugs, marks)}
                starts={[item.bracket?.starts, ...(bugs?.starts ?? [])].filter(Boolean).join(' ')}
              />
            );
            return row.gapBefore === undefined ? (
              code
            ) : (
              <Fragment key={rowKey(row)}>
                <GapRow count={row.gapBefore} bar={barAbove(item.bracket)} />
                {code}
              </Fragment>
            );
          }
          case 'fold':
            return (
              <FoldRow
                key={`fold-${item.first}`}
                count={item.count}
                firstLine={rows[item.first].line}
                lastLine={rows[item.first + item.count - 1].line}
                open={item.open}
                onToggle={() => toggleFold(item.first, item.count, item.open)}
              />
            );
          case 'notes': {
            const shown = item.ids.flatMap((id) => views.get(id) ?? []);
            return (
              shown.length > 0 && (
                <NoteGroup key={`notes-${item.after}`} bar={item.bar} planted={planted.get(item.after)?.goesOn}>
                  {shown.map((view) => note(view, false))}
                </NoteGroup>
              )
            );
          }
        }
      })}
      {isCut && (
        <RemarkRow>
          <span>The rest of this diff is not shown.</span>
          {linked !== null && <FileLink file={linked} className={IN_NARROW_PANE} />}
        </RemarkRow>
      )}
    </>
  );

  return (
    <div
      data-wrap={wrap ? 'on' : 'off'}
      {...(wrap ? null : { tabIndex: 0, role: 'group', 'aria-label': `${label}, scrolls sideways` })}
      className={cn(
        'font-mono text-code text-code-foreground [--hang:2ch] [tab-size:4]',
        (rows.length > 0 || isCut) && 'pt-2',
        (rows.length > 0 || isCut || whole.length > 0) && 'pb-5',
        wrap
          ? '[overflow-wrap:anywhere] whitespace-pre-wrap'
          : 'scrollbar-thin @container/code overflow-x-auto outline-offset-[-2px] whitespace-pre',
      )}
    >
      {/* Always there: without it, the switch would build every note anew and close what was opened in them. */}
      <div className={wrap ? undefined : 'w-max min-w-full'}>{body}</div>
    </div>
  );
}

/** Unique within a file: a removed line has the number it had before the change, the others the one they have now. */
const rowKey = (row: SourceRow) => `${row.type === 'del' ? 'old' : 'new'}-${row.line}`;

const textOfLine = (rows: readonly SourceRow[], line: number) =>
  rows.find((row) => row.type !== 'del' && row.line === line)?.text.trim() || null;

function placeOf(bugs: PlantedRow | undefined): PlantedPlace | null {
  if (bugs === undefined) return null;
  if (bugs.first) return bugs.last ? 'only' : 'first';
  return bugs.last ? 'last' : 'inside';
}

/** "Line 23, start of finding f1.": the notes speak of lines, so where one starts has to be in the text of the page. */
function rowLabel(
  row: SourceRow,
  bracket: RowBracket | null,
  bugs: PlantedRow | undefined,
  marks: readonly SourceMark[],
): string | undefined {
  const ids = bracket?.starts ? bracket.starts.split(' ') : [];
  const parts = ids.length === 0 ? [] : [`Line ${row.line}, start of finding ${ids.join(' and ')}. `];
  for (const { id, severity, line, endLine } of marks) {
    if (bugs?.starts.includes(id)) {
      parts.push(`Planted bug: ${SEVERITY_LABELS[severity] ?? severity}, ${formatLines(line, endLine)}. `);
    }
  }
  return parts.join('') || undefined;
}

/** The notes under one line, sharing their borders. A bracket that goes on below them is drawn past them. */
function NoteGroup({
  bar = null,
  planted = false,
  children,
}: {
  bar?: Severity | null;
  planted?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn('relative pt-1 pb-2 *:not-first:-mt-px', PROSE_IN_CODE, PINNED)}>
      {children}
      {(bar !== null || planted) && (
        <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0">
          {bar !== null && <BracketLine severity={bar} start={false} end={false} crossed={false} />}
          {planted && <PlantedLine place="inside" />}
        </div>
      )}
    </div>
  );
}

/**
 * One finding between the lines: the note when it is selected, one line otherwise. The server's page holds every note, so
 * without JavaScript a link to a finding still opens it (`:target`); in the browser a closed note is not in the page.
 */
function FindingSlot({
  view,
  open,
  place,
  linked,
  language,
  showMark,
  flagged,
  level,
  wrap,
  account,
}: {
  view: FindingView;
  open: boolean;
  place: NotePlace;
  linked: LinkedFile | null;
  language: CodeLanguage | null;
  showMark: boolean;
  /** The line it is about, for a finding whose text others have too. */
  flagged: string | null;
  level: 3 | 4;
  wrap: boolean;
  account: WorkspaceAccount | null;
}) {
  const hydrated = useHydrated();
  // A note fades in where it was clicked open. One that the list or the keyboard goes to is simply there: the page has
  // just jumped to it, and a fade would leave its place empty for a moment.
  const [clicked, setClicked] = useState(false);
  if (clicked && !open) setClicked(false);

  const { line, endLine } = view.finding;
  const text = `${place.label}${place.remark}`;
  const location = linked === null ? text : <LinesLink file={linked} line={line} endLine={endLine} {...place} />;
  const note = { view, location, language, showMark, level, wrap, account };
  // A closed note stands under its lines. One above the code says which lines it would stand under.
  const stub = {
    view,
    showMark,
    flagged,
    place: showMark && line !== null ? text : null,
    handled: handledAs(account, view.finding.id),
  };
  if (open) return <FindingNote {...note} fades={clicked} />;
  if (hydrated) return <FindingStub {...stub} onClick={(event) => setClicked(event.detail > 0)} />;
  return (
    <>
      <FindingNote {...note} className="peer/note hidden target:block" />
      <FindingStub {...stub} withId={false} className="peer-target/note:hidden" />
    </>
  );
}

/** Where a finding is: "Lines 23–28", and what has to be said when those lines are not here. */
interface NotePlace {
  label: string;
  remark: string;
}

/** What it means that a line is not among the rows. A model can name any line, so no other one is pointed at instead. */
function remarkOn(line: number, rows: readonly SourceRow[], isDiff: boolean, isCut: boolean): string {
  const lastLine = rows.findLast((row) => row.type !== 'del')?.line ?? 0;
  if (isDiff) {
    // Without a single line the text above says why. What comes after a cut could be in the diff.
    if (rows.length === 0) return '';
    return isCut && line > lastLine ? ', not shown here' : ', not in the diff';
  }
  return rows.some((row) => row.gapBefore !== undefined)
    ? ', not shown here'
    : `, but the text has only ${pluralise(lastLine, 'line')}`;
}

/** The bracket that comes from above a row, so it has to be drawn past the gap over it. */
const barAbove = (bracket: RowBracket | null) => (bracket === null || bracket.barStart ? null : bracket.bar);

/**
 * The colours of each row. Removed lines are read with the text they came from, so their strings and comments hold. Each
 * hunk of a patch is read by itself: a comment that is open at the end of one is not in the next.
 */
function useRowTokens(rows: readonly SourceRow[], language: CodeLanguage | null): readonly (LineTokens | null)[] | null {
  const highlight = useHighlight();
  return useMemo(() => {
    if (highlight === null) return null;
    const stretches: SourceRow[][] = [];
    for (const row of rows) {
      if (stretches.length === 0 || row.gapBefore !== undefined) stretches.push([]);
      stretches[stretches.length - 1].push(row);
    }
    return stretches.flatMap((stretch) => {
      const side = (hidden: SourceRow['type']) => {
        const lines = stretch.filter((row) => row.type !== hidden);
        return lines.length === 0 ? null : highlight(lines.map((row) => row.text).join('\n'), language);
      };
      const head = side('del');
      const base = stretch.some((row) => row.type === 'del') ? side('add') : null;
      let atHead = 0;
      let atBase = 0;
      return stretch.map((row) => {
        const tokens = row.type === 'del' ? base?.[atBase] : head?.[atHead];
        if (row.type !== 'del') atHead += 1;
        if (row.type !== 'add') atBase += 1;
        return tokens ?? null;
      });
    });
  }, [highlight, language, rows]);
}
