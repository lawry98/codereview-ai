'use client';

import { Fragment, useCallback, useMemo, useState, type ReactNode } from 'react';

import type { Severity } from '@/core/review/schema';
import type { SourceMark } from '@/components/source/SourcePane';
import CodeRow, { BracketLine, GapRow } from '@/components/source/CodeRow';
import FindingNote from '@/components/source/FindingNote';
import FindingStub from '@/components/source/FindingStub';
import FoldRow from '@/components/source/FoldRow';
import { useHighlight, type CodeLanguage, type LineTokens } from '@/components/source/highlight';
import { PINNED, PROSE_IN_CODE } from '@/components/source/layout-classes';
import { useHydrated } from '@/components/source/use-hydrated';
import { SEVERITY_LABELS } from '@/lib/categories';
import { formatLines, pluralise } from '@/lib/format';
import type { FindingView } from '@/lib/review-model';
import { layoutRows, type LineSpan, type SourceRow, type SourceRows } from '@/lib/source-rows';
import { cn } from '@/lib/utils';

export interface SourceCodeProps {
  source: SourceRows;
  language: CodeLanguage | null;
  /** Names the code: a path, or "Your code". */
  label: string;
  wrap: boolean;
  findings?: readonly FindingView[];
  marks?: readonly SourceMark[];
  selectedId?: string | null;
  /** The location of a finding that names no line: "Whole file". */
  wholeLabel?: string;
  /** What to say when there are no lines. */
  emptyText?: string;
}

const NO_FINDINGS: readonly FindingView[] = [];
const NO_MARKS: readonly SourceMark[] = [];
const NO_ROWS_UNFOLDED: ReadonlySet<number> = new Set();

/** Lines of code with their folds, and the notes of findings under the lines they are about. */
export default function SourceCode({
  source,
  language,
  label,
  wrap,
  findings = NO_FINDINGS,
  marks = NO_MARKS,
  selectedId = null,
  wholeLabel = 'Whole file',
  emptyText = 'There is no text to show.',
}: SourceCodeProps) {
  const { rows } = source;
  const [unfolded, setUnfolded] = useState(NO_ROWS_UNFOLDED);
  const tokens = useRowTokens(rows, language);
  const views = useMemo(() => new Map(findings.map((view) => [view.finding.id, view])), [findings]);

  const { items, unplaced } = useMemo(() => {
    const spans: LineSpan[] = findings.map(({ finding: { id, severity, line, endLine } }) => ({ id, severity, line, endLine }));
    return layoutRows({ source, spans: marks.length === 0 ? spans : [...spans, ...marks], unfolded });
  }, [findings, marks, source, unfolded]);
  const whole = unplaced.flatMap((id) => views.get(id) ?? []);
  const markLabels = useMemo(
    () =>
      new Map(marks.map((mark) => [mark.id, `${SEVERITY_LABELS[mark.severity]}, ${formatLines(mark.line, mark.endLine)}. `])),
    [marks],
  );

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

  const note = (view: FindingView, showMark: boolean) => (
    <FindingSlot
      key={view.finding.id}
      view={view}
      open={view.finding.id === selectedId}
      location={locationOf(view, rows, showMark ? wholeLabel : null)}
      language={language}
      showMark={showMark}
    />
  );

  const body = (
    <>
      {whole.length > 0 && <NoteGroup>{whole.map((view) => note(view, true))}</NoteGroup>}
      {rows.length === 0 && (
        <p className={cn('py-1 pl-[calc(var(--gutter)+2px)] text-sm text-muted-foreground', PROSE_IN_CODE)}>
          {emptyText}
        </p>
      )}
      {items.map((item) => {
        switch (item.kind) {
          case 'row': {
            const row = rows[item.index];
            const starts = item.bracket?.starts.split(' ') ?? [];
            const code = (
              <CodeRow
                key={rowKey(row)}
                row={row}
                tokens={tokens?.[item.index] ?? null}
                selectable={item.bracket !== null && views.has(item.bracket.owner ?? '')}
                markLabel={starts.map((id) => markLabels.get(id) ?? '').join('') || undefined}
                {...item.bracket}
              />
            );
            return row.gapBefore === undefined ? (
              code
            ) : (
              <Fragment key={rowKey(row)}>
                <GapRow count={row.gapBefore} />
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
                <NoteGroup key={`notes-${item.after}`} bar={item.bar}>
                  {shown.map((view) => note(view, false))}
                </NoteGroup>
              )
            );
          }
        }
      })}
    </>
  );

  return (
    <div
      data-wrap={wrap ? 'on' : 'off'}
      {...(wrap ? null : { tabIndex: 0, role: 'group', 'aria-label': `${label}, scrolls sideways` })}
      className={cn(
        'pt-2 pb-5 font-mono text-code text-code-foreground [--hang:2ch] [tab-size:4]',
        wrap
          ? '[overflow-wrap:anywhere] whitespace-pre-wrap'
          : 'scrollbar-thin @container/code overflow-x-auto outline-offset-[-2px] whitespace-pre',
      )}
    >
      {wrap ? body : <div className="w-max min-w-full">{body}</div>}
    </div>
  );
}

/** Unique within a file: a removed line has the number it had before the change, the others the one they have now. */
const rowKey = (row: SourceRow) => `${row.type === 'del' ? 'old' : 'new'}-${row.line}`;

/** The notes under one line, sharing their borders. A bracket that goes on below them is drawn past them. */
function NoteGroup({ bar = null, children }: { bar?: Severity | null; children: ReactNode }) {
  return (
    <div className={cn('relative pt-1 pb-2 *:not-first:-mt-px', PROSE_IN_CODE, PINNED)}>
      {children}
      {bar !== null && (
        <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0">
          <BracketLine severity={bar} start={false} end={false} crossed={false} />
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
  location,
  language,
  showMark,
}: {
  view: FindingView;
  open: boolean;
  location: string;
  language: CodeLanguage | null;
  showMark: boolean;
}) {
  const hydrated = useHydrated();
  const props = { view, location, language, showMark };
  if (open) return <FindingNote {...props} />;
  if (hydrated) return <FindingStub view={view} showMark={showMark} />;
  return (
    <>
      <FindingNote {...props} className="peer/note hidden target:block" />
      <FindingStub view={view} showMark={showMark} withId={false} className="peer-target/note:hidden" />
    </>
  );
}

function locationOf({ finding }: FindingView, rows: readonly SourceRow[], wholeLabel: string | null): string {
  if (finding.line === null) return wholeLabel ?? '';
  const lines = formatLines(finding.line, finding.endLine);
  if (wholeLabel === null) return lines;
  // The reviewer can name a line the file does not have. Say so instead of pointing at another one.
  const lineCount = rows.findLast((row) => row.type !== 'del')?.line ?? 0;
  return rows.some((row) => row.gapBefore !== undefined)
    ? `${lines}, not shown here`
    : `${lines}, but the text has only ${pluralise(lineCount, 'line')}`;
}

/** The colours of each row. Removed lines are read with the text they came from, so their strings and comments hold. */
function useRowTokens(rows: readonly SourceRow[], language: CodeLanguage | null): readonly (LineTokens | null)[] | null {
  const highlight = useHighlight();
  return useMemo(() => {
    if (highlight === null) return null;
    const side = (hidden: SourceRow['type']) => {
      const lines = rows.filter((row) => row.type !== hidden);
      return lines.length === 0 ? null : highlight(lines.map((row) => row.text).join('\n'), language);
    };
    const head = side('del');
    const base = rows.some((row) => row.type === 'del') ? side('add') : null;
    let atHead = 0;
    let atBase = 0;
    return rows.map((row) => {
      const tokens = row.type === 'del' ? base?.[atBase] : head?.[atHead];
      if (row.type !== 'del') atHead += 1;
      if (row.type !== 'add') atBase += 1;
      return tokens ?? null;
    });
  }, [highlight, language, rows]);
}
