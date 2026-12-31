'use client';

import { memo, useMemo } from 'react';

import type { ReviewTarget } from '@/core/source/types';
import FileHeader, { visiblePath } from '@/components/source/FileHeader';
import { FileLink, type LinkedFile } from '@/components/source/GitHubLinks';
import { languageOfPath } from '@/components/source/highlight';
import LineCounts from '@/components/source/LineCounts';
import SourceCode from '@/components/source/SourceCode';
import type { SourceMark } from '@/components/source/SourcePane';
import type { WorkspaceAccount } from '@/components/workspace/workspace-account';
import { pluralise } from '@/lib/format';
import type { FindingView } from '@/lib/review-model';
import type { SourceFile } from '@/lib/source-file';
import { fileRows, splitLines } from '@/lib/source-rows';

export interface FileSectionProps {
  file: SourceFile;
  /** The findings of this file. */
  findings: readonly FindingView[];
  marks: readonly SourceMark[];
  /** Null unless the selected finding is in this file. */
  selectedId: string | null;
  open: boolean;
  onToggle: (path: string, open: boolean) => void;
  wrap: boolean;
  /** "2 findings"; absent while nothing can be said. */
  note?: string;
  /** The pull request on GitHub that this file is from: the file and the findings in it get links. Null for a demo. */
  target?: ReviewTarget | null;
  headSha?: string | null;
  /** The owner's marks. Null for a file without findings, so it stays as it is when one changes. */
  account?: WorkspaceAccount | null;
}

/** One file of the change: its bar and, while it is open, its lines with the findings in place. */
function FileSection({
  file,
  findings,
  marks,
  selectedId,
  open,
  onToggle,
  wrap,
  note,
  target = null,
  headSha = null,
  account = null,
}: FileSectionProps) {
  const { path, status } = file;
  const linked = target === null ? null : { target, path, headSha, removed: status === 'removed' };
  return (
    <div data-file={path} className={open ? 'border-b border-border' : undefined}>
      <FileHeader
        path={path}
        open={open}
        onToggle={() => onToggle(path, !open)}
        meta={<ChangeSummary file={file} />}
        // A narrow bar keeps its room for the path.
        link={linked !== null && <FileLink file={linked} className="@max-[600px]/pane:hidden" />}
        note={note}
      />
      {open && (
        <FileText
          file={file}
          linked={linked}
          findings={findings}
          marks={marks}
          selectedId={selectedId}
          wrap={wrap}
          account={account}
        />
      )}
    </div>
  );
}

/** A component of its own, so a closed file does not work out its lines: a large pull request has hundreds of them. */
function FileText({
  file,
  linked,
  ...props
}: Pick<FileSectionProps, 'file' | 'findings' | 'marks' | 'selectedId' | 'wrap' | 'account'> & { linked: LinkedFile | null }) {
  const source = useMemo(() => fileRows(file), [file]);
  return (
    <SourceCode
      source={source}
      language={languageOfPath(file.path)}
      label={file.path}
      linked={linked}
      isCut={file.truncated}
      emptyText={missingText(file)}
      {...props}
    />
  );
}

/** Why an open file has no lines. */
function missingText({ omitted, head, status, additions, deletions }: SourceFile): string {
  switch (omitted) {
    case 'budget':
      return 'This diff is left out because the pull request is large.';
    case 'redacted':
      return 'This diff is left out because it may contain a key.';
    case 'unavailable':
      if (additions + deletions > 0) return 'GitHub sends no diff for this file: it is binary or too large.';
      // GitHub counts no lines for a binary file either.
      if (status === 'renamed') return 'No changed lines.';
      return status === 'added' || status === 'removed'
        ? 'No changed lines: the file is binary or empty.'
        : 'No changed lines: the file is binary, or only its permissions changed.';
    default:
      return head === null ? 'The text of this file is not available.' : 'This file is empty.';
  }
}

/** The pane rebuilds its lists on every event of a run: a file whose own findings are the same ones stays as it is. */
export default memo(FileSection, (previous, next) =>
  (Object.keys({ ...previous, ...next }) as (keyof FileSectionProps)[]).every((key) =>
    key === 'findings' || key === 'marks' ? sameItems<unknown>(previous[key], next[key]) : previous[key] === next[key],
  ),
);

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((item, index) => item === b[index]));
}

function ChangeSummary({ file: { status, previousPath, head, additions, deletions } }: { file: SourceFile }) {
  switch (status) {
    case 'added':
      // Without the text GitHub's count has to do, and it is 0 for a binary file.
      if (head === null && additions === 0) return 'New file';
      return `New file, ${pluralise(head === null ? additions : splitLines(head).length, 'line')}`;
    case 'removed':
      return deletions === 0 ? 'Deleted' : `Deleted, ${pluralise(deletions, 'line')}`;
    case 'unchanged':
      return 'Not changed';
    default: {
      const from = status === 'renamed' && previousPath !== null ? `Renamed from ${visiblePath(previousPath)}` : null;
      if (additions + deletions === 0) return from ?? 'No changed lines';
      return (
        <>
          {from} <LineCounts added={additions} removed={deletions} />
        </>
      );
    }
  }
}
