'use client';

import { memo, useMemo, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

import type { ReviewTarget } from '@/core/source/types';
import SeverityMark from '@/components/review/SeverityMark';
import { BracketLine } from '@/components/source/CodeRow';
import FileHeader from '@/components/source/FileHeader';
import FindingNote from '@/components/source/FindingNote';
import { languageOfPath } from '@/components/source/highlight';
import { useFileChoices, type OpenRequest } from '@/components/source/use-file-choices';
import { usePathHash } from '@/components/source/use-path-hash';
import { RunningDot } from '@/components/ui/running-dot';
import { formatLines, pluralise } from '@/lib/format';
import { compareFindings, type FindingView, type OpenedFile } from '@/lib/review-model';
import { linesHref } from '@/lib/source-links';
import { cn } from '@/lib/utils';

export interface GitHubReportProps {
  /**
   * Why there is no code: it never reaches the browser (`github`), an old recording kept none (`not-saved`), it did not
   * load (`not-loaded`), or, next to the files of a change, the findings name no file (`general`) or one that is not among
   * them (`elsewhere`).
   */
  reason: 'github' | 'not-saved' | 'not-loaded' | 'general' | 'elsewhere';
  /** Null: locations are plain text. */
  target: ReviewTarget | null;
  findings: readonly FindingView[];
  openedFiles: readonly OpenedFile[];
  selectedId: string | null;
  /** The finding that somebody just asked to see: its file opens, even if it was closed by hand. */
  openRequest: OpenRequest | null;
  running: boolean;
  /** A filter is hiding findings, so nothing may say that a file has none. */
  filtered: boolean;
}

const REASONS: Readonly<Record<GitHubReportProps['reason'], string | null>> = {
  github: 'Source code is not shown for GitHub reviews. Each location opens the file on GitHub.',
  'not-saved': 'Source code was not saved with this review.',
  'not-loaded': 'The source code could not be loaded, so findings are shown without it.',
  general: null,
  elsewhere: 'The findings below name files that are not part of this change, so there is no code to show.',
};

/** Prose of the report, in line with the notes. */
const PROSE = 'pr-(--pane-end) pl-(--pane-text) text-sm text-muted-foreground @max-[600px]/pane:pl-4';

/**
 * Findings by file where there is no code to put them in. It keeps the gutter and the brackets, with the line numbers at
 * their ends, and every note is open, so it reads as a written report. It never shows a diff or a line of the source:
 * the suggested code has no original beside it here.
 */
export default function GitHubReport({
  reason,
  target,
  findings,
  openedFiles,
  selectedId,
  openRequest,
  running,
  filtered,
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
    <ReportFinding key={view.finding.id} view={view} target={target} current={view.finding.id === selectedId} level={level} />
  );
  // Before the first finding there is no location to open. The line about the files is in its place then, about as long,
  // so what stands below does not move when that finding lands.
  const waiting = running && findings.length === 0;
  const reasonText = reason === 'github' && findings.length === 0 && !filtered ? null : REASONS[reason];

  return (
    <>
      {(waiting || reasonText !== null) && (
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
              link={<FileLink target={target} path={path} />}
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

/** Opens in a new tab: a finished run lives in this page's memory. */
function GitHubLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        // Above the file header's own button, which fills the whole bar.
        'touch-target relative z-1 inline-flex items-center gap-1 rounded-sm whitespace-nowrap text-foreground underline decoration-border-strong underline-offset-3 hover:decoration-current',
        className,
      )}
    >
      {/* The space keeps the words apart in the accessible name; a flex row does not show it. */}
      {children} <span className="sr-only">on GitHub</span>
      <ExternalLink aria-hidden className="size-3.5 shrink-0" />
    </a>
  );
}

function FileLink({ target, path }: { target: ReviewTarget | null; path: string }) {
  const hash = usePathHash(target?.kind === 'github_pr' ? path : null);
  const href = target === null ? null : linesHref(target, path, null, null, hash);
  // Each note below links to the same file, so a phone keeps the room for the path.
  return href !== null && (
    <GitHubLink href={href} className="@max-[600px]/pane:hidden">
      Open file
    </GitHubLink>
  );
}

const ReportFinding = memo(function ReportFinding({
  view,
  target,
  current,
  level,
}: {
  view: FindingView;
  target: ReviewTarget | null;
  current: boolean;
  level: 3 | 4;
}) {
  const { file, line, endLine, severity } = view.finding;
  const hash = usePathHash(target?.kind === 'github_pr' ? file : null);
  const isRange = line !== null && endLine !== null && endLine > line;
  const label = line !== null ? formatLines(line, endLine) : file !== null ? 'Whole file' : 'Whole review';
  const href = target === null || file === null ? null : linesHref(target, file, line, endLine, hash);

  return (
    <div
      className={cn(
        'grid grid-cols-[calc(var(--gutter-mark)+var(--gutter-num))_minmax(0,1fr)] border-b border-border',
        current && 'bg-background',
      )}
    >
      <div
        aria-hidden
        className="relative flex flex-col justify-between py-4 pr-1.5 text-right font-mono text-[12px] leading-(--lh-code) text-line-number select-none @max-[600px]/pane:py-3.5"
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
        language={file === null ? null : languageOfPath(file)}
        location={href === null ? <span>{label}</span> : <GitHubLink href={href}>{label}</GitHubLink>}
      />
    </div>
  );
});
