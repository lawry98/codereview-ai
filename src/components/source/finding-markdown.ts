import type { FindingWithId } from '@/core/review/schema';

/**
 * What "Copy finding" puts on the clipboard: the suggestion, and the suggested code in a fence that the code itself
 * cannot close.
 */
export function findingMarkdown({ suggestion, fixedCode }: Pick<FindingWithId, 'suggestion' | 'fixedCode'>): string {
  if (!fixedCode) return suggestion;
  const longestRun = Math.max(0, ...(fixedCode.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `${suggestion}\n\n${fence}\n${fixedCode}\n${fence}`;
}
