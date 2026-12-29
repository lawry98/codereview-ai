import type { FindingWithId } from '@/core/review/schema';

/** What Markdown would read as markup. A title is plain text, and often has a name such as `__proto__` in it. */
const MARKUP = /[\\`*_[\]~|<]/g;

/**
 * What "Copy finding" puts on the clipboard: the title, the suggestion, and the suggested code in a fence that the code
 * itself cannot close.
 */
export function findingMarkdown({
  title,
  suggestion,
  fixedCode,
}: Pick<FindingWithId, 'title' | 'suggestion' | 'fixedCode'>): string {
  const parts = title === undefined ? [suggestion] : [`**${title.replace(MARKUP, '\\$&')}**`, suggestion];
  if (fixedCode) {
    const longestRun = Math.max(0, ...(fixedCode.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(Math.max(3, longestRun + 1));
    parts.push(`${fence}\n${fixedCode}\n${fence}`);
  }
  return parts.join('\n\n');
}
