import type { FindingWithId } from '@/core/review/schema';
import type { WorkspaceSource } from '@/components/workspace/ReviewWorkspace';
import type { FindingView } from '@/lib/review-model';
import { splitLines } from '@/lib/source-rows';

/**
 * The issue texts that more than one of these findings has. A pattern that matched three times gives three findings
 * with the same words, and then only the flagged line tells them apart.
 */
export function sharedIssues(findings: readonly FindingView[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { finding } of findings) {
    const { issue } = finding;
    if (seen.has(issue)) shared.add(issue);
    else seen.add(issue);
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

/**
 * The first line a finding is about, without its indentation; null when the page does not hold it (a GitHub review, a
 * finding without a line, or one that names a line that is not there). It is code under review: render it as text only.
 */
export function flaggedLine(
  source: WorkspaceSource,
  { file, line }: Pick<FindingWithId, 'file' | 'line'>,
): string | null {
  if (line === null) return null;
  let text: string | null = null;
  if (source.kind === 'snippet') text = source.code;
  else if (source.kind === 'files') text = source.files.find((entry) => entry.path === file)?.head ?? null;
  if (text === null) return null;
  return cachedLines(text)[line - 1]?.trim() || null;
}
