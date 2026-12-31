import type { FindingWithId } from '@/core/review/schema';
import { findingHeadline } from '@/core/review/title';
import type { ReviewedFile } from '@/core/source/reviewed';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import type { FindingView } from '@/lib/review-model';
import { fileRows, splitLines } from '@/lib/source-rows';

/**
 * The headlines that more than one of these findings has. A pattern that matched three times gives three findings with
 * the same words, and then only the flagged line tells them apart.
 */
export function sharedHeadlines(findings: readonly FindingView[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { finding } of findings) {
    const headline = findingHeadline(finding);
    if (seen.has(headline)) shared.add(headline);
    else seen.add(headline);
  }
  return shared;
}

/** Lines of a text, kept while the text is in use: a list asks once per finding. */
const linesOf = new Map<string, readonly string[]>();
const MAX_TEXTS = 32;

function cachedLines(text: string): readonly string[] {
  let lines = linesOf.get(text);
  if (lines === undefined) {
    if (linesOf.size >= MAX_TEXTS) linesOf.clear();
    lines = splitLines(text);
    linesOf.set(text, lines);
  }
  return lines;
}

/** The lines of a file's diff by their number at the head revision, kept as long as the file is. */
const diffLinesOf = new WeakMap<ReviewedFile, ReadonlyMap<number, string>>();

function diffLines(file: ReviewedFile): ReadonlyMap<number, string> {
  let lines = diffLinesOf.get(file);
  if (lines === undefined) {
    const { rows } = fileRows({ ...file, head: null });
    lines = new Map(rows.filter((row) => row.type !== 'del').map((row) => [row.line, row.text]));
    diffLinesOf.set(file, lines);
  }
  return lines;
}

/**
 * The first line a finding is about, without its indentation; null when the page does not hold it (a line outside of the
 * diff, a finding without a line, or one that names a line that is not there). It is code under review: render it as text
 * only.
 */
export function flaggedLine(
  source: WorkspaceSource,
  { file, line }: Pick<FindingWithId, 'file' | 'line'>,
): string | null {
  if (line === null) return null;
  let text: string | undefined;
  switch (source.kind) {
    case 'snippet':
      text = cachedLines(source.code)[line - 1];
      break;
    case 'files': {
      const head = source.files.find((entry) => entry.path === file)?.head;
      if (head != null) text = cachedLines(head)[line - 1];
      break;
    }
    case 'github': {
      const changed = source.reviewed?.files.find((entry) => entry.path === file);
      if (changed !== undefined) text = diffLines(changed).get(line);
      break;
    }
  }
  return text?.trim() || null;
}
