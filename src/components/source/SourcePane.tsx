'use client';

import { useEffect, useMemo, useState, type MouseEvent } from 'react';

import type { Severity } from '@/core/review/schema';
import type { ReviewTarget } from '@/core/source/types';
import { preloadActivity } from '@/components/activity/LazyActivityView';
import FileSection from '@/components/source/FileSection';
import { GitHubLink } from '@/components/source/GitHubLinks';
import GitHubReport, { type NoCodeReason } from '@/components/source/GitHubReport';
import { CODE_INSET } from '@/components/source/layout-classes';
import SourceCode from '@/components/source/SourceCode';
import { useFileChoices, type OpenRequest } from '@/components/source/use-file-choices';
import { Skeleton } from '@/components/ui/skeleton';
import type { WorkspaceAccount } from '@/components/workspace/workspace-account';
import { pluralise } from '@/lib/format';
import { compareFindings, type FindingView, type OpenedFile } from '@/lib/review-model';
import type { SourceFile } from '@/lib/source-file';
import { targetUrl } from '@/lib/source-links';
import { plainRows } from '@/lib/source-rows';
import { cn } from '@/lib/utils';
import { whenIdle } from '@/lib/when-idle';
import { hasDiff, reviewedFiles, type WorkspaceSource } from '@/lib/workspace-source';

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
  /** The run failed. */
  failed?: boolean;
  /** Default true. */
  wrap?: boolean;
  /** Order of the files: worst finding first (default), or by path. While a run is going it is always by path. */
  order?: 'path' | 'severity';
  /** A filter is hiding findings, so nothing may say that a file has none. */
  filtered?: boolean;
  /** What the owner of the review sees besides it. */
  account?: WorkspaceAccount | null;
}

const NO_MARKS: readonly SourceMark[] = [];
const NO_OPENED_FILES: readonly OpenedFile[] = [];

/**
 * The right-hand side of a review: the code with each finding as a bracket and a note, or, where there is no code (a whole
 * repository, a pull request without a diff), the same notes by file. The bar above it (tabs, wrap toggle) belongs to
 * the page around it.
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
  failed = false,
  wrap = true,
  order = 'severity',
  filtered = false,
  account = null,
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

  const reviewed = source.kind === 'github' ? source.reviewed : null;
  const changed = useMemo(() => (reviewed === null ? [] : reviewedFiles(reviewed)), [reviewed]);

  const report = { findings, openedFiles, selectedId, openRequest, running, failed, filtered, account };
  const inFiles = { findings, marks, selectedId, openRequest, running, wrap, order, filtered, account };
  let content;
  switch (source.kind) {
    case 'files':
      content = <Files files={source.files} {...inFiles} />;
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
      content = hasDiff(source) ? (
        <Files
          files={changed}
          target={source.target}
          headSha={reviewed?.headSha}
          moreFiles={reviewed?.moreFiles}
          {...inFiles}
        />
      ) : (
        <GitHubReport
          reason={whyNoDiff(source)}
          target={source.target}
          headSha={reviewed?.headSha}
          gone={pathsGone(changed)}
          {...report}
        />
      );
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

/** The paths that were there before the change and are not any more. */
function pathsGone(files: readonly SourceFile[]): ReadonlySet<string> {
  return new Set(
    files.flatMap(({ path, previousPath, status }) => {
      if (status === 'removed') return [path];
      return status === 'renamed' && previousPath !== null ? [previousPath] : [];
    }),
  );
}

/** Why a review of something on GitHub has no diff to show. */
function whyNoDiff({ target, reviewed }: Extract<WorkspaceSource, { kind: 'github' }>): NoCodeReason {
  if (target.kind !== 'github_pr') return 'repository';
  if (reviewed === null) return 'no-diff';
  const { files, moreFiles } = reviewed;
  // A saved run that is too large loses the whole list.
  if ((files.length === 0 && moreFiles) || files.some((file) => file.omitted === 'budget')) return 'too-large';
  return files.some((file) => file.omitted === 'redacted') ? 'redacted' : 'not-sent';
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

/**
 * Lines of diffs that are open at first, as long as no finding says which files matter. More of them would only make the
 * page of a large pull request slow to build and long to scroll.
 */
const MAX_OPEN_LINES = 1_500;

/** The first files of a change, up to that many lines. The findings play no part, so none of them closes a file. */
function openAtFirst(files: readonly SourceFile[]): ReadonlySet<string> {
  const open = new Set<string>();
  let lines = 0;
  for (const { path, patch } of files) {
    lines += patch === null ? 0 : patch.split('\n').length;
    if (lines > MAX_OPEN_LINES && open.size > 0) break;
    open.add(path);
  }
  return open;
}

interface FilesProps {
  files: readonly SourceFile[];
  findings: readonly FindingView[];
  marks: readonly SourceMark[];
  selectedId: string | null;
  openRequest: OpenRequest | null;
  running: boolean;
  wrap: boolean;
  order: 'path' | 'severity';
  filtered: boolean;
  account: WorkspaceAccount | null;
  /** The pull request on GitHub the files are from. Null for a demo. */
  target?: ReviewTarget | null;
  headSha?: string | null;
  /** The pull request changes more files than these. */
  moreFiles?: boolean;
}

function Files({
  files,
  findings,
  marks,
  selectedId,
  openRequest,
  running,
  wrap,
  order,
  filtered,
  account,
  target = null,
  headSha = null,
  moreFiles = false,
}: FilesProps) {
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
  const first = useMemo(() => openAtFirst(files), [files]);
  const saysNone = findings.length > 0 && !running && !filtered;
  const withoutCode = (reason: NoCodeReason, views: readonly FindingView[]) =>
    views.length > 0 && (
      <GitHubReport
        reason={reason}
        target={target}
        headSha={headSha}
        gone={pathsGone(files)}
        findings={views}
        openedFiles={NO_OPENED_FILES}
        selectedId={selectedId}
        openRequest={openRequest}
        running={false}
        filtered={filtered}
        account={account}
      />
    );
  return (
    <>
      {withoutCode('general', general)}
      {shown.map((entry) => {
        const { path } = entry.file;
        const selected = entry.findings.some((view) => view.finding.id === selectedId) ? selectedId : null;
        const open = choices.get(path) ?? ((showsAll && first.has(path)) || entry.findings.length > 0 || entry.marks.length > 0);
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
            target={target}
            headSha={headSha}
            account={entry.findings.length > 0 ? account : null}
          />
        );
      })}
      {moreFiles && (
        <p className={cn('border-b border-border py-3 text-sm text-muted-foreground', CODE_INSET)}>
          This pull request changes more files than are listed here.
          {target?.kind === 'github_pr' && (
            <GitHubLink href={`${targetUrl(target)}/files`} className="ml-3">
              See all files on GitHub
            </GitHubLink>
          )}
        </p>
      )}
      {withoutCode(moreFiles ? 'unlisted' : 'elsewhere', elsewhere)}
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
