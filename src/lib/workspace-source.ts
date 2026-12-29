/**
 * What the source pane of a review has to show, and where it comes from. Pure and without the schema library, so `/r/[id]`
 * can use it at first load.
 */
import type { RunRecording } from '@/core/runs/recording';
import type { ReviewedSource } from '@/core/source/reviewed';
import type { ReviewTarget } from '@/core/source/types';
import type { DemoSourceFile } from '@/lib/demo-source';
import type { SourceFile } from '@/lib/source-file';
import type { SupportedLanguage } from '@/types';

export type WorkspaceSource =
  | { kind: 'files'; files: readonly DemoSourceFile[] }
  | { kind: 'files-loading' }
  | { kind: 'files-error' }
  /** The code as it was submitted, never the live editor value. */
  | { kind: 'snippet'; code: string; language: SupportedLanguage; improvedCode: string | null }
  /** `reviewed` is null while it has not arrived, and for a review that has none (an old one, or a private target). */
  | { kind: 'github'; target: ReviewTarget; reviewed: ReviewedSource | null }
  | { kind: 'none' };

/** The changed files of a pull request, in GitHub's order. Their full text is not there: `head` is null. */
export function reviewedFiles(reviewed: ReviewedSource): SourceFile[] {
  return reviewed.files.map((file) => ({ ...file, head: null }));
}

/** Whether there is a diff from GitHub to draw. Without one, the findings stand alone, grouped by file. */
export function hasDiff(source: WorkspaceSource): boolean {
  return source.kind === 'github' && source.reviewed !== null && source.reviewed.files.some(({ patch }) => patch !== null);
}

/** The source of a saved review. `demoFiles` are the files of the demo it reviewed, null for every other target. */
export function savedSource(recording: RunRecording, demoFiles: readonly DemoSourceFile[] | null): WorkspaceSource {
  const { target } = recording;
  if (demoFiles !== null) return { kind: 'files', files: demoFiles };
  if (target === null || target.kind === 'demo') return { kind: 'none' };
  return { kind: 'github', target, reviewed: recording.source ?? null };
}
