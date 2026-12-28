'use client';

import { useCallback, useMemo, useState, type MouseEvent } from 'react';

import type { Severity } from '@/core/review/schema';
import FileSection from '@/components/source/FileSection';
import GitHubReport from '@/components/source/GitHubReport';
import SourceCode from '@/components/source/SourceCode';
import { Skeleton } from '@/components/ui/skeleton';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import type { DemoSourceFile } from '@/lib/demo-source';
import { pluralise } from '@/lib/format';
import { compareFindings, type FindingView, type OpenedFile } from '@/lib/review-model';
import { plainRows } from '@/lib/source-rows';
import { cn } from '@/lib/utils';

/** A bracket without a note: a revealed planted bug. */
export interface SourceMark {
  id: string;
  file: string;
  line: number;
  endLine: number;
  severity: Severity;
}

export interface SourcePaneProps {
  source: WorkspaceSource;
  findings: readonly FindingView[];
  openedFiles?: readonly OpenedFile[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  marks?: readonly SourceMark[];
  running?: boolean;
  /** Default true. */
  wrap?: boolean;
  /** Order of the files: worst finding first (default), or by path. While a run is going it is always by path. */
  order?: 'path' | 'severity';
  /** A filter is hiding findings, so nothing may say that a file has none. */
  filtered?: boolean;
}

const NO_MARKS: readonly SourceMark[] = [];
const NO_OPENED_FILES: readonly OpenedFile[] = [];

/**
 * The right-hand side of a review: the code with each finding as a bracket and a note, or, for a GitHub review, the same
 * notes by file without any code, because none reaches the browser. The bar above it (tabs, wrap toggle) belongs to the
 * page around it.
 *
 * For whoever scrolls to a finding: `[data-finding-start~="f1"]` is the first line of its range, and the element with the
 * id `f1` is its note, or the line in its place while the note is closed.
 */
export default function SourcePane({
  source,
  findings,
  openedFiles = NO_OPENED_FILES,
  selectedId = null,
  onSelect,
  marks = NO_MARKS,
  running = false,
  wrap = true,
  order = 'severity',
  filtered = false,
}: SourcePaneProps) {
  // One handler for every stub, bracket and link to another finding, so the memoised files need no callback.
  const selectClicked = (event: MouseEvent<HTMLElement>) => {
    if (onSelect === undefined || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const id = (event.target as Element).closest<HTMLElement>('[data-select]')?.dataset.select;
    if (id === undefined) return;
    event.preventDefault();
    onSelect(id);
  };

  const report = { findings, openedFiles, selectedId, running, filtered };
  let content;
  switch (source.kind) {
    case 'files':
      content = (
        <Files
          files={source.files}
          findings={findings}
          marks={marks}
          selectedId={selectedId}
          running={running}
          wrap={wrap}
          order={order}
          filtered={filtered}
        />
      );
      break;
    case 'files-loading':
      content = <LoadingFiles />;
      break;
    case 'files-error':
      content = <GitHubReport reason="not-loaded" target={null} {...report} />;
      break;
    case 'snippet':
      content = (
        <Snippet code={source.code} language={source.language} findings={findings} selectedId={selectedId} wrap={wrap} />
      );
      break;
    case 'github':
      content = <GitHubReport reason="github" target={source.target} {...report} />;
      break;
    case 'none':
      content = <GitHubReport reason="not-saved" target={null} {...report} />;
      break;
  }

  return (
    <div data-source-kind={source.kind} onClick={selectClicked} className="@container/pane min-w-0 bg-surface-code">
      {content}
    </div>
  );
}

function Snippet({
  code,
  language,
  findings,
  selectedId,
  wrap,
}: Pick<Extract<WorkspaceSource, { kind: 'snippet' }>, 'code' | 'language'> & {
  findings: readonly FindingView[];
  selectedId: string | null;
  wrap: boolean;
}) {
  const rows = useMemo(() => plainRows(code), [code]);
  return (
    <SourceCode
      source={rows}
      language={language}
      label="Your code"
      wrap={wrap}
      findings={findings}
      selectedId={selectedId}
      wholeLabel="Whole snippet"
    />
  );
}

/** What the reader did with a file, and the finding that was selected then: selecting another one in it opens it again. */
type Choices = ReadonlyMap<string, { open: boolean; selectedId: string | null }>;

interface FilesProps {
  files: readonly DemoSourceFile[];
  findings: readonly FindingView[];
  marks: readonly SourceMark[];
  selectedId: string | null;
  running: boolean;
  wrap: boolean;
  order: 'path' | 'severity';
  filtered: boolean;
}

function Files({ files, findings, marks, selectedId, running, wrap, order, filtered }: FilesProps) {
  const [choices, setChoices] = useState<Choices>(() => new Map());
  // Files that were open while a run was going stay open after it, or the text would move under the reader.
  const [followsRun, setFollowsRun] = useState(running);
  if (running && !followsRun) setFollowsRun(true);

  const { shown, general, elsewhere } = useMemo(() => {
    const byFile = new Map<string | null, FindingView[]>();
    for (const view of findings) {
      const own = byFile.get(view.finding.file);
      if (own === undefined) byFile.set(view.finding.file, [view]);
      else own.push(view);
    }
    const shown = files
      .map((file) => ({
        file,
        findings: byFile.get(file.path) ?? [],
        marks: marks.filter((mark) => mark.file === file.path),
      }))
      // An unchanged file is no part of the change, unless a finding points into it.
      .filter((entry) => entry.file.status !== 'unchanged' || entry.findings.length > 0 || entry.marks.length > 0);
    if (order === 'severity' && !running) shown.sort((a, b) => compareWorst(a.findings, b.findings));
    const paths = new Set(files.map((file) => file.path));
    return {
      shown,
      general: byFile.get(null) ?? [],
      elsewhere: findings.filter(({ finding: { file } }) => file !== null && !paths.has(file)),
    };
  }, [files, findings, marks, order, running]);

  const onToggle = useCallback(
    (path: string, open: boolean) => setChoices((current) => new Map(current).set(path, { open, selectedId })),
    [selectedId],
  );

  // Without findings the pane is simply the diff, and revealing planted bugs must not fold away what is being read.
  const showsAll = followsRun || findings.length === 0;
  const saysNone = findings.length > 0 && !running && !filtered;
  const withoutCode = (reason: 'general' | 'elsewhere', views: readonly FindingView[]) =>
    views.length > 0 && (
      <GitHubReport
        reason={reason}
        target={null}
        findings={views}
        openedFiles={NO_OPENED_FILES}
        selectedId={selectedId}
        running={false}
        filtered={filtered}
      />
    );
  return (
    <>
      {withoutCode('general', general)}
      {shown.map((entry) => {
        const { path } = entry.file;
        const selected = entry.findings.some((view) => view.finding.id === selectedId) ? selectedId : null;
        const choice = choices.get(path);
        const reopened = selected !== null && choice?.selectedId !== selected;
        const open =
          choice === undefined || reopened
            ? showsAll || entry.findings.length > 0
            : choice.open;
        return (
          <FileSection
            key={path}
            file={entry.file}
            findings={entry.findings}
            marks={entry.marks}
            selectedId={selected}
            open={open}
            onToggle={onToggle}
            wrap={wrap}
            note={
              entry.findings.length > 0
                ? pluralise(entry.findings.length, 'finding')
                : saysNone
                  ? 'No findings'
                  : undefined
            }
          />
        );
      })}
      {withoutCode('elsewhere', elsewhere)}
    </>
  );
}

/** Files by their worst finding, the ones without any after them. The sort is stable, so equal files stay by path. */
function compareWorst(a: readonly FindingView[], b: readonly FindingView[]): number {
  if (a.length === 0 || b.length === 0) return Number(a.length === 0) - Number(b.length === 0);
  return compareFindings([...a].sort(compareFindings)[0], [...b].sort(compareFindings)[0]);
}

/** Lines about as wide as code. They stand still. */
const LOADING_WIDTHS = ['w-1/3', 'w-1/2', 'w-2/5', 'w-3/5', 'w-1/4', 'w-1/2', 'w-1/3', 'w-2/5'];

function LoadingFiles() {
  return (
    <div className="space-y-2.5 py-5 pr-6 pl-[calc(var(--gutter)+2px)]">
      <span className="sr-only">Loading the changed files</span>
      {LOADING_WIDTHS.map((width, index) => (
        <Skeleton key={index} className={cn('h-2.5 rounded-sm', width)} />
      ))}
    </div>
  );
}
