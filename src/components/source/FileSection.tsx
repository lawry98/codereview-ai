'use client';

import { memo, useMemo } from 'react';

import FileHeader from '@/components/source/FileHeader';
import { languageOfPath } from '@/components/source/highlight';
import LineCounts from '@/components/source/LineCounts';
import SourceCode from '@/components/source/SourceCode';
import type { SourceMark } from '@/components/source/SourcePane';
import type { DemoSourceFile } from '@/lib/demo-source';
import { pluralise } from '@/lib/format';
import type { FindingView } from '@/lib/review-model';
import { fileRows, splitLines } from '@/lib/source-rows';

export interface FileSectionProps {
  file: DemoSourceFile;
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
}

/** One file of the change: its bar and, while it is open, its lines with the findings in place. */
function FileSection({ file, findings, marks, selectedId, open, onToggle, wrap, note }: FileSectionProps) {
  const source = useMemo(() => fileRows(file), [file]);
  return (
    <div data-file={file.path} className={open ? 'border-b border-border' : undefined}>
      <FileHeader
        path={file.path}
        open={open}
        onToggle={() => onToggle(file.path, !open)}
        meta={<ChangeSummary file={file} />}
        note={note}
      />
      {open && (
        <SourceCode
          source={source}
          language={languageOfPath(file.path)}
          label={file.path}
          wrap={wrap}
          findings={findings}
          marks={marks}
          selectedId={selectedId}
          emptyText={file.head === null ? 'The text of this file is not available.' : 'This file is empty.'}
        />
      )}
    </div>
  );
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

function ChangeSummary({ file: { status, previousPath, head, additions, deletions } }: { file: DemoSourceFile }) {
  switch (status) {
    case 'added':
      return `New file, ${pluralise(splitLines(head ?? '').length, 'line')}`;
    case 'removed':
      return `Deleted, ${pluralise(deletions, 'line')}`;
    case 'unchanged':
      return 'Not changed';
    default:
      return (
        <>
          {status === 'renamed' && previousPath !== null && <>Renamed from {previousPath} </>}
          <LineCounts added={additions} removed={deletions} />
        </>
      );
  }
}
