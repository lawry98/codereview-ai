'use client';

import type { Severity } from '@/core/review/schema';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import type { FindingView, OpenedFile } from '@/lib/review-model';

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
  /** Order of the files: worst finding first (default), or by path. */
  order?: 'path' | 'severity';
}

/** STUB (phase A): B2 replaces the body. The pane bar above it (tabs, file count, wrap toggle) is B1's. */
export default function SourcePane({ source }: SourcePaneProps) {
  return (
    <section aria-label="Source" data-source-kind={source.kind} className="min-w-0 bg-surface-code">
      {source.kind === 'files' && (
        <ul>
          {source.files.map((file) => (
            <li key={file.path}>
              <code>{file.path}</code>
            </li>
          ))}
        </ul>
      )}
      {source.kind === 'snippet' && (
        <pre>
          <code>{source.code}</code>
        </pre>
      )}
    </section>
  );
}
