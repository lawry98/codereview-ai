'use client';

import { memo, useMemo } from 'react';

import type { ReviewTarget } from '@/core/source/types';
import SeverityMark from '@/components/review/SeverityMark';
import { BracketLine } from '@/components/source/CodeRow';
import FileHeader from '@/components/source/FileHeader';
import FindingNote from '@/components/source/FindingNote';
import { FileLink, LinesLink } from '@/components/source/GitHubLinks';
import { languageOfPath } from '@/components/source/highlight';
import { CODE_INSET } from '@/components/source/layout-classes';
import { useFileChoices, type OpenRequest } from '@/components/source/use-file-choices';
import { RunningDot } from '@/components/ui/running-dot';
import type { WorkspaceAccount } from '@/components/workspace/workspace-account';
import { formatLines, pluralise } from '@/lib/format';
import { compareFindings, type FindingView, type OpenedFile } from '@/lib/review-model';
import { cn } from '@/lib/utils';

/**
 * Why there is no code beside these findings.
 *
 * On GitHub: a whole `repository` has no change to show. The diff of a pull request is not in the review (`no-diff`: it
 * has not come yet, or the saved run has none), GitHub did not send it (`not-sent`), or it was left out (`too-large`,
 * `redacted`). For a demo: an old recording kept no code (`not-saved`), or it did not load (`not-loaded`).
 *
 * Next to the files of a change, the findings name no file (`general`), one that is not among them (`elsewhere`), or one
 * that a list cut short may be missing (`unlisted`).
 */
export type NoCodeReason =
  | 'repository'
  | 'no-diff'
  | 'not-sent'
  | 'too-large'
  | 'redacted'
  | 'not-saved'
  | 'not-loaded'
  | 'general'
  | 'elsewhere'
  | 'unlisted';

export interface GitHubReportProps {
  reason: NoCodeReason;
  /** Null: locations are plain text. */
  target: ReviewTarget | null;
  /** The reviewed commit, so links open the files as they were reviewed. */
  headSha?: string | null;
  /** Paths that commit does not have: deleted files, and the old names of renamed ones. */
  gone?: ReadonlySet<string>;
  findings: readonly FindingView[];
  openedFiles: readonly OpenedFile[];
  selectedId: string | null;
  /** The finding that somebody just asked to see: its file opens, even if it was closed by hand. */
  openRequest: OpenRequest | null;
  running: boolean;
  /** The run failed, maybe before there was a diff: without findings nobody misses one. */
  failed?: boolean;
  /** A filter is hiding findings, so nothing may say that a file has none. */
  filtered: boolean;
  /** What the owner of the review can do in a note. */
  account?: WorkspaceAccount | null;
}

const NONE_GONE: ReadonlySet<string> = new Set();

const REASONS: Readonly<Record<NoCodeReason, string | null>> = {
  repository: 'Source code is not shown for repository reviews.',
  'no-diff': 'The diff was not kept with this review.',
  'not-sent': 'GitHub sent no diff for this pull request.',
  'too-large': 'The diff is left out because it is too large to show here.',
  redacted: 'The diff is left out because it may contain a key.',
  'not-saved': 'Source code was not saved with this review.',
  'not-loaded': 'The source code could not be loaded, so findings are shown without it.',
  general: null,
  elsewhere: 'The findings below name files that are not part of this change, so there is no code to show.',
  unlisted: 'The findings below name files that are not listed above, so there is no code to show.',
};

/** For the reasons of a review on GitHub, once a finding names a place. */
const LOCATIONS = 'Each location opens the file on GitHub.';

/** Prose of the report, in line with the notes. */
const PROSE = cn(CODE_INSET, 'text-sm text-muted-foreground');

/**
 * Findings by file where there is no code to put them in. It keeps the gutter and the brackets, with the line numbers at
 * their ends, and every note is open, so it reads as a written report. It never shows a diff or a line of the source:
 * the suggested code has no original beside it here.
 */
export default function GitHubReport({
  reason,
  target,
  headSha = null,
  gone = NONE_GONE,
  findings,
  openedFiles,
  selectedId,
  openRequest,
  running,
  failed = false,
  filtered,
  account = null,
}: GitHubReportProps) {
  const { choices, choose } = useFileChoices(
    selectedId,
    openRequest,
    (id) => findings.find((view) => view.finding.id === id)?.finding.file,
  );

  const { files, general, rest } = useMemo(() => {
    const files = new Map<string, FindingView[]>();
    // While the review goes on, files stand in the order the reviewer opened them and findings land under theirs.
    if (running) for (const { path } of openedFiles) files.set(path, []);
    for (const view of [...findings].sort(compareFindings)) {
      const { file } = view.finding;
      if (file === null) continue;
      const own = files.get(file);
      if (own === undefined) files.set(file, [view]);
      else own.push(view);
    }
    for (const views of files.values()) views.sort((a, b) => (a.finding.line ?? 0) - (b.finding.line ?? 0));
    return {
      files: [...files],
      general: findings.filter((view) => view.finding.file === null),
      rest: openedFiles.filter((file) => !files.has(file.path)),
    };
  }, [findings, openedFiles, running]);

  const renderFinding = (view: FindingView, level: 3 | 4) => (
    <ReportFinding
      key={view.finding.id}
      view={view}
      target={target}
      headSha={headSha}
      removed={view.finding.file !== null && gone.has(view.finding.file)}
      current={view.finding.id === selectedId}
      level={level}
      account={account}
    />
  );
  // Before the first finding there is no location to open. The line about the files is in its place then, about as long,
  // so what stands below does not move when that finding lands.
  const waiting = running && findings.length === 0;
  const besideNoFiles = reason !== 'general' && reason !== 'elsewhere' && reason !== 'unlisted';
  const hasNone = findings.length === 0 && !filtered;
  const reasonText = [
    // The diff can still come while the review goes on, and a run that failed at once never had one.
    reason === 'no-diff' && (running || (failed && hasNone)) ? null : REASONS[reason],
    target !== null && besideNoFiles && findings.length > 0 ? LOCATIONS : null,
  ]
    .filter((sentence) => sentence !== null)
    .join(' ');

  return (
    <>
      {(waiting || reasonText !== '') && (
        <p className={cn('border-b border-border py-2.5', PROSE)}>
          {waiting ? (
            <>
              <span>Files are listed here as the reviewer opens them.</span>{' '}
              <span>Each finding appears under its file.</span>
            </>
          ) : (
            reasonText
          )}
        </p>
      )}
      {general.map((view) => renderFinding(view, 3))}
      {files.map(([path, views]) => {
        if (views.length === 0) {
          const opened = openedFiles.find((file) => file.path === path);
          return <FileHeader key={path} path={path} note={opened && <ReadLabel file={opened} />} />;
        }
        const open = choices.get(path) ?? true;
        return (
          <div key={path} data-file={path}>
            <FileHeader
              path={path}
              open={open}
              onToggle={() => choose(path, !open)}
              // Each note below links to the same file, so a phone keeps the room for the path.
              link={
                target !== null && (
                  <FileLink file={{ target, path, headSha, removed: gone.has(path) }} className="@max-[600px]/pane:hidden" />
                )
              }
              note={pluralise(views.length, 'finding')}
            />
            {open && views.map((view) => renderFinding(view, 4))}
          </div>
        );
      })}
      {!running && files.length === 0 && general.length === 0 && rest.length === 0 && (
        <p className={cn('py-4', PROSE)}>{filtered ? 'No findings match the filters.' : 'There are no findings to show.'}</p>
      )}
      {rest.length > 0 && (
        <div className={cn('pt-4 pb-10', PROSE)}>
          <h3 className="mb-1 font-semibold text-foreground">{restTitle(findings.length > 0, filtered)}</h3>
          <ul>
            {rest.map((file) => (
              <li key={file.path} className="[overflow-wrap:anywhere]">
                <code className="font-mono text-code">{file.path}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function restTitle(hasFindings: boolean, filtered: boolean): string {
  if (filtered) return 'Also opened';
  return hasFindings ? 'Also opened, no findings' : 'The agent opened these files and reported nothing in them.';
}

/** "Reading", then "Read lines 1 to 80": the only thing known about a file here besides its path. */
function ReadLabel({ file: { startLine, endLine, reading } }: { file: OpenedFile }) {
  if (reading) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <RunningDot />
        Reading
      </span>
    );
  }
  if (startLine === null || endLine === null) return 'Read';
  return startLine === endLine ? `Read line ${startLine}` : `Read lines ${startLine} to ${endLine}`;
}

const ReportFinding = memo(function ReportFinding({
  view,
  target,
  headSha,
  removed,
  current,
  level,
  account,
}: {
  view: FindingView;
  target: ReviewTarget | null;
  headSha: string | null;
  removed: boolean;
  current: boolean;
  level: 3 | 4;
  account: WorkspaceAccount | null;
}) {
  const { file, line, endLine, severity } = view.finding;
  const isRange = line !== null && endLine !== null && endLine > line;
  const label = line !== null ? formatLines(line, endLine) : file !== null ? 'Whole file' : 'Whole review';

  return (
    <div
      className={cn(
        'grid grid-cols-[calc(var(--gutter-mark)+var(--gutter-num))_minmax(0,1fr)] border-b border-border',
        current && 'bg-background',
      )}
    >
      <div
        aria-hidden
        className="relative flex flex-col justify-between py-4 pr-1.5 max-md:pr-1 text-right font-mono text-[0.75rem] leading-(--lh-code) text-line-number select-none @max-[600px]/pane:py-3.5"
      >
        <div className="absolute inset-y-4 left-0 w-(--gutter-mark) @max-[600px]/pane:inset-y-3.5">
          {isRange && <BracketLine severity={severity} start end crossed />}
          <SeverityMark
            severity={severity}
            className="absolute top-[calc((var(--lh-code)-12px)/2)] left-[calc((var(--gutter-mark)-12px)/2)]"
          />
        </div>
        <span className="min-h-(--lh-code)">{line}</span>
        {isRange && <span>{endLine}</span>}
      </div>
      <FindingNote
        view={view}
        variant="plain"
        level={level}
        current={current}
        account={account}
        language={file === null ? null : languageOfPath(file)}
        location={
          target === null || file === null ? (
            <span>{label}</span>
          ) : (
            <LinesLink file={{ target, path: file, headSha, removed }} line={line} endLine={endLine} label={label} />
          )
        }
      />
    </div>
  );
});
