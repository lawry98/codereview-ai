'use client';

import { useEffect, useMemo, useState, type MouseEvent } from 'react';

import type { Severity } from '@/core/review/schema';
import { preloadActivity } from '@/components/activity/LazyActivityView';
import FileSection from '@/components/source/FileSection';
import GitHubReport from '@/components/source/GitHubReport';
import SourceCode from '@/components/source/SourceCode';
import { useFileChoices, type OpenRequest } from '@/components/source/use-file-choices';
import { Skeleton } from '@/components/ui/skeleton';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import type { DemoSourceFile } from '@/lib/demo-source';
import { pluralise } from '@/lib/format';
import { compareFindings, type FindingView, type OpenedFile } from '@/lib/review-model';
import { plainRows } from '@/lib/source-rows';
import { cn } from '@/lib/utils';

/** A planted bug of a demo, once it is revealed: a dotted bracket and the words, without a note. */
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
  /** `byKeyboard`: with Enter, or by assistive technology. What had the focus is gone then, so take it to the note. */
  onSelect?: (id: string, byKeyboard: boolean) => void;
  /**
   * The finding or mark that somebody just asked to see. Its file opens even if it was closed by hand. A new object is a
   * new request, also for the same id.
   */
  openRequest?: OpenRequest | null;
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
  openRequest = null,
  marks = NO_MARKS,
  running = false,
  wrap = true,
  order = 'severity',
  filtered = false,
}: SourcePaneProps) {
  // The other tab of a review with steps. Its code is no part of the first view, and still there before anybody opens it.
  const hasActivity = source.kind !== 'snippet';
  useEffect(() => (hasActivity ? whenIdle(() => void preloadActivity()) : undefined), [hasActivity]);

  // One handler for every stub, bracket and link to another finding, so the memoised files need no callback.
  const selectClicked = (event: MouseEvent<HTMLElement>) => {
    if (onSelect === undefined || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const id = (event.target as Element).closest<HTMLElement>('[data-select]')?.dataset.select;
    if (id === undefined) return;
    event.preventDefault();
    onSelect(id, event.detail === 0);
  };

  const report = { findings, openedFiles, selectedId, openRequest, running, filtered };
  let content;
  switch (source.kind) {
    case 'files':
      content = (
        <Files
          files={source.files}
          findings={findings}
          marks={marks}
          selectedId={selectedId}
          openRequest={openRequest}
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

/** Runs `task` once the browser has nothing better to do (Safari: after a moment). Returns how to call it off. */
function whenIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === 'undefined') {
    const timer = setTimeout(task, 1_000);
    return () => clearTimeout(timer);
  }
  const handle = requestIdleCallback(task, { timeout: 3_000 });
  return () => cancelIdleCallback(handle);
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
      noteLevel={3}
    />
  );
}

interface FilesProps {
  files: readonly DemoSourceFile[];
  findings: readonly FindingView[];
  marks: readonly SourceMark[];
  selectedId: string | null;
  openRequest: OpenRequest | null;
  running: boolean;
  wrap: boolean;
  order: 'path' | 'severity';
  filtered: boolean;
}

function Files({ files, findings, marks, selectedId, openRequest, running, wrap, order, filtered }: FilesProps) {
  const { choices, choose } = useFileChoices(
    selectedId,
    openRequest,
    (id) => findings.find((view) => view.finding.id === id)?.finding.file ?? marks.find((mark) => mark.id === id)?.file,
  );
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
        openRequest={openRequest}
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
        const open = choices.get(path) ?? (showsAll || entry.findings.length > 0 || entry.marks.length > 0);
        return (
          <FileSection
            key={path}
            file={entry.file}
            findings={entry.findings}
            marks={entry.marks}
            selectedId={selected}
            open={open}
            onToggle={choose}
            wrap={wrap}
            note={fileNote(entry.findings.length, entry.marks.length, saysNone)}
          />
        );
      })}
      {withoutCode('elsewhere', elsewhere)}
    </>
  );
}

/** "2 findings, 1 planted bug": what is in a file, at the end of its header. */
function fileNote(findings: number, planted: number, saysNone: boolean): string | undefined {
  const parts = [
    findings > 0 ? pluralise(findings, 'finding') : saysNone && 'No findings',
    planted > 0 && pluralise(planted, 'planted bug'),
  ].filter(Boolean);
  return parts.length === 0 ? undefined : parts.join(', ');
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
    <div className="space-y-2.5 py-5 pr-(--pane-end) pl-(--pane-text)">
      <span className="sr-only">Loading the changed files</span>
      {LOADING_WIDTHS.map((width, index) => (
        <Skeleton key={index} className={cn('h-2.5 rounded-sm', width)} />
      ))}
    </div>
  );
}
